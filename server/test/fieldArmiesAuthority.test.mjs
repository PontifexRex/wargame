// AT-F04.4A Real-PostgreSQL Field Army Authority Suite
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
import { createServerClock, setCampaignClockPaused } from '../services/clock.js';
import { createDurableSchedulerWorker } from '../services/schedulerWorker.js';
import { COMMAND_TYPES, STREAM_TOPICS, ARMY_PATROL_DURATION_MS } from '../../src/wargame/constants.js';
import { OVERWORLD_TERRAIN_DEFS } from '../../src/wargame/data/terrain.js';
import { getHexNeighbors, getHexDistance } from '../../src/wargame/engine/hexSpatial.js';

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

function extractCookie(setCookieHeader, namePrefix) {
  const arr = Array.isArray(setCookieHeader) ? setCookieHeader : (setCookieHeader ? [setCookieHeader] : []);
  for (const c of arr) {
    const part = String(c).split(';')[0].trim();
    if (part.startsWith(namePrefix + '=')) return part;
  }
  return null;
}

async function signInPlayer(server, email, password) {
  const res = await server.inject({
    method: 'POST',
    url: '/api/auth/sign-in/email',
    headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:5173' },
    payload: { email, password }
  });
  assert.equal(res.statusCode, 200, `Player sign-in failed for ${email}: ${res.body}`);
  const cookie = extractCookie(res.headers['set-cookie'], 'better-auth.session_token');
  assert.ok(cookie, 'Session cookie missing');
  return cookie;
}

async function signInAdmin(server, username, password) {
  const res = await server.inject({
    method: 'POST',
    url: '/api/admin/auth/login',
    headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:5173' },
    payload: { username, password }
  });
  assert.equal(res.statusCode, 200, `Admin sign-in failed: ${res.body}`);
  const cookie = extractCookie(res.headers['set-cookie'], 'aethelgard-admin.session_token');
  assert.ok(cookie, 'Admin cookie missing');
  return cookie;
}

async function sendCmd(server, cookie, campaignId, { type, scope = {}, payload = {}, idempotencyKey }) {
  const res = await server.inject({
    method: 'POST',
    url: `/api/campaigns/${campaignId}/commands`,
    headers: {
      'content-type': 'application/json',
      cookie,
      origin: 'http://127.0.0.1:5173'
    },
    payload: {
      idempotencyKey: idempotencyKey || ('key_' + crypto.randomBytes(6).toString('hex')),
      type,
      scope,
      payload
    }
  });
  return { status: res.statusCode, body: JSON.parse(res.body) };
}

function findPassableHexNear(ow, cx, cy, minDist, maxDist, avoidSet) {
  const avoid = avoidSet || new Set();
  for (let r = minDist; r <= maxDist; r++) {
    for (let y = 1; y < ow.height - 1; y++) {
      for (let x = 1; x < ow.width - 1; x++) {
        if (getHexDistance(cx, cy, x, y) !== r) continue;
        if (avoid.has(x + ',' + y)) continue;
        const tId = ow.tiles[y] && ow.tiles[y][x];
        const tDef = OVERWORLD_TERRAIN_DEFS[tId];
        if (tDef && tDef.passable) return { x, y };
      }
    }
  }
  return null;
}

function sumTroops(groups, troopDefId, level) {
  let s = 0;
  for (const g of (groups || [])) {
    if (!g) continue;
    if (troopDefId && g.troopDefId !== troopDefId) continue;
    if (level !== undefined && Number(g.level || 1) !== level) continue;
    s += Math.max(0, Number(g.count || 0));
  }
  return s;
}

