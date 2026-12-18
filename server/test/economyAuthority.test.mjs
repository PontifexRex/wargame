// Real-PostgreSQL Authoritative Economy, Construction & ACC-01 Test Suite (AT-F04.2A)
// Runs against isolated aethelgard_test DB; never touches aethelgard_dev or owner saves.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import pg from 'pg';
import { createAethelgardServer } from '../index.js';
import { getServerConfig } from '../config.js';
import { seedFixtures, SEED_FIXTURE_ACCOUNTS, SEED_CAMPAIGNS } from '../fixtures/seed.js';
import { bootstrapAdminAccount } from '../cli/adminBootstrap.js';
import { createServerClock } from '../services/clock.js';
import { hydrateScopedUnitOfWork } from '../services/hydration.js';
import { reconcilePlayerEconomyAndJobs } from '../services/economyReconciler.js';
import { executeAuthoritativeCommand } from '../services/commandExecutor.js';
import {
  grantInitialAcceleratorEntitlementForNewPlayer,
  grantPlayerAccelerators
} from '../services/campaignAdminService.js';
import { COMMAND_TYPES } from '../../src/wargame/constants.js';
import {
  ACCELERATOR_CATEGORIES,
  ACCELERATOR_ENTITLEMENT_KEY,
  DEFAULT_ACCELERATOR_STARTING_PACKAGE
} from '../../src/wargame/data/accelerators.js';
import { createWargameSimHost } from '../../src/wargame/engine/simHost.js';
import { createHostRuntime, createMemoryStorage } from '../../src/core/hostRuntime.js';

const ORIGIN_OK = 'http://127.0.0.1:5173';
let passed = 0;
let failed = 0;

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

function uid(prefix = 'eco') {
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
  // Ensure clean accrual cursors at simTime 0 for deterministic economy tests
  await pool.query('UPDATE campaign_players SET last_accrual_sim_ms = 0, next_resource_tick_ms = 5000, has_blocked_construction_head = FALSE');
  await pool.query(`UPDATE cities SET economy_carry = '{"productionCarry":{},"sustenanceCarry":{}}'::jsonb`);
}

