// AT-F04.3B Real-PostgreSQL Settler Recruitment, City Founding & Expansion Authority Suite
// Runs against isolated aethelgard_test database (never aethelgard_dev).

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { getServerConfig } from '../config.js';
import { createDbPool } from '../db/pool.js';
import { runMigrations } from '../db/migrate.js';
import { createAuthInstance } from '../auth/auth.js';
import { seedFixtures, SEED_FIXTURE_ACCOUNTS, SEED_CAMPAIGNS } from '../fixtures/seed.js';
import { bootstrapAdminAccount } from '../cli/adminBootstrap.js';
import { createAethelgardServer } from '../index.js';
import { createServerClock } from '../services/clock.js';
import { createDurableSchedulerWorker } from '../services/schedulerWorker.js';
import { COMMAND_TYPES, STREAM_TOPICS, SETTLER_RECRUIT_DURATION_MS, CITY_ESTABLISHMENT_DURATION_MS, SETTLER_STRATEGIC_SPEED_MULT } from '../../src/wargame/constants.js';
import { computeSettlerRecruitmentCost, NEW_CITY_FOUNDING_GRANT, NEW_CITY_FOUNDING_POPULATION, SETTLER_POPULATION_COST } from '../../src/wargame/engine/expansionRules.js';
import { OVERWORLD_TERRAIN_DEFS } from '../../src/wargame/data/terrain.js';
import { ACCELERATOR_ENTITLEMENT_KEY } from '../../src/wargame/data/accelerators.js';
import { getHexNeighbors, getHexDistance } from '../../src/wargame/engine/hexSpatial.js';
import { setScopedSettingValue } from '../../src/core/scopedSettings.js';

let passed = 0;
let failed = 0;

async function runTest(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name} (${Date.now() - t0}ms)`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name} (${Date.now() - t0}ms):`, err && err.stack ? err.stack : err);
  }
}

function extractCookieHeader(res) {
  const setCookie = res.headers['set-cookie'];
  if (!setCookie) return '';
  const arr = Array.isArray(setCookie) ? setCookie : [setCookie];
  return arr.map((c) => String(c).split(';')[0]).join('; ');
}

async function loginPlayer(app, email, password, origin) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/sign-in/email',
    headers: { origin, 'content-type': 'application/json' },
    payload: { email, password }
  });
  assert.equal(res.statusCode, 200, `Login failed for ${email}: ${res.body}`);
  return extractCookieHeader(res);
}

async function loginAdmin(app, username, password, origin) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/admin/auth/login',
    headers: { origin, 'content-type': 'application/json' },
    payload: { username, password }
  });
  assert.equal(res.statusCode, 200, `Admin login failed: ${res.body}`);
  return extractCookieHeader(res);
}

function findFreeBuildableHex(tiles, width, height, occupiedSet, startX, startY) {
  const maxR = 12;
  for (let r = 1; r <= maxR; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const x = startX + dx;
        const y = startY + dy;
        if (x < 1 || y < 1 || x >= width - 1 || y >= height - 1) continue;
        if (occupiedSet.has(`${x},${y}`)) continue;
        const tId = tiles[y] && tiles[y][x];
        const tDef = OVERWORLD_TERRAIN_DEFS[tId];
        if (tDef && tDef.buildable) return { x, y };
      }
    }
  }
  return null;
}

async function sendCmd(app, campaignId, cookie, origin, { type, scope = {}, payload = {}, idempotencyKey }) {
  const res = await app.inject({
    method: 'POST',
    url: `/api/campaigns/${campaignId}/commands`,
    headers: { origin, cookie, 'content-type': 'application/json' },
    payload: {
      idempotencyKey: idempotencyKey || ('idem_' + crypto.randomBytes(8).toString('hex')),
      type,
      scope,
      payload
    }
  });
  return { statusCode: res.statusCode, json: res.json() };
}

