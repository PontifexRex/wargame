// Wargame Authoritative State Store, Universe -> World -> Cities -> Units Hierarchy & Save Serialization

import {
  WARGAME_SCHEMA_VERSION,
  WARGAME_STORAGE_KEY,
  CAMPAIGN_PHASES,
  WARGAME_VIEWS,
  OVERWORLD_MAP_W,
  OVERWORLD_MAP_H,
  RESOURCE_PRODUCTION_INTERVAL_MS,
  CITY_GRID_COLS,
  CITY_GRID_ROWS,
  CITY_TOTAL_PLOTS,
  CITY_CENTER_PLOT_INDEX,
  DEFAULT_STORAGE_CAPS,
  BASE_POPULATION_CAP,
  HUT_POPULATION_PER_LEVEL,
  BASE_MAX_HERO_ROSTER,
  CITY_STORAGE_BASE_CAPACITY,
  BASE_TROOP_QUEUE_LIMIT,
  SETTLER_RECRUIT_DURATION_MS,
  CITY_ESTABLISHMENT_DURATION_MS,
  SETTLER_STRATEGIC_SPEED_MULT
} from '../constants.js';
import { generateOverworldMap, isOverworldTilePassable, createDefaultMilitaryTargets } from './pathfinding.js';
import { isInOverworldBounds, areHexesAdjacent } from './hexSpatial.js';
import { createInitialTasksState } from './taskEngine.js';
import {
  CITY_PLOT_SLOTS,
  CITY_BUILDINGS_CATALOG,
  normalizeBuildingId,
  computeBuildingStorageContribution,
  computeBuildingHousingContribution
} from '../data/buildings.js';
import { HERO_RECRUITMENT_CATALOG } from '../data/heroRecruitment.js';
import { normalizeEquipmentItem, isItemSecured, normalizeHeroConsumablesFromLegacy, syncHeroConsumablesMirror } from '../../data/items.js';
import { CLASSES, isClassDungeonEligible, normalizeHeroClassId } from '../../data/classes.js';
import { computeHeroDerivedStats, normalizeHeroBonusStats } from '../../core/heroStats.js';
import { normalizeHeroKnowledge } from '../../core/knowledge.js';
import { normalizeActorAbilityState } from '../../core/abilityEngine.js';
import { resolveScopedSetting } from '../../core/scopedSettings.js';
import { migrateProgressionToPerPlayerQueues } from '../../progression/progressionState.js';
import {
  getTroopDefinition,
  normalizeLegacyTroopDefId,
  TROOP_LOCATION_TYPES,
  MILITARY_TARGET_STATUS,
  getBlockingMilitaryTargetForAccess,
  isActiveDeployedArmy,
  parseArmyDisplayNumber
} from '../data/troops.js';
import { createDefaultProgressionState, ensureProgressionState } from '../../progression/progressionState.js';
import { normalizeHeroDevelopment, grantHeroSubjectCredit } from '../../progression/heroDevelopment.js';
import { PROTOTYPE_TRAINING_DEFINITIONS } from '../../progression/researchCatalog.js';
import { CANONICAL_PLAYER_ID, ensureCanonicalPlayerIdentity, getCanonicalPlayerId } from '../../core/canonicalIdentity.js';
import { packDungeonWorldSnapshot } from '../../engine/state.js';

export function createTitleScreenState() {
  return {
    schemaVersion: WARGAME_SCHEMA_VERSION,
    campaignPhase: CAMPAIGN_PHASES.TITLE,
    activeView: WARGAME_VIEWS.OVERWORLD,
    universe: {
      id: 'universe_prime',
      name: 'Aethelgard Astral Cosmos',
      createdAt: Date.now()
    },
    world: null
  };
}

export function createNewCampaignWorldState(options = {}) {
  const houseName = String(options.houseName || 'House Vanguard').trim() || 'House Vanguard';
  const worldName = String(options.worldName || 'Starfall Frontier').trim() || 'Starfall Frontier';
  const seedCode  = String(options.seedCode  || 'STAR-7777').trim() || 'STAR-7777';
  const simSpeed  = typeof options.simSpeed === 'number' && options.simSpeed > 0 ? options.simSpeed : 1;

  const overworld = generateOverworldMap(OVERWORLD_MAP_W, OVERWORLD_MAP_H, seedCode);

  return {
    schemaVersion: WARGAME_SCHEMA_VERSION,
    campaignPhase: CAMPAIGN_PHASES.SETTLER_PIONEER,
    activeView: WARGAME_VIEWS.OVERWORLD,
    universe: {
      id: 'universe_prime',
      name: 'Aethelgard Astral Cosmos',
      createdAt: Date.now()
    },
    world: {
      id: 'world_prime',
      campaignId: 'camp_' + seedCode + '_' + Date.now() + '_' + Math.floor(Math.random() * 10000),
      name: worldName,
      seedCode: seedCode,
      player: {
        id: CANONICAL_PLAYER_ID,
        houseName: houseName,
        guildArchetype: 'adventurer', // 'adventurer' | 'war' | 'social'
        divineFavor: 0,
        inventoryStacks: {},
        entitlements: {}
      },
      clock: {
        simTimeMs: 0,
        lastRealTimestamp: Date.now(),
        speedMultiplier: simSpeed,
        paused: false,
        nextResourceTickMs: RESOURCE_PRODUCTION_INTERVAL_MS
      },
      // Pioneer supply wagon stockpile before founding first city
      realmStockpile: {
        wood: 50,
        stone: 50,
        food: 100,
        gold: 50,
        water: 50,
        ore: 20
      },
      overworld: overworld,
      cities: {},
      activeCityId: null,
      constructionQueues: {},
      constructionQueueConfig: {
        maxConcurrency: 1,
        maxQueueSlots: 3
      },
      // Heroes & Parties only exist AFTER a Guild Hall is constructed!
      roster: {
        maxHeroes: BASE_MAX_HERO_ROSTER || 3,
        overallLeaderHeroId: null
      },
      heroes: [],
      parties: [],
      troopGroups: [],
      battleHistory: [],
      tasks: createInitialTasksState(),
      progression: createDefaultProgressionState(0),
      scheduledJobs: [],
      stats: {
        totalUnitSteps: 0,
        citiesFounded: 0,
        buildingsCompleted: 0,
        resourcesHarvested: 0,
        heroesRecruited: 0,
        troopsTrained: 0,
        dungeonsEntered: 0,
        expeditionsBanked: 0,
        skirmishesWon: 0
      }
    }
  };
}

export function createDefaultCityPlots(cityId) {
  const plots = [];
  const total = CITY_TOTAL_PLOTS || 64;
  const cols = CITY_GRID_COLS || 8;
  const centerIdx = CITY_CENTER_PLOT_INDEX !== undefined ? CITY_CENTER_PLOT_INDEX : 27;

  for (let i = 0; i < total; i++) {
    const px = i % cols;
    const py = Math.floor(i / cols);
    const isCenter = i === centerIdx;

    plots.push({
      plotIndex: i,
      x: px,
      y: py,
      label: isCenter ? 'Meeting Hall Plot' : ('Plot (' + px + ', ' + py + ')'),
      instanceId: isCenter ? ('civic_' + (cityId || 'city')) : null,
      buildingId: isCenter ? 'meeting_hall' : null,
      level: isCenter ? 1 : 0,
      underConstruction: false,
      demolishing: false,
      relocating: false,
      activeJobId: null
    });
  }
  return plots;
}

export function createInventoryContainer(id, name, capacity) {
  return {
    id: id || 'container_default',
    name: name || 'Storage Vault',
    capacity: typeof capacity === 'number' && capacity > 0 ? capacity : (CITY_STORAGE_BASE_CAPACITY || 200),
    items: []
  };
}

export function computeCityStorageSlotCapacity(city, options) {
  let cap = CITY_STORAGE_BASE_CAPACITY || 200;
  if (!city || !Array.isArray(city.plots)) return cap;
  const excludeIdx = (options && typeof options.excludePlotIndex === 'number') ? options.excludePlotIndex : -1;
  for (let i = 0; i < city.plots.length; i++) {
    const p = city.plots[i];
    if (!p || p.plotIndex === excludeIdx) continue;
    // Completed level remains active during upgrades & scheduled demolition until removal completes (MC-038 / MC-044)
    if (!p.buildingId || (p.level || 0) <= 0) continue;
    const bDef = CITY_BUILDINGS_CATALOG[p.buildingId];
    if (bDef && bDef.inventorySlotBonus) {
      cap += bDef.inventorySlotBonus * (p.level || 1);
    }
  }
  return cap;
}

export function getCityOwnerPlayerId(city, state) {
  if (!city || typeof city !== 'object') return null;
  if (city.ownerPlayerId !== undefined) return city.ownerPlayerId;
  if (city.ownerId !== undefined) return city.ownerId;
  const w = state && state.world ? state.world : null;
  return (w && w.player && w.player.id) || (state ? getCanonicalPlayerId(state) : null);
}

export function getOwnedCities(state, actorPlayerId, options) {
  if (!state || !state.world || !state.world.cities) return [];
  const isRemote = Boolean(options && options.remoteHost);
  const pid = actorPlayerId || getCanonicalPlayerId(state);
  const cities = state.world.cities;
  const keys = Object.keys(cities);
  const out = [];
  for (let i = 0; i < keys.length; i++) {
    const c = cities[keys[i]];
    if (!c) continue;
    if (isRemote) {
      const explicitOwner = c.ownerPlayerId !== undefined ? c.ownerPlayerId : c.ownerId;
      if (!explicitOwner || explicitOwner !== pid) continue;
    } else if (getCityOwnerPlayerId(c, state) !== pid) {
      continue;
    }
    out.push(c);
  }
  return out;
}

export function getSelectedOwnedCity(state, actorPlayerId) {
  const owned = getOwnedCities(state, actorPlayerId);
  if (owned.length === 0) return null;
  const activeId = state && state.world ? state.world.activeCityId : null;
  if (activeId) {
    const match = owned.find(function(c) { return c.id === activeId; });
    if (match) return match;
  }
  return owned[0];
}

export const KNOWN_STOCKPILE_RESOURCES = Object.freeze(['wood', 'stone', 'food', 'gold', 'water', 'ore', 'ingots']);

/**
 * Validates a resource map against known stockpile resource IDs and finite non-negative numbers.
 * Rejects NaN, Infinity, negative numbers, and unknown resource keys (zero silent coercion).
 */
export function validateResourceAmounts(amounts) {
  if (!amounts || typeof amounts !== 'object' || Array.isArray(amounts)) {
    return { ok: false, reason: 'Resource amounts must be a plain object.' };
  }
  const keys = Object.keys(amounts);
  const normalized = {};
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (KNOWN_STOCKPILE_RESOURCES.indexOf(k) === -1) {
      return { ok: false, reason: 'Unknown stockpile resource "' + k + '".' };
    }
    const raw = amounts[k];
    if (raw === undefined || raw === null || raw === 0) continue;
    if (typeof raw !== 'number' || !isFinite(raw) || raw < 0) {
      return { ok: false, reason: 'Invalid amount for resource "' + k + '": must be a finite non-negative number.' };
    }
    normalized[k] = raw;
  }
  return { ok: true, amounts: normalized };
}

/**
 * Checks whether a single city's local stockpile satisfies all required resource costs.
 */
export function hasCityResources(city, costs) {
  if (!city || !city.stockpile || typeof city.stockpile !== 'object') {
    return { ok: false, reason: 'City stockpile is unavailable.', shortfalls: [] };
  }
  const val = validateResourceAmounts(costs);
  if (!val.ok) {
    return { ok: false, reason: val.reason, shortfalls: [] };
  }
  const keys = Object.keys(val.amounts);
  const shortfalls = [];
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const req = val.amounts[k];
    const cur = Number(city.stockpile[k] || 0);
    if (!isFinite(cur) || cur < req) {
      shortfalls.push({ resourceId: k, available: isFinite(cur) ? cur : 0, required: req });
    }
  }
  if (shortfalls.length > 0) {
    return {
      ok: false,
      reason: 'Insufficient local stockpiles in ' + (city.name || city.id) + ': ' + shortfalls.map(function(s) {
        return s.resourceId + ' (' + s.available + '/' + s.required + ')';
      }).join(', '),
      shortfalls: shortfalls
    };
  }
  return { ok: true, amounts: val.amounts, shortfalls: [] };
}

/**
 * Atomic all-or-nothing deduction from a single city's local stockpile.
 * Never borrows from other cities or mutates on validation/shortfall failure.
 */
export function debitCityResourcesAtomic(city, costs) {
  const check = hasCityResources(city, costs);
  if (!check.ok) return check;
  const keys = Object.keys(check.amounts);
  const debited = {};
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const amt = check.amounts[k];
    const prev = Number(city.stockpile[k] || 0);
    const next = prev - amt;
    // Guard against floating-point epsilon below zero
    city.stockpile[k] = next < 0 && next > -1e-9 ? 0 : next;
    debited[k] = amt;
  }
  return { ok: true, cityId: city.id, debited: debited, shortfalls: [] };
}

