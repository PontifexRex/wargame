// Economic Rules, Capacity Accounting, Demolition Preview/Confirmation,
// Shared City Crafting Queue & Persistent Civic Helpers (MCF-02B WP-B, WP-C, WP-D)
// Implements MC-003, MC-004, MC-007, MC-019, MC-020, MC-025, MC-026, MC-037, MC-038, MC-039, MC-044.

import {
  STREAM_TOPICS,
  DEMOLISH_SALVAGE_RATIO
} from '../constants.js';
import {
  CITY_BUILDINGS_CATALOG,
  computeBuildingUpgradeCost,
  getCityRecruitableClasses,
  computeSmelteryMaxRecipeUnits,
  computeSmelteryJobDurationMs
} from '../data/buildings.js';
import { getTroopDefinition, TROOP_LOCATION_TYPES } from '../data/troops.js';
import {
  KNOWN_STOCKPILE_RESOURCES,
  computeCityStorageCaps,
  creditCityResources,
  debitCityResourcesAtomic,
  getCityOwnerPlayerId,
  buildCityScopePath,
  getCityCraftingQueueConfig
} from './state.js';
import { resolveScopedSetting } from '../../core/scopedSettings.js';
import { getCanonicalPlayerId } from '../../core/canonicalIdentity.js';
import { getPlayerTrainingQueue } from '../../progression/progressionState.js';
import { cancelTrainingItem } from '../../progression/trainingService.js';
import { REFUND_POLICIES } from '../../progression/queueService.js';

export const CRAFTING_JOB_TYPE = 'CRAFTING_COMPLETE';
const MAX_ACCOUNTING_LOG_ENTRIES = 50;

// Existing approved bulk processing recipe(s) only — MC-D1.3 scheduled Smeltery throughput & bounds.
export const BULK_CRAFTING_RECIPES = {
  smelt_ingots: {
    id: 'smelt_ingots',
    facilityId: 'smeltery',
    name: 'Smelt Forged Ingots',
    inputPerBatch: { ore: 5, wood: 5 },
    outputPerBatch: { ingots: 2 },
    minBatches: 1,
    maxBatches: 60,
    durationSettingKey: 'smeltery_batch_duration_ms'
  }
};

export function getCompletedOperationalFacilityLevel(city, facilityId) {
  if (!city || !facilityId) return 0;
  let bestPlotLvl = 0;
  let foundAnyPlot = false;
  if (Array.isArray(city.plots) && city.plots.length > 0) {
    for (let i = 0; i < city.plots.length; i++) {
      const pl = city.plots[i];
      if (!pl || pl.buildingId !== facilityId) continue;
      if ((pl.level || 0) > 0) {
        foundAnyPlot = true;
        bestPlotLvl = Math.max(bestPlotLvl, Math.floor(pl.level));
      }
    }
  }
  if (foundAnyPlot) return bestPlotLvl;
  if (city.buildings && typeof city.buildings[facilityId] === 'number' && city.buildings[facilityId] > 0) {
    return Math.floor(city.buildings[facilityId]);
  }
  return 0;
}

export function resolveCraftingRecipeBoundsAndDuration(state, city, recipeId, requestedQuantity) {
  const recipe = getBulkCraftingRecipe(recipeId);
  if (!recipe) return { ok: false, reason: 'Unknown bulk crafting recipe: ' + String(recipeId || '') };
  const facLvl = getCompletedOperationalFacilityLevel(city, recipe.facilityId);
  const maxUnits = recipe.id === 'smelt_ingots'
    ? computeSmelteryMaxRecipeUnits(facLvl)
    : recipe.maxBatches;
  const qty = Math.floor(Number(requestedQuantity));
  const cfg = getCityCraftingQueueConfig(state, city, recipe.facilityId);
  let durationMs = 0;
  let usingScopedOverride = false;
  if (cfg && typeof cfg.smelteryBatchDurationMs === 'number' && isFinite(cfg.smelteryBatchDurationMs) && cfg.smelteryBatchDurationMs > 0) {
    usingScopedOverride = true;
    durationMs = Math.max(1, Math.round(cfg.smelteryBatchDurationMs * Math.max(1, isFinite(qty) ? qty : 1)));
  } else if (recipe.id === 'smelt_ingots') {
    durationMs = computeSmelteryJobDurationMs(Math.max(1, facLvl), Math.max(1, isFinite(qty) ? qty : 1));
  } else {
    durationMs = Math.max(1, 60000 * Math.max(1, isFinite(qty) ? qty : 1));
  }
  return {
    ok: true,
    recipe: recipe,
    facilityLevel: facLvl,
    minBatches: recipe.minBatches,
    maxBatches: maxUnits,
    durationMs: durationMs,
    perUnitDurationMs: Math.max(1, Math.round(durationMs / Math.max(1, isFinite(qty) && qty >= 1 ? qty : 1))),
    usingScopedOverride: usingScopedOverride
  };
}

export function getBulkCraftingRecipe(recipeId) {
  if (typeof recipeId !== 'string') return null;
  return BULK_CRAFTING_RECIPES[recipeId] || null;
}

export function ensureCityCraftingQueue(city) {
  if (!city || typeof city !== 'object') return [];
  if (!Array.isArray(city.craftingQueue)) {
    city.craftingQueue = [];
  }
  return city.craftingQueue;
}

// -----------------------------------------------------------------------------
// WP-B: Per-Resource Accounting, Cap Credits & Non-Destructive Over-Cap Checks
// -----------------------------------------------------------------------------

