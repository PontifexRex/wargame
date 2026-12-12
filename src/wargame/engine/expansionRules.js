// Expansion Unit Lifecycle, Entitlement Accounting, Escalating Settler Costs,
// Footprint Claim Contention & Atomic Additional-City Initialization (MCF-02C WP-D & WP-E)
// Implements MC-040, MC-041, MC-042, MC-047 (MC-D1.3).

import {
  SETTLER_RECRUIT_DURATION_MS,
  CITY_ESTABLISHMENT_DURATION_MS,
  SETTLER_STRATEGIC_SPEED_MULT,
  CITY_CENTER_PLOT_INDEX,
  BASE_BUILD_QUEUE_LIMIT,
  BASE_RECRUIT_QUEUE_LIMIT,
  BASE_TROOP_QUEUE_LIMIT,
  CITY_STORAGE_BASE_CAPACITY
} from '../constants.js';
import { MILITARY_TARGET_STATUS } from '../data/troops.js';
import { OVERWORLD_TERRAIN_DEFS } from '../data/terrain.js';
import { hasPlayerCompletedResearch } from '../data/buildings.js';
import { resolveScopedSetting } from '../../core/scopedSettings.js';
import { getCanonicalPlayerId } from '../../core/canonicalIdentity.js';
import {
  getCityOwnerPlayerId,
  getOwnedCities,
  createDefaultCityPlots,
  createInventoryContainer
} from './state.js';
import {
  getCityCompletedCivicLevel,
  recordResourceAccounting
} from './economicRules.js';

export const SETTLER_RECRUIT_JOB_TYPE = 'SETTLER_RECRUIT_COMPLETE';
export const CITY_ESTABLISHMENT_JOB_TYPE = 'CITY_ESTABLISHMENT_COMPLETE';

export const SETTLER_REQUIRED_CIVIC_LEVEL = 5;
export const SETTLER_REQUIRED_RESEARCH_ID = 'CITY_EXPANSION_001';
export const SETTLER_POPULATION_COST = 2;
export const SETTLER_COST_ESCALATION_EXPONENT = 1.35;

export const SETTLER_BASE_RESOURCE_COST = Object.freeze({
  food:  3000,
  water: 2000,
  wood:  5000,
  stone: 5000,
  gold:  3000
});

export const NEW_CITY_FOUNDING_GRANT = Object.freeze({
  food:   100,
  water:  100,
  wood:   180,
  stone:  150,
  gold:   100,
  ore:    0,
  ingots: 0
});

export const NEW_CITY_FOUNDING_POPULATION = 2;

export function ensureFootprintClaimsMap(world) {
  if (!world || typeof world !== 'object') return {};
  if (!world.footprintClaims || typeof world.footprintClaims !== 'object' || Array.isArray(world.footprintClaims)) {
    world.footprintClaims = {};
  }
  return world.footprintClaims;
}

export function buildFootprintClaimKey(x, y) {
  return Math.floor(Number(x)) + ',' + Math.floor(Number(y));
}

function _expGetUnitOwnerId(unit, state) {
  if (!unit) return null;
  if (unit.ownerPlayerId !== undefined && unit.ownerPlayerId !== null) return unit.ownerPlayerId;
  if (unit.ownerId !== undefined && unit.ownerId !== null) return unit.ownerId;
  return getCanonicalPlayerId(state);
}

export function isExpansionUnitRecord(unit) {
  if (!unit || typeof unit !== 'object') return false;
  return Boolean(
    unit.isExpansionUnit === true ||
    unit.unitType === 'settler' ||
    unit.unitType === 'provincial_leader' ||
    unit.expansionRole === 'settler' ||
    unit.expansionRole === 'provincial_leader'
  );
}

export function isExpansionRecruitmentJob(item) {
  if (!item || typeof item !== 'object') return false;
  return Boolean(
    item.itemKind === 'expansion_unit' ||
    item.unitType === 'settler' ||
    item.unitType === 'provincial_leader' ||
    item.expansionRole === 'settler' ||
    item.expansionRole === 'provincial_leader'
  );
}