/**
 * Credits validated resource amounts to a single city's local stockpile.
 * When `options.respectCaps === true`, enforces independent per-resource caps
 * without truncating preexisting balances above cap or blocking other resources.
 */
export function creditCityResources(city, gains, options) {
  if (!city || !city.stockpile || typeof city.stockpile !== 'object') {
    return { ok: false, reason: 'City stockpile is unavailable.' };
  }
  const val = validateResourceAmounts(gains);
  if (!val.ok) return val;
  const opts = options || {};
  const respectCaps = Boolean(opts.respectCaps);
  const caps = respectCaps ? (opts.caps || computeCityStorageCaps(city)) : null;
  const keys = Object.keys(val.amounts);
  const credited = {};
  const capped = {};
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const amt = val.amounts[k];
    const prev = Number(city.stockpile[k] || 0);
    const base = isFinite(prev) ? prev : 0;
    if (respectCaps && caps && typeof caps[k] === 'number' && isFinite(caps[k])) {
      const cap = caps[k];
      if (base >= cap) {
        credited[k] = 0;
        capped[k] = amt;
      } else {
        const next = Math.min(cap, base + amt);
        city.stockpile[k] = next;
        credited[k] = next - base;
        if (next - base < amt) capped[k] = amt - (next - base);
      }
    } else {
      city.stockpile[k] = base + amt;
      credited[k] = amt;
    }
  }
  return { ok: true, cityId: city.id, credited: credited, capped: capped };
}

export function computeEmpireAggregateStockpile(state, actorPlayerId) {
  const totals = { wood: 0, stone: 0, food: 0, gold: 0, water: 0, ore: 0, ingots: 0 };
  const owned = getOwnedCities(state, actorPlayerId);
  const keys = Object.keys(totals);
  for (let i = 0; i < owned.length; i++) {
    const stock = owned[i] && owned[i].stockpile ? owned[i].stockpile : null;
    if (!stock) continue;
    for (let k = 0; k < keys.length; k++) {
      const rk = keys[k];
      totals[rk] += Number(stock[rk] || 0);
    }
  }
  return totals;
}

export function buildCityScopePath(state, city, buildingId) {
  const worldId = (state && state.world && state.world.id) || 'world_1';
  const ownerId = city ? getCityOwnerPlayerId(city, state) : getCanonicalPlayerId(state);
  const path = {
    universe: 'default',
    world: worldId
  };
  if (ownerId) path.player = ownerId;
  if (city && city.id) path.city = city.id;
  if (typeof buildingId === 'string' && buildingId.trim()) path.building = buildingId.trim();
  return path;
}

export function getPlayerConstructionQueueConfig(state, playerId) {
  const cfg = (state && state.world && state.world.constructionQueueConfig) || {};
  const pid = playerId || getCanonicalPlayerId(state);
  const scopePath = {
    universe: 'default',
    world: (state && state.world && state.world.id) || 'world_1',
    player: pid
  };
  const scopedConc = resolveScopedSetting(state, 'construction_queue_max_concurrency', scopePath);
  const scopedSlots = resolveScopedSetting(state, 'construction_queue_max_slots', scopePath);
  const resolvedConc = (scopedConc && scopedConc.ok && !scopedConc.isDefault)
    ? scopedConc.value
    : ((typeof cfg.maxConcurrency === 'number' && cfg.maxConcurrency >= 1) ? Math.floor(cfg.maxConcurrency) : ((scopedConc && scopedConc.ok) ? scopedConc.value : 1));
  const resolvedSlots = (scopedSlots && scopedSlots.ok && !scopedSlots.isDefault)
    ? scopedSlots.value
    : ((typeof cfg.maxQueueSlots === 'number' && cfg.maxQueueSlots >= 1) ? Math.floor(cfg.maxQueueSlots) : ((scopedSlots && scopedSlots.ok) ? scopedSlots.value : 3));
  return {
    maxConcurrency: resolvedConc,
    maxQueueSlots: resolvedSlots
  };
}

export function getCityCraftingQueueConfig(state, city, buildingId) {
  const scopePath = buildCityScopePath(state, city, buildingId || 'smeltery');
  const maxActiveRes = resolveScopedSetting(state, 'city_crafting_queue_max_active', scopePath);
  const maxPendingRes = resolveScopedSetting(state, 'city_crafting_queue_max_pending', scopePath);
  const durRes = resolveScopedSetting(state, 'smeltery_batch_duration_ms', scopePath);
  const refundRes = resolveScopedSetting(state, 'city_crafting_active_cancel_refund_ratio', scopePath);
  const recipesRes = resolveScopedSetting(state, 'city_allowed_bulk_recipes', scopePath);
  const modeRes = resolveScopedSetting(state, 'city_crafting_scheduling_mode', scopePath);
  const maxActive = (maxActiveRes && maxActiveRes.ok) ? maxActiveRes.value : 1;
  const maxPending = (maxPendingRes && maxPendingRes.ok) ? maxPendingRes.value : 5;
  return {
    maxActive: maxActive,
    maxPending: maxPending,
    maxQueueSlots: maxActive + maxPending,
    smelteryBatchDurationMs: (durRes && durRes.ok && !durRes.isDefault && typeof durRes.value === 'number' && durRes.value > 0) ? durRes.value : null,
    activeCancelRefundRatio: (refundRes && refundRes.ok) ? refundRes.value : 0.5,
    allowedRecipes: (recipesRes && recipesRes.ok && Array.isArray(recipesRes.value)) ? recipesRes.value : ['smelt_ingots'],
    schedulingMode: (modeRes && modeRes.ok) ? modeRes.value : 'sequential'
  };
}

export function ensurePlayerConstructionQueue(state, playerId) {
  if (!state || !state.world) return [];
  if (!state.world.constructionQueues || typeof state.world.constructionQueues !== 'object') {
    state.world.constructionQueues = {};
  }
  const pid = playerId || getCanonicalPlayerId(state);
  if (!Array.isArray(state.world.constructionQueues[pid])) {
    state.world.constructionQueues[pid] = [];
  }
  return state.world.constructionQueues[pid];
}

export function getPlayerConstructionQueue(state, playerId) {
  if (!state || !state.world || !state.world.constructionQueues) return [];
  const pid = playerId || getCanonicalPlayerId(state);
  return Array.isArray(state.world.constructionQueues[pid]) ? state.world.constructionQueues[pid] : [];
}

/**
 * Synchronizes each city's legacy `city.buildQueue` view strictly from the canonical
 * player-level construction queue (`world.constructionQueues[ownerPlayerId]`).
 * Never creates independent queues; preserves read-only compatibility for renderers/tests.
 */
export function syncAllCityBuildQueueMirrors(state) {
  if (!state || !state.world || !state.world.cities) return;
  const w = state.world;
  const cityIds = Object.keys(w.cities);
  for (let i = 0; i < cityIds.length; i++) {
    const c = w.cities[cityIds[i]];
    if (!c) continue;
    const ownerId = getCityOwnerPlayerId(c, state);
    const pQueue = (w.constructionQueues && ownerId && Array.isArray(w.constructionQueues[ownerId]))
      ? w.constructionQueues[ownerId]
      : [];
    c.buildQueue = pQueue.filter(function(item) {
      return item && item.cityId === c.id;
    });
  }
}

/**
 * Idempotent migration of legacy per-city `city.buildQueue[]` entries into canonical
 * player-level `world.constructionQueues[ownerPlayerId]` (MCF-01 Rev2 §4.2.1).
 * - Already-paid legacy active & legacy pending items are tagged `paid: true` so they are never double-charged.
 * - Multiple simultaneously active legacy jobs for one player are grandfathered without altering due times.
 * - Safe and idempotent when re-run on already-migrated saves.
 */
export function migrateLegacyBuildQueuesToPlayer(state) {
  if (!state || !state.world) return;
  const w = state.world;
  if (!w.constructionQueueConfig || typeof w.constructionQueueConfig !== 'object') {
    w.constructionQueueConfig = { maxConcurrency: 1, maxQueueSlots: 3 };
  }
  const hadCanonicalByOwner = {};
  if (w.constructionQueues && typeof w.constructionQueues === 'object') {
    const preOwners = Object.keys(w.constructionQueues);
    for (let pi = 0; pi < preOwners.length; pi++) {
      if (Array.isArray(w.constructionQueues[preOwners[pi]]) && w.constructionQueues[preOwners[pi]].length > 0) {
        hadCanonicalByOwner[preOwners[pi]] = true;
      }
    }
  } else {
    w.constructionQueues = {};
  }

  const cities = w.cities || {};
  const cityIds = Object.keys(cities);

  // Build seen set from existing canonical queues
  const seenIds = {};
  const existingOwners = Object.keys(w.constructionQueues);
  for (let oi = 0; oi < existingOwners.length; oi++) {
    const pid = existingOwners[oi];
    const arr = Array.isArray(w.constructionQueues[pid]) ? w.constructionQueues[pid] : [];
    const cleaned = [];
    for (let qi = 0; qi < arr.length; qi++) {
      const item = arr[qi];
      if (!item || !item.cityId || !cities[item.cityId]) continue;
      if (getCityOwnerPlayerId(cities[item.cityId], state) !== pid) continue;
      if (item.buildingId) {
        const normId = normalizeBuildingId(item.buildingId);
        if (!normId || !CITY_BUILDINGS_CATALOG[normId]) continue;
        item.buildingId = normId;
        item.buildingName = CITY_BUILDINGS_CATALOG[normId].name;
      }
      item.ownerPlayerId = pid;
      if (typeof item.paid !== 'boolean') {
        item.paid = (item.status === 'building' || item.status === 'demolishing' || item.status === 'moving');
      }
      if (item.blockedReason === undefined) item.blockedReason = null;
      if (item.queueItemId) seenIds[item.queueItemId] = true;
      cleaned.push(item);
    }
    w.constructionQueues[pid] = cleaned;
  }

  // Migrate any legacy city.buildQueue entries not yet in canonical queues
  for (let ci = 0; ci < cityIds.length; ci++) {
    const c = cities[cityIds[ci]];
    if (!c || !Array.isArray(c.buildQueue) || c.buildQueue.length === 0) continue;
    const ownerId = getCityOwnerPlayerId(c, state);
    if (!ownerId) continue;
    const pQueue = ensurePlayerConstructionQueue(state, ownerId);
    for (let bi = 0; bi < c.buildQueue.length; bi++) {
      const bq = c.buildQueue[bi];
      if (!bq) continue;
      if (bq.queueItemId && seenIds[bq.queueItemId]) continue;
      const normId = bq.buildingId ? normalizeBuildingId(bq.buildingId) : null;
      if (bq.buildingId && (!normId || !CITY_BUILDINGS_CATALOG[normId])) continue;
      if (normId) {
        bq.buildingId = normId;
        bq.buildingName = CITY_BUILDINGS_CATALOG[normId].name;
      }
      bq.cityId = c.id;
      bq.ownerPlayerId = ownerId;
      // Legacy pre-MCF-01 saves deducted resources at enqueue for both active and queued build items
      if (typeof bq.paid !== 'boolean') {
        const isActive = (bq.status === 'building' || bq.status === 'demolishing' || bq.status === 'moving');
        bq.paid = isActive || (!hadCanonicalByOwner[ownerId] && (!bq.type || bq.type === 'build'));
      }
      if (bq.blockedReason === undefined) bq.blockedReason = null;
      if (!bq.queueItemId) {
        bq.queueItemId = 'q_mig_' + c.id + '_' + bi;
      }
      seenIds[bq.queueItemId] = true;
      pQueue.push(bq);
    }
  }

  // Partition active/grandfathered jobs before pending jobs (preserving relative order) & mark grandfathered
  const maxConc = getPlayerConstructionQueueConfig(state).maxConcurrency;
  const allOwners = Object.keys(w.constructionQueues);
  for (let oi = 0; oi < allOwners.length; oi++) {
    const q = w.constructionQueues[allOwners[oi]];
    const activeItems = [];
    const pendingItems = [];
    for (let qi = 0; qi < q.length; qi++) {
      const item = q[qi];
      if (!item) continue;
      if (item.status === 'building' || item.status === 'demolishing' || item.status === 'moving') {
        activeItems.push(item);
        if (activeItems.length > maxConc) {
          item.grandfathered = true;
        }
      } else {
        pendingItems.push(item);
      }
    }
    w.constructionQueues[allOwners[oi]] = activeItems.concat(pendingItems);
  }

  syncAllCityBuildQueueMirrors(state);
}

