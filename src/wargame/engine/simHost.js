// Authoritative Wargame Simulation Host (SimHost)
// Encapsulates State Store, Min-Heap Priority Queue Scheduler, Replayable WorldEventStream & CommandBus.
// Provides a clean LocalLoopback / WebSocket-ready boundary for UI clients and deterministic tests.

import { createWorldEventStream } from './eventStream.js';
import { createSimulationScheduler } from './scheduler.js';
import {
  createTitleScreenState,
  saveWargameState,
  loadWargameState,
  hasSavedWargameCampaign,
  peekSavedCampaignSummary
} from './state.js';
import { dispatchWargameCommand, advanceSimulationClock, applyOfflineSimulationCatchUp } from './commandBus.js';
import { migrateLegacyTroopBatches } from './queues.js';
import { evaluateTaskDAG } from './taskEngine.js';
import { createDefaultGameState, hydrateDungeonWorldSnapshot } from '../../engine/state.js';
import { createHostRuntime } from '../../core/hostRuntime.js';

export function createWargameSimHost(initialState = null, options = null) {
  const opts = options || {};
  const runtime = opts.runtime || createHostRuntime(opts);
  const state = initialState || createTitleScreenState();
  const scheduler = createSimulationScheduler();
  const eventStream = createWorldEventStream(500, { clockNow: runtime.clock.now });
  let attachedDungeonState = null;

  function attachDungeonState(dungeonStateRef) {
    attachedDungeonState = dungeonStateRef || null;
  }

  function resetAttachedDungeonState() {
    if (!attachedDungeonState) return;
    const fresh = createDefaultGameState();
    Object.keys(attachedDungeonState).forEach(function(k) { delete attachedDungeonState[k]; });
    Object.assign(attachedDungeonState, fresh);
  }

  function dispatch(commandEnvelope) {
    return dispatchWargameCommand(commandEnvelope, state, scheduler, eventStream, runtime);
  }

  function stepClock(deltaRealMs, stepOpts) {
    return advanceSimulationClock(deltaRealMs, state, scheduler, eventStream, stepOpts);
  }

  function save() {
    return saveWargameState(state, scheduler, attachedDungeonState, {
      storage: runtime.storage,
      nowMs: runtime.clock.now()
    });
  }

  function surfaceUnitsOnWorld(worldObj) {
    if (!worldObj || !worldObj.overworld || !Array.isArray(worldObj.overworld.units)) return;
    const pois = Array.isArray(worldObj.overworld.pois) ? worldObj.overworld.pois : [];
    for (let i = 0; i < worldObj.overworld.units.length; i++) {
      const u = worldObj.overworld.units[i];
      if (!u || !u.alive || u.status !== 'in_dungeon') continue;
      const poiId = u.activeDungeonPoiId || u.dungeonPoiId || null;
      if (poiId) {
        const poi = pois.find(function(p) { return p && p.id === poiId; });
        if (poi && typeof poi.x === 'number' && typeof poi.y === 'number') {
          u.x = poi.x;
          u.y = poi.y;
        }
      }
      u.status = 'idle';
      u.marchPlan = null;
      u.movePlan = null;
      u.activeJobId = null;
      u.activeDungeonPoiId = null;
      u.activeDungeonId = null;
      u.dungeonPoiId = null;
    }
  }

  function load() {
    // Phase 1: Stage & validate campaign state without mutating live state or scheduler
    const loaded = loadWargameState(null, { deferSchedulerHydrate: true, storage: runtime.storage });
    if (!loaded) return false;

    // Phase 2: Stage dungeon-world hydration into an isolated sandbox before committing
    let stagedDungeon = null;
    if (attachedDungeonState) {
      stagedDungeon = createDefaultGameState();
      if (loaded.world && loaded.world.dungeonWorld) {
        const hRes = hydrateDungeonWorldSnapshot(loaded.world.dungeonWorld, stagedDungeon);
        if (!hRes || !hRes.ok) {
          // Deterministic fallback: discard corrupt dungeon slice and safely surface any in_dungeon unit
          stagedDungeon = createDefaultGameState();
          loaded.world.dungeonWorld = null;
          surfaceUnitsOnWorld(loaded.world);
        } else if (stagedDungeon.wargameSession && stagedDungeon.wargameSession.active) {
          // Verify matching in_dungeon unit exists and is alive
          const targetUnitId = stagedDungeon.wargameSession.partyUnitId;
          const units = (loaded.world.overworld && Array.isArray(loaded.world.overworld.units))
            ? loaded.world.overworld.units : [];
          const matchUnit = units.find(function(u) {
            return u && u.alive && u.id === targetUnitId && u.status === 'in_dungeon';
          });
          if (!matchUnit) {
            stagedDungeon.wargameSession.active = false;
            stagedDungeon.inGuild = true;
            surfaceUnitsOnWorld(loaded.world);
          }
        }
      }
    }

    // Phase 3: Atomic commit with rollback guard
    const prevStateBackup = {};
    Object.keys(state).forEach(function(k) { prevStateBackup[k] = state[k]; });
    const prevJobsBackup = scheduler.serializeJobs();
    const prevDungeonBackup = attachedDungeonState ? {} : null;
    if (attachedDungeonState) {
      Object.keys(attachedDungeonState).forEach(function(k) { prevDungeonBackup[k] = attachedDungeonState[k]; });
    }

    try {
      Object.keys(state).forEach(function(k) { delete state[k]; });
      Object.assign(state, loaded);

      const stagedJobs = (loaded.world && Array.isArray(loaded.world.scheduledJobs))
        ? loaded.world.scheduledJobs
        : [];
      scheduler.hydrateJobs(stagedJobs);

      // GD09-11: Lossless idempotent migration of any legacy partial per-unit military batches before catch-up
      migrateLegacyTroopBatches(state, scheduler);

      if (attachedDungeonState && stagedDungeon) {
        Object.keys(attachedDungeonState).forEach(function(k) { delete attachedDungeonState[k]; });
        Object.assign(attachedDungeonState, stagedDungeon);
      }

      // Chronological, monotonic, bounded offline catch-up on authoritative sim clock (TR-02 §2.2)
      applyOfflineSimulationCatchUp(state, scheduler, eventStream, runtime.clock.now());

      evaluateTaskDAG(state, eventStream);
      return true;
    } catch (err) {
      // Roll back live state, scheduler, and dungeon state on unexpected commit failure
      Object.keys(state).forEach(function(k) { delete state[k]; });
      Object.assign(state, prevStateBackup);
      scheduler.hydrateJobs(prevJobsBackup);
      if (attachedDungeonState && prevDungeonBackup) {
        Object.keys(attachedDungeonState).forEach(function(k) { delete attachedDungeonState[k]; });
        Object.assign(attachedDungeonState, prevDungeonBackup);
      }
      return false;
    }
  }

  return {
    state: state,
    scheduler: scheduler,
    eventStream: eventStream,
    runtime: runtime,
    attachDungeonState: attachDungeonState,
    resetAttachedDungeonState: resetAttachedDungeonState,
    dispatch: dispatch,
    stepClock: stepClock,
    save: save,
    load: load,
    hasSavedCampaign: function() { return hasSavedWargameCampaign({ storage: runtime.storage }); },
    peekSavedSummary: function() { return peekSavedCampaignSummary({ storage: runtime.storage }); }
  };
}
