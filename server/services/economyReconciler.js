// =============================================================================
// Authoritative Event-Boundary & Bounded-Step Economy Reconciler (AT-F04.2A)
// Preserves 100% parity with shared 5s processResourceProductionTick rules while
// eliminating per-tick DB writes and supporting continuous multi-day server time.
// =============================================================================

import { RESOURCE_PRODUCTION_INTERVAL_MS, STREAM_TOPICS } from '../../src/wargame/constants.js';
import {
  resolveBuildingCompleteJob,
  resolveBuildingDemolishJob,
  resolveBuildingMoveJob,
  resolveTroopTrainUnitJob,
  resolveTroopUpgradeUnitJob,
  processResourceProductionTick,
  computeCityEconomyRates,
  activateAllPlayerConstructionQueues
} from '../../src/wargame/engine/queues.js';
import {
  CRAFTING_JOB_TYPE,
  resolveCraftingCompleteJob,
  retryAllCityCraftingQueues
} from '../../src/wargame/engine/economicRules.js';
import { advanceSimClockProgression } from '../../src/wargame/engine/commandBus.js';
import { ensureProgressionState, getPlayerResearchQueue, getPlayerTrainingQueue } from '../../src/progression/progressionState.js';
import { computeCityStorageCaps, syncAllCityBuildQueueMirrors } from '../../src/wargame/engine/state.js';
import { HERO_TRAINING_JOB_TYPE, syncResearchScheduledJobs, syncTrainingScheduledJobs } from './hydration.js';

export const DEFAULT_MAX_RECONCILE_STEPS_PER_TX = 17280; // 24 hours of 5s ticks per bounded tx

const TICK_MS = RESOURCE_PRODUCTION_INTERVAL_MS || 5000;
const TICK_HOURS = TICK_MS / 3600000;
const PROD_RESOURCES = ['wood', 'stone', 'food', 'gold', 'water', 'ore'];

export function computeHasBlockedConstructionHead(uow, playerId) {
  const queues = uow && uow.state && uow.state.world && uow.state.world.constructionQueues;
  const q = queues && queues[playerId];
  if (!Array.isArray(q)) return false;
  for (let i = 0; i < q.length; i++) {
    if (q[i] && q[i].status === 'blocked') return true;
  }
  return false;
}

export function computeHasBlockedQueueHead(uow, playerId) {
  if (computeHasBlockedConstructionHead(uow, playerId)) return true;
  const world = uow && uow.state && uow.state.world;
  if (!world) return false;
  const cities = world.cities || {};
  const cIds = Object.keys(cities);
  for (let i = 0; i < cIds.length; i++) {
    const cq = cities[cIds[i]] && cities[cIds[i]].craftingQueue;
    if (Array.isArray(cq) && cq.some((item) => item && item.status === 'blocked')) return true;
    const tq = cities[cIds[i]] && cities[cIds[i]].troopTrainingQueue;
    if (Array.isArray(tq) && tq.some((item) => item && item.status === 'blocked')) return true;
    const recQ = cities[cIds[i]] && cities[cIds[i]].recruitmentQueue;
    if (Array.isArray(recQ) && recQ.some((item) => item && item.status === 'blocked')) return true;
  }
  if (world.progression) {
    const rq = getPlayerResearchQueue(world.progression, playerId, playerId);
    if (rq && Array.isArray(rq.pendingItems) && rq.pendingItems.some((item) => item && item.status === 'blocked')) {
      return true;
    }
    const tq = getPlayerTrainingQueue(world.progression, playerId, playerId);
    if (tq && Array.isArray(tq.pendingItems) && tq.pendingItems.some((item) => item && item.status === 'blocked')) {
      return true;
    }
  }
  return false;
}

