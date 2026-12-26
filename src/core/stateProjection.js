// Read-Only Allowlisted State Projection Boundary (AT-F02.2 — AT-F03 & AT-F04 Foundation)
// Produces fresh, JSON-serializable, visibility-filtered snapshots for renderers and remote queries.
// INVARIANTS:
//  - Zero live mutable object references (nested arrays/objects cloned cleanly)
//  - Zero UI internals (_dirty, _dev*), trustedContext, audit logs, or secrets
//  - Strict 3-tier visibility: unexplored vs explored (static terrain/discovered POI) vs currently visible (live actors/hostiles)
//  - Never exposes live enemy/hostile positions, hidden traps, or undiscovered POIs on merely explored tiles
//  - Fails closed on unauthorized city/dungeon/campaign/remote queries

import { COMMAND_ERROR_CODES } from './commandContract.js';
import { CITY_VISION_RADIUS } from '../wargame/constants.js';
import { APP_CONTEXTS } from './appContext.js';
import { getHexDistance } from '../wargame/engine/hexSpatial.js';
import {
  resolveAuthoritativeCity,
  getOwnedCities,
  getSelectedOwnedCity,
  computeCityStorageCaps,
  computeEmpireAggregateStockpile,
  getPlayerConstructionQueue,
  getPlayerConstructionQueueConfig
} from '../wargame/engine/state.js';
import { getCityPrimaryCivicPlot, getCityCompletedCivicLevel, detectLegacyOverCapacity } from '../wargame/engine/economicRules.js';
import { computeCityEconomyRates } from '../wargame/engine/queues.js';
import { getCityTroopCapacityUsage, TROOP_LOCATION_TYPES } from '../wargame/data/troops.js';
import { listPlayerAcceleratorStacks, ensurePlayerInventoryState } from '../wargame/data/accelerators.js';
import { ensureDungeonFloorHydrated } from '../engine/state.js';
import { hasLineOfSight } from '../engine/combat.js';
import { TILE_FLOOR, TILE_TRAP_HIDDEN } from '../constants.js';
import { isPracticeSession } from '../engine/practiceHall.js';
import { resolveCityBuildingVisualId } from '../ui/shared/assetRegistry.js';
import { getPlayerResearchQueue, getPlayerTrainingQueue } from '../progression/progressionState.js';
import { OWNER_TYPES, DEFAULT_CURRENCY_DEFINITIONS, getCurrencyBalance } from '../progression/currencyService.js';
import { getConfigValue } from '../progression/configRegistry.js';
import { getCanonicalPlayerId } from './canonicalIdentity.js';

function _spFail(code, reason) {
  return { ok: false, code: code, reason: reason, data: null };
}

function _spValidateQueryContext(trustedContext, world) {
  if (!trustedContext || typeof trustedContext !== 'object' || !trustedContext.actor || !trustedContext.actor.playerId) {
    return { ok: false, code: COMMAND_ERROR_CODES.MISSING_TRUSTED_CONTEXT, reason: 'Projection query requires trusted execution context with actor.playerId.' };
  }
  const actorId = trustedContext.actor.playerId;
  if (trustedContext.remoteHost === true) {
    if (typeof trustedContext.accountId !== 'string' || !trustedContext.accountId.trim()) {
      return { ok: false, code: COMMAND_ERROR_CODES.MISSING_TRUSTED_CONTEXT, reason: 'Remote projection query requires trusted accountId.' };
    }
    if (typeof trustedContext.campaignId !== 'string' || !trustedContext.campaignId.trim()) {
      return { ok: false, code: COMMAND_ERROR_CODES.MISSING_TRUSTED_CONTEXT, reason: 'Remote projection query requires trusted campaignId.' };
    }
    if (!Array.isArray(trustedContext.memberships) || trustedContext.memberships.indexOf(actorId) === -1) {
      return { ok: false, code: COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH, reason: 'Remote actor "' + actorId + '" lacks verified campaign membership.' };
    }
    if (world && (!world.campaignId || trustedContext.campaignId !== world.campaignId)) {
      return { ok: false, code: COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH, reason: 'Trusted campaignId does not match active world campaign.' };
    }
  }
  return { ok: true, actorId: actorId };
}

function _spBuildOverworldCurrentVisibilitySet(world, actorId) {
  const visSet = {};
  if (!world || !world.overworld) return visSet;
  const ow = world.overworld;
  const w = ow.width || (Array.isArray(ow.tiles) && ow.tiles[0] ? ow.tiles[0].length : 0);
  const h = ow.height || (Array.isArray(ow.tiles) ? ow.tiles.length : 0);

  function markRadius(cx, cy, rad) {
    const r = Math.max(0, Math.floor(rad || 0));
    const minY = Math.max(0, cy - r);
    const maxY = Math.min(h - 1, cy + r);
    const minX = Math.max(0, cx - r);
    const maxX = Math.min(w - 1, cx + r);
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        if (getHexDistance(cx, cy, x, y) <= r) {
          visSet[x + ',' + y] = true;
        }
      }
    }
  }

  const units = Array.isArray(ow.units) ? ow.units : [];
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (!u || !u.alive) continue;
    const uOwner = u.ownerPlayerId || u.ownerId || null;
    if (uOwner !== actorId) continue;
    markRadius(u.x, u.y, u.visionRadius || u.vision || 5);
  }

  const cities = world.cities || {};
  const cityIds = Object.keys(cities);
  for (let i = 0; i < cityIds.length; i++) {
    const c = cities[cityIds[i]];
    if (!c) continue;
    const cOwner = c.ownerPlayerId || c.ownerId || null;
    if (cOwner !== actorId) continue;
    markRadius(c.x, c.y, CITY_VISION_RADIUS);
  }

  return visSet;
}

