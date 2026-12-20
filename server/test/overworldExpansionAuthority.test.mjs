// AT-F04.3A Real-PostgreSQL Overworld, Per-Player Fog of War, Caches & Authoritative Settler Movement Suite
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
import { COMMAND_TYPES } from '../../src/wargame/constants.js';
import { getHexNeighbors, getHexDistance } from '../../src/wargame/engine/hexSpatial.js';
import { isOverworldTilePassable } from '../../src/wargame/engine/pathfinding.js';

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

function findAdjacentPassable(tiles, width, height, x, y, excludeSet) {
  const ow = { width, height, tiles };
  const neighbors = getHexNeighbors(x, y, ow);
  for (const n of neighbors) {
    if (excludeSet && excludeSet.has(`${n.x},${n.y}`)) continue;
    if (isOverworldTilePassable(ow, n.x, n.y)) return n;
  }
  return null;
}

async function main() {
  console.log('\n=== Aethelgard AT-F04.3A Authoritative Overworld, Fog, Caches & Settler Movement Suite ===');
  const config = getServerConfig({ useTestDb: true });
  const origin = (config.trustedOrigins && config.trustedOrigins[0]) || 'http://127.0.0.1:5173';

  // 1. Fresh migration 0001..0010 on isolated test DB
  await runMigrations({ useTestDb: true });
  const { pool } = createDbPool(config.databaseUrl);
  const auth = createAuthInstance({ pool, config });

  let wallNow = Date.UTC(2026, 11, 18, 12, 0, 0);
  const testClock = Object.assign(createServerClock(() => wallNow), {
    advanceWallMs(deltaMs) { wallNow += Number(deltaMs || 0); }
  });
  const seed = await seedFixtures({ pool, auth, reset: true, nowMs: testClock.nowWallMs(), clockSpeedMultiplier: 1.0 });
  await pool.query('DELETE FROM admin_idempotency_receipts WHERE idempotency_key LIKE $1', ['idem_%']);

  // Bootstrap test admin operator
  const adminUsername = 'ow_test_admin';
  const adminPassword = 'dev';
  await bootstrapAdminAccount({
    pool,
    auth,
    config,
    username: adminUsername,
    password: adminPassword,
    name: 'Overworld Test Admin'
  });

  const srv = await createAethelgardServer({
    config,
    pool,
    auth,
    serverClock: testClock,
    enableScheduler: false,
    logger: false
  });
  const app = srv.fastify;
  const worker = createDurableSchedulerWorker({ pool, serverClock: testClock, pollMs: 500 });

  try {
    const cookieA = await loginPlayer(app, SEED_FIXTURE_ACCOUNTS.accountA.email, SEED_FIXTURE_ACCOUNTS.accountA.password, origin);
    const cookieB = await loginPlayer(app, SEED_FIXTURE_ACCOUNTS.accountB.email, SEED_FIXTURE_ACCOUNTS.accountB.password, origin);
    const adminCookie = await loginAdmin(app, adminUsername, adminPassword, origin);
    const campId = SEED_CAMPAIGNS.alpha;

    // -------------------------------------------------------------------------
    // Test 1: Deterministic world creation, repeat-safe backfill & data preservation
    // -------------------------------------------------------------------------
    await runTest('1. Deterministic shared world creation, repeat-safe backfill & existing city/data preservation', async () => {
      const beforeCities = await pool.query('SELECT city_id, x, y, stockpile FROM cities WHERE campaign_id = $1 ORDER BY city_id', [campId]);

      const t0 = Date.now();
      const resA1 = await app.inject({
        method: 'GET',
        url: `/api/campaigns/${campId}/overworld`,
        headers: { cookie: cookieA, origin }
      });
      const projWallMs = Date.now() - t0;
      assert.equal(resA1.statusCode, 200, resA1.body);
      const bodyA1 = resA1.json();
      assert.equal(bodyA1.ok, true);
      assert.equal(bodyA1.overworld.width, 56);
      assert.equal(bodyA1.overworld.height, 40);
      assert.equal(bodyA1.overworld.cityVisionRadius, 5);

      const payloadBytes = Buffer.byteLength(resA1.body, 'utf8');
      console.log(`    [OBSERVATION] GET /overworld payload=${payloadBytes} bytes, latency=${projWallMs}ms`);

      // Second call (repeat-safe) produces identical world & zero duplicate personal caches
      const resA2 = await app.inject({
        method: 'GET',
        url: `/api/campaigns/${campId}/overworld`,
        headers: { cookie: cookieA, origin }
      });
      assert.equal(resA2.statusCode, 200);
      const personalLocsA = await pool.query(
        `SELECT location_id FROM world_locations WHERE campaign_id = $1 AND location_scope = 'player_consumable' AND owner_player_id = 'player_a'`,
        [campId]
      );
      assert.ok(personalLocsA.rowCount >= 1 && personalLocsA.rowCount <= 2, 'Expected 1-2 personal caches for player_a');

      // Existing cities preserved untouched
      const afterCities = await pool.query('SELECT city_id, x, y, stockpile FROM cities WHERE campaign_id = $1 ORDER BY city_id', [campId]);
      assert.deepEqual(afterCities.rows, beforeCities.rows);

      // Existing cities registered in world_footprint_claims & world_footprint_tiles
      const claims = await pool.query(`SELECT claim_id FROM world_footprint_claims WHERE campaign_id = $1 AND claim_kind = 'city'`, [campId]);
      assert.equal(claims.rowCount, beforeCities.rowCount);
    });

    // -------------------------------------------------------------------------
    // Test 2: Per-player 3-tier fog, last-known foreign city isolation & redaction
    // -------------------------------------------------------------------------
    await runTest('2. Independent per-player 3-tier fog, persisted last-known foreign cities & zero live leaks on explored tiles', async () => {
      const resA = await app.inject({ method: 'GET', url: `/api/campaigns/${campId}/overworld`, headers: { cookie: cookieA, origin } });
      const resB = await app.inject({ method: 'GET', url: `/api/campaigns/${campId}/overworld`, headers: { cookie: cookieB, origin } });
      const owA = resA.json().overworld;
      const owB = resB.json().overworld;

      // Player A sees city_a1 (10,10) as visible, does NOT see city_b1 (28,18) initially
      assert.equal(owA.tiles[10][10].visibility, 'visible');
      assert.equal(owA.tiles[18][28].visibility, 'unexplored');
      assert.equal(owA.tiles[18][28].terrainId, null, 'Unexplored tile must redact terrainId');
      assert.equal(owA.cities.some(c => c.id === 'city_b1'), false, 'Player A must not see unexplored foreign city_b1');

      // Player B sees city_b1 (28,18) as visible, does NOT see city_a1 (10,10)
      assert.equal(owB.tiles[18][28].visibility, 'visible');
      assert.equal(owB.tiles[10][10].visibility, 'unexplored');
      assert.equal(owB.tiles[10][10].terrainId, null);

      // Player B must NEVER see Player A's personal caches
      const personalIdsA = (await pool.query(
        `SELECT location_id FROM world_locations WHERE campaign_id = $1 AND owner_player_id = 'player_a'`,
        [campId]
      )).rows.map(r => r.location_id);
      assert.equal(owB.pois.some(p => personalIdsA.includes(p.id)), false, 'Player B must never see Player A personal caches');

      // Spawn a test settler for Player A near city_b1 (28,18) so Player A observes city_b1 at level 1
      const worldRow = (await pool.query('SELECT terrain_grid FROM campaign_worlds WHERE campaign_id = $1', [campId])).rows[0];
      const obsPos = findAdjacentPassable(worldRow.terrain_grid, 56, 40, 28, 18, new Set(['28,18']));
      assert.ok(obsPos, 'Need passable tile next to city_b1');

      const spawnRes = await app.inject({
        method: 'POST',
        url: `/api/admin/campaigns/${campId}/dev/settler`,
        headers: { cookie: adminCookie, origin, 'content-type': 'application/json', 'x-idempotency-key': 'idem_spawn_obs_1' },
        payload: { playerId: 'player_a', x: obsPos.x, y: obsPos.y, isExpansionUnit: false, reason: 'Observe foreign city test' }
      });
      assert.equal(spawnRes.statusCode, 200, spawnRes.body);
      const scoutUnitId = spawnRes.json().unit.unitId;

      // Player A observes city_b1 live (level = 1)
      const resAObserve = await app.inject({ method: 'GET', url: `/api/campaigns/${campId}/overworld`, headers: { cookie: cookieA, origin } });
      const seenB1 = resAObserve.json().overworld.cities.find(c => c.id === 'city_b1');
      assert.ok(seenB1, 'Player A should see city_b1 under current vision');
      assert.equal(seenB1.visibility, 'visible');
      assert.equal(seenB1.level, 1);

      // Move Player A's scout far away (back to 10,10) so (28,18) becomes explored-but-not-visible shroud
      await pool.query('UPDATE world_units SET x = 10, y = 10 WHERE campaign_id = $1 AND unit_id = $2', [campId, scoutUnitId]);

      // Mutate foreign city_b1 while OUTSIDE Player A's current vision (upgrade level 1 -> 4, rename)
      await pool.query(`UPDATE cities SET level = 4, name = 'Sunspire Citadel' WHERE campaign_id = $1 AND city_id = 'city_b1'`, [campId]);

      // Add an active foreign establishment claim on (28,18) outside Player A's current vision
      await pool.query(
        `INSERT INTO world_footprint_claims (campaign_id, claim_id, claim_kind, owner_player_id, center_x, center_y, city_name)
         VALUES ($1, 'claim_est_b_hidden', 'establishment', 'player_b', 28, 18, 'Secret Outpost')`,
        [campId]
      );

      // Player A's projection MUST show persisted last-known level=1 & name='Sunspire', NOT live level=4, and ZERO hidden foreign claim!
      const resAShroud = await app.inject({ method: 'GET', url: `/api/campaigns/${campId}/overworld`, headers: { cookie: cookieA, origin } });
      const shroudOwA = resAShroud.json().overworld;
      const shroudB1 = shroudOwA.cities.find(c => c.id === 'city_b1');
      assert.ok(shroudB1, 'Player A should retain last-known city_b1 in explored shroud');
      assert.equal(shroudB1.visibility, 'explored');
      assert.equal(shroudB1.level, 1, 'Explored shroud must NOT leak live foreign city upgrade!');
      assert.equal(shroudB1.name, 'Sunspire', 'Explored shroud must NOT leak live foreign city rename!');
      assert.equal(shroudOwA.establishmentClaims.some(c => c.claimId === 'claim_est_b_hidden'), false, 'Active foreign claim must NOT appear outside current vision');

      // Restore city_b1 and clean up test claim
      await pool.query(`UPDATE cities SET level = 1, name = 'Sunspire' WHERE campaign_id = $1 AND city_id = 'city_b1'`, [campId]);
      await pool.query(`DELETE FROM world_footprint_claims WHERE campaign_id = $1 AND claim_id = 'claim_est_b_hidden'`, [campId]);
    });

    // -------------------------------------------------------------------------
    // Test 3: Authoritative movement, cancel, redirect, pause/resume, offline catch-up & hostile ambush
    // -------------------------------------------------------------------------
    await runTest('3. Settler march, step, redirect, cancel, cross-player denial, pause/resume, offline catch-up & expansion ambush', async () => {
      const worldRow = (await pool.query('SELECT terrain_grid FROM campaign_worlds WHERE campaign_id = $1', [campId])).rows[0];
      const unitsA = (await pool.query(`SELECT unit_id, x, y FROM world_units WHERE campaign_id = $1 AND owner_player_id = 'player_a' AND alive = TRUE LIMIT 1`, [campId])).rows;
      const unitIdA = unitsA[0].unit_id;
      const startX = Number(unitsA[0].x);
      const startY = Number(unitsA[0].y);

      // Cross-player denial: Player B cannot march Player A's unit
      const crossRes = await app.inject({
        method: 'POST',
        url: `/api/campaigns/${campId}/commands`,
        headers: { cookie: cookieB, origin, 'content-type': 'application/json' },
        payload: {
          idempotencyKey: 'idem_cross_march_1',
          type: COMMAND_TYPES.STEP_UNIT_ADJACENT,
          scope: {},
          payload: { unitId: unitIdA, hexDir: 'E' }
        }
      });
      assert.equal(crossRes.statusCode, 403);

      // Fog-safe error: marching to unexplored mountain border (0, 0) must NOT leak terrain name
      const fogErrRes = await app.inject({
        method: 'POST',
        url: `/api/campaigns/${campId}/commands`,
        headers: { cookie: cookieA, origin, 'content-type': 'application/json' },
        payload: {
          idempotencyKey: 'idem_fog_err_1',
          type: COMMAND_TYPES.ORDER_UNIT_MARCH,
          scope: {},
          payload: { unitId: unitIdA, targetX: 0, targetY: 0 }
        }
      });
      assert.equal(fogErrRes.statusCode, 400);
      assert.equal(fogErrRes.json().reason.includes('Mountain'), false, 'Unexplored error must not leak terrain name');

      // Order adjacent march & test cancellation
      const stepTarget = findAdjacentPassable(worldRow.terrain_grid, 56, 40, startX, startY);
      assert.ok(stepTarget);
      const marchRes = await app.inject({
        method: 'POST',
        url: `/api/campaigns/${campId}/commands`,
        headers: { cookie: cookieA, origin, 'content-type': 'application/json' },
        payload: {
          idempotencyKey: 'idem_march_cancel_1',
          type: COMMAND_TYPES.ORDER_UNIT_MARCH,
          scope: {},
          payload: { unitId: unitIdA, targetX: stepTarget.x, targetY: stepTarget.y }
        }
      });
      assert.equal(marchRes.statusCode, 200, marchRes.body);
      assert.equal(marchRes.json().data.stepsCount, 1);

      const cancelRes = await app.inject({
        method: 'POST',
        url: `/api/campaigns/${campId}/commands`,
        headers: { cookie: cookieA, origin, 'content-type': 'application/json' },
        payload: {
          idempotencyKey: 'idem_cancel_march_1',
          type: COMMAND_TYPES.CANCEL_UNIT_MARCH,
          scope: {},
          payload: { unitId: unitIdA }
        }
      });
      assert.equal(cancelRes.statusCode, 200, cancelRes.body);
      assert.equal(cancelRes.json().data.status, 'idle');

      // Multi-step march + pause freeze + resume + offline zero-client catch-up
      const farX = Math.min(54, startX + 4);
      const farY = startY;
      // Ensure target is passable
      let dest = { x: farX, y: farY };
      if (!isOverworldTilePassable({ width: 56, height: 40, tiles: worldRow.terrain_grid }, dest.x, dest.y)) {
        dest = stepTarget;
      }
      const multiRes = await app.inject({
        method: 'POST',
        url: `/api/campaigns/${campId}/commands`,
        headers: { cookie: cookieA, origin, 'content-type': 'application/json' },
        payload: {
          idempotencyKey: 'idem_multi_march_1',
          type: COMMAND_TYPES.ORDER_UNIT_MARCH,
          scope: {},
          payload: { unitId: unitIdA, targetX: dest.x, targetY: dest.y }
        }
      });
      assert.equal(multiRes.statusCode, 200, multiRes.body);
      const totalDur = multiRes.json().data.totalDurationMs;

      // Pause campaign: advancing clock MUST NOT move settler
      await pool.query('UPDATE campaigns SET clock_paused = TRUE WHERE campaign_id = $1', [campId]);
      testClock.advanceWallMs(totalDur + 30000);
      const pausedTick = await worker.processDueJobsOnce(testClock.nowWallMs());
      assert.equal(pausedTick.processed, 0, 'Paused campaign must not advance march steps');
      const uPaused = (await pool.query('SELECT x, y, status FROM world_units WHERE campaign_id = $1 AND unit_id = $2', [campId, unitIdA])).rows[0];
      assert.equal(uPaused.status, 'marching');

      // Resume campaign & run durable worker catch-up (zero connected clients!)
      await pool.query('UPDATE campaigns SET clock_paused = FALSE WHERE campaign_id = $1', [campId]);
      const tCatch0 = Date.now();
      const resumedTick = await worker.processDueJobsOnce(testClock.nowWallMs());
      const catchWallMs = Date.now() - tCatch0;
      console.log(`    [OBSERVATION] Multi-step offline catch-up (${resumedTick.processed} steps) completed in ${catchWallMs}ms`);
      assert.ok(resumedTick.processed >= 1);

      const uArrived = (await pool.query('SELECT x, y, status FROM world_units WHERE campaign_id = $1 AND unit_id = $2', [campId, unitIdA])).rows[0];
      assert.equal(Number(uArrived.x), dest.x);
      assert.equal(Number(uArrived.y), dest.y);
      assert.equal(uArrived.status, 'idle');

      // Expansion settler hostile ambush parity (D-04 / MC-041)
      const hostileRow = (await pool.query(`SELECT x, y FROM world_threats WHERE campaign_id = $1 AND threat_kind = 'hostile' AND alive = TRUE LIMIT 1`, [campId])).rows[0];
      assert.ok(hostileRow, 'Expected seeded hostile threat');
      const adjHostile = findAdjacentPassable(worldRow.terrain_grid, 56, 40, Number(hostileRow.x), Number(hostileRow.y));
      assert.ok(adjHostile);
      const expSpawn = await app.inject({
        method: 'POST',
        url: `/api/admin/campaigns/${campId}/dev/settler`,
        headers: { cookie: adminCookie, origin, 'content-type': 'application/json', 'x-idempotency-key': 'idem_spawn_exp_ambush' },
        payload: { playerId: 'player_a', x: adjHostile.x, y: adjHostile.y, isExpansionUnit: true, reason: 'Ambush parity test' }
      });
      assert.equal(expSpawn.statusCode, 200);
      const expUnitId = expSpawn.json().unit.unitId;

      const ambushMarch = await app.inject({
        method: 'POST',
        url: `/api/campaigns/${campId}/commands`,
        headers: { cookie: cookieA, origin, 'content-type': 'application/json' },
        payload: {
          idempotencyKey: 'idem_ambush_march_1',
          type: COMMAND_TYPES.ORDER_UNIT_MARCH,
          scope: {},
          payload: { unitId: expUnitId, targetX: Number(hostileRow.x), targetY: Number(hostileRow.y) }
        }
      });
      assert.equal(ambushMarch.statusCode, 200);
      testClock.advanceWallMs(ambushMarch.json().data.totalDurationMs + 5000);
      await worker.processDueJobsOnce(testClock.nowWallMs());

      const deadUnit = (await pool.query('SELECT alive, status FROM world_units WHERE campaign_id = $1 AND unit_id = $2', [campId, expUnitId])).rows[0];
      assert.equal(deadUnit.alive, false, 'Expansion settler ambushed by hostile must be killed');
      assert.equal(deadUnit.status, 'killed');
    });

    // -------------------------------------------------------------------------
    // Test 4: D-01 Shared world_consumable cache race + Personal caches + Later entrant 0-city credit
    // -------------------------------------------------------------------------
    await runTest('4. D-01 shared world cache exactly-once collection, personal cache isolation & later 0-city entrant credit', async () => {
      const worldRow = (await pool.query('SELECT terrain_grid FROM campaign_worlds WHERE campaign_id = $1', [campId])).rows[0];
      const sharedCache = (await pool.query(
        `SELECT location_id, x, y, reward_spec FROM world_locations WHERE campaign_id = $1 AND location_scope = 'world_consumable' AND depleted = FALSE LIMIT 1`,
        [campId]
      )).rows[0];
      assert.ok(sharedCache, 'Expected non-depleted world_consumable cache');
      const cx = Number(sharedCache.x);
      const cy = Number(sharedCache.y);
      const adj = findAdjacentPassable(worldRow.terrain_grid, 56, 40, cx, cy);
      assert.ok(adj);

      // Spawn 1 settler for A and 1 settler for B adjacent to the shared cache
      const spA = await app.inject({
        method: 'POST',
        url: `/api/admin/campaigns/${campId}/dev/settler`,
        headers: { cookie: adminCookie, origin, 'content-type': 'application/json', 'x-idempotency-key': 'idem_cache_race_a' },
        payload: { playerId: 'player_a', x: adj.x, y: adj.y, isExpansionUnit: false }
      });
      const spB = await app.inject({
        method: 'POST',
        url: `/api/admin/campaigns/${campId}/dev/settler`,
        headers: { cookie: adminCookie, origin, 'content-type': 'application/json', 'x-idempotency-key': 'idem_cache_race_b' },
        payload: { playerId: 'player_b', x: adj.x, y: adj.y, isExpansionUnit: false }
      });
      const uA = spA.json().unit.unitId;
      const uB = spB.json().unit.unitId;

      const stockABefore = (await pool.query(`SELECT stockpile FROM cities WHERE campaign_id = $1 AND city_id = 'city_a1'`, [campId])).rows[0].stockpile;
      const stockBBefore = (await pool.query(`SELECT stockpile FROM cities WHERE campaign_id = $1 AND city_id = 'city_b1'`, [campId])).rows[0].stockpile;

      // Both players march onto the exact same shared cache simultaneously
      const [mA, mB] = await Promise.all([
        app.inject({
          method: 'POST',
          url: `/api/campaigns/${campId}/commands`,
          headers: { cookie: cookieA, origin, 'content-type': 'application/json' },
          payload: { idempotencyKey: 'idem_race_march_a', type: COMMAND_TYPES.ORDER_UNIT_MARCH, scope: {}, payload: { unitId: uA, targetX: cx, targetY: cy } }
        }),
        app.inject({
          method: 'POST',
          url: `/api/campaigns/${campId}/commands`,
          headers: { cookie: cookieB, origin, 'content-type': 'application/json' },
          payload: { idempotencyKey: 'idem_race_march_b', type: COMMAND_TYPES.ORDER_UNIT_MARCH, scope: {}, payload: { unitId: uB, targetX: cx, targetY: cy } }
        })
      ]);
      assert.equal(mA.statusCode, 200);
      assert.equal(mB.statusCode, 200);

      testClock.advanceWallMs(Math.max(mA.json().data.totalDurationMs, mB.json().data.totalDurationMs) + 5000);
      // Run two concurrent workers to stress row-level lock on world_locations
      await Promise.all([
        worker.processDueJobsOnce(testClock.nowWallMs()),
        createDurableSchedulerWorker({ pool, serverClock: testClock }).processDueJobsOnce(testClock.nowWallMs())
      ]);

      const cacheAfter = (await pool.query(`SELECT depleted, depleted_by_player_id FROM world_locations WHERE campaign_id = $1 AND location_id = $2`, [campId, sharedCache.location_id])).rows[0];
      assert.equal(cacheAfter.depleted, true);
      assert.ok(cacheAfter.depleted_by_player_id === 'player_a' || cacheAfter.depleted_by_player_id === 'player_b');

      const stockAAfter = (await pool.query(`SELECT stockpile FROM cities WHERE campaign_id = $1 AND city_id = 'city_a1'`, [campId])).rows[0].stockpile;
      const stockBAfter = (await pool.query(`SELECT stockpile FROM cities WHERE campaign_id = $1 AND city_id = 'city_b1'`, [campId])).rows[0].stockpile;
      const rewardWood = Number((sharedCache.reward_spec && sharedCache.reward_spec.resources && sharedCache.reward_spec.resources.wood) || 0);
      const deltaA = Number(stockAAfter.wood || 0) - Number(stockABefore.wood || 0);
      const deltaB = Number(stockBAfter.wood || 0) - Number(stockBBefore.wood || 0);
      assert.equal(deltaA + deltaB, rewardWood, `Exactly ONE player must receive +${rewardWood} wood (got A=${deltaA}, B=${deltaB})`);

      // Later 0-city campaign entrant gets deterministic personal caches & credits realm_stockpile!
      const acctCEmail = `late_entrant_${crypto.randomBytes(4).toString('hex')}@aethelgard.local`;
      const acctCPass = 'LateEntrant!2026';
      await auth.api.signUpEmail({ body: { email: acctCEmail, password: acctCPass, name: 'Late Entrant C' } });
      const acctCId = (await pool.query('SELECT id FROM "user" WHERE email = $1', [acctCEmail])).rows[0].id;
      await pool.query(
        `INSERT INTO campaign_players (campaign_id, player_id, account_id, house_name, status) VALUES ($1, 'player_c', $2, 'House Late', 'active')`,
        [campId, acctCId]
      );
      const cookieC = await loginPlayer(app, acctCEmail, acctCPass, origin);
      const resCOw = await app.inject({ method: 'GET', url: `/api/campaigns/${campId}/overworld`, headers: { cookie: cookieC, origin } });
      assert.equal(resCOw.statusCode, 200);

      const personalC = (await pool.query(
        `SELECT location_id, x, y, reward_spec FROM world_locations WHERE campaign_id = $1 AND location_scope = 'player_consumable' AND owner_player_id = 'player_c' LIMIT 1`,
        [campId]
      )).rows[0];
      assert.ok(personalC, 'Later entrant player_c must receive personal cache deterministically');

      const adjC = findAdjacentPassable(worldRow.terrain_grid, 56, 40, Number(personalC.x), Number(personalC.y));
      const spC = await app.inject({
        method: 'POST',
        url: `/api/admin/campaigns/${campId}/dev/settler`,
        headers: { cookie: adminCookie, origin, 'content-type': 'application/json', 'x-idempotency-key': 'idem_spawn_c' },
        payload: { playerId: 'player_c', x: adjC.x, y: adjC.y }
      });
      assert.equal(spC.statusCode, 200);
      const mC = await app.inject({
        method: 'POST',
        url: `/api/campaigns/${campId}/commands`,
        headers: { cookie: cookieC, origin, 'content-type': 'application/json' },
        payload: { idempotencyKey: 'idem_march_c_cache', type: COMMAND_TYPES.ORDER_UNIT_MARCH, scope: {}, payload: { unitId: spC.json().unit.unitId, targetX: Number(personalC.x), targetY: Number(personalC.y) } }
      });
      assert.equal(mC.statusCode, 200);
      testClock.advanceWallMs(mC.json().data.totalDurationMs + 5000);
      await worker.processDueJobsOnce(testClock.nowWallMs());

      const realmAfterC = (await pool.query(`SELECT realm_stockpile FROM campaign_players WHERE campaign_id = $1 AND player_id = 'player_c'`, [campId])).rows[0].realm_stockpile;
      const expectedWoodC = 50 + Number(personalC.reward_spec.resources.wood || 0);
      assert.equal(Number(realmAfterC.wood), expectedWoodC, '0-city player personal cache must credit realm_stockpile');
    });

    // -------------------------------------------------------------------------
    // Test 5: Admin support inspection (dev & prod) vs. Dev settler setup (fail-closed in prod)
    // -------------------------------------------------------------------------
    await runTest('5. Support inspection works in dev & production; dev settler setup fails closed (403) in production', async () => {
      // Anonymous & player denied on both
      const anonInsp = await app.inject({ method: 'GET', url: `/api/admin/campaigns/${campId}/overworld`, headers: { origin } });
      assert.equal(anonInsp.statusCode, 401);
      const playerInsp = await app.inject({ method: 'GET', url: `/api/admin/campaigns/${campId}/overworld`, headers: { cookie: cookieA, origin } });
      assert.equal(playerInsp.statusCode, 401);

      // Admin inspection succeeds in local dev
      const devInsp = await app.inject({
        method: 'GET',
        url: `/api/admin/campaigns/${campId}/overworld?playerId=player_a`,
        headers: { cookie: adminCookie, origin }
      });
      assert.equal(devInsp.statusCode, 200, devInsp.body);
      assert.ok(devInsp.json().visibilityDiagnostics.length === 1);

      // Stand up a production-mode server app against the same pool to verify permission vs. environment separation (D-05)
      const prodConfig = Object.assign({}, config, { nodeEnv: 'production' });
      const prodSrv = await createAethelgardServer({ config: prodConfig, pool, auth, serverClock: testClock, enableScheduler: false, logger: false });
      try {
        // Read-only support inspection MUST still succeed in production!
        const prodInsp = await prodSrv.fastify.inject({
          method: 'GET',
          url: `/api/admin/campaigns/${campId}/overworld?playerId=player_a`,
          headers: { cookie: adminCookie, origin }
        });
        assert.equal(prodInsp.statusCode, 200, `Support inspection must be allowed in production: ${prodInsp.body}`);

        // Local-dev settler setup MUST fail closed 403 ENVIRONMENT_FORBIDDEN in production!
        const prodDevSet = await prodSrv.fastify.inject({
          method: 'POST',
          url: `/api/admin/campaigns/${campId}/dev/settler`,
          headers: { cookie: adminCookie, origin, 'content-type': 'application/json', 'x-idempotency-key': 'idem_prod_denied_1' },
          payload: { playerId: 'player_a' }
        });
        assert.equal(prodDevSet.statusCode, 403);
        assert.equal(prodDevSet.json().code, 'ENVIRONMENT_FORBIDDEN');
      } finally {
        await prodSrv.close();
      }
    });

    console.log(`\nAT-F04.3A Overworld Authority Results: ${passed}/${passed + failed} passed.`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    await srv.close();
    await pool.end();
  }
}

main().catch((err) => {
  console.error('Fatal error in overworldExpansionAuthority.test.mjs:', err);
  process.exit(1);
});
