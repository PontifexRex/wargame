// Narrowly Scoped Transaction-Local Hydration & Dehydration Adapter (MCF-03 / AT-F04.1)
// Rehydrates ONLY the locked campaign metadata + actor's campaign_player row + actor's locked cities
// + actor's pending scheduled_jobs into an isolated, disposable unit-of-work state object
// so shared engine rules (commandBus, queues, stateProjection) run with zero global mutable state.

import crypto from 'node:crypto';
import { createHostRuntime, createMemoryStorage } from '../../src/core/hostRuntime.js';
import { createSimulationScheduler } from '../../src/wargame/engine/scheduler.js';
import { createWorldEventStream } from '../../src/wargame/engine/eventStream.js';
import { syncAllCityBuildQueueMirrors } from '../../src/wargame/engine/state.js';
import { CAMPAIGN_PHASES, WARGAME_VIEWS, WARGAME_SCHEMA_VERSION } from '../../src/wargame/constants.js';

function _clone(val) {
  return val === undefined ? undefined : JSON.parse(JSON.stringify(val));
}

export function hydrateScopedUnitOfWork({
  campaignRow,
  playerRow,
  cityRows,
  pendingJobRows,
  simTimeMs,
  wallNowMs
}) {
  const campaignId = campaignRow.campaign_id;
  const playerId = playerRow.player_id;
  const worldConfig = _clone(campaignRow.world_config || {});

  // Cryptographically unpredictable server ID generator (never Math.random!)
  const runtime = createHostRuntime({
    remoteHost: true,
    clock: { now: () => wallNowMs },
    rng: {
      next: () => {
        const buf = crypto.randomBytes(6);
        return buf.readUIntBE(0, 6) / 0x1000000000000;
      }
    },
    idGen: {
      nextId: (prefix) => {
        const clean = (typeof prefix === 'string' && prefix.trim()) ? prefix.trim() : 'id';
        return clean + '_' + crypto.randomBytes(6).toString('hex');
      }
    },
    storage: createMemoryStorage()
  });

  const scheduler = createSimulationScheduler();
  const initialJobIds = new Set();
  const pendingJobs = Array.isArray(pendingJobRows) ? pendingJobRows : [];
  const hydratedJobObjs = [];
  for (let i = 0; i < pendingJobs.length; i++) {
    const jr = pendingJobs[i];
    initialJobIds.add(jr.job_id);
    const startMs = Number((jr.payload && jr.payload.startSimTimeMs) || 0);
    const dueMs = Number(jr.due_sim_time_ms);
    hydratedJobObjs.push({
      jobId: jr.job_id,
      jobType: jr.job_type,
      ownerId: jr.city_id || null,
      startSimTimeMs: startMs,
      dueSimTimeMs: dueMs,
      durationMs: Math.max(1, dueMs - startMs),
      seq: Number(jr.seq),
      payload: _clone(jr.payload || {})
    });
  }
  scheduler.hydrateJobs(hydratedJobObjs);

  const eventStream = createWorldEventStream(500, { clockNow: () => wallNowMs });
  const citiesMap = {};
  const sortedCities = Array.isArray(cityRows) ? cityRows : [];
  for (let i = 0; i < sortedCities.length; i++) {
    const cr = sortedCities[i];
    citiesMap[cr.city_id] = {
      id: cr.city_id,
      ownerPlayerId: cr.owner_player_id,
      name: cr.name,
      x: Number(cr.x),
      y: Number(cr.y),
      level: Number(cr.level || 1),
      foundedAtSimMs: Number(cr.founded_at_sim_ms || 0),
      civicInstanceId: cr.civic_instance_id || null,
      stockpile: _clone(cr.stockpile || {}),
      buildings: _clone(cr.buildings || {}),
      plots: _clone(cr.plots || []),
      population: _clone(cr.population || { current: 5, max: 10, growthProgress: 0, starving: false, starveTicks: 0 }),
      craftingQueue: _clone(cr.crafting_queue || []),
      recruitmentQueue: _clone(cr.recruitment_queue || []),
      troopTrainingQueue: _clone(cr.troop_training_queue || []),
      accountingLog: _clone(cr.accounting_log || []),
      storage: _clone((cr.storage_meta && cr.storage_meta.storage) || { id: 'city_storage_' + cr.city_id, name: cr.name + ' Vault', capacity: 200, items: [] }),
      provisions: _clone((cr.storage_meta && cr.storage_meta.provisions) || { potions: 0, recalls: 0 }),
      gems: _clone((cr.storage_meta && cr.storage_meta.gems) || { ruby: 0, emerald: 0, sapphire: 0, topaz: 0, void_diamond: 0 }),
      buildQueue: [],
      maxBuildQueueSlots: 3,
      selectedPlotIndex: 27,
      _dbVersion: Number(cr.version || 1)
    };
  }

  const constructionQueues = {};
  constructionQueues[playerId] = _clone(playerRow.construction_queue || []);

  const state = {
    schemaVersion: campaignRow.schema_version || WARGAME_SCHEMA_VERSION,
    campaignPhase: CAMPAIGN_PHASES.CITY_ESTABLISHED,
    activeView: WARGAME_VIEWS.CITY,
    world: {
      id: campaignId,
      campaignId: campaignId,
      name: campaignRow.name,
      seedCode: campaignRow.seed_code,
      player: {
        id: playerId,
        houseName: playerRow.house_name
      },
      clock: {
        simTimeMs: Number(simTimeMs),
        paused: Boolean(campaignRow.clock_paused),
        speedMultiplier: Number(campaignRow.clock_speed_multiplier || 1.0),
        lastRealTimestamp: Number(wallNowMs)
      },
      cities: citiesMap,
      activeCityId: sortedCities.length > 0 ? sortedCities[0].city_id : null,
      constructionQueues: constructionQueues,
      constructionQueueConfig: _clone(worldConfig.constructionQueueConfig || { maxConcurrency: 1, maxQueueSlots: 3 }),
      scopedSettings: _clone(worldConfig.scopedSettings || { universe: {}, world: {}, player: {}, city: {}, building: {} }),
      progression: _clone(playerRow.progression || {}),
      tasks: _clone(playerRow.tasks || {}),
      heroes: [],
      parties: [],
      troopGroups: [],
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
      footprintClaims: {},
      stats: { skirmishesWon: 0, expeditionsBanked: 0, troopsTrained: 0 }
    }
  };

  syncAllCityBuildQueueMirrors(state);

  return {
    state,
    runtime,
    scheduler,
    eventStream,
    initialJobIds
  };
}