export function getPrimaryCity(state) {
  if (!state || !state.world || !state.world.cities) return null;
  const pid = getCanonicalPlayerId(state);
  if (state.world.activeCityId && state.world.cities[state.world.activeCityId]) {
    const active = state.world.cities[state.world.activeCityId];
    if (getCityOwnerPlayerId(active, state) === pid) {
      return active;
    }
  }
  const owned = getOwnedCities(state, pid);
  return owned.length > 0 ? owned[0] : null;
}

/**
 * Authoritative city resolver (AT-F02.2 + MCF-01 Rev2):
 * - Explicit requestedCityId resolves ONLY that exact city and verifies ownership (never falls back to activeCityId).
 * - Missing requestedCityId fails closed on remoteHost === true OR when actor owns > 1 city (no silent multi-city fallback).
 * - Local single-city legacy adapter resolves ONLY when actor owns exactly one unambiguous city.
 */
export function resolveAuthoritativeCity(state, requestedCityId, actorPlayerId, options) {
  const opts = options || {};
  const isRemote = Boolean(opts.remoteHost);
  const allowLocalFallback = !isRemote && opts.allowLocalPrimaryFallback !== false;
  const w = state && state.world ? state.world : null;
  if (!w || !w.cities || typeof w.cities !== 'object') {
    return { ok: false, code: 'PRECONDITION_FAILED', reason: 'No cities exist in active campaign world.', city: null };
  }

  let city = null;
  if (requestedCityId !== undefined && requestedCityId !== null && String(requestedCityId).trim() !== '') {
    const cid = String(requestedCityId).trim();
    city = w.cities[cid] || null;
    if (!city) {
      return { ok: false, code: 'INVALID_SCOPE', reason: 'Target city "' + cid + '" does not exist.', city: null };
    }
  } else {
    if (isRemote || !allowLocalFallback) {
      return { ok: false, code: 'INVALID_SCOPE', reason: 'Explicit cityId is required for city-scoped execution.', city: null };
    }
    const owned = getOwnedCities(state, actorPlayerId || getCanonicalPlayerId(state));
    if (owned.length === 0) {
      return { ok: false, code: 'PRECONDITION_FAILED', reason: 'No founded city owned by actor.', city: null };
    }
    if (owned.length > 1) {
      return {
        ok: false,
        code: 'INVALID_SCOPE',
        reason: 'Ambiguous city target: actor owns ' + owned.length + ' cities; explicit cityId is required.',
        city: null
      };
    }
    city = owned[0];
  }

  const explicitOwner = city.ownerPlayerId !== undefined ? city.ownerPlayerId : city.ownerId;
  if (explicitOwner === null || (isRemote && !explicitOwner)) {
    return { ok: false, code: 'OWNERSHIP_MISMATCH', reason: 'City "' + city.id + '" lacks valid player ownership.', city: null };
  }
  const effectiveOwner = explicitOwner || (w.player && w.player.id) || getCanonicalPlayerId(state);
  if (actorPlayerId && effectiveOwner !== actorPlayerId) {
    return { ok: false, code: 'OWNERSHIP_MISMATCH', reason: 'Actor "' + actorPlayerId + '" does not own city "' + city.id + '".', city: null };
  }

  return { ok: true, code: 'OK', city: city };
}

export function getSelectedOverworldUnit(state) {
  if (!state || !state.world || !state.world.overworld) return null;
  const ow = state.world.overworld;
  const units = ow.units || [];
  if (ow.selectedUnitId) {
    const found = units.find(function(u) { return u.id === ow.selectedUnitId && u.alive; });
    if (found) return found;
  }
  const firstAlive = units.find(function(u) { return u.alive; });
  if (firstAlive) {
    ow.selectedUnitId = firstAlive.id;
    return firstAlive;
  }
  return null;
}

export function getEffectiveStockpile(state) {
  const fallback = { wood: 0, stone: 0, food: 0, gold: 0, water: 0, ore: 0 };
  if (!state || !state.world) return fallback;
  const city = getPrimaryCity(state);
  if (city && city.stockpile) {
    return city.stockpile;
  }
  return state.world.realmStockpile || fallback;
}

export function computeCityStorageCaps(city, options) {
  const caps = Object.assign({}, DEFAULT_STORAGE_CAPS || {
    food: 200, wood: 200, stone: 200, ore: 100, ingots: 100, water: 200, gold: 300
  });
  if (!city) return caps;
  const excludeIdx = (options && typeof options.excludePlotIndex === 'number') ? options.excludePlotIndex : -1;
  const seenStorageBuildingPlots = {};
  if (Array.isArray(city.plots)) {
    for (let i = 0; i < city.plots.length; i++) {
      const p = city.plots[i];
      if (!p) continue;
      if (p.buildingId && (p.level || 0) > 0) {
        seenStorageBuildingPlots[p.buildingId] = true;
      }
      if (p.plotIndex === excludeIdx) continue;
      // Completed building level remains operational during upgrades & pending/scheduled demolition (MC-038 / MC-044).
      // No premature upgrade benefit before completion.
      if (!p.buildingId || (p.level || 0) <= 0) continue;
      const contrib = computeBuildingStorageContribution(p.buildingId, p.level || 1);
      const keys = Object.keys(contrib);
      for (let k = 0; k < keys.length; k++) {
        const resKey = keys[k];
        caps[resKey] = (caps[resKey] || 0) + (contrib[resKey] || 0);
      }
    }
  }
  // Safe fallback for legacy/synthetic city snapshots where city.buildings was seeded directly without plot entries
  if (excludeIdx === -1 && city.buildings && typeof city.buildings === 'object') {
    const bIds = Object.keys(city.buildings);
    for (let bi = 0; bi < bIds.length; bi++) {
      const bId = bIds[bi];
      if (seenStorageBuildingPlots[bId]) continue;
      const lvl = Math.floor(Number(city.buildings[bId] || 0));
      if (lvl <= 0) continue;
      const contrib = computeBuildingStorageContribution(bId, lvl);
      const keys = Object.keys(contrib);
      for (let k = 0; k < keys.length; k++) {
        const resKey = keys[k];
        caps[resKey] = (caps[resKey] || 0) + (contrib[resKey] || 0);
      }
    }
  }
  return caps;
}

export function computeCityPopulation(city, world = null) {
  let maxPop = BASE_POPULATION_CAP || 10;
  let foundHutPlot = false;
  if (city && Array.isArray(city.plots)) {
    for (let i = 0; i < city.plots.length; i++) {
      const p = city.plots[i];
      if (p && p.buildingId === 'hut' && (p.level || 0) > 0 && !p.demolishing) {
        foundHutPlot = true;
        maxPop += computeBuildingHousingContribution('hut', p.level || 1);
      }
    }
  }
  if (!foundHutPlot && city && city.buildings && (city.buildings.hut || 0) > 0) {
    maxPop += computeBuildingHousingContribution('hut', city.buildings.hut);
  }

  if (city && city.population && typeof city.population.current === 'number') {
    city.population.max = maxPop;
    return {
      current: city.population.current,
      max: maxPop,
      starving: Boolean(city.population.starving),
      growthProgress: city.population.growthProgress || 0
    };
  }

  let currentPop = 5;
  if (city && city.level) {
    currentPop += (city.level - 1) * 2;
  }
  if (world && Array.isArray(world.heroes)) {
    currentPop += world.heroes.length;
  }
  currentPop = Math.min(currentPop, maxPop);
  return { current: currentPop, max: maxPop, starving: false, growthProgress: 0 };
}

function _wgResolveStorage(options) {
  if (options && options.storage && typeof options.storage.getItem === 'function' && typeof options.storage.setItem === 'function') {
    return options.storage;
  }
  if (options && Object.prototype.hasOwnProperty.call(options, 'storage') && options.storage === null) {
    return null;
  }
  if (typeof localStorage !== 'undefined') return localStorage;
  return null;
}

export function hasSavedWargameCampaign(options) {
  const stor = _wgResolveStorage(options);
  if (!stor) return false;
  const raw = stor.getItem(WARGAME_STORAGE_KEY);
  if (!raw) return false;
  try {
    const parsed = JSON.parse(raw);
    return Boolean(parsed && parsed.world && parsed.campaignPhase !== CAMPAIGN_PHASES.TITLE);
  } catch (e) {
    return false;
  }
}

export function peekSavedCampaignSummary(options) {
  const stor = _wgResolveStorage(options);
  if (!stor) return null;
  const raw = stor.getItem(WARGAME_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.world) return null;
    const w = parsed.world;
    const cityCount = Object.keys(w.cities || {}).length;
    const heroCount = Array.isArray(w.heroes) ? w.heroes.length : 0;
    const simSeconds = Math.floor(((w.clock && w.clock.simTimeMs) || 0) / 1000);
    return {
      houseName: (w.player && w.player.houseName) || 'House Vanguard',
      worldName: w.name || 'Starfall Frontier',
      seedCode: w.seedCode || 'STAR-7777',
      campaignPhase: parsed.campaignPhase,
      cityCount: cityCount,
      heroCount: heroCount,
      simSeconds: simSeconds
    };
  } catch (e) {
    return null;
  }
}

export function buildSerializableWargameState(state) {
  if (!state || typeof state !== 'object') return null;
  const clean = {};
  const keys = Object.keys(state);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    // Exclude transient UI/presentation flags (underscore-prefixed) from persisted simulation saves
    if (k.charAt(0) === '_') continue;
    clean[k] = state[k];
  }
  // Never persist transient facility interior view (WARGAME_VIEWS.GUILD) as durable navigation state
  if (clean.activeView === WARGAME_VIEWS.GUILD) {
    const hasCities = Boolean(clean.world && clean.world.cities && Object.keys(clean.world.cities).length > 0);
    clean.activeView = hasCities ? WARGAME_VIEWS.CITY : WARGAME_VIEWS.OVERWORLD;
  }
  return clean;
}

export function validateWargameSavePayload(parsed) {
  if (!parsed || typeof parsed !== 'object') return { ok: false, reason: 'not_an_object' };
  const w = parsed.world;
  if (!w || typeof w !== 'object') return { ok: false, reason: 'missing_world' };
  if (!w.clock || typeof w.clock !== 'object' || typeof w.clock.simTimeMs !== 'number' || !isFinite(w.clock.simTimeMs)) {
    return { ok: false, reason: 'invalid_clock' };
  }
  const ow = w.overworld;
  if (!ow || typeof ow !== 'object' || typeof ow.width !== 'number' || typeof ow.height !== 'number' || ow.width <= 0 || ow.height <= 0) {
    return { ok: false, reason: 'invalid_overworld_dimensions' };
  }
  if (!Array.isArray(ow.tiles) || ow.tiles.length !== ow.height) {
    return { ok: false, reason: 'invalid_overworld_tiles' };
  }
  if (!Array.isArray(ow.explored) || ow.explored.length !== ow.height) {
    return { ok: false, reason: 'invalid_overworld_explored' };
  }
  for (let y = 0; y < ow.height; y++) {
    if (!Array.isArray(ow.tiles[y]) || ow.tiles[y].length !== ow.width) {
      return { ok: false, reason: 'corrupt_tile_row_' + y };
    }
    if (!Array.isArray(ow.explored[y]) || ow.explored[y].length !== ow.width) {
      return { ok: false, reason: 'corrupt_explored_row_' + y };
    }
  }
  if (!Array.isArray(ow.units)) return { ok: false, reason: 'invalid_units' };
  if (w.cities !== undefined && (typeof w.cities !== 'object' || w.cities === null || Array.isArray(w.cities))) {
    return { ok: false, reason: 'invalid_cities' };
  }
  if (w.heroes !== undefined && !Array.isArray(w.heroes)) return { ok: false, reason: 'invalid_heroes' };
  if (w.parties !== undefined && !Array.isArray(w.parties)) return { ok: false, reason: 'invalid_parties' };
  if (w.troopGroups !== undefined && !Array.isArray(w.troopGroups)) return { ok: false, reason: 'invalid_troop_groups' };
  return { ok: true };
}

export const DEFAULT_PERSISTENT_HERO_MAX_XP = 60;

// Recomputes authoritative derived stats onto a persistent Wargame hero instance
// using the shared src/core/heroStats.js calculator (HR-13).
export function refreshHeroDerivedStats(hero, progression) {
  if (!hero || typeof hero !== 'object') return null;
  normalizeHeroDevelopment(hero);
  const derived = computeHeroDerivedStats(hero, progression ? { progression: progression } : undefined);
  if (!derived) return null;
  hero._devModifiers = derived.devModifiers || null;
  hero.permanentAttributes = derived.permanentAttributes || null;
  hero.permanentDerived = derived.permanentDerived || null;
  hero.stats = {
    str: derived.attributes.str,
    dex: derived.attributes.dex,
    int: derived.attributes.int,
    vit: derived.attributes.vit,
    spi: derived.attributes.spi,
    hp: derived.maxHp,
    maxHp: derived.maxHp,
    mp: derived.maxMp,
    maxMp: derived.maxMp,
    atk: derived.atk,
    magicPower: derived.magicPower,
    def: derived.def,
    crit: derived.crit,
    dodge: derived.dodge,
    visionRadius: derived.visionRadius
  };
  return derived;
}