// Baseline expansion allowance is 1, raised to 2 by completed Expansion I (CITY_EXPANSION_001).
// Supports an optional test-only scoped override `player_expansion_allowance_override` (null in production).
export function getPlayerExpansionAllowance(state, playerId) {
  const pid = playerId || getCanonicalPlayerId(state);
  const worldId = (state && state.world && state.world.id) || 'world_1';
  const overrideRes = state ? resolveScopedSetting(state, 'player_expansion_allowance_override', {
    universe: 'default',
    world: worldId,
    player: pid
  }) : null;
  if (overrideRes && overrideRes.ok && !overrideRes.isDefault && typeof overrideRes.value === 'number' && overrideRes.value >= 1) {
    return Math.floor(overrideRes.value);
  }
  let allowance = 1;
  if (hasPlayerCompletedResearch(state, pid, SETTLER_REQUIRED_RESEARCH_ID, 1)) {
    allowance += 1;
  }
  return allowance;
}

// Counts owned cities + pending/active expansion creation jobs + completed alive unused expansion units,
// each counted at most once (MC-040). Supports excluding a specific jobId/unitId when computing `other` commitments.
export function getPlayerExpansionCommitments(state, playerId, options) {
  const opts = options || {};
  const pid = playerId || getCanonicalPlayerId(state);
  const excludeJobId = opts.excludeJobId ? String(opts.excludeJobId) : null;
  const excludeUnitId = opts.excludeUnitId ? String(opts.excludeUnitId) : null;

  const ownedCities = [];
  const seenCityIds = {};
  const citiesList = getOwnedCities(state, pid);
  for (let i = 0; i < citiesList.length; i++) {
    const c = citiesList[i];
    if (!c || !c.id || seenCityIds[c.id]) continue;
    seenCityIds[c.id] = true;
    ownedCities.push(c.id);
  }

  const jobs = [];
  const seenJobIds = {};
  for (let ci = 0; ci < citiesList.length; ci++) {
    const city = citiesList[ci];
    const rq = (city && Array.isArray(city.recruitmentQueue)) ? city.recruitmentQueue : [];
    for (let qi = 0; qi < rq.length; qi++) {
      const item = rq[qi];
      if (!isExpansionRecruitmentJob(item)) continue;
      const qId = String(item.queueItemId || ('exp_job_' + city.id + '_' + qi));
      if (excludeJobId && qId === excludeJobId) continue;
      if (seenJobIds[qId]) continue;
      seenJobIds[qId] = true;
      jobs.push({
        queueItemId: qId,
        cityId: city.id,
        status: item.status || 'queued',
        expansionRole: item.expansionRole || item.unitType || 'settler'
      });
    }
  }

  const units = [];
  const seenUnitIds = {};
  const owUnits = (state && state.world && state.world.overworld && Array.isArray(state.world.overworld.units))
    ? state.world.overworld.units
    : [];
  for (let ui = 0; ui < owUnits.length; ui++) {
    const u = owUnits[ui];
    if (!u || !u.alive || u.status === 'settled' || u.status === 'killed') continue;
    if (!isExpansionUnitRecord(u)) continue;
    if (_expGetUnitOwnerId(u, state) !== pid) continue;
    const uId = String(u.id || ('exp_unit_' + ui));
    if (excludeUnitId && uId === excludeUnitId) continue;
    if (seenUnitIds[uId]) continue;
    seenUnitIds[uId] = true;
    units.push({
      unitId: uId,
      status: u.status || 'idle',
      expansionRole: u.expansionRole || u.unitType || 'settler',
      x: u.x,
      y: u.y
    });
  }

  const total = ownedCities.length + jobs.length + units.length;
  const allowance = getPlayerExpansionAllowance(state, pid);
  return {
    playerId: pid,
    allowance: allowance,
    total: total,
    ownedCitiesCount: ownedCities.length,
    pendingOrActiveJobsCount: jobs.length,
    unusedUnitsCount: units.length,
    ownedCityIds: ownedCities,
    jobs: jobs,
    units: units,
    isOverLimit: total > allowance,
    canAdmitNew: total < allowance
  };
}

