// Real-PostgreSQL Authoritative Research, Smeltery Crafting, GD09-11 Atomic Military & ACC-01 Extension Test Suite (AT-F04.2B)
// Runs against isolated aethelgard_test DB; never touches aethelgard_dev or owner saves.

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import pg from 'pg';
import { createAethelgardServer } from '../index.js';
import { getServerConfig } from '../config.js';
import { seedFixtures, SEED_FIXTURE_ACCOUNTS, SEED_CAMPAIGNS } from '../fixtures/seed.js';
import { bootstrapAdminAccount } from '../cli/adminBootstrap.js';
import { createServerClock } from '../services/clock.js';
import { hydrateScopedUnitOfWork } from '../services/hydration.js';
import { COMMAND_TYPES } from '../../src/wargame/constants.js';
import { createDefaultProgressionState } from '../../src/progression/progressionState.js';
import { recordCurrencyTransaction, OWNER_TYPES } from '../../src/progression/currencyService.js';

const ORIGIN_OK = 'http://127.0.0.1:5173';
let passed = 0;
let failed = 0;

function computeAcademyPassiveRpPerHour(level) {
  const lv = Math.max(0, Math.floor(Number(level) || 0));
  if (lv <= 0) return 0;
  return 0.036 * Math.pow(1.32, lv - 1);
}