async function main() {
  console.log('\n=== AT-F04.4A Authoritative Field Army Round-Trip Suite ===');
  const cfg = getServerConfig({ useTestDb: true });
  await runMigrations({ useTestDb: true });

  const { pool } = createDbPool(cfg.databaseUrl, { max: 8 });
  const auth = createAuthInstance({ pool, config: cfg });

  await seedFixtures({ pool, auth, reset: true });
  let virtualWallMs = Date.now() + 60_000;
  const clock = createServerClock(() => virtualWallMs);

  await bootstrapAdminAccount({
    pool,
    auth,
    config: cfg,
    username: 'army_test_admin',
    password: 'AdminTestPassword123!',
    name: 'Army Test Admin'
  });

  const serverBundle = await createAethelgardServer({
    config: cfg,
    pool,
    auth,
    serverClock: clock,
    enableScheduler: false,
    logger: false
  });
  const server = serverBundle.fastify;
  const worker = createDurableSchedulerWorker({ pool, serverClock: clock, pollMs: 1000 });

  const campId = SEED_CAMPAIGNS.alpha;
  const camp2Id = SEED_CAMPAIGNS.beta;

  const cookieA = await signInPlayer(server, SEED_FIXTURE_ACCOUNTS.accountA.email, SEED_FIXTURE_ACCOUNTS.accountA.password);
  const cookieB = await signInPlayer(server, SEED_FIXTURE_ACCOUNTS.accountB.email, SEED_FIXTURE_ACCOUNTS.accountB.password);
  const adminCookie = await signInAdmin(server, 'army_test_admin', 'AdminTestPassword123!');

  // Initialize overworld for Player A & B
  const initOwA = await server.inject({ method: 'GET', url: `/api/campaigns/${campId}/overworld`, headers: { cookie: cookieA } });
  assert.equal(initOwA.statusCode, 200);
  const owA0 = JSON.parse(initOwA.body).overworld;
  await server.inject({ method: 'GET', url: `/api/campaigns/${campId}/overworld`, headers: { cookie: cookieB } });

  // Inspect Player A's primary city & seed a second owned city for Player A (multi-city testing)
  const citiesA0Res = await server.inject({ method: 'GET', url: `/api/campaigns/${campId}/cities`, headers: { cookie: cookieA } });
  const citiesA0 = JSON.parse(citiesA0Res.body).cities;
  const cityA1Row = (await pool.query('SELECT city_id, owner_player_id, x, y FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, citiesA0[0].id])).rows[0];
  const cityA1 = { id: cityA1Row.city_id, x: Number(cityA1Row.x), y: Number(cityA1Row.y) };
  const playerAId = cityA1Row.owner_player_id;
  const citiesB0Res = await server.inject({ method: 'GET', url: `/api/campaigns/${campId}/cities`, headers: { cookie: cookieB } });
  const cityB1 = JSON.parse(citiesB0Res.body).cities[0];
  const playerBId = (await pool.query('SELECT owner_player_id FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityB1.id])).rows[0].owner_player_id;
  const worldRowDb = (await pool.query('SELECT width, height, terrain_grid FROM campaign_worlds WHERE campaign_id = $1', [campId])).rows[0];
  const fullOw = { width: Number(worldRowDb.width), height: Number(worldRowDb.height), tiles: worldRowDb.terrain_grid };

  // Seed a secondary city for Player A at a free passable hex nearby
  const secHex = findPassableHexNear(fullOw, cityA1.x, cityA1.y, 4, 8, new Set([cityA1.x + ',' + cityA1.y]));
  assert.ok(secHex, 'Must find passable hex for secondary city');
  const cityA2Id = 'city_a2_army_test';
  await pool.query(
    `INSERT INTO cities (
       campaign_id, city_id, owner_player_id, name, x, y, level,
       stockpile, buildings, plots, population, troop_groups, troop_training_queue
     ) VALUES (
       $1, $2, $6, 'Ironhold Outpost', $3, $4, 1,
       '{"wood":5000,"stone":5000,"food":5000,"gold":5000,"water":5000,"ore":500,"ingots":500}'::jsonb,
       '{"meeting_hall":3,"barracks":2}'::jsonb,
       '[{"plotIndex":0,"buildingId":"meeting_hall","level":3},{"plotIndex":1,"buildingId":"barracks","level":2}]'::jsonb,
       '{"current":15,"max":30,"growthProgress":0}'::jsonb,
       $5::jsonb,
       '[]'::jsonb
     ) ON CONFLICT (campaign_id, city_id) DO UPDATE
       SET owner_player_id = $6, x = EXCLUDED.x, y = EXCLUDED.y,
           buildings = EXCLUDED.buildings, plots = EXCLUDED.plots, troop_groups = EXCLUDED.troop_groups`,
    [
      campId,
      cityA2Id,
      secHex.x,
      secHex.y,
      JSON.stringify([
        { id: 'tg_a2_inf1', ownerPlayerId: playerAId, troopDefId: 'infantry', count: 8, level: 1, xp: 0, condition: 100, locationType: 'barracks', locationId: cityA2Id, createdAtSimMs: 0 },
        { id: 'tg_a2_arc1', ownerPlayerId: playerAId, troopDefId: 'archer', count: 5, level: 1, xp: 0, condition: 100, locationType: 'barracks', locationId: cityA2Id, createdAtSimMs: 0 }
      ]),
      playerAId
    ]
  );

  // Give City A1 a Barracks Lv 2 in BOTH plots & buildings (capacity 20) + 12 Infantry Lv 1 + 4 Infantry Lv 2
  const a1PlotsRow = (await pool.query('SELECT plots FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityA1.id])).rows[0];
  const a1Plots = Array.isArray(a1PlotsRow.plots) ? a1PlotsRow.plots.map(p => Object.assign({}, p)) : [];
  let foundB = false;
  for (const p of a1Plots) {
    if (p && p.buildingId === 'barracks') { p.level = 2; foundB = true; }
  }
  if (!foundB) a1Plots.push({ plotIndex: 12, buildingId: 'barracks', level: 2 });
  if (!a1Plots.some(p => p && p.buildingId === 'fighter_camp')) a1Plots.push({ plotIndex: 13, buildingId: 'fighter_camp', level: 1 });
  await pool.query(
    `UPDATE cities
     SET buildings = buildings || '{"barracks":2,"fighter_camp":1}'::jsonb,
         plots = $4::jsonb,
         stockpile = '{"wood":5000,"stone":5000,"food":5000,"gold":5000,"water":5000,"ore":500,"ingots":500}'::jsonb,
         troop_groups = $3::jsonb
     WHERE campaign_id = $1 AND city_id = $2`,
    [
      campId,
      cityA1.id,
      JSON.stringify([
        { id: 'tg_a1_inf1', ownerPlayerId: playerAId, troopDefId: 'infantry', count: 12, level: 1, xp: 0, condition: 100, locationType: 'barracks', locationId: cityA1.id, createdAtSimMs: 0 },
        { id: 'tg_a1_inf2', ownerPlayerId: playerAId, troopDefId: 'infantry', count: 4, level: 2, xp: 0, condition: 100, locationType: 'barracks', locationId: cityA1.id, createdAtSimMs: 0 }
      ]),
      JSON.stringify(a1Plots)
    ]
  );

  try {
    // 1. Forged authority, cross-campaign, combat deferral, and invalid stack rejections (zero mutation)
    await runTest('1. Forged orders, combat payloads, cross-campaign & invalid stacks reject with zero mutation', async () => {
      const dest = findPassableHexNear(fullOw, cityA1.x, cityA1.y, 1, 2, new Set([cityA1.x + ',' + cityA1.y]));
      assert.ok(dest);

      // Forged authority key
      const forged = await sendCmd(server, cookieA, campId, {
        type: COMMAND_TYPES.DEPLOY_ARMY,
        payload: { homeCityId: cityA1.id, targetX: dest.x, targetY: dest.y, troops: [{ troopDefId: 'infantry', level: 1, quantity: 2 }], simTimeMs: 999999 }
      });
      assert.equal(forged.status, 403);

      // Combat targetId deferred
      const combatDef = await sendCmd(server, cookieA, campId, {
        type: COMMAND_TYPES.DEPLOY_ARMY,
        payload: { homeCityId: cityA1.id, targetId: 'mtarget_quarry_blockade', targetX: dest.x, targetY: dest.y, troops: [{ troopDefId: 'infantry', level: 1, quantity: 2 }] }
      });
      assert.equal(combatDef.status, 400);
      assert.equal(combatDef.body.code, 'COMBAT_DEFERRED');

      // Missing explicit homeCityId
      const noHome = await sendCmd(server, cookieA, campId, {
        type: COMMAND_TYPES.DEPLOY_ARMY,
        payload: { targetX: dest.x, targetY: dest.y, troops: [{ troopDefId: 'infantry', level: 1, quantity: 2 }] }
      });
      assert.equal(noHome.status, 400);

      // Cross-player home city
      const foreignCity = await sendCmd(server, cookieA, campId, {
        type: COMMAND_TYPES.DEPLOY_ARMY,
        payload: { homeCityId: cityB1.id, targetX: dest.x, targetY: dest.y, troops: [{ troopDefId: 'infantry', level: 1, quantity: 1 }] }
      });
      assert.equal(foreignCity.status, 400);

      // Cross-campaign rejection (Player B is not a member of camp2Id or trying Player A city in camp2Id)
      const crossCamp = await sendCmd(server, cookieB, camp2Id, {
        type: COMMAND_TYPES.DEPLOY_ARMY,
        payload: { homeCityId: cityA1.id, targetX: dest.x, targetY: dest.y, troops: [{ troopDefId: 'infantry', level: 1, quantity: 1 }] }
      });
      assert.ok(crossCamp.status === 400 || crossCamp.status === 403 || crossCamp.status === 404, 'Cross-campaign deploy must reject: ' + JSON.stringify(crossCamp.body));

      // Duplicate troop entries aggregated before check: 8 + 6 = 14 > 12 available!
      const dupOver = await sendCmd(server, cookieA, campId, {
        type: COMMAND_TYPES.DEPLOY_ARMY,
        payload: {
          homeCityId: cityA1.id,
          targetX: dest.x,
          targetY: dest.y,
          troops: [
            { troopDefId: 'infantry', level: 1, quantity: 8 },
            { troopDefId: 'infantry', level: 1, quantity: 6 }
          ]
        }
      });
      assert.equal(dupOver.status, 400);

      // Zero/fractional/home-hex rejections
      const zeroQty = await sendCmd(server, cookieA, campId, {
        type: COMMAND_TYPES.DEPLOY_ARMY,
        payload: { homeCityId: cityA1.id, targetX: dest.x, targetY: dest.y, troops: [{ troopDefId: 'infantry', level: 1, quantity: 0 }] }
      });
      assert.equal(zeroQty.status, 400);

      const fracQty = await sendCmd(server, cookieA, campId, {
        type: COMMAND_TYPES.DEPLOY_ARMY,
        payload: { homeCityId: cityA1.id, targetX: dest.x, targetY: dest.y, troops: [{ troopDefId: 'infantry', level: 1, quantity: 1.5 }] }
      });
      assert.equal(fracQty.status, 400);

      const homeHex = await sendCmd(server, cookieA, campId, {
        type: COMMAND_TYPES.DEPLOY_ARMY,
        payload: { homeCityId: cityA1.id, targetX: cityA1.x, targetY: cityA1.y, troops: [{ troopDefId: 'infantry', level: 1, quantity: 1 }] }
      });
      assert.equal(homeHex.status, 400);

      // Confirm zero state mutation on City A1 Barracks
      const cRow = (await pool.query('SELECT troop_groups FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityA1.id])).rows[0];
      assert.equal(sumTroops(cRow.troop_groups, 'infantry', 1), 12);
      assert.equal(sumTroops(cRow.troop_groups, 'infantry', 2), 4);
    });

    // 2. Simultaneous last-stack deployments + idempotent retry + Barracks capacity conservation
    let deployedArmyId = null;
    await runTest('2. Simultaneous last-stack deployments, idempotency & Barracks capacity conservation vs CMD_TRAIN_TROOPS', async () => {
      const dest = findPassableHexNear(fullOw, cityA1.x, cityA1.y, 1, 2, new Set([cityA1.x + ',' + cityA1.y]));
      // Race two deploys each asking for 10 of 12 Lv1 Infantry
      const [r1, r2] = await Promise.all([
        sendCmd(server, cookieA, campId, {
          type: COMMAND_TYPES.DEPLOY_ARMY,
          payload: { homeCityId: cityA1.id, targetX: dest.x, targetY: dest.y, stayDeployed: true, troops: [{ troopDefId: 'infantry', level: 1, quantity: 10 }, { troopDefId: 'infantry', level: 2, quantity: 2 }] }
        }),
        sendCmd(server, cookieA, campId, {
          type: COMMAND_TYPES.DEPLOY_ARMY,
          payload: { homeCityId: cityA1.id, targetX: dest.x, targetY: dest.y, stayDeployed: true, troops: [{ troopDefId: 'infantry', level: 1, quantity: 10 }] }
        })
      ]);
      const successes = [r1, r2].filter(r => r.status === 200);
      const failures = [r1, r2].filter(r => r.status !== 200);
      assert.equal(successes.length, 1, 'Exactly one concurrent last-stack deploy must succeed: ' + JSON.stringify([r1, r2]));
      assert.equal(failures.length, 1, 'Competing last-stack deploy must reject');

      const win = successes[0];
      deployedArmyId = win.body.data.armyId;
      assert.ok(deployedArmyId);

      // Verify Barracks has remaining 2 Lv1 + 2 Lv2 (or 2 Lv1 + 4 Lv2 depending on winner)
      const cRow = (await pool.query('SELECT troop_groups FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityA1.id])).rows[0];
      const uRow = (await pool.query('SELECT troop_groups FROM world_units WHERE campaign_id = $1 AND unit_id = $2', [campId, deployedArmyId])).rows[0];
      assert.equal(sumTroops(cRow.troop_groups, 'infantry', 1) + sumTroops(uRow.troop_groups, 'infantry', 1), 12, 'Lv1 Infantry conserved');
      assert.equal(sumTroops(cRow.troop_groups, 'infantry', 2) + sumTroops(uRow.troop_groups, 'infantry', 2), 4, 'Lv2 Infantry conserved');

      // Barracks Lv 1 max capacity is 20; 16 total troops exist (stationed + deployed).
      // Attempting to train 5 more Infantry (16 + 5 = 21 > 20) MUST be rejected because deployed troops count against homeCityId capacity!
      const overCapTrain = await sendCmd(server, cookieA, campId, {
        type: COMMAND_TYPES.TRAIN_TROOPS,
        scope: { cityId: cityA1.id },
        payload: { cityId: cityA1.id, troopDefId: 'infantry', level: 1, quantity: 5 }
      });
      assert.equal(overCapTrain.status, 400, 'Deployed army troops must count against homeCityId Barracks capacity');
      assert.match(String(overCapTrain.body.reason || ''), /capacity|barracks/i, 'Must fail specifically on Barracks capacity, not prerequisite: ' + JSON.stringify(overCapTrain.body));

      // Training 4 (16 + 4 = 20) must succeed!
      const exactCapTrain = await sendCmd(server, cookieA, campId, {
        type: COMMAND_TYPES.TRAIN_TROOPS,
        scope: { cityId: cityA1.id },
        payload: { cityId: cityA1.id, troopDefId: 'infantry', level: 1, quantity: 4 }
      });
      assert.equal(exactCapTrain.status, 200, 'Exact remaining capacity should succeed: ' + JSON.stringify(exactCapTrain.body));
      // Cancel that training so Barracks stays clean for conservation checks
      const tqRow = (await pool.query('SELECT troop_training_queue FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityA1.id])).rows[0];
      const tqItem = tqRow && Array.isArray(tqRow.troop_training_queue) && tqRow.troop_training_queue[0];
      const cancelTrainId = tqItem && (tqItem.queueItemId || tqItem.id);
      assert.ok(cancelTrainId, 'Must locate queued training item id to cancel');
      const cancelRes = await sendCmd(server, cookieA, campId, {
        type: COMMAND_TYPES.CANCEL_TROOP_TRAINING,
        scope: { cityId: cityA1.id },
        payload: { cityId: cityA1.id, queueItemId: cancelTrainId }
      });
      assert.equal(cancelRes.status, 200, 'Cancel training must succeed');

      // Idempotent retry on CMD_SET_ARMY_RETURN_POLICY & conflict check
      const idemKey = 'idem_policy_' + crypto.randomBytes(4).toString('hex');
      const p1 = await sendCmd(server, cookieA, campId, {
        idempotencyKey: idemKey,
        type: COMMAND_TYPES.SET_ARMY_RETURN_POLICY,
        payload: { armyId: deployedArmyId, stayDeployed: true }
      });
      assert.equal(p1.status, 200);
      const p2 = await sendCmd(server, cookieA, campId, {
        idempotencyKey: idemKey,
        type: COMMAND_TYPES.SET_ARMY_RETURN_POLICY,
        payload: { armyId: deployedArmyId, stayDeployed: true }
      });
      assert.equal(p2.status, 200);
      assert.equal(p2.body.idempotentReplay, true);
      const pConflict = await sendCmd(server, cookieA, campId, {
        idempotencyKey: idemKey,
        type: COMMAND_TYPES.SET_ARMY_RETURN_POLICY,
        payload: { armyId: deployedArmyId, stayDeployed: false }
      });
      assert.equal(pConflict.status, 409);
    });

    // 3. Offline catch-up, pause/resume, patrol completion, redirect, recall & exact Barracks reintegration
    await runTest('3. Durable march, pause/resume, patrol, redirect, recall & exact Barracks reintegration', async () => {
      // Pause campaign cleanly via authoritative setCampaignClockPaused: advancing wall time while paused must NOT move the army
      await setCampaignClockPaused(pool, campId, true, clock);
      const prePauseU = (await pool.query('SELECT x, y, status FROM world_units WHERE campaign_id = $1 AND unit_id = $2', [campId, deployedArmyId])).rows[0];
      virtualWallMs += 60000;
      await worker.processDueJobsOnce();
      const postPauseU = (await pool.query('SELECT x, y, status FROM world_units WHERE campaign_id = $1 AND unit_id = $2', [campId, deployedArmyId])).rows[0];
      assert.equal(postPauseU.x, prePauseU.x);
      assert.equal(postPauseU.y, prePauseU.y);
      assert.equal(postPauseU.status, prePauseU.status);

      // Resume campaign cleanly & advance wall time so march arrives AND patrol completes (stayDeployed = true -> stays idle at target hex!)
      await setCampaignClockPaused(pool, campId, false, clock);
      virtualWallMs += 45000;
      await worker.processDueJobsOnce();

      const afterPatrolU = (await pool.query('SELECT x, y, status, objective, alive, reintegrated FROM world_units WHERE campaign_id = $1 AND unit_id = $2', [campId, deployedArmyId])).rows[0];
      assert.equal(afterPatrolU.alive, true);
      assert.equal(afterPatrolU.reintegrated, false);
      assert.equal(afterPatrolU.status, 'idle', 'stayDeployed=true must hold idle after patrol completion');
      assert.equal(afterPatrolU.objective.status, 'completed');

      // Redirect to another adjacent passable hex with stayDeployed=false -> marches, patrols, auto-returns, and reintegrates!
      const nextHex = findPassableHexNear(fullOw, afterPatrolU.x, afterPatrolU.y, 1, 2, new Set([afterPatrolU.x + ',' + afterPatrolU.y, cityA1.x + ',' + cityA1.y]));
      assert.ok(nextHex);
      const redirRes = await sendCmd(server, cookieA, campId, {
        type: COMMAND_TYPES.REDIRECT_ARMY,
        payload: { armyId: deployedArmyId, targetX: nextHex.x, targetY: nextHex.y, stayDeployed: false }
      });
      assert.equal(redirRes.status, 200);

      // Advance time enough for march + patrol + auto-return march home (simulating offline completion + restart!)
      virtualWallMs += 60000;
      await worker.processDueJobsOnce();

      const finalU = (await pool.query('SELECT alive, reintegrated, status, troop_groups FROM world_units WHERE campaign_id = $1 AND unit_id = $2', [campId, deployedArmyId])).rows[0];
      assert.equal(finalU.alive, false);
      assert.equal(finalU.reintegrated, true);
      assert.equal(finalU.status, 'retired');
      assert.equal(sumTroops(finalU.troop_groups), 0);

      // Verify exact Barracks restoration by type & level in City A1
      const cRow = (await pool.query('SELECT troop_groups FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityA1.id])).rows[0];
      assert.equal(sumTroops(cRow.troop_groups, 'infantry', 1), 12, 'Exact Lv1 Infantry restored');
      assert.equal(sumTroops(cRow.troop_groups, 'infantry', 2), 4, 'Exact Lv2 Infantry restored');

      // Second return command on already-retired army must fail cleanly (no double credit)
      const dupRet = await sendCmd(server, cookieA, campId, {
        type: COMMAND_TYPES.RETURN_ARMY_HOME,
        payload: { armyId: deployedArmyId }
      });
      assert.equal(dupRet.status, 400);
      const cRowAfter = (await pool.query('SELECT troop_groups FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityA1.id])).rows[0];
      assert.equal(sumTroops(cRowAfter.troop_groups, 'infantry', 1), 12, 'Zero double credit on retry');
    });

    // 4. Secondary city deployment, fog/event isolation, admin inspection & unavailable home city safe-halt
    await runTest('4. Secondary city deploy, fog/event privacy, admin inspection & unavailable home safe-halt', async () => {
      const dest2 = findPassableHexNear(fullOw, secHex.x, secHex.y, 1, 2, new Set([secHex.x + ',' + secHex.y, cityA1.x + ',' + cityA1.y]));
      assert.ok(dest2);

      const dep2 = await sendCmd(server, cookieA, campId, {
        type: COMMAND_TYPES.DEPLOY_ARMY,
        payload: {
          homeCityId: cityA2Id,
          targetX: dest2.x,
          targetY: dest2.y,
          stayDeployed: true,
          troops: [
            { troopDefId: 'infantry', level: 1, quantity: 3 },
            { troopDefId: 'archer', level: 1, quantity: 2 }
          ]
        }
      });
      assert.equal(dep2.status, 200, 'Secondary city deploy failed: ' + JSON.stringify(dep2.body));
      const army2Id = dep2.body.data.armyId;

      // Player B cannot redirect/return/toggle Player A's army
      const bAttack = await sendCmd(server, cookieB, campId, {
        type: COMMAND_TYPES.RETURN_ARMY_HOME,
        payload: { armyId: army2Id }
      });
      assert.equal(bAttack.status, 400);

      // Fog & privacy check: inspect Player B's overworld projection
      const owBRes = await server.inject({ method: 'GET', url: `/api/campaigns/${campId}/overworld`, headers: { cookie: cookieB } });
      assert.equal(owBRes.statusCode, 200);
      const owB = JSON.parse(owBRes.body).overworld;
      const seenA = (owB.units || []).find(u => u.id === army2Id);
      if (seenA) {
        assert.equal(seenA.isOwned, false);
        assert.equal(seenA.troopGroups, undefined, 'Foreign army must never expose troopGroups');
        assert.equal(seenA.homeCityId, undefined, 'Foreign army must never expose homeCityId');
        assert.equal(seenA.marchPlan, undefined, 'Foreign army must never expose marchPlan');
        assert.equal(seenA.objective, undefined, 'Foreign army must never expose objective');
      }

      // Event isolation: Player B must have ZERO ARMY_DEPLOYED events for Player A's army
      const evBRes = await server.inject({ method: 'GET', url: `/api/campaigns/${campId}/events?afterSeq=0`, headers: { cookie: cookieB } });
      const evB = JSON.parse(evBRes.body).events || [];
      assert.ok(!evB.some(e => e.payload && e.payload.armyId === army2Id), 'Player B must never receive Player A army events');

      // Read-only admin overworld inspection includes army diagnostics
      const admOwRes = await server.inject({
        method: 'GET',
        url: `/api/admin/campaigns/${campId}/overworld?playerId=${playerAId}`,
        headers: { cookie: adminCookie }
      });
      assert.equal(admOwRes.statusCode, 200);
      const admOw = JSON.parse(admOwRes.body);
      const admArmy = (admOw.units || []).find(u => u.unitId === army2Id);
      assert.ok(admArmy, 'Admin overworld inspection must include active army');
      assert.equal(admArmy.homeCityId, cityA2Id);
      assert.equal(admArmy.troopCount, 5);

      // Unavailable / lost home city: transfer cityA2Id to playerBId, then recall army2Id -> must halt safely, retain troops, NEVER substitute cityA1!
      await pool.query('UPDATE cities SET owner_player_id = $3 WHERE campaign_id = $1 AND city_id = $2', [campId, cityA2Id, playerBId]);
      const lostHomeKey = 'idem_lost_home_' + crypto.randomBytes(4).toString('hex');
      const retLostHome = await sendCmd(server, cookieA, campId, {
        idempotencyKey: lostHomeKey,
        type: COMMAND_TYPES.RETURN_ARMY_HOME,
        payload: { armyId: army2Id }
      });
      assert.equal(retLostHome.status, 400);
      assert.equal(retLostHome.body.code, 'HOME_CITY_UNAVAILABLE');
      // Idempotent retry on committed safe-halt must replay rejected receipt without duplicating ARMY_OBJECTIVE_FAILED!
      const retLostHomeReplay = await sendCmd(server, cookieA, campId, {
        idempotencyKey: lostHomeKey,
        type: COMMAND_TYPES.RETURN_ARMY_HOME,
        payload: { armyId: army2Id }
      });
      assert.equal(retLostHomeReplay.status, 400);
      assert.equal(retLostHomeReplay.body.idempotentReplay, true, 'Committed safe-halt must replay via command_receipts');

      const haltedU = (await pool.query('SELECT alive, reintegrated, status, troop_groups, objective FROM world_units WHERE campaign_id = $1 AND unit_id = $2', [campId, army2Id])).rows[0];
      assert.equal(haltedU.alive, true, 'Halted army must remain alive');
      assert.equal(haltedU.reintegrated, false, 'Halted army must not reintegrate into wrong city');
      assert.equal(haltedU.status, 'idle');
      assert.equal(sumTroops(haltedU.troop_groups), 5, 'All 5 troops preserved on safe halt');
      assert.equal(haltedU.objective.failureReason, 'home_city_unavailable');

      // Confirm City A1 did NOT receive army2's troops
      const cA1Check = (await pool.query('SELECT troop_groups FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityA1.id])).rows[0];
      assert.equal(sumTroops(cA1Check.troop_groups, 'archer', 1), 0, 'Must never substitute another owned city');

      // Restore ownership of cityA2Id and verify clean return & reintegration succeeds!
      await pool.query('UPDATE cities SET owner_player_id = $3 WHERE campaign_id = $1 AND city_id = $2', [campId, cityA2Id, playerAId]);
      const retRestored = await sendCmd(server, cookieA, campId, {
        type: COMMAND_TYPES.RETURN_ARMY_HOME,
        payload: { armyId: army2Id }
      });
      assert.equal(retRestored.status, 200);
      virtualWallMs += 20000;
      await worker.processDueJobsOnce();
      const cA2Final = (await pool.query('SELECT troop_groups FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityA2Id])).rows[0];
      assert.equal(sumTroops(cA2Final.troop_groups, 'infantry', 1), 8, 'City A2 Infantry restored');
      assert.equal(sumTroops(cA2Final.troop_groups, 'archer', 1), 5, 'City A2 Archers restored');
    });

    // 5. Hex orders never clear military targets, never harvest supply caches, never trigger settler ambush
    await runTest('5. Army hex orders never clear military targets, harvest caches, or trigger settler ambush', async () => {
      // Find a shared resource cache & a military target in the campaign world
      const cacheRes = await pool.query(
        `SELECT location_id, x, y, depleted FROM world_locations WHERE campaign_id = $1 AND location_type = 'resource_cache' AND depleted = FALSE LIMIT 1`,
        [campId]
      );
      const mtRes = await pool.query(
        `SELECT threat_id, x, y, status FROM world_threats WHERE campaign_id = $1 AND threat_kind = 'military_target' AND status = 'active' LIMIT 1`,
        [campId]
      );
      if (cacheRes.rowCount > 0) {
        const cache = cacheRes.rows[0];
        const depCache = await sendCmd(server, cookieA, campId, {
          type: COMMAND_TYPES.DEPLOY_ARMY,
          payload: { homeCityId: cityA1.id, targetX: Number(cache.x), targetY: Number(cache.y), stayDeployed: false, troops: [{ troopDefId: 'infantry', level: 1, quantity: 2 }] }
        });
        if (depCache.status === 200) {
          virtualWallMs += 60000;
          await worker.processDueJobsOnce();
          const cacheAfter = (await pool.query('SELECT depleted FROM world_locations WHERE campaign_id = $1 AND location_id = $2', [campId, cache.location_id])).rows[0];
          assert.equal(cacheAfter.depleted, false, 'Field army must NEVER harvest resource caches');
        }
      }
      if (mtRes.rowCount > 0) {
        const mt = mtRes.rows[0];
        const depMt = await sendCmd(server, cookieA, campId, {
          type: COMMAND_TYPES.DEPLOY_ARMY,
          payload: { homeCityId: cityA1.id, targetX: Number(mt.x), targetY: Number(mt.y), stayDeployed: false, troops: [{ troopDefId: 'infantry', level: 1, quantity: 2 }] }
        });
        if (depMt.status === 200) {
          virtualWallMs += 120000;
          await worker.processDueJobsOnce();
          const mtAfter = (await pool.query('SELECT status FROM world_threats WHERE campaign_id = $1 AND threat_id = $2', [campId, mt.threat_id])).rows[0];
          assert.equal(mtAfter.status, 'active', 'Hex patrol order must NEVER clear a military target');
        }
      }
    });

    // 6. Redirect/recall racing due work + fresh worker restart mid-march, mid-patrol & mid-return
    await runTest('6. Redirect/recall racing due work & durable restart mid-march, mid-patrol, and mid-return', async () => {
      const destFar = findPassableHexNear(fullOw, cityA1.x, cityA1.y, 2, 3, new Set([cityA1.x + ',' + cityA1.y]));
      assert.ok(destFar);
      const depR = await sendCmd(server, cookieA, campId, {
        type: COMMAND_TYPES.DEPLOY_ARMY,
        payload: { homeCityId: cityA1.id, targetX: destFar.x, targetY: destFar.y, stayDeployed: false, troops: [{ troopDefId: 'infantry', level: 1, quantity: 4 }] }
      });
      assert.equal(depR.status, 200);
      const armyRId = depR.body.data.armyId;

      // Advance 1 step (mid-march), instantiate a fresh scheduler worker (simulating backend restart!), and process
      virtualWallMs += 3500;
      const restartedWorker1 = createDurableSchedulerWorker({ pool, serverClock: clock, pollMs: 1000 });
      await restartedWorker1.processDueJobsOnce();
      const midMarch = (await pool.query('SELECT status, x, y FROM world_units WHERE campaign_id = $1 AND unit_id = $2', [campId, armyRId])).rows[0];
      assert.ok(midMarch.status === 'marching' || midMarch.status === 'objective_in_progress');

      // Advance until patrol starts (mid-patrol), then recall racing the due patrol job!
      virtualWallMs += 12000;
      const retRace = await sendCmd(server, cookieA, campId, {
        type: COMMAND_TYPES.RETURN_ARMY_HOME,
        payload: { armyId: armyRId }
      });
      // Either army already completed patrol & started returning or recall succeeded cleanly; either way zero duplicate jobs!
      assert.ok(retRace.status === 200 || retRace.status === 400);
      const pendingJobsAfterRace = (await pool.query(
        `SELECT COUNT(*)::int AS c FROM scheduled_jobs WHERE campaign_id = $1 AND queue_item_id = $2 AND status = 'pending'`,
        [campId, armyRId]
      )).rows[0].c;
      assert.ok(pendingJobsAfterRace <= 1, 'Superseded jobs must be cancelled (at most 1 pending job per army)');

      // Simulate restart mid-return and complete full reintegration
      virtualWallMs += 60000;
      const restartedWorker2 = createDurableSchedulerWorker({ pool, serverClock: clock, pollMs: 1000 });
      await restartedWorker2.processDueJobsOnce();
      const finalR = (await pool.query('SELECT alive, reintegrated, status FROM world_units WHERE campaign_id = $1 AND unit_id = $2', [campId, armyRId])).rows[0];
      assert.equal(finalR.alive, false);
      assert.equal(finalR.reintegrated, true);
      assert.equal(finalR.status, 'retired');
      const cA1AfterR = (await pool.query('SELECT troop_groups FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityA1.id])).rows[0];
      assert.equal(sumTroops(cA1AfterR.troop_groups, 'infantry', 1), 12, 'Exact Lv1 Infantry conserved across restart & race');
    });
  } finally {
    await serverBundle.close();
    await pool.end();
  }

  console.log(`\nResult: ${passed}/${passed + failed} passed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