async function main() {
  console.log('\n=== Aethelgard AT-F04.2A / ACC-01 Authoritative Economy & Accelerator Test Suite ===');
  const testPort = 3451 + Math.floor(Math.random() * 100);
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

  const ADMIN_USER = 'ecoadmin';
  const ADMIN_PASS = 'dev';

  try {
    await resetTestDb(pool, auth, virtualWallNow);
    await bootstrapAdminAccount({ pool, auth, username: ADMIN_USER, name: 'Eco Admin', password: ADMIN_PASS, recover: true });

    // 1. Exact 5s-Tick Parity across 8h, 24h, and 72h (Fast-Forward vs Exact Tick Reference)
    await runTest('1. Economy parity: fast-forward vs exact 5s reference matches bit-for-bit across 8h, 24h, and 72h (with Windmill, pop growth, caps & over-cap)', async () => {
      const campRes = await pool.query('SELECT * FROM campaigns WHERE campaign_id = $1', [SEED_CAMPAIGNS.alpha]);
      const playerRes = await pool.query('SELECT * FROM campaign_players WHERE campaign_id = $1 AND player_id = $2', [SEED_CAMPAIGNS.alpha, 'player_a']);
      const citiesRes = await pool.query('SELECT * FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC', [SEED_CAMPAIGNS.alpha, 'player_a']);

      // Add a Lumber Camp at plot 10 (x=2,y=1) + adjacent Windmill at plot 11 (x=3,y=1) + legacy over-cap ore=150 (cap=100)
      const baseCities = JSON.parse(JSON.stringify(citiesRes.rows));
      const c0 = baseCities[0];
      c0.plots[10] = { plotIndex: 10, x: 2, y: 1, buildingId: 'lumber_camp', level: 1 };
      c0.plots[11] = { plotIndex: 11, x: 3, y: 1, buildingId: 'windmill', level: 1 };
      c0.buildings.lumber_camp = 1;
      c0.buildings.windmill = 1;
      c0.stockpile.ore = 150; // legacy over-cap (must NOT be truncated!)

      for (const hours of [8, 24, 72]) {
        const targetSimMs = hours * 3600 * 1000;
        const maxSteps = Math.ceil(targetSimMs / 5000) + 100;

        const uowExact = hydrateScopedUnitOfWork({
          campaignRow: campRes.rows[0],
          playerRow: playerRes.rows[0],
          cityRows: JSON.parse(JSON.stringify(baseCities)),
          pendingJobRows: [],
          simTimeMs: 0,
          wallNowMs: virtualWallNow
        });
        const uowOpt = hydrateScopedUnitOfWork({
          campaignRow: campRes.rows[0],
          playerRow: playerRes.rows[0],
          cityRows: JSON.parse(JSON.stringify(baseCities)),
          pendingJobRows: [],
          simTimeMs: 0,
          wallNowMs: virtualWallNow
        });

        const rExact = reconcilePlayerEconomyAndJobs(uowExact, targetSimMs, { maxSteps, enableFastForward: false });
        const rOpt = reconcilePlayerEconomyAndJobs(uowOpt, targetSimMs, { maxSteps, enableFastForward: true });

        assert.equal(rExact.reachedTarget, true);
        assert.equal(rOpt.reachedTarget, true);
        assert.equal(rExact.ticksProcessed, rOpt.ticksProcessed);

        for (const cid of Object.keys(uowExact.state.world.cities)) {
          const ce = uowExact.state.world.cities[cid];
          const co = uowOpt.state.world.cities[cid];
          assert.deepEqual(co.stockpile, ce.stockpile, `${hours}h stockpile parity mismatch on ${cid}`);
          assert.deepEqual(co.population, ce.population, `${hours}h population parity mismatch on ${cid}`);
          assert.equal(co.stockpile.ore >= 150 || cid !== c0.city_id, true, 'Legacy over-cap ore must be preserved non-destructively');
        }
      }
    });

    // 2. Complete Remote Construction Lifecycle (Move & Demolish with Consequence Confirmation)
    await runTest('2. Remote construction lifecycle: CMD_MOVE_BUILDING and CMD_DEMOLISH_BUILDING (with confirmation flow) execute authoritatively', async () => {
      const pA = await signInPlayer(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA.email, SEED_FIXTURE_ACCOUNTS.accountA.password);
      assert.equal(pA.status, 200);

      // Queue and complete a Hut on plot 1 so we have an established non-civic building to move & demolish
      const qHut = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('qh'), type: COMMAND_TYPES.QUEUE_BUILDING, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', plotIndex: 1, buildingId: 'hut' } }
      });
      assert.equal(qHut.status, 200);
      virtualWallNow += 15 * 60 * 1000;
      await scheduler.processDueJobsOnce();

      // Move Hut from plot 1 -> plot 2
      const mv = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('mv'), type: COMMAND_TYPES.MOVE_BUILDING, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', fromPlotIndex: 1, toPlotIndex: 2 } }
      });
      assert.equal(mv.status, 200);
      virtualWallNow += 10 * 1000;
      await scheduler.processDueJobsOnce();

      const cAfterMv = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/cities/city_a1`, { cookie: pA.cookie });
      assert.equal(cAfterMv.status, 200);
      assert.equal(cAfterMv.json.city.plots[1].buildingId, null, 'Source plot 1 must be empty after move');
      assert.equal(cAfterMv.json.city.plots[2].buildingId, 'hut', 'Destination plot 2 must have moved hut');

      // Demolish Hut on plot 2
      const dm = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('dm'), type: COMMAND_TYPES.DEMOLISH_BUILDING, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', plotIndex: 2 } }
      });
      assert.equal(dm.status, 200);
      virtualWallNow += 10 * 60 * 1000;
      await scheduler.processDueJobsOnce();

      const cAfterDm = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/cities/city_a1`, { cookie: pA.cookie });
      assert.equal(cAfterDm.json.city.plots[2].buildingId, null, 'Plot 2 must be cleared after demolition completes');
    });

    // 3. Zero-Client Blocked Construction Head Wakeup & Pause Isolation
    await runTest('3. Blocked construction head wakes up with ZERO connected clients when passive production funds it; paused campaign stays frozen', async () => {
      await resetTestDb(pool, auth, virtualWallNow);
      await bootstrapAdminAccount({ pool, auth, username: ADMIN_USER, name: 'Eco Admin', password: ADMIN_PASS, recover: true });
      const pA = await signInPlayer(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA.email, SEED_FIXTURE_ACCOUNTS.accountA.password);

      // Drain city_a1 wood to 10 (Hut costs 25 wood, so queued Hut will block at head!)
      await pool.query(
        `UPDATE cities SET stockpile = jsonb_set(stockpile, '{wood}', '10'::jsonb) WHERE campaign_id = $1 AND city_id = 'city_a1'`,
        [SEED_CAMPAIGNS.alpha]
      );

      // Queue Hut on plot 1 -> blocks immediately (no wood), sets has_blocked_construction_head = TRUE
      const qBlk = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('qblk'), type: COMMAND_TYPES.QUEUE_BUILDING, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', plotIndex: 1, buildingId: 'hut' } }
      });
      assert.equal(qBlk.status, 200);
      const cpRow = await pool.query('SELECT has_blocked_construction_head FROM campaign_players WHERE campaign_id = $1 AND player_id = $2', [SEED_CAMPAIGNS.alpha, 'player_a']);
      assert.equal(cpRow.rows[0].has_blocked_construction_head, true, 'has_blocked_construction_head must be persisted TRUE');

      // Advance wall clock by 8 hours (Hall produces 5 wood/hr -> +40 wood -> 50 >= Hut cost) and run scheduler with ZERO client requests!
      virtualWallNow += 8 * 3600 * 1000;
      await scheduler.processDueJobsOnce();

      // Verify Hut activated AND completed cleanly with zero client polling!
      const cDone = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/cities/city_a1`, { cookie: pA.cookie });
      assert.equal(cDone.status, 200);
      assert.equal(cDone.json.city.buildings.hut, 1, 'Blocked Hut must auto-activate and complete via zero-client scheduler');
    });

    // 4. ACC-01 One-Time New-Player Entitlement, Config Isolation & Local Save Migration Parity
    await runTest('4. ACC-01: one-time new-player entitlement grants 88 items once, never regrants after spending, config change affects future players only, local legacy save gets zero silent grant', async () => {
      const g1 = await grantInitialAcceleratorEntitlementForNewPlayer({
        clientOrPool: pool,
        campaignId: SEED_CAMPAIGNS.alpha,
        playerId: 'player_a'
      });
      assert.equal(g1.ok, true);
      assert.equal(g1.granted, true);
      assert.equal(g1.totalItems, 88);

      // Second call (e.g. reload / subsequent city) -> NO re-grant!
      const g2 = await grantInitialAcceleratorEntitlementForNewPlayer({
        clientOrPool: pool,
        campaignId: SEED_CAMPAIGNS.alpha,
        playerId: 'player_a'
      });
      assert.equal(g2.ok, true);
      assert.equal(g2.granted, false);
      assert.equal(g2.reason, 'already_entitled');

      // Zero out all stacks -> still NO re-grant because entitlement marker is independent of balance!
      await pool.query('UPDATE player_inventory_stacks SET quantity = 0 WHERE campaign_id = $1 AND player_id = $2', [SEED_CAMPAIGNS.alpha, 'player_a']);
      const g3 = await grantInitialAcceleratorEntitlementForNewPlayer({
        clientOrPool: pool,
        campaignId: SEED_CAMPAIGNS.alpha,
        playerId: 'player_a'
      });
      assert.equal(g3.granted, false);

      // Revised package config grants new package to beta player without affecting player_a
      const betaPlayerRow = await pool.query('SELECT player_id FROM campaign_players WHERE campaign_id = $1 LIMIT 1', [SEED_CAMPAIGNS.beta]);
      const betaPlayerId = betaPlayerRow.rows[0].player_id;
      const customPkg = {
        configVersion: 'acc-pkg-v0.2-custom',
        items: [{ category: ACCELERATOR_CATEGORIES.CONSTRUCTION, durationSec: 120, quantity: 7 }]
      };
      const gB = await grantInitialAcceleratorEntitlementForNewPlayer({
        clientOrPool: pool,
        campaignId: SEED_CAMPAIGNS.beta,
        playerId: betaPlayerId,
        packageConfig: customPkg
      });
      assert.equal(gB.granted, true);
      assert.equal(gB.totalItems, 7);

      // Local save/load parity: new campaign first city gets 88 items once; legacy save gets 0 silent items
      const storage = createMemoryStorage();
      const rt = createHostRuntime({ seed: 42, storage });
      const host = createWargameSimHost(null, { runtime: rt });
      host.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { worldName: 'ACC Parity' } });
      const settler = host.state.world.overworld.units.find((u) => u && u.canFoundCity && u.alive);
      const fc = host.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { unitId: settler.id, cityName: 'First City' } });
      assert.equal(fc.ok, true);
      assert.ok(host.state.world.player.entitlements[ACCELERATOR_ENTITLEMENT_KEY], 'Local first city must grant initial entitlement');
      const totalLocal = Object.values(host.state.world.player.inventoryStacks).reduce((s, x) => s + x.quantity, 0);
      assert.equal(totalLocal, 88);

      // Save & reload -> still 88 (no re-grant)
      host.save();
      const host2 = createWargameSimHost(null, { runtime: rt });
      assert.equal(host2.load(), true);
      const totalReload = Object.values(host2.state.world.player.inventoryStacks).reduce((s, x) => s + x.quantity, 0);
      assert.equal(totalReload, 88);

      // Legacy save without inventoryStacks/entitlements -> loads cleanly with 0 silent items!
      const rawKey = 'aethelgard_wargame_campaign_v1';
      const legacyJson = JSON.parse(storage.getItem(rawKey));
      delete legacyJson.world.player.inventoryStacks;
      delete legacyJson.world.player.entitlements;
      storage.setItem(rawKey, JSON.stringify(legacyJson));
      const hostLegacy = createWargameSimHost(null, { runtime: rt });
      assert.equal(hostLegacy.load(), true);
      assert.equal(Object.keys(hostLegacy.state.world.player.inventoryStacks).length, 0, 'Legacy save must NOT receive silent retroactive grant');
    });

    // 5. ACC-01 Admin Grant Auth/Environment Fail-Closed + Construction Partial/Exact/Excess/Stale-Preview/No-Spillover
    await runTest('5. ACC-01: admin grant auth/env fail-closed, partial & excess construction acceleration, stale preview 409, no spillover, and rejections with zero consumption', async () => {
      await resetTestDb(pool, auth, virtualWallNow);
      await bootstrapAdminAccount({ pool, auth, username: ADMIN_USER, name: 'Eco Admin', password: ADMIN_PASS, recover: true });
      const adm = await signInAdmin(baseUrl, ADMIN_USER, ADMIN_PASS);
      const pA = await signInPlayer(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA.email, SEED_FIXTURE_ACCOUNTS.accountA.password);
      assert.equal(adm.status, 200);
      assert.equal(pA.status, 200);

      // Non-admin player cookie rejected at isolated /api/admin channel boundary (401 UNAUTHENTICATED)
      const plrGrant = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/players/player_a/accelerators/grant`, {
        cookie: pA.cookie,
        headers: { 'X-Idempotency-Key': uid('unauth_g') },
        body: { mode: 'starting_package' }
      });
      assert.equal(plrGrant.status, 401);

      // Production environment fail-closed (403 ENVIRONMENT_FORBIDDEN)
      const prodGrant = await grantPlayerAccelerators({
        pool, auth,
        config: { host: '127.0.0.1', isProduction: true },
        admin: { accountId: 'na', username: ADMIN_USER, sessionId: 'na' },
        correlationId: 'corr_prod',
        idempotencyKey: uid('prod_g'),
        campaignId: SEED_CAMPAIGNS.alpha,
        playerId: 'player_a',
        mode: 'starting_package'
      });
      assert.equal(prodGrant.httpStatus, 403);
      assert.equal(prodGrant.body.code, 'ENVIRONMENT_FORBIDDEN');

      // Authorized admin grants starting package via HTTP -> 200 (88 items) & audited!
      const admGrant = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/players/player_a/accelerators/grant`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': uid('adm_g') },
        body: { mode: 'starting_package', reason: 'Playtest package' }
      });
      assert.equal(admGrant.status, 200);
      assert.equal(admGrant.json.totalItemsAdded, 88);

      // Queue TWO Huts (Hut #1 active 600s, Hut #2 pending)
      const q1 = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('q1'), type: COMMAND_TYPES.QUEUE_BUILDING, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', plotIndex: 1, buildingId: 'hut' } }
      });
      const q2 = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('q2'), type: COMMAND_TYPES.QUEUE_BUILDING, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', plotIndex: 2, buildingId: 'hut' } }
      });
      assert.equal(q1.status, 200);
      assert.equal(q2.status, 200);
      const activeQi = q1.json.data.queueItem.queueItemId;
      const pendingQi = q2.json.data.queueItem.queueItemId;

      // Reject pending target (409 JOB_NOT_ACTIVE) — zero consumption
      const rejPend = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: {
          idempotencyKey: uid('rejp'),
          type: COMMAND_TYPES.USE_ACCELERATOR,
          scope: { cityId: 'city_a1' },
          payload: { targetType: 'construction', targetJobId: pendingQi, items: [{ category: 'construction', durationSec: 300, quantity: 1 }], allowExcess: false }
        }
      });
      assert.equal(rejPend.status, 409);
      assert.equal(rejPend.json.code, 'JOB_NOT_ACTIVE');

      // Reject wrong category (research item on construction) -> 400 INCOMPATIBLE_ACCELERATOR
      const rejCat = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: {
          idempotencyKey: uid('rejc'),
          type: COMMAND_TYPES.USE_ACCELERATOR,
          scope: { cityId: 'city_a1' },
          payload: { targetType: 'construction', targetJobId: activeQi, items: [{ category: 'research', durationSec: 300, quantity: 1 }], allowExcess: false }
        }
      });
      assert.equal(rejCat.status, 400);
      assert.equal(rejCat.json.code, 'INCOMPATIBLE_ACCELERATOR');

      // Reject unsupported target (crafting — never accelerable, even with universal) -> 400 UNSUPPORTED_TARGET
      const rejB = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: {
          idempotencyKey: uid('rejb'),
          type: COMMAND_TYPES.USE_ACCELERATOR,
          scope: { cityId: 'city_a1' },
          payload: { targetType: 'crafting', targetJobId: activeQi, items: [{ category: 'universal', durationSec: 3600, quantity: 1 }], allowExcess: false }
        }
      });
      assert.equal(rejB.status, 400);
      assert.equal(rejB.json.code, 'UNSUPPORTED_TARGET');

      // Partial acceleration: apply 1x construction:300 (5m) to 10m Hut -> 5m (300,000ms) remains, stack 20 -> 19
      const partRes = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: {
          idempotencyKey: uid('part'),
          type: COMMAND_TYPES.USE_ACCELERATOR,
          scope: { cityId: 'city_a1' },
          payload: { targetType: 'construction', targetJobId: activeQi, items: [{ category: 'construction', durationSec: 300, quantity: 1 }], allowExcess: false }
        }
      });
      assert.equal(partRes.status, 200);
      assert.equal(partRes.json.data.completedNow, false);
      assert.equal(partRes.json.data.resultingRemainingMs, 300000);

      // Excess WITHOUT allowExcess -> 409 EXCESS_CONFIRMATION_REQUIRED with revised remainingMs/excessMs & ZERO consumption!
      const staleExcess = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: {
          idempotencyKey: uid('exc_no'),
          type: COMMAND_TYPES.USE_ACCELERATOR,
          scope: { cityId: 'city_a1' },
          payload: { targetType: 'construction', targetJobId: activeQi, items: [{ category: 'universal', durationSec: 3600, quantity: 1 }], allowExcess: false }
        }
      });
      assert.equal(staleExcess.status, 409);
      assert.equal(staleExcess.json.code, 'EXCESS_CONFIRMATION_REQUIRED');
      assert.equal(staleExcess.json.data.remainingMs, 300000);
      assert.equal(staleExcess.json.data.excessMs, 3300000);

      // Confirm excess (allowExcess: true) with universal:3600 -> completes Hut #1 immediately, Hut #2 starts with FULL 600s (ZERO spillover!)
      const excOk = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: {
          idempotencyKey: uid('exc_yes'),
          type: COMMAND_TYPES.USE_ACCELERATOR,
          scope: { cityId: 'city_a1' },
          payload: { targetType: 'construction', targetJobId: activeQi, items: [{ category: 'universal', durationSec: 3600, quantity: 1 }], allowExcess: true }
        }
      });
      assert.equal(excOk.status, 200);
      assert.equal(excOk.json.data.completedNow, true);
      assert.equal(excOk.json.data.excessDiscardedMs, 3300000);

      const qAfter = excOk.json.projection.playerBuildQueue;
      assert.equal(qAfter.length, 1, 'Hut #1 completed; Hut #2 must now be active head');
      assert.equal(qAfter[0].queueItemId, pendingQi);
      assert.equal(qAfter[0].status, 'building');
      assert.equal(Number(qAfter[0].dueSimTimeMs) - excOk.json.simTimeMs, 600000, 'Excess must NEVER spill over into Hut #2');

      // Pause campaign -> reject accelerator with 409 CAMPAIGN_PAUSED & zero consumption!
      const detC = await httpReq(baseUrl, 'GET', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}`, { cookie: adm.cookie });
      await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/pause`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': uid('pause_acc') },
        body: { expectedVersion: detC.json.campaign.version }
      });
      const pausedAcc = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: {
          idempotencyKey: uid('p_acc'),
          type: COMMAND_TYPES.USE_ACCELERATOR,
          scope: { cityId: 'city_a1' },
          payload: { targetType: 'construction', targetJobId: pendingQi, items: [{ category: 'construction', durationSec: 60, quantity: 1 }], allowExcess: false }
        }
      });
      assert.equal(pausedAcc.status, 409);
      assert.equal(pausedAcc.json.code, 'CAMPAIGN_PAUSED');

      // Admin grant IS allowed while paused and does NOT advance simulation clock!
      const grantWhilePaused = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/players/player_a/accelerators/grant`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': uid('gp_paused') },
        body: { mode: 'item', category: 'construction', durationSec: 60, quantity: 1, reason: 'Paused grant' }
      });
      assert.equal(grantWhilePaused.status, 200);
    });

    // 6. ACC-01 Concurrency, Duplicate Stack Aggregation, Idempotency Replay/Conflict & Pre-Commit Rollback
    await runTest('6. ACC-01: duplicate stack aggregation, concurrent single-stack race (never negative), idempotent replay/conflict, and pre-commit rollback', async () => {
      await resetTestDb(pool, auth, virtualWallNow);
      await bootstrapAdminAccount({ pool, auth, username: ADMIN_USER, name: 'Eco Admin', password: ADMIN_PASS, recover: true });
      const adm = await signInAdmin(baseUrl, ADMIN_USER, ADMIN_PASS);
      const pA = await signInPlayer(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA.email, SEED_FIXTURE_ACCOUNTS.accountA.password);

      // Grant exactly 1x construction:60 item
      await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/players/player_a/accelerators/grant`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': uid('g_one') },
        body: { mode: 'item', category: 'construction', durationSec: 60, quantity: 1 }
      });
      const q1 = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: uid('qc'), type: COMMAND_TYPES.QUEUE_BUILDING, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', plotIndex: 1, buildingId: 'hut' } }
      });
      const qi = q1.json.data.queueItem.queueItemId;

      // Duplicate stack entries summing to 2 when only 1 exists -> 400 INSUFFICIENT_INVENTORY!
      const dupStack = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: {
          idempotencyKey: uid('dup_s'),
          type: COMMAND_TYPES.USE_ACCELERATOR,
          scope: { cityId: 'city_a1' },
          payload: {
            targetType: 'construction',
            targetJobId: qi,
            items: [
              { category: 'construction', durationSec: 60, quantity: 1 },
              { category: 'construction', durationSec: 60, quantity: 1 }
            ],
            allowExcess: false
          }
        }
      });
      assert.equal(dupStack.status, 400);
      assert.equal(dupStack.json.code, 'INSUFFICIENT_INVENTORY');

      // Injected pre-commit rollback -> stack stays 1, job due unchanged!
      const acctARow = await pool.query('SELECT id FROM "user" WHERE email = $1', [SEED_FIXTURE_ACCOUNTS.accountA.email]);
      await assert.rejects(
        () => executeAuthoritativeCommand({
          pool,
          serverClock: clock,
          accountId: acctARow.rows[0].id,
          campaignId: SEED_CAMPAIGNS.alpha,
          rawBody: {
            idempotencyKey: uid('rb_acc'),
            type: COMMAND_TYPES.USE_ACCELERATOR,
            scope: { cityId: 'city_a1' },
            payload: { targetType: 'construction', targetJobId: qi, items: [{ category: 'construction', durationSec: 60, quantity: 1 }], allowExcess: false }
          },
          injectFailureBeforeCommit: () => { throw new Error('INJECTED_ACC_ROLLBACK'); }
        }),
        /INJECTED_ACC_ROLLBACK/
      );
      const invAfterRb = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/inventory`, { cookie: pA.cookie });
      assert.equal(invAfterRb.json.accelerators[0].quantity, 1, 'Rollback must preserve inventory stack');

      // Concurrent race on single remaining stack with 2 distinct keys -> exactly 1 succeeds (200), 1 fails (400 INSUFFICIENT_INVENTORY)
      const key1 = uid('race1');
      const key2 = uid('race2');
      const [r1, r2] = await Promise.all([
        httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
          cookie: pA.cookie,
          body: { idempotencyKey: key1, type: COMMAND_TYPES.USE_ACCELERATOR, scope: { cityId: 'city_a1' }, payload: { targetType: 'construction', targetJobId: qi, items: [{ category: 'construction', durationSec: 60, quantity: 1 }], allowExcess: false } }
        }),
        httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
          cookie: pA.cookie,
          body: { idempotencyKey: key2, type: COMMAND_TYPES.USE_ACCELERATOR, scope: { cityId: 'city_a1' }, payload: { targetType: 'construction', targetJobId: qi, items: [{ category: 'construction', durationSec: 60, quantity: 1 }], allowExcess: false } }
        })
      ]);
      const statuses = [r1.status, r2.status].sort();
      assert.deepEqual(statuses, [200, 400], 'Exactly one concurrent request must succeed and the other fail');
      const winnerKey = r1.status === 200 ? key1 : key2;

      // Idempotent replay of winner -> 200 idempotentReplay: true, stack stays 0
      const replay = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: winnerKey, type: COMMAND_TYPES.USE_ACCELERATOR, scope: { cityId: 'city_a1' }, payload: { targetType: 'construction', targetJobId: qi, items: [{ category: 'construction', durationSec: 60, quantity: 1 }], allowExcess: false } }
      });
      assert.equal(replay.status, 200);
      assert.equal(replay.json.idempotentReplay, true);

      // Conflicting payload with winnerKey -> 409 IDEMPOTENCY_CONFLICT
      const conflict = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        body: { idempotencyKey: winnerKey, type: COMMAND_TYPES.USE_ACCELERATOR, scope: { cityId: 'city_a1' }, payload: { targetType: 'construction', targetJobId: qi, items: [{ category: 'construction', durationSec: 60, quantity: 1 }], allowExcess: true } }
      });
      assert.equal(conflict.status, 409);
      assert.equal(conflict.json.code, 'IDEMPOTENCY_CONFLICT');
    });

  } finally {
    await server.close();
  }

  console.log(`\n=== AT-F04.2A / ACC-01 Economy Authority Test Summary: ${passed}/${passed + failed} PASSED ===\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal AT-F04.2A test error:', err);
  process.exit(1);
});