export function projectOverworldView(simHostState, trustedContext) {
  const world = simHostState && simHostState.world ? simHostState.world : null;
  const ctxCheck = _spValidateQueryContext(trustedContext, world);
  if (!ctxCheck.ok) return _spFail(ctxCheck.code, ctxCheck.reason);
  if (!world || !world.overworld) {
    return _spFail(COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'No active overworld state available.');
  }

  // Binding Correction C: Current overworld `explored` grid is global (non-per-player).
  // Fail closed on remote hosts rather than leaking global explored fog across players.
  if (trustedContext.remoteHost === true) {
    return _spFail(
      COMMAND_ERROR_CODES.PRECONDITION_FAILED,
      'Remote overworld projection denied: per-player fog-of-war storage is required before remote exposure (AT-F04).'
    );
  }

  const actorId = ctxCheck.actorId;
  const ow = world.overworld;
  const width = ow.width || (Array.isArray(ow.tiles) && ow.tiles[0] ? ow.tiles[0].length : 0);
  const height = ow.height || (Array.isArray(ow.tiles) ? ow.tiles.length : 0);
  const currentVis = _spBuildOverworldCurrentVisibilitySet(world, actorId);

  const tilesOut = [];
  for (let y = 0; y < height; y++) {
    const row = [];
    const expRow = (ow.explored && ow.explored[y]) ? ow.explored[y] : [];
    const tRow = (ow.tiles && ow.tiles[y]) ? ow.tiles[y] : [];
    for (let x = 0; x < width; x++) {
      const isVis = Boolean(currentVis[x + ',' + y]);
      const isExp = isVis || Boolean(expRow[x]);
      row.push({
        x: x,
        y: y,
        visibility: isVis ? 'visible' : (isExp ? 'explored' : 'unexplored'),
        terrainId: isExp ? (tRow[x] !== undefined ? tRow[x] : null) : null
      });
    }
    tilesOut.push(row);
  }

  // Static discovered POIs only (never undiscovered POIs)
  const poisOut = [];
  const pois = Array.isArray(ow.pois) ? ow.pois : [];
  for (let i = 0; i < pois.length; i++) {
    const p = pois[i];
    if (!p || !p.discovered) continue;
    const isVis = Boolean(currentVis[p.x + ',' + p.y]);
    const isExp = isVis || Boolean(ow.explored && ow.explored[p.y] && ow.explored[p.y][p.x]);
    if (!isExp) continue;
    poisOut.push({
      id: p.id,
      type: p.type,
      name: p.name || p.id,
      x: p.x,
      y: p.y,
      visibility: isVis ? 'visible' : 'explored',
      dungeonId: p.dungeonId || null,
      profileId: p.profileId || null
    });
  }

  // Cities: full summary for owned cities; strictly public static exterior for non-owned explored/visible cities
  const citiesOut = [];
  const cityKeys = Object.keys(world.cities || {});
  for (let i = 0; i < cityKeys.length; i++) {
    const c = world.cities[cityKeys[i]];
    if (!c) continue;
    const cOwner = c.ownerPlayerId || c.ownerId || null;
    const isOwned = cOwner === actorId;
    const isVis = Boolean(currentVis[c.x + ',' + c.y]);
    const isExp = isVis || Boolean(ow.explored && ow.explored[c.y] && ow.explored[c.y][c.x]);
    if (!isOwned && !isExp) continue;
    const entry = {
      id: c.id,
      name: c.name,
      x: c.x,
      y: c.y,
      level: c.level || 1,
      ownerPlayerId: cOwner,
      isOwned: isOwned,
      visibility: isVis ? 'visible' : 'explored'
    };
    if (isOwned) {
      entry.stockpile = JSON.parse(JSON.stringify(c.stockpile || {}));
      entry.buildQueueCount = Array.isArray(c.buildQueue) ? c.buildQueue.length : 0;
    }
    citiesOut.push(entry);
  }

  // Friendly & rival units: own units always visible; non-owned units ONLY if on currently visible tile (never private cargo)
  const unitsOut = [];
  const units = Array.isArray(ow.units) ? ow.units : [];
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (!u || !u.alive) continue;
    const uOwner = u.ownerPlayerId || u.ownerId || null;
    const isOwned = uOwner === actorId;
    const isVis = Boolean(currentVis[u.x + ',' + u.y]);
    if (!isOwned && !isVis) continue;
    const uEntry = {
      id: u.id,
      unitType: u.unitType || u.type || 'unit',
      name: u.name || u.id,
      x: u.x,
      y: u.y,
      status: u.status || 'idle',
      ownerPlayerId: uOwner,
      isOwned: isOwned,
      heroClassId: u.heroClassId || null
    };
    if (isOwned) {
      uEntry.leaderHeroId = u.leaderHeroId || null;
      uEntry.canEnterDungeon = Boolean(u.canEnterDungeon);
      uEntry.hp = typeof u.hp === 'number' ? u.hp : null;
      uEntry.maxHp = typeof u.maxHp === 'number' ? u.maxHp : null;
    }
    unitsOut.push(uEntry);
  }

  // Live hostiles & military targets: STRICTLY currently visible tiles only (never leaked on merely explored tiles!)
  const hostilesOut = [];
  const hostiles = Array.isArray(ow.hostiles) ? ow.hostiles : [];
  for (let i = 0; i < hostiles.length; i++) {
    const h = hostiles[i];
    if (!h || h.alive === false || h.defeated) continue;
    if (!currentVis[h.x + ',' + h.y]) continue;
    hostilesOut.push({
      id: h.id,
      name: h.name || h.id,
      archetypeId: h.archetypeId || null,
      x: h.x,
      y: h.y,
      power: typeof h.power === 'number' ? h.power : null
    });
  }

  const militaryTargetsOut = [];
  const mTargets = Array.isArray(ow.militaryTargets) ? ow.militaryTargets : [];
  for (let i = 0; i < mTargets.length; i++) {
    const mt = mTargets[i];
    if (!mt || mt.status === 'cleared') continue;
    if (!currentVis[mt.x + ',' + mt.y]) continue;
    militaryTargetsOut.push({
      id: mt.id,
      name: mt.name || mt.id,
      archetypeId: mt.archetypeId || null,
      x: mt.x,
      y: mt.y,
      status: mt.status || 'active',
      enemyPower: typeof mt.enemyPower === 'number' ? mt.enemyPower : null
    });
  }

  return {
    ok: true,
    code: COMMAND_ERROR_CODES.OK,
    data: {
      campaignId: world.campaignId || null,
      actorPlayerId: actorId,
      simTimeMs: (world.clock && world.clock.simTimeMs) || 0,
      width: width,
      height: height,
      selectedUnitId: ow.selectedUnitId || null,
      tiles: tilesOut,
      pois: poisOut,
      cities: citiesOut,
      units: unitsOut,
      hostiles: hostilesOut,
      militaryTargets: militaryTargetsOut
    }
  };
}

