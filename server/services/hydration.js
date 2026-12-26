// Narrowly Scoped Transaction-Local Hydration & Dehydration Adapter (MCF-03 / AT-F04.1)
// Rehydrates ONLY the locked campaign metadata + actor's campaign_player row + actor's locked cities
// + actor's pending scheduled_jobs into an isolated, disposable unit-of-work state object
// so shared engine rules (commandBus, queues, stateProjection) run with zero global mutable state.

import crypto from 'node:crypto';
import { createHostRuntime, createMemoryStorage } from '../../src/core/hostRuntime.js';
import { createSimulationScheduler } from '../../src/wargame/engine/scheduler.js';
import { createWorldEventStream } from '../../src/wargame/engine/eventStream.js';
import { syncAllCityBuildQueueMirrors } from '../../src/wargame/engine/state.js';
import { migrateLegacyTroopBatches } from '../../src/wargame/engine/queues.js';
import { ensureProgressionState, getPlayerResearchQueue, getPlayerTrainingQueue } from '../../src/progression/progressionState.js';

export const HERO_TRAINING_JOB_TYPE = 'HERO_TRAINING_COMPLETE';
import { CAMPAIGN_PHASES, WARGAME_VIEWS, WARGAME_SCHEMA_VERSION, BASE_MAX_HERO_ROSTER } from '../../src/wargame/constants.js';
import {
  hydrateHeroRow,
  hydratePartyRow,
  getCityVaultFromRow,
  getCityProvisionsFromRow,
  getCityGemsFromRow
} from './heroService.js';

function _clone(val) {
  return val === undefined ? undefined : JSON.parse(JSON.stringify(val));
}

