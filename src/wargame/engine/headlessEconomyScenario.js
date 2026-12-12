// =============================================================================
// REUSABLE SAME-RULES HEADLESS MULTI-CITY ECONOMY SCENARIO (MCF-02A / MC-035)
// Executes real strategic commands through createHostRuntime, createWargameSimHost,
// and createAppCommandRouter using deterministic clock, seeded RNG, and memory
// storage — never a separate simulation engine or alternate game rules.
// =============================================================================

import { COMMAND_TYPES } from '../constants.js';
import { createHostRuntime, createMemoryStorage } from '../../core/hostRuntime.js';
import { createWargameSimHost } from './simHost.js';
import { createAppCommandRouter } from '../../core/appCommandRouter.js';
import {
  COMMAND_DOMAINS,
  PRIVILEGED_COMMAND_TYPES,
  ACTOR_ROLES,
  createTrustedExecutionContext
} from '../../core/commandContract.js';
import {
  projectOwnedCitiesSummary,
  projectPlayerProgressionSummary
} from '../../core/stateProjection.js';

function _cloneStockpile(city) {
  const s = (city && city.stockpile) ? city.stockpile : {};
  return {
    wood: Number(s.wood || 0),
    stone: Number(s.stone || 0),
    food: Number(s.food || 0),
    gold: Number(s.gold || 0),
    water: Number(s.water || 0),
    ore: Number(s.ore || 0),
    ingots: Number(s.ingots || 0)
  };
}

function _snapshotCities(state, cityIds) {
  const out = {};
  const cities = (state && state.world && state.world.cities) ? state.world.cities : {};
  for (let i = 0; i < cityIds.length; i++) {
    const id = cityIds[i];
    const c = cities[id];
    if (!c) continue;
    out[id] = {
      id: c.id,
      name: c.name,
      ownerPlayerId: c.ownerPlayerId || c.ownerId || null,
      stockpile: _cloneStockpile(c),
      buildings: Object.assign({}, c.buildings || {})
    };
  }
  return out;
}

