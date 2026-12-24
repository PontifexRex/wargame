// AT-F04.5B Real-PostgreSQL Guided Tasks (D-03) & Overworld Strategic Abilities (D-04) Authority Suite
// Runs against isolated aethelgard_test database (never aethelgard_dev).

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { COMMAND_TYPES, BASE_HERO_RECRUIT_DURATION_MS } from '../../src/wargame/constants.js';
import {
  OW_TERRAIN_PLAINS,
  OW_TERRAIN_FOREST,
  OW_TERRAIN_HILLS,
  OW_TERRAIN_FERTILE_VALE
} from '../../src/wargame/data/terrain.js';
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
  console.log('\n=== AT-F04.5B Authoritative Guided Tasks & Strategic Abilities Suite ===');
  const env = await bootAuthorityTestEnv({
    adminUsername: 'tasks_test_admin',
    adminPassword: 'AdminTestPassword123!',
    adminName: 'Tasks Test Admin'
  });
  const { pool, server, worker, clock, signInPlayer } = env;
  const sendCmd = async (cookie, campaignId, opts) => {
    const r = await env.sendCmd(cookie, campaignId, opts);
    return Object.assign({ statusCode: r.status }, r);
  };

  const campAlpha = SEED_CAMPAIGNS.alpha;
  const campBeta = SEED_CAMPAIGNS.beta;
  const cookieA = await signInPlayer(SEED_FIXTURE_ACCOUNTS.accountA);
  const cookieB = await signInPlayer(SEED_FIXTURE_ACCOUNTS.accountB);

  // Bootstrap overworld & fetch city identities for Alpha (Player A & B) and Beta (Player A)
  const owA0 = await server.inject({ method: 'GET', url: `/api/campaigns/${campAlpha}/overworld`, headers: { cookie: cookieA } });
  assert.equal(owA0.statusCode, 200);
  const owB0 = await server.inject({ method: 'GET', url: `/api/campaigns/${campAlpha}/overworld`, headers: { cookie: cookieB } });
  assert.equal(owB0.statusCode, 200);
  const owABeta0 = await server.inject({ method: 'GET', url: `/api/campaigns/${campBeta}/overworld`, headers: { cookie: cookieA } });
  assert.equal(owABeta0.statusCode, 200);

  const citiesA0 = JSON.parse((await server.inject({ method: 'GET', url: `/api/campaigns/${campAlpha}/cities`, headers: { cookie: cookieA } })).body);
  const cityA1 = citiesA0.cities[0];
  const playerAId = citiesA0.playerId;

  const citiesB0 = JSON.parse((await server.inject({ method: 'GET', url: `/api/campaigns/${campAlpha}/cities`, headers: { cookie: cookieB } })).body);
  const cityB1 = citiesB0.cities[0];
  const playerBId = citiesB0.playerId;

  const citiesABeta0 = JSON.parse((await server.inject({ method: 'GET', url: `/api/campaigns/${campBeta}/cities`, headers: { cookie: cookieA } })).body);
  const playerABetaId = citiesABeta0.playerId;

  const worldRowDb = (await pool.query('SELECT width, height, terrain_grid FROM campaign_worlds WHERE campaign_id = $1', [campAlpha])).rows[0];
  const fullOw = { width: Number(worldRowDb.width), height: Number(worldRowDb.height), tiles: worldRowDb.terrain_grid };
  const cityA1Db = (await pool.query('SELECT x, y FROM cities WHERE campaign_id = $1 AND city_id = $2', [campAlpha, cityA1.id])).rows[0];
  const cityA1Pos = { x: Number(cityA1Db.x), y: Number(cityA1Db.y) };

  await runTest('1. Existing Player Task Evaluation: Preserves Claims, Zero Auto-Pay, Idempotent Refresh, Tasks 11-12 Deferred', async () => {
    // Give City A1 buildings through Guild Hall + Barracks, pre-claim task_scout_wilderness,
    // and set expeditionsBanked=3 to prove Overworld cargo banking does NOT complete Task 12!
    await pool.query(
      `UPDATE cities
       SET buildings = buildings || '{"meeting_hall":2,"hut":2,"garden":1,"well":1,"lumber_camp":1,"quarry":1,"guild_hall":1,"barracks":1}'::jsonb,
           population = '{"current":15,"max":20,"growthProgress":0}'::jsonb,
           stockpile = '{"wood":100,"stone":100,"food":100,"gold":100,"water":100,"ore":0,"ingots":0}'::jsonb
       WHERE campaign_id = $1 AND city_id = $2`,
      [campAlpha, cityA1.id]
    );
    await pool.query(
      `UPDATE campaign_players
       SET tasks = '{"task_scout_wilderness":{"id":"task_scout_wilderness","status":"claimed","progress":2,"target":2,"completedAtSimMs":100,"claimedAtSimMs":200}}'::jsonb,
           player_stats = '{"skirmishesWon":2,"expeditionsBanked":3,"troopsTrained":0,"heroesRecruited":0,"totalUnitSteps":5}'::jsonb
       WHERE campaign_id = $1 AND player_id = $2`,
      [campAlpha, playerAId]
    );

    const beforeStock = (await pool.query('SELECT stockpile FROM cities WHERE campaign_id = $1 AND city_id = $2', [campAlpha, cityA1.id])).rows[0].stockpile;

    // First read evaluates DAG: prior claim preserved, satisfied tasks become completed (claimable), ZERO auto-pay!
    const r1 = await server.inject({ method: 'GET', url: `/api/campaigns/${campAlpha}/cities`, headers: { cookie: cookieA } });
    assert.equal(r1.statusCode, 200);
    const b1 = JSON.parse(r1.body);
    assert.equal(b1.tasks.task_scout_wilderness.status, 'claimed', 'Prior claim must be preserved');
    assert.equal(b1.tasks.task_found_first_city.status, 'completed', 'Satisfied task_found_first_city must be completed');
    assert.equal(b1.tasks.task_build_first_hut.status, 'completed', 'Satisfied task_build_first_hut must be completed');
    assert.equal(b1.tasks.task_build_guild_hall.status, 'completed', 'Satisfied task_build_guild_hall must be completed');
    assert.equal(b1.tasks.task_build_barracks.status, 'completed', 'Satisfied task_build_barracks must be completed');
    assert.equal(b1.tasks.task_recruit_first_hero.status, 'available', 'Task 10 unlocks after Guild Hall, remains available until hero recruited');
    assert.equal(b1.tasks.task_march_to_dungeon.status, 'locked', 'Task 11 stays locked until hero recruited');
    assert.equal(b1.tasks.task_return_with_spoils.status, 'locked', 'Task 12 stays locked even with expeditionsBanked=3');

    const afterStock = (await pool.query('SELECT stockpile FROM cities WHERE campaign_id = $1 AND city_id = $2', [campAlpha, cityA1.id])).rows[0].stockpile;
    assert.equal(Number(afterStock.gold), Number(beforeStock.gold), 'Evaluation must NEVER auto-pay rewards');

    // Repeated refresh must be idempotent (no version bump, no duplicate events)
    const ver1 = (await pool.query('SELECT version FROM campaign_players WHERE campaign_id = $1 AND player_id = $2', [campAlpha, playerAId])).rows[0].version;
    const r2 = await server.inject({ method: 'GET', url: `/api/campaigns/${campAlpha}/cities`, headers: { cookie: cookieA } });
    assert.equal(r2.statusCode, 200);
    const ver2 = (await pool.query('SELECT version FROM campaign_players WHERE campaign_id = $1 AND player_id = $2', [campAlpha, playerAId])).rows[0].version;
    assert.equal(Number(ver2), Number(ver1), 'Repeated login/refresh must not mutate or re-trigger tasks');
  });

  await runTest('2. Concurrent Claims (Distinct Keys), Same-Key Replay, Capacity Overflow Accounting & Rejection Zero-Mutation', async () => {
    // Set City A1 stockpile near storage cap (default cap 200 wood/stone, 300 gold) so task_found_first_city (+60w,+60s,+50g) overflows wood!
    await pool.query(
      `UPDATE cities
       SET stockpile = '{"wood":180,"stone":100,"food":100,"gold":100,"water":100,"ore":0,"ingots":0}'::jsonb
       WHERE campaign_id = $1 AND city_id = $2`,
      [campAlpha, cityA1.id]
    );

    const key1 = 'claim_conc_1_' + crypto.randomBytes(6).toString('hex');
    const key2 = 'claim_conc_2_' + crypto.randomBytes(6).toString('hex');

    // Race two concurrent claims with distinct keys against the same completed task
    const [res1, res2] = await Promise.all([
      sendCmd(cookieA, campAlpha, {
        type: COMMAND_TYPES.CLAIM_TASK_REWARD,
        scope: { cityId: cityA1.id },
        payload: { taskId: 'task_found_first_city' },
        idempotencyKey: key1
      }),
      sendCmd(cookieA, campAlpha, {
        type: COMMAND_TYPES.CLAIM_TASK_REWARD,
        scope: { cityId: cityA1.id },
        payload: { taskId: 'task_found_first_city' },
        idempotencyKey: key2
      })
    ]);

    const wins = [res1, res2].filter((r) => r.statusCode === 200 && r.body.ok);
    const losses = [res1, res2].filter((r) => r.statusCode !== 200 || !r.body.ok);
    assert.equal(wins.length, 1, 'Exactly ONE concurrent claim must succeed');
    assert.equal(losses.length, 1, 'The losing concurrent claim must be rejected');

    const winner = wins[0];
    assert.equal(winner.body.data.credited.wood, 20, 'Wood capped at 200 (+20 credited from 180)');
    assert.equal(winner.body.data.lost.wood, 40, 'Overflow wood (+40 lost) must be accounted');
    assert.equal(winner.body.data.credited.stone, 60, 'Stone credited fully');
    assert.equal(winner.body.data.credited.gold, 50, 'Gold credited fully');

    const stockAfter = (await pool.query('SELECT stockpile FROM cities WHERE campaign_id = $1 AND city_id = $2', [campAlpha, cityA1.id])).rows[0].stockpile;
    assert.equal(Number(stockAfter.wood), 200);
    assert.equal(Number(stockAfter.stone), 160);
    assert.equal(Number(stockAfter.gold), 150);

    // Same-key replay of winning key returns exact receipt without double-crediting
    const winningKey = winner === res1 ? key1 : key2;
    const replay = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.CLAIM_TASK_REWARD,
      scope: { cityId: cityA1.id },
      payload: { taskId: 'task_found_first_city' },
      idempotencyKey: winningKey
    });
    assert.equal(replay.statusCode, 200);
    assert.equal(replay.body.idempotentReplay, true);
    const stockAfterReplay = (await pool.query('SELECT stockpile FROM cities WHERE campaign_id = $1 AND city_id = $2', [campAlpha, cityA1.id])).rows[0].stockpile;
    assert.equal(Number(stockAfterReplay.gold), 150, 'Replay must not double-credit');

    // Verify RESOURCE_ACCOUNTING & TASK_CLAIMED events persisted for Player A only
    const evRes = await pool.query(
      `SELECT topic, payload FROM player_events WHERE campaign_id = $1 AND recipient_player_id = $2 AND topic IN ('city.resourceAccounting', 'task.claimed') ORDER BY event_seq DESC LIMIT 5`,
      [campAlpha, playerAId]
    );
    assert.ok(evRes.rows.some((r) => r.topic === 'task.claimed'), 'TASK_CLAIMED event must be recorded');
    assert.ok(evRes.rows.some((r) => r.topic === 'city.resourceAccounting'), 'RESOURCE_ACCOUNTING overflow event must be recorded');

    // Rejection on incomplete/deferred task causes zero mutation
    const pVerBefore = Number((await pool.query('SELECT version FROM campaign_players WHERE campaign_id = $1 AND player_id = $2', [campAlpha, playerAId])).rows[0].version);
    const rej = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.CLAIM_TASK_REWARD,
      scope: { cityId: cityA1.id },
      payload: { taskId: 'task_return_with_spoils' }
    });
    assert.equal(rej.statusCode, 400);
    assert.equal(rej.body.ok, false);
    const pVerAfter = Number((await pool.query('SELECT version FROM campaign_players WHERE campaign_id = $1 AND player_id = $2', [campAlpha, playerAId])).rows[0].version);
    assert.equal(pVerAfter, pVerBefore, 'Rejected claim must cause zero DB mutation');
  });

  await runTest('3. Multi-City Explicit Destination Enforcement, Foreign City Rejection & Pre-City Realm Stockpile Fallback', async () => {
    // Seed a second owned city for Player A in Alpha
    const secHex = findPassableHexNear(fullOw, cityA1Pos.x, cityA1Pos.y, 4, 8, new Set([cityA1Pos.x + ',' + cityA1Pos.y]));
    assert.ok(secHex);
    const cityA2Id = 'city_a2_task_test';
    await pool.query(
      `INSERT INTO cities (
         campaign_id, city_id, owner_player_id, name, x, y, level,
         stockpile, buildings, plots, population
       ) VALUES (
         $1, $2, $3, 'Silvercrest Outpost', $4, $5, 1,
         '{"wood":50,"stone":50,"food":50,"gold":50,"water":50,"ore":0,"ingots":0}'::jsonb,
         '{"meeting_hall":1}'::jsonb, '[{"plotIndex":0,"buildingId":"meeting_hall","level":1}]'::jsonb,
         '{"current":5,"max":10,"growthProgress":0}'::jsonb
       ) ON CONFLICT (campaign_id, city_id) DO UPDATE SET stockpile = EXCLUDED.stockpile`,
      [campAlpha, cityA2Id, playerAId, secHex.x, secHex.y]
    );

    // Multi-city with OMITTED scope.cityId must fail closed (ambiguous destination)
    const ambig = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.CLAIM_TASK_REWARD,
      scope: {},
      payload: { taskId: 'task_build_first_hut' }
    });
    assert.equal(ambig.statusCode, 400, 'Ambiguous multi-city claim must reject');
    assert.equal(ambig.body.code, 'INVALID_SCOPE');

    // Multi-city with FOREIGN cityB1 must fail closed 403
    const foreign = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.CLAIM_TASK_REWARD,
      scope: { cityId: cityB1.id },
      payload: { taskId: 'task_build_first_hut' }
    });
    assert.equal(foreign.statusCode, 403, 'Foreign city claim must reject 403');
    assert.equal(foreign.body.code, 'OWNERSHIP_MISMATCH');

    // Multi-city with EXPLICIT owned cityA2Id credits ONLY cityA2Id (+40 wood, +30 food)
    const explicit = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.CLAIM_TASK_REWARD,
      scope: { cityId: cityA2Id },
      payload: { taskId: 'task_build_first_hut' }
    });
    assert.equal(explicit.statusCode, 200);
    assert.equal(explicit.body.data.recipientCityId, cityA2Id);
    const a2Stock = (await pool.query('SELECT stockpile FROM cities WHERE campaign_id = $1 AND city_id = $2', [campAlpha, cityA2Id])).rows[0].stockpile;
    assert.equal(Number(a2Stock.wood), 90);
    assert.equal(Number(a2Stock.food), 80);

    // Pre-city realm_stockpile fallback in Campaign Beta (remove Player A's cities in Beta, set totalUnitSteps=2)
    await pool.query('DELETE FROM cities WHERE campaign_id = $1 AND owner_player_id = $2', [campBeta, playerABetaId]);
    await pool.query(
      `UPDATE campaign_players
       SET player_stats = '{"totalUnitSteps":2,"skirmishesWon":0,"expeditionsBanked":0,"troopsTrained":0,"heroesRecruited":0}'::jsonb,
           realm_stockpile = '{"wood":50,"stone":50,"food":100,"gold":50,"water":30,"ore":0,"ingots":0}'::jsonb,
           tasks = '{}'::jsonb
       WHERE campaign_id = $1 AND player_id = $2`,
      [campBeta, playerABetaId]
    );
    const preCityClaim = await sendCmd(cookieA, campBeta, {
      type: COMMAND_TYPES.CLAIM_TASK_REWARD,
      scope: {},
      payload: { taskId: 'task_scout_wilderness' }
    });
    assert.equal(preCityClaim.statusCode, 200, 'Pre-city claim should credit realm_stockpile: ' + JSON.stringify(preCityClaim.body));
    assert.equal(preCityClaim.body.data.recipientType, 'realm_stockpile');
    const rsRow = (await pool.query('SELECT realm_stockpile FROM campaign_players WHERE campaign_id = $1 AND player_id = $2', [campBeta, playerABetaId])).rows[0].realm_stockpile;
    assert.equal(Number(rsRow.wood), 90, 'Pre-city wood credited +40 to realm_stockpile');
    assert.equal(Number(rsRow.food), 130, 'Pre-city food credited +30 to realm_stockpile');
  });

  await runTest('4. Player-Scoped Task 16 (No Cross-Player Fog Leak) & Military Counters Persistence', async () => {
    // Player B clears a military target in Alpha — Player A must NOT get Task 16 completion!
    await pool.query(
      `INSERT INTO world_threats (campaign_id, threat_id, threat_kind, archetype_id, name, x, y, status, alive, cleared_at_sim_ms, cleared_by_player_id)
       VALUES ($1, 'mt_player_b_clear', 'military_target', 'raider_blockade', 'B Blockade', 10, 10, 'cleared', FALSE, 1000, $2)
       ON CONFLICT (campaign_id, threat_id) DO UPDATE SET status = 'cleared', alive = FALSE, cleared_by_player_id = $2`,
      [campAlpha, playerBId]
    );
    // Give Player A troopsTrained=1 and stationed troops so Tasks 13-15 complete and Task 16 unlocks
    await pool.query(
      `UPDATE cities SET troop_groups = '[{"id":"tg_1","troopDefId":"militia","level":1,"count":5,"locationType":"barracks"}]'::jsonb
       WHERE campaign_id = $1 AND city_id = $2`,
      [campAlpha, cityA1.id]
    );
    await pool.query(
      `UPDATE campaign_players
       SET player_stats = player_stats || '{"troopsTrained":5}'::jsonb
       WHERE campaign_id = $1 AND player_id = $2`,
      [campAlpha, playerAId]
    );
    const snapA = JSON.parse((await server.inject({ method: 'GET', url: `/api/campaigns/${campAlpha}/cities`, headers: { cookie: cookieA } })).body);
    assert.equal(snapA.tasks.task_complete_first_garrison.status, 'completed', 'Task 15 completes when troopsTrained>=1 & stationed>=1');
    assert.equal(snapA.tasks.task_clear_first_military_target.status, 'available', 'Task 16 must NOT complete from Player B clear (no fog leak!)');
  });

  // Setup Scout & Adventurer heroes + hero_party units for Strategic Abilities tests (5, 6, 7)
  let scoutHeroId = null;
  let scoutUnitId = null;
  let advHeroId = null;
  let advUnitId = null;
  let scoutBUnitId = null;

  await runTest('5. Strategic Abilities: Reconnaissance (Fog Privacy), Cooldowns, Training-Gated Denial & Field Activity Evidence', async () => {
    // Recruit Scout for Player A, Adventurer for Player A, and Scout for Player B
    await pool.query(
      `UPDATE cities SET buildings = buildings || '{"guild_hall":2,"rangers_lodge":1,"garrison":2}'::jsonb,
                         stockpile = '{"wood":500,"stone":500,"food":500,"gold":500,"water":500,"ore":100,"ingots":100}'::jsonb
       WHERE campaign_id = $1 AND city_id IN ($2, $3)`,
      [campAlpha, cityA1.id, cityB1.id]
    );

    const recScoutA = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.RECRUIT_HERO,
      scope: { cityId: cityA1.id },
      payload: { classId: 'scout', heroName: 'Kaelen Scout' }
    });
    assert.equal(recScoutA.statusCode, 200, 'Recruit Scout A failed: ' + JSON.stringify(recScoutA.body));
    const recAdvA = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.RECRUIT_HERO,
      scope: { cityId: cityA1.id },
      payload: { classId: 'adventurer', heroName: 'Lyra Seeker' }
    });
    assert.equal(recAdvA.statusCode, 200, 'Recruit Adv A failed: ' + JSON.stringify(recAdvA.body));
    const recScoutB = await sendCmd(cookieB, campAlpha, {
      type: COMMAND_TYPES.RECRUIT_HERO,
      scope: { cityId: cityB1.id },
      payload: { classId: 'scout', heroName: 'Vex Scout' }
    });
    assert.equal(recScoutB.statusCode, 200, 'Recruit Scout B failed: ' + JSON.stringify(recScoutB.body));

    clock.advanceWallMs(BASE_HERO_RECRUIT_DURATION_MS * 2 + 5000);
    await worker.processDueJobsOnce();
    await worker.processDueJobsOnce();

    const owA = JSON.parse((await server.inject({ method: 'GET', url: `/api/campaigns/${campAlpha}/overworld`, headers: { cookie: cookieA } })).body);
    const owB = JSON.parse((await server.inject({ method: 'GET', url: `/api/campaigns/${campAlpha}/overworld`, headers: { cookie: cookieB } })).body);

    const scoutHero = owA.heroes.find((h) => h.name === 'Kaelen Scout');
    const advHero = owA.heroes.find((h) => h.name === 'Lyra Seeker');
    assert.ok(scoutHero && advHero, 'Both Player A heroes must be recruited');
    scoutHeroId = scoutHero.id;
    advHeroId = advHero.id;
    scoutUnitId = owA.overworld.units.find((u) => u.leaderHeroId === scoutHeroId).id;
    advUnitId = owA.overworld.units.find((u) => u.leaderHeroId === advHeroId).id;
    scoutBUnitId = owB.overworld.units.find((u) => u.unitType === 'hero_party' && u.isOwned).id;

    // Verify Task 10 completed after hero recruitment, while Tasks 11-12 remain incomplete!
    assert.equal(owA.tasks.task_recruit_first_hero.status, 'completed', 'Task 10 completes after hero recruitment');
    assert.equal(owA.tasks.task_march_to_dungeon.status, 'available', 'Task 11 unlocks but stays incomplete until AT-F04.6');
    assert.equal(owA.tasks.task_return_with_spoils.status, 'locked', 'Task 12 stays locked until AT-F04.6');

    // Training-gated / ungranted ability denial:
    // Fresh Scout does NOT have training-gated reconnaissance/forced_pace/camouflage yet;
    // Fresh Adventurer does NOT have training-gated appraise yet!
    const deniedScoutRecon = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.USE_STRATEGIC_ABILITY,
      payload: { abilityId: 'reconnaissance', unitId: scoutUnitId }
    });
    assert.equal(deniedScoutRecon.statusCode, 400, 'Training-gated reconnaissance must be denied on untrained Scout');
    assert.equal(deniedScoutRecon.body.code, 'PRECONDITION_FAILED');

    const deniedAdvAppraise = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.USE_STRATEGIC_ABILITY,
      payload: { abilityId: 'appraise', unitId: advUnitId }
    });
    assert.equal(deniedAdvAppraise.statusCode, 400, 'Training-gated appraise must be denied on untrained Adventurer');
    assert.equal(deniedAdvAppraise.body.code, 'PRECONDITION_FAILED');

    // Grant learned reconnaissance/forced_pace/camouflage to Kaelen Scout (simulating previously trained hero fixture)
    // and learned appraise to Lyra Seeker for testing the authoritative execution of those ability paths
    await pool.query(
      `UPDATE player_heroes
       SET hero_data = jsonb_set(
         hero_data,
         '{abilityGrants,learned}',
         '["reconnaissance","forced_pace","camouflage"]'::jsonb,
         true
       )
       WHERE campaign_id = $1 AND hero_id = $2`,
      [campAlpha, scoutHeroId]
    );
    await pool.query(
      `UPDATE player_heroes
       SET hero_data = jsonb_set(
         hero_data,
         '{abilityGrants,learned}',
         '["appraise"]'::jsonb,
         true
       )
       WHERE campaign_id = $1 AND hero_id = $2`,
      [campAlpha, advHeroId]
    );

    // Cross-class denial: Adventurer still cannot cast Scout reconnaissance
    const denied = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.USE_STRATEGIC_ABILITY,
      payload: { abilityId: 'reconnaissance', unitId: advUnitId }
    });
    assert.equal(denied.statusCode, 400);
    assert.equal(denied.body.code, 'PRECONDITION_FAILED');

    // Foreign unit denial: Player B cannot trigger Player A's scout unit
    const foreignUse = await sendCmd(cookieB, campAlpha, {
      type: COMMAND_TYPES.USE_STRATEGIC_ABILITY,
      payload: { abilityId: 'reconnaissance', unitId: scoutUnitId }
    });
    assert.equal(foreignUse.statusCode, 403);
    assert.equal(foreignUse.body.code, 'OWNERSHIP_MISMATCH');

    // Reconnaissance expands Player A's explored tiles WITHOUT leaking to Player B
    const bExploredBefore = owB.overworld.stats.exploredHexes;
    const aExploredBefore = owA.overworld.stats.exploredHexes;

    const reconRes = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.USE_STRATEGIC_ABILITY,
      payload: { abilityId: 'reconnaissance', unitId: scoutUnitId }
    });
    assert.equal(reconRes.statusCode, 200, 'Scout reconnaissance must succeed: ' + JSON.stringify(reconRes.body));
    assert.ok(reconRes.body.overworldProjection.stats.exploredHexes > aExploredBefore, 'Player A explored hexes must expand');

    const owBAfter = JSON.parse((await server.inject({ method: 'GET', url: `/api/campaigns/${campAlpha}/overworld`, headers: { cookie: cookieB } })).body);
    assert.equal(owBAfter.overworld.stats.exploredHexes, bExploredBefore, 'Player B fog must NOT change from Player A reconnaissance');

    // Immediate recast fails on server simulation-time cooldown
    const cdRej = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.USE_STRATEGIC_ABILITY,
      payload: { abilityId: 'reconnaissance', unitId: scoutUnitId }
    });
    assert.equal(cdRej.statusCode, 400);
    assert.ok(cdRej.body.reason.toLowerCase().includes('cooldown'));

    // Verify field activity evidence persisted in player_heroes.hero_data WITHOUT auto-unlocking training-gated abilities
    const hRow = (await pool.query('SELECT hero_data FROM player_heroes WHERE campaign_id = $1 AND hero_id = $2', [campAlpha, scoutHeroId])).rows[0];
    assert.ok(hRow.hero_data && hRow.hero_data.development, 'Field activity evidence (hero.development) must persist for AT-F04.6');
  });

  await runTest('6. Forced Pace (Server Sim-Time Speed, Pause, Expiry) & Camouflage (Terrain & Expiry)', async () => {
    // Move Scout to a Forest hex so both Forced Pace & Camouflage can be tested cleanly
    const gridCopy = fullOw.tiles.map((row) => row.slice());
    const testX = Math.min(fullOw.width - 4, Math.max(3, cityA1Pos.x + 1));
    const testY = cityA1Pos.y;
    const nextX = testX + 1;
    gridCopy[testY][testX] = OW_TERRAIN_FOREST;
    gridCopy[testY][nextX] = OW_TERRAIN_PLAINS;
    await pool.query('UPDATE campaign_worlds SET terrain_grid = $2::jsonb WHERE campaign_id = $1', [campAlpha, JSON.stringify(gridCopy)]);
    await pool.query('UPDATE world_units SET x = $3, y = $4 WHERE campaign_id = $1 AND unit_id = $2', [campAlpha, scoutUnitId, testX, testY]);

    // Step 1: Measure normal step duration WITHOUT Forced Pace
    const mNormal = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.STEP_UNIT_ADJACENT,
      payload: { unitId: scoutUnitId, dx: 1, dy: 0 }
    });
    assert.equal(mNormal.statusCode, 200);
    const normalDur = mNormal.body.data.totalDurationMs;
    await sendCmd(cookieA, campAlpha, { type: COMMAND_TYPES.CANCEL_UNIT_ADJACENT || COMMAND_TYPES.CANCEL_UNIT_MARCH, payload: { unitId: scoutUnitId } });

    // Step 2: Activate Forced Pace (+25% for 30s sim time)
    const fpRes = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.USE_STRATEGIC_ABILITY,
      payload: { abilityId: 'forced_pace', unitId: scoutUnitId }
    });
    assert.equal(fpRes.statusCode, 200);
    assert.equal(fpRes.body.data.speedBonusRatio, 0.25);

    // Step 3: Measure step duration WITH Forced Pace (must be faster!)
    const mFast = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.STEP_UNIT_ADJACENT,
      payload: { unitId: scoutUnitId, dx: 1, dy: 0 }
    });
    assert.equal(mFast.statusCode, 200);
    const fastDur = mFast.body.data.totalDurationMs;
    assert.ok(fastDur < normalDur, `Forced Pace step (${fastDur}ms) must be faster than normal (${normalDur}ms)`);
    await sendCmd(cookieA, campAlpha, { type: COMMAND_TYPES.CANCEL_UNIT_MARCH, payload: { unitId: scoutUnitId } });

    // Step 4: Pause campaign clock and advance wall time 40s — buff must NOT expire while paused!
    const campRowBeforePause = (await pool.query('SELECT * FROM campaigns WHERE campaign_id = $1', [campAlpha])).rows[0];
    const simAtPause = clock.computeCampaignSimTimeMs(campRowBeforePause, clock.nowWallMs());
    await pool.query(
      'UPDATE campaigns SET clock_paused = TRUE, clock_sim_anchor_ms = $2, clock_wall_anchor_ms = $3 WHERE campaign_id = $1',
      [campAlpha, simAtPause, clock.nowWallMs()]
    );
    clock.advanceWallMs(40000);
    const mPaused = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.STEP_UNIT_ADJACENT,
      payload: { unitId: scoutUnitId, dx: 1, dy: 0 }
    });
    assert.equal(mPaused.statusCode, 200);
    assert.equal(mPaused.body.data.totalDurationMs, fastDur, 'Forced Pace must NOT expire while campaign clock is paused');
    await sendCmd(cookieA, campAlpha, { type: COMMAND_TYPES.CANCEL_UNIT_MARCH, payload: { unitId: scoutUnitId } });

    // Unpause and advance 35s sim time -> Forced Pace expires!
    await pool.query(
      'UPDATE campaigns SET clock_paused = FALSE, clock_wall_anchor_ms = $2 WHERE campaign_id = $1',
      [campAlpha, clock.nowWallMs()]
    );
    clock.advanceWallMs(35000);
    const mExpired = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.STEP_UNIT_ADJACENT,
      payload: { unitId: scoutUnitId, dx: 1, dy: 0 }
    });
    assert.equal(mExpired.statusCode, 200);
    assert.equal(mExpired.body.data.totalDurationMs, normalDur, 'Forced Pace must expire cleanly after 30s sim time');
    await sendCmd(cookieA, campAlpha, { type: COMMAND_TYPES.CANCEL_UNIT_MARCH, payload: { unitId: scoutUnitId } });

    // Camouflage succeeds on Forest terrain, persists camouflagedUntilSimTimeMs on owned projection, and rejects on Plains
    const camOk = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.USE_STRATEGIC_ABILITY,
      payload: { abilityId: 'camouflage', unitId: scoutUnitId }
    });
    assert.equal(camOk.statusCode, 200);
    const projectedScout = camOk.body.overworldProjection.units.find((u) => u.id === scoutUnitId);
    assert.ok(projectedScout.camouflagedUntilSimTimeMs > 0, 'Camouflage expiry must project on owned hero_party');

    // Move to Plains & verify Camouflage rejects after cooldown
    clock.advanceWallMs(30000);
    await pool.query('UPDATE world_units SET x = $3, y = $4 WHERE campaign_id = $1 AND unit_id = $2', [campAlpha, scoutUnitId, nextX, testY]);
    const camRej = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.USE_STRATEGIC_ABILITY,
      payload: { abilityId: 'camouflage', unitId: scoutUnitId }
    });
    assert.equal(camRej.statusCode, 400);
    assert.equal(camRej.body.code, 'PRECONDITION_FAILED');
  });

  await runTest('7. Forage (Per-Player Per-Hex Depletion, Competing Attempts, Owned Origin City Only, Zero Fallback) & Tracking + Appraise', async () => {
    const forageX = Math.min(fullOw.width - 4, Math.max(3, cityA1Pos.x + 1));
    const forageY = cityA1Pos.y; // Forest hex from Test 6 (+18 food, +8 wood)
    await pool.query('UPDATE world_units SET x = $3, y = $4 WHERE campaign_id = $1 AND unit_id = $2', [campAlpha, scoutUnitId, forageX, forageY]);
    await pool.query('UPDATE world_units SET x = $3, y = $4 WHERE campaign_id = $1 AND unit_id = $2', [campAlpha, scoutBUnitId, forageX, forageY]);

    // First test missing/unowned origin_city_id -> MUST reject with ZERO hex consumption!
    await pool.query('UPDATE world_units SET origin_city_id = NULL WHERE campaign_id = $1 AND unit_id = $2', [campAlpha, scoutUnitId]);
    const noOrig = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.USE_STRATEGIC_ABILITY,
      payload: { abilityId: 'forage', unitId: scoutUnitId }
    });
    assert.equal(noOrig.statusCode, 400, 'Forage without origin_city_id must fail closed');
    const visCheckNoOrig = (await pool.query('SELECT foraged_hexes FROM player_world_visibility WHERE campaign_id = $1 AND player_id = $2', [campAlpha, playerAId])).rows[0];
    assert.equal(Boolean(visCheckNoOrig.foraged_hexes[forageX + ',' + forageY]), false, 'Rejected forage must NOT consume hex');

    // Restore owned origin_city_id = cityA1.id and set cityA1 food near cap (190/200) to verify cap accounting!
    await pool.query('UPDATE world_units SET origin_city_id = $3 WHERE campaign_id = $1 AND unit_id = $2', [campAlpha, scoutUnitId, cityA1.id]);
    await pool.query(
      `UPDATE cities SET stockpile = '{"wood":100,"stone":100,"food":190,"gold":100,"water":100,"ore":0,"ingots":0}'::jsonb
       WHERE campaign_id = $1 AND city_id = $2`,
      [campAlpha, cityA1.id]
    );

    // Competing forage attempts by Player A on the SAME hex with distinct keys -> only 1 succeeds!
    const [fA1, fA2] = await Promise.all([
      sendCmd(cookieA, campAlpha, { type: COMMAND_TYPES.USE_STRATEGIC_ABILITY, payload: { abilityId: 'forage', unitId: scoutUnitId } }),
      sendCmd(cookieA, campAlpha, { type: COMMAND_TYPES.USE_STRATEGIC_ABILITY, payload: { abilityId: 'forage', unitId: scoutUnitId } })
    ]);
    const fWins = [fA1, fA2].filter((r) => r.statusCode === 200 && r.body.ok);
    assert.equal(fWins.length, 1, 'Only ONE competing forage on the same hex may succeed');
    assert.equal(fWins[0].body.data.originCityId, cityA1.id);
    const partialCrFood = Number(fWins[0].body.data.credited.food || 0);
    const partialLostFood = Number(fWins[0].body.data.lost.food || 0);
    assert.equal(partialCrFood + partialLostFood, 18, 'Forest forage food must conserve exactly (credited + lost === 18)');
    assert.ok(partialLostFood > 0 && partialCrFood > 0, 'Partial-capacity forage must credit headroom and account overflow');
    assert.equal(fWins[0].body.data.credited.wood, 8, 'Forest wood (+8) credited to origin city');
    assert.ok(
      fWins[0].body.data.feedback.includes(`+${partialCrFood} Food (+${partialLostFood} lost: storage full) and +8 Wood`),
      'Partial-capacity forage feedback must report credited and storage-full overflow: ' + fWins[0].body.data.feedback
    );

    // Full storage capacity forage regression: advance cooldown, move to adjacent Plains hex at 200/200 food cap
    clock.advanceWallMs(30000);
    await pool.query('UPDATE world_units SET x = $3, y = $4 WHERE campaign_id = $1 AND unit_id = $2', [campAlpha, scoutUnitId, forageX + 1, forageY]);
    const fFull = await sendCmd(cookieA, campAlpha, { type: COMMAND_TYPES.USE_STRATEGIC_ABILITY, payload: { abilityId: 'forage', unitId: scoutUnitId } });
    assert.equal(fFull.statusCode, 200, 'Full-capacity forage on fresh hex must succeed with overflow accounting');
    assert.equal(Number(fFull.body.data.credited.food || 0), 0, 'Full storage must credit 0 food');
    assert.equal(Number(fFull.body.data.lost.food || 0), 10, 'Full storage must discard all 10 Plains food');
    assert.ok(
      fFull.body.data.feedback.includes('Foraged +0 Food (+10 lost: storage full) for'),
      'Full-capacity forage feedback must explicitly indicate storage full: ' + fFull.body.data.feedback
    );
    await pool.query('UPDATE world_units SET x = $3, y = $4 WHERE campaign_id = $1 AND unit_id = $2', [campAlpha, scoutUnitId, forageX, forageY]);

    // Player B CAN still forage the SAME hex (per-player depletion!)
    const fB = await sendCmd(cookieB, campAlpha, {
      type: COMMAND_TYPES.USE_STRATEGIC_ABILITY,
      payload: { abilityId: 'forage', unitId: scoutBUnitId }
    });
    assert.equal(fB.statusCode, 200, 'Player B must be able to forage same hex independently');
    assert.equal(fB.body.data.originCityId, cityB1.id);

    // Tracking (Scout): seed 1 active hostile within 5 hexes + 1 cleared hostile within 2 hexes
    await pool.query(
      `INSERT INTO world_threats (campaign_id, threat_id, threat_kind, archetype_id, name, x, y, status, alive)
       VALUES
         ($1, 'hst_track_active', 'hostile', 'raider_pack', 'Active Raiders', $2, $3, 'active', TRUE),
         ($1, 'hst_track_cleared', 'hostile', 'raider_pack', 'Cleared Raiders', $4, $5, 'cleared', FALSE)
       ON CONFLICT (campaign_id, threat_id) DO UPDATE SET alive = EXCLUDED.alive, status = EXCLUDED.status, x = EXCLUDED.x, y = EXCLUDED.y`,
      [campAlpha, forageX + 3, forageY, forageX + 1, forageY]
    );
    const trackRes = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.USE_STRATEGIC_ABILITY,
      payload: { abilityId: 'tracking', unitId: scoutUnitId }
    });
    assert.equal(trackRes.statusCode, 200, 'Scout tracking must succeed: ' + JSON.stringify(trackRes.body));
    assert.ok(Array.isArray(trackRes.body.data.clues) && trackRes.body.data.clues.length >= 1);
    assert.ok(trackRes.body.data.clues.every((c) => c.bearing && c.distBand && c.x === undefined && c.y === undefined), 'Tracking clues must never expose exact coordinates');

    // Appraise (Adventurer): seed an unappraised item on advHero and appraise by exact targetItemUid
    const hAdvRow = (await pool.query('SELECT hero_data FROM player_heroes WHERE campaign_id = $1 AND hero_id = $2', [campAlpha, advHeroId])).rows[0];
    const hData = Object.assign({}, hAdvRow.hero_data || {});
    hData.bagGear = [
      { uid: 'item_unappraised_1', name: 'Mysterious Relic Blade', slot: 'weapon', rarity: 'rare', value: 120, appraised: false, affixes: [{ stat: 'atk', label: '+4 ATK' }] }
    ];
    await pool.query('UPDATE player_heroes SET hero_data = $3::jsonb WHERE campaign_id = $1 AND hero_id = $2', [campAlpha, advHeroId, JSON.stringify(hData)]);

    // Wrong targetItemUid rejects cleanly
    const badUid = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.USE_STRATEGIC_ABILITY,
      payload: { abilityId: 'appraise', unitId: advUnitId, targetItemUid: 'nonexistent_uid' }
    });
    assert.equal(badUid.statusCode, 400);

    // Exact targetItemUid succeeds and persists appraised=true + appraisalNotes
    const appOk = await sendCmd(cookieA, campAlpha, {
      type: COMMAND_TYPES.USE_STRATEGIC_ABILITY,
      payload: { abilityId: 'appraise', unitId: advUnitId, targetItemUid: 'item_unappraised_1' }
    });
    assert.equal(appOk.statusCode, 200, 'Adventurer appraise must succeed: ' + JSON.stringify(appOk.body));
    assert.equal(appOk.body.data.appraisedItem.uid, 'item_unappraised_1');
    assert.equal(appOk.body.data.appraisedItem.appraised, true);
    assert.ok(appOk.body.data.appraisedItem.appraisalNotes.includes('RARE'));

    const hAdvAfter = (await pool.query('SELECT hero_data FROM player_heroes WHERE campaign_id = $1 AND hero_id = $2', [campAlpha, advHeroId])).rows[0].hero_data;
    const savedItem = hAdvAfter.bagGear.find((it) => it.uid === 'item_unappraised_1');
    assert.equal(savedItem.appraised, true, 'Appraised state must persist in PostgreSQL');
    assert.ok(savedItem.appraisalNotes.includes('Est. 120g'));
  });

  await env.close();
  console.log(`\nResult: ${passed}/${passed + failed} passed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal error in tasksAbilitiesAuthority.test.mjs:', err);
  process.exit(1);
});