export function projectCityView(simHostState, cityId, trustedContext) {
  const world = simHostState && simHostState.world ? simHostState.world : null;
  const ctxCheck = _spValidateQueryContext(trustedContext, world);
  if (!ctxCheck.ok) return _spFail(ctxCheck.code, ctxCheck.reason);
  if (!world) {
    return _spFail(COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'No active campaign world.');
  }

  const resolved = resolveAuthoritativeCity(simHostState, cityId, ctxCheck.actorId, {
    remoteHost: Boolean(trustedContext.remoteHost),
    allowLocalPrimaryFallback: !trustedContext.remoteHost
  });
  if (!resolved.ok) {
    return _spFail(resolved.code, resolved.reason);
  }

  const c = resolved.city;
  const simNow = (world.clock && world.clock.simTimeMs) || 0;
  const queueByPlot = {};
  const canonicalPlayerQueue = getPlayerConstructionQueue(simHostState, c.ownerPlayerId || c.ownerId || ctxCheck.actorId);
  const rawQueue = canonicalPlayerQueue.length > 0
    ? canonicalPlayerQueue.filter(function(q) { return q && q.cityId === c.id; })
    : (Array.isArray(c.buildQueue) ? c.buildQueue : []);
  for (let qi = 0; qi < rawQueue.length; qi++) {
    const rq = rawQueue[qi];
    if (rq && typeof rq.plotIndex === 'number') {
      queueByPlot[rq.plotIndex] = rq;
    }
  }
  const plotsOut = (Array.isArray(c.plots) ? c.plots : []).map(function(pl, idx) {
    const pIdx = typeof pl.plotIndex === 'number' ? pl.plotIndex : idx;
    const qEntry = queueByPlot[pIdx] || null;
    let stateStr = 'empty';
    if (pl.underConstruction) stateStr = 'under_construction';
    else if (pl.demolishing) stateStr = 'demolishing';
    else if (pl.relocating) stateStr = 'relocating';
    else if (pl.buildingId) stateStr = 'built';
    let progressRatio = stateStr === 'built' ? 1 : 0;
    if (qEntry && stateStr === 'under_construction') {
      const isPendingOrBlocked = (qEntry.status === 'queued' || qEntry.status === 'blocked');
      const totalDur = Math.max(1, Number(qEntry.durationMs || qEntry.totalDurationMs || 1));
      const dueMs = typeof qEntry.dueSimTimeMs === 'number'
        ? qEntry.dueSimTimeMs
        : (typeof qEntry.completesAtSimMs === 'number' ? qEntry.completesAtSimMs : null);
      if (isPendingOrBlocked || dueMs === null) {
        progressRatio = 0;
      } else {
        const rem = Math.max(0, dueMs - simNow);
        progressRatio = Math.max(0, Math.min(1, 1 - (rem / totalDur)));
      }
    }
    const visualLevel = (stateStr === 'under_construction' && qEntry && qEntry.targetLevel)
      ? Math.max(1, (qEntry.targetLevel || 1) - 1)
      : (pl.level || 1);
    return {
      plotIndex: pIdx,
      x: pIdx % 8,
      y: Math.floor(pIdx / 8),
      buildingId: pl.buildingId || null,
      instanceId: pl.instanceId || null,
      visualId: pl.buildingId ? resolveCityBuildingVisualId(pl.buildingId, visualLevel) : null,
      footprint: { w: 1, h: 1 },
      level: pl.level || 0,
      upgradingToLevel: pl.upgradingToLevel || null,
      demolishingAwaitingConfirm: Boolean(pl.demolishingAwaitingConfirm),
      state: stateStr,
      queueStatus: (stateStr === 'under_construction' || stateStr === 'demolishing' || stateStr === 'relocating') && qEntry ? (qEntry.status || 'queued') : null,
      progressRatio: progressRatio
    };
  });

  const queueOut = rawQueue.map(function(q) {
    const dueMs = typeof q.dueSimTimeMs === 'number'
      ? q.dueSimTimeMs
      : (typeof q.completesAtSimMs === 'number' ? q.completesAtSimMs : null);
    const remaining = dueMs !== null
      ? Math.max(0, dueMs - simNow)
      : (typeof q.remainingMs === 'number' ? Math.max(0, q.remainingMs) : 0);
    return {
      queueItemId: q.queueItemId || null,
      cityId: q.cityId || c.id,
      cityName: q.cityName || c.name,
      buildingId: q.buildingId || null,
      buildingName: q.buildingName || null,
      type: q.type || 'build',
      plotIndex: typeof q.plotIndex === 'number' ? q.plotIndex : null,
      targetLevel: q.targetLevel || 1,
      status: q.status || 'queued',
      blockedReason: q.blockedReason || null,
      paid: Boolean(q.paid),
      totalDurationMs: Math.max(0, Number(q.durationMs || q.totalDurationMs || 0)),
      dueSimTimeMs: dueMs,
      remainingMs: remaining
    };
  });

  const moveSrc = (!trustedContext.remoteHost && simHostState && typeof simHostState._moveSourcePlotIndex === 'number')
    ? simHostState._moveSourcePlotIndex
    : null;

  const civicPlot = getCityPrimaryCivicPlot(c);
  const craftingQueueOut = (Array.isArray(c.craftingQueue) ? c.craftingQueue : []).map(function(cq) {
    const dueMs = typeof cq.dueSimTimeMs === 'number' ? cq.dueSimTimeMs : null;
    return {
      queueItemId: cq.queueItemId || null,
      cityId: cq.cityId || c.id,
      recipeId: cq.recipeId || null,
      recipeName: cq.recipeName || cq.recipeId || null,
      facilityId: cq.facilityId || null,
      batches: cq.batches || 1,
      status: cq.status || 'queued',
      blockedCode: cq.blockedCode || null,
      blockedReason: cq.blockedReason || null,
      paid: Boolean(cq.paid),
      remainingMs: dueMs !== null ? Math.max(0, dueMs - simNow) : 0
    };
  });
  const recentAccounting = Array.isArray(c.accountingLog)
    ? JSON.parse(JSON.stringify(c.accountingLog.slice(-10)))
    : [];

  const recruitmentQueueOut = (Array.isArray(c.recruitmentQueue) ? c.recruitmentQueue : []).map(function(rq) {
    const dueMs = typeof rq.dueSimTimeMs === 'number' ? rq.dueSimTimeMs : null;
    const isAct = rq.status === 'training';
    const totalDur = Math.max(1, Number(rq.lockedDurationMs || rq.durationMs || 14400000));
    const remMs = (isAct && dueMs !== null) ? Math.max(0, dueMs - simNow) : totalDur;
    return {
      queueItemId: rq.queueItemId || null,
      itemKind: rq.itemKind || null,
      unitType: rq.unitType || null,
      expansionRole: rq.expansionRole || null,
      cityId: rq.cityId || c.id,
      ownerPlayerId: rq.ownerPlayerId || c.ownerPlayerId || null,
      unitName: rq.unitName || rq.heroName || null,
      classId: rq.classId || null,
      status: rq.status || 'queued',
      blockedReason: rq.blockedReason || null,
      paid: Boolean(rq.paid),
      populationConsumed: Number(rq.populationConsumed || 0),
      lockedCost: rq.lockedCost ? JSON.parse(JSON.stringify(rq.lockedCost)) : null,
      lockedDurationMs: totalDur,
      durationMs: totalDur,
      startSimTimeMs: typeof rq.startSimTimeMs === 'number' ? rq.startSimTimeMs : null,
      dueSimTimeMs: dueMs,
      remainingMs: remMs,
      jobId: rq.jobId || null
    };
  });

  const econRates = computeCityEconomyRates(simHostState, c);
  const liveOverCap = detectLegacyOverCapacity(c);
  const popOut = c.population
    ? {
        current: typeof c.population.current === 'number' ? c.population.current : 5,
        max: econRates.maxPop,
        growthProgress: typeof c.population.growthProgress === 'number' ? c.population.growthProgress : 0,
        starving: Boolean(c.population.starving),
        starveTicks: typeof c.population.starveTicks === 'number' ? c.population.starveTicks : 0
      }
    : { current: 5, max: econRates.maxPop, growthProgress: 0, starving: false, starveTicks: 0 };

  const troopQueueOut = (Array.isArray(c.troopTrainingQueue) ? c.troopTrainingQueue : []).map(function(tq) {
    const dueMs = typeof tq.dueSimTimeMs === 'number' ? tq.dueSimTimeMs : null;
    const isAct = tq.status === 'training' || tq.status === 'upgrading';
    const qty = Math.max(1, Math.floor(Number(tq.quantity || 1)));
    const totalDur = Math.max(1, Number(tq.totalDurationMs || ((tq.durationMsPerUnit || 8000) * qty)));
    const remMs = (isAct && dueMs !== null) ? Math.max(0, dueMs - simNow) : totalDur;
    const progRatio = isAct ? Math.max(0, Math.min(1, 1 - (remMs / totalDur))) : 0;
    return {
      queueItemId: tq.queueItemId || null,
      cityId: tq.cityId || c.id,
      jobKind: tq.jobKind || 'recruit',
      troopDefId: tq.troopDefId || null,
      troopName: tq.troopName || tq.troopDefId || null,
      level: tq.level || null,
      fromLevel: tq.fromLevel || null,
      toLevel: tq.toLevel || null,
      quantity: qty,
      completedCount: Number(tq.completedCount || 0),
      status: tq.status || 'queued',
      blockedReason: tq.blockedReason || null,
      totalDurationMs: totalDur,
      dueSimTimeMs: dueMs,
      remainingMs: remMs,
      progressRatio: progRatio,
      canAccelerate: isAct
    };
  });
  const garrisonGroupsOut = (Array.isArray(world.troopGroups) ? world.troopGroups : [])
    .filter(function(g) {
      return g && g.locationType === TROOP_LOCATION_TYPES.BARRACKS && g.locationId === c.id && (g.count || 0) > 0;
    })
    .map(function(g) {
      return {
        id: g.id,
        troopDefId: g.troopDefId,
        level: g.level || 1,
        count: g.count || 0
      };
    });
  const troopCapOut = getCityTroopCapacityUsage(world, c);

  return {
    ok: true,
    code: COMMAND_ERROR_CODES.OK,
    data: {
      campaignId: world.campaignId || null,
      actorPlayerId: ctxCheck.actorId,
      simTimeMs: simNow,
      city: {
        id: c.id,
        name: c.name,
        ownerPlayerId: c.ownerPlayerId || c.ownerId || null,
        x: c.x,
        y: c.y,
        level: c.level || 1,
        civicInstanceId: civicPlot ? (civicPlot.instanceId || null) : null,
        civicCompletedLevel: getCityCompletedCivicLevel(c),
        selectedPlotIndex: typeof c.selectedPlotIndex === 'number' ? c.selectedPlotIndex : null,
        moveSourcePlotIndex: moveSrc,
        stockpile: JSON.parse(JSON.stringify(c.stockpile || {})),
        storageCaps: JSON.parse(JSON.stringify(computeCityStorageCaps(c))),
        population: popOut,
        hourlyRates: JSON.parse(JSON.stringify(econRates.hourlyRates)),
        hourlySustenance: JSON.parse(JSON.stringify(econRates.hourlySustenance)),
        overCapacity: liveOverCap,
        storage: JSON.parse(JSON.stringify(c.storage || { id: 'city_storage_' + c.id, name: c.name + ' Vault Storage', capacity: 200, items: [] })),
        provisions: JSON.parse(JSON.stringify(c.provisions || { potions: 0, recalls: 0 })),
        gems: JSON.parse(JSON.stringify(c.gems || { ruby: 0, emerald: 0, sapphire: 0, topaz: 0, void_diamond: 0 })),
        plots: plotsOut,
        buildQueue: queueOut,
        craftingQueue: craftingQueueOut,
        recruitmentQueue: recruitmentQueueOut,
        troopTrainingQueue: troopQueueOut,
        troopGroups: garrisonGroupsOut,
        troopCapacity: troopCapOut,
        accountingLog: recentAccounting,
        legacyOverCapacityReport: c._legacyOverCapacityReport ? JSON.parse(JSON.stringify(c._legacyOverCapacityReport)) : null
      }
    }
  };
}