// Idempotent, non-destructive normalizer for canonical persistent hero-instance fields (HR-10 / HR-12 / HR-13).
// Initializes only missing or invalid existing-schema fields; never alters class, ownership,
// or legitimate progression/equipment values. Preserves fractional internal attributes.
export function normalizePersistentHeroInstance(hero) {
  if (!hero || typeof hero !== 'object') return hero;

  // Narrow legacy class ID normalization (MG-01C): fighter -> bruiser, cleric -> acolyte
  if (typeof hero.classId === 'string') {
    const normCls = normalizeHeroClassId(hero.classId);
    if (normCls && normCls !== hero.classId && CLASSES[normCls]) {
      hero.classId = normCls;
    }
  }

  // Canonical class identity & presentation metadata backfill (MCF-02A.2):
  // Ensures both scenario-created and legacy/normal heroes always carry canonical className, title, icon, color.
  const canonicalCls = (hero.classId && CLASSES[hero.classId]) ? CLASSES[hero.classId] : null;
  const canonicalRec = (hero.classId && HERO_RECRUITMENT_CATALOG[hero.classId]) ? HERO_RECRUITMENT_CATALOG[hero.classId] : null;
  if (canonicalCls) {
    if (typeof hero.className !== 'string' || !hero.className.trim()) {
      hero.className = canonicalCls.name;
    }
    if (typeof hero.title !== 'string' || !hero.title.trim()) {
      hero.title = canonicalCls.title || canonicalCls.name;
    }
    if (typeof hero.color !== 'string' || !hero.color.trim()) {
      hero.color = canonicalCls.color || '#e6edf3';
    }
  }
  if (typeof hero.icon !== 'string' || !hero.icon.trim()) {
    hero.icon = (canonicalRec && canonicalRec.icon) ? canonicalRec.icon : '⚔️';
  }

  if (typeof hero.level !== 'number' || !isFinite(hero.level) || hero.level < 1) {
    hero.level = 1;
  }
  if (typeof hero.xp !== 'number' || !isFinite(hero.xp) || hero.xp < 0) {
    hero.xp = 0;
  }
  if (typeof hero.maxXp !== 'number' || !isFinite(hero.maxXp) || hero.maxXp <= 0) {
    hero.maxXp = DEFAULT_PERSISTENT_HERO_MAX_XP;
  }

  hero.bonusStats = normalizeHeroBonusStats(hero.bonusStats);
  hero.knowledge = normalizeHeroKnowledge(hero.knowledge);
  normalizeHeroDevelopment(hero);
  normalizeActorAbilityState(hero);
  if (hero.abilityGrants && Array.isArray(hero.abilityGrants.practice_trial) && hero.abilityGrants.practice_trial.length > 0) {
    hero.abilityGrants.practice_trial = [];
  }
  if (hero.equipment && typeof hero.equipment === 'object') {
    const eqKeys = ['weapon', 'armor', 'helm', 'boots', 'accessory', 'pickaxe'];
    for (let ei = 0; ei < eqKeys.length; ei++) {
      if (hero.equipment[eqKeys[ei]]) normalizeEquipmentItem(hero.equipment[eqKeys[ei]]);
    }
  }
  if (Array.isArray(hero.bagGear)) {
    const wornUids = {};
    if (hero.equipment && typeof hero.equipment === 'object') {
      const eqK = ['weapon', 'armor', 'helm', 'boots', 'accessory', 'pickaxe'];
      for (let ei = 0; ei < eqK.length; ei++) {
        const wIt = hero.equipment[eqK[ei]];
        if (wIt && wIt.uid) wornUids[wIt.uid] = true;
      }
    }
    const seenBagUids = {};
    const dedupBag = [];
    for (let bi = 0; bi < hero.bagGear.length; bi++) {
      const g = hero.bagGear[bi];
      if (!g) continue;
      normalizeEquipmentItem(g);
      if (g.uid && (wornUids[g.uid] || seenBagUids[g.uid])) continue;
      if (g.uid) seenBagUids[g.uid] = true;
      dedupBag.push(g);
    }
    hero.bagGear = dedupBag;
  }
  if (!Array.isArray(hero.carriedPack)) {
    hero.carriedPack = [];
  }
  normalizeHeroConsumablesFromLegacy(hero);

  if (typeof hero.statPoints !== 'number' || !isFinite(hero.statPoints) || hero.statPoints < 0) {
    hero.statPoints = 0;
  }
  if (typeof hero.talentPoints !== 'number' || !isFinite(hero.talentPoints) || hero.talentPoints < 0) {
    hero.talentPoints = 0;
  }
  if (!hero.talentsAllocated || typeof hero.talentsAllocated !== 'object' || Array.isArray(hero.talentsAllocated)) {
    hero.talentsAllocated = {};
  }

  const eqSlots = ['weapon', 'armor', 'helm', 'boots', 'accessory', 'pickaxe'];
  if (!hero.equipment || typeof hero.equipment !== 'object' || Array.isArray(hero.equipment)) {
    hero.equipment = { weapon: null, armor: null, helm: null, boots: null, accessory: null, pickaxe: null };
  } else {
    for (let ei = 0; ei < eqSlots.length; ei++) {
      if (hero.equipment[eqSlots[ei]] === undefined) {
        hero.equipment[eqSlots[ei]] = null;
      }
    }
  }

  const cosSlots = ['cloak', 'aura', 'banner_crest', 'weapon_glow'];
  if (!hero.cosmetics || typeof hero.cosmetics !== 'object' || Array.isArray(hero.cosmetics)) {
    hero.cosmetics = { cloak: null, aura: null, banner_crest: null, weapon_glow: null };
  } else {
    for (let ci = 0; ci < cosSlots.length; ci++) {
      if (hero.cosmetics[cosSlots[ci]] === undefined) {
        hero.cosmetics[cosSlots[ci]] = null;
      }
    }
  }

  if (!Array.isArray(hero.bagGear)) {
    hero.bagGear = [];
  }

  // HR-12: Fail-closed dungeon eligibility derived from canonical class metadata when omitted
  // Preserves explicit false on non-adventuring entities/specialists.
  if (typeof hero.canEnterDungeon !== 'boolean') {
    hero.canEnterDungeon = isClassDungeonEligible(hero.classId);
  }

  // HR-13: Refresh authoritative derived stats from shared calculator
  refreshHeroDerivedStats(hero);

  return hero;
}