// Compute the maximum number of consecutive 5s ticks that are PROVABLY algebraically
// identical to iterating processResourceProductionTick tick-by-tick (zero nonlinear
// transitions: no pop growth, no starvation, no storage cap crossing, no food/water
// depletion, no pending due jobs, no blocked construction head).
function _computeSafeSteadyStateFastForwardTicks(uow, playerId, maxAvailableTicks) {
  if (maxAvailableTicks < 20) return 0;
  if (computeHasBlockedQueueHead(uow, playerId)) return 0;

  const cities = uow.state.world.cities || {};
  const cityIds = Object.keys(cities);
  if (cityIds.length === 0) return maxAvailableTicks;

  let safeTicks = maxAvailableTicks;
  const plans = [];

  for (let i = 0; i < cityIds.length; i++) {
    const city = cities[cityIds[i]];
    if (!city || !city.stockpile) return 0;
    const rates = computeCityEconomyRates(uow.state, city);
    const pop = city.population || { current: 5, max: rates.maxPop, growthProgress: 0, starving: false, starveTicks: 0 };

    // Any city that can grow or is starving has discrete tick-level state transitions -> exact ticks!
    if (pop.starving || (pop.current || 0) < rates.maxPop) {
      return 0;
    }

    const caps = computeCityStorageCaps(city);
    const sustPerTickFood = rates.hourlySustenance.food * TICK_HOURS;
    const sustPerTickWater = rates.hourlySustenance.water * TICK_HOURS;

    // Require comfortable food & water buffer and non-negative net food/water so starvation cannot occur
    const foodRateTick = (rates.hourlyRates.food || 0) * TICK_HOURS;
    const waterRateTick = (rates.hourlyRates.water || 0) * TICK_HOURS;
    const curFood = Number(city.stockpile.food || 0);
    const curWater = Number(city.stockpile.water || 0);

    // If food/water is at cap, production stops at cap while sustenance still drains -> discrete oscillation!
    if (curFood >= (caps.food - 2) || curWater >= (caps.water - 2)) {
      return 0;
    }
    if (curFood < 5 || curWater < 5) {
      return 0;
    }
    if (foodRateTick < sustPerTickFood) {
      // Draining food: bound strictly before reaching buffer of 5
      const netDrain = sustPerTickFood - foodRateTick;
      const ticksToLow = Math.floor((curFood - 5) / netDrain) - 2;
      if (ticksToLow < 20) return 0;
      safeTicks = Math.min(safeTicks, ticksToLow);
    }
    if (waterRateTick < sustPerTickWater) {
      const netDrain = sustPerTickWater - waterRateTick;
      const ticksToLow = Math.floor((curWater - 5) / netDrain) - 2;
      if (ticksToLow < 20) return 0;
      safeTicks = Math.min(safeTicks, ticksToLow);
    }

    // Check every resource's distance to storage cap (if already >= cap, carry stays 0 & gain is 0)
    for (let ri = 0; ri < PROD_RESOURCES.length; ri++) {
      const rk = PROD_RESOURCES[ri];
      const cur = Number(city.stockpile[rk] || 0);
      const cap = caps[rk];
      let netPerTick = (rates.hourlyRates[rk] || 0) * TICK_HOURS;
      if (rk === 'food') netPerTick -= sustPerTickFood;
      if (rk === 'water') netPerTick -= sustPerTickWater;

      if (typeof cap === 'number' && cur < cap && netPerTick > 0) {
        const headroom = cap - cur;
        // Leave 2-unit margin so the exact cap-crossing tick always executes via processResourceProductionTick
        const ticksToCap = Math.floor((headroom - 2) / netPerTick) - 2;
        if (ticksToCap < 20) return 0;
        safeTicks = Math.min(safeTicks, ticksToCap);
      }
    }

    plans.push({ city, rates, caps, sustPerTickFood, sustPerTickWater });
  }

  if (safeTicks < 20) return 0;

  // Apply algebraically exact N-tick advancement
  for (let i = 0; i < plans.length; i++) {
    const { city, rates, caps, sustPerTickFood, sustPerTickWater } = plans[i];
    if (!city.productionCarry || typeof city.productionCarry !== 'object') {
      city.productionCarry = { wood: 0, stone: 0, food: 0, gold: 0, water: 0, ore: 0 };
    }
    if (!city.sustenanceCarry || typeof city.sustenanceCarry !== 'object') {
      city.sustenanceCarry = { food: 0, water: 0 };
    }
    for (let ri = 0; ri < PROD_RESOURCES.length; ri++) {
      const rk = PROD_RESOURCES[ri];
      const curAmt = Number(city.stockpile[rk] || 0);
      const capAmt = caps[rk];
      if (typeof capAmt === 'number' && curAmt >= capAmt) {
        city.productionCarry[rk] = 0;
        continue;
      }
      const nextCarry = (Number(city.productionCarry[rk]) || 0) + ((rates.hourlyRates[rk] || 0) * TICK_HOURS * safeTicks);
      const whole = Math.floor(nextCarry + 1e-9);
      if (whole >= 1) {
        city.stockpile[rk] = curAmt + whole;
        city.productionCarry[rk] = Math.max(0, nextCarry - whole);
      } else {
        city.productionCarry[rk] = nextCarry;
      }
    }
    const nextFoodSust = (Number(city.sustenanceCarry.food) || 0) + (sustPerTickFood * safeTicks);
    const nextWaterSust = (Number(city.sustenanceCarry.water) || 0) + (sustPerTickWater * safeTicks);
    const dueFood = Math.floor(nextFoodSust + 1e-9);
    const dueWater = Math.floor(nextWaterSust + 1e-9);
    city.sustenanceCarry.food = Math.max(0, nextFoodSust - dueFood);
    city.sustenanceCarry.water = Math.max(0, nextWaterSust - dueWater);
    city.stockpile.food = Math.max(0, Number(city.stockpile.food || 0) - dueFood);
    city.stockpile.water = Math.max(0, Number(city.stockpile.water || 0) - dueWater);
  }

  return safeTicks;
}

