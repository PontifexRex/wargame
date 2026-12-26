// AT-F04.6A Real-PostgreSQL Hero Training, Lore, Field Qualification & Practice Hall Authority Suite
// Runs against isolated aethelgard_test database (never aethelgard_dev).

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { COMMAND_TYPES, BASE_HERO_RECRUIT_DURATION_MS } from '../../src/wargame/constants.js';
import { DUNGEON_COMMAND_TYPES } from '../../src/core/commandContract.js';
import {
  bootAuthorityTestEnv,
  findPassableHexNear,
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
  console.log('\n=== AT-F04.6A Authoritative Hero Training, Field Qualification & Practice Hall Suite ===');
  const env = await bootAuthorityTestEnv({
    adminUsername: 'training_test_admin',
    adminPassword: 'AdminTestPassword123!',
    adminName: 'Training Test Admin'
  });
  const { pool, server, worker, clock, signInPlayer } = env;
  const sendCmd = async (cookie, campaignId, opts) => {
    const r = await env.sendCmd(cookie, campaignId, opts);
    return Object.assign({ statusCode: r.status }, r);
  };
  const sendPracticeAct = async (cookie, campaignId, sessionId, payload) => {
    return server.inject({
      method: 'POST',
      url: `/api/campaigns/${campaignId}/practice/sessions/${sessionId}/actions`,
      headers: { cookie, origin: 'http://127.0.0.1:5173' },
      payload
    });
  };

  const campAlpha = SEED_CAMPAIGNS.alpha;
  const cookieA = await signInPlayer(SEED_FIXTURE_ACCOUNTS.accountA);
  const cookieB = await signInPlayer(SEED_FIXTURE_ACCOUNTS.accountB);

  // Bootstrap overworld & fetch city identities for Alpha (Player A & B)
  assert.equal((await server.inject({ method: 'GET', url: `/api/campaigns/${campAlpha}/overworld`, headers: { cookie: cookieA } })).statusCode, 200);
  assert.equal((await server.inject({ method: 'GET', url: `/api/campaigns/${campAlpha}/overworld`, headers: { cookie: cookieB } })).statusCode, 200);

  const citiesA0 = JSON.parse((await server.inject({ method: 'GET', url: `/api/campaigns/${campAlpha}/cities`, headers: { cookie: cookieA } })).body);
  const cityA1 = citiesA0.cities[0];
  const playerAId = citiesA0.playerId;

  const citiesB0 = JSON.parse((await server.inject({ method: 'GET', url: `/api/campaigns/${campAlpha}/cities`, headers: { cookie: cookieB } })).body);
  const cityB1 = citiesB0.cities[0];
  const playerBId = citiesB0.playerId;

  const worldRowDb = (await pool.query('SELECT width, height, terrain_grid FROM campaign_worlds WHERE campaign_id = $1', [campAlpha])).rows[0];
  const fullOw = { width: Number(worldRowDb.width), height: Number(worldRowDb.height), tiles: worldRowDb.terrain_grid };
  const cityA1Db = (await pool.query('SELECT x, y, plots FROM cities WHERE campaign_id = $1 AND city_id = $2', [campAlpha, cityA1.id])).rows[0];
  const cityA1Pos = { x: Number(cityA1Db.x), y: Number(cityA1Db.y) };

  // Setup City A1 with Guild Hall, Fighters Guild, Rangers Lodge, Garrison, rich gold stockpile
  const plotsA1 = Array.isArray(cityA1Db.plots) ? JSON.parse(JSON.stringify(cityA1Db.plots)) : [];
  let fgPlotIdx = plotsA1.findIndex((p) => p && !p.buildingId);
  if (fgPlotIdx === -1) fgPlotIdx = Math.max(1, plotsA1.length - 1);
  if (plotsA1[fgPlotIdx]) {
    plotsA1[fgPlotIdx].buildingId = 'fighters_guild';
    plotsA1[fgPlotIdx].level = 1;
  }
  await pool.query(
    `UPDATE cities
     SET buildings = buildings || '{"meeting_hall":3,"guild_hall":1,"fighters_guild":1,"rangers_lodge":1,"garrison":2}'::jsonb,
         plots = $3::jsonb,
         stockpile = '{"wood":400,"stone":400,"food":400,"gold":800,"water":400,"ore":50,"ingots":20}'::jsonb
     WHERE campaign_id = $1 AND city_id = $2`,
    [campAlpha, cityA1.id, JSON.stringify(plotsA1)]
  );

  // Recruit two heroes for Player A: Hero 1 (bruiser) and Hero 2 (scout)
  const rHero1 = await sendCmd(cookieA, campAlpha, {
    type: COMMAND_TYPES.RECRUIT_HERO,
    scope: { cityId: cityA1.id },
    payload: { cityId: cityA1.id, classId: 'bruiser', heroName: 'Aldric' }
  });
  assert.equal(rHero1.statusCode, 200, 'Recruit Hero 1 should succeed');
  clock.advanceWallMs(BASE_HERO_RECRUIT_DURATION_MS + 5000);
  await worker.processDueJobsOnce();

  const rHero2 = await sendCmd(cookieA, campAlpha, {
    type: COMMAND_TYPES.RECRUIT_HERO,
    scope: { cityId: cityA1.id },
    payload: { cityId: cityA1.id, classId: 'scout', heroName: 'Lyra' }
  });
  assert.equal(rHero2.statusCode, 200, 'Recruit Hero 2 should succeed');
  clock.advanceWallMs(BASE_HERO_RECRUIT_DURATION_MS + 5000);
  await worker.processDueJobsOnce();

  const heroesAfterRecruit = (await pool.query(
    'SELECT * FROM player_heroes WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY created_at ASC, hero_id ASC',
    [campAlpha, playerAId]
  )).rows;
  assert.equal(heroesAfterRecruit.length, 2);
  const heroBruiser = heroesAfterRecruit.find((h) => h.class_id === 'bruiser');
  const heroScout = heroesAfterRecruit.find((h) => h.class_id === 'scout');
  assert.ok(heroBruiser && heroScout);

  const unitRowsA = (await pool.query(
    `SELECT * FROM world_units WHERE campaign_id = $1 AND owner_player_id = $2 AND unit_type = 'hero_party' AND alive = TRUE`,
    [campAlpha, playerAId]
  )).rows;
  const bruiserUnit = unitRowsA.find((u) => u.leader_hero_id === heroBruiser.hero_id);
  const scoutUnit = unitRowsA.find((u) => u.leader_hero_id === heroScout.hero_id);
  assert.ok(bruiserUnit && scoutUnit);

  // Also add a second owned city (City A2) for multi-city funding & presence tests
  const cityA2Id = 'city_a2_' + crypto.randomBytes(4).toString('hex');
  const a2Pos = findPassableHexNear(fullOw, cityA1Pos.x, cityA1Pos.y, 3, 5) || { x: cityA1Pos.x + 2, y: cityA1Pos.y };
  await pool.query(
    `INSERT INTO cities (campaign_id, city_id, owner_player_id, name, x, y, level, stockpile, buildings, plots, population)
     VALUES ($1, $2, $3, 'Ironwatch Outpost', $4, $5, 1,
       '{"wood":200,"stone":200,"food":200,"gold":500,"water":200,"ore":0,"ingots":0}'::jsonb,
       '{"meeting_hall":1,"fighters_guild":1,"guild_hall":1}'::jsonb,
       '[{"plotIndex":0,"buildingId":"meeting_hall","level":1},{"plotIndex":1,"buildingId":"fighters_guild","level":1}]'::jsonb,
       '{"current":10,"max":15,"growthProgress":0}'::jsonb)`,
    [campAlpha, cityA2Id, playerAId, a2Pos.x, a2Pos.y]
  );

  // ---------------------------------------------------------------------------
  // Test 1: Cross-player denial, ownership isolation & D-04 ACC-01 exclusion
  // ---------------------------------------------------------------------------
  await runTest('1. Cross-Player Denial, Two-City Explicit Scope & D-04 Accelerator Exclusion', async () => {
    // Player B cannot enroll Player A's hero or use Player A's city
    const crossStart = await sendCmd(cookieB, campAlpha, {
      type: COMMAND_TYPES.START_HERO_TRAINING,
      scope: { cityId: cityA1.id, heroId: heroBruiser.hero_id },
      payload: { heroId: heroBruiser.hero_id, trainingDefinitionId: 'course_battle_cry' }
    });
    assert.equal(crossStart.statusCode, 403);

    // Multi-city player A cannot enroll at City A2 where heroBruiser is NOT physically present
    const wrongCityPresence = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.START_HERO_TRAINING,
      scope: { cityId: cityA2Id, heroId: heroBruiser.hero_id },
      payload: { heroId: heroBruiser.hero_id, trainingDefinitionId: 'course_battle_cry' }
    });
    assert.equal(wrongCityPresence.statusCode, 400);
    assert.match(wrongCityPresence.body.reason || '', /physically present/i);

    // Enroll heroBruiser in course_battle_cry at City A1 (immediate-completion formal course, 35s, 50g)
    const goldBefore = Number((await pool.query('SELECT stockpile FROM cities WHERE campaign_id = $1 AND city_id = $2', [campAlpha, cityA1.id])).rows[0].stockpile.gold);
    const start1 = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.START_HERO_TRAINING,
      scope: { cityId: cityA1.id, heroId: heroBruiser.hero_id },
      payload: { heroId: heroBruiser.hero_id, trainingDefinitionId: 'course_battle_cry' }
    });
    assert.equal(start1.statusCode, 200);
    assert.equal(start1.body.data.queuedAs, 'active');
    const goldAfter = Number((await pool.query('SELECT stockpile FROM cities WHERE campaign_id = $1 AND city_id = $2', [campAlpha, cityA1.id])).rows[0].stockpile.gold);
    assert.equal(goldAfter, goldBefore - 50, 'Gold deducted atomically from bound funding city');

    // Verify durable HERO_TRAINING_COMPLETE job was scheduled
    const jobRes = await pool.query(
      `SELECT * FROM scheduled_jobs WHERE campaign_id = $1 AND owner_player_id = $2 AND job_type = 'HERO_TRAINING_COMPLETE' AND status = 'pending'`,
      [campAlpha, playerAId]
    );
    assert.equal(jobRes.rowCount, 1, 'Durable HERO_TRAINING_COMPLETE job must exist');

    // D-04: ACC-01 accelerator MUST be rejected for hero training (including universal)
    await pool.query(
      `INSERT INTO player_inventory_stacks (campaign_id, player_id, item_key, item_type, category, duration_sec, quantity)
       VALUES ($1, $2, 'acc_universal_60', 'accelerator', 'universal', 60, 5)
       ON CONFLICT (campaign_id, player_id, item_key) DO UPDATE SET quantity = 5`,
      [campAlpha, playerAId]
    );
    const accTry = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.USE_ACCELERATOR,
      payload: {
        targetType: 'hero_training',
        targetJobId: start1.body.data.entry.queueEntryId,
        items: [{ category: 'universal', durationSec: 60, quantity: 1 }]
      }
    });
    assert.equal(accTry.statusCode, 400, 'ACC-01 must reject hero_training target');

    // Player B's progression projection leaks ZERO of Player A's training queue/instances
    const progB = JSON.parse((await server.inject({ method: 'GET', url: `/api/campaigns/${campAlpha}/progression`, headers: { cookie: cookieB } })).body);
    assert.equal(progB.progression.trainingQueue.activeItems.length, 0);
    assert.equal(Object.keys(progB.progression.trainingInstances || {}).length, 0);
  });

  // ---------------------------------------------------------------------------
  // Test 2: Activity Lock Conflicts, Pending Queue, Reorder, Remove & Zero-Client Promotion
  // ---------------------------------------------------------------------------
  await runTest('2. Activity Locks Across Commands, Pending Queue Reorder/Remove & Zero-Client Promotion', async () => {
    // While heroBruiser is in active formal training, marching, dismissing, or reassigning MUST fail closed
    const adjHex = findPassableHexNear(fullOw, cityA1Pos.x, cityA1Pos.y, 1, 2);
    const blockedMarch = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.ORDER_UNIT_MARCH,
      payload: { unitId: bruiserUnit.unit_id, targetX: adjHex.x, targetY: adjHex.y }
    });
    assert.equal(blockedMarch.statusCode, 400, 'March must be blocked while hero has formal_training activityLock');

    const blockedDismiss = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.DISMISS_HERO,
      scope: { cityId: cityA1.id },
      payload: { heroId: heroBruiser.hero_id, cityId: cityA1.id }
    });
    assert.equal(blockedDismiss.statusCode, 400, 'Dismissal must be blocked while hero is training');

    // Enqueue 2 pending courses behind active course (0 gold deducted while pending!)
    const goldPreQueue = Number((await pool.query('SELECT stockpile FROM cities WHERE campaign_id = $1 AND city_id = $2', [campAlpha, cityA1.id])).rows[0].stockpile.gold);
    const q1 = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.START_HERO_TRAINING,
      scope: { cityId: cityA1.id, heroId: heroBruiser.hero_id },
      payload: { heroId: heroBruiser.hero_id, trainingDefinitionId: 'course_cleave' }
    });
    assert.equal(q1.statusCode, 200);
    assert.equal(q1.body.data.queuedAs, 'pending');

    const q2 = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.START_HERO_TRAINING,
      scope: { cityId: cityA1.id, heroId: heroScout.hero_id },
      payload: { heroId: heroScout.hero_id, trainingDefinitionId: 'course_reconnaissance' }
    });
    assert.equal(q2.statusCode, 200);
    assert.equal(q2.body.data.queuedAs, 'pending');

    const q3 = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.START_HERO_TRAINING,
      scope: { cityId: cityA1.id, heroId: heroBruiser.hero_id },
      payload: { heroId: heroBruiser.hero_id, trainingDefinitionId: 'course_lore_weapon' }
    });
    assert.equal(q3.statusCode, 200);
    assert.equal(q3.body.data.queuedAs, 'pending');

    const goldPostQueue = Number((await pool.query('SELECT stockpile FROM cities WHERE campaign_id = $1 AND city_id = $2', [campAlpha, cityA1.id])).rows[0].stockpile.gold);
    assert.equal(goldPostQueue, goldPreQueue, 'Pending training entries must deduct 0 gold');

    // Reorder pending queue (move index 1 -> index 0) and remove index 2 (course_lore_weapon)
    const reord = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.REORDER_HERO_TRAINING_QUEUE,
      payload: { fromIdx: 1, toIdx: 0 }
    });
    assert.equal(reord.statusCode, 200);

    const rem = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.REMOVE_QUEUED_HERO_TRAINING,
      payload: { queueEntryId: q3.body.data.entry.queueEntryId }
    });
    assert.equal(rem.statusCode, 200);

    // Advance clock past course_battle_cry (35s) with ZERO connected clients -> schedulerWorker completes & promotes course_reconnaissance!
    clock.advanceWallMs(40_000);
    const workRes = await worker.processDueJobsOnce();
    assert.ok(workRes.processed >= 1, 'Background scheduler worker must complete HERO_TRAINING_COMPLETE');

    const bruiserAfter = (await pool.query('SELECT hero_data FROM player_heroes WHERE campaign_id = $1 AND hero_id = $2', [campAlpha, heroBruiser.hero_id])).rows[0].hero_data;
    assert.equal(bruiserAfter.development.activityLock, null, 'Completed hero activityLock must be released');
    assert.ok(bruiserAfter.abilityGrants.learned.includes('battle_cry'), 'Immediate course_battle_cry must grant learned ability on completion');

    const scoutAfter = (await pool.query('SELECT hero_data FROM player_heroes WHERE campaign_id = $1 AND hero_id = $2', [campAlpha, heroScout.hero_id])).rows[0].hero_data;
    assert.ok(scoutAfter.development.activityLock && scoutAfter.development.activityLock.courseId === 'course_reconnaissance', 'Pending head course_reconnaissance must auto-promote with activityLock');

    // Complete course_reconnaissance (45s) and promote course_cleave (30s) via worker, then complete course_cleave!
    clock.advanceWallMs(50_000);
    await worker.processDueJobsOnce();
    clock.advanceWallMs(35_000);
    await worker.processDueJobsOnce();

    const scoutDone = (await pool.query('SELECT hero_data FROM player_heroes WHERE campaign_id = $1 AND hero_id = $2', [campAlpha, heroScout.hero_id])).rows[0].hero_data;
    assert.equal(scoutDone.development.activityLock, null);
    assert.equal(scoutDone.development.qualifications.course_reconnaissance.courseCompleted, true);
    assert.equal(scoutDone.development.qualifications.course_reconnaissance.qualified, false, 'Field-qualified course must NOT unlock before field activity');
    assert.ok(!scoutDone.abilityGrants.learned.includes('reconnaissance'), 'Reconnaissance must remain locked until qualified');

    const bruiserCleave = (await pool.query('SELECT hero_data FROM player_heroes WHERE campaign_id = $1 AND hero_id = $2', [campAlpha, heroBruiser.hero_id])).rows[0].hero_data;
    assert.equal(bruiserCleave.development.activityLock, null);
    assert.equal(bruiserCleave.development.qualifications.course_cleave.courseCompleted, true);
    assert.equal(bruiserCleave.development.qualifications.course_cleave.qualified, false);
  });

  // ---------------------------------------------------------------------------
  // Test 3: Active Cancel (0% Refund, Lock Release) & Facility Loss Cancellation
  // ---------------------------------------------------------------------------
  await runTest('3. Active Cancel Release & Facility-Loss Demolition Cancels Bound Active Course', async () => {
    const startLore = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.START_HERO_TRAINING,
      scope: { cityId: cityA1.id, heroId: heroBruiser.hero_id },
      payload: { heroId: heroBruiser.hero_id, trainingDefinitionId: 'course_lore_weapon' }
    });
    assert.equal(startLore.statusCode, 200);
    const goldAfterStart = Number((await pool.query('SELECT stockpile FROM cities WHERE campaign_id = $1 AND city_id = $2', [campAlpha, cityA1.id])).rows[0].stockpile.gold);

    const cancelRes = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.CANCEL_HERO_TRAINING,
      scope: { cityId: cityA1.id, heroId: heroBruiser.hero_id },
      payload: { heroId: heroBruiser.hero_id, trainingDefinitionId: 'course_lore_weapon' }
    });
    assert.equal(cancelRes.statusCode, 200);
    const goldAfterCancel = Number((await pool.query('SELECT stockpile FROM cities WHERE campaign_id = $1 AND city_id = $2', [campAlpha, cityA1.id])).rows[0].stockpile.gold);
    assert.equal(goldAfterCancel, goldAfterStart, 'Active training cancel refunds 0% by default');

    const bruiserUnlocked = (await pool.query('SELECT hero_data FROM player_heroes WHERE campaign_id = $1 AND hero_id = $2', [campAlpha, heroBruiser.hero_id])).rows[0].hero_data;
    assert.equal(bruiserUnlocked.development.activityLock, null, 'Active cancel must release activityLock');

    // Start course_lore_armor on heroBruiser, then demolish Fighters Guild -> must cancel active course & release lock
    const startArmor = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.START_HERO_TRAINING,
      scope: { cityId: cityA1.id, heroId: heroBruiser.hero_id },
      payload: { heroId: heroBruiser.hero_id, trainingDefinitionId: 'course_lore_armor' }
    });
    assert.equal(startArmor.statusCode, 200);

    const demol = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.DEMOLISH_BUILDING,
      scope: { cityId: cityA1.id },
      payload: { cityId: cityA1.id, plotIndex: fgPlotIdx, confirmDemolition: true }
    });
    assert.equal(demol.statusCode, 200);
    clock.advanceWallMs(600_000);
    await worker.processDueJobsOnce();

    const bruiserPostDemol = (await pool.query('SELECT hero_data FROM player_heroes WHERE campaign_id = $1 AND hero_id = $2', [campAlpha, heroBruiser.hero_id])).rows[0].hero_data;
    assert.equal(bruiserPostDemol.development.activityLock, null, 'Facility demolition must clear hero activityLock');

    // Restore Fighters Guild on City A1 for Practice Hall tests
    await pool.query(
      `UPDATE cities SET buildings = buildings || '{"fighters_guild":1}'::jsonb WHERE campaign_id = $1 AND city_id = $2`,
      [campAlpha, cityA1.id]
    );
  });

  // ---------------------------------------------------------------------------
  // Test 4: Field Activity Qualification (Reconnaissance) & Durable Exact-Once Replay Guard
  // ---------------------------------------------------------------------------
  await runTest('4. Field Qualification Unlocks Reconnaissance Exactly Once & Becomes Usable', async () => {
    // Before qualifying, Reconnaissance MUST be denied
    const preRecon = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.USE_STRATEGIC_ABILITY,
      payload: { abilityId: 'reconnaissance', unitId: scoutUnit.unit_id }
    });
    assert.equal(preRecon.statusCode, 400, 'Reconnaissance must remain denied before qualifying field activity');

    // Execute innate Tracking on heroScout (counts for course_reconnaissance: overworld_march_or_tracking)
    const trackKey = 'track_qual_' + crypto.randomBytes(6).toString('hex');
    const trackRes = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.USE_STRATEGIC_ABILITY,
      idempotencyKey: trackKey,
      payload: { abilityId: 'tracking', unitId: scoutUnit.unit_id }
    });
    assert.equal(trackRes.statusCode, 200);

    // Durable hero_field_activity_receipts row must exist
    const receiptRow = await pool.query(
      `SELECT * FROM hero_field_activity_receipts WHERE campaign_id = $1 AND hero_id = $2 AND source_key = $3`,
      [campAlpha, heroScout.hero_id, 'strategic_ability:' + trackKey]
    );
    assert.equal(receiptRow.rowCount, 1, 'Durable field activity receipt must be persisted');

    const scoutQualified = (await pool.query('SELECT hero_data FROM player_heroes WHERE campaign_id = $1 AND hero_id = $2', [campAlpha, heroScout.hero_id])).rows[0].hero_data;
    assert.equal(scoutQualified.development.qualifications.course_reconnaissance.qualified, true);
    assert.ok(scoutQualified.abilityGrants.learned.includes('reconnaissance'), 'Reconnaissance must now be permanently learned');

    // Replaying exact same idempotencyKey returns cached receipt without double-crediting
    const replayTrack = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.USE_STRATEGIC_ABILITY,
      idempotencyKey: trackKey,
      payload: { abilityId: 'tracking', unitId: scoutUnit.unit_id }
    });
    assert.equal(replayTrack.statusCode, 200);
    assert.equal(replayTrack.body.idempotentReplay, true);

    // Now Reconnaissance is usable!
    const useRecon = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.USE_STRATEGIC_ABILITY,
      payload: { abilityId: 'reconnaissance', unitId: scoutUnit.unit_id }
    });
    assert.equal(useRecon.statusCode, 200, 'Qualified Reconnaissance must now execute cleanly');
  });

  // ---------------------------------------------------------------------------
  // Test 5: Server-Validated Practice Hall — Forged Progress Denial, Concurrency, D-02 Independence, Pause & Recovery
  // ---------------------------------------------------------------------------
  await runTest('5. Practice Hall: Server-Validated Actions, Forged Progress Denial, Duplicate Before Stale, D-02 Independence & Recovery', async () => {
    const bruiserPre = (await pool.query('SELECT level, xp, hero_data FROM player_heroes WHERE campaign_id = $1 AND hero_id = $2', [campAlpha, heroBruiser.hero_id])).rows[0];

    // Enter Practice Hall for heroBruiser's course_cleave
    const enterRes = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.ENTER_PRACTICE_HALL,
      scope: { cityId: cityA1.id, heroId: heroBruiser.hero_id },
      payload: { heroId: heroBruiser.hero_id, cityId: cityA1.id, courseId: 'course_cleave' }
    });
    assert.equal(enterRes.statusCode, 200);
    const sess1 = enterRes.body.data.session;
    assert.ok(sess1 && sess1.sessionId && sess1.version === 1);

    // Second tab CANNOT duplicate the same hero's trial
    const dupEnter = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.ENTER_PRACTICE_HALL,
      scope: { cityId: cityA1.id, heroId: heroBruiser.hero_id },
      payload: { heroId: heroBruiser.hero_id, cityId: cityA1.id, courseId: 'course_cleave' }
    });
    assert.equal(dupEnter.statusCode, 400, 'Second tab must not duplicate same hero practice session');

    // Revised D-02: Another eligible hero (heroScout) CAN still train independently while heroBruiser is in Practice Hall!
    const scoutTrainDuringPractice = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.START_HERO_TRAINING,
      scope: { cityId: cityA1.id, heroId: heroScout.hero_id },
      payload: { heroId: heroScout.hero_id, trainingDefinitionId: 'course_forced_pace' }
    });
    assert.equal(scoutTrainDuringPractice.statusCode, 200, 'Another eligible hero must be able to train independently');

    // Player B CANNOT act on Player A's Practice Hall session
    const crossAct = await sendPracticeAct(cookieB, campAlpha, sess1.sessionId, {
      type: DUNGEON_COMMAND_TYPES.WAIT, idempotencyKey: 'cross_act_1', expectedVersion: 1, payload: {}
    });
    assert.equal(crossAct.statusCode, 403);

    // Reload recovery endpoint returns active session
    const listRes = JSON.parse((await server.inject({
      method: 'GET',
      url: `/api/campaigns/${campAlpha}/practice/sessions`,
      headers: { cookie: cookieA }
    })).body);
    assert.equal(listRes.sessions.length, 1);
    assert.equal(listRes.sessions[0].sessionId, sess1.sessionId);

    // Move heroBruiser from spawn (5,7) -> (9,7) adjacent to Training Dummy cluster at (10,6..8)
    let curVer = sess1.version;
    let lastMoveKey = null;
    let lastMoveVer = curVer;
    for (let step = 0; step < 4; step++) {
      lastMoveKey = 'move_right_' + step + '_' + crypto.randomBytes(4).toString('hex');
      lastMoveVer = curVer;
      const mv = await sendPracticeAct(cookieA, campAlpha, sess1.sessionId, {
        type: DUNGEON_COMMAND_TYPES.MOVE,
        idempotencyKey: lastMoveKey,
        expectedVersion: curVer,
        payload: { dx: 1, dy: 0 }
      });
      assert.equal(mv.statusCode, 200);
      const mvBody = JSON.parse(mv.body);
      curVer = mvBody.version;
    }

    // Duplicate idempotencyKey with identical authorized request (now-stale expectedVersion) MUST return cached 200 replay BEFORE stale-version 409!
    const dupRetry = await sendPracticeAct(cookieA, campAlpha, sess1.sessionId, {
      type: DUNGEON_COMMAND_TYPES.MOVE,
      idempotencyKey: lastMoveKey,
      expectedVersion: lastMoveVer,
      payload: { dx: 1, dy: 0 }
    });
    assert.equal(dupRetry.statusCode, 200, 'Duplicate idempotencyKey must be handled BEFORE stale version check');
    assert.equal(JSON.parse(dupRetry.body).idempotentReplay, true);

    // Conflicting key reuse (same idempotencyKey with different payload) MUST return 409 IDEMPOTENCY_CONFLICT
    const conflictRetry = await sendPracticeAct(cookieA, campAlpha, sess1.sessionId, {
      type: DUNGEON_COMMAND_TYPES.MOVE,
      idempotencyKey: lastMoveKey,
      expectedVersion: lastMoveVer,
      payload: { dx: -1, dy: 0 }
    });
    assert.equal(conflictRetry.statusCode, 409);
    assert.equal(JSON.parse(conflictRetry.body).code, 'IDEMPOTENCY_CONFLICT');

    // Concurrent tab with NEW idempotencyKey and STALE expectedVersion MUST receive 409 STALE_SESSION_VERSION
    const staleAct = await sendPracticeAct(cookieA, campAlpha, sess1.sessionId, {
      type: DUNGEON_COMMAND_TYPES.WAIT,
      idempotencyKey: 'stale_tab_' + crypto.randomBytes(4).toString('hex'),
      expectedVersion: 1,
      payload: {}
    });
    assert.equal(staleAct.statusCode, 409);
    assert.equal(JSON.parse(staleAct.body).code, 'STALE_SESSION_VERSION');

    // Campaign pause MUST reject Practice Hall mutations cleanly
    await pool.query('UPDATE campaigns SET clock_paused = TRUE WHERE campaign_id = $1', [campAlpha]);
    const pausedAct = await sendPracticeAct(cookieA, campAlpha, sess1.sessionId, {
      type: DUNGEON_COMMAND_TYPES.USE_PRACTICE_TRIAL_ABILITY,
      idempotencyKey: 'paused_cleave',
      expectedVersion: curVer,
      payload: {}
    });
    assert.equal(pausedAct.statusCode, 409);
    assert.equal(JSON.parse(pausedAct.body).code, 'CAMPAIGN_PAUSED');
    await pool.query('UPDATE campaigns SET clock_paused = FALSE WHERE campaign_id = $1', [campAlpha]);

    // Execute 1 Cleave (hits 3 adjacent dummies -> progress 3/4, NOT yet 4/4!)
    const cleave1 = await sendPracticeAct(cookieA, campAlpha, sess1.sessionId, {
      type: DUNGEON_COMMAND_TYPES.USE_PRACTICE_TRIAL_ABILITY,
      idempotencyKey: 'cleave_1_' + crypto.randomBytes(4).toString('hex'),
      expectedVersion: curVer,
      payload: {}
    });
    assert.equal(cleave1.statusCode, 200);
    const cleave1Body = JSON.parse(cleave1.body);
    curVer = cleave1Body.version;
    assert.equal(cleave1Body.session.practiceSession.progress, 3, 'First Cleave hits 3 dummies -> 3/4');

    // Attempt to EXIT with FORGED client progress=99 -> MUST fail closed (400 INVALID_PAYLOAD) with zero mutation!
    const forgedExit = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.EXIT_PRACTICE_HALL,
      payload: { sessionId: sess1.sessionId, expectedVersion: curVer, progress: 99 }
    });
    assert.equal(forgedExit.statusCode, 400, 'Forged client progress field must be rejected fail-closed');

    // Legal exit at server progress 3/4 -> preserves 3/4, NOT qualified!
    const partialExitKey = 'exit_partial_' + crypto.randomBytes(4).toString('hex');
    const partialExit = await sendCmd(cookieA, campAlpha, {
      idempotencyKey: partialExitKey,
      type: COMMAND_TYPES.EXIT_PRACTICE_HALL,
      payload: { sessionId: sess1.sessionId, expectedVersion: curVer }
    });
    assert.equal(partialExit.statusCode, 200);
    assert.equal(partialExit.body.data.progress, 3, 'Server reconciles exact 3/4 progress');
    assert.equal(partialExit.body.data.qualified, false);

    // Retried identical exit MUST return cached 200 idempotentReplay even though session is closed & version bumped!
    const partialExitReplay = await sendCmd(cookieA, campAlpha, {
      idempotencyKey: partialExitKey,
      type: COMMAND_TYPES.EXIT_PRACTICE_HALL,
      payload: { sessionId: sess1.sessionId, expectedVersion: curVer }
    });
    assert.equal(partialExitReplay.statusCode, 200, 'Retried identical exit must replay cached 200 receipt');
    assert.equal(partialExitReplay.body.idempotentReplay, true);

    // Conflicting key reuse on exit MUST return 409 IDEMPOTENCY_CONFLICT
    const partialExitConflict = await sendCmd(cookieA, campAlpha, {
      idempotencyKey: partialExitKey,
      type: COMMAND_TYPES.EXIT_PRACTICE_HALL,
      payload: { sessionId: sess1.sessionId, expectedVersion: curVer + 1 }
    });
    assert.equal(partialExitConflict.statusCode, 409);
    assert.equal(partialExitConflict.body.code, 'IDEMPOTENCY_CONFLICT');

    const bruiserMid = (await pool.query('SELECT level, xp, hero_data FROM player_heroes WHERE campaign_id = $1 AND hero_id = $2', [campAlpha, heroBruiser.hero_id])).rows[0];
    assert.equal(bruiserMid.xp, bruiserPre.xp, 'Practice Hall must NEVER grant real XP');
    assert.equal(bruiserMid.hero_data.development.activityLock, null, 'Exit must clear practice_hall activityLock');
    assert.ok(!bruiserMid.hero_data.abilityGrants.learned.includes('cleave'), 'Forged exit must NOT grant cleave');

    // Re-enter Practice Hall (resumes at 3/4), reset, move right, and land 2nd Cleave -> 4/4 -> Exit -> permanently learned!
    const enter2 = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.ENTER_PRACTICE_HALL,
      scope: { cityId: cityA1.id, heroId: heroBruiser.hero_id },
      payload: { heroId: heroBruiser.hero_id, cityId: cityA1.id, courseId: 'course_cleave' }
    });
    assert.equal(enter2.statusCode, 200);
    const sess2 = enter2.body.data.session;
    assert.equal(sess2.practiceSession.progress, 3);
    curVer = sess2.version;

    // Test CMD_RESET_PRACTICE_HALL preserves progress (3/4) and bumps version
    const resetRes = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.RESET_PRACTICE_HALL,
      payload: { sessionId: sess2.sessionId, expectedVersion: curVer }
    });
    assert.equal(resetRes.statusCode, 200);
    curVer = resetRes.body.data.session.version;
    assert.equal(resetRes.body.data.session.practiceSession.progress, 3);

    for (let step = 0; step < 4; step++) {
      const mv = await sendPracticeAct(cookieA, campAlpha, sess2.sessionId, {
        type: DUNGEON_COMMAND_TYPES.MOVE,
        idempotencyKey: 'mv2_' + step + '_' + crypto.randomBytes(4).toString('hex'),
        expectedVersion: curVer,
        payload: { dx: 1, dy: 0 }
      });
      assert.equal(mv.statusCode, 200);
      curVer = JSON.parse(mv.body).version;
    }

    const cleave2 = await sendPracticeAct(cookieA, campAlpha, sess2.sessionId, {
      type: DUNGEON_COMMAND_TYPES.USE_PRACTICE_TRIAL_ABILITY,
      idempotencyKey: 'cleave_2_' + crypto.randomBytes(4).toString('hex'),
      expectedVersion: curVer,
      payload: {}
    });
    assert.equal(cleave2.statusCode, 200);
    const cleave2Body = JSON.parse(cleave2.body);
    curVer = cleave2Body.version;
    assert.equal(cleave2Body.session.practiceSession.progress, 4);
    assert.equal(cleave2Body.session.practiceSession.qualified, true);

    const finalExit = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.EXIT_PRACTICE_HALL,
      payload: { sessionId: sess2.sessionId, expectedVersion: curVer }
    });
    assert.equal(finalExit.statusCode, 200);
    assert.equal(finalExit.body.data.qualified, true);
    assert.equal(finalExit.body.data.newlyQualified, true);
    assert.equal(finalExit.body.data.abilityLearned, 'cleave');

    const bruiserFinal = (await pool.query('SELECT level, xp, hero_data FROM player_heroes WHERE campaign_id = $1 AND hero_id = $2', [campAlpha, heroBruiser.hero_id])).rows[0];
    assert.equal(bruiserFinal.xp, bruiserPre.xp, 'Practice Hall must grant zero real XP');
    assert.equal(bruiserFinal.hero_data.development.activityLock, null, 'No lingering lock after qualification exit');
    assert.ok(bruiserFinal.hero_data.abilityGrants.learned.includes('cleave'), 'Cleave permanently learned');
    assert.ok(!(bruiserFinal.hero_data.abilityGrants.practice_trial || []).includes('cleave'), 'practice_trial revoked cleanly');
  });

  // ---------------------------------------------------------------------------
  // Test 6 (AT-F04.6A.1 F01): Strict Integer expectedVersion Enforcement, Ownership-First & Two-Client Concurrency
  // ---------------------------------------------------------------------------
  await runTest('6. F01: Explicit Integer expectedVersion on Action/Reset/Exit, Ownership-First & Two-Client Concurrency', async () => {
    // Enroll heroBruiser in a second Practice Hall course (course_overpower) and complete formal instruction
    const enrollOverpower = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.START_HERO_TRAINING,
      scope: { cityId: cityA1.id, heroId: heroBruiser.hero_id },
      payload: { heroId: heroBruiser.hero_id, trainingDefinitionId: 'course_overpower' }
    });
    assert.equal(enrollOverpower.statusCode, 200, 'Bruiser should enroll in Overpower Technique');
    clock.advanceWallMs(120_000);
    await worker.processDueJobsOnce();

    const enterRes = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.ENTER_PRACTICE_HALL,
      scope: { cityId: cityA1.id, heroId: heroBruiser.hero_id },
      payload: { heroId: heroBruiser.hero_id, cityId: cityA1.id, courseId: 'course_overpower' }
    });
    assert.equal(enterRes.statusCode, 200);
    const sess = enterRes.body.data.session;
    let curVer = sess.version;
    assert.equal(curVer, 1);

    // 1. Ownership verified FIRST even when expectedVersion is missing or malformed
    const foreignActionMissingVer = await sendPracticeAct(cookieB, campAlpha, sess.sessionId, {
      type: DUNGEON_COMMAND_TYPES.WAIT,
      idempotencyKey: 'foreign_missing_ver_' + crypto.randomBytes(4).toString('hex'),
      payload: {}
    });
    assert.equal(foreignActionMissingVer.statusCode, 403, 'Foreign action with missing expectedVersion must return 403');
    const foreignResetMissingVer = await sendCmd(cookieB, campAlpha, {
      type: COMMAND_TYPES.RESET_PRACTICE_HALL,
      payload: { sessionId: sess.sessionId }
    });
    assert.equal(foreignResetMissingVer.statusCode, 403, 'Foreign reset with missing expectedVersion must return 403');
    const foreignExitMissingVer = await sendCmd(cookieB, campAlpha, {
      type: COMMAND_TYPES.EXIT_PRACTICE_HALL,
      payload: { sessionId: sess.sessionId }
    });
    assert.equal(foreignExitMissingVer.statusCode, 403, 'Foreign exit with missing expectedVersion must return 403');

    // 2. Missing, null, string, float, zero, negative expectedVersion rejected on ALL THREE paths with ZERO mutation!
    const invalidVersions = [undefined, null, '1', 1.5, 0, -2, true];
    for (const badVer of invalidVersions) {
      const actBody = {
        type: DUNGEON_COMMAND_TYPES.WAIT,
        idempotencyKey: 'bad_act_' + String(badVer) + '_' + crypto.randomBytes(3).toString('hex'),
        payload: {}
      };
      if (badVer !== undefined) actBody.expectedVersion = badVer;
      const actRes = await sendPracticeAct(cookieA, campAlpha, sess.sessionId, actBody);
      assert.equal(actRes.statusCode, 400, `Action with expectedVersion=${JSON.stringify(badVer)} must return 400`);

      const resetPayload = { sessionId: sess.sessionId };
      if (badVer !== undefined) resetPayload.expectedVersion = badVer;
      const rstRes = await sendCmd(cookieA, campAlpha, {
        type: COMMAND_TYPES.RESET_PRACTICE_HALL,
        payload: resetPayload
      });
      assert.equal(rstRes.statusCode, 400, `Reset with expectedVersion=${JSON.stringify(badVer)} must return 400`);

      const exitPayload = { sessionId: sess.sessionId };
      if (badVer !== undefined) exitPayload.expectedVersion = badVer;
      const extRes = await sendCmd(cookieA, campAlpha, {
        type: COMMAND_TYPES.EXIT_PRACTICE_HALL,
        payload: exitPayload
      });
      assert.equal(extRes.statusCode, 400, `Exit with expectedVersion=${JSON.stringify(badVer)} must return 400`);
    }

    const rowAfterInvalid = (await pool.query('SELECT version, turn, status FROM dungeon_sessions WHERE session_id = $1', [sess.sessionId])).rows[0];
    assert.equal(Number(rowAfterInvalid.version), 1, 'Invalid expectedVersion calls must NOT advance version');
    assert.equal(Number(rowAfterInvalid.turn), 0, 'Invalid expectedVersion calls must NOT mutate turn');
    assert.equal(rowAfterInvalid.status, 'active', 'Invalid expectedVersion calls must NOT close session');

    // 3. Stale expectedVersion on reset & exit MUST return 409 STALE_SESSION_VERSION with fresh session snapshot and ZERO mutation
    const moveOne = await sendPracticeAct(cookieA, campAlpha, sess.sessionId, {
      type: DUNGEON_COMMAND_TYPES.MOVE,
      idempotencyKey: 'f01_mv1_' + crypto.randomBytes(4).toString('hex'),
      expectedVersion: curVer,
      payload: { dx: 1, dy: 0 }
    });
    assert.equal(moveOne.statusCode, 200);
    curVer = JSON.parse(moveOne.body).version;
    assert.equal(curVer, 2);

    const staleReset = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.RESET_PRACTICE_HALL,
      payload: { sessionId: sess.sessionId, expectedVersion: 1 }
    });
    assert.equal(staleReset.statusCode, 409);
    assert.equal(staleReset.body.code, 'STALE_SESSION_VERSION');
    assert.equal(staleReset.body.data.session.version, 2, 'Stale reset must return fresh session snapshot');

    const staleExit = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.EXIT_PRACTICE_HALL,
      payload: { sessionId: sess.sessionId, expectedVersion: 1 }
    });
    assert.equal(staleExit.statusCode, 409);
    assert.equal(staleExit.body.code, 'STALE_SESSION_VERSION');
    assert.equal(staleExit.body.data.session.version, 2, 'Stale exit must return fresh session snapshot');

    // 4. Two independent clients acting concurrently at the SAME expectedVersion with DISTINCT keys -> ONLY ONE succeeds!
    const [raceAct1, raceAct2] = await Promise.all([
      sendPracticeAct(cookieA, campAlpha, sess.sessionId, {
        type: DUNGEON_COMMAND_TYPES.MOVE,
        idempotencyKey: 'race_c1_' + crypto.randomBytes(4).toString('hex'),
        expectedVersion: curVer,
        payload: { dx: 1, dy: 0 }
      }),
      sendPracticeAct(cookieA, campAlpha, sess.sessionId, {
        type: DUNGEON_COMMAND_TYPES.MOVE,
        idempotencyKey: 'race_c2_' + crypto.randomBytes(4).toString('hex'),
        expectedVersion: curVer,
        payload: { dx: 1, dy: 0 }
      })
    ]);
    const actStatuses = [raceAct1.statusCode, raceAct2.statusCode].sort();
    assert.deepEqual(actStatuses, [200, 409], 'Exactly one concurrent action must succeed (200) and the other must get 409');
    const actWinner = raceAct1.statusCode === 200 ? JSON.parse(raceAct1.body) : JSON.parse(raceAct2.body);
    const actLoser = raceAct1.statusCode === 409 ? JSON.parse(raceAct1.body) : JSON.parse(raceAct2.body);
    assert.equal(actWinner.version, curVer + 1);
    assert.equal(actLoser.code, 'STALE_SESSION_VERSION');
    assert.equal(actLoser.data.session.version, curVer + 1, 'Loser client receives fresh session version for recovery');
    curVer = actLoser.data.session.version;

    // Two independent clients racing RESET vs ACTION at the same version -> ONLY ONE succeeds!
    const [raceReset, raceMove] = await Promise.all([
      sendCmd(cookieA, campAlpha, {
        type: COMMAND_TYPES.RESET_PRACTICE_HALL,
        payload: { sessionId: sess.sessionId, expectedVersion: curVer }
      }),
      sendPracticeAct(cookieA, campAlpha, sess.sessionId, {
        type: DUNGEON_COMMAND_TYPES.WAIT,
        idempotencyKey: 'race_wait_' + crypto.randomBytes(4).toString('hex'),
        expectedVersion: curVer,
        payload: {}
      })
    ]);
    const mixStatuses = [raceReset.statusCode, raceMove.statusCode].sort();
    assert.deepEqual(mixStatuses, [200, 409], 'Exactly one of concurrent reset/action must succeed');
    const recoveredSession = raceReset.statusCode === 409
      ? raceReset.body.data.session
      : JSON.parse(raceMove.body).data.session;
    assert.equal(recoveredSession.version, curVer + 1, 'Stale client recovers exact server version');
    curVer = recoveredSession.version;

    // 5. Recovered stale client exits cleanly; retried exit replays 200; fresh exit with new key returns 409 SESSION_NOT_ACTIVE
    const exitKey = 'f01_recovered_exit_' + crypto.randomBytes(4).toString('hex');
    const recExit = await sendCmd(cookieA, campAlpha, {
      idempotencyKey: exitKey,
      type: COMMAND_TYPES.EXIT_PRACTICE_HALL,
      payload: { sessionId: sess.sessionId, expectedVersion: curVer }
    });
    assert.equal(recExit.statusCode, 200, 'Recovered client must exit cleanly with fresh version');

    const recExitRetry = await sendCmd(cookieA, campAlpha, {
      idempotencyKey: exitKey,
      type: COMMAND_TYPES.EXIT_PRACTICE_HALL,
      payload: { sessionId: sess.sessionId, expectedVersion: curVer }
    });
    assert.equal(recExitRetry.statusCode, 200, 'Retried exit must return cached 200 receipt');
    assert.equal(recExitRetry.body.idempotentReplay, true);

    const duplicateExitNewKey = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.EXIT_PRACTICE_HALL,
      payload: { sessionId: sess.sessionId, expectedVersion: curVer + 1 }
    });
    assert.equal(duplicateExitNewKey.statusCode, 409);
    assert.equal(duplicateExitNewKey.body.code, 'SESSION_NOT_ACTIVE');
  });

  await env.close();
  console.log(`\nResult: ${passed}/${passed + failed} passed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal test harness error:', err);
  process.exit(1);
});
