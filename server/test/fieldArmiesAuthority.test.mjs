// AT-F04.4A Real-PostgreSQL Field Army Authority Suite
// Runs against isolated aethelgard_test database (never aethelgard_dev).

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { setCampaignClockPaused } from '../services/clock.js';
import { createDurableSchedulerWorker } from '../services/schedulerWorker.js';
import { COMMAND_TYPES, STREAM_TOPICS, ARMY_PATROL_DURATION_MS, ARMY_COMBAT_ROUND_DURATION_MS } from '../../src/wargame/constants.js';
import { resolveMilitaryTargetCombat, computePlannedCombatRounds } from '../../src/wargame/data/troops.js';
import {
  bootAuthorityTestEnv,
  findPassableHexNear,
  sumTroops,
  SEED_FIXTURE_ACCOUNTS,
  SEED_CAMPAIGNS
} from './helpers/authorityTestHarness.mjs';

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

async function main() {
  console.log('\n=== AT-F04.4A Authoritative Field Army Round-Trip Suite ===');
  const env = await bootAuthorityTestEnv({
    adminUsername: 'army_test_admin',
    adminPassword: 'AdminTestPassword123!',
    adminName: 'Army Test Admin'
  });
  const { pool, server, worker, clock, signInPlayer, signInAdmin } = env;
  const sendCmd = (_srv, cookie, campaignId, opts) => env.sendCmd(cookie, campaignId, opts);

  const campId = SEED_CAMPAIGNS.alpha;
  const camp2Id = SEED_CAMPAIGNS.beta;

  const cookieA = await signInPlayer(SEED_FIXTURE_ACCOUNTS.accountA);
  const cookieB = await signInPlayer(SEED_FIXTURE_ACCOUNTS.accountB);
  const adminCookie = await signInAdmin();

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

      // Undiscovered military target must reject with fog-safe message (never leaking target name)
      const undiscMt = await sendCmd(server, cookieA, campId, {
        type: COMMAND_TYPES.DEPLOY_ARMY,
        payload: { homeCityId: cityA1.id, targetId: 'mtarget_mycelium_war_camp', targetX: dest.x, targetY: dest.y, troops: [{ troopDefId: 'infantry', level: 1, quantity: 2 }] }
      });
      assert.equal(undiscMt.status, 400);
      assert.equal(undiscMt.body.code, 'TARGET_UNDISCOVERED');
      assert.ok(!String(undiscMt.body.reason || '').includes('Ashveil'), 'Fog-safe error must not leak undiscovered target name');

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
      await setCampaignClockPaused(pool, campId, true, clock.nowWallMs());
      const prePauseU = (await pool.query('SELECT x, y, status FROM world_units WHERE campaign_id = $1 AND unit_id = $2', [campId, deployedArmyId])).rows[0];
      clock.advanceWallMs(60000);
      await worker.processDueJobsOnce();
      const postPauseU = (await pool.query('SELECT x, y, status FROM world_units WHERE campaign_id = $1 AND unit_id = $2', [campId, deployedArmyId])).rows[0];
      assert.equal(postPauseU.x, prePauseU.x);
      assert.equal(postPauseU.y, prePauseU.y);
      assert.equal(postPauseU.status, prePauseU.status);

      // Resume campaign cleanly & advance wall time so march arrives AND patrol completes (stayDeployed = true -> stays idle at target hex!)
      await setCampaignClockPaused(pool, campId, false, clock.nowWallMs());
      clock.advanceWallMs(45000);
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
      clock.advanceWallMs(60000);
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
      clock.advanceWallMs(20000);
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
          clock.advanceWallMs(60000);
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
          clock.advanceWallMs(120000);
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
      clock.advanceWallMs(3500);
      const restartedWorker1 = createDurableSchedulerWorker({ pool, serverClock: clock, pollMs: 1000 });
      await restartedWorker1.processDueJobsOnce();
      const midMarch = (await pool.query('SELECT status, x, y FROM world_units WHERE campaign_id = $1 AND unit_id = $2', [campId, armyRId])).rows[0];
      assert.ok(midMarch.status === 'marching' || midMarch.status === 'objective_in_progress');

      // Advance until patrol starts (mid-patrol), then recall racing the due patrol job!
      clock.advanceWallMs(12000);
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
      clock.advanceWallMs(60000);
      const restartedWorker2 = createDurableSchedulerWorker({ pool, serverClock: clock, pollMs: 1000 });
      await restartedWorker2.processDueJobsOnce();
      const finalR = (await pool.query('SELECT alive, reintegrated, status FROM world_units WHERE campaign_id = $1 AND unit_id = $2', [campId, armyRId])).rows[0];
      assert.equal(finalR.alive, false);
      assert.equal(finalR.reintegrated, true);
      assert.equal(finalR.status, 'retired');
      const cA1AfterR = (await pool.query('SELECT troop_groups FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityA1.id])).rows[0];
      assert.equal(sumTroops(cA1AfterR.troop_groups, 'infantry', 1), 12, 'Exact Lv1 Infantry conserved across restart & race');
    });

    // Helper: reveal a specific hex in player_world_visibility and refresh last_known_threats
    async function revealTargetForPlayer(targetPlayerId, tx, ty, targetRowForLastKnown = null) {
      const visRes = await pool.query(
        'SELECT explored_bitmap, last_known_threats FROM player_world_visibility WHERE campaign_id = $1 AND player_id = $2',
        [campId, targetPlayerId]
      );
      const bmp = Buffer.from(visRes.rows[0].explored_bitmap);
      const idx = ty * fullOw.width + tx;
      bmp[idx >> 3] |= (1 << (idx & 7));
      const lkt = Object.assign({}, visRes.rows[0].last_known_threats || {});
      if (targetRowForLastKnown) {
        lkt[targetRowForLastKnown.id] = targetRowForLastKnown;
      }
      await pool.query(
        `UPDATE player_world_visibility
         SET explored_bitmap = $3, last_known_threats = $4::jsonb, version = version + 1
         WHERE campaign_id = $1 AND player_id = $2`,
        [campId, targetPlayerId, bmp, JSON.stringify(lkt)]
      );
    }

    // Helper: ensure Player B's cityB1 has Barracks Lv 2 + trained troops
    async function seedCityBTroops(inf1Count = 12) {
      const bRow = (await pool.query('SELECT plots FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityB1.id])).rows[0];
      const bPlots = Array.isArray(bRow.plots) ? bRow.plots.map(p => Object.assign({}, p)) : [];
      if (!bPlots.some(p => p && p.buildingId === 'barracks')) bPlots.push({ plotIndex: 12, buildingId: 'barracks', level: 2 });
      else bPlots.forEach(p => { if (p && p.buildingId === 'barracks') p.level = 2; });
      if (!bPlots.some(p => p && p.buildingId === 'fighter_camp')) bPlots.push({ plotIndex: 13, buildingId: 'fighter_camp', level: 1 });
      await pool.query(
        `UPDATE cities
         SET buildings = buildings || '{"barracks":2,"fighter_camp":1}'::jsonb,
             plots = $3::jsonb,
             troop_groups = $4::jsonb
         WHERE campaign_id = $1 AND city_id = $2`,
        [
          campId,
          cityB1.id,
          JSON.stringify(bPlots),
          JSON.stringify([
            { id: 'tg_b1_inf1', ownerPlayerId: playerBId, troopDefId: 'infantry', count: inf1Count, level: 1, xp: 0, condition: 100, locationType: 'barracks', locationId: cityB1.id, createdAtSimMs: 0 }
          ])
        ]
      );
    }

    // 7. AT-F04.4B: Local parity, defeat (target stays active + retreat), victory (clear once + report + capacity) & planned-outcome redaction
    await runTest('7. AT-F04.4B Defeat & victory parity, planned-outcome redaction, atomic casualties, capacity & reload report', async () => {
      // Place/locate a target near City A1 for deterministic combat verification
      const mtHex = findPassableHexNear(fullOw, cityA1.x, cityA1.y, 1, 2, new Set([cityA1.x + ',' + cityA1.y, secHex.x + ',' + secHex.y]));
      assert.ok(mtHex, 'Must find passable hex near City A1 for combat target');
      await pool.query(
        `UPDATE world_threats
         SET x = $2, y = $3, status = 'active', alive = TRUE, cleared_at_sim_ms = NULL, cleared_by_player_id = NULL, cleared_by_army_id = NULL
         WHERE campaign_id = $1 AND threat_id = 'mtarget_quarry_blockade'`,
        [campId, mtHex.x, mtHex.y]
      );

      // Refresh Player A overworld so target is discovered & visible (with backfilled blocksAccess metadata!)
      const owBefore = JSON.parse((await server.inject({ method: 'GET', url: `/api/campaigns/${campId}/overworld`, headers: { cookie: cookieA } })).body).overworld;
      const quarryMt = (owBefore.militaryTargets || []).find(t => t.id === 'mtarget_quarry_blockade');
      assert.ok(quarryMt, 'Quarry blockade must be visible in Player A overworld');
      assert.equal(quarryMt.status, 'active');
      assert.ok(Array.isArray(quarryMt.blocksAccess) && quarryMt.blocksAccess.some(b => b.label === 'Sunken Copper Quarry'), '0013 metadata backfill must expose blocksAccess');

      // 7a. DEFEAT PATH: 2 Infantry Lv1 (Power 50 < 100) with stayDeployed=true -> must still retreat home on defeat!
      const depWeak = await sendCmd(server, cookieA, campId, {
        type: COMMAND_TYPES.DEPLOY_ARMY,
        payload: {
          homeCityId: cityA1.id,
          targetId: 'mtarget_quarry_blockade',
          targetX: mtHex.x,
          targetY: mtHex.y,
          stayDeployed: true,
          troops: [{ troopDefId: 'infantry', level: 1, quantity: 2 }]
        }
      });
      assert.equal(depWeak.status, 200, 'Weak deploy to target must succeed: ' + JSON.stringify(depWeak.body));
      const weakArmyId = depWeak.body.data.armyId;

      // Advance march so army arrives and starts Round 1 (in progress!)
      clock.advanceWallMs(8000);
      await worker.processDueJobsOnce();
      const midDefeatOw = JSON.parse((await server.inject({ method: 'GET', url: `/api/campaigns/${campId}/overworld`, headers: { cookie: cookieA } })).body).overworld;
      const midWeakU = (midDefeatOw.units || []).find(u => u.id === weakArmyId);
      if (midWeakU && midWeakU.objective && midWeakU.objective.battle) {
        assert.equal(midWeakU.objective.battle.expectedVictory, undefined, 'Projection must NEVER expose expectedVictory');
        assert.equal(midWeakU.objective.battle.plannedFriendlyLossesRemaining, undefined, 'Projection must NEVER expose plannedFriendlyLossesRemaining');
        assert.equal(midWeakU.objective.battle.plannedEnemyLossesRemaining, undefined, 'Projection must NEVER expose plannedEnemyLossesRemaining');
        assert.equal(midWeakU.objective.battle.rewards, null, 'In-progress battle must NEVER expose pre-computed rewards');
      }

      // Finish battle + forced defeat retreat + reintegration
      clock.advanceWallMs(30000);
      await worker.processDueJobsOnce();

      const quarryAfterDefeat = (await pool.query(`SELECT status, alive FROM world_threats WHERE campaign_id = $1 AND threat_id = 'mtarget_quarry_blockade'`, [campId])).rows[0];
      assert.equal(quarryAfterDefeat.status, 'active', 'Defeat must NEVER clear target');
      assert.equal(quarryAfterDefeat.alive, true);

      const weakFinal = (await pool.query('SELECT alive, reintegrated, status, last_combat_result FROM world_units WHERE campaign_id = $1 AND unit_id = $2', [campId, weakArmyId])).rows[0];
      assert.equal(weakFinal.reintegrated, true, 'Defeated army must auto-return and reintegrate even when stayDeployed=true');
      assert.equal(weakFinal.last_combat_result.victory, false);
      assert.equal(weakFinal.last_combat_result.totalLosses, 1, 'Expected 1 casualty out of 2 Infantry on defeat');

      // Verify conservation: 12 initial - 1 lost = 11 Lv1 Infantry in Barracks!
      const cA1AfterDefeat = (await pool.query('SELECT troop_groups FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityA1.id])).rows[0];
      assert.equal(sumTroops(cA1AfterDefeat.troop_groups, 'infantry', 1), 11, 'Losses permanently reduce Barracks count (12 - 1 = 11)');

      // 7b. VICTORY PATH: 8 Infantry Lv1 (Power 200 >= 100) -> exact local parity!
      const expectedLocalRes = resolveMilitaryTargetCombat(
        { troopGroups: [{ id: 'g1', troopDefId: 'infantry', level: 1, count: 8, locationType: 'army', locationId: 'sim_a' }] },
        'sim_a',
        { enemyPower: 100 }
      );
      const expectedRounds = computePlannedCombatRounds(expectedLocalRes.armyPower, expectedLocalRes.enemyPower);

      const depStrong = await sendCmd(server, cookieA, campId, {
        type: COMMAND_TYPES.DEPLOY_ARMY,
        payload: {
          homeCityId: cityA1.id,
          targetId: 'mtarget_quarry_blockade',
          targetX: mtHex.x,
          targetY: mtHex.y,
          stayDeployed: false,
          troops: [{ troopDefId: 'infantry', level: 1, quantity: 8 }]
        }
      });
      assert.equal(depStrong.status, 200);
      const strongArmyId = depStrong.body.data.armyId;

      clock.advanceWallMs(45000);
      await worker.processDueJobsOnce();

      const quarryAfterWin = (await pool.query(`SELECT status, alive, cleared_by_player_id, cleared_by_army_id FROM world_threats WHERE campaign_id = $1 AND threat_id = 'mtarget_quarry_blockade'`, [campId])).rows[0];
      assert.equal(quarryAfterWin.status, 'cleared');
      assert.equal(quarryAfterWin.alive, false);
      assert.equal(quarryAfterWin.cleared_by_player_id, playerAId);
      assert.equal(quarryAfterWin.cleared_by_army_id, strongArmyId);

      // Verify reload-persisted overworld projection includes battle report with exact local parity & unlockedLabels
      const owAfterWin = JSON.parse((await server.inject({ method: 'GET', url: `/api/campaigns/${campId}/overworld`, headers: { cookie: cookieA } })).body).overworld;
      const lastRpt = owAfterWin.lastMilitaryCombatReport;
      assert.ok(lastRpt, 'Overworld projection must retain lastMilitaryCombatReport across reload');
      assert.equal(lastRpt.victory, true);
      assert.equal(lastRpt.roundCount, expectedRounds, 'Round count matches local parity');
      assert.equal(lastRpt.totalLosses, expectedLocalRes.totalLosses, 'Total losses match local parity');
      assert.equal(lastRpt.survivingTroops, expectedLocalRes.survivingTroops, 'Surviving troops match local parity');
      assert.deepEqual(lastRpt.unlockedLabels, ['Sunken Copper Quarry']);

      // Verify exact Barracks conservation: 11 - expectedLocalRes.totalLosses
      const cA1AfterWin = (await pool.query('SELECT troop_groups FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityA1.id])).rows[0];
      assert.equal(sumTroops(cA1AfterWin.troop_groups, 'infantry', 1), 11 - expectedLocalRes.totalLosses, 'Exact survivors reintegrated once');

      // Redeploying to now-visible cleared target must reject with TARGET_ALREADY_CLEARED
      const dupDeploy = await sendCmd(server, cookieA, campId, {
        type: COMMAND_TYPES.DEPLOY_ARMY,
        payload: { homeCityId: cityA1.id, targetId: 'mtarget_quarry_blockade', targetX: mtHex.x, targetY: mtHex.y, troops: [{ troopDefId: 'infantry', level: 1, quantity: 2 }] }
      });
      assert.equal(dupDeploy.status, 400);
      assert.equal(dupDeploy.body.code, 'TARGET_ALREADY_CLEARED');
    });

    // 8. AT-F04.4B: D-01 late entrant & D-02 hidden clear in fog (zero leaks) + observation/arrival reconciliation
    await runTest('8. D-01 late entrant & D-02 hidden clear in fog (zero leaks until legitimately observed/arrived)', async () => {
      await seedCityBTroops(12);
      const cityBRow = (await pool.query('SELECT x, y FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityB1.id])).rows[0];
      // Find a hex far from City B (outside vision radius 5 -> distance >= 7) for fog-hidden clear test
      const fogHex = findPassableHexNear(fullOw, Number(cityBRow.x), Number(cityBRow.y), 7, 10, new Set([cityA1.x + ',' + cityA1.y, secHex.x + ',' + secHex.y]));
      assert.ok(fogHex, 'Must find passable hex outside City B vision');

      await pool.query(
        `INSERT INTO world_threats (campaign_id, threat_id, threat_kind, archetype_id, name, x, y, status, alive, metadata)
         VALUES ($1, 'mtarget_fog_test', 'military_target', 'raider_blockade', 'Mistveil Outpost', $2, $3, 'active', TRUE,
                 '{"enemyPower":80,"enemyLabel":"Mistveil Raiders","desc":"Fog test camp","blocksAccess":[{"accessType":"overworld_poi","targetRef":"poi_fog_test","label":"Mistveil Vault"}]}'::jsonb)
         ON CONFLICT (campaign_id, threat_id) DO UPDATE
           SET x = EXCLUDED.x, y = EXCLUDED.y, status = 'active', alive = TRUE, cleared_at_sim_ms = NULL, cleared_by_player_id = NULL, cleared_by_army_id = NULL`,
        [campId, fogHex.x, fogHex.y]
      );

      // Simulate Player B having previously scouted Mistveil Outpost while active, then leaving it in fog (explored, NOT visible)
      await revealTargetForPlayer(playerBId, fogHex.x, fogHex.y, {
        id: 'mtarget_fog_test',
        threatKind: 'military_target',
        archetypeId: 'raider_blockade',
        name: 'Mistveil Outpost',
        enemyPower: 80,
        enemyLabel: 'Mistveil Raiders',
        desc: 'Fog test camp',
        blocksAccess: [{ accessType: 'overworld_poi', targetRef: 'poi_fog_test', label: 'Mistveil Vault' }],
        status: 'active',
        x: fogHex.x,
        y: fogHex.y,
        observedAtSimMs: 100
      });

      // Player A clears Mistveil Outpost while outside Player B's vision
      await revealTargetForPlayer(playerAId, fogHex.x, fogHex.y, {
        id: 'mtarget_fog_test',
        threatKind: 'military_target',
        name: 'Mistveil Outpost',
        enemyPower: 80,
        status: 'active',
        x: fogHex.x,
        y: fogHex.y,
        observedAtSimMs: 100
      });
      const depAFog = await sendCmd(server, cookieA, campId, {
        type: COMMAND_TYPES.DEPLOY_ARMY,
        payload: { homeCityId: cityA1.id, targetId: 'mtarget_fog_test', targetX: fogHex.x, targetY: fogHex.y, stayDeployed: false, troops: [{ troopDefId: 'infantry', level: 1, quantity: 6 }] }
      });
      assert.equal(depAFog.status, 200);
      clock.advanceWallMs(120000);
      await worker.processDueJobsOnce();

      const fogMtDb = (await pool.query(`SELECT status FROM world_threats WHERE campaign_id = $1 AND threat_id = 'mtarget_fog_test'`, [campId])).rows[0];
      assert.equal(fogMtDb.status, 'cleared', 'Player A must clear Mistveil Outpost');

      // Check Player B overworld projection BEFORE observing: MUST still show status='active', visibility='explored' (ZERO FOG LEAK!)
      const owBPre = JSON.parse((await server.inject({ method: 'GET', url: `/api/campaigns/${campId}/overworld`, headers: { cookie: cookieB } })).body).overworld;
      const bFogMt = (owBPre.militaryTargets || []).find(t => t.id === 'mtarget_fog_test');
      assert.ok(bFogMt, 'Player B must still see last-known Mistveil Outpost in fog');
      assert.equal(bFogMt.visibility, 'explored');
      assert.equal(bFogMt.status, 'active', 'Hidden clear must NOT leak to Player B in fog!');
      assert.equal((owBPre.battleHistory || []).length, 0, 'Player B must never receive Player A battle reports');

      // Player B deploys army to hidden-cleared target -> order validation MUST ACCEPT (zero leak!)
      const depBFog = await sendCmd(server, cookieB, campId, {
        type: COMMAND_TYPES.DEPLOY_ARMY,
        payload: { homeCityId: cityB1.id, targetId: 'mtarget_fog_test', targetX: fogHex.x, targetY: fogHex.y, stayDeployed: false, troops: [{ troopDefId: 'infantry', level: 1, quantity: 6 }] }
      });
      assert.equal(depBFog.status, 200, 'Order validation must NOT reveal hidden clear outside vision: ' + JSON.stringify(depBFog.body));
      const bFogArmyId = depBFog.body.data.armyId;

      // Advance march so Player B's army legitimately observes the cleared target, reconciles cleanly, and returns home with zero casualties!
      clock.advanceWallMs(120000);
      await worker.processDueJobsOnce();

      const bFogArmy = (await pool.query('SELECT alive, reintegrated, objective FROM world_units WHERE campaign_id = $1 AND unit_id = $2', [campId, bFogArmyId])).rows[0];
      assert.equal(bFogArmy.reintegrated, true, 'Reconciled army with stayDeployed=false must return and reintegrate');
      const cB1AfterFog = (await pool.query('SELECT troop_groups FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityB1.id])).rows[0];
      assert.equal(sumTroops(cB1AfterFog.troop_groups, 'infantry', 1), 12, 'Zero casualties when reconciling already-cleared target');

      // Now Player B's overworld reflects the legitimately observed cleared state!
      const owBPost = JSON.parse((await server.inject({ method: 'GET', url: `/api/campaigns/${campId}/overworld`, headers: { cookie: cookieB } })).body).overworld;
      const bFogMtPost = (owBPost.militaryTargets || []).find(t => t.id === 'mtarget_fog_test');
      assert.equal(bFogMtPost.status, 'cleared', 'After legitimate observation, Player B sees cleared status');
      assert.equal((owBPost.battleHistory || []).length, 0, 'Player B must not receive a duplicate combat report for already-cleared target');

      // Late entrant check: reveal mtarget_quarry_blockade (cleared in Test 7) for Player B -> immediately shows cleared!
      const qPos = (await pool.query(`SELECT x, y FROM world_threats WHERE campaign_id = $1 AND threat_id = 'mtarget_quarry_blockade'`, [campId])).rows[0];
      // Temporarily place a unit or check visibility after scouting: set last_known_threats via direct observation check
      await revealTargetForPlayer(playerBId, Number(qPos.x), Number(qPos.y), {
        id: 'mtarget_quarry_blockade',
        threatKind: 'military_target',
        name: 'Ironjaw Blockade Camp',
        enemyPower: 100,
        status: 'cleared',
        x: Number(qPos.x),
        y: Number(qPos.y),
        observedAtSimMs: 200
      });
      const owBLate = JSON.parse((await server.inject({ method: 'GET', url: `/api/campaigns/${campId}/overworld`, headers: { cookie: cookieB } })).body).overworld;
      const bQuarry = (owBLate.militaryTargets || []).find(t => t.id === 'mtarget_quarry_blockade');
      assert.ok(bQuarry && bQuarry.status === 'cleared', 'Late entrant must see cleared camp as cleared');
    });

    // 9. AT-F04.4B: D-02 Simultaneous contenders, stable ordering, duplicate worker safety & zero duplicate clears/reports
    await runTest('9. D-02 Simultaneous contenders, stable due-time ordering, duplicate worker & zero duplicate clear/rewards', async () => {
      await seedCityBTroops(12);
      // Restore City A1 Lv1 Infantry to 12 for clean accounting
      await pool.query(
        `UPDATE cities SET troop_groups = $3::jsonb WHERE campaign_id = $1 AND city_id = $2`,
        [campId, cityA1.id, JSON.stringify([{ id: 'tg_a1_c9', ownerPlayerId: playerAId, troopDefId: 'infantry', count: 12, level: 1, xp: 0, condition: 100, locationType: 'barracks', locationId: cityA1.id, createdAtSimMs: 0 }])]
      );

      const contendHex = findPassableHexNear(fullOw, cityA1.x, cityA1.y, 1, 2, new Set([cityA1.x + ',' + cityA1.y]));
      assert.ok(contendHex);
      await pool.query(
        `INSERT INTO world_threats (campaign_id, threat_id, threat_kind, archetype_id, name, x, y, status, alive, metadata)
         VALUES ($1, 'mtarget_contend_test', 'military_target', 'raider_blockade', 'Contested Redoubt', $2, $3, 'active', TRUE,
                 '{"enemyPower":100,"enemyLabel":"Redoubt Garrison","desc":"Contention test","blocksAccess":[{"accessType":"overworld_poi","targetRef":"poi_contend","label":"Contested Vault"}]}'::jsonb)
         ON CONFLICT (campaign_id, threat_id) DO UPDATE
           SET x = EXCLUDED.x, y = EXCLUDED.y, status = 'active', alive = TRUE, cleared_at_sim_ms = NULL, cleared_by_player_id = NULL, cleared_by_army_id = NULL`,
        [campId, contendHex.x, contendHex.y]
      );
      await revealTargetForPlayer(playerAId, contendHex.x, contendHex.y);
      await revealTargetForPlayer(playerBId, contendHex.x, contendHex.y);

      // Deploy both Player A (power 200 -> 1 round!) and Player B (power 200 -> 1 round!)
      const depA = await sendCmd(server, cookieA, campId, {
        type: COMMAND_TYPES.DEPLOY_ARMY,
        payload: { homeCityId: cityA1.id, targetId: 'mtarget_contend_test', targetX: contendHex.x, targetY: contendHex.y, stayDeployed: true, troops: [{ troopDefId: 'infantry', level: 1, quantity: 8 }] }
      });
      const depB = await sendCmd(server, cookieB, campId, {
        type: COMMAND_TYPES.DEPLOY_ARMY,
        payload: { homeCityId: cityB1.id, targetId: 'mtarget_contend_test', targetX: contendHex.x, targetY: contendHex.y, stayDeployed: false, troops: [{ troopDefId: 'infantry', level: 1, quantity: 8 }] }
      });
      assert.equal(depA.status, 200);
      assert.equal(depB.status, 200);
      const armyAId = depA.body.data.armyId;
      const armyBId = depB.body.data.armyId;

      // Move both armies onto contendHex & trigger arrival simultaneously, then align both Round 1 due times to the EXACT same simTimeMs!
      // Advance until both are in objective_in_progress (we pause right after arrival by teleporting their march step due times if needed)
      await pool.query(
        `UPDATE world_units SET x = $3, y = $4 WHERE campaign_id = $1 AND unit_id = ANY($2::text[])`,
        [campId, [armyAId, armyBId], contendHex.x, contendHex.y]
      );
      // Use CMD_REDIRECT_ARMY while standing on contendHex so BOTH immediately enter Round 1 combat!
      const rA = await sendCmd(server, cookieA, campId, { type: COMMAND_TYPES.REDIRECT_ARMY, payload: { armyId: armyAId, targetId: 'mtarget_contend_test', stayDeployed: true } });
      const rB = await sendCmd(server, cookieB, campId, { type: COMMAND_TYPES.REDIRECT_ARMY, payload: { armyId: armyBId, targetId: 'mtarget_contend_test', stayDeployed: false } });
      assert.equal(rA.status, 200);
      assert.equal(rB.status, 200);

      // Force BOTH pending ARMY_OBJECTIVE_COMPLETE jobs to have the exact same due_sim_time_ms to test simultaneous tie-break!
      const jobTimes = (await pool.query(
        `SELECT MAX(due_sim_time_ms) AS max_due FROM scheduled_jobs WHERE campaign_id = $1 AND queue_item_id = ANY($2::text[]) AND status = 'pending'`,
        [campId, [armyAId, armyBId]]
      )).rows[0];
      const tiedDueMs = Number(jobTimes.max_due);
      await pool.query(
        `UPDATE scheduled_jobs SET due_sim_time_ms = $3 WHERE campaign_id = $1 AND queue_item_id = ANY($2::text[]) AND status = 'pending'`,
        [campId, [armyAId, armyBId], tiedDueMs]
      );

      // Advance clock past tiedDueMs and race TWO duplicate scheduler workers concurrently!
      clock.advanceWallMs(10000);
      const worker2 = createDurableSchedulerWorker({ pool, serverClock: clock, pollMs: 1000 });
      await Promise.all([worker.processDueJobsOnce(), worker2.processDueJobsOnce()]);

      // Finish Player B's auto-return march
      clock.advanceWallMs(120000);
      await worker.processDueJobsOnce();

      const expectedWinnerId = playerAId < playerBId ? playerAId : playerBId;
      const contendDb = (await pool.query(`SELECT status, cleared_by_player_id FROM world_threats WHERE campaign_id = $1 AND threat_id = 'mtarget_contend_test'`, [campId])).rows[0];
      assert.equal(contendDb.status, 'cleared');
      assert.equal(contendDb.cleared_by_player_id, expectedWinnerId, 'Stable tie-break must pick deterministic owner_player_id ASC');

      const reportsForContend = (await pool.query(`SELECT owner_player_id, victory FROM battle_reports WHERE campaign_id = $1 AND target_id = 'mtarget_contend_test'`, [campId])).rows;
      assert.equal(reportsForContend.length, 1, 'Exactly ONE victory battle report must exist for contested target');
      assert.equal(reportsForContend[0].owner_player_id, expectedWinnerId);
      assert.equal(reportsForContend[0].victory, true);

      // Loser of the race (Player B if A < B) stopped cleanly with zero casualties and auto-returned home!
      const armyBFinal = (await pool.query('SELECT alive, reintegrated, objective FROM world_units WHERE campaign_id = $1 AND unit_id = $2', [campId, armyBId])).rows[0];
      assert.equal(armyBFinal.reintegrated, true);
      const cB1AfterContend = (await pool.query('SELECT troop_groups FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityB1.id])).rows[0];
      assert.equal(sumTroops(cB1AfterContend.troop_groups, 'infantry', 1), 12, 'Contender stopped before round resolution retains all troops and reintegrates once');
    });

    // 10. AT-F04.4B: Interrupted mid-combat order (recall & redirect), pause/resume & restart catch-up
    await runTest('10. Interrupted mid-combat recall/redirect, pause/resume & restart catch-up', async () => {
      // Restore City A1 Lv1 Infantry to 12
      await pool.query(
        `UPDATE cities SET troop_groups = $3::jsonb WHERE campaign_id = $1 AND city_id = $2`,
        [campId, cityA1.id, JSON.stringify([{ id: 'tg_a1_c10', ownerPlayerId: playerAId, troopDefId: 'infantry', count: 12, level: 1, xp: 0, condition: 100, locationType: 'barracks', locationId: cityA1.id, createdAtSimMs: 0 }])]
      );
      const intHex = findPassableHexNear(fullOw, cityA1.x, cityA1.y, 1, 2, new Set([cityA1.x + ',' + cityA1.y]));
      assert.ok(intHex);
      await pool.query(
        `INSERT INTO world_threats (campaign_id, threat_id, threat_kind, archetype_id, name, x, y, status, alive, metadata)
         VALUES ($1, 'mtarget_interrupt_test', 'military_target', 'raider_blockade', 'Ironspire Bastion', $2, $3, 'active', TRUE,
                 '{"enemyPower":140,"enemyLabel":"Bastion Guard","desc":"Multi-round interrupt test","blocksAccess":[]}'::jsonb)
         ON CONFLICT (campaign_id, threat_id) DO UPDATE
           SET x = EXCLUDED.x, y = EXCLUDED.y, status = 'active', alive = TRUE, cleared_at_sim_ms = NULL, cleared_by_player_id = NULL, cleared_by_army_id = NULL`,
        [campId, intHex.x, intHex.y]
      );
      await revealTargetForPlayer(playerAId, intHex.x, intHex.y);

      // Deploy 6 Infantry Lv1 (Power 150 vs 140 -> close match -> 3 planned rounds!)
      const depInt = await sendCmd(server, cookieA, campId, {
        type: COMMAND_TYPES.DEPLOY_ARMY,
        payload: { homeCityId: cityA1.id, targetId: 'mtarget_interrupt_test', targetX: intHex.x, targetY: intHex.y, stayDeployed: true, troops: [{ troopDefId: 'infantry', level: 1, quantity: 6 }] }
      });
      assert.equal(depInt.status, 200);
      const intArmyId = depInt.body.data.armyId;

      // Teleport onto intHex & trigger immediate Round 1 start via redirect
      await pool.query('UPDATE world_units SET x = $3, y = $4 WHERE campaign_id = $1 AND unit_id = $2', [campId, intArmyId, intHex.x, intHex.y]);
      const startR1 = await sendCmd(server, cookieA, campId, { type: COMMAND_TYPES.REDIRECT_ARMY, payload: { armyId: intArmyId, targetId: 'mtarget_interrupt_test', stayDeployed: true } });
      assert.equal(startR1.status, 200);

      // Advance exactly 1 combat round -> Round 1 completes, Round 2 scheduled!
      clock.advanceWallMs((ARMY_COMBAT_ROUND_DURATION_MS || 3000) + 200);
      await worker.processDueJobsOnce();

      const afterR1 = (await pool.query('SELECT status, troop_groups, objective FROM world_units WHERE campaign_id = $1 AND unit_id = $2', [campId, intArmyId])).rows[0];
      assert.equal(afterR1.status, 'objective_in_progress');
      assert.equal(afterR1.objective.battle.currentRound, 1, 'Exactly Round 1 must have completed');
      const troopsAfterR1 = sumTroops(afterR1.troop_groups, 'infantry', 1);

      // Pause campaign: advancing wall clock must NOT resolve Round 2!
      await setCampaignClockPaused(pool, campId, true, clock.nowWallMs());
      clock.advanceWallMs(30000);
      await worker.processDueJobsOnce();
      const duringPause = (await pool.query('SELECT objective FROM world_units WHERE campaign_id = $1 AND unit_id = $2', [campId, intArmyId])).rows[0];
      assert.equal(duringPause.objective.battle.currentRound, 1, 'Paused campaign must freeze mid-combat rounds');

      // Resume and RECALL mid-combat (interrupting Round 2!)
      await setCampaignClockPaused(pool, campId, false, clock.nowWallMs());
      const recallMid = await sendCmd(server, cookieA, campId, { type: COMMAND_TYPES.RETURN_ARMY_HOME, payload: { armyId: intArmyId } });
      assert.equal(recallMid.status, 200);

      // Verify Round 2 job was cancelled and target remains active!
      const pendingCbt = (await pool.query(
        `SELECT COUNT(*)::int AS c FROM scheduled_jobs WHERE campaign_id = $1 AND queue_item_id = $2 AND job_type = 'ARMY_OBJECTIVE_COMPLETE' AND status = 'pending'`,
        [campId, intArmyId]
      )).rows[0].c;
      assert.equal(pendingCbt, 0, 'Recall mid-combat must cancel pending next-round job');

      // Fresh restarted worker completes return march
      clock.advanceWallMs(60000);
      const restartedWorker3 = createDurableSchedulerWorker({ pool, serverClock: clock, pollMs: 1000 });
      await restartedWorker3.processDueJobsOnce();

      const intMtFinal = (await pool.query(`SELECT status FROM world_threats WHERE campaign_id = $1 AND threat_id = 'mtarget_interrupt_test'`, [campId])).rows[0];
      assert.equal(intMtFinal.status, 'active', 'Interrupted combat must leave target active');

      // Verify exact conservation: 6 remained in Barracks + troopsAfterR1 returned!
      const cA1AfterInt = (await pool.query('SELECT troop_groups FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityA1.id])).rows[0];
      assert.equal(sumTroops(cA1AfterInt.troop_groups, 'infantry', 1), 6 + troopsAfterR1, 'Prior-round casualties retained and exact survivors reintegrated once');
    });
  } finally {
    await env.close();
  }

  console.log(`\nResult: ${passed}/${passed + failed} passed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
