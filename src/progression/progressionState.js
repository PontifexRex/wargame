// =============================================================================
// UNIFIED PROGRESSION STATE CONTAINER & SAVE BACKFILL (Inc 10.1 / ADR-0015)
// Durable runtime state for Currency Ledger, Research Progress Instances,
// Separate Research & Hero Training Queues, Contributions, Milestones & Titles.
// =============================================================================

import { createCurrencyLedgerState } from './currencyService.js';

export function createPlayerResearchQueue(playerId, capacity) {
  const pid = String(playerId || 'player_1');
  return {
    queueId: pid === 'player_1' ? 'q_research_personal' : ('q_research_' + pid),
    ownerId: pid,
    queueType: 'research',
    capacity: typeof capacity === 'number' && capacity >= 1 ? Math.floor(capacity) : 1,
    activeItems: [],
    pendingItems: [],
    enabled: true
  };
}

export function createPlayerTrainingQueue(playerId, capacity) {
  const pid = String(playerId || 'player_1');
  return {
    queueId: pid === 'player_1' ? 'q_training_hero' : ('q_training_' + pid),
    ownerId: pid,
    queueType: 'hero_training',
    capacity: typeof capacity === 'number' && capacity >= 1 ? Math.floor(capacity) : 1,
    activeItems: [],
    pendingItems: [],
    enabled: true
  };
}

export function createDefaultProgressionState(nowMs) {
  const ts = typeof nowMs === 'number' ? nowMs : 0;
  const primaryResearchQ = createPlayerResearchQueue('player_1', 1);
  const primaryTrainingQ = createPlayerTrainingQueue('player_1', 1);
  return {
    schemaVersion: '1.1.0',
    currencyLedger: createCurrencyLedgerState(),
    researchProgress: {},     // Keyed by ownerKey:researchItemId -> ResearchProgressInstance
    trainingInstances: {},    // Keyed by subjectId:trainingDefinitionId -> TrainingInstance
    researchQueue: primaryResearchQ,
    trainingQueue: primaryTrainingQ,
    researchQueues: {
      player_1: primaryResearchQ
    },
    trainingQueues: {
      player_1: primaryTrainingQ
    },
    contributions: [],        // ResearchContributionInstance[]
    organizations: {
      guilds: {},
      alliances: {},
      playerGuildId: null,
      playerAllianceId: null
    },
    completedMilestones: {},  // milestoneId -> { completedAt, rewards }
    earnedTitles: [],         // { titleId, name, rarity, provenance, earnedAt }
    activeTitleId: null,
    archivedTreeIds: [],
    discoveries: {},
    alignment: {
      godId: null,
      godName: null,
      godTags: []
    },
    lastAccrualAtMs: ts,
    lastAccrualAtMsByPlayer: {
      player_1: ts
    },
    lastWallClockAtMs: Date.now(),
    configOverrides: {},
    antiAbuseCounters: {}
  };
}

function _normalizeQueueObject(q, fallbackFactory, pid) {
  if (!q || typeof q !== 'object') return fallbackFactory(pid, 1);
  if (!Array.isArray(q.activeItems)) q.activeItems = [];
  if (!Array.isArray(q.pendingItems)) q.pendingItems = [];
  if (typeof q.capacity !== 'number' || !isFinite(q.capacity) || q.capacity < 1) q.capacity = 1;
  if (typeof q.enabled !== 'boolean') q.enabled = true;
  if (!q.ownerId) q.ownerId = pid;
  return q;
}

export function getPlayerResearchQueue(progression, playerId, primaryPlayerId) {
  if (!progression) return null;
  const primaryPid = String(primaryPlayerId || 'player_1');
  const pid = String(playerId || primaryPid);
  if (!progression.researchQueues || typeof progression.researchQueues !== 'object') {
    progression.researchQueues = {};
  }
  if (pid === primaryPid) {
    if (!progression.researchQueues[pid]) {
      progression.researchQueues[pid] = _normalizeQueueObject(progression.researchQueue, createPlayerResearchQueue, pid);
    } else {
      progression.researchQueues[pid] = _normalizeQueueObject(progression.researchQueues[pid], createPlayerResearchQueue, pid);
    }
    progression.researchQueue = progression.researchQueues[pid];
    return progression.researchQueues[pid];
  }
  if (!progression.researchQueues[pid]) {
    progression.researchQueues[pid] = createPlayerResearchQueue(pid, 1);
  } else {
    progression.researchQueues[pid] = _normalizeQueueObject(progression.researchQueues[pid], createPlayerResearchQueue, pid);
  }
  return progression.researchQueues[pid];
}

