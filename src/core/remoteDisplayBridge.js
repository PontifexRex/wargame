// Non-Authoritative Remote Display Projection Bridge (AT-F04.2D)
// Adapts remoteClientAdapter.getSnapshot() into a read-only display state compatible with
// normal wargame.html UI renderers (cityIsoCanvas, wargameUiSync, progressionUi, acceleratorUi).
// NEVER advances local clocks, NEVER persists to localStorage, and NEVER executes local mutations.

import { WARGAME_VIEWS, CAMPAIGN_PHASES } from '../wargame/constants.js';
import { REMOTE_HTTP_AUTHORITATIVE_COMMANDS } from './commandContract.js';
import { createDefaultProgressionState, getPlayerResearchQueue } from '../progression/progressionState.js';
import { OWNER_TYPES, recordCurrencyTransaction } from '../progression/currencyService.js';

function _cloneObj(val, fallback) {
  if (!val || typeof val !== 'object') return fallback;
  try {
    return JSON.parse(JSON.stringify(val));
  } catch (_e) {
    return fallback;
  }
}

export function isRemoteAuthoritativeCommand(cmdType) {
  return Boolean(cmdType && REMOTE_HTTP_AUTHORITATIVE_COMMANDS.has(cmdType));
}

export function buildRemoteDisplayState(snap, uiState) {
  const s = snap || {};
  const ui = uiState || {};
  const simTimeMs = Number(s.simTimeMs || 0);
  const playerId = s.activePlayerId || 'player_1';
  const campaignId = s.activeCampaignId || 'remote_campaign';
  const activeCamp = (Array.isArray(s.campaigns) ? s.campaigns : []).find(function(c) {
    return c && c.campaignId === campaignId;
  }) || null;

  const citiesMap = {};
  const allTroopGroups = [];
  const summaryCities = Array.isArray(s.citiesSummary) ? s.citiesSummary : (Array.isArray(s.cities) ? s.cities : []);
  const activeCityId = s.activeCityId || (summaryCities[0] && summaryCities[0].id) || null;
  const activeCityDetail = (s.cityViewById && activeCityId && s.cityViewById[activeCityId]) || s.activeCity || null;
  const buildQueue = Array.isArray(s.playerBuildQueue) ? _cloneObj(s.playerBuildQueue, []) : [];

  for (let i = 0; i < summaryCities.length; i++) {
    const sc = summaryCities[i];
    if (!sc || !sc.id) continue;
    const isDetailed = Boolean(activeCityDetail && activeCityDetail.id === sc.id);
    const src = isDetailed ? activeCityDetail : sc;
    const plots = Array.isArray(src.plots) ? _cloneObj(src.plots, []) : [];
    const buildings = _cloneObj(src.buildings, {});
    // Derive buildings map from plots if needed
    if (Object.keys(buildings).length === 0 && plots.length > 0) {
      for (let p = 0; p < plots.length; p++) {
        const pl = plots[p];
        if (pl && pl.buildingId && (pl.level || 0) > 0) {
          buildings[pl.buildingId] = Math.max(buildings[pl.buildingId] || 0, pl.level || 0);
        }
      }
    }
    const cityBuildQueue = buildQueue.filter(function(q) { return q && q.cityId === sc.id; });
    const craftQ = Array.isArray(src.craftingQueue) ? _cloneObj(src.craftingQueue, []).map(function(cq) {
      if (cq && typeof cq.remainingMs === 'number' && typeof cq.dueSimTimeMs !== 'number') {
        cq.dueSimTimeMs = simTimeMs + cq.remainingMs;
      }
      return cq;
    }) : [];
    const troopQ = Array.isArray(src.troopTrainingQueue) ? _cloneObj(src.troopTrainingQueue, []).map(function(tq) {
      if (tq && typeof tq.remainingMs === 'number' && typeof tq.dueSimTimeMs !== 'number') {
        tq.dueSimTimeMs = simTimeMs + tq.remainingMs;
        tq.startSimTimeMs = tq.dueSimTimeMs - Math.max(1000, Number(tq.totalDurationMs || tq.remainingMs || 1000));
      }
      return tq;
    }) : [];
    const popObj = _cloneObj(src.population, { current: 5, max: 10, growthProgress: 0 });
    const cityObj = {
      id: sc.id,
      name: src.name || sc.name || sc.id,
      ownerId: playerId,
      ownerPlayerId: playerId,
      tileX: typeof src.tileX === 'number' ? src.tileX : 12,
      tileY: typeof src.tileY === 'number' ? src.tileY : 10,
      plots: plots,
      buildings: buildings,
      stockpile: _cloneObj(src.stockpile, { food: 0, water: 0, wood: 0, stone: 0, ore: 0, gold: 0, ingots: 0 }),
      storageCaps: _cloneObj(src.storageCaps, {}),
      ratesPerHour: _cloneObj(src.ratesPerHour, {}),
      population: popObj,
      buildQueue: cityBuildQueue,
      craftingQueue: craftQ,
      troopTrainingQueue: troopQ,
      maxTroopQueueSlots: Number(src.maxTroopQueueSlots || 3),
      troopCapacity: _cloneObj(src.troopCapacity, { stationed: 0, queuedRecruit: 0, queuedUpgrade: 0, totalUsed: 0, maxCapacity: 0 }),
      accountingLog: Array.isArray(src.accountingLog) ? _cloneObj(src.accountingLog, []) : [],
      legacyOverCapacityReport: src.legacyOverCapacityReport ? _cloneObj(src.legacyOverCapacityReport, null) : null
    };
    citiesMap[sc.id] = cityObj;

    const groups = Array.isArray(src.troopGroups) ? src.troopGroups : [];
    for (let g = 0; g < groups.length; g++) {
      const grp = groups[g];
      if (!grp || Number(grp.count || 0) <= 0) continue;
      allTroopGroups.push({
        id: grp.id || ('tg_rem_' + sc.id + '_' + grp.troopDefId + '_' + grp.level + '_' + g),
        ownerPlayerId: playerId,
        troopDefId: grp.troopDefId,
        level: Number(grp.level || 1),
        count: Number(grp.count || 0),
        locationType: grp.locationType || 'barracks',
        locationId: sc.id
      });
    }
  }

  // Hydrate display-only progression object for progressionUi.js compatibility
  const progDisplay = createDefaultProgressionState(simTimeMs);
  const remoteProg = s.progression || null;
  if (remoteProg) {
    const rpMap = remoteProg.researchPoints || {};
    const rpKeys = Object.keys(rpMap);
    for (let i = 0; i < rpKeys.length; i++) {
      const cid = rpKeys[i];
      const val = Number(rpMap[cid] || 0);
      if (val > 0) {
        recordCurrencyTransaction(progDisplay.currencyLedger, {
          ownerId: playerId,
          ownerType: OWNER_TYPES.PLAYER,
          currencyId: cid,
          amount: val,
          transactionType: 'award',
          source: 'remote_projection',
          nowMs: simTimeMs
        });
      }
    }
    const comp = remoteProg.completedResearch || {};
    const compKeys = Object.keys(comp);
    for (let i = 0; i < compKeys.length; i++) {
      const itemId = compKeys[i];
      const info = comp[itemId];
      if (!info) continue;
      const pk = String(OWNER_TYPES.PLAYER) + ':' + String(playerId) + ':' + String(itemId);
      progDisplay.researchProgress[pk] = {
        ownerType: OWNER_TYPES.PLAYER,
        ownerId: playerId,
        researchItemId: itemId,
        currentLevel: Number(info.currentLevel || 0),
        targetLevel: Number(info.targetLevel || 0),
        status: info.status || 'completed',
        completedAt: info.completedAt || null
      };
    }
    const rq = getPlayerResearchQueue(progDisplay, playerId, playerId);
    const remoteRq = remoteProg.researchQueue || {};
    rq.activeItems = Array.isArray(remoteRq.activeItems) ? _cloneObj(remoteRq.activeItems, []) : [];
    rq.pendingItems = Array.isArray(remoteRq.pendingItems) ? _cloneObj(remoteRq.pendingItems, []) : [];
    if (typeof remoteRq.capacity === 'number') rq.capacity = remoteRq.capacity;
  }

  const queuesByPlayer = {};
  queuesByPlayer[playerId] = buildQueue;

  const accArr = Array.isArray(s.accelerators) ? _cloneObj(s.accelerators, []) : [];
  const accByPlayer = {};
  accByPlayer[playerId] = accArr;
  const invStacksMap = {};
  for (let ai = 0; ai < accArr.length; ai++) {
    const st = accArr[ai];
    if (st && st.itemKey && Number(st.quantity || 0) > 0) {
      invStacksMap[st.itemKey] = {
        itemKey: st.itemKey,
        itemType: st.itemType || 'accelerator',
        category: st.category,
        durationSec: Number(st.durationSec || 0),
        quantity: Number(st.quantity || 0),
        label: st.label || st.itemKey
      };
    }
  }
  const houseLabel = (s.user && (s.user.name || s.user.email)) || playerId;
  const campName = (activeCamp && activeCamp.name) || 'Online Campaign';

  return {
    _isRemoteDisplay: true,
    campaignPhase: CAMPAIGN_PHASES.CITY_FOUNDED,
    _remoteAuthority: {
      enabled: true,
      campaignId: campaignId,
      campaignName: campName,
      playerId: playerId,
      userEmail: (s.user && s.user.email) || '',
      userName: (s.user && s.user.name) || '',
      clockPaused: Boolean(s.clockPaused),
      catchUpPending: Boolean(s.catchUpPending),
      academyRpPerHour: Number(s.academyRpPerHour || 0),
      lastEventSeq: Number(s.lastEventSeq || 0),
      playerVersion: Number(s.playerVersion || 0),
      loading: Boolean(s.loading),
      error: s.lastError || s.error || null
    },
    activeView: ui.activeView || WARGAME_VIEWS.CITY,
    selectedPlotIndex: typeof ui.selectedPlotIndex === 'number' ? ui.selectedPlotIndex : null,
    _openFacilityId: ui.openFacilityId || null,
    _researchHubOpen: Boolean(ui.researchHubOpen),
    _researchModalOpen: Boolean(ui.researchHubOpen),
    _researchSelectedTreeId: ui.researchSelectedTreeId || null,
    _researchSelectedItemId: ui.researchSelectedItemId || null,
    _researchFeedbackMsg: ui.researchFeedbackMsg || '',
    _trainingHubOpen: false,
    _moveBuildingSourcePlot: typeof ui.moveBuildingSourcePlot === 'number' ? ui.moveBuildingSourcePlot : null,
    _pendingDemolishPlot: typeof ui.pendingDemolishPlot === 'number' ? ui.pendingDemolishPlot : null,
    _selectedTroopQty: ui.selectedTroopQty || {},
    _selectedTroopLevel: ui.selectedTroopLevel || {},
    _selectedTroopUpgradeQty: ui.selectedTroopUpgradeQty || {},
    _cityBuildMenuCategory: ui.cityBuildMenuCategory || 'all',
    _dirty: false,
    world: {
      campaignId: campaignId,
      name: campName,
      worldName: campName,
      houseName: houseLabel,
      seedCode: campaignId,
      canonicalPlayerId: playerId,
      player: {
        id: playerId,
        playerId: playerId,
        houseName: houseLabel,
        inventoryStacks: invStacksMap
      },
      phase: CAMPAIGN_PHASES.CITY_FOUNDED,
      clock: {
        simTimeMs: simTimeMs,
        speedMultiplier: 1,
        paused: Boolean(s.clockPaused),
        lastRealTimestamp: Date.now()
      },
      cities: citiesMap,
      activeCityId: activeCityId,
      constructionQueues: queuesByPlayer,
      constructionQueueConfig: { maxConcurrency: 1, maxQueueSlots: 3 },
      progression: progDisplay,
      acceleratorsByPlayer: accByPlayer,
      troopGroups: allTroopGroups,
      heroes: [],
      parties: [],
      tasks: {},
      overworld: {
        width: 56,
        height: 40,
        tiles: [],
        explored: [],
        units: [],
        pois: [],
        hostiles: [],
        militaryTargets: []
      },
      stats: { skirmishesWon: 0, expeditionsBanked: 0, troopsTrained: 0 }
    }
  };
}

export function createRemoteDisplayHost(getSnapshotFn, getUiStateFn, dispatchRemoteFn) {
  return {
    isRemoteDisplayHost: true,
    get state() {
      return buildRemoteDisplayState(getSnapshotFn(), getUiStateFn());
    },
    scheduler: {
      size: function() { return 0; },
      serializeJobs: function() { return []; }
    },
    eventStream: {
      subscribe: function() { return function() {}; },
      getRecent: function() { return []; },
      getRecentEvents: function(limit) {
        const snap = typeof getSnapshotFn === 'function' ? getSnapshotFn() : null;
        const evts = snap && Array.isArray(snap.recentEvents) ? snap.recentEvents : [];
        return typeof limit === 'number' && limit > 0 ? evts.slice(-limit) : evts.slice();
      },
      getEvents: function() { return []; }
    },
    dispatch: function(cmd) {
      if (typeof dispatchRemoteFn === 'function') {
        return dispatchRemoteFn(cmd);
      }
      return {
        ok: false,
        code: 'REMOTE_MODE_BLOCKED',
        reason: 'Direct local dispatch is disabled in Online Server Mode.'
      };
    },
    save: function() { return false; },
    load: function() { return false; },
    stepClock: function() { return 0; }
  };
}