export function recordResourceAccounting(city, entry, eventStream, simTimeMs) {
  if (!city || typeof city !== 'object' || !entry) return null;
  if (!Array.isArray(city.accountingLog)) {
    city.accountingLog = [];
  }
  const rec = {
    cityId: city.id || null,
    reason: String(entry.reason || 'unspecified'),
    credited: entry.credited ? Object.assign({}, entry.credited) : {},
    discarded: entry.discarded ? Object.assign({}, entry.discarded) : {},
    jobId: entry.jobId || null,
    facilityId: entry.facilityId || null,
    simTimeMs: typeof simTimeMs === 'number' ? simTimeMs : 0
  };
  city.accountingLog.push(rec);
  if (city.accountingLog.length > MAX_ACCOUNTING_LOG_ENTRIES) {
    city.accountingLog.splice(0, city.accountingLog.length - MAX_ACCOUNTING_LOG_ENTRIES);
  }
  if (eventStream) {
    eventStream.publish(STREAM_TOPICS.RESOURCE_ACCOUNTING, rec, rec.simTimeMs);
  }
  return rec;
}

export function creditCityResourcesAccounted(city, gains, options) {
  const opts = options || {};
  const caps = opts.caps || computeCityStorageCaps(city);
  const res = creditCityResources(city, gains, {
    respectCaps: opts.respectCaps !== false,
    caps: caps
  });
  if (!res || !res.ok) return res;
  const credited = res.credited || {};
  const discarded = res.capped || {};
  const hasCredited = Object.keys(credited).some(function(k) { return (credited[k] || 0) > 0; });
  const hasDiscarded = Object.keys(discarded).some(function(k) { return (discarded[k] || 0) > 0; });
  if (opts.reason && (hasCredited || hasDiscarded || opts.recordAlways)) {
    recordResourceAccounting(city, {
      reason: opts.reason,
      credited: credited,
      discarded: discarded,
      jobId: opts.jobId || null,
      facilityId: opts.facilityId || null
    }, opts.eventStream || null, opts.simTimeMs || 0);
  }
  return {
    ok: true,
    credited: credited,
    discarded: discarded,
    caps: caps
  };
}

export function detectLegacyOverCapacity(city) {
  if (!city || !city.stockpile) {
    return { hasOverCapacity: false, cityId: city ? city.id : null, resources: {} };
  }
  const caps = computeCityStorageCaps(city);
  const resources = {};
  let hasOver = false;
  for (let i = 0; i < KNOWN_STOCKPILE_RESOURCES.length; i++) {
    const k = KNOWN_STOCKPILE_RESOURCES[i];
    const cur = Number(city.stockpile[k] || 0);
    const cap = caps[k];
    if (typeof cap === 'number' && isFinite(cur) && cur > cap) {
      resources[k] = { current: cur, cap: cap, excess: cur - cap };
      hasOver = true;
    }
  }
  return { hasOverCapacity: hasOver, cityId: city.id || null, resources: resources };
}

export function discardExcessResourcesForCaps(city, caps, reason, jobId, eventStream, simTimeMs, previousCaps) {
  if (!city || !city.stockpile) return { totalLost: 0, losses: {} };
  const activeCaps = caps || computeCityStorageCaps(city);
  const losses = {};
  let totalLost = 0;
  for (let i = 0; i < KNOWN_STOCKPILE_RESOURCES.length; i++) {
    const k = KNOWN_STOCKPILE_RESOURCES[i];
    const cap = activeCaps[k];
    if (previousCaps && typeof previousCaps[k] === 'number' && typeof cap === 'number' && cap >= previousCaps[k]) {
      // Capacity did not decrease for this resource; never destructively wipe pre-existing legacy over-cap stock
      continue;
    }
    const cur = Number(city.stockpile[k] || 0);
    if (typeof cap === 'number' && isFinite(cur) && cur > cap) {
      const loss = cur - cap;
      city.stockpile[k] = cap;
      losses[k] = loss;
      totalLost += loss;
    }
  }
  if (totalLost > 0) {
    recordResourceAccounting(city, {
      reason: reason || 'capacity_reduction',
      credited: {},
      discarded: losses,
      jobId: jobId || null
    }, eventStream || null, simTimeMs || 0);
  }
  return { totalLost: totalLost, losses: losses };
}

// -----------------------------------------------------------------------------
// WP-D: Persistent Primary Civic Progression Helpers (MC-019, MC-044)
// -----------------------------------------------------------------------------

export function getCityPrimaryCivicPlot(city) {
  if (!city || !Array.isArray(city.plots)) return null;
  for (let i = 0; i < city.plots.length; i++) {
    const pl = city.plots[i];
    if (pl && pl.buildingId === 'meeting_hall' && (pl.level || 0) > 0) {
      return pl;
    }
  }
  return null;
}

export function getCityCompletedCivicLevel(city) {
  if (!city) return 1;
  const plot = getCityPrimaryCivicPlot(city);
  const plotLvl = plot ? (plot.level || 0) : 0;
  const mapLvl = (city.buildings && city.buildings.meeting_hall) || 0;
  return Math.max(1, plotLvl, mapLvl);
}

// -----------------------------------------------------------------------------
// WP-B: Continuous Operational Dependencies, Demolition Preview & Confirmation
// -----------------------------------------------------------------------------

export function countOperationalBuildingInstances(city, buildingId, excludePlotIndex) {
  if (!city || !Array.isArray(city.plots) || !buildingId) return 0;
  let count = 0;
  for (let i = 0; i < city.plots.length; i++) {
    const pl = city.plots[i];
    if (!pl || pl.plotIndex === excludePlotIndex) continue;
    if (pl.buildingId === buildingId && (pl.level || 0) > 0) {
      count++;
    }
  }
  return count;
}

function _computeRemainingCityBuildingsMap(city, excludePlotIndex) {
  const out = {};
  if (!city || !Array.isArray(city.plots)) return out;
  for (let i = 0; i < city.plots.length; i++) {
    const pl = city.plots[i];
    if (!pl || pl.plotIndex === excludePlotIndex) continue;
    if (pl.buildingId && (pl.level || 0) > 0) {
      out[pl.buildingId] = Math.max(out[pl.buildingId] || 0, pl.level || 1);
    }
  }
  return out;
}