export function runHeadlessMultiCityEconomyScenario(options) {
  const opts = options || {};
  const seed = typeof opts.seed === 'number' && isFinite(opts.seed) ? Math.floor(opts.seed) : 20261207;
  const initialNowMs = typeof opts.initialNowMs === 'number' && isFinite(opts.initialNowMs) ? opts.initialNowMs : 1700000000000;
  const stepMs = typeof opts.stepMs === 'number' && opts.stepMs > 0 ? Math.floor(opts.stepMs) : 10000;
  const totalAdvanceMs = typeof opts.totalAdvanceMs === 'number' && opts.totalAdvanceMs > 0 ? Math.floor(opts.totalAdvanceMs) : 60000;

  const storage = createMemoryStorage();
  const runtime = createHostRuntime({
    seed: seed,
    startWallMs: initialNowMs,
    storage: storage
  });
  const simHost = createWargameSimHost(null, { runtime: runtime });
  const router = createAppCommandRouter({ simHost: simHost, allowPrivilegedCommands: true });

  const actions = [];
  const deniedActions = [];
  const queueTransitions = [];
  const invariantFailures = [];

  function checkInvariant(name, condition, detail) {
    if (!condition) {
      invariantFailures.push({ name: name, detail: detail || 'failed' });
    }
    return Boolean(condition);
  }

  // 1. Boot campaign & found Player A's initial Bastion City
  const startRes = router.dispatchAsPlayer({
    type: COMMAND_TYPES.START_NEW_CAMPAIGN,
    payload: { worldName: 'MCF-02A Economy Harness' }
  });
  checkInvariant('campaign_boot', startRes && startRes.ok, startRes && startRes.reason);

  const settler = (simHost.state.world.overworld.units || []).find(function(u) { return u && u.canFoundCity && u.alive; });
  checkInvariant('settler_exists', Boolean(settler), 'No starter settler available');

  const foundRes = router.dispatchAsPlayer({
    type: COMMAND_TYPES.FOUND_CITY,
    payload: { unitId: settler ? settler.id : null, cityName: 'Sunspire Capital' }
  });
  checkInvariant('found_city_a1', foundRes && foundRes.ok, foundRes && foundRes.reason);

  // 2. Apply repeat-safe setup_multi_city_economy twice to verify zero double grants
  const setup1 = router.dispatchAsDevOperator({
    domain: COMMAND_DOMAINS.PRIVILEGED,
    type: PRIVILEGED_COMMAND_TYPES.APPLY_SCENARIO,
    payload: { presetId: 'setup_multi_city_economy', params: { resetControlledStocks: true } }
  });
  checkInvariant('scenario_setup_first', setup1 && setup1.ok, setup1 && setup1.reason);

  const cityA1Id = setup1.data.cityA1Id;
  const cityA2Id = setup1.data.cityA2Id;
  const cityB1Id = setup1.data.foreignCityB1Id;
  const playerAId = setup1.data.playerId;
  const playerBId = setup1.data.rivalPlayerId;
  const heroId = setup1.data.heroId;
  const allCityIds = [cityA1Id, cityA2Id, cityB1Id];

  const stocksAfterFirstSetup = _snapshotCities(simHost.state, allCityIds);
  const progABeforeRepeat = projectPlayerProgressionSummary(simHost.state, router.buildPlayerContext());

  const setup2 = router.dispatchAsDevOperator({
    domain: COMMAND_DOMAINS.PRIVILEGED,
    type: PRIVILEGED_COMMAND_TYPES.APPLY_SCENARIO,
    payload: { presetId: 'setup_multi_city_economy', params: {} }
  });
  checkInvariant('scenario_setup_repeat', setup2 && setup2.ok, setup2 && setup2.reason);

  const citiesBefore = _snapshotCities(simHost.state, allCityIds);
  const progAAfterRepeat = projectPlayerProgressionSummary(simHost.state, router.buildPlayerContext());

  checkInvariant(
    'repeat_setup_zero_double_grants',
    JSON.stringify(stocksAfterFirstSetup) === JSON.stringify(citiesBefore) &&
      progABeforeRepeat.data.researchPoints.rp_general === progAAfterRepeat.data.researchPoints.rp_general,
    'Repeat scenario application altered stockpiles or RP'
  );

  const playerACtx = router.buildPlayerContext();
  const playerBCtx = createTrustedExecutionContext({
    playerId: playerBId,
    role: ACTOR_ROLES.PLAYER,
    campaignId: simHost.state.world.campaignId,
    allowLocalSinglePlayerFallback: false
  });
  const startSimTimeMs = simHost.state.world.clock.simTimeMs || 0;

  // 3. Execute real local economic services in A1 and A2 independently (Equipment Market + Smeltery)
  const a1VaultCountBefore = (simHost.state.world.cities[cityA1Id].storage && simHost.state.world.cities[cityA1Id].storage.items.length) || 0;
  const a1BuyRes = router.dispatch({
    type: COMMAND_TYPES.MARKET_BUY_EQUIPMENT,
    scope: { cityId: cityA1Id },
    payload: { itemId: 'buy_wep_1' }
  }, playerACtx);
  actions.push({
    id: 'a1_market_buy_equipment',
    actor: playerAId,
    cityId: cityA1Id,
    ok: Boolean(a1BuyRes && a1BuyRes.ok),
    data: a1BuyRes && a1BuyRes.data ? { cityId: a1BuyRes.data.cityId, itemUid: a1BuyRes.data.item.uid, itemName: a1BuyRes.data.item.name, goldSpent: a1BuyRes.data.goldSpent } : null
  });
  checkInvariant(
    'a1_market_buy_equipment',
    a1BuyRes && a1BuyRes.ok && a1BuyRes.data.goldSpent === 115 && a1BuyRes.data.item.isSecured === true &&
      simHost.state.world.cities[cityA1Id].storage.items.length === a1VaultCountBefore + 1,
    a1BuyRes && a1BuyRes.reason
  );

  const a1SellRes = router.dispatch({
    type: COMMAND_TYPES.MARKET_LIQUIDATE_ITEM,
    scope: { cityId: cityA1Id },
    payload: { itemUid: 'relic_scen_a1_blade' }
  }, playerACtx);
  actions.push({
    id: 'a1_market_sell_equipment',
    actor: playerAId,
    cityId: cityA1Id,
    ok: Boolean(a1SellRes && a1SellRes.ok),
    data: a1SellRes && a1SellRes.data ? { cityId: a1SellRes.data.cityId, itemName: a1SellRes.data.item.name, payoutGold: a1SellRes.data.payoutGold } : null
  });
  // Uncommon base 55 * 1.05 (Market Lv2) = 58g
  checkInvariant('a1_market_sell_equipment', a1SellRes && a1SellRes.ok && a1SellRes.data.payoutGold === 58, a1SellRes && a1SellRes.reason);

  const afterA1Market = _snapshotCities(simHost.state, allCityIds);
  checkInvariant(
    'a1_market_local_only',
    afterA1Market[cityA1Id].stockpile.gold === citiesBefore[cityA1Id].stockpile.gold - 115 + 58 &&
      JSON.stringify(afterA1Market[cityA2Id].stockpile) === JSON.stringify(citiesBefore[cityA2Id].stockpile) &&
      JSON.stringify(afterA1Market[cityB1Id].stockpile) === JSON.stringify(citiesBefore[cityB1Id].stockpile),
    'A1 Market equipment commerce leaked into A2 or B1'
  );

  const a2SmeltRes = router.dispatch({
    type: COMMAND_TYPES.SMELT_INGOTS,
    scope: { cityId: cityA2Id },
    payload: { batches: 2 }
  }, playerACtx);
  actions.push({
    id: 'a2_smelt_ingots',
    actor: playerAId,
    cityId: cityA2Id,
    ok: Boolean(a2SmeltRes && a2SmeltRes.ok),
    data: a2SmeltRes && a2SmeltRes.data
  });
  // MC-D1.3: Smeltery is always scheduled (zero instant bypass); inputs charged once at start, ingots credited on completion.
  checkInvariant('a2_smelt_ingots', a2SmeltRes && a2SmeltRes.ok && a2SmeltRes.data && a2SmeltRes.data.queueItem && a2SmeltRes.data.queueItem.status === 'active', a2SmeltRes && a2SmeltRes.reason);

  const afterA2Smelt = _snapshotCities(simHost.state, allCityIds);
  checkInvariant(
    'a2_smelt_local_only',
    afterA2Smelt[cityA2Id].stockpile.ore === citiesBefore[cityA2Id].stockpile.ore - 10 &&
      afterA2Smelt[cityA2Id].stockpile.wood === citiesBefore[cityA2Id].stockpile.wood - 10 &&
      afterA2Smelt[cityA2Id].stockpile.ingots === citiesBefore[cityA2Id].stockpile.ingots &&
      JSON.stringify(afterA2Smelt[cityA1Id].stockpile) === JSON.stringify(afterA1Market[cityA1Id].stockpile),
    'A2 Smeltery leaked into A1'
  );

  // 4. Player-level Research & Hero Training queues (Player A active at A1, pending at A2; Player B independent at B1)
  const a1ResStart = router.dispatch({
    type: COMMAND_TYPES.START_RESEARCH,
    scope: { cityId: cityA1Id },
    payload: { researchItemId: 'GEN_SCHOLAR_001' }
  }, playerACtx);
  actions.push({ id: 'a_start_research_a1', actor: playerAId, cityId: cityA1Id, ok: Boolean(a1ResStart && a1ResStart.ok) });
  checkInvariant('a_start_research_a1', a1ResStart && a1ResStart.ok && a1ResStart.data.queuedAs === 'active', a1ResStart && a1ResStart.reason);
  queueTransitions.push({ player: playerAId, queue: 'research', event: 'started_active', itemId: 'GEN_SCHOLAR_001', fundingCityId: cityA1Id });

  const a2GoldBeforePending = simHost.state.world.cities[cityA2Id].stockpile.gold;
  const a2ResPend = router.dispatch({
    type: COMMAND_TYPES.START_RESEARCH,
    scope: { cityId: cityA2Id },
    payload: { researchItemId: 'ADV_SURVIVAL_001' }
  }, playerACtx);
  actions.push({ id: 'a_enqueue_research_a2', actor: playerAId, cityId: cityA2Id, ok: Boolean(a2ResPend && a2ResPend.ok) });
  checkInvariant(
    'a_enqueue_research_a2_no_pending_debit',
    a2ResPend && a2ResPend.ok && a2ResPend.data.queuedAs === 'pending' && simHost.state.world.cities[cityA2Id].stockpile.gold === a2GoldBeforePending,
    'Pending research should not debit A2 before start'
  );
  queueTransitions.push({ player: playerAId, queue: 'research', event: 'enqueued_pending', itemId: 'ADV_SURVIVAL_001', fundingCityId: cityA2Id });

  const a1TrainStart = router.dispatch({
    type: COMMAND_TYPES.START_HERO_TRAINING,
    scope: { cityId: cityA1Id },
    payload: { heroId: heroId, trainingDefinitionId: 'course_lore_weapon' }
  }, playerACtx);
  actions.push({ id: 'a_start_training_a1', actor: playerAId, cityId: cityA1Id, ok: Boolean(a1TrainStart && a1TrainStart.ok) });
  checkInvariant('a_start_training_a1', a1TrainStart && a1TrainStart.ok && a1TrainStart.data.queuedAs === 'active', a1TrainStart && a1TrainStart.reason);
  queueTransitions.push({ player: playerAId, queue: 'training', event: 'started_active', itemId: 'course_lore_weapon', fundingCityId: cityA1Id });

  // Rival Player B independent Market Equipment Purchase + independent Research queue
  const b1BuyRes = router.dispatch({
    type: COMMAND_TYPES.MARKET_BUY_EQUIPMENT,
    scope: { cityId: cityB1Id },
    payload: { itemId: 'buy_pick_1' }
  }, playerBCtx);
  actions.push({ id: 'b1_market_buy_equipment', actor: playerBId, cityId: cityB1Id, ok: Boolean(b1BuyRes && b1BuyRes.ok) });
  checkInvariant('b1_market_buy_equipment', b1BuyRes && b1BuyRes.ok && b1BuyRes.data.goldSpent === 65, b1BuyRes && b1BuyRes.reason);

  const b1ResStart = router.dispatch({
    type: COMMAND_TYPES.START_RESEARCH,
    scope: { cityId: cityB1Id },
    payload: { researchItemId: 'GEN_SCHOLAR_001' }
  }, playerBCtx);
  actions.push({ id: 'b_start_research_b1', actor: playerBId, cityId: cityB1Id, ok: Boolean(b1ResStart && b1ResStart.ok) });
  checkInvariant('b_start_research_b1_isolated', b1ResStart && b1ResStart.ok && b1ResStart.data.queuedAs === 'active', b1ResStart && b1ResStart.reason);
  queueTransitions.push({ player: playerBId, queue: 'research', event: 'started_active', itemId: 'GEN_SCHOLAR_001', fundingCityId: cityB1Id });

  // 5. Denied Actions (must fail closed with ZERO mutation!)
  const preDenySnapshot = _snapshotCities(simHost.state, allCityIds);

  const denyObsoleteResourceTrade = router.dispatch({
    type: COMMAND_TYPES.MARKET_TRADE,
    scope: { cityId: cityA1Id },
    payload: { resourceId: 'wood', side: 'sell' }
  }, playerACtx);
  deniedActions.push({ id: 'deny_obsolete_bulk_resource_trade', ok: Boolean(denyObsoleteResourceTrade && denyObsoleteResourceTrade.ok), reason: denyObsoleteResourceTrade && denyObsoleteResourceTrade.reason });
  checkInvariant('deny_obsolete_bulk_resource_trade', denyObsoleteResourceTrade && !denyObsoleteResourceTrade.ok, 'Expected bulk resource Market trade to be rejected');

  const denyMissingCity = router.dispatch({
    type: COMMAND_TYPES.MARKET_BUY_EQUIPMENT,
    payload: { itemId: 'buy_pick_1' }
  }, playerACtx);
  deniedActions.push({ id: 'deny_missing_city_id', ok: Boolean(denyMissingCity && denyMissingCity.ok), reason: denyMissingCity && denyMissingCity.reason });
  checkInvariant('deny_missing_city_id', denyMissingCity && !denyMissingCity.ok, 'Expected rejection when cityId omitted in multi-city mode');

  const denyForeignCity = router.dispatch({
    type: COMMAND_TYPES.MARKET_BUY_EQUIPMENT,
    scope: { cityId: cityB1Id },
    payload: { itemId: 'buy_pick_1' }
  }, playerACtx);
  deniedActions.push({ id: 'deny_foreign_city_purchase', ok: Boolean(denyForeignCity && denyForeignCity.ok), reason: denyForeignCity && denyForeignCity.reason });
  checkInvariant('deny_foreign_city_purchase', denyForeignCity && !denyForeignCity.ok, 'Expected rejection on foreign city purchase');

  const denyA2InsufficientGold = router.dispatch({
    type: COMMAND_TYPES.MARKET_BUY_EQUIPMENT,
    scope: { cityId: cityA2Id },
    payload: { itemId: 'buy_pick_1' }
  }, playerACtx);
  deniedActions.push({ id: 'deny_a2_insufficient_gold', ok: Boolean(denyA2InsufficientGold && denyA2InsufficientGold.ok), reason: denyA2InsufficientGold && denyA2InsufficientGold.reason });
  checkInvariant('deny_a2_insufficient_gold', denyA2InsufficientGold && !denyA2InsufficientGold.ok, 'Expected rejection on insufficient A2 local gold');

  // MC-D1.3: Out-of-bounds crafting quantity (> 60 at Smeltery Lv 1) rejected atomically with zero mutation
  const denyA2Insufficient = router.dispatch({
    type: COMMAND_TYPES.SMELT_INGOTS,
    scope: { cityId: cityA2Id },
    payload: { batches: 99 }
  }, playerACtx);
  deniedActions.push({ id: 'deny_a2_insufficient_atomic', ok: Boolean(denyA2Insufficient && denyA2Insufficient.ok), reason: denyA2Insufficient && denyA2Insufficient.reason });
  checkInvariant('deny_a2_insufficient_atomic', denyA2Insufficient && !denyA2Insufficient.ok, 'Expected rejection on out-of-bounds A2 smelting quantity');

  // Selecting A2 must NEVER grant hero access at A2
  router.dispatch({ type: COMMAND_TYPES.SELECT_CITY, scope: { cityId: cityA2Id }, payload: { cityId: cityA2Id } }, playerACtx);
  const denyHeroAbsentA2 = router.dispatch({
    type: COMMAND_TYPES.START_HERO_TRAINING,
    scope: { cityId: cityA2Id },
    payload: { heroId: heroId, trainingDefinitionId: 'course_martial_conditioning' }
  }, playerACtx);
  deniedActions.push({ id: 'deny_hero_not_at_a2', ok: Boolean(denyHeroAbsentA2 && denyHeroAbsentA2.ok), reason: denyHeroAbsentA2 && denyHeroAbsentA2.reason });
  checkInvariant('deny_hero_not_at_a2', denyHeroAbsentA2 && !denyHeroAbsentA2.ok, 'Expected rejection when hero is at A1 not A2');

  const denyMissingBlacksmithA2 = router.dispatch({
    type: COMMAND_TYPES.FORGE_EQUIPMENT,
    scope: { cityId: cityA2Id },
    payload: { slot: 'weapon' }
  }, playerACtx);
  deniedActions.push({ id: 'deny_missing_facility_a2', ok: Boolean(denyMissingBlacksmithA2 && denyMissingBlacksmithA2.ok), reason: denyMissingBlacksmithA2 && denyMissingBlacksmithA2.reason });
  checkInvariant('deny_missing_facility_a2', denyMissingBlacksmithA2 && !denyMissingBlacksmithA2.ok, 'Expected rejection when Blacksmith is missing in A2');

  const postDenySnapshot = _snapshotCities(simHost.state, allCityIds);
  checkInvariant(
    'denied_actions_zero_mutation',
    JSON.stringify(preDenySnapshot) === JSON.stringify(postDenySnapshot),
    'One or more denied actions mutated city stockpiles'
  );

  // 6. Deterministic clock progression (completes A1 & B1 active research + A1 training, promotes A2 pending research using A2 gold!)
  const a1GoldBeforeAdvance = simHost.state.world.cities[cityA1Id].stockpile.gold;
  const a2GoldBeforeAdvance = simHost.state.world.cities[cityA2Id].stockpile.gold;
  for (let elapsed = 0; elapsed < totalAdvanceMs; elapsed += stepMs) {
    const dt = Math.min(stepMs, totalAdvanceMs - elapsed);
    simHost.stepClock(dt);
  }

  const projA = projectPlayerProgressionSummary(simHost.state, playerACtx);
  const projB = projectPlayerProgressionSummary(simHost.state, playerBCtx);
  const ownedA = projectOwnedCitiesSummary(simHost.state, playerACtx);
  const ownedB = projectOwnedCitiesSummary(simHost.state, playerBCtx);

  checkInvariant('projection_a_ok', projA && projA.ok && ownedA && ownedA.ok, 'Player A projection failed');
  checkInvariant('projection_b_ok', projB && projB.ok && ownedB && ownedB.ok, 'Player B projection failed');
  checkInvariant(
    'player_a_research_completed_and_promoted_from_a2',
    projA.data.completedResearch.GEN_SCHOLAR_001 &&
      projA.data.completedResearch.GEN_SCHOLAR_001.currentLevel === 1 &&
      projA.data.researchQueue.activeItems.some(function(a) { return a.researchItemId === 'ADV_SURVIVAL_001' && a.fundingCityId === cityA2Id; }),
    'Expected GEN_SCHOLAR_001 completed and ADV_SURVIVAL_001 auto-promoted from bound A2'
  );
  queueTransitions.push({ player: playerAId, queue: 'research', event: 'completed_and_promoted', completed: 'GEN_SCHOLAR_001', promoted: 'ADV_SURVIVAL_001', fundingCityId: cityA2Id });

  const a1GoldDelta = simHost.state.world.cities[cityA1Id].stockpile.gold - a1GoldBeforeAdvance;
  const a2GoldDelta = simHost.state.world.cities[cityA2Id].stockpile.gold - a2GoldBeforeAdvance;
  checkInvariant(
    'a2_debited_on_promotion_not_a1',
    a1GoldDelta >= 0 && a2GoldDelta === a1GoldDelta - 30,
    'Expected A2 gold delta (' + a2GoldDelta + ') to equal A1 production delta (' + a1GoldDelta + ') minus 30 research cost'
  );

  checkInvariant(
    'player_b_research_independent_completion',
    projB.data.completedResearch.GEN_SCHOLAR_001 &&
      projB.data.completedResearch.GEN_SCHOLAR_001.currentLevel === 1 &&
      projB.data.researchQueue.activeItems.length === 0 &&
      projB.data.ownedCityIds.length === 1 &&
      projB.data.ownedCityIds[0] === cityB1Id,
    'Expected Player B independent completion and zero leakage of Player A queues/cities'
  );
  queueTransitions.push({ player: playerBId, queue: 'research', event: 'completed', completed: 'GEN_SCHOLAR_001', fundingCityId: cityB1Id });

  const citiesAfter = _snapshotCities(simHost.state, allCityIds);
  for (let i = 0; i < allCityIds.length; i++) {
    const cSnap = citiesAfter[allCityIds[i]];
    const rKeys = Object.keys(cSnap.stockpile);
    for (let j = 0; j < rKeys.length; j++) {
      const v = cSnap.stockpile[rKeys[j]];
      checkInvariant(
        'finite_non_negative_' + cSnap.id + '_' + rKeys[j],
        typeof v === 'number' && isFinite(v) && v >= 0,
        'Invalid resource value ' + v + ' in ' + cSnap.id + '.' + rKeys[j]
      );
    }
  }

  return {
    ok: invariantFailures.length === 0,
    seed: seed,
    startSimTimeMs: startSimTimeMs,
    endSimTimeMs: simHost.state.world.clock.simTimeMs || 0,
    players: {
      playerA: {
        id: playerAId,
        ownedCityIds: projA.data.ownedCityIds,
        researchPoints: projA.data.researchPoints,
        activeResearch: projA.data.researchQueue.activeItems,
        pendingResearch: projA.data.researchQueue.pendingItems,
        activeTraining: projA.data.trainingQueue.activeItems,
        completedResearch: projA.data.completedResearch
      },
      playerB: {
        id: playerBId,
        ownedCityIds: projB.data.ownedCityIds,
        researchPoints: projB.data.researchPoints,
        activeResearch: projB.data.researchQueue.activeItems,
        pendingResearch: projB.data.researchQueue.pendingItems,
        activeTraining: projB.data.trainingQueue.activeItems,
        completedResearch: projB.data.completedResearch
      }
    },
    citiesBefore: citiesBefore,
    citiesAfter: citiesAfter,
    actions: actions,
    deniedActions: deniedActions,
    queueTransitions: queueTransitions,
    invariantFailures: invariantFailures
  };
}