export function reconcileLoadedWorldIntegrity(parsed) {
  const w = parsed.world;
  const ow = w.overworld;
  const simTimeMs = (w.clock && typeof w.clock.simTimeMs === 'number') ? w.clock.simTimeMs : 0;

  if (!w.cities || typeof w.cities !== 'object') w.cities = {};
  if (!Array.isArray(w.heroes)) w.heroes = [];
  if (!Array.isArray(w.parties)) w.parties = [];
  if (!Array.isArray(w.battleHistory)) w.battleHistory = [];

  // 0. Normalize activeView on load so stale/invalid facility views never trap the player in Adventurers Guild
  const cityIds = Object.keys(w.cities);
  const hasCitiesOnLoad = cityIds.length > 0;
  if (parsed.activeView !== WARGAME_VIEWS.OVERWORLD && parsed.activeView !== WARGAME_VIEWS.CITY) {
    parsed.activeView = hasCitiesOnLoad ? WARGAME_VIEWS.CITY : WARGAME_VIEWS.OVERWORLD;
  } else if (parsed.activeView === WARGAME_VIEWS.CITY && !hasCitiesOnLoad) {
    parsed.activeView = WARGAME_VIEWS.OVERWORLD;
  }

  // 1. Reconcile activeCityId
  if (w.activeCityId && !w.cities[w.activeCityId]) {
    w.activeCityId = cityIds.length > 0 ? cityIds[0] : null;
  } else if (!w.activeCityId && cityIds.length > 0) {
    w.activeCityId = cityIds[0];
  }

  // 2. Reconcile hero IDs, persistent hero-instance fields, monotonic nextHeroSeq, roster leader & party memberships
  const heroIdSet = {};
  let maxHeroSeq = (typeof w.nextHeroSeq === 'number' && isFinite(w.nextHeroSeq)) ? w.nextHeroSeq : 0;
  for (let i = 0; i < w.heroes.length; i++) {
    if (w.heroes[i]) {
      normalizePersistentHeroInstance(w.heroes[i]);
      // AR-02.2: Conservative legacy save backfill only when isSecured is missing (never overwrites explicit booleans)
      if (w.heroes[i].equipment && typeof w.heroes[i].equipment === 'object') {
        const legEqKeys = ['weapon', 'armor', 'helm', 'boots', 'accessory', 'pickaxe'];
        for (let ei = 0; ei < legEqKeys.length; ei++) {
          const it = w.heroes[i].equipment[legEqKeys[ei]];
          if (it && typeof it.isSecured !== 'boolean') {
            it.isSecured = isItemSecured(it);
          }
        }
      }
      if (Array.isArray(w.heroes[i].bagGear)) {
        for (let bi = 0; bi < w.heroes[i].bagGear.length; bi++) {
          const bg = w.heroes[i].bagGear[bi];
          if (bg && typeof bg.isSecured !== 'boolean') {
            bg.isSecured = isItemSecured(bg);
          }
        }
      }
      if (w.heroes[i].id) {
        heroIdSet[w.heroes[i].id] = true;
        const mH = String(w.heroes[i].id).match(/^hero_(\d+)_/);
        if (mH) maxHeroSeq = Math.max(maxHeroSeq, Number(mH[1]) || 0);
      }
    }
  }
  if (ow && Array.isArray(ow.units)) {
    // Prune any legacy dead dismissed hero_party units so they never shadow newly recruited parties
    ow.units = ow.units.filter(function(u) {
      if (!u) return false;
      const mU = typeof u.id === 'string' && u.id.match(/^unit_party_(\d+)$/);
      if (mU) maxHeroSeq = Math.max(maxHeroSeq, Number(mU[1]) || 0);
      if (u.status === 'dismissed' && u.alive === false) return false;
      return true;
    });
  }
  w.nextHeroSeq = Math.max(maxHeroSeq, w.heroes.length);
  if (w.roster) {
    if (w.roster.overallLeaderHeroId && !heroIdSet[w.roster.overallLeaderHeroId]) {
      w.roster.overallLeaderHeroId = w.heroes.length > 0 ? w.heroes[0].id : null;
    }
  }
  for (let pi = 0; pi < w.parties.length; pi++) {
    const party = w.parties[pi];
    if (!party) continue;
    if (Array.isArray(party.memberIds)) {
      const seen = {};
      party.memberIds = party.memberIds.filter(function(mid) {
        if (!heroIdSet[mid] || seen[mid]) return false;
        seen[mid] = true;
        return true;
      });
    } else {
      party.memberIds = [];
    }
    if (party.leaderHeroId && !heroIdSet[party.leaderHeroId]) {
      party.leaderHeroId = party.memberIds.length > 0 ? party.memberIds[0] : null;
    }
  }

  // 3. Reconcile selectedUnitId
  const units = Array.isArray(ow.units) ? ow.units : [];
  const hasSelected = Boolean(ow.selectedUnitId && units.some(function(u) { return u && u.id === ow.selectedUnitId && u.alive; }));
  if (!hasSelected) {
    const firstAlive = units.find(function(u) { return u && u.alive; });
    ow.selectedUnitId = firstAlive ? firstAlive.id : null;
  }

  // 4. Deduplicate scheduledJobs by jobId
  const rawJobs = Array.isArray(w.scheduledJobs) ? w.scheduledJobs : [];
  const jobMap = {};
  const cleanJobs = [];
  for (let ji = 0; ji < rawJobs.length; ji++) {
    const j = rawJobs[ji];
    if (!j || !j.jobId || typeof j.dueSimTimeMs !== 'number' || !isFinite(j.dueSimTimeMs)) continue;
    if (jobMap[j.jobId]) continue;
    jobMap[j.jobId] = j;
    cleanJobs.push(j);
  }

  // 5. Reconcile interrupted marches & active dungeon sessions
  const dngWorld = w.dungeonWorld && typeof w.dungeonWorld === 'object' ? w.dungeonWorld : null;
  const activeSess = dngWorld && dngWorld.activeSession && typeof dngWorld.activeSession === 'object' ? dngWorld.activeSession : null;
  const sessDungeonExists = Boolean(activeSess && activeSess.dungeonId && dngWorld.dungeons && dngWorld.dungeons[activeSess.dungeonId] && activeSess.hero);

  for (let ui = 0; ui < units.length; ui++) {
    const u = units[ui];
    if (!u || !u.alive) continue;

    if (u.status === 'marching' || u.status === 'returning') {
      const mp = u.marchPlan;
      let pathValid = Boolean(mp && Array.isArray(mp.remainingPath) && mp.remainingPath.length > 0);
      if (pathValid) {
        let px = u.x;
        let py = u.y;
        for (let si = 0; si < mp.remainingPath.length; si++) {
          const st = mp.remainingPath[si];
          if (!st || !isInOverworldBounds(ow, st.x, st.y) || !isOverworldTilePassable(ow, st.x, st.y) || !areHexesAdjacent(px, py, st.x, st.y)) {
            pathValid = false;
            break;
          }
          px = st.x;
          py = st.y;
        }
      }
      if (!pathValid) {
        u.status = 'idle';
        u.marchPlan = null;
      } else if (!mp.activeJobId || !jobMap[mp.activeJobId]) {
        const nextStep = mp.remainingPath[0];
        const speedMult = (typeof u.speedMultiplier === 'number' && isFinite(u.speedMultiplier) && u.speedMultiplier > 0)
          ? u.speedMultiplier
          : ((u.isExpansionUnit === true && u.unitType === 'settler') ? (SETTLER_STRATEGIC_SPEED_MULT || 0.5) : 1.0);
        const stepDur = Math.max(250, Math.round((nextStep.stepDurationMs || 3000) / speedMult));
        const recoveryJobId = 'job_recover_march_' + u.id + '_' + simTimeMs;
        const dueMs = Math.max(simTimeMs + 250, mp.stepDueSimTimeMs || (simTimeMs + stepDur));
        const recJob = {
          jobId: recoveryJobId,
          jobType: 'UNIT_MARCH_STEP',
          ownerId: u.id,
          startSimTimeMs: simTimeMs,
          dueSimTimeMs: dueMs,
          durationMs: Math.max(1, dueMs - simTimeMs),
          payload: { unitId: u.id, fromX: u.x, fromY: u.y, toX: nextStep.x, toY: nextStep.y }
        };
        mp.activeJobId = recoveryJobId;
        mp.fromX = u.x;
        mp.fromY = u.y;
        mp.toX = nextStep.x;
        mp.toY = nextStep.y;
        mp.stepStartSimTimeMs = simTimeMs;
        mp.stepDueSimTimeMs = dueMs;
        jobMap[recoveryJobId] = recJob;
        cleanJobs.push(recJob);
      }
    } else if (u.unitType === 'army' && u.status === 'objective_in_progress' && u.objective && u.objective.status === 'in_progress') {
      const objJobId = u.objective.jobId;
      if (!objJobId || !jobMap[objJobId]) {
        const recObjJobId = objJobId || ('job_recover_army_obj_' + u.id + '_' + simTimeMs);
        const dueMs = Math.max(simTimeMs + 250, u.objective.dueSimTimeMs || (simTimeMs + 3000));
        const recObjJob = {
          jobId: recObjJobId,
          jobType: 'ARMY_OBJECTIVE_COMPLETE',
          ownerId: u.id,
          startSimTimeMs: u.objective.startSimTimeMs || simTimeMs,
          dueSimTimeMs: dueMs,
          durationMs: Math.max(1, dueMs - (u.objective.startSimTimeMs || simTimeMs)),
          payload: {
            armyId: u.id,
            objectiveId: u.objective.id,
            objectiveType: u.objective.type,
            targetId: u.objective.targetId || null,
            battleId: u.objective.battle ? u.objective.battle.battleId : null,
            expectedRound: u.objective.battle ? ((u.objective.battle.currentRound || 0) + 1) : 1
          }
        };
        u.objective.jobId = recObjJobId;
        u.objective.dueSimTimeMs = dueMs;
        jobMap[recObjJobId] = recObjJob;
        cleanJobs.push(recObjJob);
      }
    } else if (u.status === 'in_dungeon') {
      const matchesSession = Boolean(sessDungeonExists && activeSess.unitId === u.id);
      if (!matchesSession) {
        // Deterministic safe fallback: return party to idle at dungeon entrance POI without losing permanent progression/gear
        const poi = (ow.pois || []).find(function(p) {
          return p && p.type === 'dungeon_entrance' && (p.id === u.activeDungeonPoiId || p.dungeonId === u.activeDungeonId);
        });
        if (poi && isInOverworldBounds(ow, poi.x, poi.y)) {
          u.x = poi.x;
          u.y = poi.y;
        }
        u.status = 'idle';
        u.marchPlan = null;
        u.activeDungeonPoiId = null;
        u.activeDungeonId = null;
      }
    } else if (u.status === 'establishing') {
      const ep = u.establishmentPlan;
      if (!ep || typeof ep.x !== 'number' || typeof ep.y !== 'number') {
        u.status = 'idle';
        u.establishmentPlan = null;
      } else {
        if (!w.footprintClaims || typeof w.footprintClaims !== 'object' || Array.isArray(w.footprintClaims)) {
          w.footprintClaims = {};
        }
        const claimKey = ep.claimKey || (Math.floor(ep.x) + ',' + Math.floor(ep.y));
        ep.claimKey = claimKey;
        const estJobId = ep.jobId || ('job_recover_establish_' + u.id + '_' + simTimeMs);
        const dueMs = Math.max(simTimeMs + 250, ep.dueSimTimeMs || (simTimeMs + (CITY_ESTABLISHMENT_DURATION_MS || 3600000)));
        if (!ep.jobId || !jobMap[ep.jobId]) {
          const recEstJob = {
            jobId: estJobId,
            jobType: 'CITY_ESTABLISHMENT_COMPLETE',
            ownerId: u.id,
            startSimTimeMs: ep.startSimTimeMs || simTimeMs,
            dueSimTimeMs: dueMs,
            durationMs: Math.max(1, dueMs - (ep.startSimTimeMs || simTimeMs)),
            payload: {
              unitId: u.id,
              ownerPlayerId: u.ownerPlayerId || getCanonicalPlayerId(parsed),
              x: Math.floor(ep.x),
              y: Math.floor(ep.y),
              claimKey: claimKey,
              cityName: ep.cityName || null
            }
          };
          ep.jobId = estJobId;
          ep.dueSimTimeMs = dueMs;
          jobMap[estJobId] = recEstJob;
          cleanJobs.push(recEstJob);
        }
        if (!w.footprintClaims[claimKey] || w.footprintClaims[claimKey].unitId === u.id) {
          w.footprintClaims[claimKey] = {
            claimKey: claimKey,
            x: Math.floor(ep.x),
            y: Math.floor(ep.y),
            unitId: u.id,
            ownerPlayerId: u.ownerPlayerId || getCanonicalPlayerId(parsed),
            cityName: ep.cityName || null,
            jobId: ep.jobId,
            startSimTimeMs: ep.startSimTimeMs || simTimeMs,
            dueSimTimeMs: ep.dueSimTimeMs || dueMs
          };
        }
      }
    }
  }

  // Reconcile footprintClaims: remove stale claims whose claiming unit is missing, dead, or no longer establishing
  if (!w.footprintClaims || typeof w.footprintClaims !== 'object' || Array.isArray(w.footprintClaims)) {
    w.footprintClaims = {};
  } else {
    const aliveEstablishingById = {};
    for (let ui = 0; ui < units.length; ui++) {
      const eu = units[ui];
      if (eu && eu.alive && eu.status === 'establishing' && eu.id) {
        aliveEstablishingById[eu.id] = eu;
      }
    }
    const claimKeys = Object.keys(w.footprintClaims);
    for (let ck = 0; ck < claimKeys.length; ck++) {
      const k = claimKeys[ck];
      const cl = w.footprintClaims[k];
      if (!cl || !cl.unitId || !aliveEstablishingById[cl.unitId]) {
        delete w.footprintClaims[k];
      }
    }
  }

  // 5b. Normalize Legacy & Obsolete Building IDs across Plots, Buildings Map, Build Queues & Jobs (HR-02)
  // Maps: town_hall->meeting_hall, farmstead->garden, lumber_hut/sawmill->lumber_camp,
  //       shrine->temple_chapterhouse, mage_guild->mages_guild, star_forge->blacksmith, temple_of_war->null
  const validScheduledJobs = [];
  for (let ji = 0; ji < cleanJobs.length; ji++) {
    const j = cleanJobs[ji];
    if (j && j.payload && typeof j.payload.buildingId === 'string') {
      const normJobBId = normalizeBuildingId(j.payload.buildingId);
      if (!normJobBId || !CITY_BUILDINGS_CATALOG[normJobBId]) {
        delete jobMap[j.jobId];
        continue;
      }
      j.payload.buildingId = normJobBId;
    }
    validScheduledJobs.push(j);
  }
  cleanJobs.length = 0;
  for (let ji = 0; ji < validScheduledJobs.length; ji++) {
    cleanJobs.push(validScheduledJobs[ji]);
  }

  const centerPlotIdx = CITY_CENTER_PLOT_INDEX !== undefined ? CITY_CENTER_PLOT_INDEX : 27;
  for (let ci = 0; ci < cityIds.length; ci++) {
    const c = w.cities[cityIds[ci]];
    if (!c) continue;

    // Normalize city.plots[] & prevent duplicate meeting_hall plots
    if (Array.isArray(c.plots)) {
      let bestHallLevel = 0;
      let hasLegacyHallAlias = false;
      const hallPlots = [];
      for (let pi = 0; pi < c.plots.length; pi++) {
        const pl = c.plots[pi];
        if (!pl || !pl.buildingId) continue;
        const rawId = pl.buildingId;
        const normId = normalizeBuildingId(rawId);
        if (!normId || !CITY_BUILDINGS_CATALOG[normId]) {
          pl.buildingId = null;
          pl.level = 0;
          pl.underConstruction = false;
          pl.demolishing = false;
          pl.relocating = false;
          pl.activeJobId = null;
          continue;
        }
        if (normId === 'meeting_hall' && rawId !== 'meeting_hall') {
          hasLegacyHallAlias = true;
        }
        pl.buildingId = normId;
        if (normId === 'meeting_hall') {
          bestHallLevel = Math.max(bestHallLevel, pl.level || 1);
          hallPlots.push(pl);
        }
      }
      if (hallPlots.length === 1) {
        const primaryHall = hallPlots[0];
        if (typeof primaryHall.instanceId !== 'string' || !primaryHall.instanceId) {
          primaryHall.instanceId = c.civicInstanceId || ('civic_' + c.id);
        }
        c.civicInstanceId = primaryHall.instanceId;
      } else if (hallPlots.length > 1) {
        // MC-044: Migrate duplicate meeting_hall plots safely ONLY when unambiguous (legacy town_hall alias or level-0 placeholder);
        // never silently delete conflicting canonical established civic assets — report explicitly instead!
        const establishedHalls = hallPlots.filter(function(hp) { return (hp.level || 0) > 0; });
        if (hasLegacyHallAlias || establishedHalls.length <= 1) {
          const primaryHall = hallPlots.find(function(hp) { return hp.plotIndex === centerPlotIdx; }) || establishedHalls[0] || hallPlots[0];
          primaryHall.level = Math.max(primaryHall.level || 1, bestHallLevel);
          if (typeof primaryHall.instanceId !== 'string' || !primaryHall.instanceId) {
            primaryHall.instanceId = c.civicInstanceId || ('civic_' + c.id);
          }
          c.civicInstanceId = primaryHall.instanceId;
          for (let hi = 0; hi < hallPlots.length; hi++) {
            if (hallPlots[hi] !== primaryHall) {
              hallPlots[hi].buildingId = null;
              hallPlots[hi].level = 0;
              hallPlots[hi].underConstruction = false;
              hallPlots[hi].demolishing = false;
              hallPlots[hi].relocating = false;
              hallPlots[hi].activeJobId = null;
            }
          }
          c._civicMigrationReport = { migrated: true, keptPlotIndex: primaryHall.plotIndex, instanceId: primaryHall.instanceId };
        } else {
          const primaryHall = establishedHalls.find(function(hp) { return hp.plotIndex === centerPlotIdx; }) || establishedHalls[0];
          if (typeof primaryHall.instanceId !== 'string' || !primaryHall.instanceId) {
            primaryHall.instanceId = c.civicInstanceId || ('civic_' + c.id);
          }
          c.civicInstanceId = primaryHall.instanceId;
          c._civicConflictReport = {
            conflict: true,
            cityId: c.id,
            plotIndices: establishedHalls.map(function(hp) { return hp.plotIndex; }),
            levels: establishedHalls.map(function(hp) { return hp.level || 1; }),
            preservedWithoutDeletion: true
          };
        }
      }
    }

    // Ensure MCF-02B shared city crafting queue & accounting log arrays exist
    if (!Array.isArray(c.craftingQueue)) c.craftingQueue = [];
    if (!Array.isArray(c.accountingLog)) c.accountingLog = [];

    // Non-destructive legacy over-capacity detection (MC-038): report without truncating balances on load
    if (c.stockpile && typeof c.stockpile === 'object') {
      const capsCheck = computeCityStorageCaps(c);
      const overMap = {};
      let hasOver = false;
      for (let ri = 0; ri < KNOWN_STOCKPILE_RESOURCES.length; ri++) {
        const rk = KNOWN_STOCKPILE_RESOURCES[ri];
        const curVal = Number(c.stockpile[rk] || 0);
        const capVal = capsCheck[rk];
        if (typeof capVal === 'number' && isFinite(curVal) && curVal > capVal) {
          overMap[rk] = { current: curVal, cap: capVal, excess: curVal - capVal };
          hasOver = true;
        }
      }
      c._legacyOverCapacityReport = hasOver ? { hasOverCapacity: true, cityId: c.id, resources: overMap } : null;
    }

    // Normalize city.buildQueue[]
    if (Array.isArray(c.buildQueue)) {
      const cleanBQ = [];
      for (let bi = 0; bi < c.buildQueue.length; bi++) {
        const bq = c.buildQueue[bi];
        if (!bq) continue;
        const normId = normalizeBuildingId(bq.buildingId);
        if (!normId || !CITY_BUILDINGS_CATALOG[normId]) continue;
        bq.buildingId = normId;
        bq.buildingName = CITY_BUILDINGS_CATALOG[normId].name;
        cleanBQ.push(bq);
      }
      c.buildQueue = cleanBQ;
    }

    // Merge & deduplicate city.buildings map strictly into canonical IDs (zero double benefits)
    const canonicalBuildings = {};
    if (c.buildings && typeof c.buildings === 'object') {
      const rawKeys = Object.keys(c.buildings);
      for (let ki = 0; ki < rawKeys.length; ki++) {
        const rk = rawKeys[ki];
        const lvl = Math.floor(Number(c.buildings[rk] || 0));
        if (lvl <= 0) continue;
        const normId = normalizeBuildingId(rk);
        if (!normId || !CITY_BUILDINGS_CATALOG[normId]) continue;
        canonicalBuildings[normId] = Math.max(canonicalBuildings[normId] || 0, lvl);
      }
    }
    if (Array.isArray(c.plots)) {
      for (let pi = 0; pi < c.plots.length; pi++) {
        const pl = c.plots[pi];
        if (pl && pl.buildingId && CITY_BUILDINGS_CATALOG[pl.buildingId] && (pl.level || 0) > 0 && !pl.demolishing) {
          canonicalBuildings[pl.buildingId] = Math.max(canonicalBuildings[pl.buildingId] || 0, pl.level);
        }
      }
    }
    if (!canonicalBuildings.meeting_hall) {
      canonicalBuildings.meeting_hall = Math.max(1, c.level || 1);
    }
    c.buildings = canonicalBuildings;

    // AR-02.2: Legacy items already banked in City Vault Storage default to isSecured = true when missing
    if (c.storage && Array.isArray(c.storage.items)) {
      for (let si = 0; si < c.storage.items.length; si++) {
        const stIt = c.storage.items[si];
        if (stIt && typeof stIt === 'object' && typeof stIt.isSecured !== 'boolean') {
          stIt.isSecured = true;
        }
      }
    }
  }

  // 5B. Migrate legacy city.buildQueue[] into canonical player-level constructionQueues (MCF-01)
  migrateLegacyBuildQueuesToPlayer(parsed);

  // 5C. Migrate progression research/training queues to per-player isolated containers (MCF-02A)
  if (w.progression) {
    migrateProgressionToPerPlayerQueues(w, getCanonicalPlayerId(parsed));
  }

  // Ensure activeCityId points to a valid owned city (never a foreign city)
  if (w.activeCityId && (!w.cities[w.activeCityId] || getCityOwnerPlayerId(w.cities[w.activeCityId], parsed) !== getCanonicalPlayerId(parsed))) {
    const firstOwned = getOwnedCities(parsed, getCanonicalPlayerId(parsed))[0] || null;
    w.activeCityId = firstOwned ? firstOwned.id : null;
  }

  // 6. Reconcile orphaned active city build/demolish/move/recruitment queue items
  for (let ci = 0; ci < cityIds.length; ci++) {
    const c = w.cities[cityIds[ci]];
    if (!c) continue;
    if (Array.isArray(c.buildQueue)) {
      for (let bi = 0; bi < c.buildQueue.length; bi++) {
        const bq = c.buildQueue[bi];
        const isActiveBuildOrder = Boolean(bq && (bq.status === 'building' || bq.status === 'demolishing' || bq.status === 'moving'));
        if (isActiveBuildOrder && (!bq.jobId || !jobMap[bq.jobId])) {
          const bqType = bq.type || bq.actionType || (bq.status === 'demolishing' ? 'demolish' : (bq.status === 'moving' ? 'move' : 'build'));
          const isMove = bqType === 'move';
          const isDemolish = bqType === 'demolish' || bqType === 'cleanup';
          const recJobId = bq.jobId || ('job_recover_' + (isMove ? 'move_' : (isDemolish ? 'demolish_' : 'build_')) + c.id + '_' + bi);
          const dueMs = Math.max(simTimeMs + 250, bq.dueSimTimeMs || (simTimeMs + (bq.durationMs || 5000)));
          const recPayload = isMove ? {
            cityId: c.id,
            queueItemId: bq.queueItemId,
            fromPlotIndex: typeof bq.fromPlotIndex === 'number' ? bq.fromPlotIndex : bq.sourcePlotIndex,
            toPlotIndex: typeof bq.toPlotIndex === 'number' ? bq.toPlotIndex : bq.targetPlotIndex,
            buildingId: bq.buildingId,
            level: bq.level || bq.targetLevel || 1
          } : {
            cityId: c.id,
            queueItemId: bq.queueItemId,
            plotIndex: bq.plotIndex,
            buildingId: bq.buildingId,
            targetLevel: bq.targetLevel,
            actionType: bqType,
            previousLevel: bq.previousLevel || 0,
            salvage: bq.salvage || null
          };
          const recJob = {
            jobId: recJobId,
            jobType: isMove ? 'CITY_BUILDING_MOVE_COMPLETE' : (isDemolish ? 'CITY_BUILDING_DEMOLISH_COMPLETE' : 'CITY_BUILDING_COMPLETE'),
            ownerId: c.id,
            startSimTimeMs: bq.startSimTimeMs || simTimeMs,
            dueSimTimeMs: dueMs,
            durationMs: Math.max(1, dueMs - (bq.startSimTimeMs || simTimeMs)),
            payload: recPayload
          };
          bq.jobId = recJobId;
          bq.dueSimTimeMs = dueMs;
          jobMap[recJobId] = recJob;
          cleanJobs.push(recJob);
        }
      }
    }
    if (Array.isArray(c.craftingQueue)) {
      for (let cqi = 0; cqi < c.craftingQueue.length; cqi++) {
        const cq = c.craftingQueue[cqi];
        if (cq && cq.status === 'active' && (!cq.jobId || !jobMap[cq.jobId])) {
          const recJobId = cq.jobId || ('job_recover_craft_' + c.id + '_' + cqi);
          const dueMs = Math.max(simTimeMs + 100, cq.dueSimTimeMs || (simTimeMs + (cq.lockedDurationMs || 5000)));
          const recJob = {
            jobId: recJobId,
            jobType: 'CRAFTING_COMPLETE',
            ownerId: c.id,
            startSimTimeMs: cq.startSimTimeMs || simTimeMs,
            dueSimTimeMs: dueMs,
            durationMs: Math.max(1, dueMs - (cq.startSimTimeMs || simTimeMs)),
            payload: {
              cityId: c.id,
              queueItemId: cq.queueItemId,
              facilityId: cq.facilityId,
              recipeId: cq.recipeId,
              batches: cq.batches || 1,
              output: cq.lockedOutput || { ingots: 2 * (cq.batches || 1) }
            }
          };
          cq.jobId = recJobId;
          cq.dueSimTimeMs = dueMs;
          cq.paid = true;
          jobMap[recJobId] = recJob;
          cleanJobs.push(recJob);
        }
      }
    }
    if (Array.isArray(c.recruitmentQueue)) {
      for (let ri = 0; ri < c.recruitmentQueue.length; ri++) {
        const rq = c.recruitmentQueue[ri];
        if (rq && rq.status === 'training' && (!rq.jobId || !jobMap[rq.jobId])) {
          const isExpUnit = Boolean(rq.itemKind === 'expansion_unit' || rq.unitType === 'settler' || rq.expansionRole === 'settler');
          const recJobId = rq.jobId || ((isExpUnit ? 'job_recover_settler_' : 'job_recover_recruit_') + c.id + '_' + ri);
          const defaultDur = isExpUnit ? (rq.lockedDurationMs || SETTLER_RECRUIT_DURATION_MS || 14400000) : 10000;
          const dueMs = Math.max(simTimeMs + 250, rq.dueSimTimeMs || (simTimeMs + defaultDur));
          const recJob = {
            jobId: recJobId,
            jobType: isExpUnit ? 'SETTLER_RECRUIT_COMPLETE' : 'HERO_RECRUIT_COMPLETE',
            ownerId: c.id,
            startSimTimeMs: rq.startSimTimeMs || simTimeMs,
            dueSimTimeMs: dueMs,
            durationMs: Math.max(1, dueMs - (rq.startSimTimeMs || simTimeMs)),
            payload: isExpUnit ? {
              cityId: c.id,
              ownerPlayerId: rq.ownerPlayerId || getCityOwnerPlayerId(c, parsed),
              queueItemId: rq.queueItemId,
              unitType: rq.unitType || 'settler',
              expansionRole: rq.expansionRole || 'settler',
              unitName: rq.unitName || 'Pioneer Settler'
            } : {
              cityId: c.id,
              classId: rq.classId,
              heroName: rq.heroName,
              queueItemId: rq.queueItemId
            }
          };
          rq.jobId = recJobId;
          rq.dueSimTimeMs = dueMs;
          if (isExpUnit) rq.paid = true;
          jobMap[recJobId] = recJob;
          cleanJobs.push(recJob);
        }
      }
    }
    if (Array.isArray(c.troopTrainingQueue)) {
      const validTroopQueue = [];
      for (let ti = 0; ti < c.troopTrainingQueue.length; ti++) {
        const tq = c.troopTrainingQueue[ti];
        if (!tq) continue;
        const normId = normalizeLegacyTroopDefId(tq.troopDefId);
        const normDef = getTroopDefinition(normId);
        if (!normDef) continue;
        const qty = Math.floor(tq.quantity || 0);
        const done = Math.max(0, Math.floor(tq.completedCount || 0));
        if (qty <= 0 || done >= qty) continue;
        tq.troopDefId = normId;
        tq.troopName = normDef.name;
        tq.jobKind = (tq.jobKind === 'upgrade') ? 'upgrade' : 'recruit';
        if (tq.jobKind === 'upgrade') {
          tq.fromLevel = Math.max(1, Math.floor(tq.fromLevel || 1));
          tq.toLevel = Math.max(tq.fromLevel + 1, Math.floor(tq.toLevel || (tq.fromLevel + 1)));
        } else {
          tq.level = Math.max(1, Math.floor(tq.level || 1));
        }
        tq.quantity = qty;
        tq.completedCount = done;
        tq.cityId = c.id;
        validTroopQueue.push(tq);
      }
      c.troopTrainingQueue = validTroopQueue;
      for (let ti = 0; ti < c.troopTrainingQueue.length; ti++) {
        const tq = c.troopTrainingQueue[ti];
        const isActive = (tq.status === 'training' || tq.status === 'upgrading');
        if (isActive && (!tq.jobId || !jobMap[tq.jobId])) {
          const isUpgrade = tq.jobKind === 'upgrade';
          const recJobId = tq.jobId || ((isUpgrade ? 'job_recover_troop_upg_' : 'job_recover_troop_') + c.id + '_' + ti);
          const perUnitDur = Math.max(1500, tq.durationMsPerUnit || 8000);
          const dueMs = Math.max(simTimeMs + 250, tq.dueSimTimeMs || (simTimeMs + perUnitDur));
          const recJob = {
            jobId: recJobId,
            jobType: isUpgrade ? 'TROOP_UPGRADE_UNIT_COMPLETE' : 'TROOP_TRAIN_UNIT_COMPLETE',
            ownerId: c.id,
            startSimTimeMs: tq.startSimTimeMs || simTimeMs,
            dueSimTimeMs: dueMs,
            durationMs: Math.max(1, dueMs - (tq.startSimTimeMs || simTimeMs)),
            payload: {
              cityId: c.id,
              queueItemId: tq.queueItemId,
              troopDefId: tq.troopDefId
            }
          };
          tq.jobId = recJobId;
          tq.dueSimTimeMs = dueMs;
          jobMap[recJobId] = recJob;
          cleanJobs.push(recJob);
        }
      }
    }
  }

  // 7. Reconcile Troop Group instances (migrate legacy 'city_garrison' -> 'barracks', recover orphaned army groups safely)
  const aliveArmyIdSet = {};
  for (let ui = 0; ui < units.length; ui++) {
    const au = units[ui];
    if (au && au.alive && !au.reintegrated && au.unitType === 'army' && au.id) {
      aliveArmyIdSet[au.id] = au;
    }
  }
  const fallbackCityId = (w.activeCityId && w.cities[w.activeCityId]) ? w.activeCityId : (cityIds.length > 0 ? cityIds[0] : null);

  if (!Array.isArray(w.troopGroups)) {
    w.troopGroups = [];
  } else {
    const cleanGroups = [];
    for (let gi = 0; gi < w.troopGroups.length; gi++) {
      const g = w.troopGroups[gi];
      if (!g || !g.id) continue;
      const normDefId = normalizeLegacyTroopDefId(g.troopDefId);
      if (!getTroopDefinition(normDefId)) continue;
      const cnt = Math.floor(g.count || 0);
      if (cnt <= 0) continue;
      let locType = g.locationType || TROOP_LOCATION_TYPES.BARRACKS;
      // Migrate legacy Task 05A/C1/C2 'city_garrison' Barracks troop groups -> 'barracks' without duplication or loss
      if (locType === 'city_garrison') {
        locType = TROOP_LOCATION_TYPES.BARRACKS;
      }
      if (locType === TROOP_LOCATION_TYPES.ARMY) {
        if (!g.locationId || !aliveArmyIdSet[g.locationId]) {
          // Deterministic recovery: orphaned army troop groups safely return to Barracks rather than being lost
          if (!fallbackCityId) continue;
          locType = TROOP_LOCATION_TYPES.BARRACKS;
          g.locationId = fallbackCityId;
        }
      } else if (locType === TROOP_LOCATION_TYPES.BARRACKS && (!g.locationId || !w.cities[g.locationId])) {
        continue;
      }
      g.troopDefId = normDefId;
      g.count = cnt;
      g.locationType = locType;
      g.level = typeof g.level === 'number' && g.level >= 1 ? Math.floor(g.level) : 1;
      g.xp = typeof g.xp === 'number' && g.xp >= 0 ? g.xp : 0;
      g.condition = typeof g.condition === 'number' ? Math.max(0, Math.min(100, g.condition)) : 100;
      if (!g.ownerPlayerId || g.ownerPlayerId === 'player_local') {
        g.ownerPlayerId = (w.player && w.player.id) || CANONICAL_PLAYER_ID;
      }
      cleanGroups.push(g);
    }
    w.troopGroups = cleanGroups;
  }

  // 7b. Retire any alive army unit that has zero surviving troops
  const armyIdsWithTroops = {};
  for (let gi = 0; gi < w.troopGroups.length; gi++) {
    const g = w.troopGroups[gi];
    if (g && g.locationType === TROOP_LOCATION_TYPES.ARMY && g.count > 0) {
      armyIdsWithTroops[g.locationId] = true;
    }
  }
  for (let ui = 0; ui < units.length; ui++) {
    const au = units[ui];
    if (au && au.alive && !au.reintegrated && au.unitType === 'army' && !armyIdsWithTroops[au.id]) {
      au.alive = false;
      au.status = 'retired';
      au.marchPlan = null;
    }
  }

  // 7c. Reconcile active deployed army displayNumber (Task 05B-1-C1):
  // Backfill displayNumber for legacy pre-C1 saves from shortName/name and guarantee no duplicate
  // display numbers among simultaneously active deployed armies.
  const usedActiveDisplayNums = {};
  const armiesNeedingDisplayNum = [];
  for (let ui = 0; ui < units.length; ui++) {
    const au = units[ui];
    if (!isActiveDeployedArmy(au)) continue;
    const parsedNum = parseArmyDisplayNumber(au);
    if (parsedNum !== null && !usedActiveDisplayNums[parsedNum]) {
      usedActiveDisplayNums[parsedNum] = true;
      au.displayNumber = parsedNum;
      if (!au.name) au.name = 'Field Army #' + parsedNum;
      if (!au.shortName) au.shortName = 'Army #' + parsedNum;
    } else {
      armiesNeedingDisplayNum.push(au);
    }
  }
  for (let ai = 0; ai < armiesNeedingDisplayNum.length; ai++) {
    const au = armiesNeedingDisplayNum[ai];
    let cand = 1;
    while (usedActiveDisplayNums[cand]) cand++;
    usedActiveDisplayNums[cand] = true;
    au.displayNumber = cand;
    au.name = 'Field Army #' + cand;
    au.shortName = 'Army #' + cand;
  }

  // 7d. Reconcile & Zero-Lockout Legacy Backfill for Overworld Military Targets (Task 05B-2)
  if (!Array.isArray(ow.militaryTargets)) {
    const primaryC = (w.activeCityId && w.cities[w.activeCityId]) ? w.cities[w.activeCityId] : (cityIds.length > 0 ? w.cities[cityIds[0]] : null);
    const originX = primaryC ? primaryC.x : ow.spawnX;
    const originY = primaryC ? primaryC.y : ow.spawnY;
    const backfilled = createDefaultMilitaryTargets(ow, w.cities, originX, originY);
    const poisList = Array.isArray(ow.pois) ? ow.pois : [];
    const dngDict = (dngWorld && dngWorld.dungeons && typeof dngWorld.dungeons === 'object') ? dngWorld.dungeons : null;

    for (let ti = 0; ti < backfilled.length; ti++) {
      const mt = backfilled[ti];
      mt.discovered = Boolean(ow.explored[mt.y] && ow.explored[mt.y][mt.x]);
      let legacyProgressed = false;
      const blocks = Array.isArray(mt.blocksAccess) ? mt.blocksAccess : [];
      for (let bi = 0; bi < blocks.length; bi++) {
        const desc = blocks[bi];
        if (!desc || desc.accessType !== 'overworld_poi') continue;
        const linkedPoi = poisList.find(function(p) { return p && p.id === desc.targetRef; });
        if (!linkedPoi) continue;
        const poiExplored = Boolean(linkedPoi.discovered || (ow.explored[linkedPoi.y] && ow.explored[linkedPoi.y][linkedPoi.x]));
        const unitInLinkedDng = units.some(function(u) {
          return u && u.alive && u.status === 'in_dungeon' &&
            (u.activeDungeonPoiId === linkedPoi.id || (linkedPoi.dungeonId && u.activeDungeonId === linkedPoi.dungeonId));
        });
        const dngPreviouslyEntered = Boolean(dngDict && linkedPoi.dungeonId && dngDict[linkedPoi.dungeonId]);
        if (poiExplored || unitInLinkedDng || dngPreviouslyEntered) {
          legacyProgressed = true;
          break;
        }
      }
      if (legacyProgressed) {
        mt.status = MILITARY_TARGET_STATUS.CLEARED;
        mt.migratedCleared = true;
      }
    }
    ow.militaryTargets = backfilled;
  } else {
    for (let ti = 0; ti < ow.militaryTargets.length; ti++) {
      const mt = ow.militaryTargets[ti];
      if (!mt) continue;
      if (mt.status !== MILITARY_TARGET_STATUS.CLEARED && mt.status !== MILITARY_TARGET_STATUS.ACTIVE) {
        mt.status = MILITARY_TARGET_STATUS.ACTIVE;
      }
      if (typeof mt.discovered !== 'boolean') {
        mt.discovered = Boolean(ow.explored[mt.y] && ow.explored[mt.y][mt.x]);
      }
      if (!Array.isArray(mt.blocksAccess)) {
        mt.blocksAccess = [];
      }
      if (typeof mt.enemyPower !== 'number' || !isFinite(mt.enemyPower) || mt.enemyPower < 1) {
        mt.enemyPower = 100;
      }
    }
  }

  // 8. Reconcile Hero Development, Training Queues (All Players) & Activity Locks (TR-02 / MCF-02A)
  const prog = ensureProgressionState(w);
  const allTrainQueues = [];
  if (prog && prog.trainingQueues && typeof prog.trainingQueues === 'object') {
    const tqKeys = Object.keys(prog.trainingQueues);
    for (let qi = 0; qi < tqKeys.length; qi++) {
      if (prog.trainingQueues[tqKeys[qi]]) allTrainQueues.push(prog.trainingQueues[tqKeys[qi]]);
    }
  }
  if (prog && prog.trainingQueue && allTrainQueues.indexOf(prog.trainingQueue) === -1) {
    allTrainQueues.push(prog.trainingQueue);
  }
  const activeTrainingByHero = {};
  for (let qi = 0; qi < allTrainQueues.length; qi++) {
    const tq = allTrainQueues[qi];
    if (Array.isArray(tq.activeItems)) {
      tq.activeItems = tq.activeItems.filter(function(item) {
        if (!item) return false;
        if (item.subjectType === 'hero' && !heroIdSet[item.subjectId]) return false;
        if (item.subjectType === 'hero') activeTrainingByHero[item.subjectId] = item;
        return true;
      });
    }
    if (Array.isArray(tq.pendingItems)) {
      tq.pendingItems = tq.pendingItems.filter(function(item) {
        if (!item) return false;
        if (item.subjectType === 'hero' && !heroIdSet[item.subjectId]) return false;
        return true;
      });
    }
  }
  const trainInstMap = (prog && prog.trainingInstances) ? prog.trainingInstances : {};
  const heroById = {};
  for (let hi = 0; hi < w.heroes.length; hi++) {
    const h = w.heroes[hi];
    if (!h) continue;
    heroById[h.id] = h;
    normalizeHeroDevelopment(h);
    const activeEntry = activeTrainingByHero[h.id] || null;
    if (activeEntry) {
      const existingLockCityId = (h.development.activityLock && h.development.activityLock.cityId) || null;
      const boundLockCityId = activeEntry.serviceCityId || activeEntry.fundingCityId || existingLockCityId || (cityIds.length === 1 ? w.activeCityId : null);
      h.development.activityLock = {
        type: 'formal_training',
        queueEntryId: activeEntry.queueEntryId || null,
        courseId: activeEntry.trainingDefinitionId,
        courseName: activeEntry.courseName || activeEntry.trainingDefinitionId,
        guildId: activeEntry.guildId || (h.development.activityLock ? h.development.activityLock.guildId : null),
        cityId: boundLockCityId,
        startedAtSimMs: activeEntry.startedAt || simTimeMs
      };
    } else if (h.development.activityLock && h.development.activityLock.type === 'formal_training') {
      h.development.activityLock = null;
    }
  }
  // Idempotent legacy prototype training -> Hero Development subject backfill
  const tKeys = Object.keys(trainInstMap);
  for (let ti = 0; ti < tKeys.length; ti++) {
    const inst = trainInstMap[tKeys[ti]];
    if (!inst || inst.subjectType !== 'hero' || !(inst.currentLevel > 0)) continue;
    const targetHero = heroById[inst.subjectId];
    if (!targetHero) continue;
    const legDef = PROTOTYPE_TRAINING_DEFINITIONS[inst.trainingDefinitionId];
    if (legDef && legDef.subjectGrant && legDef.subjectGrant.subjectId) {
      const migKey = 'legacy_train:' + inst.trainingDefinitionId + ':' + inst.currentLevel;
      if (!targetHero.development.completedCourses[migKey]) {
        grantHeroSubjectCredit(targetHero, legDef.subjectGrant.subjectId, (legDef.subjectGrant.credit || 100) * inst.currentLevel, {
          source: 'legacy_training_migration'
        });
        targetHero.development.completedCourses[migKey] = {
          migratedAt: simTimeMs,
          level: inst.currentLevel
        };
      }
    }
  }
  for (let hi = 0; hi < w.heroes.length; hi++) {
    if (w.heroes[hi]) refreshHeroDerivedStats(w.heroes[hi], prog);
  }

  w.scheduledJobs = cleanJobs;
  return cleanJobs;
}