// Price each bulk resource as ceil(base * n^1.35), where n = max(1, otherCurrentCommitments) excluding self.
// Fixed 2 population cost is NOT escalated; no historical loss surcharge (MC-041, MC-047).
export function computeSettlerRecruitmentCost(otherCurrentCommitments) {
  const rawOther = Math.floor(Number(otherCurrentCommitments) || 0);
  const n = Math.max(1, rawOther);
  const mult = Math.pow(n, SETTLER_COST_ESCALATION_EXPONENT);
  const resources = {};
  const keys = Object.keys(SETTLER_BASE_RESOURCE_COST);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    resources[k] = Math.ceil(SETTLER_BASE_RESOURCE_COST[k] * mult);
  }
  return {
    otherCommitments: n,
    multiplier: mult,
    resources: resources,
    populationCost: SETTLER_POPULATION_COST,
    durationMs: SETTLER_RECRUIT_DURATION_MS
  };
}

export function evaluateSettlerRecruitmentAdmission(state, city, playerId) {
  if (!state || !state.world || !city) {
    return { eligible: false, code: 'INVALID_CITY', reason: 'Target city is unavailable.' };
  }
  const pid = playerId || getCityOwnerPlayerId(city, state) || getCanonicalPlayerId(state);
  if (getCityOwnerPlayerId(city, state) !== pid) {
    return { eligible: false, code: 'OWNERSHIP_MISMATCH', reason: 'Actor does not own city "' + city.name + '".' };
  }
  const civicLvl = getCityCompletedCivicLevel(city);
  if (civicLvl < SETTLER_REQUIRED_CIVIC_LEVEL) {
    return {
      eligible: false,
      code: 'CIVIC_LEVEL_TOO_LOW',
      reason: 'Requires completed Meeting Hall Level ' + SETTLER_REQUIRED_CIVIC_LEVEL + ' in ' + city.name + ' (Current: Lv ' + civicLvl + ').'
    };
  }
  if (!hasPlayerCompletedResearch(state, pid, SETTLER_REQUIRED_RESEARCH_ID, 1)) {
    return {
      eligible: false,
      code: 'MISSING_EXPANSION_RESEARCH',
      reason: 'Requires completed Research: Expansion I.'
    };
  }
  const commitments = getPlayerExpansionCommitments(state, pid);
  if (!commitments.canAdmitNew) {
    return {
      eligible: false,
      code: 'EXPANSION_ALLOWANCE_REACHED',
      reason: 'Player expansion allowance reached (' + commitments.total + '/' + commitments.allowance + ' cities, settler jobs, and active expansion units committed).',
      commitments: commitments
    };
  }
  const rq = Array.isArray(city.recruitmentQueue) ? city.recruitmentQueue : [];
  const maxSlots = city.maxRecruitQueueSlots || BASE_RECRUIT_QUEUE_LIMIT || 3;
  if (rq.length >= maxSlots) {
    return {
      eligible: false,
      code: 'RECRUITMENT_QUEUE_FULL',
      reason: city.name + ' recruitment queue is full (' + rq.length + '/' + maxSlots + ').',
      commitments: commitments
    };
  }
  const previewCost = computeSettlerRecruitmentCost(commitments.total);
  return {
    eligible: true,
    code: 'OK',
    reason: null,
    commitments: commitments,
    previewCost: previewCost
  };
}

