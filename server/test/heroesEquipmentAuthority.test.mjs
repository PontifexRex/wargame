// AT-F04.5A Real-PostgreSQL Heroes, Field Parties, Equipment & City Services Authority Suite
// Runs against isolated aethelgard_test database (never aethelgard_dev).

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { COMMAND_TYPES, BASE_HERO_RECRUIT_DURATION_MS } from '../../src/wargame/constants.js';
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
  console.log('\n=== AT-F04.5A Authoritative Heroes, Parties, Equipment & Services Suite ===');
  const env = await bootAuthorityTestEnv({
    adminUsername: 'hero_test_admin',
    adminPassword: 'AdminTestPassword123!',
    adminName: 'Hero Test Admin'
  });
  const { pool, server, worker, clock, signInPlayer } = env;
  const sendCmd = async (cookie, campaignId, opts) => {
    const r = await env.sendCmd(cookie, campaignId, opts);
    return Object.assign({ statusCode: r.status }, r);
  };

  const campId = SEED_CAMPAIGNS.alpha;
  const cookieA = await signInPlayer(SEED_FIXTURE_ACCOUNTS.accountA);
  const cookieB = await signInPlayer(SEED_FIXTURE_ACCOUNTS.accountB);

  // Initialize overworld for Player A & B
  const initOwA = await server.inject({ method: 'GET', url: `/api/campaigns/${campId}/overworld`, headers: { cookie: cookieA } });
  assert.equal(initOwA.statusCode, 200);
  const initOwB = await server.inject({ method: 'GET', url: `/api/campaigns/${campId}/overworld`, headers: { cookie: cookieB } });
  assert.equal(initOwB.statusCode, 200);

  const citiesA0Res = await server.inject({ method: 'GET', url: `/api/campaigns/${campId}/cities`, headers: { cookie: cookieA } });
  const citiesA0 = JSON.parse(citiesA0Res.body).cities;
  const cityA1Row = (await pool.query('SELECT city_id, owner_player_id, x, y FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, citiesA0[0].id])).rows[0];
  const cityA1 = { id: cityA1Row.city_id, x: Number(cityA1Row.x), y: Number(cityA1Row.y) };
  const playerAId = cityA1Row.owner_player_id;

  const citiesB0Res = await server.inject({ method: 'GET', url: `/api/campaigns/${campId}/cities`, headers: { cookie: cookieB } });
  const cityB1 = JSON.parse(citiesB0Res.body).cities[0];
  const cityB1Row = (await pool.query('SELECT city_id, owner_player_id, x, y FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityB1.id])).rows[0];
  const playerBId = cityB1Row.owner_player_id;

  const worldRowDb = (await pool.query('SELECT width, height, terrain_grid FROM campaign_worlds WHERE campaign_id = $1', [campId])).rows[0];
  const fullOw = { width: Number(worldRowDb.width), height: Number(worldRowDb.height), tiles: worldRowDb.terrain_grid };

  // Seed a secondary city for Player A (multi-city testing)
  const secHex = findPassableHexNear(fullOw, cityA1.x, cityA1.y, 4, 8, new Set([cityA1.x + ',' + cityA1.y]));
  assert.ok(secHex, 'Must find passable hex for secondary city');
  const cityA2Id = 'city_a2_hero_test';
  await pool.query(
    `INSERT INTO cities (
       campaign_id, city_id, owner_player_id, name, x, y, level,
       stockpile, buildings, plots, population, gems
     ) VALUES (
       $1, $2, $3, 'Starwatch Bastion', $4, $5, 1,
       '{"wood":180,"stone":180,"food":150,"gold":200,"water":180,"ore":80,"ingots":80}'::jsonb,
       '{"meeting_hall":2,"guild_hall":1,"garrison":1,"fighter_camp":1,"mage_tower":1,"ranger_lodge":1}'::jsonb,
       '[{"plotIndex":0,"buildingId":"meeting_hall","level":2},{"plotIndex":1,"buildingId":"guild_hall","level":1},{"plotIndex":2,"buildingId":"garrison","level":1}]'::jsonb,
       '{"current":12,"max":25,"growthProgress":0}'::jsonb,
       '{"ruby":3,"emerald":2,"sapphire":1,"topaz":1,"void_diamond":0}'::jsonb
     ) ON CONFLICT (campaign_id, city_id) DO UPDATE
       SET owner_player_id = EXCLUDED.owner_player_id, x = EXCLUDED.x, y = EXCLUDED.y,
           buildings = EXCLUDED.buildings, plots = EXCLUDED.plots, stockpile = EXCLUDED.stockpile, gems = EXCLUDED.gems`,
    [campId, cityA2Id, playerAId, secHex.x, secHex.y]
  );

  // Equip City A1 with Guild Hall, Garrison, Blacksmith, Lapidary, Apothecary, Market Post, and resources + gems
  await pool.query(
    `UPDATE cities
     SET buildings = buildings || '{"meeting_hall":3,"guild_hall":2,"garrison":2,"fighter_camp":1,"mage_tower":1,"ranger_lodge":1,"blacksmith":2,"lapidary":1,"apothecary":1,"market_post":2}'::jsonb,
         stockpile = '{"wood":5000,"stone":5000,"food":5000,"gold":5000,"water":5000,"ore":500,"ingots":500}'::jsonb,
         gems = '{"ruby":4,"emerald":2,"sapphire":2,"topaz":1,"void_diamond":0}'::jsonb,
         provisions = '{"potions":0,"recalls":0}'::jsonb
     WHERE campaign_id = $1 AND city_id = $2`,
    [campId, cityA1.id]
  );
  // Equip City B1 with Guild Hall too for Account B tests
  await pool.query(
    `UPDATE cities
     SET buildings = buildings || '{"meeting_hall":2,"guild_hall":1}'::jsonb,
         stockpile = '{"wood":5000,"stone":5000,"food":5000,"gold":5000,"water":5000,"ore":500,"ingots":500}'::jsonb
     WHERE campaign_id = $1 AND city_id = $2`,
    [campId, cityB1.id]
  );

  // Helper to clear any starting settlers/heroes/queues for clean test state
  let hero1Id = null;
  let hero2Id = null;
  let party1Id = null;
  let party2Id = null;

  await runTest('1. Mixed Hero+Settler FIFO Queue, Cancellation Refund, Restart Catch-up & Cross-City Roster Cap', async () => {
    // Queue Hero 1 (adventurer) at City A1
    const r1 = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.RECRUIT_HERO,
      scope: { cityId: cityA1.id },
      payload: { classId: 'adventurer', heroName: 'Aldric' }
    });
    assert.equal(r1.statusCode, 200, 'Recruit Hero 1 should succeed: ' + JSON.stringify(r1.body));
    assert.equal(r1.body.ok, true);
    const q1 = r1.body.data.queueItem;
    assert.equal(q1.status, 'training');

    // Queue a second Hero (adventurer) at City A1 -> must be queued behind Hero 1 (FIFO)
    const r2 = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.RECRUIT_HERO,
      scope: { cityId: cityA1.id },
      payload: { classId: 'adventurer', heroName: 'Lyra' }
    });
    assert.equal(r2.statusCode, 200);
    const q2 = r2.body.data.queueItem;
    assert.equal(q2.status, 'queued');

    // Queue a 3rd Hero (adventurer) from City A2 -> fills roster cap (3/3 committed across cities!)
    const r3 = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.RECRUIT_HERO,
      scope: { cityId: cityA2Id },
      payload: { classId: 'adventurer', heroName: 'Kael' }
    });
    assert.equal(r3.statusCode, 200);

    // 4th Hero attempt from City A1 must be REJECTED (cross-city roster commitment check!)
    const r4 = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.RECRUIT_HERO,
      scope: { cityId: cityA1.id },
      payload: { classId: 'adventurer', heroName: 'Overflow' }
    });
    assert.equal(r4.statusCode, 400);
    assert.equal(r4.body.ok, false);

    // Cancel the 3rd Hero at City A2 -> atomic gold refund + slot freed
    const goldBeforeCancel = Number((await pool.query('SELECT stockpile FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityA2Id])).rows[0].stockpile.gold);
    const cancelRes = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.CANCEL_RECRUITMENT,
      scope: { cityId: cityA2Id },
      payload: { queueItemId: r3.body.data.queueItem.queueItemId }
    });
    assert.equal(cancelRes.statusCode, 200, 'Cancel hero recruitment should succeed: ' + JSON.stringify(cancelRes.body));
    const goldAfterCancel = Number((await pool.query('SELECT stockpile FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityA2Id])).rows[0].stockpile.gold);
    assert.ok(goldAfterCancel > goldBeforeCancel, 'Cancelling hero recruitment must refund gold');

    // Advance clock past Hero 1 duration and run zero-client scheduler worker (restart catch-up)
    clock.advanceWallMs((BASE_HERO_RECRUIT_DURATION_MS || 12000) + 2000);
    await worker.processDueJobsOnce();

    // Advance clock past Hero 2 duration and run worker again
    clock.advanceWallMs((BASE_HERO_RECRUIT_DURATION_MS || 12000) + 2000);
    await worker.processDueJobsOnce();

    const owRes = await server.inject({ method: 'GET', url: `/api/campaigns/${campId}/overworld`, headers: { cookie: cookieA } });
    assert.equal(owRes.statusCode, 200);
    const owBody = JSON.parse(owRes.body);
    assert.equal(owBody.heroes.length, 2, 'Both heroes must have spawned via durable jobs');
    assert.equal(owBody.parties.length, 2, 'Each recruited hero spawns a Vanguard party');
    const aldric = owBody.heroes.find((h) => h.name === 'Aldric');
    const lyra = owBody.heroes.find((h) => h.name === 'Lyra');
    assert.ok(aldric && lyra);
    hero1Id = aldric.id;
    hero2Id = lyra.id;
    party1Id = aldric.partyId;
    party2Id = lyra.partyId;

    // Verify player_stats.heroesRecruited preserved for 4.5B
    const pStats = (await pool.query('SELECT player_stats FROM campaign_players WHERE campaign_id = $1 AND player_id = $2', [campId, playerAId])).rows[0].player_stats;
    assert.equal(Number(pStats.heroesRecruited || 0), 2);
  });

  await runTest('2. Last-Slot Concurrent Recruitment Race (Exactly 1 Winner, Zero Overflow)', async () => {
    // Roster currently 2/3 -> fire 2 simultaneous recruits for the 3rd slot!
    const [res1, res2] = await Promise.all([
      sendCmd(cookieA, campId, {
        type: COMMAND_TYPES.RECRUIT_HERO,
        scope: { cityId: cityA1.id },
        payload: { classId: 'adventurer', heroName: 'RaceOne' }
      }),
      sendCmd(cookieA, campId, {
        type: COMMAND_TYPES.RECRUIT_HERO,
        scope: { cityId: cityA2Id },
        payload: { classId: 'adventurer', heroName: 'RaceTwo' }
      })
    ]);
    const wins = [res1, res2].filter((r) => r.statusCode === 200 && r.body.ok);
    const losses = [res1, res2].filter((r) => r.statusCode !== 200 || !r.body.ok);
    assert.equal(wins.length, 1, 'Exactly one concurrent last-slot recruit must win');
    assert.equal(losses.length, 1, 'The other concurrent last-slot recruit must be rejected');

    // Cleanly cancel the winning queued recruit so roster stays at 2 heroes for subsequent tests
    const winCity = wins[0].body.cityId;
    const winQid = wins[0].body.data.queueItem.queueItemId;
    const cRes = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.CANCEL_RECRUITMENT,
      scope: { cityId: winCity },
      payload: { queueItemId: winQid }
    });
    assert.equal(cRes.statusCode, 200);
  });

  await runTest('3. Ownership Denials, Privacy & Denied Dungeon Entry (4.6 Deferred)', async () => {
    // Account B cannot set leader, assign, equip, dismiss, or vault-access Account A's hero/city
    const denyLeader = await sendCmd(cookieB, campId, {
      type: COMMAND_TYPES.SET_OVERALL_LEADER,
      payload: { heroId: hero1Id }
    });
    assert.equal(denyLeader.statusCode, 403);

    const denyForge = await sendCmd(cookieB, campId, {
      type: COMMAND_TYPES.FORGE_EQUIPMENT,
      scope: { cityId: cityA1.id },
      payload: { slot: 'weapon' }
    });
    assert.equal(denyForge.statusCode, 403);

    const denyDismiss = await sendCmd(cookieB, campId, {
      type: COMMAND_TYPES.DISMISS_HERO,
      scope: { cityId: cityA1.id },
      payload: { heroId: hero1Id }
    });
    assert.equal(denyDismiss.statusCode, 403);

    // Account A cannot enter dungeon in remote mode (4.6 deferred)
    const denyDungeon = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.ENTER_DUNGEON,
      payload: { unitId: party1Id }
    });
    assert.equal(denyDungeon.statusCode, 403);

    // Account B's overworld never leaks Account A's hero private details
    const owBRes = await server.inject({ method: 'GET', url: `/api/campaigns/${campId}/overworld`, headers: { cookie: cookieB } });
    const owB = JSON.parse(owBRes.body);
    assert.equal(owB.heroes.length, 0);
    for (const u of (owB.overworld.units || [])) {
      if (!u.isOwned) {
        assert.equal(u.cargo, undefined, 'Foreign units must never expose cargo');
        assert.equal(u.leaderHeroId, undefined, 'Foreign units must never expose leaderHeroId');
      }
    }
  });

  await runTest('4. D-01 Overall Leader & Party Reassignment (Single Physical Location, No Orphaned Vanguard)', async () => {
    const leadRes = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.SET_OVERALL_LEADER,
      payload: { heroId: hero2Id }
    });
    assert.equal(leadRes.statusCode, 200);
    assert.equal(leadRes.body.heroesProjection.roster.overallLeaderHeroId, hero2Id);

    // Assign Lyra (hero2) into Aldric's party (party1) -> Lyra's solo party2 & unit must be retired atomically!
    const assignRes = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.ASSIGN_HERO_TO_PARTY,
      scope: { cityId: cityA1.id },
      payload: { partyId: party1Id, heroId: hero2Id }
    });
    assert.equal(assignRes.statusCode, 200, 'Assign hero to party should succeed: ' + JSON.stringify(assignRes.body));
    const proj = assignRes.body.heroesProjection;
    assert.equal(proj.parties.length, 1, 'Solo former Vanguard party must be retired');
    assert.deepEqual(proj.parties[0].memberIds.slice().sort(), [hero1Id, hero2Id].sort());

    const aliveUnits = (await pool.query(
      `SELECT unit_id FROM world_units WHERE campaign_id = $1 AND owner_player_id = $2 AND unit_type = 'hero_party' AND alive = TRUE`,
      [campId, playerAId]
    )).rows;
    assert.equal(aliveUnits.length, 1, 'Must have exactly 1 alive hero_party unit after reassignment');
    assert.equal(aliveUnits[0].unit_id, party1Id);
  });

  await runTest('5. Single-Item Full Conservation Trace (Forge -> Withdraw -> Equip -> QuickSlots -> Deposit -> Temper -> Socket -> Lock -> Reject Sale -> Unlock -> Sell)', async () => {
    // 5a. Forge weapon at Blacksmith -> appears in City A1 Vault
    const forgeRes = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.FORGE_EQUIPMENT,
      scope: { cityId: cityA1.id },
      payload: { slot: 'weapon' }
    });
    assert.equal(forgeRes.statusCode, 200, 'Forge should succeed: ' + JSON.stringify(forgeRes.body));
    const forgedItem = forgeRes.body.data.item;
    assert.ok(forgedItem && forgedItem.uid);
    const uid = forgedItem.uid;

    // 5b. Withdraw from City A1 Vault to Aldric's bag (physically present at City A1)
    const wdRes = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.WITHDRAW_FROM_CITY_STORAGE,
      scope: { cityId: cityA1.id },
      payload: { heroId: hero1Id, itemUid: uid }
    });
    assert.equal(wdRes.statusCode, 200, 'Withdraw at city should succeed: ' + JSON.stringify(wdRes.body));
    assert.ok(!wdRes.body.cityProjection.city.storage.items.some((i) => i.uid === uid), 'Item removed from Vault');
    const aldricAfterWd = wdRes.body.heroesProjection.heroes.find((h) => h.id === hero1Id);
    assert.ok(aldricAfterWd.bagGear.some((i) => i.uid === uid), 'Item now in hero bag');

    // 5c. Equip -> Unequip -> Auto-equip -> Quick Slots
    const eqRes = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.EQUIP_HERO_ITEM,
      payload: { heroId: hero1Id, itemUid: uid }
    });
    assert.equal(eqRes.statusCode, 200);
    assert.equal(eqRes.body.heroesProjection.heroes.find((h) => h.id === hero1Id).equipment.weapon.uid, uid);

    const uneqRes = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.UNEQUIP_HERO_ITEM,
      payload: { heroId: hero1Id, slot: 'weapon' }
    });
    assert.equal(uneqRes.statusCode, 200);
    assert.equal(uneqRes.body.heroesProjection.heroes.find((h) => h.id === hero1Id).equipment.weapon, null);

    // Quick slots: assign, swap, clear
    const qsAssign = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.ASSIGN_HERO_QUICK_SLOT,
      payload: { heroId: hero1Id, contextId: 'tactical_dungeon', slotIndex: 0, kind: 'ability', id: 'second_wind' }
    });
    assert.equal(qsAssign.statusCode, 200);
    const qsSwap = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.SWAP_HERO_QUICK_SLOTS,
      payload: { heroId: hero1Id, contextId: 'tactical_dungeon', idxA: 0, idxB: 1 }
    });
    assert.equal(qsSwap.statusCode, 200);
    const qsClear = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.CLEAR_HERO_QUICK_SLOT,
      payload: { heroId: hero1Id, contextId: 'tactical_dungeon', slotIndex: 1 }
    });
    assert.equal(qsClear.statusCode, 200);

    // 5d. Deposit back to City A1 Vault
    const depRes = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.DEPOSIT_TO_CITY_STORAGE,
      scope: { cityId: cityA1.id },
      payload: { heroId: hero1Id, itemUid: uid }
    });
    assert.equal(depRes.statusCode, 200);

    // 5e. Temper -> Punch Socket -> Socket Ruby -> Unsocket Ruby
    const tempRes = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.TEMPER_EQUIPMENT,
      scope: { cityId: cityA1.id },
      payload: { source: 'vault', itemUid: uid }
    });
    assert.equal(tempRes.statusCode, 200);
    assert.equal(tempRes.body.data.temperRank, 1);

    const punchRes = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.PUNCH_SOCKET,
      scope: { cityId: cityA1.id },
      payload: { itemUid: uid }
    });
    assert.equal(punchRes.statusCode, 200);

    const sockRes = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.SOCKET_CITY_GEM,
      scope: { cityId: cityA1.id },
      payload: { itemUid: uid, gemId: 'ruby' }
    });
    assert.equal(sockRes.statusCode, 200);
    assert.equal(sockRes.body.cityProjection.city.gems.ruby, 3);

    const unsockRes = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.UNSOCKET_CITY_GEM,
      scope: { cityId: cityA1.id },
      payload: { itemUid: uid }
    });
    assert.equal(unsockRes.statusCode, 200);
    assert.equal(unsockRes.body.cityProjection.city.gems.ruby, 4);

    // 5f. Lock item -> Rejected Sale -> Unlock -> Successful Sale
    const lockRes = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.TOGGLE_ITEM_LOCK,
      scope: { cityId: cityA1.id },
      payload: { inventoryTarget: 'vault', itemUid: uid }
    });
    assert.equal(lockRes.statusCode, 200);
    assert.equal(lockRes.body.data.locked, true);

    const rejSale = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.MARKET_LIQUIDATE_ITEM,
      scope: { cityId: cityA1.id },
      payload: { merchantId: 'market_equipment_merchant', inventoryTarget: 'vault', itemUid: uid }
    });
    assert.equal(rejSale.statusCode, 400, 'Locked item sale must be rejected');

    const unlockRes = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.TOGGLE_ITEM_LOCK,
      scope: { cityId: cityA1.id },
      payload: { inventoryTarget: 'vault', itemUid: uid }
    });
    assert.equal(unlockRes.statusCode, 200);
    assert.equal(unlockRes.body.data.locked, false);

    const goldBeforeSale = Number((await pool.query('SELECT stockpile FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityA1.id])).rows[0].stockpile.gold);
    const sellKey = 'sell_trace_' + crypto.randomBytes(6).toString('hex');
    const sellRes = await sendCmd(cookieA, campId, {
      idempotencyKey: sellKey,
      type: COMMAND_TYPES.MARKET_LIQUIDATE_ITEM,
      scope: { cityId: cityA1.id },
      payload: { merchantId: 'market_equipment_merchant', inventoryTarget: 'vault', itemUid: uid }
    });
    assert.equal(sellRes.statusCode, 200);
    assert.ok(!sellRes.body.cityProjection.city.storage.items.some((i) => i.uid === uid), 'Sold item removed from Vault');
    const goldAfterSale = Number((await pool.query('SELECT stockpile FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityA1.id])).rows[0].stockpile.gold);
    assert.equal(goldAfterSale, goldBeforeSale + Number(sellRes.body.data.payoutGold));

    // Duplicate idempotent retry must NOT double-credit gold
    const sellReplay = await sendCmd(cookieA, campId, {
      idempotencyKey: sellKey,
      type: COMMAND_TYPES.MARKET_LIQUIDATE_ITEM,
      scope: { cityId: cityA1.id },
      payload: { merchantId: 'market_equipment_merchant', inventoryTarget: 'vault', itemUid: uid }
    });
    assert.equal(sellReplay.statusCode, 200);
    assert.equal(sellReplay.body.idempotentReplay, true);
    const goldAfterReplay = Number((await pool.query('SELECT stockpile FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityA1.id])).rows[0].stockpile.gold);
    assert.equal(goldAfterReplay, goldAfterSale);
  });

  await runTest('6. Apothecary Brew & Explicit Resupply (Zero Auto-Refill)', async () => {
    const brewP = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.BREW_PROVISION,
      scope: { cityId: cityA1.id },
      payload: { kind: 'potions' }
    });
    assert.equal(brewP.statusCode, 200);
    assert.equal(brewP.body.cityProjection.city.provisions.potions, 1);

    const toHero = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.TRANSFER_CITY_PROVISION,
      scope: { cityId: cityA1.id },
      payload: { heroId: hero1Id, kind: 'potions', quantity: 1, direction: 'to_hero' }
    });
    assert.equal(toHero.statusCode, 200);
    assert.equal(toHero.body.data.cityRemaining, 0);
    assert.equal(toHero.body.data.heroTotal, 1);

    // Attempting to take another potion when city has 0 must reject (zero free refills!)
    const overdraw = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.TRANSFER_CITY_PROVISION,
      scope: { cityId: cityA1.id },
      payload: { heroId: hero1Id, kind: 'potions', quantity: 1, direction: 'to_hero' }
    });
    assert.equal(overdraw.statusCode, 400);

    // AT-F04.5A.1 Check 3: Missing or malformed direction MUST reject without mutating either balance!
    const missingDir = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.TRANSFER_CITY_PROVISION,
      scope: { cityId: cityA1.id },
      payload: { heroId: hero1Id, kind: 'potions', quantity: 1 }
    });
    assert.equal(missingDir.statusCode, 400, 'Missing direction must be rejected');
    const badDir = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.TRANSFER_CITY_PROVISION,
      scope: { cityId: cityA1.id },
      payload: { heroId: hero1Id, kind: 'potions', quantity: 1, direction: 'drop' }
    });
    assert.equal(badDir.statusCode, 400, 'Malformed direction must be rejected');
    const provAfterBad = (await pool.query('SELECT provisions FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityA1.id])).rows[0].provisions;
    assert.equal(Number(provAfterBad.potions || 0), 0, 'Rejected provision transfer must not alter city balance');
  });

  await runTest('7. D-02 Wandering Hostile Skirmish, No Remote Banking Away, Arrival Cargo Banking & Defeat Retreat', async () => {
    // Find an adjacent passable hex to City A1
    const adjHex = findPassableHexNear(fullOw, cityA1.x, cityA1.y, 1, 2, new Set([cityA1.x + ',' + cityA1.y]));
    assert.ok(adjHex, 'Must find adjacent passable hex for skirmish');

    // Place a weak wandering hostile on adjHex
    const threatId = 'threat_skirmish_' + crypto.randomBytes(4).toString('hex');
    await pool.query(
      `INSERT INTO world_threats (
         campaign_id, threat_id, threat_kind, archetype_id, name, x, y, status, alive, metadata
       ) VALUES ($1, $2, 'hostile', 'goblin_scout', 'Goblin Raider', $3, $4, 'active', TRUE, $5::jsonb)`,
      [campId, threatId, adjHex.x, adjHex.y, JSON.stringify({ hp: 10, maxHp: 10, power: 5, rewardXp: 30, rewardGold: 40, rewardOre: 15 })]
    );

    // March hero party1 onto adjHex
    const marchOut = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.ORDER_UNIT_MARCH,
      payload: { unitId: party1Id, targetX: adjHex.x, targetY: adjHex.y, intent: 'move' }
    });
    assert.equal(marchOut.statusCode, 200, 'Hero party march should succeed: ' + JSON.stringify(marchOut.body));

    // Advance clock & run worker to complete step and resolve skirmish
    clock.advanceWallMs(30000);
    await worker.processDueJobsOnce();

    // Threat should be defeated once, hero gained XP, and party holds cargo
    const thAfter = (await pool.query('SELECT alive FROM world_threats WHERE campaign_id = $1 AND threat_id = $2', [campId, threatId])).rows[0];
    assert.equal(thAfter.alive, false, 'Wandering hostile must be defeated on step');

    const unitAfterWin = (await pool.query('SELECT x, y, cargo FROM world_units WHERE campaign_id = $1 AND unit_id = $2', [campId, party1Id])).rows[0];
    assert.equal(Number(unitAfterWin.x), adjHex.x);
    assert.equal(Number(unitAfterWin.y), adjHex.y);
    assert.ok(Number(unitAfterWin.cargo.gold || 0) >= 40, 'Victor party must carry skirmish gold cargo');

    // Away from city: remote Vault access AND unsafe dismissal must be REJECTED with zero mutation!
    const buyForTest = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.MARKET_BUY_EQUIPMENT,
      scope: { cityId: cityA1.id },
      payload: { merchantId: 'market_equipment_merchant', itemId: 'buy_wep_1', inventoryTarget: 'vault' }
    });
    assert.equal(buyForTest.statusCode, 200);
    const boughtUid = buyForTest.body.data.item.uid;

    const remoteWithdraw = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.WITHDRAW_FROM_CITY_STORAGE,
      scope: { cityId: cityA1.id },
      payload: { heroId: hero1Id, itemUid: boughtUid }
    });
    assert.equal(remoteWithdraw.statusCode, 400, 'Remote Vault withdrawal away from city must be rejected');

    const awayDismiss = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.DISMISS_HERO,
      scope: { cityId: cityA1.id },
      payload: { heroId: hero2Id }
    });
    assert.equal(awayDismiss.statusCode, 400, 'Dismissing hero away from city must be rejected');

    // March hero party1 back to City A1 -> cargo must bank atomically into City A1 stockpile!
    const goldBeforeBank = Number((await pool.query('SELECT stockpile FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityA1.id])).rows[0].stockpile.gold);
    const marchBack = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.ORDER_UNIT_MARCH,
      payload: { unitId: party1Id, targetX: cityA1.x, targetY: cityA1.y, intent: 'move' }
    });
    assert.equal(marchBack.statusCode, 200);
    clock.advanceWallMs(30000);
    await worker.processDueJobsOnce();

    const goldAfterBank = Number((await pool.query('SELECT stockpile FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityA1.id])).rows[0].stockpile.gold);
    assert.ok(goldAfterBank >= goldBeforeBank + 40, 'Returning to owned city must bank carried cargo');
    const unitAfterReturn = (await pool.query('SELECT cargo FROM world_units WHERE campaign_id = $1 AND unit_id = $2', [campId, party1Id])).rows[0];
    assert.equal(Number((unitAfterReturn.cargo && unitAfterReturn.cargo.gold) || 0), 0, 'Cargo must clear after banking');

    // Defeat retreat test: place an unbeatable hostile on adjHex -> party retreats to origin city A1!
    const bossThreatId = 'threat_boss_' + crypto.randomBytes(4).toString('hex');
    await pool.query(
      `INSERT INTO world_threats (
         campaign_id, threat_id, threat_kind, archetype_id, name, x, y, status, alive, metadata
       ) VALUES ($1, $2, 'hostile', 'dreadnought', 'Ancient Dreadnought', $3, $4, 'active', TRUE, $5::jsonb)`,
      [campId, bossThreatId, adjHex.x, adjHex.y, JSON.stringify({ hp: 9999, maxHp: 9999, power: 999, rewardXp: 100, rewardGold: 100, rewardOre: 100 })]
    );
    const marchBoss = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.ORDER_UNIT_MARCH,
      payload: { unitId: party1Id, targetX: adjHex.x, targetY: adjHex.y, intent: 'move' }
    });
    assert.equal(marchBoss.statusCode, 200);
    clock.advanceWallMs(30000);
    await worker.processDueJobsOnce();

    const unitAfterDefeat = (await pool.query('SELECT x, y, status FROM world_units WHERE campaign_id = $1 AND unit_id = $2', [campId, party1Id])).rows[0];
    assert.equal(Number(unitAfterDefeat.x), cityA1.x, 'Defeated party must retreat to owned origin city');
    assert.equal(Number(unitAfterDefeat.y), cityA1.y);
    assert.equal(unitAfterDefeat.status, 'idle');
    const bossStillAlive = (await pool.query('SELECT alive FROM world_threats WHERE campaign_id = $1 AND threat_id = $2', [campId, bossThreatId])).rows[0].alive;
    assert.equal(bossStillAlive, true, 'Undefeated hostile must stay alive');
  });

  await runTest('8. Authoritative Vault Capacity (computeCityStorageSlotCapacity + Warehouse Bonus) & Safe Dismissal', async () => {
    // Fill City A1 Vault to authoritative capacity (200 base + any warehouse bonus on plots) -> Forge, Buy, and Dismissal MUST reject atomically!
    const origRow = (await pool.query('SELECT vault_storage, plots FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityA1.id])).rows[0];
    const origVault = origRow.vault_storage;
    const origPlots = Array.isArray(origRow.plots) ? origRow.plots : [];
    const basePlotsNoWarehouse = origPlots.filter((p) => !p || p.buildingId !== 'warehouse');
    await pool.query('UPDATE cities SET plots = $3::jsonb WHERE campaign_id = $1 AND city_id = $2', [campId, cityA1.id, JSON.stringify(basePlotsNoWarehouse)]);

    const fillerItems = origVault.items.slice();
    while (fillerItems.length < 200) {
      fillerItems.push({ uid: 'filler_' + fillerItems.length, slot: 'weapon', name: 'Filler Blade', rarity: 'common', atk: 1, isSecured: true });
    }
    const fullVault = Object.assign({}, origVault, { capacity: 200, items: fillerItems });
    await pool.query('UPDATE cities SET vault_storage = $3::jsonb WHERE campaign_id = $1 AND city_id = $2', [campId, cityA1.id, JSON.stringify(fullVault)]);

    const fullDismiss = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.DISMISS_HERO,
      scope: { cityId: cityA1.id },
      payload: { heroId: hero1Id }
    });
    assert.equal(fullDismiss.statusCode, 400, 'Dismissal when Vault at authoritative cap (200) must be rejected');

    const fullForge = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.FORGE_EQUIPMENT,
      scope: { cityId: cityA1.id },
      payload: { slot: 'weapon' }
    });
    assert.equal(fullForge.statusCode, 400, 'Forge when Vault at authoritative cap (200) must be rejected');

    const fullBuy = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.MARKET_BUY_EQUIPMENT,
      scope: { cityId: cityA1.id },
      payload: { merchantId: 'market_equipment_merchant', itemId: 'buy_wep_1', inventoryTarget: 'vault' }
    });
    assert.equal(fullBuy.statusCode, 400, 'Merchant Buy into full Vault must be rejected');

    // Add a completed Warehouse Lv 1 on plots (+50 bonus Vault slots -> capacity 250!) -> Merchant Buy & Safe Dismissal now succeed!
    const plotsWithWarehouse = basePlotsNoWarehouse.concat([{ plotIndex: 15, buildingId: 'warehouse', level: 1 }]);
    await pool.query('UPDATE cities SET plots = $3::jsonb WHERE campaign_id = $1 AND city_id = $2', [campId, cityA1.id, JSON.stringify(plotsWithWarehouse)]);

    const bonusBuy = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.MARKET_BUY_EQUIPMENT,
      scope: { cityId: cityA1.id },
      payload: { merchantId: 'market_equipment_merchant', itemId: 'buy_wep_1', inventoryTarget: 'vault' }
    });
    assert.equal(bonusBuy.statusCode, 200, 'Warehouse Lv 1 bonus slots (+50) must allow Vault expansion beyond 200');
    assert.equal(bonusBuy.body.cityProjection.city.storage.capacity, 250);

    // Restore original Vault items & plots for clean dismissal test
    await pool.query('UPDATE cities SET vault_storage = $3::jsonb, plots = $4::jsonb WHERE campaign_id = $1 AND city_id = $2', [campId, cityA1.id, JSON.stringify(origVault), JSON.stringify(origPlots)]);
    const provBefore = (await pool.query('SELECT provisions FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityA1.id])).rows[0].provisions;
    const vaultLenBefore = origVault.items.length;

    const safeDismiss = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.DISMISS_HERO,
      scope: { cityId: cityA1.id },
      payload: { heroId: hero1Id }
    });
    assert.equal(safeDismiss.statusCode, 200, 'Safe dismissal at city with capacity must succeed: ' + JSON.stringify(safeDismiss.body));
    assert.equal(safeDismiss.body.heroesProjection.heroes.length, 1);
    assert.equal(safeDismiss.body.heroesProjection.heroes[0].id, hero2Id);

    // Carried potion returned to City A1 provisions & starter equipment deposited into City A1 Vault!
    const afterCityRow = (await pool.query('SELECT vault_storage, provisions FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityA1.id])).rows[0];
    assert.equal(Number(afterCityRow.provisions.potions || 0), Number(provBefore.potions || 0) + 1, 'Carried potion must return to City provisions');
    assert.ok(afterCityRow.vault_storage.items.length > vaultLenBefore, 'Dismissed hero gear must deposit into City Vault');
  });

  await runTest('9. Last-Gold Race, Contested Hostile (A vs B), and D-02 0-City Stranded Retreat Fallback', async () => {
    // 9a. Last-gold concurrent race at City A2 (set gold to 40, Adventurer costs 35 -> only 1 can win!)
    await pool.query(
      `UPDATE cities SET stockpile = jsonb_set(stockpile, '{gold}', '40'::jsonb) WHERE campaign_id = $1 AND city_id = $2`,
      [campId, cityA2Id]
    );
    const [g1, g2] = await Promise.all([
      sendCmd(cookieA, campId, {
        type: COMMAND_TYPES.RECRUIT_HERO,
        scope: { cityId: cityA2Id },
        payload: { classId: 'adventurer', heroName: 'GoldRace1' }
      }),
      sendCmd(cookieA, campId, {
        type: COMMAND_TYPES.RECRUIT_HERO,
        scope: { cityId: cityA2Id },
        payload: { classId: 'adventurer', heroName: 'GoldRace2' }
      })
    ]);
    const gWins = [g1, g2].filter((r) => r.statusCode === 200 && r.body.ok);
    const gLosses = [g1, g2].filter((r) => r.statusCode !== 200 || !r.body.ok);
    assert.equal(gWins.length, 1, 'Exactly one last-gold recruit must win');
    assert.equal(gLosses.length, 1, 'Second last-gold recruit must reject');
    const remGold = Number((await pool.query('SELECT stockpile FROM cities WHERE campaign_id = $1 AND city_id = $2', [campId, cityA2Id])).rows[0].stockpile.gold);
    assert.equal(remGold, 5, 'Remaining gold must be exact (40 - 35 = 5, zero negative gold)');

    // 9b. Account B recruits a hero and both A and B contest the same wandering hostile
    const recB = await sendCmd(cookieB, campId, {
      type: COMMAND_TYPES.RECRUIT_HERO,
      scope: { cityId: cityB1.id },
      payload: { classId: 'adventurer', heroName: 'Bram' }
    });
    assert.equal(recB.statusCode, 200);
    clock.advanceWallMs((BASE_HERO_RECRUIT_DURATION_MS || 12000) + 2000);
    await worker.processDueJobsOnce();

    const unitB = (await pool.query(
      `SELECT unit_id, x, y FROM world_units WHERE campaign_id = $1 AND owner_player_id = $2 AND unit_type = 'hero_party' AND alive = TRUE LIMIT 1`,
      [campId, playerBId]
    )).rows[0];
    assert.ok(unitB, 'Player B must have an active hero party');
    const unitA = (await pool.query(
      `SELECT unit_id, x, y FROM world_units WHERE campaign_id = $1 AND owner_player_id = $2 AND unit_type = 'hero_party' AND alive = TRUE LIMIT 1`,
      [campId, playerAId]
    )).rows[0];
    assert.ok(unitA, 'Player A must have an active hero party');

    // Place a contested hostile adjacent to City B1 and teleport unitA adjacent to it so both step in 1 step
    const contestHex = findPassableHexNear(fullOw, Number(unitB.x), Number(unitB.y), 1, 2, new Set([unitB.x + ',' + unitB.y]));
    assert.ok(contestHex);
    const contestThreatId = 'threat_contest_' + crypto.randomBytes(4).toString('hex');
    await pool.query(
      `INSERT INTO world_threats (
         campaign_id, threat_id, threat_kind, archetype_id, name, x, y, status, alive, metadata
       ) VALUES ($1, $2, 'hostile', 'goblin_scout', 'Contested Scout', $3, $4, 'active', TRUE, $5::jsonb)`,
      [campId, contestThreatId, contestHex.x, contestHex.y, JSON.stringify({ hp: 10, maxHp: 10, power: 4, rewardXp: 25, rewardGold: 50, rewardOre: 10 })]
    );
    await pool.query(
      `UPDATE world_units SET x = $3, y = $4, cargo = '{}'::jsonb WHERE campaign_id = $1 AND unit_id = $2`,
      [campId, unitA.unit_id, Number(unitB.x), Number(unitB.y)]
    );

    const [mA, mB] = await Promise.all([
      sendCmd(cookieA, campId, { type: COMMAND_TYPES.ORDER_UNIT_MARCH, payload: { unitId: unitA.unit_id, targetX: contestHex.x, targetY: contestHex.y, intent: 'move' } }),
      sendCmd(cookieB, campId, { type: COMMAND_TYPES.ORDER_UNIT_MARCH, payload: { unitId: unitB.unit_id, targetX: contestHex.x, targetY: contestHex.y, intent: 'move' } })
    ]);
    assert.equal(mA.statusCode, 200);
    assert.equal(mB.statusCode, 200);
    clock.advanceWallMs(30000);
    await worker.processDueJobsOnce();

    const thRow = (await pool.query('SELECT alive, cleared_by_player_id FROM world_threats WHERE campaign_id = $1 AND threat_id = $2', [campId, contestThreatId])).rows[0];
    assert.equal(thRow.alive, false);
    const cargoA = Number(((await pool.query('SELECT cargo FROM world_units WHERE campaign_id = $1 AND unit_id = $2', [campId, unitA.unit_id])).rows[0].cargo || {}).gold || 0);
    const cargoB = Number(((await pool.query('SELECT cargo FROM world_units WHERE campaign_id = $1 AND unit_id = $2', [campId, unitB.unit_id])).rows[0].cargo || {}).gold || 0);
    assert.equal(cargoA + cargoB, 50, 'Contested hostile reward must be awarded to exactly ONE victor (zero duplication)');

    // 9c. D-02 0-owned-cities safe stranded defeat fallback: temporarily remove Player B's city ownership and march into unbeatable hostile
    const fatalHex = findPassableHexNear(fullOw, contestHex.x, contestHex.y, 1, 2, new Set([contestHex.x + ',' + contestHex.y]));
    assert.ok(fatalHex);
    const fatalThreatId = 'threat_fatal_' + crypto.randomBytes(4).toString('hex');
    await pool.query(
      `INSERT INTO world_threats (
         campaign_id, threat_id, threat_kind, archetype_id, name, x, y, status, alive, metadata
       ) VALUES ($1, $2, 'hostile', 'dreadnought', 'Abyssal Titan', $3, $4, 'active', TRUE, $5::jsonb)`,
      [campId, fatalThreatId, fatalHex.x, fatalHex.y, JSON.stringify({ hp: 9999, maxHp: 9999, power: 999, rewardXp: 100, rewardGold: 100, rewardOre: 100 })]
    );
    await pool.query(`UPDATE cities SET owner_player_id = $2 WHERE campaign_id = $1 AND owner_player_id = $3`, [campId, playerAId, playerBId]);
    const marchFatal = await sendCmd(cookieB, campId, {
      type: COMMAND_TYPES.ORDER_UNIT_MARCH,
      payload: { unitId: unitB.unit_id, targetX: fatalHex.x, targetY: fatalHex.y, intent: 'move' }
    });
    assert.equal(marchFatal.statusCode, 200);
    clock.advanceWallMs(30000);
    await worker.processDueJobsOnce();

    const strandedUnit = (await pool.query('SELECT alive, status, skirmish_stranded FROM world_units WHERE campaign_id = $1 AND unit_id = $2', [campId, unitB.unit_id])).rows[0];
    assert.equal(strandedUnit.alive, true, '0-city defeated party must be preserved alive');
    assert.equal(strandedUnit.skirmish_stranded, true, '0-city defeated party must be marked skirmish_stranded = TRUE');
    assert.equal(strandedUnit.status, 'idle');
  });

  await runTest('10. Equipment maxHp Sync to Field Unit (No Free Healing), Unequip Clamp, Reload & Concurrent Encounter Lock Order', async () => {
    // Move Player A's surviving hero party (hero2Id) back to City A1 and damage its HP by 20
    const uRow0 = (await pool.query(
      `SELECT unit_id, hp, max_hp FROM world_units WHERE campaign_id = $1 AND owner_player_id = $2 AND unit_type = 'hero_party' AND alive = TRUE AND leader_hero_id = $3 LIMIT 1`,
      [campId, playerAId, hero2Id]
    )).rows[0];
    assert.ok(uRow0, 'Player A must have active hero_party');
    const baseMaxHp = Number(uRow0.max_hp);
    const damagedHp = Math.max(10, baseMaxHp - 20);
    await pool.query(
      `UPDATE world_units SET x = $3, y = $4, status = 'idle', hp = $5 WHERE campaign_id = $1 AND unit_id = $2`,
      [campId, uRow0.unit_id, cityA1.x, cityA1.y, damagedHp]
    );

    // Inject a +40 maxHp armor directly into hero2's bagGear, then equip it via authoritative command
    const hRow0 = (await pool.query('SELECT hero_data FROM player_heroes WHERE campaign_id = $1 AND hero_id = $2', [campId, hero2Id])).rows[0];
    const hd0 = Object.assign({}, hRow0.hero_data);
    hd0.bagGear = Array.isArray(hd0.bagGear) ? hd0.bagGear.slice() : [];
    const hpArmorUid = 'test_hp_armor_' + crypto.randomBytes(4).toString('hex');
    hd0.bagGear.push({ uid: hpArmorUid, slot: 'armor', name: 'Aegis Plate', rarity: 'rare', def: 5, maxHp: 40, isSecured: true });
    await pool.query('UPDATE player_heroes SET hero_data = $3::jsonb WHERE campaign_id = $1 AND hero_id = $2', [campId, hero2Id, JSON.stringify(hd0)]);

    const eqRes = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.EQUIP_HERO_ITEM,
      payload: { heroId: hero2Id, itemUid: hpArmorUid }
    });
    assert.equal(eqRes.statusCode, 200);
    const uAfterEq = (await pool.query('SELECT hp, max_hp FROM world_units WHERE campaign_id = $1 AND unit_id = $2', [campId, uRow0.unit_id])).rows[0];
    assert.ok(Number(uAfterEq.max_hp) > baseMaxHp, 'Equipping +maxHp gear must increase world_units.max_hp');
    assert.equal(Number(uAfterEq.hp), damagedHp, 'Equipping +maxHp gear must NOT grant free healing');

    // Verify /overworld reload projection reflects updated maxHp and unchanged damaged hp
    const owCheck = await server.inject({ method: 'GET', url: `/api/campaigns/${campId}/overworld`, headers: { cookie: cookieA } });
    assert.equal(owCheck.statusCode, 200);
    const owUnit = JSON.parse(owCheck.body).overworld.units.find((u) => u.id === uRow0.unit_id);
    assert.equal(Number(owUnit.maxHp), Number(uAfterEq.max_hp));
    assert.equal(Number(owUnit.hp), damagedHp);

    // Raise hp to full boosted max_hp, then unequip -> hp must clamp down to lower max_hp!
    await pool.query('UPDATE world_units SET hp = max_hp WHERE campaign_id = $1 AND unit_id = $2', [campId, uRow0.unit_id]);
    const uneqRes = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.UNEQUIP_HERO_ITEM,
      payload: { heroId: hero2Id, slot: 'armor' }
    });
    assert.equal(uneqRes.statusCode, 200);
    const uAfterUneq = (await pool.query('SELECT hp, max_hp FROM world_units WHERE campaign_id = $1 AND unit_id = $2', [campId, uRow0.unit_id])).rows[0];
    assert.ok(Number(uAfterUneq.max_hp) < Number(uAfterEq.max_hp), 'Unequipping +maxHp gear must lower world_units.max_hp');
    assert.equal(Number(uAfterUneq.hp), Number(uAfterUneq.max_hp), 'Unequipping +maxHp gear must clamp hp <= max_hp');

    // Concurrent lock-order test: march onto a wandering hostile while concurrently re-equipping gear -> zero deadlock
    const lockHex = findPassableHexNear(fullOw, cityA1.x, cityA1.y, 1, 2, new Set([cityA1.x + ',' + cityA1.y]));
    assert.ok(lockHex);
    const lockThreatId = 'threat_lock_' + crypto.randomBytes(4).toString('hex');
    await pool.query(
      `INSERT INTO world_threats (
         campaign_id, threat_id, threat_kind, archetype_id, name, x, y, status, alive, metadata
       ) VALUES ($1, $2, 'hostile', 'goblin_scout', 'Lock-Order Scout', $3, $4, 'active', TRUE, $5::jsonb)`,
      [campId, lockThreatId, lockHex.x, lockHex.y, JSON.stringify({ hp: 10, maxHp: 10, power: 4, rewardXp: 20, rewardGold: 25, rewardOre: 5 })]
    );
    const mLock = await sendCmd(cookieA, campId, {
      type: COMMAND_TYPES.ORDER_UNIT_MARCH,
      payload: { unitId: uRow0.unit_id, targetX: lockHex.x, targetY: lockHex.y, intent: 'move' }
    });
    assert.equal(mLock.statusCode, 200);
    clock.advanceWallMs(30000);
    const [wkRes, concEqRes] = await Promise.all([
      worker.processDueJobsOnce(),
      sendCmd(cookieA, campId, { type: COMMAND_TYPES.EQUIP_HERO_ITEM, payload: { heroId: hero2Id, itemUid: hpArmorUid } })
    ]);
    assert.ok(wkRes !== undefined);
    assert.equal(concEqRes.statusCode, 200, 'Concurrent hero update alongside skirmish worker must succeed without deadlock');
  });

  await env.close();
  console.log(`\nResult: ${passed}/${passed + failed} passed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