// Wrap eventStream to suppress per-tick RESOURCE_TICK floods into player_events
// while preserving ALL domain events (BUILDING_COMPLETED, RESOURCE_ACCOUNTING, etc.)
function _createFilteredEventStream(innerStream) {
  if (!innerStream) return null;
  return {
    publish(topic, payload, simTimeMs) {
      if (topic === STREAM_TOPICS.RESOURCE_TICK) return;
      innerStream.publish(topic, payload, simTimeMs);
    }
  };
}

export function reconcilePlayerEconomyAndJobs(uow, targetSimTimeMs, options = {}) {
  const clock = uow.state.world.clock;
  const playerId = uow.state.world.player.id;
  const maxSteps = (typeof options.maxSteps === 'number' && options.maxSteps > 0)
    ? Math.floor(options.maxSteps)
    : DEFAULT_MAX_RECONCILE_STEPS_PER_TX;
  const enableFastForward = options.enableFastForward === true;

  if (typeof clock.nextResourceTickMs !== 'number' || !Number.isFinite(clock.nextResourceTickMs) || clock.nextResourceTickMs <= 0) {
    clock.nextResourceTickMs = (Math.floor(Math.max(0, Number(clock.simTimeMs || 0)) / TICK_MS) + 1) * TICK_MS;
  }

  const startSimMs = Number(clock.simTimeMs || 0);
  const completedJobIds = [];
  let completedCount = 0;
  let ticksProcessed = 0;
  let fastForwardedTicks = 0;
  let stepsExecuted = 0;

  const filteredStream = _createFilteredEventStream(uow.eventStream);
  const prevInOffline = uow.state._inOfflineCatchUp;
  uow.state._inOfflineCatchUp = true; // Prevent saveWargameState calls inside shared rules

  try {
    while (stepsExecuted < maxSteps) {
      const nextJob = uow.scheduler.peekNextJob();
      const jobDue = (nextJob && nextJob.dueSimTimeMs <= targetSimTimeMs) ? Number(nextJob.dueSimTimeMs) : Infinity;
      const tickDue = (clock.nextResourceTickMs <= targetSimTimeMs) ? Number(clock.nextResourceTickMs) : Infinity;

      if (jobDue === Infinity && tickDue === Infinity) {
        break;
      }

      // Exact tie rule: scheduled job executes BEFORE equal-timestamp resource tick!
      if (jobDue <= tickDue) {
        const dueJob = uow.scheduler.popNextDueJob(targetSimTimeMs);
        if (!dueJob) break;
        if (dueJob.dueSimTimeMs > clock.simTimeMs) {
          clock.simTimeMs = Number(dueJob.dueSimTimeMs);
        }
        stepsExecuted += 1;

        if (dueJob.jobType === 'CITY_BUILDING_COMPLETE' || dueJob.jobType === 'BUILD_COMPLETE') {
          // Accrue Academy passive RP up to exact completion instant BEFORE new Academy level takes effect (no retroactive RP!)
          advanceSimClockProgression(uow.state, uow.eventStream);
          resolveBuildingCompleteJob(dueJob, uow.state, uow.scheduler, uow.eventStream);
          completedJobIds.push({ jobId: dueJob.jobId, completedAtSimMs: Number(dueJob.dueSimTimeMs) });
          completedCount += 1;
        } else if (dueJob.jobType === 'CITY_BUILDING_DEMOLISH_COMPLETE') {
          advanceSimClockProgression(uow.state, uow.eventStream);
          resolveBuildingDemolishJob(dueJob, uow.state, uow.scheduler, uow.eventStream);
          syncTrainingScheduledJobs(uow);
          completedJobIds.push({ jobId: dueJob.jobId, completedAtSimMs: Number(dueJob.dueSimTimeMs) });
          completedCount += 1;
        } else if (dueJob.jobType === 'CITY_BUILDING_MOVE_COMPLETE') {
          resolveBuildingMoveJob(dueJob, uow.state, uow.scheduler, uow.eventStream);
          completedJobIds.push({ jobId: dueJob.jobId, completedAtSimMs: Number(dueJob.dueSimTimeMs) });
          completedCount += 1;
        } else if (dueJob.jobType === CRAFTING_JOB_TYPE) {
          resolveCraftingCompleteJob(dueJob, uow.state, uow.scheduler, uow.eventStream);
          completedJobIds.push({ jobId: dueJob.jobId, completedAtSimMs: Number(dueJob.dueSimTimeMs) });
          completedCount += 1;
        } else if (dueJob.jobType === 'TROOP_TRAIN_BATCH_COMPLETE' || dueJob.jobType === 'TROOP_TRAIN_UNIT_COMPLETE') {
          resolveTroopTrainUnitJob(dueJob, uow.state, uow.scheduler, uow.eventStream);
          completedJobIds.push({ jobId: dueJob.jobId, completedAtSimMs: Number(dueJob.dueSimTimeMs) });
          completedCount += 1;
        } else if (dueJob.jobType === 'TROOP_UPGRADE_BATCH_COMPLETE' || dueJob.jobType === 'TROOP_UPGRADE_UNIT_COMPLETE') {
          resolveTroopUpgradeUnitJob(dueJob, uow.state, uow.scheduler, uow.eventStream);
          completedJobIds.push({ jobId: dueJob.jobId, completedAtSimMs: Number(dueJob.dueSimTimeMs) });
          completedCount += 1;
        } else if (dueJob.jobType === 'RESEARCH_COMPLETE') {
          const researchCompleted = advanceSimClockProgression(uow.state, uow.eventStream);
          if (researchCompleted) {
            activateAllPlayerConstructionQueues(uow.state, uow.scheduler, uow.eventStream);
            retryAllCityCraftingQueues(uow.state, uow.scheduler, uow.eventStream);
          }
          syncResearchScheduledJobs(uow);
          syncTrainingScheduledJobs(uow);
          completedJobIds.push({ jobId: dueJob.jobId, completedAtSimMs: Number(dueJob.dueSimTimeMs) });
          completedCount += 1;
        } else if (dueJob.jobType === HERO_TRAINING_JOB_TYPE) {
          advanceSimClockProgression(uow.state, uow.eventStream);
          syncResearchScheduledJobs(uow);
          syncTrainingScheduledJobs(uow);
          completedJobIds.push({ jobId: dueJob.jobId, completedAtSimMs: Number(dueJob.dueSimTimeMs) });
          completedCount += 1;
        }
      } else {
        // Attempt provably equivalent steady-state fast-forward strictly BEFORE jobDue (preserving jobDue <= tickDue tie-break!)
        const horizonMs = jobDue <= targetSimTimeMs ? (jobDue - 1) : targetSimTimeMs;
        const remainingBudget = maxSteps - stepsExecuted;
        const availTicks = horizonMs >= clock.nextResourceTickMs
          ? Math.min(remainingBudget, Math.floor((horizonMs - clock.nextResourceTickMs) / TICK_MS) + 1)
          : 0;

        let jumped = 0;
        if (enableFastForward && availTicks >= 20) {
          jumped = _computeSafeSteadyStateFastForwardTicks(uow, playerId, availTicks);
        }

        if (jumped > 0) {
          const lastTickMs = clock.nextResourceTickMs + ((jumped - 1) * TICK_MS);
          if (lastTickMs > clock.simTimeMs) {
            clock.simTimeMs = lastTickMs;
          }
          clock.nextResourceTickMs += jumped * TICK_MS;
          ticksProcessed += jumped;
          fastForwardedTicks += jumped;
          stepsExecuted += jumped;
        } else {
          if (tickDue > clock.simTimeMs) {
            clock.simTimeMs = tickDue;
          }
          processResourceProductionTick(uow.state, filteredStream, uow.scheduler);
          clock.nextResourceTickMs += TICK_MS;
          ticksProcessed += 1;
          stepsExecuted += 1;
        }
      }
    }
  } finally {
    if (prevInOffline === undefined) {
      delete uow.state._inOfflineCatchUp;
    } else {
      uow.state._inOfflineCatchUp = prevInOffline;
    }
  }

  const remJob = uow.scheduler.peekNextJob();
  const hasDueBacklog = Boolean(
    (remJob && remJob.dueSimTimeMs <= targetSimTimeMs) ||
    (clock.nextResourceTickMs <= targetSimTimeMs)
  );
  if (!hasDueBacklog && targetSimTimeMs > clock.simTimeMs) {
    clock.simTimeMs = targetSimTimeMs;
  }

  // Accrue Academy passive RP and advance research/training progression up to current reconciled clock instant
  const finalResearchCompleted = advanceSimClockProgression(uow.state, uow.eventStream);
  if (finalResearchCompleted) {
    activateAllPlayerConstructionQueues(uow.state, uow.scheduler, uow.eventStream);
    retryAllCityCraftingQueues(uow.state, uow.scheduler, uow.eventStream);
  }
  syncResearchScheduledJobs(uow);
  syncTrainingScheduledJobs(uow);

  syncAllCityBuildQueueMirrors(uow.state);
  const reachedTarget = !hasDueBacklog;
  const didMutate = completedCount > 0 || ticksProcessed > 0 || finalResearchCompleted || clock.simTimeMs > startSimMs || Boolean(uow.legacyMigration && uow.legacyMigration.migratedBatches > 0);

  return {
    completedCount,
    completedJobIds,
    ticksProcessed,
    fastForwardedTicks,
    stepsExecuted,
    reachedTarget,
    didMutate,
    finalSimTimeMs: Number(clock.simTimeMs),
    nextResourceTickMs: Number(clock.nextResourceTickMs),
    hasBlockedHead: computeHasBlockedConstructionHead(uow, playerId),
    hasBlockedQueueHead: computeHasBlockedQueueHead(uow, playerId)
  };
}