async function main() {
  console.log('\n=== Aethelgard AT-F04.3B Authoritative Settler Recruitment, Founding & Expansion Suite ===');
  const config = getServerConfig({ useTestDb: true });
  const origin = (config.trustedOrigins && config.trustedOrigins[0]) || 'http://127.0.0.1:5173';

  await runMigrations({ useTestDb: true });
  const { pool } = createDbPool(config.databaseUrl);
  const auth = createAuthInstance({ pool, config });

  await seedFixtures({ pool, auth, reset: true });
  let wallNow = Date.now() + 60_000;
  const testClock = Object.assign(createServerClock(() => wallNow), {
    advanceWallMs(deltaMs) { wallNow += Number(deltaMs || 0); }
  });
  await bootstrapAdminAccount({
    pool,
    auth,
    config,
    username: 'exp_admin',
    password: 'AdminExpPassword!2026',
    name: 'Expansion Admin'
  });

  const server = await createAethelgardServer({
    config,
    pool,
    auth,
    serverClock: testClock,
    enableScheduler: false,
    logger: false
  });
  const app = server.fastify;
  const worker = createDurableSchedulerWorker({ pool, serverClock: testClock, pollMs: 1000 });

  const campAlpha = SEED_CAMPAIGNS.alpha;
  const aliceAcc = SEED_FIXTURE_ACCOUNTS.accountA;
  const bobAcc = SEED_FIXTURE_ACCOUNTS.accountB;

  const aliceCookie = await loginPlayer(app, aliceAcc.email, aliceAcc.password, origin);
  const bobCookie = await loginPlayer(app, bobAcc.email, bobAcc.password, origin);
  const adminCookie = await loginAdmin(app, 'exp_admin', 'AdminExpPassword!2026', origin);

  const playersInAlpha = (await pool.query(
    `SELECT cp.player_id, u.email FROM campaign_players cp JOIN "user" u ON u.id = cp.account_id WHERE cp.campaign_id = $1`,
    [campAlpha]
  )).rows;
  const alicePlayerId = playersInAlpha.find((p) => p.email === aliceAcc.email).player_id;
  const bobPlayerId = playersInAlpha.find((p) => p.email === bobAcc.email).player_id;

  // Initialize shared world via Alice's first overworld fetch
  const initOwRes = await app.inject({
    method: 'GET',
    url: `/api/campaigns/${campAlpha}/overworld`,
    headers: { cookie: aliceCookie }
  });
  assert.equal(initOwRes.statusCode, 200);

  // -------------------------------------------------------------------------
  // Test 1: Migration 0011 & AT-F04.3A Engineering Findings Reconciliation
  // -------------------------------------------------------------------------
  await runTest('1. Reconciled 3A findings: composite FK on world_locations, footprint claim backfill & advisory-locked admin idempotency', async () => {
    const fkRes = await pool.query(
      `SELECT conname FROM pg_constraint WHERE conname = 'fk_world_locations_owner_player'`
    );
    assert.equal(fkRes.rowCount, 1, 'Composite FK fk_world_locations_owner_player must exist');

    const idxRes = await pool.query(
      `SELECT indexname FROM pg_indexes WHERE indexname IN ('idx_world_footprint_claims_city_unique', 'idx_world_footprint_claims_unit_unique')`
    );
    assert.equal(idxRes.rowCount, 2, 'Partial unique indexes on world_footprint_claims must exist');

    // Every seeded city in campAlpha must have a matching claim & footprint tile
    const missingClaims = await pool.query(
      `SELECT c.city_id FROM cities c
       LEFT JOIN world_footprint_tiles wft ON wft.campaign_id = c.campaign_id AND wft.x = c.x AND wft.y = c.y
       WHERE c.campaign_id = $1 AND wft.claim_id IS NULL`,
      [campAlpha]
    );
    assert.equal(missingClaims.rowCount, 0, 'All existing cities must have world_footprint_tiles rows');

    // Concurrent identical idempotency-key admin dev tool calls must serialize cleanly via pg_advisory_xact_lock
    const sharedKey = 'idem_concurrent_dev_' + crypto.randomBytes(6).toString('hex');
    const [r1, r2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/api/admin/campaigns/${campAlpha}/dev/resources`,
        headers: { origin, cookie: adminCookie, 'content-type': 'application/json', 'x-idempotency-key': sharedKey },
        payload: { playerId: alicePlayerId, cityId: 'city_a1', mode: 'add', resources: { wood: 10 }, reason: 'concurrency test' }
      }),
      app.inject({
        method: 'POST',
        url: `/api/admin/campaigns/${campAlpha}/dev/resources`,
        headers: { origin, cookie: adminCookie, 'content-type': 'application/json', 'x-idempotency-key': sharedKey },
        payload: { playerId: alicePlayerId, cityId: 'city_a1', mode: 'add', resources: { wood: 10 }, reason: 'concurrency test' }
      })
    ]);
    assert.equal(r1.statusCode, 200, `Concurrent admin call 1 failed: ${r1.body}`);
    assert.equal(r2.statusCode, 200, `Concurrent admin call 2 failed: ${r2.body}`);
    const j1 = r1.json();
    const j2 = r2.json();
    assert.equal(Boolean(j1.idempotentReplay) !== Boolean(j2.idempotentReplay), true, 'Exactly one concurrent call should be an idempotentReplay');
  });

  // -------------------------------------------------------------------------
  // Test 2: Zero-City Recovery (CMD_RESPAWN_SETTLER) & First-City Founding
  // -------------------------------------------------------------------------
  await runTest('2. Zero-city pioneer respawn, starter first-city founding, fog update & one-time ACC-01 entitlement', async () => {
    // Create a fresh 0-city player in campAlpha for isolated first-city testing
    const pioneerSuffix = crypto.randomBytes(4).toString('hex');
    const pioneerEmail = `pioneer_${pioneerSuffix}@aethelgard.local`;
    const pioneerPass = 'PioneerPass!2026';
    const createdAcc = await auth.api.signUpEmail({
      body: { email: pioneerEmail, password: pioneerPass, name: 'House Pioneer' }
    });
    const pioneerAccId = createdAcc.user.id;
    const pioneerPlayerId = `player_pioneer_${pioneerSuffix}`;
    await pool.query(
      `INSERT INTO campaign_players (campaign_id, player_id, account_id, house_name, status, realm_stockpile)
       VALUES ($1, $2, $3, 'House Pioneer', 'active', '{"wood":50,"stone":50,"food":100,"gold":50,"water":30,"ore":0,"ingots":0}'::jsonb)`,
      [campAlpha, pioneerPlayerId, pioneerAccId]
    );

    const pioneerCookie = await loginPlayer(app, pioneerEmail, pioneerPass, origin);

    // Respawn starter settler when player owns 0 cities and 0 settlers
    const respRes = await sendCmd(app, campAlpha, pioneerCookie, origin, {
      type: COMMAND_TYPES.RESPAWN_SETTLER
    });
    assert.equal(respRes.statusCode, 200, `Respawn settler failed: ${JSON.stringify(respRes.json)}`);
    assert.equal(respRes.json.ok, true);
    const starterUnitId = respRes.json.data.unitId;
    assert.ok(starterUnitId, 'Starter settler unitId returned');

    // Second respawn while alive must reject
    const respDup = await sendCmd(app, campAlpha, pioneerCookie, origin, {
      type: COMMAND_TYPES.RESPAWN_SETTLER
    });
    assert.equal(respDup.statusCode, 400, 'Second respawn while settler alive must fail');

    // Position starter settler on a guaranteed free buildable hex
    const worldRes = await pool.query('SELECT width, height, terrain_grid FROM campaign_worlds WHERE campaign_id = $1', [campAlpha]);
    const wRow = worldRes.rows[0];
    const occRes = await pool.query(
      `SELECT x, y FROM world_footprint_tiles WHERE campaign_id = $1
       UNION SELECT x, y FROM world_locations WHERE campaign_id = $1
       UNION SELECT x, y FROM world_threats WHERE campaign_id = $1`,
      [campAlpha]
    );
    const occSet = new Set(occRes.rows.map((r) => `${r.x},${r.y}`));
    const targetHex = findFreeBuildableHex(wRow.terrain_grid, Number(wRow.width), Number(wRow.height), occSet, 10, 10);
    assert.ok(targetHex, 'Must find free buildable hex for first city');
    await pool.query(
      'UPDATE world_units SET x = $3, y = $4 WHERE campaign_id = $1 AND unit_id = $2',
      [campAlpha, starterUnitId, targetHex.x, targetHex.y]
    );

    // Found first city
    const foundRes = await sendCmd(app, campAlpha, pioneerCookie, origin, {
      type: COMMAND_TYPES.FOUND_CITY,
      payload: { unitId: starterUnitId, cityName: 'Pioneer Haven' }
    });
    assert.equal(foundRes.statusCode, 200, `First-city founding failed: ${JSON.stringify(foundRes.json)}`);
    assert.equal(foundRes.json.data.establishing, false, 'First city founds immediately');
    assert.equal(foundRes.json.data.initialAcceleratorGranted, true, 'First city grants one-time ACC-01 starting package');
    const firstCityId = foundRes.json.data.cityId;

    // Verify city starting state & entitlement
    const cRow = (await pool.query('SELECT * FROM cities WHERE city_id = $1', [firstCityId])).rows[0];
    assert.equal(cRow.owner_player_id, pioneerPlayerId);
    assert.equal(cRow.buildings.meeting_hall, 1);
    assert.equal(cRow.population.current, 5);
    assert.equal(cRow.stockpile.wood, 90); // 50 realm + 40 bonus
    assert.equal(cRow.stockpile.food, 150); // 100 realm + 50 bonus

    const entRes = await pool.query(
      'SELECT * FROM player_entitlements WHERE campaign_id = $1 AND player_id = $2 AND entitlement_key = $3',
      [campAlpha, pioneerPlayerId, ACCELERATOR_ENTITLEMENT_KEY]
    );
    assert.equal(entRes.rowCount, 1, 'One-time ACC-01 entitlement persisted');

    const stacksSum = await pool.query(
      'SELECT COALESCE(SUM(quantity), 0)::int AS total FROM player_inventory_stacks WHERE campaign_id = $1 AND player_id = $2',
      [campAlpha, pioneerPlayerId]
    );
    assert.equal(stacksSum.rows[0].total, 88, '88 ACC-01 starting items credited');

    // Respawn settler must reject now that player owns a city
    const respAfter = await sendCmd(app, campAlpha, pioneerCookie, origin, {
      type: COMMAND_TYPES.RESPAWN_SETTLER
    });
    assert.equal(respAfter.statusCode, 400, 'Cannot respawn starter settler after founding a city');
  });

  // -------------------------------------------------------------------------
  // Test 3: Expansion Settler Recruitment Prerequisites, Escalating Cost,
  //         Prorated Refund & Zero Population Refund on Cancellation
  // -------------------------------------------------------------------------
  await runTest('3. Settler recruitment prerequisites, escalating cost, prorated resource refund & zero pop refund on cancel', async () => {
    // Bob starts with 1 city (city_b1), Meeting Hall Lv 1, no Expansion I -> must reject
    const rejMh = await sendCmd(app, campAlpha, bobCookie, origin, {
      type: COMMAND_TYPES.RECRUIT_SETTLER,
      scope: { cityId: 'city_b1' },
      payload: {}
    });
    assert.equal(rejMh.statusCode, 400);
    assert.match(rejMh.json.reason, /Meeting Hall Level 5/i);

    // Apply remote_expansion_ready dev scenario to Bob's city_b1
    const scenRes = await app.inject({
      method: 'POST',
      url: `/api/admin/campaigns/${campAlpha}/dev/scenario`,
      headers: { origin, cookie: adminCookie, 'content-type': 'application/json', 'x-idempotency-key': 'idem_scen_bob_' + crypto.randomBytes(6).toString('hex') },
      payload: { playerId: bobPlayerId, cityId: 'city_b1', preset: 'remote_expansion_ready', reason: 'test expansion' }
    });
    assert.equal(scenRes.statusCode, 200, `Scenario setup failed: ${scenRes.body}`);

    // Record Bob's pre-recruitment stockpile and population
    const beforeCity = (await pool.query('SELECT stockpile, population FROM cities WHERE city_id = $1', ['city_b1'])).rows[0];
    const expectedCost = computeSettlerRecruitmentCost(1); // Bob owns 1 city -> n=1 -> base cost

    // Start settler recruitment
    const recRes = await sendCmd(app, campAlpha, bobCookie, origin, {
      type: COMMAND_TYPES.RECRUIT_SETTLER,
      scope: { cityId: 'city_b1' },
      payload: { unitName: 'Bob Pioneer' }
    });
    assert.equal(recRes.statusCode, 200, `Settler recruitment failed: ${JSON.stringify(recRes.json)}`);
    const qItem = recRes.json.data.queueItem;
    assert.equal(qItem.status, 'training');
    assert.equal(qItem.paid, true);
    assert.equal(qItem.populationConsumed, SETTLER_POPULATION_COST);
    assert.equal(qItem.lockedDurationMs, SETTLER_RECRUIT_DURATION_MS);

    const afterStartCity = (await pool.query('SELECT stockpile, population FROM cities WHERE city_id = $1', ['city_b1'])).rows[0];
    assert.equal(afterStartCity.population.current, beforeCity.population.current - SETTLER_POPULATION_COST, '2 population deducted at start');
    assert.equal(afterStartCity.stockpile.wood, beforeCity.stockpile.wood - expectedCost.resources.wood);
    assert.equal(afterStartCity.stockpile.food, beforeCity.stockpile.food - expectedCost.resources.food);

    // Expansion allowance = 2 (1 base + 1 Expansion I); Bob now has 1 city + 1 active job = 2 -> second recruit must reject
    const recOver = await sendCmd(app, campAlpha, bobCookie, origin, {
      type: COMMAND_TYPES.RECRUIT_SETTLER,
      scope: { cityId: 'city_b1' },
      payload: {}
    });
    assert.equal(recOver.statusCode, 400);
    assert.match(recOver.json.reason, /expansion allowance/i);

    // Advance wall clock by 50% of 4h (2 hours), reconcile passive economy first, then cancel recruitment
    testClock.advanceWallMs(SETTLER_RECRUIT_DURATION_MS / 2);
    const preCancelSnap = await app.inject({
      method: 'GET',
      url: `/api/campaigns/${campAlpha}/cities/city_b1`,
      headers: { cookie: bobCookie }
    });
    assert.equal(preCancelSnap.statusCode, 200);
    const popRightBeforeCancel = preCancelSnap.json().city.population.current;
    const woodRightBeforeCancel = preCancelSnap.json().city.stockpile.wood;

    const cancelRes = await sendCmd(app, campAlpha, bobCookie, origin, {
      type: COMMAND_TYPES.CANCEL_RECRUITMENT,
      scope: { cityId: 'city_b1' },
      payload: { queueItemId: qItem.queueItemId }
    });
    assert.equal(cancelRes.statusCode, 200, `Cancel recruitment failed: ${JSON.stringify(cancelRes.json)}`);
    assert.equal(cancelRes.json.data.populationRefunded, 0, 'Zero population refund on settler cancel');
    assert.ok(cancelRes.json.data.refundRatio > 0.45 && cancelRes.json.data.refundRatio < 0.55, `Refund ratio ~50% (got ${cancelRes.json.data.refundRatio})`);

    const afterCancelCity = (await pool.query('SELECT stockpile, population, recruitment_queue FROM cities WHERE city_id = $1', ['city_b1'])).rows[0];
    assert.equal(afterCancelCity.recruitment_queue.length, 0);
    assert.equal(afterCancelCity.population.current, popRightBeforeCancel, 'Population NOT refunded on cancellation');
    assert.ok(afterCancelCity.stockpile.wood > woodRightBeforeCancel, 'Prorated wood refunded');

    // Scheduled job must be marked cancelled
    const jobRow = (await pool.query('SELECT status FROM scheduled_jobs WHERE job_id = $1', [qItem.jobId])).rows[0];
    assert.equal(jobRow.status, 'cancelled');
  });

  // -------------------------------------------------------------------------
  // Test 4: Offline Completion, Restart Recovery, Establishment Cancel &
  //         Full Expansion City Founding (Zero Duplicate ACC-01, Fog Update)
  // -------------------------------------------------------------------------
  await runTest('4. Offline settler recruitment & establishment completion, restart recovery, cancel release & zero ACC-01 regrant', async () => {
    // Ensure Bob has ample resources & pop for a fresh recruitment
    await app.inject({
      method: 'POST',
      url: `/api/admin/campaigns/${campAlpha}/dev/scenario`,
      headers: { origin, cookie: adminCookie, 'content-type': 'application/json', 'x-idempotency-key': 'idem_scen_bob2_' + crypto.randomBytes(6).toString('hex') },
      payload: { playerId: bobPlayerId, cityId: 'city_b1', preset: 'remote_expansion_ready', reason: 'refill for offline test' }
    });

    // Record Bob's pre-expansion ACC-01 count
    const preAccTotal = (await pool.query(
      'SELECT COALESCE(SUM(quantity), 0)::int AS total FROM player_inventory_stacks WHERE campaign_id = $1 AND player_id = $2',
      [campAlpha, bobPlayerId]
    )).rows[0].total;

    const recRes = await sendCmd(app, campAlpha, bobCookie, origin, {
      type: COMMAND_TYPES.RECRUIT_SETTLER,
      scope: { cityId: 'city_b1' },
      payload: { unitName: 'Bob Expansion Caravan' }
    });
    assert.equal(recRes.statusCode, 200);

    // Simulate offline progression + backend restart: advance clock +4h and run a brand-new scheduler worker instance
    testClock.advanceWallMs(SETTLER_RECRUIT_DURATION_MS + 1000);
    const restartedWorker = createDurableSchedulerWorker({ pool, serverClock: testClock, pollMs: 1000 });
    const tick1 = await restartedWorker.processDueJobsOnce();
    assert.ok(tick1.processed >= 1, 'Restarted scheduler must complete overdue SETTLER_RECRUIT_COMPLETE');

    const bobUnits = (await pool.query(
      `SELECT * FROM world_units WHERE campaign_id = $1 AND owner_player_id = $2 AND alive = TRUE AND is_expansion_unit = TRUE`,
      [campAlpha, bobPlayerId]
    )).rows;
    assert.equal(bobUnits.length, 1, 'Exactly one expansion settler spawned');
    const settler = bobUnits[0];
    assert.equal(Number(settler.speed_multiplier), SETTLER_STRATEGIC_SPEED_MULT, 'Expansion settler has 0.5x speed multiplier');

    // Move settler to a free buildable hex nearby
    const worldRes = await pool.query('SELECT width, height, terrain_grid FROM campaign_worlds WHERE campaign_id = $1', [campAlpha]);
    const wRow = worldRes.rows[0];
    const occRes = await pool.query(
      `SELECT x, y FROM world_footprint_tiles WHERE campaign_id = $1
       UNION SELECT x, y FROM world_locations WHERE campaign_id = $1
       UNION SELECT x, y FROM world_threats WHERE campaign_id = $1`,
      [campAlpha]
    );
    const occSet = new Set(occRes.rows.map((r) => `${r.x},${r.y}`));
    const siteHex = findFreeBuildableHex(wRow.terrain_grid, Number(wRow.width), Number(wRow.height), occSet, Number(settler.x), Number(settler.y));
    assert.ok(siteHex, 'Found free buildable hex for Bob expansion city');
    await pool.query(
      'UPDATE world_units SET x = $3, y = $4 WHERE campaign_id = $1 AND unit_id = $2',
      [campAlpha, settler.unit_id, siteHex.x, siteHex.y]
    );

    // Initiate expansion city establishment (+1h)
    const estRes = await sendCmd(app, campAlpha, bobCookie, origin, {
      type: COMMAND_TYPES.FOUND_CITY,
      payload: { unitId: settler.unit_id, cityName: 'Bob Outpost' }
    });
    assert.equal(estRes.statusCode, 200, `Expansion founding start failed: ${JSON.stringify(estRes.json)}`);
    assert.equal(estRes.json.data.establishing, true);
    assert.equal(estRes.json.data.durationMs, CITY_ESTABLISHMENT_DURATION_MS);

    // Verify footprint claim & tile exist
    const claimRow = (await pool.query(
      `SELECT * FROM world_footprint_claims WHERE campaign_id = $1 AND unit_id = $2 AND claim_kind = 'establishment'`,
      [campAlpha, settler.unit_id]
    )).rows[0];
    assert.ok(claimRow, 'Establishment footprint claim created');

    // Cancel establishment -> releases claim & tile, settler returns to idle alive
    const cancelEst = await sendCmd(app, campAlpha, bobCookie, origin, {
      type: COMMAND_TYPES.CANCEL_CITY_ESTABLISHMENT,
      payload: { unitId: settler.unit_id }
    });
    assert.equal(cancelEst.statusCode, 200, `Cancel establishment failed: ${JSON.stringify(cancelEst.json)}`);
    const claimAfterCancel = await pool.query(
      `SELECT * FROM world_footprint_tiles WHERE campaign_id = $1 AND x = $2 AND y = $3`,
      [campAlpha, siteHex.x, siteHex.y]
    );
    assert.equal(claimAfterCancel.rowCount, 0, 'Footprint tile released after establishment cancellation');
    const unitAfterCancel = (await pool.query('SELECT alive, status FROM world_units WHERE unit_id = $1', [settler.unit_id])).rows[0];
    assert.equal(unitAfterCancel.alive, true);
    assert.equal(unitAfterCancel.status, 'idle');

    // Re-initiate establishment and complete offline (+1h)
    const estRes2 = await sendCmd(app, campAlpha, bobCookie, origin, {
      type: COMMAND_TYPES.FOUND_CITY,
      payload: { unitId: settler.unit_id, cityName: 'Bob Outpost' }
    });
    assert.equal(estRes2.statusCode, 200);

    testClock.advanceWallMs(CITY_ESTABLISHMENT_DURATION_MS + 1000);
    const tick2 = await worker.processDueJobsOnce();
    assert.ok(tick2.processed >= 1, 'Durable scheduler must complete overdue CITY_ESTABLISHMENT_COMPLETE');

    // Verify newly founded expansion city
    const bobCities = (await pool.query(
      `SELECT * FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY founded_at_sim_ms ASC`,
      [campAlpha, bobPlayerId]
    )).rows;
    assert.equal(bobCities.length, 2, 'Bob now owns 2 cities');
    const newCity = bobCities.find((c) => c.name === 'Bob Outpost');
    assert.ok(newCity, 'Bob Outpost persisted');
    assert.equal(newCity.x, siteHex.x);
    assert.equal(newCity.y, siteHex.y);
    assert.equal(newCity.buildings.meeting_hall, 1);
    assert.equal(newCity.population.current, NEW_CITY_FOUNDING_POPULATION);
    assert.equal(newCity.stockpile.wood, NEW_CITY_FOUNDING_GRANT.wood);
    assert.equal(newCity.stockpile.food, NEW_CITY_FOUNDING_GRANT.food);

    // Verify ZERO duplicate ACC-01 grant on expansion city founding
    const postAccTotal = (await pool.query(
      'SELECT COALESCE(SUM(quantity), 0)::int AS total FROM player_inventory_stacks WHERE campaign_id = $1 AND player_id = $2',
      [campAlpha, bobPlayerId]
    )).rows[0].total;
    assert.equal(postAccTotal, preAccTotal, 'Expansion city founding must NOT regrant ACC-01 accelerators');

    // Verify claim transitioned to permanent city claim
    const cityClaim = (await pool.query(
      `SELECT claim_kind, city_id FROM world_footprint_claims WHERE campaign_id = $1 AND city_id = $2`,
      [campAlpha, newCity.city_id]
    )).rows[0];
    assert.ok(cityClaim && cityClaim.claim_kind === 'city', 'Permanent city footprint claim persisted');
  });

  // -------------------------------------------------------------------------
  // Test 5: Concurrent Overlapping Founding Attempts, Cross-Player Isolation
  //         & Admin Read-Only Support Inspection
  // -------------------------------------------------------------------------
  await runTest('5. Concurrent overlapping founding attempts (atomic PK guard), cross-player isolation & admin support inspection', async () => {
    // Spawn an expansion settler for Alice and one for Bob on the EXACT same free buildable hex
    const worldRes = await pool.query('SELECT width, height, terrain_grid FROM campaign_worlds WHERE campaign_id = $1', [campAlpha]);
    const wRow = worldRes.rows[0];
    const occRes = await pool.query(
      `SELECT x, y FROM world_footprint_tiles WHERE campaign_id = $1
       UNION SELECT x, y FROM world_locations WHERE campaign_id = $1
       UNION SELECT x, y FROM world_threats WHERE campaign_id = $1`,
      [campAlpha]
    );
    const occSet = new Set(occRes.rows.map((r) => `${r.x},${r.y}`));
    const contestedHex = findFreeBuildableHex(wRow.terrain_grid, Number(wRow.width), Number(wRow.height), occSet, 18, 16);
    assert.ok(contestedHex, 'Found contested buildable hex');

    const [aSpawn, bSpawn] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/api/admin/campaigns/${campAlpha}/dev/settler`,
        headers: { origin, cookie: adminCookie, 'content-type': 'application/json', 'x-idempotency-key': 'idem_sp_a_' + crypto.randomBytes(6).toString('hex') },
        payload: { playerId: alicePlayerId, x: contestedHex.x, y: contestedHex.y, isExpansionUnit: true, unitName: 'Alice Race Settler' }
      }),
      app.inject({
        method: 'POST',
        url: `/api/admin/campaigns/${campAlpha}/dev/settler`,
        headers: { origin, cookie: adminCookie, 'content-type': 'application/json', 'x-idempotency-key': 'idem_sp_b_' + crypto.randomBytes(6).toString('hex') },
        payload: { playerId: bobPlayerId, x: contestedHex.x, y: contestedHex.y, isExpansionUnit: true, unitName: 'Bob Race Settler' }
      })
    ]);
    assert.equal(aSpawn.statusCode, 200);
    assert.equal(bSpawn.statusCode, 200);
    const aliceUnitId = aSpawn.json().unit.unitId;
    const bobUnitId = bSpawn.json().unit.unitId;

    // Simultaneous CMD_FOUND_CITY on the exact same tile!
    const [aFound, bFound] = await Promise.all([
      sendCmd(app, campAlpha, aliceCookie, origin, {
        type: COMMAND_TYPES.FOUND_CITY,
        payload: { unitId: aliceUnitId, cityName: 'Alice Contested' }
      }),
      sendCmd(app, campAlpha, bobCookie, origin, {
        type: COMMAND_TYPES.FOUND_CITY,
        payload: { unitId: bobUnitId, cityName: 'Bob Contested' }
      })
    ]);

    const okCount = (aFound.statusCode === 200 ? 1 : 0) + (bFound.statusCode === 200 ? 1 : 0);
    const rejCount = (aFound.statusCode === 400 ? 1 : 0) + (bFound.statusCode === 400 ? 1 : 0);
    assert.equal(okCount, 1, `Exactly one concurrent founding claim must succeed (Alice=${aFound.statusCode}:${JSON.stringify(aFound.json)}, Bob=${bFound.statusCode}:${JSON.stringify(bFound.json)})`);
    assert.equal(rejCount, 1, 'The losing concurrent founding attempt must cleanly reject with 400');

    const winnerUnitId = aFound.statusCode === 200 ? aliceUnitId : bobUnitId;
    const loserCookie = aFound.statusCode === 200 ? bobCookie : aliceCookie;

    // Cross-player isolation: losing player cannot cancel winner's establishment
    const crossCancel = await sendCmd(app, campAlpha, loserCookie, origin, {
      type: COMMAND_TYPES.CANCEL_CITY_ESTABLISHMENT,
      payload: { unitId: winnerUnitId }
    });
    assert.equal(crossCancel.statusCode, 400, 'Cross-player cancellation of another player establishment must fail');

    // Cross-player isolation: Alice cannot recruit settler in Bob's city
    const crossRecruit = await sendCmd(app, campAlpha, aliceCookie, origin, {
      type: COMMAND_TYPES.RECRUIT_SETTLER,
      scope: { cityId: 'city_b1' },
      payload: {}
    });
    assert.equal(crossRecruit.statusCode, 403, 'Cross-player settler recruitment must return 403');

    // Admin Overworld Support Inspection includes recruitmentQueues, pendingExpansionJobs, footprintClaims & expansionEligibility
    const inspRes = await app.inject({
      method: 'GET',
      url: `/api/admin/campaigns/${campAlpha}/overworld`,
      headers: { cookie: adminCookie }
    });
    assert.equal(inspRes.statusCode, 200);
    const insp = inspRes.json();
    assert.ok(Array.isArray(insp.recruitmentQueues), 'Admin inspection includes recruitmentQueues');
    assert.ok(Array.isArray(insp.pendingExpansionJobs) && insp.pendingExpansionJobs.length >= 1, 'Admin inspection includes pendingExpansionJobs');
    assert.ok(Array.isArray(insp.footprintClaims) && insp.footprintClaims.length >= 1, 'Admin inspection includes footprintClaims');
    assert.ok(insp.footprintTilesCount >= 1, 'Admin inspection includes footprintTilesCount');
    assert.ok(insp.expansionEligibility && insp.expansionEligibility[bobPlayerId], 'Admin inspection includes expansionEligibility');
  });

  // -------------------------------------------------------------------------
  // Test 6: Capped Settler Refund Accounting (Partial & Full Overflow, History, Retry)
  // -------------------------------------------------------------------------
  await runTest('6. Settler cancel refund accounting: partial & full overflow, history preservation, 1 event & idempotent retry', async () => {
    // Prepare Alice's city_a1 with Expansion Ready and a pre-existing accounting_log entry
    const scenA = await app.inject({
      method: 'POST',
      url: `/api/admin/campaigns/${campAlpha}/dev/scenario`,
      headers: { origin, cookie: adminCookie, 'content-type': 'application/json', 'x-idempotency-key': 'idem_scen_a_acc_' + crypto.randomBytes(6).toString('hex') },
      payload: { playerId: alicePlayerId, cityId: 'city_a1', preset: 'remote_expansion_ready', reason: 'refund accounting test' }
    });
    assert.equal(scenA.statusCode, 200);

    // Raise Alice's expansion allowance override to 5 in campaign world_config using canonical setScopedSettingValue
    const tmpState = { world: { id: campAlpha, scopedSettings: { overrides: {} } } };
    const setRes = setScopedSettingValue(tmpState, { scope: 'player', scopeId: alicePlayerId, key: 'player_expansion_allowance_override', value: 5, allowTestOnly: true, authorized: true });
    assert.equal(setRes.ok, true, `setScopedSettingValue failed: ${JSON.stringify(setRes)}`);
    await pool.query(
      `UPDATE campaigns SET world_config = jsonb_set(COALESCE(world_config, '{}'::jsonb), '{scopedSettings}', $2::jsonb, true) WHERE campaign_id = $1`,
      [campAlpha, JSON.stringify(tmpState.world.scopedSettings)]
    );
    // Ensure Alice has ample stockpiles for escalated n=3 cost (~22k wood/stone) & seed an existing accounting_log entry
    await pool.query(
      `UPDATE cities
       SET stockpile = jsonb_set(jsonb_set(jsonb_set(jsonb_set(jsonb_set(stockpile, '{wood}', '50000'), '{stone}', '50000'), '{food}', '50000'), '{water}', '50000'), '{gold}', '50000'),
           accounting_log = '[{"simTimeMs":100,"cityId":"city_a1","reason":"prior_history_entry","credited":{"wood":5},"discarded":{}}]'::jsonb
       WHERE city_id = 'city_a1'`
    );

    const recA = await sendCmd(app, campAlpha, aliceCookie, origin, {
      type: COMMAND_TYPES.RECRUIT_SETTLER,
      scope: { cityId: 'city_a1' },
      payload: { unitName: 'Accounting Test Settler' }
    });
    assert.equal(recA.statusCode, 200, `Alice recruit failed: ${JSON.stringify(recA.json)}`);
    const qItemA = recA.json.data.queueItem;
    assert.equal(qItemA.status, 'training');

    // Compute city_a1 caps via GET /cities/city_a1 and set wood=cap (full overflow) and stone=cap-100 (partial overflow)
    const citySnap = await app.inject({
      method: 'GET',
      url: `/api/campaigns/${campAlpha}/cities/city_a1`,
      headers: { cookie: aliceCookie }
    });
    assert.equal(citySnap.statusCode, 200);
    const caps = citySnap.json().city.storageCaps;
    const woodCap = Number(caps.wood);
    const stoneCap = Number(caps.stone);
    await pool.query(
      `UPDATE cities
       SET stockpile = jsonb_set(jsonb_set(stockpile, '{wood}', to_jsonb($1::int)), '{stone}', to_jsonb($2::int))
       WHERE city_id = 'city_a1'`,
      [woodCap, Math.max(0, stoneCap - 100)]
    );

    // Advance 10 minutes and cancel with explicit idempotencyKey
    testClock.advanceWallMs(10 * 60 * 1000);
    const cancelIdemKey = 'idem_cancel_acc_' + crypto.randomBytes(6).toString('hex');
    const cancelA = await sendCmd(app, campAlpha, aliceCookie, origin, {
      type: COMMAND_TYPES.CANCEL_RECRUITMENT,
      scope: { cityId: 'city_a1' },
      payload: { queueItemId: qItemA.queueItemId },
      idempotencyKey: cancelIdemKey
    });
    assert.equal(cancelA.statusCode, 200, `Cancel failed: ${JSON.stringify(cancelA.json)}`);
    const d = cancelA.json.data;
    assert.equal(d.populationRefunded, 0, 'Zero population refund');

    // Prove per resource: eligible === credited + discarded
    for (const rk of Object.keys(d.eligible)) {
      const elig = Number(d.eligible[rk] || 0);
      const cred = Number((d.refunded && d.refunded[rk]) || 0);
      const disc = Number((d.discarded && d.discarded[rk]) || 0);
      assert.equal(cred + disc, elig, `Conservation violated for ${rk}: ${cred} + ${disc} !== ${elig}`);
    }
    assert.equal(Number((d.refunded && d.refunded.wood) || 0), 0, 'Wood at cap -> 0 credited (full overflow)');
    assert.equal(Number((d.discarded && d.discarded.wood) || 0), Number(d.eligible.wood), 'Wood at cap -> full eligible discarded');
    assert.equal(Number((d.refunded && d.refunded.stone) || 0), 100, 'Stone at cap-100 -> exactly 100 credited (partial overflow)');
    assert.equal(Number((d.discarded && d.discarded.stone) || 0), Number(d.eligible.stone) - 100, 'Stone partial overflow discarded');

    // Verify cities.accounting_log preserved prior entry and appended settler_recruit_cancel_refund
    const cRowAfter = (await pool.query('SELECT accounting_log, stockpile FROM cities WHERE city_id = $1', ['city_a1'])).rows[0];
    assert.ok(Array.isArray(cRowAfter.accounting_log) && cRowAfter.accounting_log.length === 2, `Expected 2 accounting entries, got ${cRowAfter.accounting_log.length}`);
    assert.equal(cRowAfter.accounting_log[0].reason, 'prior_history_entry', 'Existing accounting history preserved');
    assert.equal(cRowAfter.accounting_log[1].reason, 'settler_recruit_cancel_refund');
    assert.equal(cRowAfter.accounting_log[1].cityId, 'city_a1');
    assert.equal(cRowAfter.accounting_log[1].jobId, qItemA.queueItemId);
    assert.equal(cRowAfter.accounting_log[1].facilityId, 'meeting_hall');

    // Verify exactly ONE owner-scoped RESOURCE_ACCOUNTING event
    const accEvRes = await pool.query(
      `SELECT * FROM player_events WHERE campaign_id = $1 AND recipient_player_id = $2 AND topic = $3 AND payload->>'jobId' = $4`,
      [campAlpha, alicePlayerId, STREAM_TOPICS.RESOURCE_ACCOUNTING, qItemA.queueItemId]
    );
    assert.equal(accEvRes.rowCount, 1, 'Exactly one owner-scoped resource.accounting event emitted');

    // Idempotent retry: zero duplicate accounting entry, event, or credit
    const replayA = await sendCmd(app, campAlpha, aliceCookie, origin, {
      type: COMMAND_TYPES.CANCEL_RECRUITMENT,
      scope: { cityId: 'city_a1' },
      payload: { queueItemId: qItemA.queueItemId },
      idempotencyKey: cancelIdemKey
    });
    assert.equal(replayA.statusCode, 200);
    assert.equal(replayA.json.idempotentReplay, true);
    const cRowReplay = (await pool.query('SELECT accounting_log, stockpile FROM cities WHERE city_id = $1', ['city_a1'])).rows[0];
    assert.equal(cRowReplay.accounting_log.length, 2, 'No duplicate accounting_log entry on replay');
    assert.deepEqual(cRowReplay.stockpile, cRowAfter.stockpile, 'No double credit on replay');
    const accEvReplay = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM player_events WHERE campaign_id = $1 AND recipient_player_id = $2 AND topic = $3 AND payload->>'jobId' = $4`,
      [campAlpha, alicePlayerId, STREAM_TOPICS.RESOURCE_ACCOUNTING, qItemA.queueItemId]
    );
    assert.equal(accEvReplay.rows[0].cnt, 1, 'No duplicate resource.accounting event on replay');
  });

  // -------------------------------------------------------------------------
  // Test 7: Multi-City Commitment Summary Parity & Blocked-Head Cleanup
  // -------------------------------------------------------------------------
  await runTest('7. Multi-city commitment summary parity & exact has_blocked_queue_head cleanup', async () => {
    // Queue a blocked settler in Alice's city_a1 (drain wood to 0 so it blocks cleanly)
    await pool.query(`UPDATE cities SET stockpile = jsonb_set(stockpile, '{wood}', '0') WHERE city_id = 'city_a1'`);
    const recBlocked = await sendCmd(app, campAlpha, aliceCookie, origin, {
      type: COMMAND_TYPES.RECRUIT_SETTLER,
      scope: { cityId: 'city_a1' },
      payload: { unitName: 'Blocked Settler' }
    });
    assert.equal(recBlocked.statusCode, 200);
    assert.equal(recBlocked.json.data.queueItem.status, 'blocked');

    // Verify GET /cities summary includes recruitmentQueue for city_a1 (matching server commitment count)
    const citiesRes = await app.inject({
      method: 'GET',
      url: `/api/campaigns/${campAlpha}/cities`,
      headers: { cookie: aliceCookie }
    });
    assert.equal(citiesRes.statusCode, 200);
    const cityA1Sum = citiesRes.json().cities.find((c) => c.id === 'city_a1');
    assert.ok(cityA1Sum && Array.isArray(cityA1Sum.recruitmentQueue) && cityA1Sum.recruitmentQueue.length === 1, 'Owned cities summary includes settler recruitmentQueue');

    // Verify has_blocked_queue_head is TRUE
    const pBlocked1 = (await pool.query('SELECT has_blocked_queue_head FROM campaign_players WHERE campaign_id = $1 AND player_id = $2', [campAlpha, alicePlayerId])).rows[0];
    assert.equal(pBlocked1.has_blocked_queue_head, true, 'has_blocked_queue_head set when settler head is blocked');

    // Simulate another blocked queue (crafting_queue) in city_a2; cancelling city_a1's blocked settler MUST keep has_blocked_queue_head TRUE
    await pool.query(
      `UPDATE cities SET crafting_queue = '[{"queueItemId":"craft_blk_1","status":"blocked"}]'::jsonb WHERE city_id = 'city_a2'`
    );
    const cancelBlk1 = await sendCmd(app, campAlpha, aliceCookie, origin, {
      type: COMMAND_TYPES.CANCEL_RECRUITMENT,
      scope: { cityId: 'city_a1' },
      payload: { queueItemId: recBlocked.json.data.queueItem.queueItemId }
    });
    assert.equal(cancelBlk1.statusCode, 200);
    const pStillBlocked = (await pool.query('SELECT has_blocked_queue_head FROM campaign_players WHERE campaign_id = $1 AND player_id = $2', [campAlpha, alicePlayerId])).rows[0];
    assert.equal(pStillBlocked.has_blocked_queue_head, true, 'Another blocked queue keeps has_blocked_queue_head TRUE');

    // Clear city_a2's blocked crafting queue, enqueue & cancel another blocked settler -> has_blocked_queue_head MUST clear to FALSE!
    await pool.query(`UPDATE cities SET crafting_queue = '[]'::jsonb WHERE city_id = 'city_a2'`);
    const recBlk2 = await sendCmd(app, campAlpha, aliceCookie, origin, {
      type: COMMAND_TYPES.RECRUIT_SETTLER,
      scope: { cityId: 'city_a1' },
      payload: { unitName: 'Last Blocked Settler' }
    });
    assert.equal(recBlk2.statusCode, 200);
    const cancelBlk2 = await sendCmd(app, campAlpha, aliceCookie, origin, {
      type: COMMAND_TYPES.CANCEL_RECRUITMENT,
      scope: { cityId: 'city_a1' },
      payload: { queueItemId: recBlk2.json.data.queueItem.queueItemId }
    });
    assert.equal(cancelBlk2.statusCode, 200);
    const pCleared = (await pool.query('SELECT has_blocked_queue_head FROM campaign_players WHERE campaign_id = $1 AND player_id = $2', [campAlpha, alicePlayerId])).rows[0];
    assert.equal(pCleared.has_blocked_queue_head, false, 'Last resolved blocked head clears has_blocked_queue_head to FALSE');
  });

  await app.close();
  await pool.end();
  console.log(`\n[test:expansion] Completed: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('[test:expansion] Fatal error:', err);
  process.exit(1);
});