// Identifies ONLY active jobs with an explicit continuous operational dependency on the target plot's facility.
// Storage-only losses NEVER terminate active jobs; ordinary construction prerequisites are NOT continuous requirements.
export function findContinuouslyDependentActiveJobs(state, city, plotIndex) {
  const dependent = [];
  if (!state || !state.world || !city || !Array.isArray(city.plots)) return dependent;
  const plot = city.plots.find(function(p) { return p && p.plotIndex === plotIndex; }) || null;
  if (!plot || !plot.buildingId || (plot.level || 0) <= 0) return dependent;

  const bId = plot.buildingId;
  const remainingCount = countOperationalBuildingInstances(city, bId, plotIndex);
  const remainingBuildings = _computeRemainingCityBuildingsMap(city, plotIndex);
  const simulatedCity = { buildings: remainingBuildings };

  // 1. Active city crafting jobs requiring this facility (e.g. smeltery)
  if (remainingCount === 0 && Array.isArray(city.craftingQueue)) {
    for (let i = 0; i < city.craftingQueue.length; i++) {
      const cq = city.craftingQueue[i];
      if (!cq || cq.status !== 'active') continue;
      if (cq.facilityId === bId) {
        dependent.push({
          jobId: cq.queueItemId,
          queueType: 'crafting',
          cityId: city.id,
          facilityId: bId,
          label: (cq.recipeName || cq.recipeId) + ' (x' + cq.batches + ')'
        });
      }
    }
  }

  // 2. Active hero recruitment jobs whose class is no longer unlocked by remaining guilds in this city
  if (Array.isArray(city.recruitmentQueue)) {
    const remainingClasses = getCityRecruitableClasses(simulatedCity);
    for (let i = 0; i < city.recruitmentQueue.length; i++) {
      const rq = city.recruitmentQueue[i];
      if (!rq || rq.status !== 'training') continue;
      if (rq.itemKind === 'expansion_unit' || rq.unitType === 'settler') continue;
      if (remainingClasses.indexOf(rq.classId) === -1) {
        dependent.push({
          jobId: rq.queueItemId,
          queueType: 'hero_recruitment',
          cityId: city.id,
          facilityId: bId,
          label: 'Hero Recruitment: ' + (rq.heroName || rq.className || rq.classId)
        });
      }
    }
  }

  // 3. Active city troop training/upgrade jobs whose required facility (camp/barracks) is lost
  if (remainingCount === 0 && Array.isArray(city.troopTrainingQueue)) {
    for (let i = 0; i < city.troopTrainingQueue.length; i++) {
      const tq = city.troopTrainingQueue[i];
      if (!tq || (tq.status !== 'training' && tq.status !== 'upgrading')) continue;
      const tDef = getTroopDefinition(tq.troopDefId);
      const reqBlds = [];
      if (tDef) {
        if (tDef.requiredBuildingId) reqBlds.push(tDef.requiredBuildingId);
        if (tDef.campBuildingId) reqBlds.push(tDef.campBuildingId);
        if (tDef.requiredBuildings && typeof tDef.requiredBuildings === 'object') {
          const rKeys = Object.keys(tDef.requiredBuildings);
          for (let rk = 0; rk < rKeys.length; rk++) {
            if ((tDef.requiredBuildings[rKeys[rk]] || 0) > 0) reqBlds.push(rKeys[rk]);
          }
        }
      }
      if (reqBlds.indexOf(bId) !== -1 || bId === 'barracks') {
        dependent.push({
          jobId: tq.queueItemId,
          queueType: 'troop_training',
          cityId: city.id,
          facilityId: bId,
          label: 'Troop Training: ' + (tq.troopName || tq.troopDefId)
        });
      }
    }
  }

  // 4. Active formal Hero Training courses bound to this city that continuously require this guild/facility
  if (remainingCount === 0 && state.world.progression) {
    const ownerId = getCityOwnerPlayerId(city, state) || getCanonicalPlayerId(state);
    const tQueue = getPlayerTrainingQueue(state.world.progression, ownerId);
    if (tQueue && Array.isArray(tQueue.activeItems)) {
      for (let i = 0; i < tQueue.activeItems.length; i++) {
        const entry = tQueue.activeItems[i];
        if (!entry || entry.status !== 'active') continue;
        const entryCity = entry.serviceCityId || entry.fundingCityId || null;
        if (entryCity !== city.id) continue;
        const reqFac = entry.requiredFacilityId || entry.guildId || null;
        if (reqFac && reqFac === bId) {
          dependent.push({
            jobId: entry.queueEntryId,
            queueType: 'hero_training',
            cityId: city.id,
            facilityId: bId,
            subjectId: entry.subjectId,
            trainingDefinitionId: entry.trainingDefinitionId,
            label: 'Hero Course: ' + (entry.courseName || entry.trainingName || entry.trainingDefinitionId)
          });
        }
      }
    }
  }

  return dependent;
}