export function hydrateScopedUnitOfWork({
  campaignRow,
  playerRow,
  cityRows,
  pendingJobRows,
  inventoryRows = [],
  entitlementRows = [],
  activeArmyRows = [],
  heroRows = [],
  partyRows = [],
  activeHeroPartyRows = [],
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
  const troopGroups = [];
  const sortedCities = Array.isArray(cityRows) ? cityRows : [];
  for (let i = 0; i < sortedCities.length; i++) {
    const cr = sortedCities[i];
    const cityTroops = _clone(cr.troop_groups || []);
    if (Array.isArray(cityTroops)) {
      for (let ti = 0; ti < cityTroops.length; ti++) {
        if (cityTroops[ti] && (cityTroops[ti].count || 0) > 0) {
          troopGroups.push(cityTroops[ti]);
        }
      }
    }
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
      productionCarry: _clone((cr.economy_carry && cr.economy_carry.productionCarry) || { wood: 0, stone: 0, food: 0, gold: 0, water: 0, ore: 0 }),
      sustenanceCarry: _clone((cr.economy_carry && cr.economy_carry.sustenanceCarry) || { food: 0, water: 0 }),
      craftingQueue: _clone(cr.crafting_queue || []),
      recruitmentQueue: _clone(cr.recruitment_queue || []),
      troopTrainingQueue: _clone(cr.troop_training_queue || []),
      accountingLog: _clone(cr.accounting_log || []),
      storage: getCityVaultFromRow(cr),
      provisions: getCityProvisionsFromRow(cr),
      gems: getCityGemsFromRow(cr),
      buildQueue: [],
      maxBuildQueueSlots: 3,
      selectedPlotIndex: 27,
      _dbVersion: Number(cr.version || 1)
    };
  }

  // Hydrate active owned deployed field armies & their troop groups so getCityTroopCapacityUsage
  // counts deployed troops once against their homeCityId across all reads and writes (AT-F04.4A).
  const hydratedArmyUnits = [];
  const armiesArr = Array.isArray(activeArmyRows) ? activeArmyRows : [];
  for (let ai = 0; ai < armiesArr.length; ai++) {
    const ar = armiesArr[ai];
    if (!ar || !ar.alive || ar.reintegrated || ar.unit_type !== 'army') continue;
    hydratedArmyUnits.push({
      id: ar.unit_id,
      ownerPlayerId: ar.owner_player_id,
      unitType: 'army',
      homeCityId: ar.origin_city_id || null,
      alive: true,
      reintegrated: false,
      status: ar.status || 'idle',
      stayDeployed: Boolean(ar.stay_deployed)
    });
    const aGroups = _clone(ar.troop_groups || []);
    if (Array.isArray(aGroups)) {
      for (let gi = 0; gi < aGroups.length; gi++) {
        const ag = aGroups[gi];
        if (ag && (ag.count || 0) > 0) {
          troopGroups.push(Object.assign({}, ag, {
            locationType: 'army',
            locationId: ar.unit_id
          }));
        }
      }
    }
  }

  // Hydrate active owned hero parties so isHeroPresentAtCity and city services enforce exact physical presence (AT-F04.5A)
  const heroPartyArr = Array.isArray(activeHeroPartyRows) ? activeHeroPartyRows : [];
  for (let hi = 0; hi < heroPartyArr.length; hi++) {
    const hr = heroPartyArr[hi];
    if (!hr || !hr.alive || hr.unit_type !== 'hero_party') continue;
    hydratedArmyUnits.push({
      id: hr.unit_id,
      partyId: hr.unit_id,
      ownerPlayerId: hr.owner_player_id,
      unitType: 'hero_party',
      name: hr.name || 'Vanguard Party',
      leaderHeroId: hr.leader_hero_id || null,
      heroClassId: hr.hero_class_id || 'adventurer',
      homeCityId: hr.origin_city_id || null,
      x: Number(hr.x),
      y: Number(hr.y),
      alive: true,
      status: hr.status || 'idle',
      cargo: _clone(hr.cargo || {}),
      skirmishStranded: Boolean(hr.skirmish_stranded)
    });
  }

  const hydratedHeroes = (Array.isArray(heroRows) ? heroRows : []).map(hydrateHeroRow).filter(Boolean);
  const hydratedParties = (Array.isArray(partyRows) ? partyRows : []).map(hydratePartyRow).filter(Boolean);
  const rawRoster = (playerRow && playerRow.roster_meta && typeof playerRow.roster_meta === 'object')
    ? _clone(playerRow.roster_meta)
    : {};
  const hydratedRoster = {
    maxHeroes: Math.max(1, Number(rawRoster.maxHeroes || BASE_MAX_HERO_ROSTER || 3)),
    overallLeaderHeroId: rawRoster.overallLeaderHeroId || (hydratedHeroes.length > 0 ? hydratedHeroes[0].id : null)
  };
  const rawStats = (playerRow && playerRow.player_stats && typeof playerRow.player_stats === 'object')
    ? _clone(playerRow.player_stats)
    : {};
  const hydratedStats = Object.assign({
    heroesRecruited: 0,
    skirmishesWon: 0,
    totalUnitSteps: 0,
    expeditionsBanked: 0,
    troopsTrained: 0
  }, rawStats);

  const constructionQueues = {};
  constructionQueues[playerId] = _clone(playerRow.construction_queue || []);

  const inventoryStacks = {};
  const invArr = Array.isArray(inventoryRows) ? inventoryRows : [];
  for (let i = 0; i < invArr.length; i++) {
    const ir = invArr[i];
    if (!ir || !ir.item_key) continue;
    inventoryStacks[ir.item_key] = {
      itemKey: ir.item_key,
      itemType: ir.item_type || 'accelerator',
      category: ir.category,
      durationSec: Number(ir.duration_sec),
      quantity: Number(ir.quantity || 0)
    };
  }
  const entitlements = {};
  const entArr = Array.isArray(entitlementRows) ? entitlementRows : [];
  for (let i = 0; i < entArr.length; i++) {
    const er = entArr[i];
    if (!er || !er.entitlement_key) continue;
    entitlements[er.entitlement_key] = {
      entitlementKey: er.entitlement_key,
      configVersion: er.config_version,
      grantedAt: er.granted_at ? new Date(er.granted_at).toISOString() : null,
      metadata: _clone(er.metadata || {})
    };
  }

  const hasCursor = playerRow && playerRow.last_accrual_sim_ms !== undefined && playerRow.last_accrual_sim_ms !== null;
  const cursorSimMs = hasCursor ? Number(playerRow.last_accrual_sim_ms) : Number(simTimeMs);
  const startClockSimMs = campaignRow.clock_paused
    ? Number(simTimeMs)
    : Math.min(Number(simTimeMs), Math.max(0, cursorSimMs));
  const nextTickMs = (playerRow && playerRow.next_resource_tick_ms !== undefined && playerRow.next_resource_tick_ms !== null && Number(playerRow.next_resource_tick_ms) > 0)
    ? Number(playerRow.next_resource_tick_ms)
    : ((Math.floor(Math.max(0, startClockSimMs) / 5000) + 1) * 5000);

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
        houseName: playerRow.house_name,
        inventoryStacks: inventoryStacks,
        entitlements: entitlements
      },
      clock: {
        simTimeMs: startClockSimMs,
        nextResourceTickMs: nextTickMs,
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
      heroes: hydratedHeroes,
      parties: hydratedParties,
      roster: hydratedRoster,
      troopGroups: troopGroups,
      overworld: {
        width: 56,
        height: 40,
        tiles: [],
        explored: [],
        units: hydratedArmyUnits,
        pois: [],
        hostiles: [],
        militaryTargets: []
      },
      footprintClaims: {},
      stats: hydratedStats
    }
  };

  ensureProgressionState(state.world);
  if (state.world.progression && typeof state.world.progression === 'object') {
    const prog = state.world.progression;
    if (!prog.lastAccrualAtMsByPlayer || typeof prog.lastAccrualAtMsByPlayer !== 'object' || Array.isArray(prog.lastAccrualAtMsByPlayer)) {
      prog.lastAccrualAtMsByPlayer = {};
    }
    const anchorMs = Number(playerRow.last_accrual_sim_ms || 0);
    if (typeof prog.lastAccrualAtMsByPlayer[playerId] !== 'number' || !isFinite(prog.lastAccrualAtMsByPlayer[playerId])) {
      prog.lastAccrualAtMsByPlayer[playerId] = anchorMs;
    }
    if (typeof prog.lastAccrualAtMs !== 'number' || !isFinite(prog.lastAccrualAtMs) || prog.lastAccrualAtMs < prog.lastAccrualAtMsByPlayer[playerId]) {
      prog.lastAccrualAtMs = prog.lastAccrualAtMsByPlayer[playerId];
    }
  }
  syncAllCityBuildQueueMirrors(state);
  // GD09-11: Lossless idempotent migration of any legacy partial per-unit military batches on hydration
  const legacyMigration = migrateLegacyTroopBatches(state, scheduler);

  return {
    state,
    runtime,
    scheduler,
    eventStream,
    initialJobIds,
    legacyMigration
  };
}