// Compute scheduler job diff (created/updated pending jobs vs cancelled/removed jobs)
export function diffScheduledJobs(initialJobIds, scheduler, campaignId, ownerPlayerId, nextJobSeqStart) {
  const currentJobs = scheduler.serializeJobs();
  const currentIds = new Set();
  const upsertJobs = [];
  let nextSeq = Number(nextJobSeqStart || 1);

  for (let i = 0; i < currentJobs.length; i++) {
    const j = currentJobs[i];
    if (!j || !j.jobId) continue;
    currentIds.add(j.jobId);
    const isNew = !initialJobIds.has(j.jobId);
    const seqVal = isNew ? (nextSeq++) : Number(j.seq || nextSeq++);
    const p = j.payload || {};
    upsertJobs.push({
      jobId: j.jobId,
      campaignId: campaignId,
      ownerPlayerId: ownerPlayerId,
      cityId: p.cityId || '',
      jobType: j.jobType,
      queueItemId: p.queueItemId || null,
      dueSimTimeMs: Number(j.dueSimTimeMs),
      seq: seqVal,
      payload: Object.assign({}, p, { startSimTimeMs: Number(j.startSimTimeMs || 0) })
    });
  }

  const cancelledJobIds = [];
  for (const oldId of initialJobIds) {
    if (!currentIds.has(oldId)) {
      cancelledJobIds.push(oldId);
    }
  }

  return { upsertJobs, cancelledJobIds, nextJobSeq: nextSeq };
}