export function previewBuildingDemolition(state, cityId, plotIndex, playerId) {
  if (!state || !state.world || !state.world.cities) {
    return { ok: false, canDemolish: false, reason: 'World state unavailable.' };
  }
  const city = state.world.cities[cityId];
  if (!city) {
    return { ok: false, canDemolish: false, reason: 'City not found.' };
  }
  if (playerId && getCityOwnerPlayerId(city, state) !== playerId) {
    return { ok: false, canDemolish: false, reason: 'Actor does not own target city.' };
  }
  const plot = (city.plots || []).find(function(p) { return p && p.plotIndex === plotIndex; }) || null;
  if (!plot || !plot.buildingId || (plot.level || 0) <= 0) {
    return { ok: false, canDemolish: false, reason: 'No established building to demolish on this plot.' };
  }
  if (plot.buildingId === 'meeting_hall') {
    return { ok: true, canDemolish: false, reason: 'The Meeting Hall is the sole primary civic building and cannot be voluntarily demolished.' };
  }

  const bId = plot.buildingId;
  const bDef = CITY_BUILDINGS_CATALOG[bId] || { name: bId };
  const lvl = plot.level || 1;
  const cost = computeBuildingUpgradeCost(bId, lvl);
  const scopePath = buildCityScopePath(state, city, bId);
  const salvRatioRes = resolveScopedSetting(state, 'demolish_salvage_ratio', scopePath);
  const salvageRatio = (salvRatioRes && salvRatioRes.ok) ? salvRatioRes.value : (DEMOLISH_SALVAGE_RATIO || 0.35);
  const salvage = {
    wood:  Math.floor((cost.wood  || 0) * salvageRatio),
    stone: Math.floor((cost.stone || 0) * salvageRatio),
    gold:  Math.floor((cost.gold  || 0) * salvageRatio),
    water: Math.floor((cost.water || 0) * salvageRatio),
    ore:   Math.floor((cost.ore   || 0) * salvageRatio)
  };

  const currentCaps = computeCityStorageCaps(city);
  const postDemolishCaps = computeCityStorageCaps(city, { excludePlotIndex: plotIndex });
  const capacityReductions = {};
  const excessLosses = {};
  const salvageCredited = {};
  const salvageExcess = {};
  let totalExcessLoss = 0;

  for (let i = 0; i < KNOWN_STOCKPILE_RESOURCES.length; i++) {
    const k = KNOWN_STOCKPILE_RESOURCES[i];
    const beforeCap = currentCaps[k] || 0;
    const afterCap = postDemolishCaps[k] || 0;
    const capDropped = afterCap < beforeCap;
    const curAmt = Number((city.stockpile && city.stockpile[k]) || 0);
    if (capDropped) {
      capacityReductions[k] = beforeCap - afterCap;
      const excess = Math.max(0, curAmt - afterCap);
      if (excess > 0) {
        excessLosses[k] = excess;
        totalExcessLoss += excess;
      }
    }
    const afterDiscard = capDropped ? Math.min(curAmt, afterCap) : curAmt;
    const salvAmt = salvage[k] || 0;
    if (salvAmt > 0) {
      const room = Math.max(0, afterCap - afterDiscard);
      const cred = Math.min(salvAmt, room);
      const exc = salvAmt - cred;
      if (cred > 0) salvageCredited[k] = cred;
      if (exc > 0) salvageExcess[k] = exc;
    }
  }

  const dependentActiveJobs = findContinuouslyDependentActiveJobs(state, city, plotIndex);
  const dependentJobIds = dependentActiveJobs.map(function(j) { return j.jobId; }).sort();
  const requiresConfirmation = totalExcessLoss > 0 || dependentActiveJobs.length > 0;

  const snapshot = {
    cityId: city.id,
    plotIndex: plotIndex,
    buildingId: bId,
    level: lvl,
    excessLosses: excessLosses,
    dependentJobIds: dependentJobIds,
    fingerprint: JSON.stringify({ c: city.id, p: plotIndex, b: bId, l: lvl, e: excessLosses, j: dependentJobIds })
  };

  return {
    ok: true,
    canDemolish: true,
    cityId: city.id,
    cityName: city.name,
    plotIndex: plotIndex,
    buildingId: bId,
    buildingName: bDef.name,
    level: lvl,
    currentCaps: currentCaps,
    postDemolishCaps: postDemolishCaps,
    capacityReductions: capacityReductions,
    excessLosses: excessLosses,
    totalExcessLoss: totalExcessLoss,
    salvage: salvage,
    salvageCredited: salvageCredited,
    salvageExcess: salvageExcess,
    dependentActiveJobs: dependentActiveJobs,
    requiresConfirmation: requiresConfirmation,
    snapshot: snapshot
  };
}

export function didDemolitionConsequencesWorsen(confirmedSnapshot, livePreview) {
  if (!livePreview || !livePreview.ok) {
    return { worsened: true, reasons: ['Live demolition preview unavailable.'] };
  }
  if (!livePreview.requiresConfirmation) {
    return { worsened: false, reasons: [] };
  }
  if (!confirmedSnapshot || typeof confirmedSnapshot !== 'object') {
    return { worsened: true, reasons: ['Missing demolition confirmation snapshot.'] };
  }
  if (
    confirmedSnapshot.cityId !== livePreview.cityId ||
    confirmedSnapshot.plotIndex !== livePreview.plotIndex ||
    confirmedSnapshot.buildingId !== livePreview.buildingId
  ) {
    return { worsened: true, reasons: ['Confirmation snapshot does not match target city, plot, or building.'] };
  }
  const reasons = [];
  const confLosses = confirmedSnapshot.excessLosses || {};
  const liveLosses = livePreview.excessLosses || {};
  const lossKeys = Object.keys(liveLosses);
  for (let i = 0; i < lossKeys.length; i++) {
    const k = lossKeys[i];
    const liveVal = Number(liveLosses[k] || 0);
    const confVal = Number(confLosses[k] || 0);
    if (liveVal > confVal) {
      reasons.push(k + ' loss increased from ' + confVal + ' to ' + liveVal);
    }
  }
  const confJobs = Array.isArray(confirmedSnapshot.dependentJobIds) ? confirmedSnapshot.dependentJobIds : [];
  const liveJobs = (livePreview.dependentActiveJobs || []).map(function(j) { return j.jobId; });
  for (let j = 0; j < liveJobs.length; j++) {
    if (confJobs.indexOf(liveJobs[j]) === -1) {
      reasons.push('new dependent active job affected: ' + liveJobs[j]);
    }
  }
  return { worsened: reasons.length > 0, reasons: reasons };
}