export function projectPlayerInventory(simHostState, trustedContext) {
  const world = simHostState && simHostState.world ? simHostState.world : null;
  const ctxCheck = _spValidateQueryContext(trustedContext, world);
  if (!ctxCheck.ok) return _spFail(ctxCheck.code, ctxCheck.reason);
  if (!world) {
    return _spFail(COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'No active campaign world.');
  }
  const player = ensurePlayerInventoryState(world);
  return {
    ok: true,
    code: COMMAND_ERROR_CODES.OK,
    data: {
      campaignId: world.campaignId || null,
      actorPlayerId: ctxCheck.actorId,
      accelerators: listPlayerAcceleratorStacks(world),
      entitlements: JSON.parse(JSON.stringify(player ? (player.entitlements || {}) : {}))
    }
  };
}

/**
 * Read-only owned-cities & player construction queue projection (MCF-01 Rev2 §4.1).
 * - Projects ONLY cities owned by `trustedContext.actor.playerId` (zero foreign private data).
 * - Empire aggregate stockpile is strictly read-only (`spendable: false`).
 * - Returns fresh deep-cloned JSON-serializable objects with zero live state references.
 */
export function projectOwnedCitiesSummary(simHostState, trustedContext) {
  const world = simHostState && simHostState.world ? simHostState.world : null;
  const ctxCheck = _spValidateQueryContext(trustedContext, world);
  if (!ctxCheck.ok) return _spFail(ctxCheck.code, ctxCheck.reason);
  if (!world) {
    return _spFail(COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'No active campaign world.');
  }

  const actorId = ctxCheck.actorId;
  const simNow = (world.clock && world.clock.simTimeMs) || 0;
  const owned = getOwnedCities(simHostState, actorId, { remoteHost: Boolean(trustedContext.remoteHost) });
  const selectedOwned = owned.find(function(c) { return c.id === world.activeCityId; }) || owned[0] || null;

  const citiesOut = owned.map(function(c) {
    return {
      id: c.id,
      name: c.name,
      ownerPlayerId: c.ownerPlayerId || c.ownerId || actorId,
      x: c.x,
      y: c.y,
      level: c.level || 1,
      stockpile: JSON.parse(JSON.stringify(c.stockpile || {})),
      storageCaps: JSON.parse(JSON.stringify(computeCityStorageCaps(c))),
      recruitmentQueue: (Array.isArray(c.recruitmentQueue) ? c.recruitmentQueue : []).map(function(rq) {
        return {
          queueItemId: rq.queueItemId || null,
          itemKind: rq.itemKind || null,
          unitType: rq.unitType || null,
          expansionRole: rq.expansionRole || null,
          cityId: rq.cityId || c.id,
          status: rq.status || 'queued'
        };
      })
    };
  });

  const qCfg = getPlayerConstructionQueueConfig(simHostState, actorId);
  const rawPlayerQueue = getPlayerConstructionQueue(simHostState, actorId);
  const playerQueueOut = rawPlayerQueue.map(function(q, idx) {
    const dueMs = typeof q.dueSimTimeMs === 'number' ? q.dueSimTimeMs : null;
    const rem = dueMs !== null ? Math.max(0, dueMs - simNow) : 0;
    const isActive = (q.status === 'building' || q.status === 'demolishing' || q.status === 'moving');
    const cRef = (world.cities && q.cityId) ? world.cities[q.cityId] : null;
    return {
      index: idx,
      queueItemId: q.queueItemId || null,
      ownerPlayerId: q.ownerPlayerId || actorId,
      cityId: q.cityId || null,
      cityName: (cRef && cRef.name) || q.cityName || q.cityId || 'Unknown City',
      buildingId: q.buildingId || null,
      buildingName: q.buildingName || q.buildingId || 'Unknown',
      type: q.type || 'build',
      plotIndex: typeof q.plotIndex === 'number' ? q.plotIndex : null,
      targetLevel: q.targetLevel || 1,
      status: q.status || 'queued',
      blockedReason: q.blockedReason || null,
      paid: Boolean(q.paid),
      grandfathered: Boolean(q.grandfathered),
      totalDurationMs: Math.max(0, Number(q.durationMs || q.totalDurationMs || 0)),
      dueSimTimeMs: dueMs,
      remainingMs: rem,
      canReorder: !isActive,
      canCancel: q.type !== 'cleanup',
      canAccelerate: (q.status === 'building' || q.status === 'active') && (!q.type || q.type === 'build' || q.type === 'upgrade')
    };
  });

  return {
    ok: true,
    code: COMMAND_ERROR_CODES.OK,
    data: {
      campaignId: world.campaignId || null,
      actorPlayerId: actorId,
      simTimeMs: simNow,
      selectedCityId: selectedOwned ? selectedOwned.id : null,
      ownedCities: citiesOut,
      empireAggregateStockpile: {
        spendable: false,
        totals: JSON.parse(JSON.stringify(computeEmpireAggregateStockpile(simHostState, actorId)))
      },
      constructionQueueConfig: {
        maxConcurrency: qCfg.maxConcurrency,
        maxQueueSlots: qCfg.maxQueueSlots
      },
      playerConstructionQueue: playerQueueOut
    }
  };
}