// Keep durable RESEARCH_COMPLETE scheduled_jobs strictly synchronized with active unpaused research
// so zero-client scheduler discovery completes research on time without double advancement.
export function syncResearchScheduledJobs(uow) {
  if (!uow || !uow.state || !uow.state.world || !uow.scheduler) return;
  const world = uow.state.world;
  const playerId = world.player && world.player.id;
  if (!playerId) return;
  const prog = ensureProgressionState(world);
  const rq = getPlayerResearchQueue(prog, playerId, playerId);
  const activeItems = (rq && Array.isArray(rq.activeItems)) ? rq.activeItems : [];

  const desiredJobIds = new Set();
  for (let i = 0; i < activeItems.length; i++) {
    const entry = activeItems[i];
    if (!entry || entry.status !== 'active') continue;
    const jobId = 'research_' + playerId + '_' + entry.queueEntryId;
    desiredJobIds.add(jobId);
    const remMs = Math.max(0, Number(entry.effectiveDurationMs || 0) - Number(entry.elapsedMs || 0));
    const tickAnchor = (typeof entry.lastTickAt === 'number' && isFinite(entry.lastTickAt))
      ? entry.lastTickAt
      : Number(world.clock.simTimeMs || 0);
    const dueMs = Math.ceil(tickAnchor + remMs);
    // Replace existing entry in min-heap if dueSimTimeMs changed (e.g. after accelerator use or resume)
    const existing = uow.scheduler.serializeJobs().find((j) => j && j.jobId === jobId) || null;
    if (!existing || Number(existing.dueSimTimeMs) !== dueMs) {
      if (existing) uow.scheduler.cancelJob(jobId);
      uow.scheduler.scheduleJob({
        jobId: jobId,
        jobType: 'RESEARCH_COMPLETE',
        ownerId: playerId,
        startSimTimeMs: Number(entry.startedAt || 0),
        dueSimTimeMs: dueMs,
        payload: {
          cityId: entry.fundingCityId || '',
          queueItemId: entry.queueEntryId,
          researchItemId: entry.researchItemId
        }
      });
    }
  }

  // Cancel any stale RESEARCH_COMPLETE jobs whose entry is now paused, cancelled, or completed
  const currentJobs = uow.scheduler.serializeJobs();
  for (let i = 0; i < currentJobs.length; i++) {
    const j = currentJobs[i];
    if (j && j.jobType === 'RESEARCH_COMPLETE' && !desiredJobIds.has(j.jobId)) {
      uow.scheduler.cancelJob(j.jobId);
    }
  }
}