export function terminateDependentActiveJobsOnFacilityLoss(state, city, dependentJobs, options) {
  const opts = options || {};
  const voluntary = Boolean(opts.voluntary);
  const scheduler = opts.scheduler || null;
  const eventStream = opts.eventStream || null;
  const simTimeMs = typeof opts.simTimeMs === 'number'
    ? opts.simTimeMs
    : ((state && state.world && state.world.clock) ? state.world.clock.simTimeMs : 0);
  const caps = opts.caps || computeCityStorageCaps(city);
  const terminated = [];

  if (!Array.isArray(dependentJobs) || dependentJobs.length === 0) return terminated;

  for (let i = 0; i < dependentJobs.length; i++) {
    const dep = dependentJobs[i];
    if (!dep) continue;

    if (dep.queueType === 'crafting' && Array.isArray(city.craftingQueue)) {
      const idx = city.craftingQueue.findIndex(function(q) { return q && q.queueItemId === dep.jobId; });
      if (idx !== -1) {
        const entry = city.craftingQueue.splice(idx, 1)[0];
        if (entry.jobId && scheduler) scheduler.cancelJob(entry.jobId);
        let refundResult = null;
        if (voluntary && entry.paid && entry.lockedCost) {
          const cfg = getCityCraftingQueueConfig(state, city, entry.facilityId);
          const ratio = cfg.activeCancelRefundRatio;
          const refAmt = {};
          const cKeys = Object.keys(entry.lockedCost);
          for (let ck = 0; ck < cKeys.length; ck++) {
            const val = Math.floor((entry.lockedCost[cKeys[ck]] || 0) * ratio);
            if (val > 0) refAmt[cKeys[ck]] = val;
          }
          if (Object.keys(refAmt).length > 0) {
            refundResult = creditCityResourcesAccounted(city, refAmt, {
              respectCaps: true,
              caps: caps,
              reason: 'voluntary_facility_loss_crafting_refund',
              jobId: entry.queueItemId,
              facilityId: entry.facilityId,
              eventStream: eventStream,
              simTimeMs: simTimeMs
            });
          }
        }
        if (eventStream) {
          eventStream.publish(STREAM_TOPICS.CRAFTING_CANCELLED, {
            cityId: city.id,
            queueItemId: entry.queueItemId,
            recipeId: entry.recipeId,
            reason: voluntary ? 'facility_demolished' : 'facility_destroyed',
            refunded: refundResult ? refundResult.credited : {}
          }, simTimeMs);
        }
        terminated.push({ queueType: 'crafting', jobId: entry.queueItemId, voluntary: voluntary, refunded: refundResult ? refundResult.credited : {} });
      }
    } else if (dep.queueType === 'hero_recruitment' && Array.isArray(city.recruitmentQueue)) {
      const idx = city.recruitmentQueue.findIndex(function(q) { return q && q.queueItemId === dep.jobId; });
      if (idx !== -1) {
        const entry = city.recruitmentQueue.splice(idx, 1)[0];
        if (entry.jobId && scheduler) scheduler.cancelJob(entry.jobId);
        let refundResult = null;
        if (voluntary) {
          const elapsed = Math.max(0, simTimeMs - (entry.startSimTimeMs || simTimeMs));
          const totalDur = Math.max(1, entry.durationMs || 60000);
          const ratio = Math.max(0, Math.min(1, 1.0 - (elapsed / totalDur)));
          const refAmt = {};
          const rg = Math.floor((entry.costGold || 0) * ratio);
          const rf = Math.floor((entry.costFood || 0) * ratio);
          if (rg > 0) refAmt.gold = rg;
          if (rf > 0) refAmt.food = rf;
          if (Object.keys(refAmt).length > 0) {
            refundResult = creditCityResourcesAccounted(city, refAmt, {
              respectCaps: true,
              caps: caps,
              reason: 'voluntary_facility_loss_recruit_refund',
              jobId: entry.queueItemId,
              facilityId: dep.facilityId,
              eventStream: eventStream,
              simTimeMs: simTimeMs
            });
          }
        }
        terminated.push({ queueType: 'hero_recruitment', jobId: entry.queueItemId, voluntary: voluntary, refunded: refundResult ? refundResult.credited : {} });
      }
    } else if (dep.queueType === 'troop_training' && Array.isArray(city.troopTrainingQueue)) {
      const idx = city.troopTrainingQueue.findIndex(function(q) { return q && q.queueItemId === dep.jobId; });
      if (idx !== -1) {
        const entry = city.troopTrainingQueue.splice(idx, 1)[0];
        if (entry.jobId && scheduler) scheduler.cancelJob(entry.jobId);
        const remUnits = Math.max(0, (entry.quantity || 1) - (entry.completedCount || 0));
        // If an active troop upgrade is terminated while Barracks still stands, return un-upgraded source soldiers
        if (entry.jobKind === 'upgrade' && remUnits > 0 && city.buildings && (city.buildings.barracks || 0) >= 1 && state.world) {
          const ownerId = getCityOwnerPlayerId(city, state) || getCanonicalPlayerId(state);
          const srcLvl = Math.max(1, Math.floor(Number(entry.fromLevel || 1)));
          if (!Array.isArray(state.world.troopGroups)) state.world.troopGroups = [];
          const existingGrp = state.world.troopGroups.find(function(g) {
            return g && g.ownerPlayerId === ownerId && g.locationType === TROOP_LOCATION_TYPES.BARRACKS &&
              g.locationId === city.id && g.troopDefId === entry.troopDefId && (g.level || 1) === srcLvl;
          });
          if (existingGrp) {
            existingGrp.count = (existingGrp.count || 0) + remUnits;
          } else {
            state.world.troopGroups.push({
              id: 'tg_' + city.id + '_' + entry.troopDefId + '_lv' + srcLvl + '_' + simTimeMs,
              ownerPlayerId: ownerId,
              troopDefId: entry.troopDefId,
              level: srcLvl,
              count: remUnits,
              locationType: TROOP_LOCATION_TYPES.BARRACKS,
              locationId: city.id,
              createdAtSimMs: simTimeMs
            });
          }
        }
        let refundResult = null;
        if (voluntary) {
          const refAmt = {};
          if (entry.costPerUnit && remUnits > 0) {
            const cKeys = Object.keys(entry.costPerUnit);
            for (let ck = 0; ck < cKeys.length; ck++) {
              const v = Math.floor((entry.costPerUnit[cKeys[ck]] || 0) * remUnits * 0.5);
              if (v > 0) refAmt[cKeys[ck]] = v;
            }
          } else if (entry.totalCost) {
            const elapsed = Math.max(0, simTimeMs - (entry.startSimTimeMs || simTimeMs));
            const totalDur = Math.max(1, entry.durationMs || 1000);
            const ratio = Math.max(0, Math.min(1, 1.0 - (elapsed / totalDur)));
            const cKeys = Object.keys(entry.totalCost);
            for (let ck = 0; ck < cKeys.length; ck++) {
              const v = Math.floor((entry.totalCost[cKeys[ck]] || 0) * ratio);
              if (v > 0) refAmt[cKeys[ck]] = v;
            }
          }
          if (Object.keys(refAmt).length > 0) {
            refundResult = creditCityResourcesAccounted(city, refAmt, {
              respectCaps: true,
              caps: caps,
              reason: 'voluntary_facility_loss_troop_refund',
              jobId: entry.queueItemId,
              facilityId: dep.facilityId,
              eventStream: eventStream,
              simTimeMs: simTimeMs
            });
          }
        }
        terminated.push({ queueType: 'troop_training', jobId: entry.queueItemId, voluntary: voluntary, refunded: refundResult ? refundResult.credited : {} });
      }
    } else if (dep.queueType === 'hero_training' && state.world && state.world.progression) {
      const ownerId = getCityOwnerPlayerId(city, state) || getCanonicalPlayerId(state);
      const tQueue = getPlayerTrainingQueue(state.world.progression, ownerId);
      const cancelRes = cancelTrainingItem(state.world.progression, dep.subjectId, dep.trainingDefinitionId, {
        queue: tQueue,
        queueEntryId: dep.jobId,
        nowMs: simTimeMs,
        refundPolicy: REFUND_POLICIES.NONE,
        refundRatio: 0
      });
      if (cancelRes && cancelRes.ok) {
        const affectedHero = (state.world.heroes || []).find(function(h) { return h && h.id === dep.subjectId; }) || null;
        if (affectedHero && affectedHero.development) {
          affectedHero.development.activityLock = null;
        }
        terminated.push({ queueType: 'hero_training', jobId: dep.jobId, voluntary: voluntary, refunded: {} });
      }
    }
  }

  return terminated;
}