export function projectDungeonView(dungeonState, appContext, trustedContext) {
  const sessionWorld = (dungeonState && dungeonState.wargameSession && dungeonState.wargameSession.campaignId)
    ? { campaignId: dungeonState.wargameSession.campaignId }
    : null;
  const ctxCheck = _spValidateQueryContext(trustedContext, sessionWorld);
  if (!ctxCheck.ok) return _spFail(ctxCheck.code, ctxCheck.reason);

  if (!appContext || typeof appContext.getActiveContext !== 'function' || appContext.getActiveContext() !== APP_CONTEXTS.DUNGEON) {
    return _spFail(COMMAND_ERROR_CODES.INVALID_CONTEXT, 'Dungeon projection requires active dungeon context.');
  }
  if (!dungeonState || !dungeonState.hero || !dungeonState.dungeon) {
    return _spFail(COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'No active dungeon state available.');
  }

  const hero = dungeonState.hero;
  const heroOwner = hero.ownerPlayerId || hero.ownerId || null;
  if (heroOwner && heroOwner !== ctxCheck.actorId) {
    return _spFail(COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH, 'Actor "' + ctxCheck.actorId + '" does not own active dungeon hero.');
  }
  if (trustedContext.remoteHost === true && !heroOwner) {
    return _spFail(COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH, 'Remote dungeon projection denied: active hero lacks explicit ownerPlayerId.');
  }

  const floorNum = dungeonState.dungeon.currentFloor || 1;
  const floor = ensureDungeonFloorHydrated(dungeonState.dungeon, floorNum);
  if (!floor || !Array.isArray(floor.tiles)) {
    return _spFail(COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'Dungeon floor is unavailable.');
  }

  const fh = floor.tiles.length;
  const fw = floor.tiles[0] ? floor.tiles[0].length : 0;
  const visionRadius = 7;
  const visMap = {};

  const tilesOut = [];
  for (let y = 0; y < fh; y++) {
    const row = [];
    const tRow = floor.tiles[y] || [];
    const eRow = (floor.explored && floor.explored[y]) ? floor.explored[y] : [];
    for (let x = 0; x < fw; x++) {
      const dist = Math.hypot(x - hero.x, y - hero.y);
      const isVis = dist <= visionRadius && hasLineOfSight(floor, hero.x, hero.y, x, y);
      if (isVis) visMap[x + ',' + y] = true;
      const isExp = isVis || Boolean(eRow[x]);
      let rawTile = isExp ? tRow[x] : null;
      // Strict hidden-trap redaction: TILE_TRAP_HIDDEN is always projected as TILE_FLOOR
      if (rawTile === TILE_TRAP_HIDDEN) {
        rawTile = TILE_FLOOR;
      }
      row.push({
        x: x,
        y: y,
        visibility: isVis ? 'visible' : (isExp ? 'explored' : 'unexplored'),
        tileType: rawTile
      });
    }
    tilesOut.push(row);
  }

  // Live monsters: STRICTLY currently visible tiles only
  const monstersOut = [];
  const monsters = Array.isArray(floor.monsters) ? floor.monsters : [];
  for (let i = 0; i < monsters.length; i++) {
    const m = monsters[i];
    if (!m || m._dead || (m.hp || 0) <= 0) continue;
    if (!visMap[m.x + ',' + m.y]) continue;
    monstersOut.push({
      id: m.id,
      archetypeId: m.archetypeId || m.type || null,
      name: m.name || m.id,
      x: m.x,
      y: m.y,
      hp: m.hp,
      maxHp: m.maxHp || m.hp,
      isBoss: Boolean(m.isBoss),
      isElite: Boolean(m.isElite)
    });
  }

  // Explored/visible static objects (excluding hidden traps)
  const objectsOut = [];
  const objects = Array.isArray(floor.objects) ? floor.objects : [];
  for (let i = 0; i < objects.length; i++) {
    const o = objects[i];
    if (!o || o.hidden) continue;
    const isVis = Boolean(visMap[o.x + ',' + o.y]);
    const isExp = isVis || Boolean(floor.explored && floor.explored[o.y] && floor.explored[o.y][o.x]);
    if (!isExp) continue;
    objectsOut.push({
      id: o.id || null,
      type: o.type || null,
      x: o.x,
      y: o.y,
      state: (o.state && typeof o.state === 'object') ? JSON.parse(JSON.stringify(o.state)) : (o.state !== undefined ? o.state : null),
      visibility: isVis ? 'visible' : 'explored'
    });
  }

  // Explored/visible ground items (strictly fog-filtered)
  const groundItemsOut = [];
  const groundItems = Array.isArray(floor.groundItems) ? floor.groundItems : [];
  for (let i = 0; i < groundItems.length; i++) {
    const gi = groundItems[i];
    if (!gi || typeof gi.x !== 'number' || typeof gi.y !== 'number') continue;
    const isVis = Boolean(visMap[gi.x + ',' + gi.y]);
    const isExp = isVis || Boolean(floor.explored && floor.explored[gi.y] && floor.explored[gi.y][gi.x]);
    if (!isExp) continue;
    groundItemsOut.push({
      id: gi.uid || gi.id || ('gi_' + i),
      name: (gi.item && gi.item.name) || gi.name || 'Item',
      rarity: (gi.item && gi.item.rarity) || gi.rarity || 'common',
      slot: (gi.item && gi.item.slot) || gi.slot || null,
      x: gi.x,
      y: gi.y,
      visibility: isVis ? 'visible' : 'explored'
    });
  }

  const rawCue = (dungeonState && dungeonState._lastActionCue && typeof dungeonState._lastActionCue === 'object')
    ? dungeonState._lastActionCue
    : null;
  const lastActionCue = rawCue ? {
    seq: Number(rawCue.seq) || 0,
    kind: typeof rawCue.kind === 'string' ? rawCue.kind : 'idle',
    targetX: typeof rawCue.targetX === 'number' ? rawCue.targetX : null,
    targetY: typeof rawCue.targetY === 'number' ? rawCue.targetY : null,
    abilityId: typeof rawCue.abilityId === 'string' ? rawCue.abilityId : null
  } : null;

  const facingDx = (hero.facing && typeof hero.facing.dx === 'number') ? hero.facing.dx : 0;
  const facingDy = (hero.facing && typeof hero.facing.dy === 'number') ? hero.facing.dy : 1;

  return {
    ok: true,
    code: COMMAND_ERROR_CODES.OK,
    data: {
      actorPlayerId: ctxCheck.actorId,
      isPracticeHall: Boolean(isPracticeSession(dungeonState)),
      dungeonId: dungeonState.activeDungeonId || null,
      floorNumber: floorNum,
      floorBiomeId: floor.biomeId || floor.themeId || 'catacombs',
      turn: dungeonState.turn || 0,
      width: fw,
      height: fh,
      hero: {
        id: hero.id || null,
        name: hero.name || 'Hero',
        classId: hero.classId || null,
        ownerPlayerId: heroOwner,
        x: hero.x,
        y: hero.y,
        facing: { dx: facingDx, dy: facingDy },
        hp: hero.hp,
        maxHp: hero.maxHp,
        mp: hero.mp,
        maxMp: hero.maxMp,
        level: hero.level || 1,
        statuses: JSON.parse(JSON.stringify(hero.statuses || []))
      },
      lastActionCue: lastActionCue,
      tiles: tilesOut,
      monsters: monstersOut,
      objects: objectsOut,
      groundItems: groundItemsOut
    }
  };
}