export function evaluateSettlerJobStartRequirements(state, city, queueItem) {
  if (!state || !state.world || !city || !queueItem) {
    return { ok: false, reason: 'Invalid settler recruitment context.' };
  }
  const pid = queueItem.ownerPlayerId || getCityOwnerPlayerId(city, state) || getCanonicalPlayerId(state);
  if (getCityOwnerPlayerId(city, state) !== pid) {
    return { ok: false, reason: 'City "' + city.name + '" is no longer owned by player.' };
  }
  const civicLvl = getCityCompletedCivicLevel(city);
  if (civicLvl < SETTLER_REQUIRED_CIVIC_LEVEL) {
    return {
      ok: false,
      reason: 'Requires completed Meeting Hall Level ' + SETTLER_REQUIRED_CIVIC_LEVEL + ' in ' + city.name + ' (Current: Lv ' + civicLvl + ').'
    };
  }
  if (!hasPlayerCompletedResearch(state, pid, SETTLER_REQUIRED_RESEARCH_ID, 1)) {
    return { ok: false, reason: 'Requires completed Research: Expansion I.' };
  }
  const curPop = (city.population && typeof city.population.current === 'number') ? city.population.current : 0;
  if (curPop < SETTLER_POPULATION_COST) {
    return {
      ok: false,
      reason: 'Insufficient local population in ' + city.name + ' (Need ' + SETTLER_POPULATION_COST + ', Available: ' + curPop + ').'
    };
  }
  const otherCommitments = getPlayerExpansionCommitments(state, pid, {
    excludeJobId: queueItem.queueItemId
  }).total;
  const allowance = getPlayerExpansionAllowance(state, pid);
  if (otherCommitments >= allowance) {
    return {
      ok: false,
      reason: 'Player expansion allowance reached (' + otherCommitments + '/' + allowance + ').'
    };
  }
  const costSpec = computeSettlerRecruitmentCost(otherCommitments);
  const stock = city.stockpile || {};
  const resKeys = Object.keys(costSpec.resources);
  const missing = [];
  for (let i = 0; i < resKeys.length; i++) {
    const rk = resKeys[i];
    const req = costSpec.resources[rk];
    const have = Number(stock[rk] || 0);
    if (have < req) {
      missing.push(rk + ' ' + have + '/' + req);
    }
  }
  if (missing.length > 0) {
    return {
      ok: false,
      reason: 'Insufficient local stockpiles in ' + city.name + ' (' + missing.join(', ') + ').',
      costSpec: costSpec
    };
  }
  return {
    ok: true,
    playerId: pid,
    costSpec: costSpec
  };
}

export function computeUnitStrategicSpeedMultiplier(unit) {
  if (!unit || typeof unit !== 'object') return 1.0;
  if (typeof unit.speedMultiplier === 'number' && isFinite(unit.speedMultiplier) && unit.speedMultiplier > 0) {
    return unit.speedMultiplier;
  }
  if (unit.isExpansionUnit === true && unit.unitType === 'settler') {
    return SETTLER_STRATEGIC_SPEED_MULT;
  }
  return 1.0;
}