// Involuntary building loss domain helper (MC-038 / MC-044):
// Immediately removes the building (never removes attained civic progression on meeting_hall),
// immediately discards excess above new per-resource caps, records losses, and terminates
// continuously dependent active jobs with ZERO refund (pending jobs remain queued/block at head).
export function applyInvoluntaryBuildingLoss(state, cityId, plotIndex, reason, scheduler, eventStream) {
  if (!state || !state.world || !state.world.cities) {
    return { ok: false, reason: 'World state unavailable.' };
  }
  const city = state.world.cities[cityId];
  if (!city || !Array.isArray(city.plots)) {
    return { ok: false, reason: 'City not found: ' + String(cityId || '') };
  }
  const plot = city.plots.find(function(p) { return p && p.plotIndex === plotIndex; }) || null;
  if (!plot || !plot.buildingId || (plot.level || 0) <= 0) {
    return { ok: false, reason: 'No operational building on plot ' + plotIndex };
  }
  const bId = plot.buildingId;
  const simTimeMs = (state.world.clock && typeof state.world.clock.simTimeMs === 'number') ? state.world.clock.simTimeMs : 0;
  const lossReason = String(reason || 'involuntary_destruction');

  // MC-044: Ordinary wartime damage/destruction retains attained civic progression on the sole civic building
  if (bId === 'meeting_hall') {
    return {
      ok: true,
      cityId: city.id,
      plotIndex: plotIndex,
      buildingId: bId,
      civicPreserved: true,
      attainedCivicLevel: getCityCompletedCivicLevel(city),
      losses: {},
      terminatedJobs: []
    };
  }

  const beforeCaps = computeCityStorageCaps(city);
  const dependentJobs = findContinuouslyDependentActiveJobs(state, city, plotIndex);

  plot.buildingId = null;
  plot.level = 0;
  plot.underConstruction = false;
  plot.upgradingToLevel = null;
  plot.demolishing = false;
  plot.demolishingAwaitingConfirm = false;
  plot.relocating = false;
  plot.activeJobId = null;

  // Recompute city.buildings[bId] from remaining operational plots
  let highestLvl = 0;
  for (let i = 0; i < city.plots.length; i++) {
    const pl = city.plots[i];
    if (pl && pl.buildingId === bId && (pl.level || 0) > 0) {
      highestLvl = Math.max(highestLvl, pl.level || 1);
    }
  }
  if (highestLvl > 0) {
    if (!city.buildings) city.buildings = {};
    city.buildings[bId] = highestLvl;
  } else if (city.buildings) {
    delete city.buildings[bId];
  }

  const newCaps = computeCityStorageCaps(city);
  const discardRes = discardExcessResourcesForCaps(city, newCaps, lossReason, null, eventStream, simTimeMs, beforeCaps);
  const terminated = terminateDependentActiveJobsOnFacilityLoss(state, city, dependentJobs, {
    voluntary: false,
    scheduler: scheduler,
    eventStream: eventStream,
    simTimeMs: simTimeMs,
    caps: newCaps
  });

  if (eventStream) {
    eventStream.publish(STREAM_TOPICS.BUILDING_DEMOLISHED, {
      cityId: city.id,
      cityName: city.name,
      buildingId: bId,
      plotIndex: plotIndex,
      involuntary: true,
      reason: lossReason,
      losses: discardRes.losses,
      terminatedJobs: terminated
    }, simTimeMs);
  }

  return {
    ok: true,
    cityId: city.id,
    plotIndex: plotIndex,
    buildingId: bId,
    newCaps: newCaps,
    losses: discardRes.losses,
    totalLost: discardRes.totalLost,
    terminatedJobs: terminated
  };
}

// -----------------------------------------------------------------------------
// WP-C: Shared City Crafting Queue (MC-003, MC-004, MC-025, MC-026, MC-037, MC-039)
// -----------------------------------------------------------------------------