export function projectPlayerProgressionSummary(simHostState, trustedContext) {
  const world = simHostState && simHostState.world ? simHostState.world : null;
  const ctxCheck = _spValidateQueryContext(trustedContext, world);
  if (!ctxCheck.ok) return _spFail(ctxCheck.code, ctxCheck.reason);
  if (!world) {
    return _spFail(COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'No active campaign world.');
  }

  const actorId = ctxCheck.actorId;
  const primaryPid = getCanonicalPlayerId(simHostState);
  const prog = world.progression || null;
  const ownedCities = getOwnedCities(simHostState, actorId, { remoteHost: Boolean(trustedContext.remoteHost) });
  const ownedCityNameById = {};
  for (let i = 0; i < ownedCities.length; i++) {
    ownedCityNameById[ownedCities[i].id] = ownedCities[i].name || ownedCities[i].id;
  }

  const rpBalances = {};
  const cKeys = Object.keys(DEFAULT_CURRENCY_DEFINITIONS || {});
  for (let i = 0; i < cKeys.length; i++) {
    const cid = cKeys[i];
    if (cid === 'gold') continue;
    rpBalances[cid] = (prog && prog.currencyLedger)
      ? getCurrencyBalance(prog.currencyLedger, actorId, OWNER_TYPES.PLAYER, cid).available
      : 0;
  }

  const rqRaw = prog ? getPlayerResearchQueue(prog, actorId, primaryPid) : { queueId: 'q_research_' + actorId, capacity: 1, activeItems: [], pendingItems: [] };
  const tqRaw = prog ? getPlayerTrainingQueue(prog, actorId, primaryPid) : { queueId: 'q_training_' + actorId, capacity: 1, activeItems: [], pendingItems: [] };
  const pendingTrainCap = prog ? Math.max(1, Math.floor(Number(getConfigValue(prog, 'training_pending_capacity') || 5))) : 5;

  function mapResearchEntry(e) {
    const fId = e.fundingCityId || null;
    return {
      queueEntryId: e.queueEntryId || e.researchItemId || null,
      researchItemId: e.researchItemId,
      targetLevel: e.targetLevel || 1,
      status: e.status || 'pending',
      fundingCityId: fId,
      fundingCityName: fId ? (ownedCityNameById[fId] || null) : null,
      elapsedMs: typeof e.elapsedMs === 'number' ? e.elapsedMs : 0,
      effectiveDurationMs: typeof e.effectiveDurationMs === 'number' ? e.effectiveDurationMs : 0,
      remainingMs: Math.max(0, (typeof e.effectiveDurationMs === 'number' ? e.effectiveDurationMs : 0) - (typeof e.elapsedMs === 'number' ? e.elapsedMs : 0)),
      canAccelerate: e.status === 'active',
      blockedCode: e.blockedCode || null,
      blockedReason: e.blockedReason || null
    };
  }

  function mapTrainingEntry(e) {
    const fId = e.fundingCityId || null;
    const sId = e.serviceCityId || fId;
    return {
      queueEntryId: e.queueEntryId || e.researchItemId || null,
      trainingDefinitionId: e.trainingDefinitionId,
      courseName: e.courseName || e.trainingDefinitionId,
      subjectType: e.subjectType || 'hero',
      subjectId: e.subjectId || null,
      targetLevel: e.targetLevel || 1,
      status: e.status || 'pending',
      fundingCityId: fId,
      serviceCityId: sId,
      cityName: sId ? (ownedCityNameById[sId] || null) : null,
      elapsedMs: typeof e.elapsedMs === 'number' ? e.elapsedMs : 0,
      effectiveDurationMs: typeof e.effectiveDurationMs === 'number' ? e.effectiveDurationMs : 0,
      remainingMs: Math.max(0, (typeof e.effectiveDurationMs === 'number' ? e.effectiveDurationMs : 0) - (typeof e.elapsedMs === 'number' ? e.elapsedMs : 0)),
      canAccelerate: e.status === 'active',
      blockedCode: e.blockedCode || null,
      blockedReason: e.blockedReason || null
    };
  }

  const completedResearch = {};
  if (prog && prog.researchProgress) {
    const prefix = String(OWNER_TYPES.PLAYER) + ':' + String(actorId) + ':';
    const pKeys = Object.keys(prog.researchProgress);
    for (let i = 0; i < pKeys.length; i++) {
      if (pKeys[i].indexOf(prefix) !== 0) continue;
      const itemId = pKeys[i].slice(prefix.length);
      const inst = prog.researchProgress[pKeys[i]];
      if (inst) {
        completedResearch[itemId] = {
          currentLevel: inst.currentLevel || 0,
          targetLevel: inst.targetLevel || 0,
          status: inst.status || 'not_started',
          completedAt: inst.completedAt || null
        };
      }
    }
  }

  const trainingInstances = {};
  if (prog && prog.trainingInstances) {
    const ownedHeroIds = {};
    const allHeroes = Array.isArray(world.heroes) ? world.heroes : [];
    for (let hi = 0; hi < allHeroes.length; hi++) {
      const h = allHeroes[hi];
      if (!h || !h.id) continue;
      const hOwner = h.ownerPlayerId !== undefined ? h.ownerPlayerId : (h.ownerId || primaryPid);
      if (hOwner === actorId) ownedHeroIds[String(h.id)] = true;
    }
    const tKeys = Object.keys(prog.trainingInstances);
    for (let ti = 0; ti < tKeys.length; ti++) {
      const tk = tKeys[ti];
      const inst = prog.trainingInstances[tk];
      if (!inst || inst.subjectType !== 'hero' || !ownedHeroIds[String(inst.subjectId)]) continue;
      trainingInstances[tk] = {
        trainingInstanceId: inst.trainingInstanceId || ('trn_' + tk),
        trainingDefinitionId: inst.trainingDefinitionId,
        subjectId: String(inst.subjectId),
        subjectType: 'hero',
        currentLevel: inst.currentLevel || 0,
        targetLevel: inst.targetLevel || 0,
        status: inst.status || 'not_started',
        startedAt: inst.startedAt || null,
        completedAt: inst.completedAt || null,
        totalTimeSpentMs: inst.totalTimeSpentMs || 0,
        completionCount: inst.completionCount || 0
      };
    }
  }

  return {
    ok: true,
    code: COMMAND_ERROR_CODES.OK,
    data: {
      campaignId: world.campaignId || null,
      actorPlayerId: actorId,
      simTimeMs: (world.clock && world.clock.simTimeMs) || 0,
      ownedCityIds: ownedCities.map(function(c) { return c.id; }),
      researchPoints: rpBalances,
      researchQueue: {
        queueId: rqRaw.queueId || null,
        capacity: rqRaw.capacity || 1,
        activeItems: (rqRaw.activeItems || []).map(mapResearchEntry),
        pendingItems: (rqRaw.pendingItems || []).map(mapResearchEntry)
      },
      trainingQueue: {
        queueId: tqRaw.queueId || null,
        capacity: tqRaw.capacity || 1,
        pendingCapacity: pendingTrainCap,
        activeItems: (tqRaw.activeItems || []).map(mapTrainingEntry),
        pendingItems: (tqRaw.pendingItems || []).map(mapTrainingEntry)
      },
      trainingInstances: trainingInstances,
      completedResearch: completedResearch
    }
  };
}
