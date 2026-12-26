// Non-Authoritative Remote Display Projection Bridge (AT-F04.2D)
// Adapts remoteClientAdapter.getSnapshot() into a read-only display state compatible with
// normal wargame.html UI renderers (cityIsoCanvas, wargameUiSync, progressionUi, acceleratorUi).
// NEVER advances local clocks, NEVER persists to localStorage, and NEVER executes local mutations.

import { WARGAME_VIEWS, CAMPAIGN_PHASES } from '../wargame/constants.js';
import { REMOTE_HTTP_AUTHORITATIVE_COMMANDS } from './commandContract.js';
import { createDefaultProgressionState, getPlayerResearchQueue, getPlayerTrainingQueue } from '../progression/progressionState.js';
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
  const clockPaused = Boolean(s.clockPaused);
  const speedMult = (typeof s.clockSpeedMultiplier === 'number' && isFinite(s.clockSpeedMultiplier) && s.clockSpeedMultiplier > 0)
    ? s.clockSpeedMultiplier
    : 1;
  const anchoredPerfMs = Number(s.simTimeAnchoredPerfMs || 0);
  const nowPerfMs = (typeof performance !== 'undefined' && typeof performance.now === 'function') ? performance.now() : Date.now();
  const renderSimTimeMs = (clockPaused || anchoredPerfMs <= 0)
    ? simTimeMs
    : (simTimeMs + Math.max(0, nowPerfMs - anchoredPerfMs) * speedMult);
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
    const cityBuildQueue = buildQueue.filter(function(q) { return q && q.cityId === sc.id; });
    const qByPlot = {};
    for (let qi = 0; qi < cityBuildQueue.length; qi++) {
      const qItem = cityBuildQueue[qi];
      if (qItem && typeof qItem.plotIndex === 'number') {
        qByPlot[qItem.plotIndex] = qItem;
      }
    }
    const plots = Array.isArray(src.plots) ? _cloneObj(src.plots, []).map(function(pl, idx) {
      if (!pl || typeof pl !== 'object') return pl;
      const pIdx = typeof pl.plotIndex === 'number' ? pl.plotIndex : idx;
      const qMatch = qByPlot[pIdx] || null;
      const stStr = pl.state || null;
      pl.underConstruction = (stStr === 'under_construction') || Boolean(pl.underConstruction) || Boolean(qMatch && qMatch.type !== 'demolish' && qMatch.type !== 'move');
      pl.demolishing = (stStr === 'demolishing') || Boolean(pl.demolishing) || Boolean(qMatch && qMatch.type === 'demolish');
      pl.relocating = (stStr === 'relocating') || Boolean(pl.relocating) || Boolean(qMatch && qMatch.type === 'move');
      if (pl.queueStatus === undefined || pl.queueStatus === null) {
        pl.queueStatus = qMatch ? (qMatch.status || 'queued') : null;
      }
      if (!pl.buildingId && qMatch && qMatch.buildingId) {
        pl.buildingId = qMatch.buildingId;
      }
      return pl;
    }) : [];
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
    const recQ = Array.isArray(src.recruitmentQueue) ? _cloneObj(src.recruitmentQueue, []).map(function(rq) {
      if (rq && typeof rq.remainingMs === 'number' && typeof rq.dueSimTimeMs !== 'number' && rq.status === 'training') {
        rq.dueSimTimeMs = simTimeMs + rq.remainingMs;
      }
      return rq;
    }) : [];
    const popObj = _cloneObj(src.population, { current: 5, max: 10, growthProgress: 0 });
    const cityObj = {
      id: sc.id,
      name: src.name || sc.name || sc.id,
      ownerId: playerId,
      ownerPlayerId: playerId,
      isOwned: true,
      x: typeof src.x === 'number' ? src.x : (typeof src.tileX === 'number' ? src.tileX : 12),
      y: typeof src.y === 'number' ? src.y : (typeof src.tileY === 'number' ? src.tileY : 10),
      tileX: typeof src.x === 'number' ? src.x : (typeof src.tileX === 'number' ? src.tileX : 12),
      tileY: typeof src.y === 'number' ? src.y : (typeof src.tileY === 'number' ? src.tileY : 10),
      level: Number(src.level || sc.level || 1),
      plots: plots,
      buildings: buildings,
      stockpile: _cloneObj(src.stockpile, { food: 0, water: 0, wood: 0, stone: 0, ore: 0, gold: 0, ingots: 0 }),
      storage: _cloneObj(src.storage, { id: 'city_storage_' + sc.id, name: (src.name || sc.name || sc.id) + ' Vault Storage', capacity: 200, items: [] }),
      provisions: _cloneObj(src.provisions, { potions: 0, recalls: 0 }),
      gems: _cloneObj(src.gems, { ruby: 0, emerald: 0, sapphire: 0, topaz: 0, void_diamond: 0 }),
      storageCaps: _cloneObj(src.storageCaps, {}),
      ratesPerHour: _cloneObj(src.ratesPerHour, {}),
      population: popObj,
      buildQueue: cityBuildQueue,
      craftingQueue: craftQ,
      recruitmentQueue: recQ,
      maxRecruitQueueSlots: 3,
      troopTrainingQueue: troopQ,
      maxTroopQueueSlots: Number(src.maxTroopQueueSlots || 3),
      troopCapacity: _cloneObj(src.troopCapacity, { stationed: 0, queuedRecruit: 0, queuedUpgrade: 0, totalUsed: 0, maxCapacity: 0 }),
      accountingLog: Array.isArray(src.accountingLog) ? _cloneObj(src.accountingLog, []) : [],
      legacyOverCapacityReport: src.legacyOverCapacityReport ? _cloneObj(src.legacyOverCapacityReport, null) : null,
      selectedPlotIndex: (sc.id === activeCityId && typeof ui.selectedPlotIndex === 'number') ? ui.selectedPlotIndex : 27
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
    const deltaDisplayMs = Math.max(0, renderSimTimeMs - simTimeMs);
    rq.activeItems = Array.isArray(remoteRq.activeItems) ? _cloneObj(remoteRq.activeItems, []).map(function(item) {
      if (item && item.status === 'active' && !clockPaused && deltaDisplayMs > 0) {
        const effDur = Math.max(1000, Number(item.effectiveDurationMs || 1000));
        item.elapsedMs = Math.min(effDur, Number(item.elapsedMs || 0) + deltaDisplayMs);
      }
      return item;
    }) : [];
    rq.pendingItems = Array.isArray(remoteRq.pendingItems) ? _cloneObj(remoteRq.pendingItems, []) : [];
    if (typeof remoteRq.capacity === 'number') rq.capacity = remoteRq.capacity;

    const tq = getPlayerTrainingQueue(progDisplay, playerId, playerId);
    const remoteTq = remoteProg.trainingQueue || {};
    tq.activeItems = Array.isArray(remoteTq.activeItems) ? _cloneObj(remoteTq.activeItems, []).map(function(item) {
      if (item && item.status === 'active' && !clockPaused && deltaDisplayMs > 0) {
        const effDur = Math.max(1000, Number(item.effectiveDurationMs || 1000));
        item.elapsedMs = Math.min(effDur, Number(item.elapsedMs || 0) + deltaDisplayMs);
      }
      return item;
    }) : [];
    tq.pendingItems = Array.isArray(remoteTq.pendingItems) ? _cloneObj(remoteTq.pendingItems, []) : [];
    if (typeof remoteTq.capacity === 'number') tq.capacity = remoteTq.capacity;

    const remoteTInst = remoteProg.trainingInstances || {};
    const tiKeys = Object.keys(remoteTInst);
    for (let ti = 0; ti < tiKeys.length; ti++) {
      const tk = tiKeys[ti];
      if (remoteTInst[tk]) {
        progDisplay.trainingInstances[tk] = _cloneObj(remoteTInst[tk], {});
      }
    }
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

  // Hydrate server-authoritative 3-tier Overworld projection (AT-F04.3A)
  const owSnap = s.overworld || null;
  const owWidth = owSnap && typeof owSnap.width === 'number' ? owSnap.width : 56;
  const owHeight = owSnap && typeof owSnap.height === 'number' ? owSnap.height : 40;
  const owTiles = [];
  const owExplored = [];
  const owVisible = [];
  if (owSnap && Array.isArray(owSnap.tiles)) {
    for (let y = 0; y < owSnap.tiles.length; y++) {
      const srcRow = owSnap.tiles[y] || [];
      const tRow = [];
      const eRow = [];
      const vRow = [];
      for (let x = 0; x < srcRow.length; x++) {
        const cell = srcRow[x];
        const vis = cell ? cell.visibility : 'unexplored';
        const isVis = vis === 'visible';
        const isExp = isVis || vis === 'explored';
        tRow.push(isExp && cell && cell.terrainId !== null && cell.terrainId !== undefined ? cell.terrainId : -1);
        eRow.push(isExp);
        vRow.push(isVis);
      }
      owTiles.push(tRow);
      owExplored.push(eRow);
      owVisible.push(vRow);
    }
  }
  const owCities = (owSnap && Array.isArray(owSnap.cities)) ? owSnap.cities : [];
  for (let i = 0; i < owCities.length; i++) {
    const oc = owCities[i];
    if (!oc || !oc.id) continue;
    if (citiesMap[oc.id]) {
      citiesMap[oc.id].x = Number(oc.x);
      citiesMap[oc.id].y = Number(oc.y);
      citiesMap[oc.id].tileX = Number(oc.x);
      citiesMap[oc.id].tileY = Number(oc.y);
      citiesMap[oc.id].visibility = oc.visibility || 'visible';
    } else if (!oc.isOwned) {
      // Foreign visible or last-known explored city (public exterior ONLY)
      citiesMap[oc.id] = {
        id: oc.id,
        name: oc.name || oc.id,
        ownerId: oc.ownerPlayerId || null,
        ownerPlayerId: oc.ownerPlayerId || null,
        isOwned: false,
        x: Number(oc.x),
        y: Number(oc.y),
        tileX: Number(oc.x),
        tileY: Number(oc.y),
        level: Number(oc.level || 1),
        visibility: oc.visibility || 'explored',
        observedAtSimMs: oc.observedAtSimMs || null,
        plots: [],
        buildings: {},
        stockpile: {},
        buildQueue: [],
        craftingQueue: [],
        troopTrainingQueue: []
      };
    }
  }
  const owUnits = (owSnap && Array.isArray(owSnap.units)) ? _cloneObj(owSnap.units, []).map(function(u) {
    if (u && u.unitType === 'settler') {
      u.canFoundCity = true;
      u.expansionRole = 'settler';
    }
    if (u && u.isOwned && u.unitType === 'army' && u.alive !== false && !u.reintegrated) {
      if (!u.homeCityId && u.originCityId) u.homeCityId = u.originCityId;
      if (Array.isArray(u.troopGroups)) {
        for (let gi = 0; gi < u.troopGroups.length; gi++) {
          const ag = u.troopGroups[gi];
          if (ag && (ag.count || 0) > 0) {
            allTroopGroups.push(Object.assign({}, ag, {
              locationType: 'army',
              locationId: u.id
            }));
          }
        }
      }
    }
    return u;
  }) : [];
  const footprintClaimsMap = {};
  const rawEstClaims = (owSnap && Array.isArray(owSnap.establishmentClaims)) ? owSnap.establishmentClaims : [];
  for (let ci = 0; ci < rawEstClaims.length; ci++) {
    const cl = rawEstClaims[ci];
    if (cl && typeof cl.x === 'number' && typeof cl.y === 'number') {
      footprintClaimsMap[cl.x + ',' + cl.y] = {
        claimKey: cl.x + ',' + cl.y,
        x: cl.x,
        y: cl.y,
        unitId: cl.unitId || cl.claimId,
        ownerPlayerId: cl.ownerPlayerId || null,
        cityName: cl.cityName || null,
        dueSimTimeMs: cl.dueSimTimeMs || null
      };
    }
  }
  const ownedAliveUnits = owUnits.filter(function(u) { return u && u.isOwned && u.alive !== false; });
  let selectedUnitId = null;
  if (ui.selectedUnitId && ownedAliveUnits.some(function(u) { return u.id === ui.selectedUnitId; })) {
    selectedUnitId = ui.selectedUnitId;
  } else if (ownedAliveUnits.length > 0) {
    selectedUnitId = ownedAliveUnits[0].id;
  }
  const owDisplay = {
    width: owWidth,
    height: owHeight,
    spawnX: owSnap && typeof owSnap.spawnX === 'number' ? owSnap.spawnX : Math.floor(owWidth / 2),
    spawnY: owSnap && typeof owSnap.spawnY === 'number' ? owSnap.spawnY : Math.floor(owHeight / 2),
    tiles: owTiles,
    explored: owExplored,
    visible: owVisible,
    visibilityVersion: owSnap ? Number(owSnap.visibilityVersion || 0) : 0,
    stats: (owSnap && owSnap.stats) ? _cloneObj(owSnap.stats, null) : null,
    pois: (owSnap && Array.isArray(owSnap.pois)) ? _cloneObj(owSnap.pois, []) : [],
    units: owUnits,
    hostiles: (owSnap && Array.isArray(owSnap.hostiles)) ? _cloneObj(owSnap.hostiles, []) : [],
    militaryTargets: (owSnap && Array.isArray(owSnap.militaryTargets)) ? _cloneObj(owSnap.militaryTargets, []) : [],
    establishmentClaims: (owSnap && Array.isArray(owSnap.establishmentClaims)) ? _cloneObj(owSnap.establishmentClaims, []) : [],
    foragedHexes: (owSnap && owSnap.foragedHexes && typeof owSnap.foragedHexes === 'object') ? _cloneObj(owSnap.foragedHexes, {}) : {},
    selectedUnitId: selectedUnitId
  };

  return {
    _isRemoteDisplay: true,
    campaignPhase: activeCityId ? CAMPAIGN_PHASES.CITY_ESTABLISHED : CAMPAIGN_PHASES.SETTLER_PIONEER,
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
    _facilityTab: ui.facilityTab || null,
    _cityViewMode: ui.cityViewMode || 'iso',
    _researchHubOpen: Boolean(ui.researchHubOpen),
    _researchModalOpen: Boolean(ui.researchHubOpen),
    _researchSelectedTreeId: ui.researchSelectedTreeId || null,
    _researchSelectedItemId: ui.researchSelectedItemId || null,
    _researchFeedbackMsg: ui.researchFeedbackMsg || '',
    _trainingHubOpen: false,
    _moveBuildingSourcePlot: typeof ui.moveBuildingSourcePlot === 'number' ? ui.moveBuildingSourcePlot : null,
    _moveSourcePlotIndex: typeof ui.moveBuildingSourcePlot === 'number' ? ui.moveBuildingSourcePlot : null,
    _pendingDemolishPlot: typeof ui.pendingDemolishPlot === 'number' ? ui.pendingDemolishPlot : null,
    _selectedTroopQty: ui.selectedTroopQty || {},
    _selectedTroopLevel: ui.selectedTroopLevel || {},
    _selectedTroopUpgradeQty: ui.selectedTroopUpgradeQty || {},
    _cityBuildMenuCategory: ui.cityBuildMenuCategory || 'all',
    _deployArmyModalOpen: Boolean(ui.deployArmyModalOpen),
    _deployArmyDraft: ui.deployArmyDraft || null,
    _pickingDeployHex: Boolean(ui.pickingDeployHex),
    _selectedMilitaryTargetId: ui.selectedMilitaryTargetId || null,
    _battleOutcomeBanner: ui.battleOutcomeBanner || null,
    _battleResultsPopup: ui.battleResultsPopup || null,
    _openHeroSheetId: ui.openHeroSheetId || null,
    _confirmRetireHero: Boolean(ui.confirmRetireHero),
    _spellbookContextFilter: ui.spellbookContextFilter || 'all',
    _spellbookKindFilter: ui.spellbookKindFilter || 'all',
    _spellbookActiveContext: ui.spellbookActiveContext || 'tactical_dungeon',
    _selectedForgeSlot: ui.selectedForgeSlot || 'weapon',
    _selectedTemperOwner: ui.selectedTemperOwner || 'vault',
    _merchantUi: ui.merchantUi || {
      cityId: activeCityId,
      merchantId: 'market_equipment_merchant',
      tab: 'buy',
      filter: 'all',
      sortBy: 'type',
      inventoryTarget: 'hero',
      heroId: null,
      inspectRef: null
    },
    _recruitFeedback: ui.recruitFeedback || null,
    _provisionFeedback: ui.provisionFeedback || null,
    _forgeFeedback: ui.forgeFeedback || null,
    _marketFeedback: ui.marketFeedback || null,
    _settlerFeedback: ui.settlerFeedback || null,
    _lastStrategicFeedback: ui.lastStrategicFeedback || null,
    _trainingModalOpen: Boolean(ui.trainingHubOpen),
    _trainingDomainFilter: ui.trainingDomainFilter || 'all',
    _trainingCategoryFilter: ui.trainingCategoryFilter || 'all',
    _trainingSelectedItemId: ui.trainingSelectedItemId || null,
    _trainingSelectedHeroId: ui.trainingSelectedHeroId || null,
    _trainingSourceFacilityId: ui.trainingSourceFacilityId || null,
    _trainingFeedbackMsg: ui.trainingFeedbackMsg || '',
    _trainingArmedCancelEntryId: ui.trainingArmedCancelEntryId || null,
    _activePracticeSessions: Array.isArray(s.practiceSessions) ? _cloneObj(s.practiceSessions, []) : [],
    _dirty: false,
    world: {
      campaignId: campaignId,
      name: campName,
      worldName: campName,
      houseName: houseLabel,
      footprintClaims: footprintClaimsMap,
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
        simTimeMs: renderSimTimeMs,
        serverSimTimeMs: simTimeMs,
        renderSimTimeMs: renderSimTimeMs,
        speedMultiplier: speedMult,
        paused: clockPaused,
        lastRealTimestamp: Date.now()
      },
      cities: citiesMap,
      activeCityId: activeCityId,
      constructionQueues: queuesByPlayer,
      constructionQueueConfig: { maxConcurrency: 1, maxQueueSlots: 3 },
      progression: progDisplay,
      acceleratorsByPlayer: accByPlayer,
      troopGroups: allTroopGroups,
      battleHistory: (owSnap && Array.isArray(owSnap.battleHistory)) ? _cloneObj(owSnap.battleHistory, []) : [],
      lastMilitaryCombatReport: (owSnap && owSnap.lastMilitaryCombatReport) ? _cloneObj(owSnap.lastMilitaryCombatReport, null) : null,
      heroes: Array.isArray(s.heroes) ? _cloneObj(s.heroes, []) : [],
      parties: Array.isArray(s.parties) ? _cloneObj(s.parties, []) : [],
      roster: (s.roster && typeof s.roster === 'object') ? _cloneObj(s.roster, { maxHeroes: 3, overallLeaderHeroId: null }) : { maxHeroes: 3, overallLeaderHeroId: null },
      tasks: (s.tasks && typeof s.tasks === 'object') ? _cloneObj(s.tasks, {}) : {},
      overworld: owDisplay,
      realmStockpile: _cloneObj(s.realmStockpile, { wood: 50, stone: 50, food: 100, gold: 50, water: 30, ore: 0, ingots: 0 }),
      stats: (s.playerStats && typeof s.playerStats === 'object') ? _cloneObj(s.playerStats, { skirmishesWon: 0, expeditionsBanked: 0, troopsTrained: 0, heroesRecruited: 0, totalUnitSteps: 0 }) : { skirmishesWon: 0, expeditionsBanked: 0, troopsTrained: 0, heroesRecruited: 0, totalUnitSteps: 0 }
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