export function activateCityCraftingQueue(city, state, scheduler, eventStream) {
  if (!city || !state || !state.world || !scheduler) return null;
  const queue = ensureCityCraftingQueue(city);
  if (queue.length === 0) return null;

  const cfg = getCityCraftingQueueConfig(state, city);
  let activeCount = 0;
  let headPending = null;
  for (let i = 0; i < queue.length; i++) {
    const item = queue[i];
    if (!item) continue;
    if (item.status === 'active') {
      activeCount++;
    } else if (!headPending) {
      headPending = item;
    }
  }
  if (activeCount >= cfg.maxActive || !headPending) return null;

  const recipe = getBulkCraftingRecipe(headPending.recipeId);
  if (!recipe) {
    headPending.status = 'blocked';
    headPending.blockedCode = 'UNKNOWN_RECIPE';
    headPending.blockedReason = 'Unknown crafting recipe "' + String(headPending.recipeId || '') + '".';
    return null;
  }

  // Live re-evaluation of allowed recipes & facility operational status at start (MC-037)
  if (cfg.allowedRecipes.indexOf(recipe.id) === -1) {
    headPending.status = 'blocked';
    headPending.blockedCode = 'RECIPE_DISABLED';
    headPending.blockedReason = 'Recipe "' + recipe.name + '" is disabled in ' + city.name + '.';
    return null;
  }
  const facLvl = getCompletedOperationalFacilityLevel(city, recipe.facilityId);
  if (facLvl < 1) {
    const fDef = CITY_BUILDINGS_CATALOG[recipe.facilityId] || { name: recipe.facilityId };
    headPending.status = 'blocked';
    headPending.blockedCode = 'MISSING_FACILITY';
    headPending.blockedReason = 'Requires operational ' + fDef.name + ' in ' + city.name + '.';
    return null;
  }

  const rawBatches = Number(headPending.batches);
  const spec = resolveCraftingRecipeBoundsAndDuration(state, city, recipe.id, rawBatches);
  if (!spec.ok || !isFinite(rawBatches) || Math.floor(rawBatches) !== rawBatches || rawBatches < spec.minBatches || rawBatches > spec.maxBatches) {
    headPending.status = 'blocked';
    headPending.blockedCode = 'QUANTITY_OUT_OF_BOUNDS';
    headPending.blockedReason = 'Quantity (' + String(headPending.batches) + ') exceeds ' + recipe.name + ' bounds (1..' + spec.maxBatches + ') in ' + city.name + '.';
    return null;
  }
  const batches = Math.floor(rawBatches);
  const lockedDurationMs = Math.max(1, spec.durationMs);

  // Compute & validate exact inputs atomically at start (NO pending debit/reservation!)
  const startCost = {};
  const inKeys = Object.keys(recipe.inputPerBatch);
  for (let k = 0; k < inKeys.length; k++) {
    startCost[inKeys[k]] = recipe.inputPerBatch[inKeys[k]] * batches;
  }

  if (headPending.paid !== true) {
    const debitRes = debitCityResourcesAtomic(city, startCost);
    if (!debitRes.ok) {
      headPending.status = 'blocked';
      headPending.blockedCode = 'INSUFFICIENT_RESOURCES';
      headPending.blockedReason = 'Insufficient local materials in ' + city.name + ' (' + debitRes.reason + ')';
      return null;
    }
    headPending.paid = true;
    headPending.lockedCost = Object.assign({}, startCost);
  } else if (!headPending.lockedCost) {
    headPending.lockedCost = Object.assign({}, startCost);
  }

  const simTimeMs = (state.world.clock && typeof state.world.clock.simTimeMs === 'number') ? state.world.clock.simTimeMs : 0;
  const outputMap = {};
  const outKeys = Object.keys(recipe.outputPerBatch);
  for (let o = 0; o < outKeys.length; o++) {
    outputMap[outKeys[o]] = recipe.outputPerBatch[outKeys[o]] * batches;
  }

  headPending.status = 'active';
  headPending.blockedCode = null;
  headPending.blockedReason = null;
  headPending.lockedDurationMs = lockedDurationMs;
  headPending.lockedOutput = outputMap;
  headPending.startSimTimeMs = simTimeMs;
  headPending.dueSimTimeMs = simTimeMs + lockedDurationMs;

  const job = scheduler.scheduleJob({
    jobId: 'craft_' + city.id + '_' + headPending.queueItemId + '_' + simTimeMs,
    jobType: CRAFTING_JOB_TYPE,
    ownerId: city.id,
    startSimTimeMs: simTimeMs,
    dueSimTimeMs: headPending.dueSimTimeMs,
    payload: {
      cityId: city.id,
      queueItemId: headPending.queueItemId,
      facilityId: recipe.facilityId,
      recipeId: recipe.id,
      batches: batches,
      output: outputMap
    }
  });
  headPending.jobId = job.jobId;

  if (eventStream) {
    eventStream.publish(STREAM_TOPICS.CRAFTING_STARTED, {
      cityId: city.id,
      queueItemId: headPending.queueItemId,
      facilityId: recipe.facilityId,
      recipeId: recipe.id,
      batches: batches,
      lockedCost: headPending.lockedCost,
      lockedDurationMs: lockedDurationMs,
      dueSimTimeMs: headPending.dueSimTimeMs
    }, simTimeMs);
  }
  return headPending;
}

export function retryAllCityCraftingQueues(state, scheduler, eventStream) {
  if (!state || !state.world || !state.world.cities || !scheduler) return;
  const cIds = Object.keys(state.world.cities);
  for (let i = 0; i < cIds.length; i++) {
    const city = state.world.cities[cIds[i]];
    if (city && Array.isArray(city.craftingQueue) && city.craftingQueue.length > 0) {
      activateCityCraftingQueue(city, state, scheduler, eventStream);
    }
  }
}