export function getPlayerTrainingQueue(progression, playerId, primaryPlayerId) {
  if (!progression) return null;
  const primaryPid = String(primaryPlayerId || 'player_1');
  const pid = String(playerId || primaryPid);
  if (!progression.trainingQueues || typeof progression.trainingQueues !== 'object') {
    progression.trainingQueues = {};
  }
  if (pid === primaryPid) {
    if (!progression.trainingQueues[pid]) {
      progression.trainingQueues[pid] = _normalizeQueueObject(progression.trainingQueue, createPlayerTrainingQueue, pid);
    } else {
      progression.trainingQueues[pid] = _normalizeQueueObject(progression.trainingQueues[pid], createPlayerTrainingQueue, pid);
    }
    progression.trainingQueue = progression.trainingQueues[pid];
    return progression.trainingQueues[pid];
  }
  if (!progression.trainingQueues[pid]) {
    progression.trainingQueues[pid] = createPlayerTrainingQueue(pid, 1);
  } else {
    progression.trainingQueues[pid] = _normalizeQueueObject(progression.trainingQueues[pid], createPlayerTrainingQueue, pid);
  }
  return progression.trainingQueues[pid];
}

export function migrateProgressionToPerPlayerQueues(world, primaryPlayerId) {
  if (!world) return null;
  const primaryPid = String(primaryPlayerId || (world.player && world.player.id) || 'player_1');
  const p = ensureProgressionState(world);
  if (!p) return null;

  if (!p.researchQueues || typeof p.researchQueues !== 'object') p.researchQueues = {};
  if (!p.trainingQueues || typeof p.trainingQueues !== 'object') p.trainingQueues = {};
  if (!p.lastAccrualAtMsByPlayer || typeof p.lastAccrualAtMsByPlayer !== 'object') {
    p.lastAccrualAtMsByPlayer = {};
  }

  // Gather owned cities per player for safe single-city legacy fundingCityId backfill only
  const ownedCitiesByPlayer = {};
  const cityKeys = Object.keys(world.cities || {});
  for (let i = 0; i < cityKeys.length; i++) {
    const c = world.cities[cityKeys[i]];
    if (!c) continue;
    const owner = c.ownerPlayerId || c.ownerId || primaryPid;
    if (!ownedCitiesByPlayer[owner]) ownedCitiesByPlayer[owner] = [];
    ownedCitiesByPlayer[owner].push(c);
  }

  // Helper to merge entries without duplicating by queueEntryId or item/subject key
  function mergeResearchEntry(targetQ, entry, isActive) {
    if (!entry || typeof entry !== 'object' || !entry.researchItemId) return;
    const list = isActive ? targetQ.activeItems : targetQ.pendingItems;
    const exists = list.some(function(e) {
      if (!e) return false;
      if (entry.queueEntryId && e.queueEntryId === entry.queueEntryId) return true;
      return e.researchItemId === entry.researchItemId && e.targetLevel === entry.targetLevel;
    });
    if (!exists) {
      if (!entry.ownerId) entry.ownerId = targetQ.ownerId || primaryPid;
      if (entry.fundingCityId === undefined) {
        const ownerCities = ownedCitiesByPlayer[entry.ownerId] || [];
        entry.fundingCityId = ownerCities.length === 1 ? ownerCities[0].id : null;
      }
      list.push(entry);
    }
  }

  function mergeTrainingEntry(targetQ, entry, isActive) {
    if (!entry || typeof entry !== 'object' || !entry.trainingDefinitionId || !entry.subjectId) return;
    const list = isActive ? targetQ.activeItems : targetQ.pendingItems;
    const exists = list.some(function(e) {
      if (!e) return false;
      if (entry.queueEntryId && e.queueEntryId === entry.queueEntryId) return true;
      return e.subjectId === entry.subjectId && e.trainingDefinitionId === entry.trainingDefinitionId;
    });
    if (!exists) {
      if (!entry.ownerId) entry.ownerId = targetQ.ownerId || primaryPid;
      if (entry.fundingCityId === undefined || entry.serviceCityId === undefined) {
        let inferredCityId = entry.fundingCityId || entry.serviceCityId || null;
        if (!inferredCityId && Array.isArray(world.heroes)) {
          const hero = world.heroes.find(function(h) { return h && h.id === entry.subjectId; });
          if (hero && hero.development && hero.development.activityLock && hero.development.activityLock.cityId) {
            inferredCityId = hero.development.activityLock.cityId;
          }
        }
        if (!inferredCityId) {
          const ownerCities = ownedCitiesByPlayer[entry.ownerId] || [];
          if (ownerCities.length === 1) inferredCityId = ownerCities[0].id;
        }
        if (entry.fundingCityId === undefined) entry.fundingCityId = inferredCityId;
        if (entry.serviceCityId === undefined) entry.serviceCityId = inferredCityId;
      }
      list.push(entry);
    }
  }

  // Ensure primary player queues exist first
  const primaryResQ = getPlayerResearchQueue(p, primaryPid, primaryPid);
  const primaryTrnQ = getPlayerTrainingQueue(p, primaryPid, primaryPid);

  // If legacy researchQueue was a separate object (e.g. after JSON.parse), merge its entries cleanly
  if (p.researchQueue && p.researchQueue !== primaryResQ) {
    const legActive = Array.isArray(p.researchQueue.activeItems) ? p.researchQueue.activeItems : [];
    const legPending = Array.isArray(p.researchQueue.pendingItems) ? p.researchQueue.pendingItems : [];
    for (let i = 0; i < legActive.length; i++) {
      const e = legActive[i];
      if (!e || typeof e !== 'object') continue;
      const q = getPlayerResearchQueue(p, e.ownerId || primaryPid, primaryPid);
      mergeResearchEntry(q, e, true);
    }
    for (let i = 0; i < legPending.length; i++) {
      const e = legPending[i];
      if (!e || typeof e !== 'object') continue;
      const q = getPlayerResearchQueue(p, e.ownerId || primaryPid, primaryPid);
      mergeResearchEntry(q, e, false);
    }
    if (typeof p.researchQueue.capacity === 'number' && p.researchQueue.capacity > primaryResQ.capacity) {
      primaryResQ.capacity = p.researchQueue.capacity;
    }
  }

  // Backfill fundingCityId on already-present researchQueues entries (idempotent)
  const rqKeys = Object.keys(p.researchQueues);
  for (let i = 0; i < rqKeys.length; i++) {
    const rq = _normalizeQueueObject(p.researchQueues[rqKeys[i]], createPlayerResearchQueue, rqKeys[i]);
    p.researchQueues[rqKeys[i]] = rq;
    const ownerCities = ownedCitiesByPlayer[rqKeys[i]] || [];
    for (let a = 0; a < rq.activeItems.length; a++) {
      const e = rq.activeItems[a];
      if (e && e.fundingCityId === undefined) e.fundingCityId = ownerCities.length === 1 ? ownerCities[0].id : null;
    }
    for (let pe = 0; pe < rq.pendingItems.length; pe++) {
      const e = rq.pendingItems[pe];
      if (e && e.fundingCityId === undefined) e.fundingCityId = ownerCities.length === 1 ? ownerCities[0].id : null;
    }
  }

  // If legacy trainingQueue was a separate object (e.g. after JSON.parse), merge its entries cleanly
  if (p.trainingQueue && p.trainingQueue !== primaryTrnQ) {
    const legActive = Array.isArray(p.trainingQueue.activeItems) ? p.trainingQueue.activeItems : [];
    const legPending = Array.isArray(p.trainingQueue.pendingItems) ? p.trainingQueue.pendingItems : [];
    for (let i = 0; i < legActive.length; i++) {
      const e = legActive[i];
      if (!e || typeof e !== 'object') continue;
      const q = getPlayerTrainingQueue(p, e.ownerId || primaryPid, primaryPid);
      mergeTrainingEntry(q, e, true);
    }
    for (let i = 0; i < legPending.length; i++) {
      const e = legPending[i];
      if (!e || typeof e !== 'object') continue;
      const q = getPlayerTrainingQueue(p, e.ownerId || primaryPid, primaryPid);
      mergeTrainingEntry(q, e, false);
    }
    if (typeof p.trainingQueue.capacity === 'number' && p.trainingQueue.capacity > primaryTrnQ.capacity) {
      primaryTrnQ.capacity = p.trainingQueue.capacity;
    }
  }

  // Backfill fundingCityId/serviceCityId on already-present trainingQueues entries (idempotent)
  const tqKeys = Object.keys(p.trainingQueues);
  for (let i = 0; i < tqKeys.length; i++) {
    const tq = _normalizeQueueObject(p.trainingQueues[tqKeys[i]], createPlayerTrainingQueue, tqKeys[i]);
    p.trainingQueues[tqKeys[i]] = tq;
    const ownerCities = ownedCitiesByPlayer[tqKeys[i]] || [];
    const fillTrn = function(list) {
      for (let idx = 0; idx < list.length; idx++) {
        const e = list[idx];
        if (!e) continue;
        if (e.fundingCityId === undefined || e.serviceCityId === undefined) {
          let inferred = e.fundingCityId || e.serviceCityId || null;
          if (!inferred && Array.isArray(world.heroes)) {
            const hero = world.heroes.find(function(h) { return h && h.id === e.subjectId; });
            if (hero && hero.development && hero.development.activityLock && hero.development.activityLock.cityId) {
              inferred = hero.development.activityLock.cityId;
            }
          }
          if (!inferred && ownerCities.length === 1) inferred = ownerCities[0].id;
          if (e.fundingCityId === undefined) e.fundingCityId = inferred;
          if (e.serviceCityId === undefined) e.serviceCityId = inferred;
        }
      }
    };
    fillTrn(tq.activeItems);
    fillTrn(tq.pendingItems);
  }

  // Re-alias primary player legacy fields to canonical per-player queue objects
  p.researchQueue = p.researchQueues[primaryPid];
  p.trainingQueue = p.trainingQueues[primaryPid];

  const simNow = (world.clock && typeof world.clock.simTimeMs === 'number') ? world.clock.simTimeMs : 0;
  if (typeof p.lastAccrualAtMsByPlayer[primaryPid] !== 'number' || !isFinite(p.lastAccrualAtMsByPlayer[primaryPid])) {
    p.lastAccrualAtMsByPlayer[primaryPid] = (typeof p.lastAccrualAtMs === 'number' && isFinite(p.lastAccrualAtMs)) ? p.lastAccrualAtMs : simNow;
  }
  p.schemaVersion = '1.1.0';
  return p;
}