// Keep durable HERO_TRAINING_COMPLETE scheduled_jobs strictly synchronized with active hero training courses
// so zero-client scheduler discovery completes courses on time without double advancement (AT-F04.6A).
export function syncTrainingScheduledJobs(uow) {
  if (!uow || !uow.state || !uow.state.world || !uow.scheduler) return;
  const world = uow.state.world;
  const playerId = world.player && world.player.id;
  if (!playerId) return;
  const prog = ensureProgressionState(world);
  const tq = getPlayerTrainingQueue(prog, playerId, playerId);
  const activeItems = (tq && Array.isArray(tq.activeItems)) ? tq.activeItems : [];

  const desiredJobIds = new Set();
  for (let i = 0; i < activeItems.length; i++) {
    const entry = activeItems[i];
    if (!entry || entry.status !== 'active') continue;
    const jobId = 'hero_train_' + playerId + '_' + entry.queueEntryId;
    desiredJobIds.add(jobId);
    const remMs = Math.max(0, Number(entry.effectiveDurationMs || 0) - Number(entry.elapsedMs || 0));
    const tickAnchor = (typeof entry.lastTickAt === 'number' && isFinite(entry.lastTickAt))
      ? entry.lastTickAt
      : Number(world.clock.simTimeMs || 0);
    const dueMs = Math.ceil(tickAnchor + remMs);
    const existing = uow.scheduler.serializeJobs().find((j) => j && j.jobId === jobId) || null;
    if (!existing || Number(existing.dueSimTimeMs) !== dueMs) {
      if (existing) uow.scheduler.cancelJob(jobId);
      uow.scheduler.scheduleJob({
        jobId: jobId,
        jobType: HERO_TRAINING_JOB_TYPE,
        ownerId: playerId,
        startSimTimeMs: Number(entry.startedAt || 0),
        dueSimTimeMs: dueMs,
        payload: {
          cityId: entry.serviceCityId || entry.fundingCityId || '',
          queueItemId: entry.queueEntryId,
          heroId: entry.subjectId || '',
          trainingDefinitionId: entry.trainingDefinitionId || ''
        }
      });
    }
  }

  const currentJobs = uow.scheduler.serializeJobs();
  for (let i = 0; i < currentJobs.length; i++) {
    const j = currentJobs[i];
    if (j && j.jobType === HERO_TRAINING_JOB_TYPE && !desiredJobIds.has(j.jobId)) {
      uow.scheduler.cancelJob(j.jobId);
    }
  }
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