export function saveWargameState(state, scheduler = null, dungeonState = null, options = null) {
  const stor = _wgResolveStorage(options);
  if (!stor || !state || !state.world) return false;
  try {
    const payload = buildSerializableWargameState(state);
    if (!payload || !payload.world) return false;
    const jobs = scheduler ? scheduler.serializeJobs() : (Array.isArray(state.world.scheduledJobs) ? state.world.scheduledJobs : []);
    const nowTs = (options && typeof options.nowMs === 'number' && isFinite(options.nowMs)) ? options.nowMs : Date.now();
    // Stage updated metadata on payload without corrupting last valid save if serialization or storage throws
    const worldCopy = Object.assign({}, payload.world, {
      scheduledJobs: jobs,
      clock: Object.assign({}, payload.world.clock, { lastRealTimestamp: nowTs })
    });
    const isInPractice = Boolean(dungeonState && dungeonState.practiceSession && dungeonState.practiceSession.active);
    if (dungeonState && dungeonState.dungeons && !isInPractice) {
      const dngSnap = packDungeonWorldSnapshot(dungeonState);
      if (dngSnap) {
        worldCopy.dungeonWorld = dngSnap;
      }
    }
    payload.world = worldCopy;
    const serialized = JSON.stringify(payload);
    stor.setItem(WARGAME_STORAGE_KEY, serialized);
    state.world.scheduledJobs = jobs;
    state.world.clock.lastRealTimestamp = nowTs;
    if (worldCopy.dungeonWorld) {
      state.world.dungeonWorld = worldCopy.dungeonWorld;
    }
    return true;
  } catch (e) {
    return false;
  }
}