export function resolveCraftingCompleteJob(job, state, scheduler, eventStream) {
  if (!state || !state.world || !state.world.cities || !job) return;
  const p = job.payload || {};
  const city = state.world.cities[p.cityId];
  if (!city || !Array.isArray(city.craftingQueue)) return;

  // Idempotency guard: only complete if the matching active entry still exists in city.craftingQueue
  const idx = city.craftingQueue.findIndex(function(q) {
    return q && q.status === 'active' && (q.queueItemId === p.queueItemId || q.jobId === job.jobId);
  });
  if (idx === -1) return;

  const entry = city.craftingQueue.splice(idx, 1)[0];
  const simTimeMs = typeof job.dueSimTimeMs === 'number'
    ? job.dueSimTimeMs
    : ((state.world.clock && state.world.clock.simTimeMs) || 0);

  // Live continuous facility verification at completion (MC-037)
  const facLvl = getCompletedOperationalFacilityLevel(city, entry.facilityId);
  if (facLvl < 1) {
    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.CRAFTING_CANCELLED, {
        cityId: city.id,
        queueItemId: entry.queueItemId,
        recipeId: entry.recipeId,
        reason: 'facility_missing_at_completion'
      }, simTimeMs);
    }
    activateCityCraftingQueue(city, state, scheduler, eventStream);
    return;
  }

  // MC-039: Bulk processed output credits what fits at completion and discards excess, recorded per resource.
  const outputMap = entry.lockedOutput || p.output || {};
  const creditRes = creditCityResourcesAccounted(city, outputMap, {
    respectCaps: true,
    reason: 'crafting_complete',
    jobId: entry.queueItemId,
    facilityId: entry.facilityId,
    eventStream: eventStream,
    simTimeMs: simTimeMs,
    recordAlways: true
  });

  if (eventStream) {
    eventStream.publish(STREAM_TOPICS.CRAFTING_COMPLETED, {
      cityId: city.id,
      queueItemId: entry.queueItemId,
      facility: entry.facilityId,
      recipeId: entry.recipeId,
      itemName: entry.recipeName || entry.recipeId,
      batches: entry.batches,
      credited: creditRes && creditRes.ok ? creditRes.credited : {},
      discarded: creditRes && creditRes.ok ? creditRes.discarded : {},
      qty: (creditRes && creditRes.ok && creditRes.credited && creditRes.credited.ingots) || 0
    }, simTimeMs);
  }

  activateCityCraftingQueue(city, state, scheduler, eventStream);
}

export function cancelCityCraftingJob(city, queueItemId, state, scheduler, eventStream) {
  if (!city || !Array.isArray(city.craftingQueue) || city.craftingQueue.length === 0) {
    return { ok: false, reason: 'No crafting job to cancel in ' + (city ? city.name : 'city') };
  }
  const idx = queueItemId
    ? city.craftingQueue.findIndex(function(q) { return q && q.queueItemId === queueItemId; })
    : city.craftingQueue.length - 1;
  if (idx === -1) return { ok: false, reason: 'Crafting job not found in ' + city.name };

  const entry = city.craftingQueue.splice(idx, 1)[0];
  const simTimeMs = (state && state.world && state.world.clock) ? state.world.clock.simTimeMs : 0;
  let refundRes = null;

  if (entry.status === 'active') {
    if (entry.jobId && scheduler) scheduler.cancelJob(entry.jobId);
    if (entry.paid && entry.lockedCost) {
      const cfg = getCityCraftingQueueConfig(state, city, entry.facilityId);
      const ratio = cfg.activeCancelRefundRatio;
      const refundMap = {};
      const keys = Object.keys(entry.lockedCost);
      for (let i = 0; i < keys.length; i++) {
        const amt = Math.floor((entry.lockedCost[keys[i]] || 0) * ratio);
        if (amt > 0) refundMap[keys[i]] = amt;
      }
      if (Object.keys(refundMap).length > 0) {
        refundRes = creditCityResourcesAccounted(city, refundMap, {
          respectCaps: true,
          reason: 'crafting_cancel_refund',
          jobId: entry.queueItemId,
          facilityId: entry.facilityId,
          eventStream: eventStream,
          simTimeMs: simTimeMs
        });
      }
    }
  }

  if (eventStream) {
    eventStream.publish(STREAM_TOPICS.CRAFTING_CANCELLED, {
      cityId: city.id,
      queueItemId: entry.queueItemId,
      recipeId: entry.recipeId,
      wasActive: entry.status === 'active',
      refunded: refundRes && refundRes.ok ? refundRes.credited : {},
      discarded: refundRes && refundRes.ok ? refundRes.discarded : {}
    }, simTimeMs);
  }

  activateCityCraftingQueue(city, state, scheduler, eventStream);
  return {
    ok: true,
    cancelled: entry,
    refunded: refundRes && refundRes.ok ? refundRes.credited : {},
    discarded: refundRes && refundRes.ok ? refundRes.discarded : {}
  };
}

export function reorderCityCraftingQueue(city, queueItemId, direction, state, scheduler, eventStream) {
  if (!city || !Array.isArray(city.craftingQueue)) {
    return { ok: false, reason: 'City crafting queue unavailable.' };
  }
  const idx = city.craftingQueue.findIndex(function(q) { return q && q.queueItemId === queueItemId; });
  if (idx === -1) return { ok: false, reason: 'Crafting queue item not found.' };
  const target = city.craftingQueue[idx];
  if (target.status === 'active') {
    return { ok: false, reason: 'Active crafting jobs cannot be reordered.' };
  }
  const dir = direction === 'down' ? 1 : -1;
  const swapIdx = idx + dir;
  if (swapIdx < 0 || swapIdx >= city.craftingQueue.length) {
    return { ok: false, reason: 'Crafting job is already at queue boundary.' };
  }
  if (city.craftingQueue[swapIdx].status === 'active') {
    return { ok: false, reason: 'Cannot move pending job ahead of an active crafting job.' };
  }
  const tmp = city.craftingQueue[swapIdx];
  city.craftingQueue[swapIdx] = target;
  city.craftingQueue[idx] = tmp;

  activateCityCraftingQueue(city, state, scheduler, eventStream);
  return { ok: true, queue: city.craftingQueue };
}