export function ensureProgressionState(world) {
  if (!world) return null;
  if (!world.progression || typeof world.progression !== 'object') {
    world.progression = createDefaultProgressionState(world.clock ? world.clock.simTimeMs : 0);
  }
  const p = world.progression;
  const primaryPid = (world.player && world.player.id) || 'player_1';
  if (!p.currencyLedger) p.currencyLedger = createCurrencyLedgerState();
  if (!p.researchProgress) p.researchProgress = {};
  if (!p.trainingInstances) p.trainingInstances = {};
  if (!p.researchQueue) p.researchQueue = createPlayerResearchQueue(primaryPid, 1);
  if (!p.trainingQueue) p.trainingQueue = createPlayerTrainingQueue(primaryPid, 1);
  if (!p.researchQueues || typeof p.researchQueues !== 'object') {
    p.researchQueues = {};
  }
  if (!p.trainingQueues || typeof p.trainingQueues !== 'object') {
    p.trainingQueues = {};
  }
  if (!p.researchQueues[primaryPid]) {
    p.researchQueues[primaryPid] = _normalizeQueueObject(p.researchQueue, createPlayerResearchQueue, primaryPid);
  }
  if (!p.trainingQueues[primaryPid]) {
    p.trainingQueues[primaryPid] = _normalizeQueueObject(p.trainingQueue, createPlayerTrainingQueue, primaryPid);
  }
  p.researchQueue = p.researchQueues[primaryPid];
  p.trainingQueue = p.trainingQueues[primaryPid];
  if (!p.lastAccrualAtMsByPlayer || typeof p.lastAccrualAtMsByPlayer !== 'object') {
    p.lastAccrualAtMsByPlayer = {};
  }
  if (typeof p.lastAccrualAtMsByPlayer[primaryPid] !== 'number' || !isFinite(p.lastAccrualAtMsByPlayer[primaryPid])) {
    p.lastAccrualAtMsByPlayer[primaryPid] = typeof p.lastAccrualAtMs === 'number' ? p.lastAccrualAtMs : (world.clock ? world.clock.simTimeMs : 0);
  }
  if (!Array.isArray(p.contributions)) p.contributions = [];
  if (!p.organizations) p.organizations = { guilds: {}, alliances: {}, playerGuildId: null, playerAllianceId: null };
  if (!p.organizations.guilds) p.organizations.guilds = {};
  if (!p.organizations.alliances) p.organizations.alliances = {};
  if (!p.completedMilestones) p.completedMilestones = {};
  if (!Array.isArray(p.earnedTitles)) p.earnedTitles = [];
  if (!Array.isArray(p.archivedTreeIds)) p.archivedTreeIds = [];
  if (!p.discoveries) p.discoveries = {};
  if (!p.alignment) p.alignment = { godId: null, godName: null, godTags: [] };
  if (!p.configOverrides || typeof p.configOverrides !== 'object') p.configOverrides = {};
  if (typeof p.lastWallClockAtMs !== 'number') p.lastWallClockAtMs = Date.now();
  if (!p.antiAbuseCounters) p.antiAbuseCounters = {};
  return p;
}