export function loadWargameState(scheduler = null, options = null) {
  const opts = options || {};
  const stor = _wgResolveStorage(opts);
  if (!stor) return null;
  const raw = stor.getItem(WARGAME_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    const validation = validateWargameSavePayload(parsed);
    if (!validation.ok) return null;
    if (parsed.world.realmStockpile) {
      if (typeof parsed.world.realmStockpile.water !== 'number') parsed.world.realmStockpile.water = 50;
      if (typeof parsed.world.realmStockpile.ore !== 'number')   parsed.world.realmStockpile.ore = 20;
    }
    if (parsed.world.stats) {
      if (typeof parsed.world.stats.expeditionsBanked !== 'number') parsed.world.stats.expeditionsBanked = 0;
      if (typeof parsed.world.stats.skirmishesWon !== 'number')     parsed.world.stats.skirmishesWon = 0;
      if (typeof parsed.world.stats.troopsTrained !== 'number')     parsed.world.stats.troopsTrained = 0;
    }
    if (!Array.isArray(parsed.world.troopGroups)) {
      parsed.world.troopGroups = [];
    }
    if (!parsed.world.roster || typeof parsed.world.roster !== 'object') {
      const firstH = Array.isArray(parsed.world.heroes) && parsed.world.heroes.length > 0 ? parsed.world.heroes[0].id : null;
      parsed.world.roster = {
        maxHeroes: BASE_MAX_HERO_ROSTER || 3,
        overallLeaderHeroId: firstH
      };
    }
    if (parsed.world.overworld) {
      if (!Array.isArray(parsed.world.overworld.hostiles)) parsed.world.overworld.hostiles = [];
      if (Array.isArray(parsed.world.overworld.pois)) {
        for (let pi = 0; pi < parsed.world.overworld.pois.length; pi++) {
          const poi = parsed.world.overworld.pois[pi];
          if (poi.type === 'dungeon_entrance') {
            if (!poi.profileId) poi.profileId = 'starfall_vaults';
            if (typeof poi.discovered !== 'boolean') {
              const expRow = parsed.world.overworld.explored && parsed.world.overworld.explored[poi.y];
              poi.discovered = Boolean(expRow && expRow[poi.x]);
            }
          }
        }
      }
      if (Array.isArray(parsed.world.overworld.units)) {
        for (let ui = 0; ui < parsed.world.overworld.units.length; ui++) {
          if (parsed.world.overworld.units[ui].cargo === undefined) {
            parsed.world.overworld.units[ui].cargo = null;
          }
        }
      }
    }
    if (Array.isArray(parsed.world.heroes)) {
      for (let hi = 0; hi < parsed.world.heroes.length; hi++) {
        if (parsed.world.heroes[hi]) {
          normalizePersistentHeroInstance(parsed.world.heroes[hi]);
        }
      }
    }
    if (parsed.world.player && typeof parsed.world.player === 'object') {
      // ACC-01: Ensure inventory/entitlement containers exist on legacy saves WITHOUT silent retroactive grant
      if (!parsed.world.player.inventoryStacks || typeof parsed.world.player.inventoryStacks !== 'object' || Array.isArray(parsed.world.player.inventoryStacks)) {
        parsed.world.player.inventoryStacks = {};
      }
      if (!parsed.world.player.entitlements || typeof parsed.world.player.entitlements !== 'object' || Array.isArray(parsed.world.player.entitlements)) {
        parsed.world.player.entitlements = {};
      }
    }
    if (parsed.world.cities) {
      Object.keys(parsed.world.cities).forEach(function(cid) {
        const c = parsed.world.cities[cid];
        if (!c.stockpile) c.stockpile = {};
        if (typeof c.stockpile.water !== 'number') c.stockpile.water = 50;
        if (typeof c.stockpile.ore !== 'number')   c.stockpile.ore = 20;
        if (typeof c.stockpile.ingots !== 'number') c.stockpile.ingots = 0;
        if (!c.provisions || typeof c.provisions !== 'object') {
          c.provisions = { potions: 2, recalls: 1 };
        } else {
          c.provisions.potions = (typeof c.provisions.potions === 'number' && isFinite(c.provisions.potions)) ? Math.max(0, Math.floor(c.provisions.potions)) : 0;
          c.provisions.recalls = (typeof c.provisions.recalls === 'number' && isFinite(c.provisions.recalls)) ? Math.max(0, Math.floor(c.provisions.recalls)) : 0;
        }
        if (!c.gems || typeof c.gems !== 'object') {
          c.gems = { ruby: 1, emerald: 1, sapphire: 0, topaz: 0, void_diamond: 0 };
        }
        if (!c.buildings) c.buildings = {};
        if (c.buildings.town_hall) {
          c.buildings.meeting_hall = Math.max(c.buildings.meeting_hall || 0, c.buildings.town_hall);
          delete c.buildings.town_hall;
        }
        if (!Array.isArray(c.buildQueue)) c.buildQueue = [];
        if (!c.maxBuildQueueSlots) c.maxBuildQueueSlots = 3;
        if (!Array.isArray(c.recruitmentQueue)) c.recruitmentQueue = [];
        if (!c.maxRecruitQueueSlots) c.maxRecruitQueueSlots = 3;
        if (!Array.isArray(c.troopTrainingQueue)) c.troopTrainingQueue = [];
        if (!c.maxTroopQueueSlots) c.maxTroopQueueSlots = BASE_TROOP_QUEUE_LIMIT || 3;
        if (!c.storage || !Array.isArray(c.storage.items)) {
          c.storage = createInventoryContainer('city_storage_' + cid, (c.name || 'City') + ' Vault Storage', CITY_STORAGE_BASE_CAPACITY || 200);
        } else {
          for (let si = 0; si < c.storage.items.length; si++) {
            if (c.storage.items[si]) normalizeEquipmentItem(c.storage.items[si]);
          }
        }
        if (typeof c.selectedPlotIndex !== 'number') c.selectedPlotIndex = (CITY_CENTER_PLOT_INDEX !== undefined ? CITY_CENTER_PLOT_INDEX : 27);

        // Migrate legacy 8-plot array to full 64-plot 8x8 grid if needed
        if (!Array.isArray(c.plots) || c.plots.length < (CITY_TOTAL_PLOTS || 64)) {
          const freshPlots = createDefaultCityPlots();
          if (Array.isArray(c.plots)) {
            for (let p = 0; p < c.plots.length; p++) {
              const oldP = c.plots[p];
              if (oldP && oldP.buildingId) {
                const normOldBId = normalizeBuildingId(oldP.buildingId);
                const targetIdx = (oldP.plotIndex === 0 && normOldBId === 'meeting_hall')
                  ? (CITY_CENTER_PLOT_INDEX !== undefined ? CITY_CENTER_PLOT_INDEX : 27)
                  : oldP.plotIndex;
                if (normOldBId && CITY_BUILDINGS_CATALOG[normOldBId] && freshPlots[targetIdx]) {
                  freshPlots[targetIdx].buildingId = normOldBId;
                  freshPlots[targetIdx].level = oldP.level || 1;
                  freshPlots[targetIdx].underConstruction = Boolean(oldP.underConstruction);
                  freshPlots[targetIdx].demolishing = Boolean(oldP.demolishing);
                  freshPlots[targetIdx].relocating = Boolean(oldP.relocating);
                  freshPlots[targetIdx].activeJobId = oldP.activeJobId || null;
                }
              }
            }
          }
          c.plots = freshPlots;
        }
      });
    }
    if (parsed.world) {
      ensureCanonicalPlayerIdentity(parsed.world);
      ensureProgressionState(parsed.world);
      reconcileLoadedWorldIntegrity(parsed);
    }
    if (scheduler && !opts.deferSchedulerHydrate && Array.isArray(parsed.world.scheduledJobs)) {
      scheduler.hydrateJobs(parsed.world.scheduledJobs);
    }
    return parsed;
  } catch (e) {
    return null;
  }
}