// Validates world tile footprint for scheduled city establishment (MC-042):
// - Actual buildable terrain rules, in-bounds, no existing city on footprint, no blocking POI/threat,
//   no overlapping competing footprint claim, and NO arbitrary extra minimum-distance rule.
export function validateCityEstablishmentFootprint(state, x, y, claimingUnitId) {
  if (!state || !state.world || !state.world.overworld) {
    return { ok: false, code: 'NO_OVERWORLD', reason: 'Overworld map is unavailable.' };
  }
  const world = state.world;
  const ow = world.overworld;
  const tx = Math.floor(Number(x));
  const ty = Math.floor(Number(y));
  if (!isFinite(tx) || !isFinite(ty) || tx < 0 || ty < 0 || tx >= ow.width || ty >= ow.height) {
    return { ok: false, code: 'OUT_OF_BOUNDS', reason: 'Target tile is outside Overworld bounds.' };
  }
  const tId = (ow.tiles && ow.tiles[ty]) ? ow.tiles[ty][tx] : -1;
  const tDef = OVERWORLD_TERRAIN_DEFS[tId];
  if (!tDef || !tDef.buildable) {
    return {
      ok: false,
      code: 'UNBUILDABLE_TERRAIN',
      reason: 'Cities can only be established on Sunlit Grasslands or Verdant River Vales.'
    };
  }

  const cities = world.cities || {};
  const cIds = Object.keys(cities);
  for (let i = 0; i < cIds.length; i++) {
    const c = cities[cIds[i]];
    if (c && c.x === tx && c.y === ty) {
      return {
        ok: false,
        code: 'FOOTPRINT_OCCUPIED_BY_CITY',
        reason: 'Footprint (' + tx + ', ' + ty + ') is already occupied by ' + (c.name || c.id) + '.'
      };
    }
  }

  const pois = Array.isArray(ow.pois) ? ow.pois : [];
  for (let pi = 0; pi < pois.length; pi++) {
    const poi = pois[pi];
    if (!poi || poi.x !== tx || poi.y !== ty) continue;
    if (poi.type === 'dungeon_entrance' || !poi.depleted) {
      return {
        ok: false,
        code: 'FOOTPRINT_OCCUPIED_BY_POI',
        reason: 'Footprint (' + tx + ', ' + ty + ') is occupied by ' + (poi.name || 'an Overworld site') + '.'
      };
    }
  }

  const mTargets = Array.isArray(ow.militaryTargets) ? ow.militaryTargets : [];
  for (let mi = 0; mi < mTargets.length; mi++) {
    const mt = mTargets[mi];
    if (!mt || mt.x !== tx || mt.y !== ty) continue;
    if (mt.status !== (MILITARY_TARGET_STATUS && MILITARY_TARGET_STATUS.CLEARED ? MILITARY_TARGET_STATUS.CLEARED : 'cleared')) {
      return {
        ok: false,
        code: 'FOOTPRINT_BLOCKED_BY_THREAT',
        reason: 'Footprint (' + tx + ', ' + ty + ') is blocked by active threat ' + (mt.name || mt.id) + '.'
      };
    }
  }

  const hostiles = Array.isArray(ow.hostiles) ? ow.hostiles : [];
  for (let hi = 0; hi < hostiles.length; hi++) {
    const h = hostiles[hi];
    if (h && h.alive && h.x === tx && h.y === ty) {
      return {
        ok: false,
        code: 'FOOTPRINT_BLOCKED_BY_HOSTILE',
        reason: 'Footprint (' + tx + ', ' + ty + ') is contested by ' + (h.name || 'hostile forces') + '.'
      };
    }
  }

  const claims = ensureFootprintClaimsMap(world);
  const key = buildFootprintClaimKey(tx, ty);
  const existingClaim = claims[key] || null;
  if (existingClaim && existingClaim.unitId && existingClaim.unitId !== claimingUnitId) {
    return {
      ok: false,
      code: 'FOOTPRINT_CLAIMED',
      reason: 'Footprint (' + tx + ', ' + ty + ') is already claimed by another active city establishment.'
    };
  }

  return { ok: true, code: 'OK', x: tx, y: ty, claimKey: key };
}

export function claimCityEstablishmentFootprint(world, claimSpec) {
  const claims = ensureFootprintClaimsMap(world);
  const key = buildFootprintClaimKey(claimSpec.x, claimSpec.y);
  claims[key] = {
    claimKey: key,
    x: Math.floor(Number(claimSpec.x)),
    y: Math.floor(Number(claimSpec.y)),
    unitId: claimSpec.unitId,
    ownerPlayerId: claimSpec.ownerPlayerId,
    cityName: claimSpec.cityName || null,
    jobId: claimSpec.jobId || null,
    startSimTimeMs: claimSpec.startSimTimeMs || 0,
    dueSimTimeMs: claimSpec.dueSimTimeMs || CITY_ESTABLISHMENT_DURATION_MS
  };
  return claims[key];
}

export function releaseCityEstablishmentFootprint(world, unitId, claimKey) {
  if (!world || !world.footprintClaims || typeof world.footprintClaims !== 'object') return false;
  let released = false;
  if (claimKey && world.footprintClaims[claimKey]) {
    if (!unitId || world.footprintClaims[claimKey].unitId === unitId) {
      delete world.footprintClaims[claimKey];
      released = true;
    }
  }
  if (unitId) {
    const keys = Object.keys(world.footprintClaims);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (world.footprintClaims[k] && world.footprintClaims[k].unitId === unitId) {
        delete world.footprintClaims[k];
        released = true;
      }
    }
  }
  return released;
}