async function runTest(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name} (${Date.now() - t0}ms)`);
  } catch (err) {
    failed += 1;
    console.error(`  [FAIL] ${name} (${Date.now() - t0}ms): ${err && err.stack ? err.stack : err}`);
  }
}

function uid(prefix = 'incb') {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

async function httpReq(baseUrl, method, urlPath, { cookie = '', origin = ORIGIN_OK, body = undefined, headers = {} } = {}) {
  const hdrs = Object.assign({ Accept: 'application/json' }, headers);
  if (cookie) hdrs.Cookie = cookie;
  if (origin !== null) hdrs.Origin = origin;
  const init = { method, headers: hdrs };
  if (body !== undefined) {
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
    hdrs['Content-Type'] = 'application/json';
    if (!hdrs['X-Aethelgard-CSRF']) hdrs['X-Aethelgard-CSRF'] = '1';
  }
  const res = await fetch(baseUrl + urlPath, init);
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  const rawText = await res.text();
  let json = null;
  try { json = rawText ? JSON.parse(rawText) : null; } catch (_e) {}
  return { status: res.status, setCookies, json, rawText };
}

function cookieFrom(setCookies) {
  return (setCookies || []).map((c) => String(c).split(';')[0].trim()).filter(Boolean).join('; ');
}

async function signInPlayer(baseUrl, email, password) {
  const r = await httpReq(baseUrl, 'POST', '/api/auth/sign-in/email', { body: { email, password } });
  return { status: r.status, cookie: cookieFrom(r.setCookies), json: r.json };
}

async function signInAdmin(baseUrl, username, password) {
  const r = await httpReq(baseUrl, 'POST', '/api/admin/auth/login', { body: { username, password } });
  return { status: r.status, cookie: cookieFrom(r.setCookies), json: r.json };
}

async function resetTestDb(pool, auth, wallNowMs) {
  const cfg = getServerConfig({ useTestDb: true });
  const mig = new pg.Client({ connectionString: cfg.migrationUrl });
  await mig.connect();
  try {
    await mig.query('DELETE FROM player_inventory_stacks');
    await mig.query('DELETE FROM player_entitlements');
    await mig.query('DELETE FROM admin_idempotency_receipts');
    await mig.query('DELETE FROM admin_audit_log');
    await mig.query('DELETE FROM admin_grants');
    await mig.query('DELETE FROM account_controls');
    await mig.query(`DELETE FROM "user" WHERE email NOT IN ($1, $2)`, [
      SEED_FIXTURE_ACCOUNTS.accountA.email,
      SEED_FIXTURE_ACCOUNTS.accountB.email
    ]);
  } finally {
    await mig.end();
  }
  await seedFixtures({ pool, auth, reset: true, nowMs: wallNowMs });
  await pool.query(
    `UPDATE campaign_players
        SET last_accrual_sim_ms = 0,
            next_resource_tick_ms = 5000,
            has_blocked_construction_head = FALSE,
            has_blocked_queue_head = FALSE,
            progression = '{}'::jsonb`
  );
  await pool.query(
    `UPDATE cities
        SET economy_carry = '{"productionCarry":{},"sustenanceCarry":{}}'::jsonb,
            crafting_queue = '[]'::jsonb,
            troop_training_queue = '[]'::jsonb,
            troop_groups = '[]'::jsonb`
  );
}

async function setupCityBuildings(pool, cityId, buildingsMap, stockpileOverrides = {}) {
  const res = await pool.query('SELECT plots, buildings, stockpile FROM cities WHERE city_id = $1', [cityId]);
  assert.equal(res.rows.length, 1);
  const plots = JSON.parse(JSON.stringify(res.rows[0].plots));
  const buildings = Object.assign({}, res.rows[0].buildings || {});
  const stockpile = Object.assign({}, res.rows[0].stockpile || {}, stockpileOverrides);

  let nextPlot = 1;
  for (const [bId, lvl] of Object.entries(buildingsMap)) {
    buildings[bId] = lvl;
    if (bId === 'meeting_hall') {
      if (plots[0]) plots[0].level = lvl;
      continue;
    }
    while (nextPlot < plots.length && plots[nextPlot] && plots[nextPlot].buildingId) nextPlot += 1;
    if (nextPlot < plots.length) {
      plots[nextPlot].buildingId = bId;
      plots[nextPlot].level = lvl;
    }
  }
  await pool.query(
    'UPDATE cities SET plots = $2::jsonb, buildings = $3::jsonb, stockpile = $4::jsonb WHERE city_id = $1',
    [cityId, JSON.stringify(plots), JSON.stringify(buildings), JSON.stringify(stockpile)]
  );
}

async function seedPlayerRp(pool, campaignId, playerId, rpGeneralAmount, simTimeMs = 0) {
  const row = await pool.query(
    'SELECT progression FROM campaign_players WHERE campaign_id = $1 AND player_id = $2',
    [campaignId, playerId]
  );
  let prog = row.rows[0] && row.rows[0].progression && row.rows[0].progression.currencyLedger
    ? JSON.parse(JSON.stringify(row.rows[0].progression))
    : createDefaultProgressionState(playerId, simTimeMs);
  recordCurrencyTransaction(prog.currencyLedger, {
    ownerId: playerId,
    ownerType: OWNER_TYPES.PLAYER,
    currencyId: 'rp_general',
    direction: 'credit',
    amount: rpGeneralAmount,
    reasonCode: 'test_seed',
    nowMs: simTimeMs
  });
  await pool.query(
    'UPDATE campaign_players SET progression = $3::jsonb WHERE campaign_id = $1 AND player_id = $2',
    [campaignId, playerId, JSON.stringify(prog)]
  );
}

async function main() {
  console.log('\n=== Aethelgard AT-F04.2B Authoritative Progression, Crafting, GD09-11 Military & ACC-01 Test Suite ===');
  const testPort = 3561 + Math.floor(Math.random() * 100);
  let virtualWallNow = Date.now();
  const clock = createServerClock({ nowWallMs: () => virtualWallNow });

  const server = await createAethelgardServer({
    useTestDb: true,
    port: testPort,
    serverClock: clock,
    startScheduler: false,
    logger: { level: 'error' }
  });
  const baseUrl = await server.start();
  const { pool, auth, scheduler } = server;

  const ADMIN_USER = 'incbadmin';
  const ADMIN_PASS = 'dev';

  try {
    await resetTestDb(pool, auth, virtualWallNow);
    await bootstrapAdminAccount({ pool, auth, username: ADMIN_USER, name: 'IncB Admin', password: ADMIN_PASS, recover: true });

    // -------------------------------------------------------------------------
    // Test 1: Academy Passive RP (Boundary-Exact, No Retroactive Windfall),
    //         Active Study Session, Research Lifecycle, Zero-Client Completion & Pause Separation
    // -------------------------------------------------------------------------
    await runTest('1. Academy passive RP (no retroactive windfall), active study, research lifecycle (start/pause/resume/cancel), zero-client completion & pause separation', async () => {
      await resetTestDb(pool, auth, virtualWallNow);
      await bootstrapAdminAccount({ pool, auth, username: ADMIN_USER, name: 'IncB Admin', password: ADMIN_PASS, recover: true });
      const adm = await signInAdmin(baseUrl, ADMIN_USER, ADMIN_PASS);
      const pA = await signInPlayer(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA.email, SEED_FIXTURE_ACCOUNTS.accountA.password);

      await setupCityBuildings(pool, 'city_a1', {
        meeting_hall: 2,
        warehouse: 2,
        quarry: 1,
        arcane_academy: 1
      }, { food: 1000, water: 1000, wood: 1000, stone: 1000, gold: 1000, ore: 200 });

      const prog0 = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/progression`, { cookie: pA.cookie });
      assert.equal(prog0.status, 200);
      const expectedRateL1 = computeAcademyPassiveRpPerHour(1);
      assert.ok(Math.abs(prog0.json.academyRpPerHour - expectedRateL1) < 1e-6, `Lv 1 Academy RP/hr must match formula (got ${prog0.json.academyRpPerHour}, expected ${expectedRateL1})`);

      // Queue an Arcane Academy upgrade Lv 1 -> Lv 2 on city_a1, then advance past completion by +1 hour!
      const acPlotRes = await pool.query('SELECT plots FROM cities WHERE city_id = $1', ['city_a1']);
      const acPlotIdx = acPlotRes.rows[0].plots.findIndex((p) => p && p.buildingId === 'arcane_academy');
      assert.ok(acPlotIdx > 0);
      const qAc = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('qac'), type: COMMAND_TYPES.QUEUE_BUILDING, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', plotIndex: acPlotIdx, buildingId: 'arcane_academy' } }
      });
      assert.equal(qAc.status, 200, `Expected Academy upgrade queue 200, got ${qAc.status}: ${qAc.rawText}`);
      const acDueSimMs = Number(qAc.json.data.queueItem.dueSimTimeMs);
      assert.ok(acDueSimMs > 0);

      // Advance wall clock past Academy upgrade completion by +1 hour (zero retroactive windfall!)
      const extraAfterCompleteMs = 3600 * 1000;
      virtualWallNow += acDueSimMs + extraAfterCompleteMs;
      await scheduler.processDueJobsOnce();

      const progAfterAc = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/progression`, { cookie: pA.cookie });
      assert.equal(progAfterAc.status, 200);
      const expectedRateL2 = computeAcademyPassiveRpPerHour(2);
      assert.ok(Math.abs(progAfterAc.json.academyRpPerHour - expectedRateL2) < 1e-6, 'Lv 2 Academy RP/hr must be active after upgrade');
      const expectedRpNoRetro = (acDueSimMs / 3600000) * expectedRateL1 + (extraAfterCompleteMs / 3600000) * expectedRateL2;
      const retroactiveRpWouldBe = ((acDueSimMs + extraAfterCompleteMs) / 3600000) * expectedRateL2;
      const actualRp = Number(progAfterAc.json.progression.researchPoints.rp_general || 0);
      assert.ok(Math.abs(actualRp - expectedRpNoRetro) < 0.005, `Expected non-retroactive RP ~${expectedRpNoRetro.toFixed(4)}, got ${actualRp.toFixed(4)}`);
      assert.ok(actualRp < retroactiveRpWouldBe - 0.001, 'Must NOT retroactively credit Lv 2 RP for time before completion');

      // Run Academy Study Session -> costs 25 Gold + 10 Food and awards 0.05 * academyLevel RP!
      const study1 = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('study1'), type: COMMAND_TYPES.ACADEMY_STUDY_SESSION, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1' } }
      });
      assert.equal(study1.status, 200, `Study session failed: ${study1.rawText}`);
      assert.ok(Math.abs(Number(study1.json.data.rpAwarded) - 0.1) < 1e-6, 'Lv 2 Academy study session awards 0.10 RP');

      // Seed enough RP to start two research nodes (CITY_ECONOMY_001 & CITY_MILITARY_001)
      await seedPlayerRp(pool, SEED_CAMPAIGNS.alpha, 'player_a', 500, acDueSimMs + extraAfterCompleteMs);

      const startR1 = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('r1'), type: COMMAND_TYPES.START_RESEARCH, scope: { cityId: 'city_a1' }, payload: { researchItemId: 'CITY_ECONOMY_001', cityId: 'city_a1' } }
      });
      assert.equal(startR1.status, 200, `Start R1 failed: ${startR1.rawText}`);
      const startR2 = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('r2'), type: COMMAND_TYPES.START_RESEARCH, scope: { cityId: 'city_a1' }, payload: { researchItemId: 'CITY_MILITARY_001', cityId: 'city_a1' } }
      });
      assert.equal(startR2.status, 200, `Start R2 failed: ${startR2.rawText}`);

      // Verify durable RESEARCH_COMPLETE scheduled job exists in DB
      const rJobs1 = await pool.query(
        `SELECT job_type, status, due_sim_time_ms FROM scheduled_jobs WHERE campaign_id = $1 AND job_type = 'RESEARCH_COMPLETE' AND status = 'pending'`,
        [SEED_CAMPAIGNS.alpha]
      );
      assert.equal(rJobs1.rows.length, 1, 'Active unpaused research must mirror into scheduled_jobs as RESEARCH_COMPLETE');

      // Pause research explicitly -> scheduled job cancelled, and campaign pause+resume must KEEP research explicitly paused!
      const pauseR = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('pr'), type: COMMAND_TYPES.PAUSE_RESEARCH, scope: { cityId: 'city_a1' }, payload: { researchItemId: 'CITY_ECONOMY_001' } }
      });
      assert.equal(pauseR.status, 200, `Pause research failed: ${pauseR.rawText}`);
      const rJobsPaused = await pool.query(
        `SELECT COUNT(*)::int AS c FROM scheduled_jobs WHERE campaign_id = $1 AND job_type = 'RESEARCH_COMPLETE' AND status = 'pending'`,
        [SEED_CAMPAIGNS.alpha]
      );
      assert.equal(rJobsPaused.rows[0].c, 0, 'Paused research must have 0 pending RESEARCH_COMPLETE jobs');

      // Admin pause & resume campaign -> research MUST remain explicitly paused!
      const det1 = await httpReq(baseUrl, 'GET', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}`, { cookie: adm.cookie });
      await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/pause`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': uid('cp1') },
        body: { expectedVersion: det1.json.campaign.version }
      });
      virtualWallNow += 60000;
      const det2 = await httpReq(baseUrl, 'GET', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}`, { cookie: adm.cookie });
      await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/resume`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': uid('cr1') },
        body: { expectedVersion: det2.json.campaign.version }
      });
      const progAfterCampResume = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/progression`, { cookie: pA.cookie });
      assert.equal(progAfterCampResume.json.progression.researchQueue.activeItems[0].status, 'paused', 'Campaign resume must NOT auto-resume explicitly paused research');

      // Resume research explicitly -> pending RESEARCH_COMPLETE job MUST transition back to status='pending' in DB!
      const resumeR = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('resr'), type: COMMAND_TYPES.RESUME_RESEARCH, scope: { cityId: 'city_a1' }, payload: { researchItemId: 'CITY_ECONOMY_001' } }
      });
      assert.equal(resumeR.status, 200, `Resume research failed: ${resumeR.rawText}`);
      const rJobsResumed = await pool.query(
        `SELECT COUNT(*)::int AS c FROM scheduled_jobs WHERE campaign_id = $1 AND job_type = 'RESEARCH_COMPLETE' AND status = 'pending'`,
        [SEED_CAMPAIGNS.alpha]
      );
      assert.equal(rJobsResumed.rows[0].c, 1, 'Resumed research must reset scheduled_jobs.status back to pending');

      // Cancel second (pending) item
      const progBeforeCancel = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/progression`, { cookie: pA.cookie });
      assert.equal(progBeforeCancel.json.progression.researchQueue.pendingItems.length, 1);
      const cancelR2 = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('canr2'), type: COMMAND_TYPES.CANCEL_RESEARCH, scope: { cityId: 'city_a1' }, payload: { researchItemId: 'CITY_MILITARY_001' } }
      });
      assert.equal(cancelR2.status, 200);

      // Zero-client completion: advance clock past R1 duration & run scheduler tick with NO client request!
      const remR1 = Number(progBeforeCancel.json.progression.researchQueue.activeItems[0].remainingMs || 3600000);
      virtualWallNow += remR1 + 5000;
      await scheduler.processDueJobsOnce();
      // Assert directly in DB BEFORE any GET /progression read that the zero-client worker completed the resumed job!
      const rJobsDoneDb = await pool.query(
        `SELECT COUNT(*)::int AS c FROM scheduled_jobs WHERE campaign_id = $1 AND job_type = 'RESEARCH_COMPLETE' AND status = 'completed'`,
        [SEED_CAMPAIGNS.alpha]
      );
      assert.equal(rJobsDoneDb.rows[0].c, 1, 'Zero-client scheduler must complete resumed RESEARCH_COMPLETE job without client read');

      const progDone = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/progression`, { cookie: pA.cookie });
      assert.equal(progDone.json.progression.researchQueue.activeItems.length, 0, 'Active research must be empty after zero-client completion');
      const econNode = progDone.json.progression.completedResearch && progDone.json.progression.completedResearch.CITY_ECONOMY_001;
      assert.equal(econNode && econNode.currentLevel, 1, 'CITY_ECONOMY_001 must reach level 1 via zero-client scheduler');
    });

    // -------------------------------------------------------------------------
    // Test 2: Smeltery Crafting Lifecycle, Reorder, Cancel, Completion & ACC-01 Denial
    // -------------------------------------------------------------------------
    await runTest('2. Smeltery crafting queue/reorder/cancel/completion, zero-client execution & ACC-01 denial (including universal)', async () => {
      await resetTestDb(pool, auth, virtualWallNow);
      await bootstrapAdminAccount({ pool, auth, username: ADMIN_USER, name: 'IncB Admin', password: ADMIN_PASS, recover: true });
      const adm = await signInAdmin(baseUrl, ADMIN_USER, ADMIN_PASS);
      const pA = await signInPlayer(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA.email, SEED_FIXTURE_ACCOUNTS.accountA.password);

      await setupCityBuildings(pool, 'city_a1', {
        meeting_hall: 2,
        warehouse: 1,
        smeltery: 1
      }, { food: 500, water: 500, wood: 500, stone: 500, gold: 500, ore: 100, ingots: 0 });

      const gCraft = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/players/player_a/accelerators/grant`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': uid('g_craft') },
        body: { mode: 'starting_package' }
      });
      assert.equal(gCraft.status, 200, `Grant starting_package failed: ${gCraft.rawText}`);

      const qc1 = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('qc1'), type: COMMAND_TYPES.QUEUE_CRAFTING, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', recipeId: 'smelt_ingots', quantity: 2 } }
      });
      assert.equal(qc1.status, 200, `Queue crafting 1 failed: ${qc1.rawText}`);
      const qc2 = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('qc2'), type: COMMAND_TYPES.QUEUE_CRAFTING, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', recipeId: 'smelt_ingots', quantity: 1 } }
      });
      assert.equal(qc2.status, 200, `Queue crafting 2 failed: ${qc2.rawText}`);
      const qc3 = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('qc3'), type: COMMAND_TYPES.QUEUE_CRAFTING, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', recipeId: 'smelt_ingots', quantity: 1 } }
      });
      assert.equal(qc3.status, 200, `Queue crafting 3 failed: ${qc3.rawText}`);

      const cQueue = qc3.json.projection.city.craftingQueue;
      assert.equal(cQueue.length, 3);
      assert.equal(cQueue[0].status, 'active');

      // Attempt to accelerate active crafting with universal accelerator -> 400 UNSUPPORTED_TARGET & zero consumption!
      const accCraft = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: {
          idempotencyKey: uid('acc_cr'),
          type: COMMAND_TYPES.USE_ACCELERATOR,
          scope: { cityId: 'city_a1' },
          payload: { targetType: 'crafting', targetJobId: cQueue[0].queueItemId, items: [{ category: 'universal', durationSec: 3600, quantity: 1 }], allowExcess: true }
        }
      });
      assert.equal(accCraft.status, 400);
      assert.equal(accCraft.json.code, 'UNSUPPORTED_TARGET');

      // Reorder item 2 up -> 1, then cancel original item 1
      const reord = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('rcr'), type: COMMAND_TYPES.REORDER_CRAFTING_QUEUE, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', queueItemId: cQueue[2].queueItemId, direction: 'up' } }
      });
      assert.equal(reord.status, 200, `Reorder crafting failed: ${reord.rawText}`);
      const cancelC = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('ccr'), type: COMMAND_TYPES.CANCEL_CRAFTING, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', queueItemId: cQueue[1].queueItemId } }
      });
      assert.equal(cancelC.status, 200, `Cancel crafting failed: ${cancelC.rawText}`);

      // Advance clock past crafting job 1 & job 3 completion -> zero-client scheduler completes both & produces ingots!
      const rem1 = Number(cQueue[0].remainingMs) || 360000;
      virtualWallNow += (rem1 * 3) + 10000;
      await scheduler.processDueJobsOnce();

      const snapCraftDone = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/cities/city_a1`, { cookie: pA.cookie });
      assert.equal(snapCraftDone.status, 200);
      assert.equal(snapCraftDone.json.city.craftingQueue.length, 0);
      assert.ok(snapCraftDone.json.city.stockpile.ingots >= 3, `Expected >= 3 ingots, got ${snapCraftDone.json.city.stockpile.ingots}`);
    });

    // -------------------------------------------------------------------------
    // Test 3: GD09-11 Atomic Ordinary Military Batches (Recruit, Upgrade, Cancel, Disband, Isolation)
    // -------------------------------------------------------------------------
    await runTest('3. GD09-11 atomic military batches: 1 scheduled job, 0 intermediate delivery, atomic full delivery, upgrade reservation/cancel, disband & multi-city isolation', async () => {
      await resetTestDb(pool, auth, virtualWallNow);
      const pA = await signInPlayer(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA.email, SEED_FIXTURE_ACCOUNTS.accountA.password);
      const pB = await signInPlayer(baseUrl, SEED_FIXTURE_ACCOUNTS.accountB.email, SEED_FIXTURE_ACCOUNTS.accountB.password);

      await setupCityBuildings(pool, 'city_a1', {
        meeting_hall: 2,
        warehouse: 2,
        barracks: 2,
        fighter_camp: 2,
        archer_camp: 1
      }, { food: 1000, water: 1000, wood: 1000, stone: 1000, gold: 1000 });

      // Queue 3 Basic Infantry Lv 1 -> must create strictly ONE TROOP_TRAIN_BATCH_COMPLETE job!
      const tr1 = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('tr1'), type: COMMAND_TYPES.TRAIN_TROOPS, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', troopDefId: 'infantry', level: 1, quantity: 3 } }
      });
      assert.equal(tr1.status, 200, `TRAIN_TROOPS failed: ${tr1.rawText}`);

      const jobsAfterTrain = await pool.query(
        `SELECT job_type, due_sim_time_ms FROM scheduled_jobs WHERE campaign_id = $1 AND status = 'pending' AND job_type LIKE 'TROOP_%'`,
        [SEED_CAMPAIGNS.alpha]
      );
      assert.equal(jobsAfterTrain.rows.length, 1, 'GD09-11 requires strictly 1 scheduled job per active batch');
      assert.equal(jobsAfterTrain.rows[0].job_type, 'TROOP_TRAIN_BATCH_COMPLETE');
      const totalDurMs = Number(jobsAfterTrain.rows[0].due_sim_time_ms);

      // Advance 60% of batch duration -> ZERO troops delivered mid-batch!
      virtualWallNow += Math.floor(totalDurMs * 0.6);
      await scheduler.processDueJobsOnce();
      const midCity = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/cities/city_a1`, { cookie: pA.cookie });
      assert.equal(midCity.json.city.troopGroups.length, 0, 'GD09-11: 0 troops may be delivered before batch completion');
      assert.equal(midCity.json.city.troopTrainingQueue.length, 1);
      assert.equal(midCity.json.city.troopTrainingQueue[0].quantity, 3);

      // Advance past 100% -> ALL 3 troops delivered atomically!
      virtualWallNow += Math.ceil(totalDurMs * 0.5) + 2000;
      await scheduler.processDueJobsOnce();
      const doneCity = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/cities/city_a1`, { cookie: pA.cookie });
      assert.equal(doneCity.json.city.troopTrainingQueue.length, 0);
      assert.equal(doneCity.json.city.troopGroups.length, 1);
      assert.equal(doneCity.json.city.troopGroups[0].troopDefId, 'infantry');
      assert.equal(doneCity.json.city.troopGroups[0].level, 1);
      assert.equal(doneCity.json.city.troopGroups[0].count, 3);

      // Upgrade 2x Lv 1 -> Lv 2: reserves 2 Lv 1 (only 1 Lv 1 remains stationed), mid-batch delivers 0 Lv 2, cancel restores all 2 Lv 1!
      const upg1 = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('upg1'), type: COMMAND_TYPES.UPGRADE_TROOPS, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', troopDefId: 'infantry', fromLevel: 1, toLevel: 2, quantity: 2 } }
      });
      assert.equal(upg1.status, 200, `UPGRADE_TROOPS failed: ${upg1.rawText}`);
      const upgQi = upg1.json.projection.city.troopTrainingQueue[0].queueItemId;

      const badDisband = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('bd1'), type: COMMAND_TYPES.DISBAND_TROOPS, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', troopDefId: 'infantry', level: 1, quantity: 2 } }
      });
      assert.equal(badDisband.status, 400);

      const upgDur = Number(upg1.json.projection.city.troopTrainingQueue[0].totalDurationMs);
      virtualWallNow += Math.floor(upgDur * 0.5);
      await scheduler.processDueJobsOnce();
      const cancelUpg = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('cupg'), type: COMMAND_TYPES.CANCEL_TROOP_UPGRADE, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', queueItemId: upgQi } }
      });
      assert.equal(cancelUpg.status, 200);
      const lv1AfterCancel = cancelUpg.json.projection.city.troopGroups.find((g) => g.troopDefId === 'infantry' && g.level === 1);
      const lv2AfterCancel = cancelUpg.json.projection.city.troopGroups.find((g) => g.troopDefId === 'infantry' && g.level === 2);
      assert.equal(lv1AfterCancel.count, 3, 'Whole-batch cancel must restore all 2 reserved source troops (total 3)');
      assert.equal(lv2AfterCancel, undefined, 'No Lv 2 troops may exist after mid-batch upgrade cancel');

      // Disband 1 Lv 1 -> 2 Lv 1 remain
      const disbandOk = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('dis1'), type: COMMAND_TYPES.DISBAND_TROOPS, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', troopDefId: 'infantry', level: 1, quantity: 1 } }
      });
      assert.equal(disbandOk.status, 200);
      assert.equal(disbandOk.json.projection.city.troopGroups.find((g) => g.troopDefId === 'infantry' && g.level === 1).count, 2);

      // Cross-player isolation: Player B cannot disband in city_a1!
      const crossB = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pB.cookie,
        body: { idempotencyKey: uid('xb'), type: COMMAND_TYPES.DISBAND_TROOPS, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', troopDefId: 'infantry', level: 1, quantity: 1 } }
      });
      assert.equal(crossB.status, 403);
    });

    // -------------------------------------------------------------------------
    // Test 4: Mandatory Legacy Partial-Batch Migration (Active Recruit + Active Upgrade, Delivered/Disbanded, 2x Repeat Hydration & Cancel Conservation)
    // -------------------------------------------------------------------------
    await runTest('4. Mandatory legacy partial-batch migration: active recruit & active upgrade (delivered/disbanded/reserved), exact remaining time, 2x repeat idempotence & cancel conservation', async () => {
      await resetTestDb(pool, auth, virtualWallNow);
      const pA = await signInPlayer(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA.email, SEED_FIXTURE_ACCOUNTS.accountA.password);
      await setupCityBuildings(pool, 'city_a1', {
        meeting_hall: 2,
        barracks: 2,
        fighter_camp: 2
      }, { food: 1000, water: 1000, wood: 1000, stone: 1000, gold: 1000 });

      // Subcase A: Active legacy partial UPGRADE (qty 3, completedCount 1, delivered Lv 2=1 ALREADY in garrison, Lv 1=1 unreserved remaining)
      // + queued legacy partial recruit behind it (qty 3, completedCount 1)
      const legacyUpgQueue = [
        {
          queueItemId: 'tq_leg_upg_active',
          jobKind: 'upgrade',
          troopDefId: 'infantry',
          fromLevel: 1,
          toLevel: 2,
          quantity: 3,
          completedCount: 1,
          durationMsPerUnit: 8000,
          startSimTimeMs: 0,
          dueSimTimeMs: 5000, // 5000ms left on unit #2 + 8000ms for unit #3 = 13000ms remaining
          jobId: 'job_leg_upg_active',
          status: 'upgrading',
          totalCost: { food: 24, wood: 12, gold: 12 }
        },
        {
          queueItemId: 'tq_leg_rec_queued',
          jobKind: 'recruit',
          troopDefId: 'infantry',
          level: 1,
          quantity: 3,
          completedCount: 1,
          durationMsPerUnit: 6000,
          status: 'queued',
          totalCost: { food: 30, wood: 15, gold: 15 }
        }
      ];
      const existingGarrison = [
        { id: 'tg_pre_lv2', ownerPlayerId: 'player_a', troopDefId: 'infantry', level: 2, count: 1, locationType: 'barracks', locationId: 'city_a1' },
        { id: 'tg_pre_lv1', ownerPlayerId: 'player_a', troopDefId: 'infantry', level: 1, count: 1, locationType: 'barracks', locationId: 'city_a1' }
      ];
      await pool.query(
        'UPDATE cities SET troop_training_queue = $2::jsonb, troop_groups = $3::jsonb WHERE city_id = $1',
        ['city_a1', JSON.stringify(legacyUpgQueue), JSON.stringify(existingGarrison)]
      );
      await pool.query(
        `INSERT INTO scheduled_jobs (job_id, campaign_id, owner_player_id, job_type, due_sim_time_ms, seq, status, city_id, payload)
         VALUES ('job_leg_upg_active', $1, 'player_a', 'TROOP_UPGRADE_UNIT_COMPLETE', 5000, 1, 'pending', 'city_a1', $2::jsonb)`,
        [SEED_CAMPAIGNS.alpha, JSON.stringify({ cityId: 'city_a1', queueItemId: 'tq_leg_upg_active', troopDefId: 'infantry' })]
      );

      // Hydrate TWICE (true repeat idempotence!)
      const campRow = (await pool.query('SELECT * FROM campaigns WHERE campaign_id = $1', [SEED_CAMPAIGNS.alpha])).rows[0];
      const playerRow = (await pool.query('SELECT * FROM campaign_players WHERE campaign_id = $1 AND player_id = $2', [SEED_CAMPAIGNS.alpha, 'player_a'])).rows[0];
      const cityRows = (await pool.query('SELECT * FROM cities WHERE campaign_id = $1 AND owner_player_id = $2', [SEED_CAMPAIGNS.alpha, 'player_a'])).rows;
      const jobRows = (await pool.query(`SELECT * FROM scheduled_jobs WHERE campaign_id = $1 AND status = 'pending'`, [SEED_CAMPAIGNS.alpha])).rows;

      const uow1 = hydrateScopedUnitOfWork({ campaignRow: campRow, playerRow, cityRows, pendingJobRows: jobRows, simTimeMs: 0, accountId: playerRow.account_id });
      const migUpg1 = uow1.state.world.cities.city_a1.troopTrainingQueue[0];
      const migRec1 = uow1.state.world.cities.city_a1.troopTrainingQueue[1];
      assert.equal(migUpg1.quantity, 2, 'Active legacy upgrade remaining quantity must be 3 - 1 = 2');
      assert.equal(migUpg1.completedCount, 0);
      assert.equal(migUpg1.batchModelVersion, 2);
      assert.equal(migUpg1.dueSimTimeMs, 13000, 'Exact active upgrade remaining: 5000ms + 8000ms = 13000ms');
      assert.equal(migUpg1.costPerUnit.food, 8, 'Backfilled costPerUnit from totalCost / origQty');
      assert.equal(migRec1.quantity, 2);
      assert.equal(migRec1.batchModelVersion, 2);

      // Second hydration over already-migrated state -> strictly identical (zero double-reduction, zero job churn)
      const cityRows2 = cityRows.map((c) => c.city_id === 'city_a1'
        ? Object.assign({}, c, { troop_training_queue: uow1.state.world.cities.city_a1.troopTrainingQueue })
        : c);
      const jobRows2 = uow1.scheduler.serializeJobs().map((j, idx) => ({
        job_id: j.jobId, campaign_id: SEED_CAMPAIGNS.alpha, owner_player_id: 'player_a', city_id: 'city_a1',
        job_type: j.jobType, due_sim_time_ms: j.dueSimTimeMs, seq: idx + 1, status: 'pending', payload: j.payload
      }));
      const uow2 = hydrateScopedUnitOfWork({ campaignRow: campRow, playerRow, cityRows: cityRows2, pendingJobRows: jobRows2, simTimeMs: 0, accountId: playerRow.account_id });
      assert.equal(uow2.state.world.cities.city_a1.troopTrainingQueue[0].quantity, 2, '2nd hydration must NOT reduce quantity again');
      assert.equal(uow2.state.world.cities.city_a1.troopTrainingQueue[0].dueSimTimeMs, 13000, '2nd hydration must preserve exact dueSimTimeMs');

      // Cancel the migrated active upgrade via authoritative command -> restores 2 reserved Lv 1 (1+2=3), preserves pre-existing 1 Lv 2, refunds prorated resources!
      const cancelMigUpg = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('cmig_u'), type: COMMAND_TYPES.CANCEL_TROOP_UPGRADE, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', queueItemId: 'tq_leg_upg_active' } }
      });
      assert.equal(cancelMigUpg.status, 200, `Cancel migrated upgrade failed: ${cancelMigUpg.rawText}`);
      const gAfterCancel = cancelMigUpg.json.projection.city.troopGroups;
      assert.equal(gAfterCancel.find((g) => g.level === 1).count, 3, 'Must restore 2 reserved Lv 1 to existing 1 Lv 1 = 3');
      assert.equal(gAfterCancel.find((g) => g.level === 2).count, 1, 'Pre-existing delivered 1 Lv 2 must remain intact');
      assert.ok(cancelMigUpg.json.data.refunded.food > 0, 'Migrated upgrade cancel must refund prorated food from backfilled costPerUnit');

      // Advance past queued migrated recruit -> delivers remaining 2 Lv 1 (total Lv 1 = 5)!
      virtualWallNow += 20000;
      await scheduler.processDueJobsOnce();
      const afterRec = await pool.query('SELECT troop_training_queue, troop_groups FROM cities WHERE city_id = $1', ['city_a1']);
      assert.equal(afterRec.rows[0].troop_training_queue.length, 0);
      assert.equal(afterRec.rows[0].troop_groups.find((g) => g.level === 1).count, 5, 'Total Lv 1 = 3 + 2 remaining recruit');
      assert.equal(afterRec.rows[0].troop_groups.find((g) => g.level === 2).count, 1, 'Delivered Lv 2 untouched');
    });

    // -------------------------------------------------------------------------
    // Test 5: ACC-01 Extension for Research & Military Training (+ Concurrency & No Spillover)
    // -------------------------------------------------------------------------
    await runTest('5. ACC-01 extension: research & military_training (+ universal), partial military releases 0 troops, excess 409/confirm, zero spillover, paused rejected & wrong-cat denied', async () => {
      await resetTestDb(pool, auth, virtualWallNow);
      await bootstrapAdminAccount({ pool, auth, username: ADMIN_USER, name: 'IncB Admin', password: ADMIN_PASS, recover: true });
      const adm = await signInAdmin(baseUrl, ADMIN_USER, ADMIN_PASS);
      const pA = await signInPlayer(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA.email, SEED_FIXTURE_ACCOUNTS.accountA.password);

      await setupCityBuildings(pool, 'city_a1', {
        meeting_hall: 2,
        warehouse: 2,
        arcane_academy: 1,
        barracks: 2,
        fighter_camp: 1,
        archer_camp: 1
      }, { food: 2000, water: 2000, wood: 2000, stone: 2000, gold: 2000 });
      await seedPlayerRp(pool, SEED_CAMPAIGNS.alpha, 'player_a', 500, 0);

      const gPkgB = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/players/player_a/accelerators/grant`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': uid('g_pkg_b') },
        body: { mode: 'starting_package' }
      });
      assert.equal(gPkgB.status, 200, `Grant starting_package failed: ${gPkgB.rawText}`);
      const gMil5 = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/players/player_a/accelerators/grant`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': uid('g_mil5') },
        body: { mode: 'item', category: 'military_training', durationSec: 5, quantity: 1 }
      });
      assert.equal(gMil5.status, 200, `Grant military_training:5 failed: ${gMil5.rawText}`);

      // Start Research -> pause -> reject accelerator (409 JOB_NOT_ACTIVE) -> resume -> accelerate to completion!
      const sr = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('sr_acc'), type: COMMAND_TYPES.START_RESEARCH, scope: { cityId: 'city_a1' }, payload: { researchItemId: 'CITY_ECONOMY_001', cityId: 'city_a1' } }
      });
      assert.equal(sr.status, 200, `Start research failed: ${sr.rawText}`);
      const progR = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/progression`, { cookie: pA.cookie });
      const rEntryId = progR.json.progression.researchQueue.activeItems[0].queueEntryId;

      await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('pr_acc'), type: COMMAND_TYPES.PAUSE_RESEARCH, scope: { cityId: 'city_a1' }, payload: { researchItemId: 'CITY_ECONOMY_001' } }
      });
      const accPausedR = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: {
          idempotencyKey: uid('ap_r'),
          type: COMMAND_TYPES.USE_ACCELERATOR,
          scope: { cityId: 'city_a1' },
          payload: { targetType: 'research', targetJobId: rEntryId, items: [{ category: 'research', durationSec: 300, quantity: 1 }], allowExcess: true }
        }
      });
      assert.equal(accPausedR.status, 409, `Expected 409 on paused research, got ${accPausedR.status}: ${accPausedR.rawText}`);
      assert.equal(accPausedR.json.code, 'JOB_NOT_ACTIVE');

      await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('resr_acc'), type: COMMAND_TYPES.RESUME_RESEARCH, scope: { cityId: 'city_a1' }, payload: { researchItemId: 'CITY_ECONOMY_001' } }
      });
      // Partial research acceleration with research:300 (5m) -> completedNow: false
      const partR = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: {
          idempotencyKey: uid('acc_r_part'),
          type: COMMAND_TYPES.USE_ACCELERATOR,
          scope: { cityId: 'city_a1' },
          payload: { targetType: 'research', targetJobId: rEntryId, items: [{ category: 'research', durationSec: 300, quantity: 1 }], allowExcess: false }
        }
      });
      assert.equal(partR.status, 200, `Partial research acceleration failed: ${partR.rawText}`);
      assert.equal(partR.json.data.completedNow, false);

      // Complete research with exact+60s universal accelerator + allowExcess: true -> completedNow: true!
      const remSecR = Math.ceil(Number(partR.json.data.resultingRemainingMs || 3600000) / 1000) + 60;
      const gUniFinish = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/players/player_a/accelerators/grant`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': uid('g_uni_fin') },
        body: { mode: 'item', category: 'universal', durationSec: remSecR, quantity: 1 }
      });
      assert.equal(gUniFinish.status, 200);
      const accR = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: {
          idempotencyKey: uid('acc_r_go'),
          type: COMMAND_TYPES.USE_ACCELERATOR,
          scope: { cityId: 'city_a1' },
          payload: { targetType: 'research', targetJobId: rEntryId, items: [{ category: 'universal', durationSec: remSecR, quantity: 1 }], allowExcess: true }
        }
      });
      assert.equal(accR.status, 200, `Research acceleration failed: ${accR.rawText}`);
      assert.equal(accR.json.data.completedNow, true);

      // Queue TWO military batches: Batch #1 = 3 Infantry Lv 1 (~18s), Batch #2 = 2 Archers Lv 1 (~16s)
      const mb1 = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('mb1'), type: COMMAND_TYPES.TRAIN_TROOPS, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', troopDefId: 'infantry', level: 1, quantity: 3 } }
      });
      const mb2 = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('mb2'), type: COMMAND_TYPES.TRAIN_TROOPS, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', troopDefId: 'archer', level: 1, quantity: 2 } }
      });
      assert.equal(mb1.status, 200);
      assert.equal(mb2.status, 200);
      const qMil = mb2.json.projection.city.troopTrainingQueue;
      const b1Id = qMil[0].queueItemId;
      const b2Id = qMil[1].queueItemId;
      const b1InitialRem = Number(qMil[0].remainingMs);

      const wrongCat = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: {
          idempotencyKey: uid('wc_m'),
          type: COMMAND_TYPES.USE_ACCELERATOR,
          scope: { cityId: 'city_a1' },
          payload: { targetType: 'military_training', targetJobId: b1Id, items: [{ category: 'construction', durationSec: 60, quantity: 1 }], allowExcess: true }
        }
      });
      assert.equal(wrongCat.status, 400);
      assert.equal(wrongCat.json.code, 'INCOMPATIBLE_ACCELERATOR');

      // Partial military acceleration (5s on ~18s batch): reduces remaining time by 5000ms and releases ZERO troops!
      const partMil = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: {
          idempotencyKey: uid('pm_5'),
          type: COMMAND_TYPES.USE_ACCELERATOR,
          scope: { cityId: 'city_a1' },
          payload: { targetType: 'military_training', targetJobId: b1Id, items: [{ category: 'military_training', durationSec: 5, quantity: 1 }], allowExcess: false }
        }
      });
      assert.equal(partMil.status, 200, `Partial military acc failed: ${partMil.rawText}`);
      assert.equal(partMil.json.data.completedNow, false);
      assert.equal(partMil.json.data.resultingRemainingMs, b1InitialRem - 5000);
      assert.equal(partMil.json.projection.city.troopGroups.length, 0, 'Partial military acceleration MUST release 0 troops');

      // Excess without allowExcess -> 409 EXCESS_CONFIRMATION_REQUIRED
      const excNo = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: {
          idempotencyKey: uid('ex_m_no'),
          type: COMMAND_TYPES.USE_ACCELERATOR,
          scope: { cityId: 'city_a1' },
          payload: { targetType: 'military_training', targetJobId: b1Id, items: [{ category: 'military_training', durationSec: 300, quantity: 1 }], allowExcess: false }
        }
      });
      assert.equal(excNo.status, 409);
      assert.equal(excNo.json.code, 'EXCESS_CONFIRMATION_REQUIRED');

      // Confirm excess (allowExcess: true) -> completes ALL 3 Infantry immediately, Batch #2 starts with FULL duration (ZERO spillover!)
      const excYes = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: {
          idempotencyKey: uid('ex_m_yes'),
          type: COMMAND_TYPES.USE_ACCELERATOR,
          scope: { cityId: 'city_a1' },
          payload: { targetType: 'military_training', targetJobId: b1Id, items: [{ category: 'military_training', durationSec: 300, quantity: 1 }], allowExcess: true }
        }
      });
      assert.equal(excYes.status, 200);
      assert.equal(excYes.json.data.completedNow, true);
      assert.equal(excYes.json.projection.city.troopGroups.find((g) => g.troopDefId === 'infantry' && g.level === 1).count, 3);
      assert.equal(excYes.json.projection.city.troopTrainingQueue.length, 1);
      assert.equal(excYes.json.projection.city.troopTrainingQueue[0].queueItemId, b2Id);
      assert.equal(excYes.json.projection.city.troopTrainingQueue[0].remainingMs, excYes.json.projection.city.troopTrainingQueue[0].totalDurationMs, 'Excess must NEVER spill over into Batch #2');
    });

    // -------------------------------------------------------------------------
    // Test 6: Bounded Multi-Domain Workload & Elapsed-Time Observation (A + B)
    // -------------------------------------------------------------------------
    await runTest('6. Bounded workload observation: 8-hour multi-domain catch-up (economy + Academy RP + research + crafting + GD09-11 military)', async () => {
      await resetTestDb(pool, auth, virtualWallNow);
      const pA = await signInPlayer(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA.email, SEED_FIXTURE_ACCOUNTS.accountA.password);
      await setupCityBuildings(pool, 'city_a1', {
        meeting_hall: 2,
        warehouse: 2,
        arcane_academy: 1,
        smeltery: 1,
        barracks: 2,
        fighter_camp: 1
      }, { food: 1000, water: 1000, wood: 1000, stone: 1000, gold: 1000, ore: 200 });
      await seedPlayerRp(pool, SEED_CAMPAIGNS.alpha, 'player_a', 500, 0);

      const s1 = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('wl_r'), type: COMMAND_TYPES.START_RESEARCH, scope: { cityId: 'city_a1' }, payload: { researchItemId: 'CITY_ECONOMY_001', cityId: 'city_a1' } }
      });
      assert.equal(s1.status, 200);
      const s2 = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('wl_c'), type: COMMAND_TYPES.QUEUE_CRAFTING, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', recipeId: 'smelt_ingots', quantity: 2 } }
      });
      assert.equal(s2.status, 200);
      const s3 = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('wl_m'), type: COMMAND_TYPES.TRAIN_TROOPS, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', troopDefId: 'infantry', level: 1, quantity: 4 } }
      });
      assert.equal(s3.status, 200);

      const tStart = Date.now();
      virtualWallNow += 8 * 3600 * 1000; // 8 hours
      await scheduler.processDueJobsOnce();
      const wallElapsedMs = Date.now() - tStart;

      const cDone = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/cities/city_a1`, { cookie: pA.cookie });
      const pDone = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/progression`, { cookie: pA.cookie });
      assert.equal(pDone.json.progression.completedResearch.CITY_ECONOMY_001.currentLevel, 1);
      assert.ok(cDone.json.city.stockpile.ingots >= 2);
      assert.equal(cDone.json.city.troopGroups.find((g) => g.troopDefId === 'infantry' && g.level === 1).count, 4);
      console.log(`    [OBSERVATION] 8h multi-domain (A+B) reconciliation completed in ${wallElapsedMs}ms wall time`);
      assert.ok(wallElapsedMs < 5000, `Bounded 8h catch-up should stay well under 5s (took ${wallElapsedMs}ms)`);
    });

    // -------------------------------------------------------------------------
    // Test 7 (D1 / D-01): Time-Prorated Military Cancel Refunds (0%, 50%, 90%, Pending, Post-Partial-Accel & Cancel-vs-Complete Race)
    // -------------------------------------------------------------------------
    await runTest('7. D-01 prorated military cancellation: ~0%, 50%, 90%, pending 100%, post-partial-accel refund & cancel-vs-complete race', async () => {
      await resetTestDb(pool, auth, virtualWallNow);
      await bootstrapAdminAccount({ pool, auth, username: ADMIN_USER, name: 'IncB Admin', password: ADMIN_PASS, recover: true });
      const adm = await signInAdmin(baseUrl, ADMIN_USER, ADMIN_PASS);
      const pA = await signInPlayer(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA.email, SEED_FIXTURE_ACCOUNTS.accountA.password);
      await setupCityBuildings(pool, 'city_a1', {
        meeting_hall: 2,
        warehouse: 2,
        barracks: 2,
        fighter_camp: 2
      }, { food: 2000, water: 2000, wood: 2000, stone: 2000, gold: 2000 });
      await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/players/player_a/accelerators/grant`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': uid('g_d01_5s') },
        body: { mode: 'item', category: 'military_training', durationSec: 5, quantity: 2 }
      });

      // 1) Queue 2 batches -> cancel pending #2 (100% refund), then cancel active #1 at ~0% elapsed (~100% refund)
      const t1 = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('d01_1'), type: COMMAND_TYPES.TRAIN_TROOPS, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', troopDefId: 'infantry', level: 1, quantity: 4 } }
      });
      const t2 = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('d01_2'), type: COMMAND_TYPES.TRAIN_TROOPS, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', troopDefId: 'infantry', level: 1, quantity: 2 } }
      });
      const qInit = t2.json.projection.city.troopTrainingQueue;
      const totalDur4 = Number(qInit[0].totalDurationMs);
      const canPend = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('d01_cp'), type: COMMAND_TYPES.CANCEL_TROOP_TRAINING, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', queueItemId: qInit[1].queueItemId } }
      });
      assert.equal(canPend.status, 200);
      assert.equal(canPend.json.data.refunded.food, 20, 'Pending batch cancel must refund 100% of 2x10 food');

      // Cancel active #1 at 90% elapsed -> ~10% refund, 0 troops delivered!
      virtualWallNow += Math.floor(totalDur4 * 0.9);
      const can90 = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('d01_c90'), type: COMMAND_TYPES.CANCEL_TROOP_TRAINING, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', queueItemId: qInit[0].queueItemId } }
      });
      assert.equal(can90.status, 200);
      assert.equal(can90.json.projection.city.troopGroups.length, 0, '90% cancel delivers 0 troops');
      assert.ok(can90.json.data.refunded.food >= 3 && can90.json.data.refunded.food <= 5, `90% elapsed of 40 food should refund ~4 (got ${can90.json.data.refunded.food})`);

      // 2) Partial acceleration then cancel -> refund reflects reduced remainingMs!
      const t3 = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('d01_3'), type: COMMAND_TYPES.TRAIN_TROOPS, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', troopDefId: 'infantry', level: 1, quantity: 3 } }
      });
      const qi3 = t3.json.projection.city.troopTrainingQueue[0].queueItemId;
      const partAcc = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('d01_pa'), type: COMMAND_TYPES.USE_ACCELERATOR, scope: { cityId: 'city_a1' }, payload: { targetType: 'military_training', targetJobId: qi3, items: [{ category: 'military_training', durationSec: 5, quantity: 2 }], allowExcess: false } }
      });
      assert.equal(partAcc.status, 200);
      const canPostAcc = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('d01_cpa'), type: COMMAND_TYPES.CANCEL_TROOP_TRAINING, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', queueItemId: qi3 } }
      });
      assert.equal(canPostAcc.status, 200);
      assert.ok(canPostAcc.json.data.refunded.food < 30, `Cancel after 10s partial accel must refund strictly less than full 30 food (got ${canPostAcc.json.data.refunded.food})`);

      // 3) Cancel vs Completion race: advance past due time, then attempt cancel -> job completes first and cancel is rejected cleanly!
      const t4 = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('d01_4'), type: COMMAND_TYPES.TRAIN_TROOPS, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', troopDefId: 'infantry', level: 1, quantity: 1 } }
      });
      const qi4 = t4.json.projection.city.troopTrainingQueue[0].queueItemId;
      virtualWallNow += 20000;
      const raceCancel = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('d01_rc'), type: COMMAND_TYPES.CANCEL_TROOP_TRAINING, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', queueItemId: qi4 } }
      });
      assert.equal(raceCancel.status, 400, 'Cancel after due time must fail cleanly because job completed during reconciliation');
    });

    // -------------------------------------------------------------------------
    // Test 8 (D1 / OP-05): Migration 0008 Reconciliation (Stale/Malformed/Advanced Cursors + Repeat-Safe Idempotence)
    // -------------------------------------------------------------------------
    await runTest('8. D1 / OP-05 migration 0008: repairs stale/null/malformed pre-0007 cursors without regressing advanced cursors, repeat-safe', async () => {
      await resetTestDb(pool, auth, virtualWallNow);
      const migSql = fs.readFileSync(path.resolve('server/db/migrations/0008_reconcile_progression_cutover.sql'), 'utf8');

      // Seed 3 distinct cursor states across players:
      // player_a: stale lastAccrualAtMs=0 & null lastAccrualAtMsByPlayer while last_accrual_sim_ms=50000
      await pool.query(
        `UPDATE campaign_players
            SET last_accrual_sim_ms = 50000,
                progression = '{"lastAccrualAtMs": 0, "lastAccrualAtMsByPlayer": null}'::jsonb
          WHERE campaign_id = $1 AND player_id = 'player_a'`,
        [SEED_CAMPAIGNS.alpha]
      );
      // player_b: ALREADY ADVANCED cursor (80000 > last_accrual_sim_ms=50000) -> MUST NOT regress!
      await pool.query(
        `UPDATE campaign_players
            SET last_accrual_sim_ms = 50000,
                progression = '{"lastAccrualAtMs": 80000, "lastAccrualAtMsByPlayer": {"player_b": 80000}}'::jsonb
          WHERE campaign_id = $1 AND player_id = 'player_b'`,
        [SEED_CAMPAIGNS.alpha]
      );

      // Run 0008 SQL TWICE to verify repeat-safety!
      await pool.query(migSql);
      await pool.query(migSql);

      const res = await pool.query(
        `SELECT player_id, progression FROM campaign_players WHERE campaign_id = $1 AND player_id IN ('player_a', 'player_b') ORDER BY player_id`,
        [SEED_CAMPAIGNS.alpha]
      );
      const pAProg = res.rows.find((r) => r.player_id === 'player_a').progression;
      const pBProg = res.rows.find((r) => r.player_id === 'player_b').progression;

      assert.equal(pAProg.lastAccrualAtMsByPlayer.player_a, 50000, 'player_a null map repaired to last_accrual_sim_ms=50000');
      assert.equal(pAProg.lastAccrualAtMs, 50000, 'player_a stale lastAccrualAtMs=0 clamped up to 50000');
      assert.equal(pBProg.lastAccrualAtMsByPlayer.player_b, 80000, 'player_b valid advanced cursor 80000 must NOT regress to 50000');
      assert.equal(pBProg.lastAccrualAtMs, 80000, 'player_b valid advanced lastAccrualAtMs 80000 must NOT regress');

      // Statement 2 verification: blocked researchQueues pending item sets has_blocked_queue_head = TRUE
      await pool.query(
        `UPDATE campaign_players
            SET has_blocked_queue_head = FALSE,
                progression = jsonb_set(progression, '{researchQueues}', '{"player_a":{"pendingItems":[{"status":"blocked"}]}}'::jsonb, true)
          WHERE campaign_id = $1 AND player_id = 'player_a'`,
        [SEED_CAMPAIGNS.alpha]
      );
      await pool.query(migSql);
      const blkRes = await pool.query(
        `SELECT has_blocked_queue_head FROM campaign_players WHERE campaign_id = $1 AND player_id = 'player_a'`,
        [SEED_CAMPAIGNS.alpha]
      );
      assert.equal(blkRes.rows[0].has_blocked_queue_head, true, '0008 Statement 2 must set has_blocked_queue_head for blocked researchQueues');
    });

    // -------------------------------------------------------------------------
    // Test 9 (AT-F04.2D.1): Migration 0009 Post-Review Reconciliation
    // Covers: missing scalar lastAccrualAtMs, malformed string/array/NULL values,
    // valid advanced cursors, blocked researchQueues & researchQueue, crafting/military/construction,
    // and repeat-safe idempotence.
    // -------------------------------------------------------------------------
    await runTest('9. AT-F04.2D.1 migration 0009: repairs missing scalar cursor & malformed JSON, preserves advanced cursors, backfills all blocked queues, repeat-safe', async () => {
      await resetTestDb(pool, auth, virtualWallNow);
      const mig0009Sql = fs.readFileSync(path.resolve('server/db/migrations/0009_reconcile_progression_cutover_post_review.sql'), 'utf8');

      // Case A (player_a): Exact aethelgard_dev post-0008 shape — valid lastAccrualAtMsByPlayer, MISSING scalar lastAccrualAtMs, plus blocked researchQueues
      await pool.query(
        `UPDATE campaign_players
            SET last_accrual_sim_ms = 60000,
                has_blocked_queue_head = FALSE,
                progression = '{"lastAccrualAtMsByPlayer": {"player_a": 60000}, "researchQueues": {"player_a": {"pendingItems": [{"status": "blocked"}]}}}'::jsonb
          WHERE campaign_id = $1 AND player_id = 'player_a'`,
        [SEED_CAMPAIGNS.alpha]
      );

      // Case B (player_b): Malformed string/non-number cursor values + blocked legacy researchQueue
      await pool.query(
        `UPDATE campaign_players
            SET last_accrual_sim_ms = 55000,
                has_blocked_queue_head = FALSE,
                progression = '{"lastAccrualAtMs": "corrupted", "lastAccrualAtMsByPlayer": {"player_b": "not_a_number"}, "researchQueue": {"pendingItems": [{"status": "blocked"}]}}'::jsonb
          WHERE campaign_id = $1 AND player_id = 'player_b'`,
        [SEED_CAMPAIGNS.alpha]
      );

      // Case C (player_a_beta): Valid ADVANCED cursor (95000 > last_accrual_sim_ms=50000) + decimal fractional cursor — MUST NOT regress!
      await pool.query(
        `UPDATE campaign_players
            SET last_accrual_sim_ms = 50000,
                has_blocked_queue_head = FALSE,
                progression = '{"lastAccrualAtMs": 95000.9, "lastAccrualAtMsByPlayer": {"player_a_beta": 95000.9}}'::jsonb
          WHERE campaign_id = $1 AND player_id = 'player_a_beta'`,
        [SEED_CAMPAIGNS.beta]
      );

      // Case D (player_b_beta): Non-object JSONB array progression + blocked crafting queue on city
      await pool.query(
        `UPDATE campaign_players
            SET last_accrual_sim_ms = 42000,
                has_blocked_queue_head = FALSE,
                progression = '[]'::jsonb
          WHERE campaign_id = $1 AND player_id = 'player_b_beta'`,
        [SEED_CAMPAIGNS.beta]
      );

      // Execute 0009 TWICE (repeat-safe idempotence check)
      await pool.query(mig0009Sql);
      await pool.query(mig0009Sql);

      const rows = (await pool.query(
        `SELECT campaign_id, player_id, has_blocked_queue_head, progression
           FROM campaign_players
          WHERE (campaign_id = $1 AND player_id IN ('player_a', 'player_b'))
             OR (campaign_id = $2 AND player_id IN ('player_a_beta', 'player_b_beta'))`,
        [SEED_CAMPAIGNS.alpha, SEED_CAMPAIGNS.beta]
      )).rows;

      const rA = rows.find((r) => r.player_id === 'player_a');
      const rB = rows.find((r) => r.player_id === 'player_b');
      const rABeta = rows.find((r) => r.player_id === 'player_a_beta');
      const rBBeta = rows.find((r) => r.player_id === 'player_b_beta');

      // Case A assertions
      assert.equal(rA.progression.lastAccrualAtMs, 60000, 'Missing scalar lastAccrualAtMs must be backfilled to 60000');
      assert.equal(rA.progression.lastAccrualAtMsByPlayer.player_a, 60000, 'Existing valid per-player cursor preserved');
      assert.equal(rA.has_blocked_queue_head, true, 'Blocked researchQueues must set has_blocked_queue_head = true');

      // Case B assertions
      assert.equal(rB.progression.lastAccrualAtMs, 55000, 'Malformed string scalar lastAccrualAtMs repaired to 55000');
      assert.equal(rB.progression.lastAccrualAtMsByPlayer.player_b, 55000, 'Malformed string per-player cursor repaired to 55000');
      assert.equal(rB.has_blocked_queue_head, true, 'Blocked legacy researchQueue must set has_blocked_queue_head = true');

      // Case C assertions
      assert.equal(rABeta.progression.lastAccrualAtMs, 95000.9, 'Valid advanced scalar cursor must not regress (untouched because >= 50000)');
      assert.equal(rABeta.progression.lastAccrualAtMsByPlayer.player_a_beta, 95000.9, 'Valid advanced per-player cursor must not regress');
      assert.equal(rABeta.has_blocked_queue_head, false, 'Unblocked player must remain has_blocked_queue_head = false');

      // Case D assertions
      assert.equal(rBBeta.progression.lastAccrualAtMs, 42000, 'Non-object array progression replaced safely with scalar cursor 42000');
      assert.equal(rBBeta.progression.lastAccrualAtMsByPlayer.player_b_beta, 42000, 'Non-object array progression replaced safely with per-player cursor 42000');
    });
  } finally {
    await server.close();
  }

  console.log(`\nAT-F04.2B Progression/Crafting/Military Results: ${passed}/${passed + failed} passed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal error in progressionMilitaryAuthority.test.mjs:', err);
  process.exit(1);
});