// Generalized Overworld Discoveries Aggregator (PF-03)
// Categorizes all discovered Overworld features (Threats, Dungeons, Resources/POIs, Locations)
// strictly respecting exploration/discovery visibility rules.
export function collectOverworldDiscoveries(world) {
  const empty = { threats: [], dungeons: [], resources: [], locations: [], all: [] };
  if (!world || !world.overworld) return empty;
  const ow = world.overworld;
  const explored = ow.explored || [];
  const isExplored = function(x, y) {
    return Boolean(explored[y] && explored[y][x]);
  };

  const threats = [];
  const dungeons = [];
  const resources = [];
  const locations = [];

  // 1. Discovered Military Targets (Threats)
  const mTargets = Array.isArray(ow.militaryTargets) ? ow.militaryTargets : [];
  for (let i = 0; i < mTargets.length; i++) {
    const mt = mTargets[i];
    if (!mt) continue;
    if (!mt.discovered && !isExplored(mt.x, mt.y)) continue;
    const isCleared = mt.status === MILITARY_TARGET_STATUS.CLEARED;
    threats.push({
      id: mt.id,
      category: 'threats',
      kind: 'military_target',
      name: mt.name,
      x: mt.x,
      y: mt.y,
      icon: isCleared ? '✓' : '⚔️',
      status: mt.status,
      enemyPower: mt.enemyPower || 100,
      blocksLabels: (mt.blocksAccess || []).map(function(b) { return b.label || b.targetRef; })
    });
  }

  // 2. Discovered Wandering Hostiles (Adventure-Scale Threats — only when explored & alive)
  const hostiles = Array.isArray(ow.hostiles) ? ow.hostiles : [];
  for (let i = 0; i < hostiles.length; i++) {
    const h = hostiles[i];
    if (!h || !h.alive) continue;
    if (!isExplored(h.x, h.y)) continue;
    threats.push({
      id: h.id,
      category: 'threats',
      kind: 'adventure_hostile',
      name: h.name,
      x: h.x,
      y: h.y,
      icon: h.icon || '☠',
      status: 'active',
      level: h.level || 1,
      enemyPower: h.power || 18
    });
  }

  // 3. Discovered POIs (Dungeons & Resource Nodes / Caches)
  const pois = Array.isArray(ow.pois) ? ow.pois : [];
  for (let i = 0; i < pois.length; i++) {
    const p = pois[i];
    if (!p) continue;
    if (!p.discovered && !isExplored(p.x, p.y)) continue;
    if (p.type === 'dungeon_entrance') {
      const blocker = getBlockingMilitaryTargetForAccess(ow, 'overworld_poi', p.id);
      dungeons.push({
        id: p.id,
        category: 'dungeons',
        kind: 'dungeon_entrance',
        name: p.name,
        x: p.x,
        y: p.y,
        icon: 'Ω',
        accentColor: p.accentColor || '#f87171',
        recommendedLevel: p.recommendedLevel || 1,
        blockedBy: blocker ? { id: blocker.id, name: blocker.name } : null
      });
    } else {
      resources.push({
        id: p.id,
        category: 'resources',
        kind: p.type || 'resource_poi',
        name: p.name,
        x: p.x,
        y: p.y,
        icon: p.type === 'timber_camp' ? '🌲' : (p.type === 'stone_outcrop' ? '⛏️' : '📦'),
        depleted: Boolean(p.depleted)
      });
    }
  }

  // 4. Founded Cities (Locations)
  const cities = Object.values(world.cities || {});
  for (let i = 0; i < cities.length; i++) {
    const c = cities[i];
    if (!c) continue;
    locations.push({
      id: c.id,
      category: 'locations',
      kind: 'city',
      name: c.name,
      x: c.x,
      y: c.y,
      icon: '🏰',
      level: c.level || 1
    });
  }

  const all = threats.concat(dungeons, resources, locations);
  return {
    threats: threats,
    dungeons: dungeons,
    resources: resources,
    locations: locations,
    all: all
  };
}