export function generateNextStableCityId(world, runtime) {
  const cities = (world && world.cities) ? world.cities : {};
  if (runtime && runtime.idGen && typeof runtime.idGen.nextId === 'function') {
    return runtime.idGen.nextId('city', cities);
  }
  let maxSeq = Object.keys(cities).length;
  const cIds = Object.keys(cities);
  for (let i = 0; i < cIds.length; i++) {
    const m = String(cIds[i]).match(/^city_(\d+)$/);
    if (m) {
      maxSeq = Math.max(maxSeq, Number(m[1]) || 0);
    }
  }
  const prevSeq = (world && typeof world.nextCitySeq === 'number' && isFinite(world.nextCitySeq)) ? world.nextCitySeq : 0;
  let seq = Math.max(prevSeq, maxSeq) + 1;
  while (cities['city_' + seq]) {
    seq++;
  }
  if (world) world.nextCitySeq = seq;
  return 'city_' + seq;
}

// Creates a newly founded additional city with Meeting Hall Lv 1 only and exact MC-D1.3 starter grant,
// recording the one-time intentional resource source (`city_founding_grant`) exactly once.
export function createFoundedExpansionCity(state, spec, runtime, eventStream) {
  const world = state.world;
  const cityId = generateNextStableCityId(world, runtime);
  const existingCount = Object.keys(world.cities || {}).length;
  const cityName = String(spec.cityName || ('Bastion ' + (existingCount + 1))).trim() || ('Bastion ' + (existingCount + 1));
  const simTimeMs = typeof spec.simTimeMs === 'number' ? spec.simTimeMs : ((world.clock && world.clock.simTimeMs) || 0);
  const ownerId = spec.ownerPlayerId || getCanonicalPlayerId(state);

  const newCity = {
    id: cityId,
    ownerPlayerId: ownerId,
    name: cityName,
    x: spec.x,
    y: spec.y,
    level: 1,
    foundedAtSimMs: simTimeMs,
    foundedByUnitId: spec.unitId || null,
    stockpile: {
      food:   NEW_CITY_FOUNDING_GRANT.food,
      water:  NEW_CITY_FOUNDING_GRANT.water,
      wood:   NEW_CITY_FOUNDING_GRANT.wood,
      stone:  NEW_CITY_FOUNDING_GRANT.stone,
      gold:   NEW_CITY_FOUNDING_GRANT.gold,
      ore:    NEW_CITY_FOUNDING_GRANT.ore,
      ingots: NEW_CITY_FOUNDING_GRANT.ingots
    },
    provisions: {
      potions: 0,
      recalls: 0
    },
    gems: {
      ruby: 0,
      emerald: 0,
      sapphire: 0,
      topaz: 0,
      void_diamond: 0
    },
    buildings: {
      meeting_hall: 1
    },
    population: {
      current: NEW_CITY_FOUNDING_POPULATION,
      max: 10,
      growthProgress: 0,
      starving: false,
      starveTicks: 0
    },
    plots: createDefaultCityPlots(cityId),
    selectedPlotIndex: CITY_CENTER_PLOT_INDEX !== undefined ? CITY_CENTER_PLOT_INDEX : 27,
    buildQueue: [],
    maxBuildQueueSlots: BASE_BUILD_QUEUE_LIMIT || 3,
    craftingQueue: [],
    accountingLog: [],
    recruitmentQueue: [],
    maxRecruitQueueSlots: BASE_RECRUIT_QUEUE_LIMIT || 3,
    troopTrainingQueue: [],
    maxTroopQueueSlots: BASE_TROOP_QUEUE_LIMIT || 3,
    storage: createInventoryContainer('city_storage_' + cityId, cityName + ' Vault Storage', CITY_STORAGE_BASE_CAPACITY || 200)
  };

  recordResourceAccounting(newCity, {
    reason: 'city_founding_grant',
    credited: {
      food:  NEW_CITY_FOUNDING_GRANT.food,
      water: NEW_CITY_FOUNDING_GRANT.water,
      wood:  NEW_CITY_FOUNDING_GRANT.wood,
      stone: NEW_CITY_FOUNDING_GRANT.stone,
      gold:  NEW_CITY_FOUNDING_GRANT.gold
    },
    discarded: {},
    jobId: spec.jobId || null,
    facilityId: 'meeting_hall'
  }, eventStream || null, simTimeMs);

  return newCity;
}