// =============================================================================
// REUSABLE SAME-RULES HEADLESS ECONOMIC RULES & SCHEDULING SCENARIO (MCF-02B)
// Covers WP-A scoped settings, WP-B capacity/demolition/involuntary loss,
// WP-C shared city crafting queue (partial/zero room, blocked head, reorder, reload),
// and WP-D persistent civic progression & sole-civic demolition protection.
// =============================================================================
export function runHeadlessEconomicRulesScenario(options) {
  const opts = options || {};
  const seed = typeof opts.seed === 'number' && isFinite(opts.seed) ? Math.floor(opts.seed) : 20261208;
  const initialNowMs = typeof opts.initialNowMs === 'number' && isFinite(opts.initialNowMs) ? opts.initialNowMs : 1700100000000;

  const storage = createMemoryStorage();
  const runtime = createHostRuntime({
    seed: seed,
    startWallMs: initialNowMs,
    storage: storage
  });
  const simHost = createWargameSimHost(null, { runtime: runtime });
  const router = createAppCommandRouter({ simHost: simHost, allowPrivilegedCommands: true });

  const actions = [];
  const deniedActions = [];
  const invariantFailures = [];

  function checkInvariant(name, condition, detail) {
    if (!condition) {
      invariantFailures.push({ name: name, detail: detail || 'failed' });
    }
    return Boolean(condition);
  }

  // 1. Boot campaign & apply repeat-safe setup_multi_city_economic_rules twice
  router.dispatchAsPlayer({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { worldName: 'MCF-02B Economic Rules Harness' } });
  const settler = (simHost.state.world.overworld.units || []).find(function(u) { return u && u.canFoundCity && u.alive; });
  router.dispatchAsPlayer({ type: COMMAND_TYPES.FOUND_CITY, payload: { unitId: settler ? settler.id : null, cityName: 'Oakhaven Bastion' } });

  const setup1 = router.dispatchAsDevOperator({
    domain: COMMAND_DOMAINS.PRIVILEGED,
    type: PRIVILEGED_COMMAND_TYPES.APPLY_SCENARIO,
    payload: { presetId: 'setup_multi_city_economic_rules', params: { resetControlledStocks: true, smelteryBatchDurationMs: 4000 } }
  });
  checkInvariant('mcf02b_setup_1', setup1 && setup1.ok, setup1 && setup1.reason);
  const cityA1Id = setup1.data.cityA1Id;
  const cityA2Id = setup1.data.cityA2Id;
  const siloPlot = setup1.data.siloPlotIndex;
  const playerACtx = router.buildPlayerContext();

  const a1Snap1 = JSON.stringify(_cloneStockpile(simHost.state.world.cities[cityA1Id]));
  const setup2 = router.dispatchAsDevOperator({
    domain: COMMAND_DOMAINS.PRIVILEGED,
    type: PRIVILEGED_COMMAND_TYPES.APPLY_SCENARIO,
    payload: { presetId: 'setup_multi_city_economic_rules', params: {} }
  });
  checkInvariant('mcf02b_setup_repeat_safe', setup2 && setup2.ok && JSON.stringify(_cloneStockpile(simHost.state.world.cities[cityA1Id])) === a1Snap1, 'Repeat setup mutated A1 stockpile');

  // 2. WP-B: Voluntary Silo demolition unconfirmed MUST reject with CONFIRMATION_REQUIRED & preview 120 Food loss
  const unconfDemo = router.dispatch({
    type: COMMAND_TYPES.DEMOLISH_BUILDING,
    scope: { cityId: cityA1Id },
    payload: { plotIndex: siloPlot }
  }, playerACtx);
  deniedActions.push({ id: 'unconfirmed_silo_demolish', ok: Boolean(unconfDemo && unconfDemo.ok) });
  checkInvariant(
    'silo_demolish_requires_confirmation',
    unconfDemo && !unconfDemo.ok && unconfDemo.data && unconfDemo.data.code === 'CONFIRMATION_REQUIRED' &&
      unconfDemo.data.preview && unconfDemo.data.preview.excessLosses && unconfDemo.data.preview.excessLosses.food === 120,
    'Expected CONFIRMATION_REQUIRED with food excess 120'
  );

  // Confirm Silo demolition with exact snapshot -> completes & discards exact excess above 200 cap
  const confDemo = router.dispatch({
    type: COMMAND_TYPES.DEMOLISH_BUILDING,
    scope: { cityId: cityA1Id },
    payload: { plotIndex: siloPlot, confirmDemolition: true, confirmedSnapshot: unconfDemo.data.preview.snapshot }
  }, playerACtx);
  actions.push({ id: 'confirm_silo_demolish', ok: Boolean(confDemo && confDemo.ok) });
  checkInvariant('silo_demolish_confirmed', confDemo && confDemo.ok, confDemo && confDemo.reason);
  const siloDemoDur = (confDemo && confDemo.data && confDemo.data.queueItem && confDemo.data.queueItem.durationMs) || 6000;
  simHost.stepClock(siloDemoDur + 500, { maxSteps: Math.max(500, Math.ceil(siloDemoDur / 5000) + 100) });
  checkInvariant(
    'silo_demolished_food_clamped',
    simHost.state.world.cities[cityA1Id].stockpile.food <= 200 && !simHost.state.world.cities[cityA1Id].buildings.silo,
    'Expected food <= 200 and silo removed after demolition'
  );

  // 3. WP-C: Shared city crafting queue — partial room (346/350 + 6 -> +4 credited, 2 discarded) & zero room (350/350 + 2 -> 0 credited, 2 discarded)
  const q1 = router.dispatch({
    type: COMMAND_TYPES.QUEUE_CRAFTING,
    scope: { cityId: cityA1Id },
    payload: { recipeId: 'smelt_ingots', batches: 3 }
  }, playerACtx);
  const q2 = router.dispatch({
    type: COMMAND_TYPES.QUEUE_CRAFTING,
    scope: { cityId: cityA1Id },
    payload: { recipeId: 'smelt_ingots', batches: 1 }
  }, playerACtx);
  actions.push({ id: 'queue_crafting_a1_b3', ok: Boolean(q1 && q1.ok) });
  actions.push({ id: 'queue_crafting_a1_b1', ok: Boolean(q2 && q2.ok) });
  checkInvariant('crafting_queued_no_pending_debit', q1 && q1.ok && q2 && q2.ok && q1.data.queueItem.status === 'active' && q2.data.queueItem.status === 'queued' && q2.data.queueItem.paid === false, 'Expected active q1 and unpaid pending q2');

  // Advance through q1 (3 * 4000 = 12000ms) + q2 (4000ms) -> 16500ms total
  simHost.stepClock(16500);
  const a1AfterCraft = simHost.state.world.cities[cityA1Id];
  const craftLogs = (a1AfterCraft.accountingLog || []).filter(function(e) { return e && e.reason === 'crafting_complete'; });
  checkInvariant(
    'crafting_partial_and_zero_room_accounted',
    a1AfterCraft.stockpile.ingots === 350 &&
      craftLogs.length >= 2 &&
      craftLogs[0].credited.ingots === 4 && craftLogs[0].discarded.ingots === 2 &&
      (craftLogs[1].credited.ingots || 0) === 0 && craftLogs[1].discarded.ingots === 2,
    'Expected partial (+4/-2) and zero-room (+0/-2) crafting accounting'
  );

  // 4. WP-D: Persistent civic identity, continuous operation during upgrade, cancel preserves level, sole civic demolish denied
  const mhPlotA1 = a1AfterCraft.plots.find(function(p) { return p && p.buildingId === 'meeting_hall'; });
  const civicIdBefore = mhPlotA1 ? mhPlotA1.instanceId : null;
  const denyCivicDemo = router.dispatch({
    type: COMMAND_TYPES.DEMOLISH_BUILDING,
    scope: { cityId: cityA1Id },
    payload: { plotIndex: mhPlotA1 ? mhPlotA1.plotIndex : 27, confirmDemolition: true }
  }, playerACtx);
  deniedActions.push({ id: 'deny_sole_civic_demolish', ok: Boolean(denyCivicDemo && denyCivicDemo.ok) });
  checkInvariant('sole_civic_demolish_denied', denyCivicDemo && !denyCivicDemo.ok, 'Expected sole meeting_hall demolition rejection');

  const upgCivic = router.dispatch({
    type: COMMAND_TYPES.QUEUE_BUILDING,
    scope: { cityId: cityA1Id },
    payload: { plotIndex: mhPlotA1.plotIndex, buildingId: 'meeting_hall' }
  }, playerACtx);
  actions.push({ id: 'upgrade_civic_a1', ok: Boolean(upgCivic && upgCivic.ok) });
  checkInvariant(
    'civic_operational_during_upgrade',
    upgCivic && upgCivic.ok && mhPlotA1.level === 1 && mhPlotA1.instanceId === civicIdBefore && a1AfterCraft.buildings.meeting_hall === 1,
    'Expected completed civic level 1 and instanceId preserved while upgrading'
  );

  const civicDur = (upgCivic && upgCivic.data && upgCivic.data.queueItem && upgCivic.data.queueItem.durationMs) || 30000;
  simHost.stepClock(civicDur + 500, { maxSteps: Math.max(500, Math.ceil(civicDur / 5000) + 100) });
  checkInvariant(
    'civic_completed_atomic_same_id',
    mhPlotA1.level === 2 && mhPlotA1.instanceId === civicIdBefore && a1AfterCraft.buildings.meeting_hall === 2 && a1AfterCraft.level === 2,
    'Expected atomic civic level 2 with unchanged instanceId'
  );

  // 5. WP-A: Scoped setting override on A2 only (passive production disabled on A2 while A1 remains enabled)
  const setPassiveA2 = router.dispatchAsDevOperator({
    domain: COMMAND_DOMAINS.PRIVILEGED,
    type: PRIVILEGED_COMMAND_TYPES.SET_SCOPED_SETTING,
    payload: { key: 'city_passive_production_enabled', scopeType: 'city', scopeId: cityA2Id, value: false }
  });
  checkInvariant('scoped_setting_a2_passive_false', setPassiveA2 && setPassiveA2.ok, setPassiveA2 && setPassiveA2.reason);
  const a1WoodPre = simHost.state.world.cities[cityA1Id].stockpile.wood;
  const a2WoodPre = simHost.state.world.cities[cityA2Id].stockpile.wood;
  simHost.stepClock(900000, { maxSteps: 600 }); // 15m -> A1 yields whole wood units under 5/hr subsistence while A2 stays fixed
  checkInvariant(
    'scoped_setting_isolated_to_a2',
    simHost.state.world.cities[cityA1Id].stockpile.wood > a1WoodPre &&
      simHost.state.world.cities[cityA2Id].stockpile.wood === a2WoodPre,
    'Expected A1 passive wood to grow while A2 stayed fixed (false !== absent)'
  );

  return {
    ok: invariantFailures.length === 0,
    codeVersion: 'MCF-02B',
    configVersion: 'MC-D1.2',
    seed: seed,
    endSimTimeMs: simHost.state.world.clock.simTimeMs || 0,
    cities: _snapshotCities(simHost.state, [cityA1Id, cityA2Id]),
    civicInstanceId: civicIdBefore,
    a1AccountingEntries: (simHost.state.world.cities[cityA1Id].accountingLog || []).length,
    actions: actions,
    deniedActions: deniedActions,
    invariantFailures: invariantFailures
  };
}
