// TimedQueueManager — Real-Time Unit Marching, City Construction Queues & Resource Production Tickers

import {
  CAMPAIGN_PHASES,
  STREAM_TOPICS,
  RESOURCE_PRODUCTION_INTERVAL_MS,
  BASE_HERO_RECRUIT_DURATION_MS,
  SETTLER_RECRUIT_DURATION_MS,
  SETTLER_STRATEGIC_SPEED_MULT,
  WINDMILL_ADJACENCY_BONUS,
  ARMY_PATROL_DURATION_MS,
  ARMY_COMBAT_DURATION_MS,
  ARMY_COMBAT_ROUND_DURATION_MS
} from '../constants.js';
import {
  CITY_BUILDINGS_CATALOG,
  isBuildingPrerequisiteMet,
  getBuildingPrerequisiteMissingReason,
  getCityRecruitableClasses,
  computeBuildingHousingContribution,
  computeBuildingHourlyProduction,
  LEGACY_TICK_TO_HOURLY_FACTOR
} from '../data/buildings.js';
import {
  getTroopDefinition,
  getMissingTroopPrerequisites,
  computeTroopTrainingDurationMs,
  computeTroopUpgradeDurationMs,
  TROOP_LOCATION_TYPES,
  ARMY_OBJECTIVE_TYPES,
  ARMY_OBJECTIVE_STATUS,
  MILITARY_TARGET_STATUS,
  getArmyTroopGroups,
  getMilitaryTargetById,
  computeArmyCombatPower,
  createMilitaryBattleState,
  computeNextBattleRoundStep
} from '../data/troops.js';
import { UNIT_ARCHETYPES } from '../data/terrain.js';
import { getRecruitableHeroEntry } from '../data/heroRecruitment.js';
import { CLASSES, isHeroDungeonEligible } from '../../data/classes.js';
import { consolidateHeroConsumableStacks, syncHeroConsumablesMirror } from '../../data/items.js';
import { computeHeroDerivedStats, createDefaultBonusStats } from '../../core/heroStats.js';
import { createDefaultHeroKnowledge } from '../../core/knowledge.js';
import { revealOverworldVision, findOverworldPath } from './pathfinding.js';
import { evaluateTaskDAG } from './taskEngine.js';
import {
  saveWargameState,
  getPrimaryCity,
  getCityOwnerPlayerId,
  buildCityScopePath,
  ensurePlayerConstructionQueue,
  getPlayerConstructionQueueConfig,
  syncAllCityBuildQueueMirrors,
  computeCityStorageCaps,
  debitCityResourcesAtomic,
  creditCityResources,
  DEFAULT_PERSISTENT_HERO_MAX_XP,
  normalizePersistentHeroInstance
} from './state.js';
import { getCanonicalPlayerId } from '../../core/canonicalIdentity.js';
import { resolveScopedSetting } from '../../core/scopedSettings.js';
import {
  previewBuildingDemolition,
  didDemolitionConsequencesWorsen,
  findContinuouslyDependentActiveJobs,
  discardExcessResourcesForCaps,
  terminateDependentActiveJobsOnFacilityLoss,
  creditCityResourcesAccounted,
  retryAllCityCraftingQueues,
  getCityCompletedCivicLevel
} from './economicRules.js';
import {
  SETTLER_RECRUIT_JOB_TYPE,
  CITY_ESTABLISHMENT_JOB_TYPE,
  isExpansionRecruitmentJob,
  evaluateSettlerJobStartRequirements,
  computeUnitStrategicSpeedMultiplier,
  validateCityEstablishmentFootprint,
  releaseCityEstablishmentFootprint,
  createFoundedExpansionCity
} from './expansionRules.js';

export function scheduleNextMarchStep(unit, state, scheduler) {
  if (!unit || !unit.marchPlan || !Array.isArray(unit.marchPlan.remainingPath) || unit.marchPlan.remainingPath.length === 0) {
    return null;
  }

  const simTimeMs = state.world.clock.simTimeMs;
  const nextStep = unit.marchPlan.remainingPath[0];
  const speedMult = computeUnitStrategicSpeedMultiplier(unit);
  let stepDur = Math.max(250, Math.round((nextStep.stepDurationMs || 3000) / speedMult));
  // Scout Forced Pace individual unit travel efficiency bonus (no group/army-wide boost)
  if (unit.unitType !== 'army' && typeof unit.forcedPaceUntilSimTimeMs === 'number' && unit.forcedPaceUntilSimTimeMs > simTimeMs) {
    const bonus = typeof unit.forcedPaceSpeedBonus === 'number' ? unit.forcedPaceSpeedBonus : 0.25;
    stepDur = Math.max(250, Math.round(stepDur * (1 - bonus)));
  }

  const job = scheduler.scheduleJob({
    jobId: 'march_' + unit.id + '_' + simTimeMs + '_' + Math.floor(Math.random() * 10000),
    jobType: 'UNIT_MARCH_STEP',
    ownerId: unit.id,
    startSimTimeMs: simTimeMs,
    dueSimTimeMs: simTimeMs + stepDur,
    payload: {
      unitId: unit.id,
      fromX: unit.x,
      fromY: unit.y,
      toX: nextStep.x,
      toY: nextStep.y
    }
  });

  unit.status = (unit.unitType === 'army' && unit.marchPlan.intent === 'return_home') ? 'returning' : 'marching';
  unit.marchPlan.activeJobId = job.jobId;
  unit.marchPlan.stepStartSimTimeMs = simTimeMs;
  unit.marchPlan.stepDueSimTimeMs = simTimeMs + stepDur;
  unit.marchPlan.fromX = unit.x;
  unit.marchPlan.fromY = unit.y;
  unit.marchPlan.toX = nextStep.x;
  unit.marchPlan.toY = nextStep.y;

  return job;
}

export function checkAndDiscoverDungeonsInVision(ow, simTimeMs, eventStream) {
  if (!ow || !Array.isArray(ow.pois) || !Array.isArray(ow.explored)) return [];
  const newlyDiscovered = [];
  for (let i = 0; i < ow.pois.length; i++) {
    const poi = ow.pois[i];
    if (poi.type !== 'dungeon_entrance' || poi.discovered) continue;
    if (ow.explored[poi.y] && ow.explored[poi.y][poi.x]) {
      poi.discovered = true;
      newlyDiscovered.push(poi);
      if (eventStream) {
        eventStream.publish(STREAM_TOPICS.DUNGEON_DISCOVERED, {
          poiId: poi.id,
          dungeonId: poi.dungeonId,
          profileId: poi.profileId,
          dungeonName: poi.name,
          x: poi.x,
          y: poi.y
        }, simTimeMs);
      }
    }
  }
  return newlyDiscovered;
}

export function secureHeroLootAtCity(hero) {
  if (!hero || typeof hero !== 'object') return 0;
  let count = 0;
  if (hero.equipment && typeof hero.equipment === 'object') {
    const eqKeys = ['weapon', 'armor', 'helm', 'boots', 'accessory', 'pickaxe'];
    for (let i = 0; i < eqKeys.length; i++) {
      const it = hero.equipment[eqKeys[i]];
      if (it && it.isSecured === false) {
        it.isSecured = true;
        count++;
      }
    }
  }
  if (Array.isArray(hero.bagGear)) {
    for (let i = 0; i < hero.bagGear.length; i++) {
      const it = hero.bagGear[i];
      if (it && it.isSecured === false) {
        it.isSecured = true;
        count++;
      }
    }
  }
  if (Array.isArray(hero.carriedPack)) {
    for (let i = 0; i < hero.carriedPack.length; i++) {
      const it = hero.carriedPack[i];
      if (it && it.isSecured === false) {
        it.isSecured = true;
        count++;
      }
    }
    consolidateHeroConsumableStacks(hero);
  } else {
    syncHeroConsumablesMirror(hero);
  }
  return count;
}

export function depositUnitCargoAtCity(unit, city, state, simTimeMs, eventStream) {
  if (!unit || !city || !city.stockpile) return false;
  // AR-02.2: Authorized city banking requires the party unit to be physically present at the City (not away or in_dungeon)
  if (unit.status === 'in_dungeon' || unit.x !== city.x || unit.y !== city.y) return false;

  const c = unit.cargo || null;
  const gold = c ? (c.gold || 0) : 0;
  const ore = c ? (c.ore || 0) : 0;
  const gems = c ? (c.gems || 0) : 0;
  const gearItems = (c && Array.isArray(c.gearItems)) ? c.gearItems : [];
  const gearCount = c ? Math.max(c.gearCount || 0, gearItems.length) : 0;

  // Collect all heroes belonging to this party so authorized city arrival secures their unbanked dungeon loot
  const partyHeroes = [];
  const seenHeroIds = {};
  if (state && state.world && Array.isArray(state.world.heroes)) {
    const addHeroById = function(hid) {
      if (!hid || seenHeroIds[hid]) return;
      const found = state.world.heroes.find(function(h) { return h && h.id === hid; });
      if (found) {
        seenHeroIds[hid] = true;
        partyHeroes.push(found);
      }
    };
    if (unit.leaderHeroId) addHeroById(unit.leaderHeroId);
    if (Array.isArray(unit.heroIds)) {
      for (let hi = 0; hi < unit.heroIds.length; hi++) addHeroById(unit.heroIds[hi]);
    }
    if (Array.isArray(state.world.parties)) {
      for (let pi = 0; pi < state.world.parties.length; pi++) {
        const pt = state.world.parties[pi];
        if (pt && pt.leaderHeroId && pt.leaderHeroId === unit.leaderHeroId && Array.isArray(pt.memberIds)) {
          for (let mi = 0; mi < pt.memberIds.length; mi++) addHeroById(pt.memberIds[mi]);
        }
      }
    }
  }

  let hasUnsecuredHeroLoot = false;
  for (let pi = 0; pi < partyHeroes.length; pi++) {
    const ph = partyHeroes[pi];
    if (ph.equipment) {
      const ekList = ['weapon', 'armor', 'helm', 'boots', 'accessory', 'pickaxe'];
      for (let ek = 0; ek < ekList.length; ek++) {
        if (ph.equipment[ekList[ek]] && ph.equipment[ekList[ek]].isSecured === false) {
          hasUnsecuredHeroLoot = true;
          break;
        }
      }
    }
    if (!hasUnsecuredHeroLoot && Array.isArray(ph.bagGear) && ph.bagGear.some(function(g) { return g && g.isSecured === false; })) {
      hasUnsecuredHeroLoot = true;
    }
    if (!hasUnsecuredHeroLoot && Array.isArray(ph.carriedPack) && ph.carriedPack.some(function(p) { return p && p.isSecured === false; })) {
      hasUnsecuredHeroLoot = true;
    }
    if (hasUnsecuredHeroLoot) break;
  }

  if (gold <= 0 && ore <= 0 && gems <= 0 && gearCount <= 0 && !hasUnsecuredHeroLoot) {
    unit.cargo = null;
    return false;
  }

  city.stockpile.gold = (city.stockpile.gold || 0) + gold;
  city.stockpile.ore  = (city.stockpile.ore  || 0) + ore;
  if (gems > 0) {
    if (!city.gems) city.gems = { ruby: 0, emerald: 0, sapphire: 0, topaz: 0, void_diamond: 0 };
    city.gems.ruby = (city.gems.ruby || 0) + gems;
  }

  // Deposit legacy cargo equipment items into the party leader Hero's bagGear (deduplicated against worn & bagGear)
  if (gearItems.length > 0 && state && state.world && Array.isArray(state.world.heroes)) {
    const leaderHero = state.world.heroes.find(function(h) { return h.id === unit.leaderHeroId; }) || state.world.heroes[0];
    if (leaderHero) {
      if (!Array.isArray(leaderHero.bagGear)) leaderHero.bagGear = [];
      const existingUids = {};
      if (leaderHero.equipment && typeof leaderHero.equipment === 'object') {
        const eqKeys = Object.keys(leaderHero.equipment);
        for (let ek = 0; ek < eqKeys.length; ek++) {
          const wIt = leaderHero.equipment[eqKeys[ek]];
          if (wIt && wIt.uid) existingUids[wIt.uid] = true;
        }
      }
      for (let bi = 0; bi < leaderHero.bagGear.length; bi++) {
        if (leaderHero.bagGear[bi] && leaderHero.bagGear[bi].uid) existingUids[leaderHero.bagGear[bi].uid] = true;
      }
      for (let gi = 0; gi < gearItems.length; gi++) {
        const it = gearItems[gi];
        if (!it) continue;
        it.isSecured = true;
        if (it.uid && existingUids[it.uid]) continue;
        if (it.uid) existingUids[it.uid] = true;
        leaderHero.bagGear.push(it);
      }
    }
  }

  let securedCount = 0;
  for (let pi = 0; pi < partyHeroes.length; pi++) {
    securedCount += secureHeroLootAtCity(partyHeroes[pi]);
  }

  unit.cargo = null;
  if (state && state.world && state.world.stats) {
    state.world.stats.expeditionsBanked = (state.world.stats.expeditionsBanked || 0) + 1;
  }

  if (eventStream) {
    eventStream.publish(STREAM_TOPICS.EXPEDITION_BANKED, {
      unitId: unit.id,
      unitName: unit.shortName,
      cityId: city.id,
      cityName: city.name,
      gold: gold,
      ore: ore,
      gems: gems,
      gearCount: gearCount,
      securedItemsCount: securedCount
    }, simTimeMs);
  }
  return true;
}

export function resolveOverworldSkirmish(unit, hostile, state, scheduler, simTimeMs, eventStream) {
  if (!unit || !hostile || !hostile.alive) return { victory: true, skipped: true };
  const world = state && state.world;
  const hero = (world && Array.isArray(world.heroes))
    ? world.heroes.find(function(h) { return h.id === unit.leaderHeroId; })
    : null;

  // HR-13: Always read authoritative derived stats from shared heroStats calculator (never stale snapshots)
  const derived = hero ? computeHeroDerivedStats(hero) : null;
  const heroAtk = derived ? derived.atk : ((hero && hero.stats && hero.stats.atk) ? hero.stats.atk : 26);
  const heroDef = derived ? derived.def : ((hero && hero.stats && hero.stats.def) ? hero.stats.def : 12);
  const heroLvl = (hero && hero.level) ? hero.level : 1;
  const effectiveAtk = heroAtk + (heroLvl - 1) * 4;

  const roundsToKill = Math.max(1, Math.ceil((hostile.hp || 60) / Math.max(5, effectiveAtk)));
  const dmgPerRound = Math.max(2, (hostile.power || 18) - Math.floor(heroDef * 0.6));
  const totalDmg = dmgPerRound * Math.max(1, roundsToKill - 1);

  if ((unit.hp || 1) > totalDmg) {
    unit.hp = Math.max(1, unit.hp - totalDmg);
    hostile.alive = false;
    if (world && world.stats) {
      world.stats.skirmishesWon = (world.stats.skirmishesWon || 0) + 1;
    }
    if (hero) {
      hero.xp = (hero.xp || 0) + (hostile.rewardXp || 25);
    }
    if (!unit.cargo) {
      unit.cargo = { gold: 0, ore: 0, gems: 0, gearCount: 0 };
    }
    unit.cargo.gold = (unit.cargo.gold || 0) + (hostile.rewardGold || 20);
    unit.cargo.ore  = (unit.cargo.ore  || 0) + (hostile.rewardOre  || 4);

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.OVERWORLD_SKIRMISH, {
        victory: true,
        unitId: unit.id,
        unitName: unit.shortName,
        hostileId: hostile.id,
        hostileName: hostile.name,
        x: unit.x,
        y: unit.y,
        damageTaken: totalDmg,
        remainingHp: unit.hp,
        maxHp: unit.maxHp,
        rewardGold: hostile.rewardGold || 20,
        rewardOre: hostile.rewardOre || 4,
        rewardXp: hostile.rewardXp || 25
      }, simTimeMs);
    }
    return { victory: true, damageTaken: totalDmg };
  }

  // Defeat in Overworld Skirmish: Non-permanent retreat back to City Guild Hall
  if (unit.marchPlan && unit.marchPlan.activeJobId && scheduler) {
    scheduler.cancelJob(unit.marchPlan.activeJobId);
  }
  const city = getPrimaryCity(state);
  if (city) {
    unit.x = city.x;
    unit.y = city.y;
  }
  unit.status = 'idle';
  unit.marchPlan = null;
  unit.hp = unit.maxHp;
  unit.cargo = null;

  if (eventStream) {
    eventStream.publish(STREAM_TOPICS.OVERWORLD_SKIRMISH, {
      victory: false,
      unitId: unit.id,
      unitName: unit.shortName,
      hostileId: hostile.id,
      hostileName: hostile.name,
      x: hostile.x,
      y: hostile.y,
      damageTaken: totalDmg,
      remainingHp: unit.hp,
      maxHp: unit.maxHp,
      retreatedToCity: city ? city.name : 'Bastion'
    }, simTimeMs);
  }
  return { victory: false };
}

export function killExpansionUnit(unit, state, scheduler, simTimeMs, eventStream, reason) {
  if (!unit || !unit.alive) return false;
  if (unit.marchPlan && unit.marchPlan.activeJobId && scheduler) {
    scheduler.cancelJob(unit.marchPlan.activeJobId);
  }
  if (unit.establishmentPlan && unit.establishmentPlan.jobId && scheduler) {
    scheduler.cancelJob(unit.establishmentPlan.jobId);
  }
  if (state && state.world) {
    const claimKey = (unit.establishmentPlan && unit.establishmentPlan.claimKey) ? unit.establishmentPlan.claimKey : null;
    releaseCityEstablishmentFootprint(state.world, unit.id, claimKey);
    const ow = state.world.overworld;
    if (ow && ow.selectedUnitId === unit.id) {
      const nextAlive = (ow.units || []).find(function(u) { return u && u.id !== unit.id && u.alive; });
      ow.selectedUnitId = nextAlive ? nextAlive.id : null;
    }
  }
  unit.alive = false;
  unit.status = 'killed';
  unit.marchPlan = null;
  unit.establishmentPlan = null;
  unit.cargo = null;
  if (eventStream) {
    eventStream.publish(STREAM_TOPICS.SETTLER_KILLED, {
      unitId: unit.id,
      unitName: unit.name || unit.shortName || 'Settler',
      ownerPlayerId: unit.ownerPlayerId || null,
      x: unit.x,
      y: unit.y,
      reason: reason || 'killed_in_field'
    }, typeof simTimeMs === 'number' ? simTimeMs : 0);
  }
  return true;
}

export function resolveMarchStepJob(job, state, scheduler, eventStream) {
  if (!state || !state.world || !state.world.overworld) return;
  const ow = state.world.overworld;
  const unitId = job.payload && job.payload.unitId;
  const unit = (ow.units || []).find(function(u) { return u.id === unitId && u.alive; });
  if (!unit || !unit.marchPlan) return;

  const targetX = job.payload.toX;
  const targetY = job.payload.toY;

  unit.x = targetX;
  unit.y = targetY;
  state.world.stats.totalUnitSteps = (state.world.stats.totalUnitSteps || 0) + 1;

  revealOverworldVision(ow, unit.x, unit.y, unit.visionRadius || 4, { simTimeMs: job.dueSimTimeMs, eventStream: eventStream });
  checkAndDiscoverDungeonsInVision(ow, job.dueSimTimeMs, eventStream);

  // Expansion Settler ambush by wandering hostile: permanent loss, zero refund, releases expansion commitment (MC-041)
  if (unit.isExpansionUnit === true && unit.unitType === 'settler' && Array.isArray(ow.hostiles)) {
    const ambusher = ow.hostiles.find(function(h) {
      return h && h.alive && h.x === unit.x && h.y === unit.y;
    });
    if (ambusher) {
      killExpansionUnit(unit, state, scheduler, job.dueSimTimeMs, eventStream, 'ambushed_by:' + (ambusher.name || ambusher.id));
      state._lastStrategicFeedback = (unit.name || 'Pioneer Settler') + ' was lost to ' + (ambusher.name || 'hostile forces') + ' (investment lost, expansion slot released).';
      state._dirty = true;
      saveWargameState(state, scheduler);
      evaluateTaskDAG(state, eventStream);
      return;
    }
  }

  // Check for Wandering Hostile interception for Hero Parties (respects Overworld Camouflage!)
  if (unit.unitType === 'hero_party' && Array.isArray(ow.hostiles)) {
    const encountered = ow.hostiles.find(function(h) {
      return h.alive && h.x === unit.x && h.y === unit.y;
    });
    if (encountered) {
      const isCamouflaged = typeof unit.camouflagedUntilSimTimeMs === 'number' && unit.camouflagedUntilSimTimeMs > (job.dueSimTimeMs || 0);
      if (isCamouflaged) {
        state._lastStrategicFeedback = unit.shortName + ' slipped past ' + encountered.name + ' under Camouflage!';
      } else {
        const skirmishRes = resolveOverworldSkirmish(unit, encountered, state, scheduler, job.dueSimTimeMs, eventStream);
        if (!skirmishRes.victory) {
          state._dirty = true;
          saveWargameState(state, scheduler);
          evaluateTaskDAG(state, eventStream);
          return;
        }
      }
    }
  }

  // Check if non-army unit stepped onto a supply cache POI (armies on patrol do not harvest caches in 05B-1)
  if (unit.unitType !== 'army' && Array.isArray(ow.pois)) {
    for (let i = 0; i < ow.pois.length; i++) {
      const poi = ow.pois[i];
      if (!poi.depleted && poi.type === 'resource_cache' && poi.x === unit.x && poi.y === unit.y) {
        poi.depleted = true;
        const yieldRes = poi.yield || { wood: 25, stone: 20 };
        const cityKeys = Object.keys(state.world.cities || {});
        const stock = cityKeys.length > 0
          ? state.world.cities[cityKeys[0]].stockpile
          : state.world.realmStockpile;
        if (yieldRes.wood) stock.wood = (stock.wood || 0) + yieldRes.wood;
        if (yieldRes.stone) stock.stone = (stock.stone || 0) + yieldRes.stone;
        if (yieldRes.food) stock.food = (stock.food || 0) + yieldRes.food;
        state.world.stats.resourcesHarvested = (state.world.stats.resourcesHarvested || 0) + 1;
        if (eventStream) {
          eventStream.publish(STREAM_TOPICS.RESOURCE_HARVESTED, {
            unitId: unit.id,
            unitName: unit.shortName,
            poiName: poi.name,
            yield: yieldRes
          }, job.dueSimTimeMs);
        }
      }
    }
  }

  // Pop the completed step from remainingPath
  if (Array.isArray(unit.marchPlan.remainingPath) && unit.marchPlan.remainingPath.length > 0) {
    unit.marchPlan.remainingPath.shift();
  }

  if (eventStream) {
    eventStream.publish(STREAM_TOPICS.UNIT_MARCH_STEP, {
      unitId: unit.id,
      unitName: unit.shortName,
      x: unit.x,
      y: unit.y,
      remainingSteps: unit.marchPlan.remainingPath ? unit.marchPlan.remainingPath.length : 0
    }, job.dueSimTimeMs);
  }

  // Schedule next step or complete march
  if (unit.marchPlan.remainingPath && unit.marchPlan.remainingPath.length > 0) {
    scheduleNextMarchStep(unit, state, scheduler);
  } else {
    const completedIntent = unit.marchPlan.intent || 'move';
    unit.status = 'idle';
    unit.marchPlan = null;

    if (unit.unitType === 'army') {
      handleArmyArrival(unit, state, scheduler, job.dueSimTimeMs, eventStream);
    } else if (unit.isExpansionUnit !== true && unit.unitType !== 'settler') {
      // If arriving at a friendly City, restore HP, bank cargo into City Stockpile, and secure unbanked hero loot
      const cityKeys = Object.keys(state.world.cities || {});
      for (let cIdx = 0; cIdx < cityKeys.length; cIdx++) {
        const city = state.world.cities[cityKeys[cIdx]];
        if (city && city.x === unit.x && city.y === unit.y) {
          unit.hp = unit.maxHp;
          depositUnitCargoAtCity(unit, city, state, job.dueSimTimeMs, eventStream);
          break;
        }
      }
    }

    state._dirty = true;
    saveWargameState(state, scheduler);
    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.UNIT_MARCH_COMPLETED, {
        unitId: unit.id,
        unitName: unit.shortName,
        x: unit.x,
        y: unit.y,
        intent: completedIntent
      }, job.dueSimTimeMs);
    }
  }

  state._dirty = true;
  evaluateTaskDAG(state, eventStream);
}

function _isActiveConstructionStatus(status) {
  return status === 'building' || status === 'demolishing' || status === 'moving';
}

function _removePlayerQueueItem(ownerPlayerId, queueItemId, jobId, state) {
  const q = ensurePlayerConstructionQueue(state, ownerPlayerId);
  const idx = q.findIndex(function(item) {
    return item && ((queueItemId && item.queueItemId === queueItemId) || (jobId && item.jobId === jobId));
  });
  if (idx !== -1) {
    q.splice(idx, 1);
  }
  syncAllCityBuildQueueMirrors(state);
}

/**
 * Canonical Player-Level Construction Queue Activation (MCF-01 Rev2 §4.2.1):
 * - Strictly sequential pending order across all owned cities of `playerId`.
 * - Enforces player concurrency (default 1; grandfathered multi-active legacy jobs block new starts).
 * - Validates live target city, ownership, prerequisites, and local city stockpile at start.
 * - Atomically debits target city exactly once on start (`item.paid = true`).
 * - Blocked head waits in place with `status: 'blocked'` and `blockedReason`; never debits or skips.
 */
export function activatePlayerConstructionQueue(playerId, state, scheduler, eventStream) {
  if (!state || !state.world || !scheduler) return null;
  const pid = playerId || getCanonicalPlayerId(state);
  const queue = ensurePlayerConstructionQueue(state, pid);
  if (queue.length === 0) {
    syncAllCityBuildQueueMirrors(state);
    return null;
  }

  const maxConcurrency = getPlayerConstructionQueueConfig(state, pid).maxConcurrency;
  let activeCount = 0;
  let headPending = null;
  for (let i = 0; i < queue.length; i++) {
    const item = queue[i];
    if (!item) continue;
    if (_isActiveConstructionStatus(item.status)) {
      activeCount++;
    } else if (item.status === 'awaiting_confirmation') {
      continue;
    } else if (!headPending) {
      headPending = item;
    }
  }

  if (activeCount >= maxConcurrency || !headPending) {
    syncAllCityBuildQueueMirrors(state);
    return null;
  }

  const targetCity = (state.world.cities && headPending.cityId) ? state.world.cities[headPending.cityId] : null;
  if (!targetCity) {
    headPending.status = 'blocked';
    headPending.blockedReason = 'Target city "' + String(headPending.cityId || '') + '" no longer exists.';
    syncAllCityBuildQueueMirrors(state);
    return null;
  }
  if (getCityOwnerPlayerId(targetCity, state) !== pid) {
    headPending.status = 'blocked';
    headPending.blockedReason = 'City "' + targetCity.name + '" is no longer owned by player.';
    syncAllCityBuildQueueMirrors(state);
    return null;
  }

  const isMove = headPending.type === 'move';
  const isDemolishOrCleanup = headPending.type === 'demolish' || headPending.type === 'cleanup';

  if (!isMove && !isDemolishOrCleanup) {
    // Ordinary construction/upgrade: live validation + atomic debit from target city at start
    const plot = (targetCity.plots || []).find(function(p) { return p.plotIndex === headPending.plotIndex; });
    if (!plot) {
      headPending.status = 'blocked';
      headPending.blockedReason = 'Target plot #' + headPending.plotIndex + ' is invalid in ' + targetCity.name + '.';
      syncAllCityBuildQueueMirrors(state);
      return null;
    }
    const bDef = CITY_BUILDINGS_CATALOG[headPending.buildingId];
    if (!bDef) {
      headPending.status = 'blocked';
      headPending.blockedReason = 'Unknown building definition "' + String(headPending.buildingId || '') + '".';
      syncAllCityBuildQueueMirrors(state);
      return null;
    }
    const targetLvl = headPending.targetLevel || 1;
    if (!isBuildingPrerequisiteMet(targetCity, headPending.buildingId, { state: state, playerId: pid, targetLevel: targetLvl })) {
      headPending.status = 'blocked';
      headPending.blockedReason = getBuildingPrerequisiteMissingReason(targetCity, headPending.buildingId, { state: state, playerId: pid, targetLevel: targetLvl }) || ('Prerequisites not met in ' + targetCity.name);
      syncAllCityBuildQueueMirrors(state);
      return null;
    }
    if (headPending.buildingId !== 'meeting_hall') {
      const mhLevel = Math.max(getCityCompletedCivicLevel(targetCity), 1);
      if (targetLvl > mhLevel) {
        headPending.status = 'blocked';
        headPending.blockedReason = 'Cannot exceed Meeting Hall level (' + mhLevel + ') in ' + targetCity.name;
        syncAllCityBuildQueueMirrors(state);
        return null;
      }
    }

    const cost = headPending.cost || {};
    if (!headPending.paid) {
      const debitRes = debitCityResourcesAtomic(targetCity, cost);
      if (!debitRes.ok) {
        headPending.status = 'blocked';
        headPending.blockedReason = debitRes.reason || ('Insufficient local stockpiles in ' + targetCity.name);
        syncAllCityBuildQueueMirrors(state);
        return null;
      }
      headPending.paid = true;
      headPending.lockedCost = Object.assign({}, cost);
    } else if (!headPending.lockedCost) {
      headPending.lockedCost = Object.assign({}, cost);
    }
  }

  const simTimeMs = state.world.clock.simTimeMs;
  const dur = Math.max(500, headPending.durationMs || 4000);
  headPending.lockedDurationMs = dur;
  let jobType = 'CITY_BUILDING_COMPLETE';
  let jobPrefix = 'build_';
  if (isMove) {
    jobType = 'CITY_BUILDING_MOVE_COMPLETE';
    jobPrefix = 'move_';
  } else if (isDemolishOrCleanup) {
    jobType = 'CITY_BUILDING_DEMOLISH_COMPLETE';
    jobPrefix = 'demolish_';
  }

  const job = scheduler.scheduleJob({
    jobId: jobPrefix + targetCity.id + '_plot_' + (isMove ? (headPending.fromPlotIndex + '_' + headPending.toPlotIndex) : headPending.plotIndex) + '_' + simTimeMs + '_' + headPending.queueItemId,
    jobType: jobType,
    ownerId: targetCity.id,
    startSimTimeMs: simTimeMs,
    dueSimTimeMs: simTimeMs + dur,
    payload: isMove ? {
      cityId: targetCity.id,
      ownerPlayerId: pid,
      queueItemId: headPending.queueItemId,
      fromPlotIndex: headPending.fromPlotIndex,
      toPlotIndex: headPending.toPlotIndex,
      buildingId: headPending.buildingId,
      level: headPending.level
    } : {
      cityId: targetCity.id,
      ownerPlayerId: pid,
      queueItemId: headPending.queueItemId,
      plotIndex: headPending.plotIndex,
      buildingId: headPending.buildingId,
      targetLevel: headPending.targetLevel,
      actionType: headPending.type || 'build',
      previousLevel: headPending.previousLevel || 0,
      salvage: headPending.salvage || null,
      confirmedSnapshot: headPending.confirmedSnapshot || null
    }
  });

  headPending.status = isMove ? 'moving' : (isDemolishOrCleanup ? 'demolishing' : 'building');
  headPending.blockedReason = null;
  headPending.jobId = job.jobId;
  headPending.startSimTimeMs = simTimeMs;
  headPending.dueSimTimeMs = simTimeMs + dur;

  if (isMove) {
    const fromPlot = (targetCity.plots || []).find(function(p) { return p.plotIndex === headPending.fromPlotIndex; });
    const toPlot   = (targetCity.plots || []).find(function(p) { return p.plotIndex === headPending.toPlotIndex; });
    if (fromPlot) { fromPlot.relocating = true; fromPlot.activeJobId = job.jobId; }
    if (toPlot)   { toPlot.relocating = true; toPlot.activeJobId = job.jobId; }
  } else {
    const plot = (targetCity.plots || []).find(function(p) { return p.plotIndex === headPending.plotIndex; });
    if (plot) {
      if (isDemolishOrCleanup) {
        plot.demolishing = true;
        plot.underConstruction = false;
      } else {
        plot.underConstruction = true;
        plot.demolishing = false;
        if ((plot.level || 0) > 0) {
          plot.upgradingToLevel = headPending.targetLevel || ((plot.level || 0) + 1);
        }
      }
      plot.activeJobId = job.jobId;
    }
  }

  syncAllCityBuildQueueMirrors(state);
  return headPending;
}

export function activateAllPlayerConstructionQueues(state, scheduler, eventStream) {
  if (!state || !state.world || !state.world.constructionQueues || !scheduler) return;
  const playerIds = Object.keys(state.world.constructionQueues);
  for (let i = 0; i < playerIds.length; i++) {
    activatePlayerConstructionQueue(playerIds[i], state, scheduler, eventStream);
  }
}

export function activateNextCityBuildQueueItem(city, state, scheduler, eventStream) {
  if (!city || !state) return null;
  const ownerId = getCityOwnerPlayerId(city, state);
  return activatePlayerConstructionQueue(ownerId, state, scheduler, eventStream);
}

export function resolveBuildingCompleteJob(job, state, scheduler, eventStream) {
  if (!state || !state.world || !state.world.cities) return;
  const p = job.payload || {};
  const city = state.world.cities[p.cityId];
  if (!city) return;

  const bId = p.buildingId;
  const targetLvl = p.targetLevel || 1;

  if (!city.buildings) city.buildings = {};
  city.buildings[bId] = Math.max(city.buildings[bId] || 0, targetLvl);

  if (bId === 'meeting_hall') {
    city.level = Math.max(city.level || 1, targetLvl);
  }

  const plot = (city.plots || []).find(function(pl) { return pl.plotIndex === p.plotIndex; });
  if (plot) {
    plot.buildingId = bId;
    plot.level = targetLvl;
    if (bId === 'meeting_hall' && !plot.instanceId) {
      plot.instanceId = 'civic_' + city.id;
    }
    plot.underConstruction = false;
    plot.upgradingToLevel = null;
    plot.demolishing = false;
    plot.demolishingAwaitingConfirm = false;
    plot.relocating = false;
    plot.activeJobId = null;
  }

  // Remove completed item from canonical player construction queue
  const ownerId = p.ownerPlayerId || getCityOwnerPlayerId(city, state);
  _removePlayerQueueItem(ownerId, p.queueItemId, job.jobId, state);

  state.world.stats.buildingsCompleted = (state.world.stats.buildingsCompleted || 0) + 1;

  // If Adventurers Guild Hall is completed, unlock GUILD_UNLOCKED phase and reveal The Starfall Vaults!
  if (bId === 'guild_hall' && targetLvl >= 1) {
    if (state.campaignPhase === CAMPAIGN_PHASES.CITY_ESTABLISHED) {
      state.campaignPhase = CAMPAIGN_PHASES.GUILD_UNLOCKED;
    }
    const ow = state.world.overworld;
    if (ow && Array.isArray(ow.pois)) {
      const starfallPoi = ow.pois.find(function(poi) { return poi.id === 'poi_dungeon_starfall' || poi.type === 'dungeon_entrance'; });
      if (starfallPoi) {
        revealOverworldVision(ow, starfallPoi.x, starfallPoi.y, 2, { simTimeMs: job.dueSimTimeMs, eventStream: eventStream });
        checkAndDiscoverDungeonsInVision(ow, job.dueSimTimeMs, eventStream);
      }
    }
  }

  const bDef = CITY_BUILDINGS_CATALOG[bId];
  if (eventStream) {
    eventStream.publish(STREAM_TOPICS.BUILDING_COMPLETED, {
      cityId: city.id,
      cityName: city.name,
      buildingId: bId,
      buildingName: bDef ? bDef.name : bId,
      level: targetLvl,
      plotIndex: p.plotIndex
    }, job.dueSimTimeMs);
  }

  // Start next queued building in this city if any, and retry blocked crafting/recruitment/troop queues
  activateNextCityBuildQueueItem(city, state, scheduler, eventStream);
  retryAllCityCraftingQueues(state, scheduler, eventStream);
  activateNextCityRecruitQueueItem(city, state, scheduler);
  activateNextCityTroopQueueItem(city, state, scheduler);

  state._dirty = true;
  if (!state._inOfflineCatchUp) saveWargameState(state, scheduler);
  evaluateTaskDAG(state, eventStream);
}

export function resolveBuildingDemolishJob(job, state, scheduler, eventStream) {
  if (!state || !state.world || !state.world.cities) return;
  const p = job.payload || {};
  const city = state.world.cities[p.cityId];
  if (!city) return;

  const plot = (city.plots || []).find(function(pl) { return pl.plotIndex === p.plotIndex; });
  const bId = p.buildingId;
  const isDeliberate = p.actionType === 'demolish';
  const ownerId = p.ownerPlayerId || getCityOwnerPlayerId(city, state);
  const simTimeMs = typeof job.dueSimTimeMs === 'number'
    ? job.dueSimTimeMs
    : ((state.world.clock && state.world.clock.simTimeMs) || 0);

  if (isDeliberate) {
    // MC-044: Never voluntarily demolish sole primary civic building
    if (bId === 'meeting_hall') {
      if (plot) {
        plot.demolishing = false;
        plot.demolishingAwaitingConfirm = false;
        plot.activeJobId = null;
      }
      _removePlayerQueueItem(ownerId, p.queueItemId, job.jobId, state);
      activateNextCityBuildQueueItem(city, state, scheduler, eventStream);
      return;
    }

    // MC-038 TOCTOU safeguard: re-verify live demolition consequences at completion time.
    // If excess losses or dependent active jobs worsened beyond confirmed snapshot, pause for explicit re-confirmation.
    if (p.bypassConfirmationCheck !== true && plot && plot.buildingId === bId && (plot.level || 0) > 0) {
      const livePreview = previewBuildingDemolition(state, city.id, p.plotIndex, ownerId);
      const worsenCheck = didDemolitionConsequencesWorsen(p.confirmedSnapshot, livePreview);
      if (worsenCheck.worsened) {
        const pQueue = ensurePlayerConstructionQueue(state, ownerId);
        const qItem = pQueue.find(function(it) {
          return it && ((p.queueItemId && it.queueItemId === p.queueItemId) || (job.jobId && it.jobId === job.jobId));
        }) || null;
        if (qItem) {
          qItem.status = 'awaiting_confirmation';
          qItem.jobId = null;
          qItem.pendingPreview = livePreview;
          qItem.worsenedReasons = worsenCheck.reasons;
          qItem.blockedReason = 'Demolition consequences worsened: ' + worsenCheck.reasons.join('; ');
        }
        plot.demolishing = true;
        plot.demolishingAwaitingConfirm = true;
        plot.activeJobId = null;
        syncAllCityBuildQueueMirrors(state);
        activateNextCityBuildQueueItem(city, state, scheduler, eventStream);
        state._dirty = true;
        if (!state._inOfflineCatchUp) saveWargameState(state, scheduler);
        return;
      }
    }

    // Capture previous caps & continuously dependent active jobs BEFORE clearing plot
    const beforeCaps = computeCityStorageCaps(city);
    const dependentJobs = findContinuouslyDependentActiveJobs(state, city, p.plotIndex);

    if (plot) {
      plot.buildingId = null;
      plot.level = 0;
      plot.upgradingToLevel = null;
    }

    // Recompute highest level for buildingId across remaining operational plots
    let highestLvl = 0;
    for (let pIdx = 0; pIdx < (city.plots || []).length; pIdx++) {
      const pl = city.plots[pIdx];
      if (pl && pl.buildingId === bId && (pl.level || 0) > 0) {
        highestLvl = Math.max(highestLvl, pl.level || 0);
      }
    }
    if (highestLvl > 0) {
      if (!city.buildings) city.buildings = {};
      city.buildings[bId] = highestLvl;
    } else if (city.buildings) {
      delete city.buildings[bId];
    }

    // Enforce new post-demolition per-resource storage caps & record exact losses (only for resources whose cap dropped)
    const postCaps = computeCityStorageCaps(city);
    const discardRes = discardExcessResourcesForCaps(city, postCaps, 'voluntary_demolition', p.queueItemId, eventStream, simTimeMs, beforeCaps);

    // Terminate continuously dependent active jobs with voluntary cancellation refund policy
    const terminatedJobs = terminateDependentActiveJobsOnFacilityLoss(state, city, dependentJobs, {
      voluntary: true,
      scheduler: scheduler,
      eventStream: eventStream,
      simTimeMs: simTimeMs,
      caps: postCaps
    });

    // Credit salvage materials up to post-demolition caps with per-resource accounting
    const salvage = p.salvage || { wood: 0, stone: 0, gold: 0, water: 0, ore: 0 };
    const salvageRes = creditCityResourcesAccounted(city, salvage, {
      respectCaps: true,
      caps: postCaps,
      reason: 'demolish_salvage',
      jobId: p.queueItemId,
      facilityId: bId,
      eventStream: eventStream,
      simTimeMs: simTimeMs
    });

    if (plot) {
      plot.underConstruction = false;
      plot.demolishing = false;
      plot.demolishingAwaitingConfirm = false;
      plot.activeJobId = null;
    }

    _removePlayerQueueItem(ownerId, p.queueItemId, job.jobId, state);

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.BUILDING_DEMOLISHED, {
        cityId: city.id,
        cityName: city.name,
        buildingId: bId,
        plotIndex: p.plotIndex,
        salvage: salvageRes && salvageRes.ok ? salvageRes.credited : salvage,
        salvageDiscarded: salvageRes && salvageRes.ok ? salvageRes.discarded : {},
        losses: discardRes.losses,
        terminatedJobs: terminatedJobs
      }, simTimeMs);
    }

    activateNextCityBuildQueueItem(city, state, scheduler, eventStream);
    retryAllCityCraftingQueues(state, scheduler, eventStream);
    activateNextCityRecruitQueueItem(city, state, scheduler);
    activateNextCityTroopQueueItem(city, state, scheduler);
    state._dirty = true;
    if (!state._inOfflineCatchUp) saveWargameState(state, scheduler);
    evaluateTaskDAG(state, eventStream);
    return;
  } else {
    // Site cleanup after cancelled construction/upgrade (preserves prior civic level & instanceId!)
    if (plot) {
      const prevLvl = typeof p.previousLevel === 'number' ? p.previousLevel : 0;
      if (prevLvl <= 0) {
        plot.buildingId = null;
        plot.level = 0;
      } else {
        plot.level = prevLvl;
      }
      plot.upgradingToLevel = null;
    }
  }

  if (plot) {
    plot.underConstruction = false;
    plot.demolishing = false;
    plot.demolishingAwaitingConfirm = false;
    plot.activeJobId = null;
  }

  // Remove from canonical player construction queue
  _removePlayerQueueItem(ownerId, p.queueItemId, job.jobId, state);

  if (eventStream) {
    eventStream.publish(STREAM_TOPICS.BUILDING_CANCELLED, {
      cityId: city.id,
      cityName: city.name,
      buildingId: bId,
      plotIndex: p.plotIndex,
      salvage: null
    }, simTimeMs);
  }

  activateNextCityBuildQueueItem(city, state, scheduler, eventStream);
  retryAllCityCraftingQueues(state, scheduler, eventStream);

  state._dirty = true;
  if (!state._inOfflineCatchUp) saveWargameState(state, scheduler);
  evaluateTaskDAG(state, eventStream);
}

export function resolveBuildingMoveJob(job, state, scheduler, eventStream) {
  if (!state || !state.world || !state.world.cities) return;
  const p = job.payload || {};
  const city = state.world.cities[p.cityId];
  if (!city) return;

  const fromPlot = (city.plots || []).find(function(pl) { return pl.plotIndex === p.fromPlotIndex; });
  const toPlot   = (city.plots || []).find(function(pl) { return pl.plotIndex === p.toPlotIndex; });

  const bId = p.buildingId;
  const lvl = p.level || 1;
  const movedInstanceId = (fromPlot && fromPlot.instanceId) ? fromPlot.instanceId : (bId === 'meeting_hall' ? ('civic_' + city.id) : null);

  if (fromPlot) {
    fromPlot.buildingId = null;
    fromPlot.level = 0;
    fromPlot.instanceId = null;
    fromPlot.relocating = false;
    fromPlot.underConstruction = false;
    fromPlot.demolishing = false;
    fromPlot.activeJobId = null;
  }

  if (toPlot) {
    toPlot.buildingId = bId;
    toPlot.level = lvl;
    if (movedInstanceId) toPlot.instanceId = movedInstanceId;
    toPlot.relocating = false;
    toPlot.underConstruction = false;
    toPlot.demolishing = false;
    toPlot.activeJobId = null;
  }

  // Remove completed move from canonical player construction queue
  const ownerId = p.ownerPlayerId || getCityOwnerPlayerId(city, state);
  _removePlayerQueueItem(ownerId, p.queueItemId, job.jobId, state);

  // Update selectedPlotIndex if user was inspecting the moved structure
  if (city.selectedPlotIndex === p.fromPlotIndex) {
    city.selectedPlotIndex = p.toPlotIndex;
  }

  if (eventStream) {
    eventStream.publish(STREAM_TOPICS.BUILDING_MOVED, {
      cityId: city.id,
      cityName: city.name,
      buildingId: bId,
      fromPlotIndex: p.fromPlotIndex,
      toPlotIndex: p.toPlotIndex,
      level: lvl
    }, job.dueSimTimeMs);
  }

  activateNextCityBuildQueueItem(city, state, scheduler);

  state._dirty = true;
  if (!state._inOfflineCatchUp) saveWargameState(state, scheduler);
  evaluateTaskDAG(state, eventStream);
}

export function activateNextCityRecruitQueueItem(city, state, scheduler, eventStream) {
  if (!city || !Array.isArray(city.recruitmentQueue) || city.recruitmentQueue.length === 0 || !scheduler) return null;

  // Check if an item is already active
  const front = city.recruitmentQueue[0];
  if (front.status === 'training') return front;

  const simTimeMs = state.world.clock.simTimeMs;

  // Expansion unit recruitment (Settler at civic facility Lv 5 + Expansion I — MC-040 / MC-041 / MC-047)
  if (isExpansionRecruitmentJob(front)) {
    if (front.paid !== true) {
      const startCheck = evaluateSettlerJobStartRequirements(state, city, front);
      if (!startCheck.ok) {
        front.status = 'blocked';
        front.blockedReason = startCheck.reason || ('Settler requirements not met in ' + city.name);
        return null;
      }
      const costSpec = startCheck.costSpec;
      const debitRes = debitCityResourcesAtomic(city, costSpec.resources);
      if (!debitRes.ok) {
        front.status = 'blocked';
        front.blockedReason = debitRes.reason || ('Insufficient local stockpiles in ' + city.name);
        return null;
      }
      city.population.current = Math.max(0, (city.population.current || 0) - costSpec.populationCost);
      front.paid = true;
      front.populationConsumed = costSpec.populationCost;
      front.lockedCost = Object.assign({}, costSpec.resources);
      front.lockedDurationMs = costSpec.durationMs;
      front.otherCommitmentsAtStart = costSpec.otherCommitments;
    }
    front.blockedReason = null;
    const dur = Math.max(1000, front.lockedDurationMs || front.durationMs || SETTLER_RECRUIT_DURATION_MS);
    const job = scheduler.scheduleJob({
      jobId: 'settler_rec_' + city.id + '_' + front.queueItemId + '_' + simTimeMs,
      jobType: SETTLER_RECRUIT_JOB_TYPE,
      ownerId: city.id,
      startSimTimeMs: simTimeMs,
      dueSimTimeMs: simTimeMs + dur,
      payload: {
        cityId: city.id,
        ownerPlayerId: front.ownerPlayerId || getCityOwnerPlayerId(city, state),
        queueItemId: front.queueItemId,
        unitType: front.unitType || 'settler',
        expansionRole: front.expansionRole || 'settler',
        unitName: front.unitName || 'Pioneer Settler'
      }
    });
    front.status = 'training';
    front.jobId = job.jobId;
    front.startSimTimeMs = simTimeMs;
    front.dueSimTimeMs = simTimeMs + dur;

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.SETTLER_RECRUIT_STARTED, {
        cityId: city.id,
        queueItemId: front.queueItemId,
        ownerPlayerId: front.ownerPlayerId || getCityOwnerPlayerId(city, state),
        lockedCost: front.lockedCost,
        populationConsumed: front.populationConsumed || 2,
        otherCommitmentsAtStart: front.otherCommitmentsAtStart || 1,
        durationMs: dur,
        dueSimTimeMs: front.dueSimTimeMs
      }, simTimeMs);
    }
    return front;
  }

  // Live facility eligibility check before promoting pending hero recruitment head (MC-037 / MC-038)
  const availClasses = getCityRecruitableClasses(city);
  if (front.classId && Array.isArray(availClasses) && availClasses.indexOf(front.classId) === -1) {
    front.status = 'blocked';
    front.blockedReason = 'Required guild facility for ' + (front.className || front.classId) + ' is missing in ' + city.name;
    return null;
  }
  front.blockedReason = null;

  const dur = Math.max(1000, front.durationMs || BASE_HERO_RECRUIT_DURATION_MS);

  const job = scheduler.scheduleJob({
    jobId: 'recruit_' + city.id + '_' + front.classId + '_' + simTimeMs,
    jobType: 'HERO_RECRUIT_COMPLETE',
    ownerId: city.id,
    startSimTimeMs: simTimeMs,
    dueSimTimeMs: simTimeMs + dur,
    payload: {
      cityId: city.id,
      queueItemId: front.queueItemId,
      classId: front.classId,
      heroName: front.heroName
    }
  });

  front.status = 'training';
  front.jobId = job.jobId;
  front.startSimTimeMs = simTimeMs;
  front.dueSimTimeMs = simTimeMs + dur;

  return front;
}

export function activateAllCityRecruitQueues(state, scheduler, eventStream) {
  if (!state || !state.world || !state.world.cities || !scheduler) return;
  const cIds = Object.keys(state.world.cities);
  for (let i = 0; i < cIds.length; i++) {
    const c = state.world.cities[cIds[i]];
    if (c && Array.isArray(c.recruitmentQueue) && c.recruitmentQueue.length > 0) {
      activateNextCityRecruitQueueItem(c, state, scheduler, eventStream);
    }
  }
}

export function resolveSettlerRecruitJob(job, state, scheduler, eventStream) {
  if (!state || !state.world || !job) return;
  const p = job.payload || {};
  const world = state.world;
  const city = (world.cities && world.cities[p.cityId]) || null;
  if (!city || !Array.isArray(city.recruitmentQueue)) return;

  // Idempotency guard: complete ONLY if matching active recruitment entry still exists
  const idx = city.recruitmentQueue.findIndex(function(q) {
    return q && q.status === 'training' && isExpansionRecruitmentJob(q) &&
      (q.queueItemId === p.queueItemId || (job.jobId && q.jobId === job.jobId));
  });
  if (idx === -1) return;

  const entry = city.recruitmentQueue.splice(idx, 1)[0];
  const ow = world.overworld;
  const settlerArch = UNIT_ARCHETYPES.settler || { name: 'Pioneer Settler Caravan', shortName: 'Settler', maxHp: 100, visionRadius: 4 };
  const ownerId = entry.ownerPlayerId || p.ownerPlayerId || getCityOwnerPlayerId(city, state) || getCanonicalPlayerId(state);

  let maxSeq = 0;
  if (ow && Array.isArray(ow.units)) {
    for (let i = 0; i < ow.units.length; i++) {
      const u = ow.units[i];
      if (!u || typeof u.id !== 'string') continue;
      const m = u.id.match(/^unit_settler_(?:exp_)?(\d+)$/);
      if (m) maxSeq = Math.max(maxSeq, Number(m[1]) || 0);
    }
  }
  const prevSeq = (typeof world.nextSettlerSeq === 'number' && isFinite(world.nextSettlerSeq)) ? world.nextSettlerSeq : 0;
  const seq = Math.max(prevSeq, maxSeq) + 1;
  world.nextSettlerSeq = seq;

  const settlerUnit = {
    id: 'unit_settler_exp_' + seq,
    ownerPlayerId: ownerId,
    originCityId: city.id,
    name: String(entry.unitName || ('Pioneer Settler #' + seq)).trim(),
    shortName: 'Settler #' + seq,
    unitType: entry.unitType || 'settler',
    isExpansionUnit: true,
    expansionRole: entry.expansionRole || 'settler',
    speedMultiplier: SETTLER_STRATEGIC_SPEED_MULT,
    x: city.x,
    y: city.y,
    hp: settlerArch.maxHp || 100,
    maxHp: settlerArch.maxHp || 100,
    visionRadius: settlerArch.visionRadius || 4,
    canFoundCity: true,
    canEnterDungeon: false,
    alive: true,
    status: 'idle',
    cargo: null,
    marchPlan: null,
    establishmentPlan: null,
    recruitedAtSimMs: job.dueSimTimeMs
  };

  if (ow) {
    if (!Array.isArray(ow.units)) ow.units = [];
    ow.units.push(settlerUnit);
    const hasSelected = Boolean(ow.selectedUnitId && ow.units.some(function(u) {
      return u && u.id === ow.selectedUnitId && u.alive;
    }));
    if (!hasSelected) {
      ow.selectedUnitId = settlerUnit.id;
    }
    revealOverworldVision(ow, settlerUnit.x, settlerUnit.y, settlerUnit.visionRadius, { simTimeMs: job.dueSimTimeMs, eventStream: eventStream });
  }

  if (eventStream) {
    eventStream.publish(STREAM_TOPICS.SETTLER_RECRUITED, {
      cityId: city.id,
      ownerPlayerId: ownerId,
      queueItemId: entry.queueItemId,
      unitId: settlerUnit.id,
      unitName: settlerUnit.name,
      x: settlerUnit.x,
      y: settlerUnit.y
    }, job.dueSimTimeMs);
  }

  activateNextCityRecruitQueueItem(city, state, scheduler, eventStream);
  state._dirty = true;
  if (!state._inOfflineCatchUp) saveWargameState(state, scheduler);
  evaluateTaskDAG(state, eventStream);
}

export function resolveCityEstablishmentJob(job, state, scheduler, eventStream, runtime) {
  if (!state || !state.world || !state.world.overworld || !job) return;
  const p = job.payload || {};
  const world = state.world;
  const ow = world.overworld;

  const unit = (ow.units || []).find(function(u) {
    return u && u.id === p.unitId && u.alive && u.status === 'establishing';
  });
  if (!unit || !unit.establishmentPlan) {
    releaseCityEstablishmentFootprint(world, p.unitId || null, p.claimKey || null);
    return;
  }
  if (unit.establishmentPlan.jobId && job.jobId && unit.establishmentPlan.jobId !== job.jobId) {
    return;
  }

  const targetX = typeof p.x === 'number' ? Math.floor(p.x) : unit.x;
  const targetY = typeof p.y === 'number' ? Math.floor(p.y) : unit.y;
  const claimKey = p.claimKey || unit.establishmentPlan.claimKey || null;

  // Revalidate unit position & destination footprint before atomic conversion (MC-042)
  if (unit.x !== targetX || unit.y !== targetY) {
    releaseCityEstablishmentFootprint(world, unit.id, claimKey);
    unit.status = 'idle';
    unit.establishmentPlan = null;
    state._lastStrategicFeedback = 'City establishment failed: settler is no longer positioned on the claimed footprint.';
    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.CITY_ESTABLISHMENT_FAILED, {
        unitId: unit.id,
        x: targetX,
        y: targetY,
        reason: 'settler_displaced'
      }, job.dueSimTimeMs);
    }
    state._dirty = true;
    if (!state._inOfflineCatchUp) saveWargameState(state, scheduler);
    return;
  }

  const fpCheck = validateCityEstablishmentFootprint(state, targetX, targetY, unit.id);
  if (!fpCheck.ok) {
    releaseCityEstablishmentFootprint(world, unit.id, claimKey);
    unit.status = 'idle';
    unit.establishmentPlan = null;
    state._lastStrategicFeedback = 'City establishment failed: ' + fpCheck.reason;
    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.CITY_ESTABLISHMENT_FAILED, {
        unitId: unit.id,
        x: targetX,
        y: targetY,
        reason: fpCheck.reason,
        code: fpCheck.code
      }, job.dueSimTimeMs);
    }
    state._dirty = true;
    if (!state._inOfflineCatchUp) saveWargameState(state, scheduler);
    return;
  }

  // Atomic conversion: consume settler unit, release claim, and create city with Meeting Hall Lv 1 & starter grant
  const ownerId = unit.ownerPlayerId || p.ownerPlayerId || getCanonicalPlayerId(state);
  const requestedName = unit.establishmentPlan.cityName || p.cityName || null;
  releaseCityEstablishmentFootprint(world, unit.id, claimKey);
  unit.alive = false;
  unit.status = 'settled';
  unit.marchPlan = null;
  unit.establishmentPlan = null;

  if (ow.selectedUnitId === unit.id) {
    const nextAlive = (ow.units || []).find(function(u) { return u && u.alive; });
    ow.selectedUnitId = nextAlive ? nextAlive.id : null;
  }

  const newCity = createFoundedExpansionCity(state, {
    ownerPlayerId: ownerId,
    unitId: unit.id,
    x: targetX,
    y: targetY,
    cityName: requestedName,
    simTimeMs: job.dueSimTimeMs,
    jobId: job.jobId
  }, runtime || null, eventStream);

  if (!world.cities) world.cities = {};
  world.cities[newCity.id] = newCity;
  if (!world.activeCityId || !world.cities[world.activeCityId]) {
    world.activeCityId = newCity.id;
  }
  if (!world.stats) world.stats = {};
  world.stats.citiesFounded = (world.stats.citiesFounded || 0) + 1;

  revealOverworldVision(ow, newCity.x, newCity.y, 5, { simTimeMs: job.dueSimTimeMs, eventStream: eventStream });

  if (eventStream) {
    eventStream.publish(STREAM_TOPICS.CITY_FOUNDED, {
      cityId: newCity.id,
      cityName: newCity.name,
      ownerPlayerId: ownerId,
      foundedByUnitId: unit.id,
      x: newCity.x,
      y: newCity.y
    }, job.dueSimTimeMs);
  }

  state._dirty = true;
  if (!state._inOfflineCatchUp) saveWargameState(state, scheduler);
  evaluateTaskDAG(state, eventStream);
}

export function resolveRecruitHeroJob(job, state, scheduler, eventStream) {
  if (!state || !state.world) return;
  const p = job.payload || {};
  const world = state.world;
  const city = (world.cities && world.cities[p.cityId]) || getPrimaryCity(state);
  const ow = world.overworld;

  const classDef = getRecruitableHeroEntry(p.classId);
  if (!classDef) return;

  // HR-14 Issue A: Use a monotonic hero sequence counter so newly recruited heroes
  // and party units NEVER reuse IDs of retired/dismissed heroes.
  let maxExistingSeq = (world.heroes || []).length;
  if (Array.isArray(world.heroes)) {
    for (let hi = 0; hi < world.heroes.length; hi++) {
      const mH = world.heroes[hi] && typeof world.heroes[hi].id === 'string' && world.heroes[hi].id.match(/^hero_(\d+)_/);
      if (mH) maxExistingSeq = Math.max(maxExistingSeq, Number(mH[1]) || 0);
    }
  }
  if (ow && Array.isArray(ow.units)) {
    for (let ui = 0; ui < ow.units.length; ui++) {
      const mU = ow.units[ui] && typeof ow.units[ui].id === 'string' && ow.units[ui].id.match(/^unit_party_(\d+)$/);
      if (mU) maxExistingSeq = Math.max(maxExistingSeq, Number(mU[1]) || 0);
    }
  }
  const prevSeq = (typeof world.nextHeroSeq === 'number' && isFinite(world.nextHeroSeq)) ? world.nextHeroSeq : 0;
  const heroIndex = Math.max(prevSeq, maxExistingSeq) + 1;
  world.nextHeroSeq = heroIndex;
  const heroName = String(p.heroName || (classDef.name + ' #' + heroIndex)).trim();

  // HR-02: Reuse canonical class-specific starterGear definitions from src/data/classes.js
  const canonicalClassDef = CLASSES && CLASSES[classDef.classId] ? CLASSES[classDef.classId] : null;
  const rawStarter = canonicalClassDef && canonicalClassDef.starterGear ? canonicalClassDef.starterGear : null;
  const cloneStarterSlot = function(slotKey) {
    const src = rawStarter && rawStarter[slotKey] ? rawStarter[slotKey] : null;
    if (!src) return null;
    const copy = Object.assign({}, src, {
      uid: 'eq_' + slotKey + '_' + heroIndex + '_' + classDef.classId,
      affixes: Array.isArray(src.affixes) ? src.affixes.slice() : [],
      isSecured: true
    });
    if (slotKey === 'pickaxe') {
      const maxD = copy.maxDur || copy.maxDurability || 28;
      const curD = copy.curDur !== undefined ? copy.curDur : (copy.durability !== undefined ? copy.durability : maxD);
      copy.curDur = curD;
      copy.maxDur = maxD;
      if (copy.durability !== undefined) delete copy.durability;
      if (copy.maxDurability !== undefined) delete copy.maxDurability;
      if (!copy.tier) copy.tier = 1;
    }
    return copy;
  };
  const starterEq = rawStarter
    ? {
        weapon:    cloneStarterSlot('weapon'),
        armor:     cloneStarterSlot('armor'),
        helm:      cloneStarterSlot('helm'),
        boots:     cloneStarterSlot('boots'),
        accessory: cloneStarterSlot('accessory'),
        pickaxe:   cloneStarterSlot('pickaxe')
      }
    : {
        weapon:    { uid: 'eq_w_' + heroIndex, slot: 'weapon',    name: 'Guild Iron Blade',     rarity: 'common', atk: 6, def: 0, value: 25, isSecured: true },
        armor:     { uid: 'eq_a_' + heroIndex, slot: 'armor',     name: 'Vanguard Cuirass',     rarity: 'common', atk: 0, def: 5, value: 25, isSecured: true },
        helm:      { uid: 'eq_h_' + heroIndex, slot: 'helm',      name: 'Scout Steel Helm',     rarity: 'common', atk: 0, def: 2, value: 15, isSecured: true },
        boots:     { uid: 'eq_b_' + heroIndex, slot: 'boots',     name: 'Frontier Greaves',     rarity: 'common', atk: 0, def: 2, value: 15, isSecured: true },
        accessory: null,
        pickaxe:   { uid: 'eq_p_' + heroIndex, slot: 'pickaxe',   name: 'Copper Miner Pickaxe', rarity: 'common', tier: 1, curDur: 25, maxDur: 25, maxDurability: 25, durability: 25, value: 20, isSecured: true }
      };
  const heroObj = normalizePersistentHeroInstance({
    id: 'hero_' + heroIndex + '_' + classDef.classId,
    name: heroName,
    classId: classDef.classId,
    className: classDef.name,
    title: classDef.title,
    icon: classDef.icon,
    color: classDef.color,
    level: 1,
    xp: 0,
    maxXp: DEFAULT_PERSISTENT_HERO_MAX_XP,
    bonusStats: createDefaultBonusStats(),
    knowledge: createDefaultHeroKnowledge(),
    statPoints: 0,
    talentPoints: 0,
    talentsAllocated: {},
    stats: Object.assign({}, classDef.baseStats),
    equipment: starterEq,
    cosmetics: { cloak: null, aura: null, banner_crest: null, weapon_glow: null },
    bagGear: [
      { uid: 'bag_ring_' + heroIndex, slot: 'accessory', name: 'Aethelgard Signet', rarity: 'uncommon', atk: 3, def: 2, value: 45, isSecured: true }
    ],
    carriedPack: [],
    _consumablesMigrated: true,
    ownerPlayerId: getCanonicalPlayerId(state),
    recruitedAtSimMs: job.dueSimTimeMs
  });

  if (!world.heroes) world.heroes = [];
  world.heroes.push(heroObj);
  if (!world.roster) {
    world.roster = { maxHeroes: 3, overallLeaderHeroId: heroObj.id };
  } else if (!world.roster.overallLeaderHeroId) {
    world.roster.overallLeaderHeroId = heroObj.id;
  }
  world.stats.heroesRecruited = (world.stats.heroesRecruited || 0) + 1;

  // Form an Overworld Vanguard Party at the City gates led by this Hero
  const partyArch = UNIT_ARCHETYPES.hero_party;
  const spawnX = city ? city.x : (ow ? ow.spawnX : 0);
  const spawnY = city ? city.y : (ow ? ow.spawnY : 0);

  const partyUnit = {
    id: 'unit_party_' + heroIndex,
    ownerPlayerId: getCanonicalPlayerId(state),
    name: heroObj.name + '\'s Vanguard',
    shortName: heroObj.name,
    unitType: 'hero_party',
    leaderHeroId: heroObj.id,
    heroClassId: heroObj.classId,
    x: spawnX,
    y: spawnY,
    hp: heroObj.stats.hp,
    maxHp: heroObj.stats.hp,
    visionRadius: heroObj.classId === 'ranger' ? 7 : partyArch.visionRadius,
    canFoundCity: false,
    canEnterDungeon: isHeroDungeonEligible(heroObj),
    alive: true,
    status: 'idle',
    cargo: null,
    marchPlan: null
  };

  if (ow) {
    if (!ow.units) ow.units = [];
    ow.units.push(partyUnit);
    // Preserve current selection if the player is already commanding an active unit in the field
    const hasActiveSelected = Boolean(ow.selectedUnitId && ow.units.some(function(u) {
      return u.id === ow.selectedUnitId && u.alive;
    }));
    if (!hasActiveSelected) {
      ow.selectedUnitId = partyUnit.id;
    }
    revealOverworldVision(ow, partyUnit.x, partyUnit.y, partyUnit.visionRadius, { simTimeMs: job.dueSimTimeMs, eventStream: eventStream });
  }

  if (!world.parties) world.parties = [];
  world.parties.push({
    id: partyUnit.id,
    ownerPlayerId: getCanonicalPlayerId(state),
    leaderHeroId: heroObj.id,
    memberIds: [heroObj.id],
    cityId: city ? city.id : null
  });

  // Remove from recruitmentQueue
  if (city && Array.isArray(city.recruitmentQueue)) {
    const idx = city.recruitmentQueue.findIndex(function(q) { return q.queueItemId === p.queueItemId || q.jobId === job.jobId; });
    if (idx !== -1) {
      city.recruitmentQueue.splice(idx, 1);
    }
  }

  if (eventStream) {
    eventStream.publish(STREAM_TOPICS.HERO_RECRUITED, {
      heroId: heroObj.id,
      heroName: heroObj.name,
      classId: heroObj.classId,
      partyUnitId: partyUnit.id
    }, job.dueSimTimeMs);
    eventStream.publish(STREAM_TOPICS.PARTY_FORMED, {
      partyUnitId: partyUnit.id,
      leaderName: heroObj.name,
      x: partyUnit.x,
      y: partyUnit.y
    }, job.dueSimTimeMs);
  }

  if (city) {
    activateNextCityRecruitQueueItem(city, state, scheduler);
  }

  state._dirty = true;
  if (!state._inOfflineCatchUp) saveWargameState(state, scheduler);
  evaluateTaskDAG(state, eventStream);
}

export function activateNextCityTroopQueueItem(city, state, scheduler) {
  if (!city || !Array.isArray(city.troopTrainingQueue) || city.troopTrainingQueue.length === 0) return null;

  const front = city.troopTrainingQueue[0];
  if (front.status === 'training' || front.status === 'upgrading') return front;

  const troopDef = getTroopDefinition(front.troopDefId);
  if (troopDef) {
    const missingPrereqs = getMissingTroopPrerequisites(city, troopDef);
    if (Array.isArray(missingPrereqs) && missingPrereqs.length > 0) {
      front.status = 'blocked';
      front.blockedReason = 'Missing required military facility in ' + city.name + ': ' + missingPrereqs.map(function(m) { return m.buildingName; }).join(', ');
      return null;
    }
  }
  front.blockedReason = null;
  const simTimeMs = state.world.clock.simTimeMs;
  const isUpgrade = front.jobKind === 'upgrade';
  const qty = Math.max(1, Math.floor(Number(front.quantity || 1)));
  const durPerUnit = isUpgrade
    ? Math.max(1500, front.durationMsPerUnit || computeTroopUpgradeDurationMs(city, troopDef, front.fromLevel || 1, front.toLevel || 2))
    : Math.max(1500, front.durationMsPerUnit || computeTroopTrainingDurationMs(city, troopDef, front.level || 1));
  // GD09-11: Single atomic whole-batch duration & single scheduled completion event
  const totalDur = Math.max(1500, Number(front.totalDurationMs || (durPerUnit * qty)));

  const job = scheduler.scheduleJob({
    jobId: (isUpgrade ? 'troop_upg_batch_' : 'troop_batch_') + city.id + '_' + String(front.queueItemId || front.troopDefId) + '_' + simTimeMs,
    jobType: isUpgrade ? 'TROOP_UPGRADE_BATCH_COMPLETE' : 'TROOP_TRAIN_BATCH_COMPLETE',
    ownerId: city.id,
    startSimTimeMs: simTimeMs,
    dueSimTimeMs: simTimeMs + totalDur,
    payload: {
      cityId: city.id,
      queueItemId: front.queueItemId,
      troopDefId: front.troopDefId,
      quantity: qty
    }
  });

  front.status = isUpgrade ? 'upgrading' : 'training';
  front.jobId = job.jobId;
  front.durationMsPerUnit = durPerUnit;
  front.totalDurationMs = totalDur;
  front.batchModelVersion = 2;
  front.startSimTimeMs = simTimeMs;
  front.dueSimTimeMs = simTimeMs + totalDur;

  return front;
}

// GD09-11 Mandatory Lossless Legacy Partial-Batch Migration (idempotent, both local saves & DB hydration)
// Preserves already-delivered troops untouched (never infers from garrison counts) and converts
// only the unfinished remainder into a single atomic whole-batch entry with one scheduled job.
export function migrateLegacyTroopBatches(state, scheduler) {
  const report = { migratedBatches: 0, prunedCompleted: 0, replacedJobs: 0 };
  if (!state || !state.world || !state.world.cities) return report;
  const simNow = (state.world.clock && typeof state.world.clock.simTimeMs === 'number') ? state.world.clock.simTimeMs : 0;
  const cityIds = Object.keys(state.world.cities);

  for (let ci = 0; ci < cityIds.length; ci++) {
    const city = state.world.cities[cityIds[ci]];
    if (!city || !Array.isArray(city.troopTrainingQueue) || city.troopTrainingQueue.length === 0) continue;

    for (let qi = city.troopTrainingQueue.length - 1; qi >= 0; qi--) {
      const item = city.troopTrainingQueue[qi];
      if (!item || typeof item !== 'object') {
        city.troopTrainingQueue.splice(qi, 1);
        continue;
      }
      if (item.batchModelVersion >= 2) continue;

      const origQty = Math.max(0, Math.floor(Number(item.quantity || 0)));
      const doneQty = Math.max(0, Math.floor(Number(item.completedCount || 0)));
      const remainingQty = Math.max(0, origQty - doneQty);

      // Cancel any obsolete legacy per-unit job
      if (item.jobId && scheduler && typeof scheduler.cancelJob === 'function') {
        const cancelled = scheduler.cancelJob(item.jobId);
        if (cancelled) report.replacedJobs += 1;
      }

      if (remainingQty <= 0) {
        city.troopTrainingQueue.splice(qi, 1);
        report.prunedCompleted += 1;
        continue;
      }

      const isUpgrade = item.jobKind === 'upgrade';
      const unitDur = Math.max(1500, Math.floor(Number(item.durationMsPerUnit || 8000)));
      const isActive = (item.status === 'training' || item.status === 'upgrading');

      item.quantity = remainingQty;
      item.completedCount = 0;
      item.durationMsPerUnit = unitDur;
      item.batchModelVersion = 2;
      if ((!item.costPerUnit || typeof item.costPerUnit !== 'object') && item.totalCost && typeof item.totalCost === 'object' && origQty > 0) {
        const inferred = {};
        const cKeys = Object.keys(item.totalCost);
        for (let ck = 0; ck < cKeys.length; ck++) {
          const val = Number(item.totalCost[cKeys[ck]] || 0);
          if (val > 0) inferred[cKeys[ck]] = Math.floor(val / origQty);
        }
        item.costPerUnit = inferred;
      }
      if (doneQty > 0) {
        item.migratedFromLegacyPartial = true;
        item.legacyDeliveredCount = doneQty;
      }

      if (isActive) {
        const startMs = (typeof item.startSimTimeMs === 'number' && isFinite(item.startSimTimeMs)) ? item.startSimTimeMs : simNow;
        const unitDueMs = (typeof item.dueSimTimeMs === 'number' && isFinite(item.dueSimTimeMs)) ? item.dueSimTimeMs : (startMs + unitDur);
        const batchDueMs = unitDueMs + ((remainingQty - 1) * unitDur);
        const batchTotalDur = Math.max(1500, batchDueMs - startMs);
        item.startSimTimeMs = startMs;
        item.dueSimTimeMs = batchDueMs;
        item.totalDurationMs = batchTotalDur;

        if (scheduler && typeof scheduler.scheduleJob === 'function') {
          const newJob = scheduler.scheduleJob({
            jobId: (isUpgrade ? 'troop_upg_batch_' : 'troop_batch_') + city.id + '_' + String(item.queueItemId || item.troopDefId) + '_mig_' + qi,
            jobType: isUpgrade ? 'TROOP_UPGRADE_BATCH_COMPLETE' : 'TROOP_TRAIN_BATCH_COMPLETE',
            ownerId: city.id,
            startSimTimeMs: startMs,
            dueSimTimeMs: batchDueMs,
            payload: {
              cityId: city.id,
              queueItemId: item.queueItemId,
              troopDefId: item.troopDefId,
              quantity: remainingQty
            }
          });
          item.jobId = newJob.jobId;
        }
      } else {
        item.totalDurationMs = unitDur * remainingQty;
        item.jobId = null;
        item.startSimTimeMs = null;
        item.dueSimTimeMs = null;
      }

      report.migratedBatches += 1;
    }
  }
  return report;
}

export function addBarracksTroopsAtLevel(world, ownerId, cityId, troopDefId, level, count, simTimeMs) {
  const qty = Math.floor(Number(count || 0));
  if (!world || !cityId || !troopDefId || qty <= 0) return null;
  const lvl = Math.max(1, Math.floor(Number(level || 1)));
  if (!Array.isArray(world.troopGroups)) world.troopGroups = [];

  let targetGroup = world.troopGroups.find(function(g) {
    return g &&
      g.ownerPlayerId === ownerId &&
      g.locationType === TROOP_LOCATION_TYPES.BARRACKS &&
      g.locationId === cityId &&
      g.troopDefId === troopDefId &&
      (g.level || 1) === lvl;
  });

  if (targetGroup) {
    targetGroup.count = (targetGroup.count || 0) + qty;
  } else {
    targetGroup = {
      id: 'tg_' + cityId + '_' + troopDefId + '_lv' + lvl + '_' + (simTimeMs || 0) + '_' + Math.floor(Math.random() * 10000),
      ownerPlayerId: ownerId,
      troopDefId: troopDefId,
      count: qty,
      level: lvl,
      xp: 0,
      condition: 100,
      locationType: TROOP_LOCATION_TYPES.BARRACKS,
      locationId: cityId,
      createdAtSimMs: simTimeMs || 0
    };
    world.troopGroups.push(targetGroup);
  }
  return targetGroup;
}

// GD09-11: Atomic Whole-Batch Troop Recruitment Completion (zero intermediate delivery)
export function resolveTroopTrainUnitJob(job, state, scheduler, eventStream) {
  if (!state || !state.world) return;
  const p = job.payload || {};
  const world = state.world;
  const city = (world.cities && world.cities[p.cityId]) || getPrimaryCity(state);
  if (!city || !Array.isArray(city.troopTrainingQueue)) return;

  const idx = city.troopTrainingQueue.findIndex(function(q) {
    return q && q.jobKind !== 'upgrade' && (q.queueItemId === p.queueItemId || q.jobId === job.jobId);
  });
  if (idx === -1) return;

  const item = city.troopTrainingQueue[idx];
  const remainingQty = Math.max(0, Math.floor(Number(item.quantity || 0)) - Math.floor(Number(item.completedCount || 0)));
  // Idempotency guard: prevent duplicate completion if job is replayed
  if (remainingQty <= 0) return;
  if (item.jobId && job.jobId && item.jobId !== job.jobId) return;

  const troopDef = getTroopDefinition(item.troopDefId);
  if (!troopDef) {
    city.troopTrainingQueue.splice(idx, 1);
    activateNextCityTroopQueueItem(city, state, scheduler);
    return;
  }

  // Continuous facility eligibility guard
  const missingPrereqs = getMissingTroopPrerequisites(city, troopDef);
  if (Array.isArray(missingPrereqs) && missingPrereqs.length > 0) {
    item.status = 'blocked';
    item.jobId = null;
    item.blockedReason = 'Missing required military facility in ' + city.name;
    return;
  }

  const targetLevel = Math.max(1, Math.floor(item.level || 1));
  const ownerId = getCityOwnerPlayerId(city, state) || getCanonicalPlayerId(state);
  const targetGroup = addBarracksTroopsAtLevel(world, ownerId, city.id, troopDef.id, targetLevel, remainingQty, job.dueSimTimeMs);

  item.completedCount = item.quantity;
  if (!world.stats) world.stats = {};
  world.stats.troopsTrained = (world.stats.troopsTrained || 0) + remainingQty;

  if (eventStream) {
    eventStream.publish(STREAM_TOPICS.TROOP_TRAINED, {
      cityId: city.id,
      queueItemId: item.queueItemId,
      troopGroupId: targetGroup ? targetGroup.id : null,
      troopDefId: troopDef.id,
      troopName: troopDef.name,
      level: targetLevel,
      completedCount: item.quantity,
      quantity: item.quantity,
      groupCount: targetGroup ? targetGroup.count : remainingQty
    }, job.dueSimTimeMs);
  }

  city.troopTrainingQueue.splice(idx, 1);
  activateNextCityTroopQueueItem(city, state, scheduler);

  state._dirty = true;
  if (!state._inOfflineCatchUp) saveWargameState(state, scheduler);
  evaluateTaskDAG(state, eventStream);
}

export function resolveTroopTrainBatchJob(job, state, scheduler, eventStream) {
  return resolveTroopTrainUnitJob(job, state, scheduler, eventStream);
}

// GD09-11: Atomic Whole-Batch Troop Upgrade Completion (zero intermediate delivery)
export function resolveTroopUpgradeUnitJob(job, state, scheduler, eventStream) {
  if (!state || !state.world) return;
  const p = job.payload || {};
  const world = state.world;
  const city = (world.cities && world.cities[p.cityId]) || getPrimaryCity(state);
  if (!city || !Array.isArray(city.troopTrainingQueue)) return;

  const idx = city.troopTrainingQueue.findIndex(function(q) {
    return q && q.jobKind === 'upgrade' && (q.queueItemId === p.queueItemId || q.jobId === job.jobId);
  });
  if (idx === -1) return;

  const item = city.troopTrainingQueue[idx];
  const remainingQty = Math.max(0, Math.floor(Number(item.quantity || 0)) - Math.floor(Number(item.completedCount || 0)));
  // Idempotency guard: prevent duplicate troop creation if job fires more than once
  if (remainingQty <= 0) return;
  if (item.jobId && job.jobId && item.jobId !== job.jobId) return;

  const troopDef = getTroopDefinition(item.troopDefId);
  if (!troopDef) {
    city.troopTrainingQueue.splice(idx, 1);
    activateNextCityTroopQueueItem(city, state, scheduler);
    return;
  }

  // Continuous facility eligibility guard
  const missingPrereqs = getMissingTroopPrerequisites(city, troopDef);
  if (Array.isArray(missingPrereqs) && missingPrereqs.length > 0) {
    item.status = 'blocked';
    item.jobId = null;
    item.blockedReason = 'Missing required military facility in ' + city.name;
    return;
  }

  const fromLevel = Math.max(1, Math.floor(item.fromLevel || 1));
  const toLevel = Math.max(fromLevel + 1, Math.floor(item.toLevel || (fromLevel + 1)));
  const ownerId = getCityOwnerPlayerId(city, state) || getCanonicalPlayerId(state);
  const targetGroup = addBarracksTroopsAtLevel(world, ownerId, city.id, troopDef.id, toLevel, remainingQty, job.dueSimTimeMs);

  item.completedCount = item.quantity;

  if (eventStream) {
    eventStream.publish(STREAM_TOPICS.TROOP_UPGRADE_COMPLETED, {
      cityId: city.id,
      queueItemId: item.queueItemId,
      troopGroupId: targetGroup ? targetGroup.id : null,
      troopDefId: troopDef.id,
      troopName: troopDef.name,
      fromLevel: fromLevel,
      toLevel: toLevel,
      completedCount: item.quantity,
      quantity: item.quantity,
      groupCount: targetGroup ? targetGroup.count : remainingQty
    }, job.dueSimTimeMs);
  }

  city.troopTrainingQueue.splice(idx, 1);
  activateNextCityTroopQueueItem(city, state, scheduler);

  state._dirty = true;
  if (!state._inOfflineCatchUp) saveWargameState(state, scheduler);
  evaluateTaskDAG(state, eventStream);
}

export function resolveTroopUpgradeBatchJob(job, state, scheduler, eventStream) {
  return resolveTroopUpgradeUnitJob(job, state, scheduler, eventStream);
}

// ---------------------------------------------------------------------------
// Field Army Objective, Return & Idempotent Barracks Reintegration (Task 05B-1)
// ---------------------------------------------------------------------------
export function reintegrateArmyIntoBarracks(army, state, simTimeMs, eventStream) {
  if (!army || !state || !state.world) return { ok: false, skipped: true };
  // Strict idempotency guard: already reintegrated or retired armies are a safe no-op
  if (army.reintegrated || !army.alive) {
    return { ok: false, skipped: true, reason: 'already_reintegrated' };
  }

  const world = state.world;
  const homeCity = (world.cities && army.homeCityId) ? world.cities[army.homeCityId] : null;
  if (!homeCity) {
    // Safe recovery policy: if home city is missing/invalid, halt army safely & preserve troops (never delete or reassign arbitrarily)
    army.status = 'idle';
    army.marchPlan = null;
    if (army.objective) {
      army.objective.status = ARMY_OBJECTIVE_STATUS.FAILED;
      army.objective.jobId = null;
      army.objective.failureReason = 'home_city_unavailable';
    }
    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.ARMY_OBJECTIVE_FAILED, {
        armyId: army.id,
        armyName: army.shortName || army.name,
        objectiveType: army.objective ? army.objective.type : ARMY_OBJECTIVE_TYPES.RETURN_HOME,
        reason: 'Home city unavailable; army halted to preserve troops'
      }, simTimeMs);
    }
    return { ok: false, reason: 'home_city_unavailable' };
  }

  const armyGroups = getArmyTroopGroups(world, army.id);
  let totalReturned = 0;
  for (let i = 0; i < armyGroups.length; i++) {
    const g = armyGroups[i];
    const ownerId = g.ownerPlayerId || army.ownerPlayerId || getCanonicalPlayerId(state);
    addBarracksTroopsAtLevel(world, ownerId, homeCity.id, g.troopDefId, g.level || 1, g.count || 0, simTimeMs);
    totalReturned += (g.count || 0);
  }
  // Remove army-located group records now that troops have been transferred to Barracks
  if (Array.isArray(world.troopGroups)) {
    world.troopGroups = world.troopGroups.filter(function(g) {
      return !(g && g.locationType === TROOP_LOCATION_TYPES.ARMY && g.locationId === army.id);
    });
  }

  if (army.cargo) {
    depositUnitCargoAtCity(army, homeCity, state, simTimeMs, eventStream);
  }

  army.reintegrated = true;
  army.alive = false;
  army.status = 'retired';
  army.marchPlan = null;
  if (army.objective) {
    army.objective.status = ARMY_OBJECTIVE_STATUS.COMPLETED;
    army.objective.jobId = null;
  }

  const ow = world.overworld;
  if (ow && ow.selectedUnitId === army.id) {
    const nextAlive = (ow.units || []).find(function(u) { return u && u.alive && u.id !== army.id; });
    ow.selectedUnitId = nextAlive ? nextAlive.id : null;
  }

  if (eventStream) {
    eventStream.publish(STREAM_TOPICS.ARMY_REINTEGRATED, {
      armyId: army.id,
      armyName: army.shortName || army.name,
      homeCityId: homeCity.id,
      homeCityName: homeCity.name,
      troopsReturned: totalReturned
    }, simTimeMs);
  }

  return { ok: true, homeCityId: homeCity.id, troopsReturned: totalReturned };
}

export function startArmyReturnHome(army, state, scheduler, simTimeMs, eventStream) {
  if (!army || !army.alive || army.reintegrated || !state || !state.world) {
    return { ok: false, reason: 'invalid_army' };
  }
  const world = state.world;
  const ow = world.overworld;
  const homeCity = (world.cities && army.homeCityId) ? world.cities[army.homeCityId] : null;
  if (!homeCity) {
    army.status = 'idle';
    army.marchPlan = null;
    if (army.objective) {
      army.objective.status = ARMY_OBJECTIVE_STATUS.FAILED;
      army.objective.jobId = null;
      army.objective.failureReason = 'home_city_unavailable';
    }
    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.ARMY_OBJECTIVE_FAILED, {
        armyId: army.id,
        armyName: army.shortName || army.name,
        objectiveType: ARMY_OBJECTIVE_TYPES.RETURN_HOME,
        reason: 'Home city unavailable; army halted to preserve troops'
      }, simTimeMs);
    }
    return { ok: false, reason: 'home_city_unavailable' };
  }

  // Cancel any active march or objective job before starting return
  if (army.marchPlan && army.marchPlan.activeJobId && scheduler) {
    scheduler.cancelJob(army.marchPlan.activeJobId);
  }
  if (army.objective && army.objective.jobId && scheduler) {
    scheduler.cancelJob(army.objective.jobId);
  }

  army.objective = {
    id: 'obj_ret_' + army.id + '_' + simTimeMs,
    type: ARMY_OBJECTIVE_TYPES.RETURN_HOME,
    status: ARMY_OBJECTIVE_STATUS.ACCEPTED,
    targetX: homeCity.x,
    targetY: homeCity.y,
    jobId: null,
    startSimTimeMs: simTimeMs,
    dueSimTimeMs: null
  };

  if (army.x === homeCity.x && army.y === homeCity.y) {
    army.objective.status = ARMY_OBJECTIVE_STATUS.ARRIVED;
    return reintegrateArmyIntoBarracks(army, state, simTimeMs, eventStream);
  }

  const path = findOverworldPath(ow, army.x, army.y, homeCity.x, homeCity.y);
  if (!path || path.length === 0) {
    army.status = 'idle';
    army.marchPlan = null;
    army.objective.status = ARMY_OBJECTIVE_STATUS.FAILED;
    army.objective.failureReason = 'return_path_unreachable';
    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.ARMY_OBJECTIVE_FAILED, {
        armyId: army.id,
        armyName: army.shortName || army.name,
        objectiveType: ARMY_OBJECTIVE_TYPES.RETURN_HOME,
        reason: 'Return path to home city is unreachable'
      }, simTimeMs);
    }
    return { ok: false, reason: 'return_path_unreachable' };
  }

  const totalMs = path.reduce(function(sum, st) { return sum + (st.stepDurationMs || 3000); }, 0);
  army.objective.status = ARMY_OBJECTIVE_STATUS.TRAVELING;
  army.marchPlan = {
    intent: 'return_home',
    targetCityId: homeCity.id,
    targetX: homeCity.x,
    targetY: homeCity.y,
    remainingPath: path,
    totalDurationMs: totalMs,
    activeJobId: null,
    stepStartSimTimeMs: simTimeMs,
    stepDueSimTimeMs: simTimeMs,
    fromX: army.x,
    fromY: army.y,
    toX: path[0].x,
    toY: path[0].y
  };

  scheduleNextMarchStep(army, state, scheduler);

  if (eventStream) {
    eventStream.publish(STREAM_TOPICS.ARMY_RETURNING, {
      armyId: army.id,
      armyName: army.shortName || army.name,
      homeCityId: homeCity.id,
      homeCityName: homeCity.name,
      stepsCount: path.length
    }, simTimeMs);
  }

  return { ok: true, stepsCount: path.length };
}

export function applyArmyCombatCasualties(world, armyId, allocations) {
  if (!world || !Array.isArray(world.troopGroups) || !Array.isArray(allocations)) return 0;
  const lossByGroupId = {};
  for (let i = 0; i < allocations.length; i++) {
    const al = allocations[i];
    if (al && al.groupId && al.lost > 0) {
      lossByGroupId[al.groupId] = al.lost;
    }
  }
  let applied = 0;
  const remaining = [];
  for (let i = 0; i < world.troopGroups.length; i++) {
    const g = world.troopGroups[i];
    if (!g) continue;
    if (g.locationType === TROOP_LOCATION_TYPES.ARMY && g.locationId === armyId && lossByGroupId[g.id]) {
      const deduct = Math.min(g.count || 0, lossByGroupId[g.id]);
      g.count = Math.max(0, (g.count || 0) - deduct);
      applied += deduct;
      if (g.count > 0) remaining.push(g);
    } else {
      remaining.push(g);
    }
  }
  world.troopGroups = remaining;
  return applied;
}

// Competing-army lifecycle cleanup (Task 05B-2):
// When one army clears a military target, any other active army still marching toward or engaged
// with that same target cleanly cancels its stale march/objective job, marks the objective failed
// without duplicate combat, and honors its return policy (or idles safely if stayDeployed).
export function cleanupCompetingArmiesForClearedTarget(targetId, winningArmyId, state, scheduler, simTimeMs, eventStream) {
  if (!targetId || !state || !state.world || !state.world.overworld) return 0;
  const ow = state.world.overworld;
  const units = Array.isArray(ow.units) ? ow.units : [];
  let cleaned = 0;

  for (let i = 0; i < units.length; i++) {
    const other = units[i];
    if (!other || !other.alive || other.reintegrated || other.unitType !== 'army') continue;
    if (winningArmyId && other.id === winningArmyId) continue;
    if (!other.objective || other.objective.type !== ARMY_OBJECTIVE_TYPES.ENGAGE_TARGET) continue;
    if (other.objective.targetId !== targetId) continue;
    if (other.objective.status === ARMY_OBJECTIVE_STATUS.COMPLETED || other.objective.status === ARMY_OBJECTIVE_STATUS.FAILED) continue;

    if (other.marchPlan && other.marchPlan.activeJobId && scheduler) {
      scheduler.cancelJob(other.marchPlan.activeJobId);
    }
    if (other.objective.jobId && scheduler) {
      scheduler.cancelJob(other.objective.jobId);
    }

    other.marchPlan = null;
    other.status = 'idle';
    other.objective.status = ARMY_OBJECTIVE_STATUS.FAILED;
    other.objective.jobId = null;
    other.objective.failureReason = 'target_already_cleared';
    cleaned++;

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.ARMY_OBJECTIVE_FAILED, {
        armyId: other.id,
        armyName: other.shortName || other.name,
        objectiveType: ARMY_OBJECTIVE_TYPES.ENGAGE_TARGET,
        targetId: targetId,
        reason: 'Military target was already cleared by another army'
      }, simTimeMs);
    }

    if (!other.stayDeployed) {
      startArmyReturnHome(other, state, scheduler, simTimeMs, eventStream);
    }
  }
  return cleaned;
}

export function handleArmyArrival(army, state, scheduler, simTimeMs, eventStream) {
  if (!army || !army.alive || army.reintegrated) return;
  if (!army.objective) {
    army.status = 'idle';
    return;
  }

  army.objective.status = ARMY_OBJECTIVE_STATUS.ARRIVED;

  if (army.objective.type === ARMY_OBJECTIVE_TYPES.RETURN_HOME) {
    reintegrateArmyIntoBarracks(army, state, simTimeMs, eventStream);
    return;
  }

  if (army.objective.type === ARMY_OBJECTIVE_TYPES.ENGAGE_TARGET) {
    const ow = state && state.world && state.world.overworld;
    const target = getMilitaryTargetById(ow, army.objective.targetId);
    if (!target || target.status === MILITARY_TARGET_STATUS.CLEARED) {
      army.status = 'idle';
      army.objective.status = ARMY_OBJECTIVE_STATUS.FAILED;
      army.objective.jobId = null;
      army.objective.failureReason = 'target_already_cleared';
      if (eventStream) {
        eventStream.publish(STREAM_TOPICS.ARMY_OBJECTIVE_FAILED, {
          armyId: army.id,
          armyName: army.shortName || army.name,
          objectiveType: ARMY_OBJECTIVE_TYPES.ENGAGE_TARGET,
          targetId: army.objective.targetId || null,
          reason: 'Military target is already cleared'
        }, simTimeMs);
      }
      if (!army.stayDeployed) {
        startArmyReturnHome(army, state, scheduler, simTimeMs, eventStream);
      }
      return;
    }

    const roundDur = Math.max(250, ARMY_COMBAT_ROUND_DURATION_MS || ARMY_COMBAT_DURATION_MS || 3000);
    const battle = createMilitaryBattleState(state.world, army, target, simTimeMs, roundDur);
    const job = scheduler ? scheduler.scheduleJob({
      jobId: 'army_cbt_' + army.id + '_r1_' + simTimeMs + '_' + Math.floor(Math.random() * 10000),
      jobType: 'ARMY_OBJECTIVE_COMPLETE',
      ownerId: army.id,
      startSimTimeMs: simTimeMs,
      dueSimTimeMs: simTimeMs + roundDur,
      payload: {
        armyId: army.id,
        objectiveId: army.objective.id,
        objectiveType: army.objective.type,
        targetId: target.id,
        battleId: battle.battleId,
        expectedRound: 1
      }
    }) : null;

    army.status = 'objective_in_progress';
    army.objective.status = ARMY_OBJECTIVE_STATUS.IN_PROGRESS;
    army.objective.jobId = job ? job.jobId : null;
    army.objective.startSimTimeMs = simTimeMs;
    army.objective.dueSimTimeMs = simTimeMs + roundDur;
    army.objective.battle = battle;

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.ARMY_COMBAT_STARTED, {
        battleId: battle.battleId,
        armyId: army.id,
        armyName: army.shortName || army.name,
        targetId: target.id,
        targetName: target.name,
        enemyPower: target.enemyPower,
        friendlyPower: battle.initialStrengths.friendlyPower,
        friendlyTroops: battle.initialStrengths.friendlyTroops,
        plannedRounds: battle.plannedRounds,
        roundDurationMs: roundDur,
        x: target.x,
        y: target.y,
        durationMs: roundDur
      }, simTimeMs);
    }
    return;
  }

  if (army.objective.type === ARMY_OBJECTIVE_TYPES.PATROL_HEX) {
    const patrolDur = Math.max(250, ARMY_PATROL_DURATION_MS || 3000);
    const job = scheduler ? scheduler.scheduleJob({
      jobId: 'army_obj_' + army.id + '_' + simTimeMs + '_' + Math.floor(Math.random() * 10000),
      jobType: 'ARMY_OBJECTIVE_COMPLETE',
      ownerId: army.id,
      startSimTimeMs: simTimeMs,
      dueSimTimeMs: simTimeMs + patrolDur,
      payload: {
        armyId: army.id,
        objectiveId: army.objective.id,
        objectiveType: army.objective.type
      }
    }) : null;

    army.status = 'objective_in_progress';
    army.objective.status = ARMY_OBJECTIVE_STATUS.IN_PROGRESS;
    army.objective.jobId = job ? job.jobId : null;
    army.objective.startSimTimeMs = simTimeMs;
    army.objective.dueSimTimeMs = simTimeMs + patrolDur;

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.ARMY_OBJECTIVE_STARTED, {
        armyId: army.id,
        armyName: army.shortName || army.name,
        objectiveType: army.objective.type,
        x: army.x,
        y: army.y,
        durationMs: patrolDur
      }, simTimeMs);
    }
    return;
  }

  // Fallback for unrecognized objective types: fail cleanly without auto-returning
  army.status = 'idle';
  army.objective.status = ARMY_OBJECTIVE_STATUS.FAILED;
  army.objective.jobId = null;
}

export function resolveArmyObjectiveCompleteJob(job, state, scheduler, eventStream) {
  if (!state || !state.world || !state.world.overworld) return;
  const p = job.payload || {};
  const ow = state.world.overworld;
  const army = (ow.units || []).find(function(u) {
    return u && u.alive && u.unitType === 'army' && u.id === p.armyId;
  });
  if (!army || army.reintegrated || !army.objective) return;
  // Strict idempotency guard: only complete matching in-progress objective job
  if (army.status !== 'objective_in_progress' || army.objective.status !== ARMY_OBJECTIVE_STATUS.IN_PROGRESS) return;
  if (army.objective.jobId && job.jobId && army.objective.jobId !== job.jobId) return;

  if (army.objective.type === ARMY_OBJECTIVE_TYPES.ENGAGE_TARGET) {
    const targetId = army.objective.targetId || p.targetId || null;
    const target = getMilitaryTargetById(ow, targetId);
    if (!target || target.status === MILITARY_TARGET_STATUS.CLEARED) {
      army.objective.status = ARMY_OBJECTIVE_STATUS.FAILED;
      army.objective.jobId = null;
      army.objective.failureReason = 'target_already_cleared';
      army.status = 'idle';
      if (eventStream) {
        eventStream.publish(STREAM_TOPICS.ARMY_OBJECTIVE_FAILED, {
          armyId: army.id,
          armyName: army.shortName || army.name,
          objectiveType: ARMY_OBJECTIVE_TYPES.ENGAGE_TARGET,
          targetId: targetId,
          reason: 'Military target was already cleared'
        }, job.dueSimTimeMs);
      }
      if (!army.stayDeployed) {
        startArmyReturnHome(army, state, scheduler, job.dueSimTimeMs, eventStream);
      }
      state._dirty = true;
      saveWargameState(state, scheduler);
      evaluateTaskDAG(state, eventStream);
      return;
    }

    // Backfill battle state if resuming a pre-CB01 mid-combat save
    if (!army.objective.battle) {
      army.objective.battle = createMilitaryBattleState(
        state.world,
        army,
        target,
        army.objective.startSimTimeMs || job.dueSimTimeMs,
        ARMY_COMBAT_ROUND_DURATION_MS
      );
    }
    const battle = army.objective.battle;

    // Strict per-round idempotency guard: never apply the same round twice
    if (typeof p.expectedRound === 'number' && p.expectedRound !== (battle.currentRound || 0) + 1) {
      return;
    }

    const step = computeNextBattleRoundStep(state.world, army.id, battle, job.dueSimTimeMs);
    if (step.skipped) return;

    // Apply this round's casualties directly to authoritative world.troopGroups[]
    if (step.friendlyLosses > 0) {
      applyArmyCombatCasualties(state.world, army.id, step.allocations);
    }

    const updatedFriendlyPower = computeArmyCombatPower(state.world, army.id);
    battle.currentRound = step.round;
    battle.friendlyTotalLosses = (battle.friendlyTotalLosses || 0) + step.friendlyLosses;
    battle.enemyTotalLosses = (battle.enemyTotalLosses || 0) + step.enemyPowerLost;
    battle.plannedFriendlyLossesRemaining = Math.max(0, (battle.plannedFriendlyLossesRemaining || 0) - step.friendlyLosses);
    battle.plannedEnemyLossesRemaining = Math.max(0, (battle.plannedEnemyLossesRemaining || 0) - step.enemyPowerLost);
    battle.finalStrengths = {
      friendlyTroops: step.friendlyTroopsAfter,
      friendlyPower: updatedFriendlyPower,
      enemyPower: step.enemyPowerAfter
    };

    const roundEntry = {
      round: step.round,
      simTimeMs: job.dueSimTimeMs,
      friendlyLosses: step.friendlyLosses,
      enemyPowerLost: step.enemyPowerLost,
      friendlyTroopsAfter: step.friendlyTroopsAfter,
      friendlyPowerAfter: updatedFriendlyPower,
      enemyPowerAfter: step.enemyPowerAfter,
      casualtyEvents: step.casualtyEvents
    };
    if (!Array.isArray(battle.rounds)) battle.rounds = [];
    battle.rounds.push(roundEntry);
    if (!Array.isArray(battle.casualtyEvents)) battle.casualtyEvents = [];
    for (let ci = 0; ci < step.casualtyEvents.length; ci++) {
      battle.casualtyEvents.push(step.casualtyEvents[ci]);
    }

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.ARMY_COMBAT_ROUND_RESOLVED, {
        battleId: battle.battleId,
        armyId: army.id,
        armyName: army.shortName || army.name,
        targetId: target.id,
        targetName: target.name,
        x: target.x,
        y: target.y,
        round: step.round,
        plannedRounds: battle.plannedRounds,
        friendlyLosses: step.friendlyLosses,
        enemyPowerLost: step.enemyPowerLost,
        friendlyTroopsAfter: step.friendlyTroopsAfter,
        enemyPowerAfter: step.enemyPowerAfter,
        terminal: step.terminal
      }, job.dueSimTimeMs);
    }

    // If battle has not reached a terminal condition, schedule the next discrete round
    if (!step.terminal) {
      const nextRound = battle.currentRound + 1;
      const nextDur = Math.max(250, battle.roundDurationMs || ARMY_COMBAT_ROUND_DURATION_MS || 3000);
      const nextJob = scheduler ? scheduler.scheduleJob({
        jobId: 'army_cbt_' + army.id + '_r' + nextRound + '_' + job.dueSimTimeMs + '_' + Math.floor(Math.random() * 10000),
        jobType: 'ARMY_OBJECTIVE_COMPLETE',
        ownerId: army.id,
        startSimTimeMs: job.dueSimTimeMs,
        dueSimTimeMs: job.dueSimTimeMs + nextDur,
        payload: {
          armyId: army.id,
          objectiveId: army.objective.id,
          objectiveType: army.objective.type,
          targetId: target.id,
          battleId: battle.battleId,
          expectedRound: nextRound
        }
      }) : null;
      army.objective.jobId = nextJob ? nextJob.jobId : null;
      army.objective.startSimTimeMs = job.dueSimTimeMs;
      army.objective.dueSimTimeMs = job.dueSimTimeMs + nextDur;
      state._dirty = true;
      saveWargameState(state, scheduler);
      return;
    }

    // Terminal round reached: finalize battle record & preserve for future reporting (CB-05)
    const isVictory = step.outcome === 'victory';
    battle.endedAtSimMs = job.dueSimTimeMs;
    battle.outcome = step.outcome;
    battle.roundCount = battle.currentRound;
    const unlockedLabels = isVictory && Array.isArray(target.blocksAccess)
      ? target.blocksAccess.map(function(b) { return b.label || b.targetRef; })
      : [];
    battle.rewards = { unlockedLabels: unlockedLabels };

    if (!Array.isArray(state.world.battleHistory)) state.world.battleHistory = [];
    state.world.battleHistory.push({
      battleId: battle.battleId,
      participants: battle.participants,
      location: battle.location,
      targetId: battle.targetId,
      targetName: battle.targetName,
      startedAtSimMs: battle.startedAtSimMs,
      endedAtSimMs: battle.endedAtSimMs,
      roundCount: battle.roundCount,
      rounds: battle.rounds.slice(),
      casualtyEvents: battle.casualtyEvents.slice(),
      initialStrengths: battle.initialStrengths,
      finalStrengths: battle.finalStrengths,
      friendlyTotalLosses: battle.friendlyTotalLosses,
      enemyTotalLosses: battle.enemyTotalLosses,
      outcome: battle.outcome,
      rewards: battle.rewards
    });
    if (state.world.battleHistory.length > 50) {
      state.world.battleHistory.shift();
    }

    const report = {
      battleId: battle.battleId,
      simTimeMs: job.dueSimTimeMs,
      armyId: army.id,
      armyName: army.shortName || army.name,
      targetId: target.id,
      targetName: target.name,
      x: target.x,
      y: target.y,
      roundCount: battle.roundCount,
      victory: isVictory,
      outcome: battle.outcome,
      armyPower: battle.initialStrengths.friendlyPower,
      enemyPower: battle.initialStrengths.enemyPower,
      initialTroops: battle.initialStrengths.friendlyTroops,
      totalLosses: battle.friendlyTotalLosses,
      survivingTroops: battle.finalStrengths.friendlyTroops,
      survivingPower: battle.finalStrengths.friendlyPower,
      enemyInitialPower: battle.initialStrengths.enemyPower,
      enemySurvivingPower: battle.finalStrengths.enemyPower,
      enemyLosses: battle.enemyTotalLosses,
      unlockedLabels: unlockedLabels
    };
    army.lastCombatResult = report;
    state.world.lastMilitaryCombatReport = report;
    army.objective.jobId = null;
    army.status = 'idle';

    if (isVictory) {
      target.status = MILITARY_TARGET_STATUS.CLEARED;
      target.clearedAtSimMs = job.dueSimTimeMs;
      target.clearedByArmyId = army.id;
      army.objective.status = ARMY_OBJECTIVE_STATUS.COMPLETED;

      revealOverworldVision(ow, army.x, army.y, army.visionRadius || 4, { simTimeMs: job.dueSimTimeMs, eventStream: eventStream });

      if (eventStream) {
        eventStream.publish(STREAM_TOPICS.ARMY_COMBAT_RESOLVED, report, job.dueSimTimeMs);
        eventStream.publish(STREAM_TOPICS.MILITARY_TARGET_CLEARED, {
          targetId: target.id,
          targetName: target.name,
          armyId: army.id,
          armyName: army.shortName || army.name,
          unlockedLabels: unlockedLabels,
          x: target.x,
          y: target.y
        }, job.dueSimTimeMs);
      }

      // Clean up any other competing armies still marching to or targeting this now-cleared target
      cleanupCompetingArmiesForClearedTarget(target.id, army.id, state, scheduler, job.dueSimTimeMs, eventStream);

      if (!army.stayDeployed) {
        startArmyReturnHome(army, state, scheduler, job.dueSimTimeMs, eventStream);
      }
    } else {
      army.objective.status = ARMY_OBJECTIVE_STATUS.FAILED;
      army.objective.failureReason = 'combat_defeat';

      if (eventStream) {
        eventStream.publish(STREAM_TOPICS.ARMY_COMBAT_RESOLVED, report, job.dueSimTimeMs);
      }

      // Safe defeat lifecycle: survivors always retreat back to Home City Barracks for reintegration & retry
      startArmyReturnHome(army, state, scheduler, job.dueSimTimeMs, eventStream);
    }

    state._dirty = true;
    saveWargameState(state, scheduler);
    evaluateTaskDAG(state, eventStream);
    return;
  }

  army.objective.status = ARMY_OBJECTIVE_STATUS.COMPLETED;
  army.objective.jobId = null;
  army.status = 'idle';

  revealOverworldVision(ow, army.x, army.y, army.visionRadius || 4, { simTimeMs: job.dueSimTimeMs, eventStream: eventStream });

  if (eventStream) {
    eventStream.publish(STREAM_TOPICS.ARMY_OBJECTIVE_COMPLETED, {
      armyId: army.id,
      armyName: army.shortName || army.name,
      objectiveType: army.objective.type,
      x: army.x,
      y: army.y,
      stayDeployed: Boolean(army.stayDeployed)
    }, job.dueSimTimeMs);
  }

  // Return policy evaluated ONLY on successful objective completion
  if (!army.stayDeployed) {
    startArmyReturnHome(army, state, scheduler, job.dueSimTimeMs, eventStream);
  }

  state._dirty = true;
  if (!state._inOfflineCatchUp) saveWargameState(state, scheduler);
  evaluateTaskDAG(state, eventStream);
}

export function computeCityEconomyRates(state, city) {
  if (!city) {
    return {
      maxPop: 10,
      hourlyRates: { wood: 0, stone: 0, food: 0, gold: 0, water: 0, ore: 0 },
      hourlySustenance: { food: 5, water: 5 },
      passiveEnabled: true
    };
  }
  let maxPop = 10;
  let foundHutPlot = false;
  if (Array.isArray(city.plots)) {
    for (let p = 0; p < city.plots.length; p++) {
      const pl = city.plots[p];
      if (pl && pl.buildingId === 'hut' && (pl.level || 0) > 0 && !pl.demolishing) {
        foundHutPlot = true;
        maxPop += computeBuildingHousingContribution('hut', pl.level || 1);
      }
    }
  }
  if (!foundHutPlot && city.buildings && (city.buildings.hut || 0) > 0) {
    maxPop += computeBuildingHousingContribution('hut', city.buildings.hut);
  }

  const passiveEnabledRes = state ? resolveScopedSetting(state, 'city_passive_production_enabled', buildCityScopePath(state, city)) : null;
  const passiveEnabled = passiveEnabledRes && passiveEnabledRes.ok ? (passiveEnabledRes.value !== false) : true;
  const baseSubHr = LEGACY_TICK_TO_HOURLY_FACTOR || 5;
  const hourlyRates = passiveEnabled
    ? { wood: baseSubHr, stone: baseSubHr, food: baseSubHr, gold: baseSubHr, water: baseSubHr, ore: 0 }
    : { wood: 0, stone: 0, food: 0, gold: 0, water: 0, ore: 0 };

  const seenPlotProdTypes = {};
  if (passiveEnabled && Array.isArray(city.plots) && city.plots.length > 0) {
    for (let p = 0; p < city.plots.length; p++) {
      const plot = city.plots[p];
      if (!plot) continue;
      const bId = plot.buildingId;
      const lvl = plot.level || 0;
      if (!bId || lvl <= 0 || plot.demolishing || plot.relocating) continue;
      seenPlotProdTypes[bId] = true;
      if (bId === 'meeting_hall') continue;

      const prodHr = computeBuildingHourlyProduction(bId, lvl);
      const prodKeys = Object.keys(prodHr);
      if (prodKeys.length === 0) continue;

      let windmillCount = 0;
      const px = plot.x !== undefined ? plot.x : (plot.plotIndex % 8);
      const py = plot.y !== undefined ? plot.y : Math.floor(plot.plotIndex / 8);
      const neighbors = [
        { x: px + 1, y: py },
        { x: px - 1, y: py },
        { x: px, y: py + 1 },
        { x: px, y: py - 1 }
      ];
      for (let n = 0; n < neighbors.length; n++) {
        const nb = neighbors[n];
        if (nb.x >= 0 && nb.x < 8 && nb.y >= 0 && nb.y < 8) {
          const nPlot = city.plots[nb.y * 8 + nb.x];
          if (nPlot && nPlot.buildingId === 'windmill' && (nPlot.level || 0) > 0 && !nPlot.demolishing && !nPlot.relocating) {
            windmillCount++;
          }
        }
      }

      const mult = 1.0 + (windmillCount * (WINDMILL_ADJACENCY_BONUS || 0.20));
      for (let pk = 0; pk < prodKeys.length; pk++) {
        const rk = prodKeys[pk];
        hourlyRates[rk] = (hourlyRates[rk] || 0) + ((prodHr[rk] || 0) * mult);
      }
    }
  }
  if (passiveEnabled && city.buildings) {
    const bKeys = Object.keys(city.buildings);
    for (let k = 0; k < bKeys.length; k++) {
      const bId = bKeys[k];
      if (bId === 'meeting_hall' || seenPlotProdTypes[bId]) continue;
      const lvl = city.buildings[bId] || 0;
      if (lvl <= 0) continue;
      const prodHr = computeBuildingHourlyProduction(bId, lvl);
      const prodKeys = Object.keys(prodHr);
      for (let pk = 0; pk < prodKeys.length; pk++) {
        const rk = prodKeys[pk];
        hourlyRates[rk] = (hourlyRates[rk] || 0) + (prodHr[rk] || 0);
      }
    }
  }

  const curPop = (city.population && typeof city.population.current === 'number') ? city.population.current : 5;
  const popUnits = Math.max(1, Math.ceil(curPop / 5));
  const sustHr = popUnits * (LEGACY_TICK_TO_HOURLY_FACTOR || 5);

  return {
    maxPop: maxPop,
    hourlyRates: hourlyRates,
    hourlySustenance: { food: sustHr, water: sustHr },
    passiveEnabled: passiveEnabled
  };
}

export function processResourceProductionTick(state, eventStream, scheduler = null) {
  if (!state || !state.world || !state.world.cities) return;
  const cityIds = Object.keys(state.world.cities);
  if (cityIds.length === 0) return;
  let popChanged = false;
  const tickHours = (RESOURCE_PRODUCTION_INTERVAL_MS || 5000) / 3600000;

  for (let i = 0; i < cityIds.length; i++) {
    const city = state.world.cities[cityIds[i]];
    if (!city || !city.stockpile) continue;

    // 1. Recompute population capacity from Meeting Hall (base 10) and operational Huts (round(5 * 2^(L-1)))
    if (!city.population) {
      city.population = { current: 5, max: 10, growthProgress: 0, starving: false, starveTicks: 0 };
    }
    let maxPop = 10;
    let foundHutPlot = false;
    if (Array.isArray(city.plots)) {
      for (let p = 0; p < city.plots.length; p++) {
        const pl = city.plots[p];
        if (pl && pl.buildingId === 'hut' && (pl.level || 0) > 0 && !pl.demolishing) {
          foundHutPlot = true;
          maxPop += computeBuildingHousingContribution('hut', pl.level || 1);
        }
      }
    }
    if (!foundHutPlot && city.buildings && (city.buildings.hut || 0) > 0) {
      maxPop += computeBuildingHousingContribution('hut', city.buildings.hut);
    }
    city.population.max = maxPop;
    if (typeof city.population.current !== 'number') {
      city.population.current = 5;
    }

    // 2. Hourly production reconciled to simulation clock (MC-D1.3 WP-A):
    //    Basic producers yield 30 * 1.32^(L-1) units/hr; civic subsistence yields 5 units/hr baseline.
    const passiveEnabledRes = resolveScopedSetting(state, 'city_passive_production_enabled', buildCityScopePath(state, city));
    const passiveEnabled = passiveEnabledRes && passiveEnabledRes.ok ? (passiveEnabledRes.value !== false) : true;
    const baseSubHr = LEGACY_TICK_TO_HOURLY_FACTOR || 5;
    const hourlyRates = passiveEnabled
      ? { wood: baseSubHr, stone: baseSubHr, food: baseSubHr, gold: baseSubHr, water: baseSubHr, ore: 0 }
      : { wood: 0, stone: 0, food: 0, gold: 0, water: 0, ore: 0 };

    const seenPlotProdTypes = {};
    if (passiveEnabled && Array.isArray(city.plots) && city.plots.length > 0) {
      // Spatial plot-based production using completed operational levels & Windmill adjacency bonuses
      for (let p = 0; p < city.plots.length; p++) {
        const plot = city.plots[p];
        if (!plot) continue;
        const bId = plot.buildingId;
        const lvl = plot.level || 0;
        // Completed level remains operational during upgrades; uncompleted (lvl 0), demolishing, or relocating plots do not produce
        if (!bId || lvl <= 0 || plot.demolishing || plot.relocating) continue;
        seenPlotProdTypes[bId] = true;
        if (bId === 'meeting_hall') continue;

        const prodHr = computeBuildingHourlyProduction(bId, lvl);
        const prodKeys = Object.keys(prodHr);
        if (prodKeys.length === 0) continue;

        // Check for adjacent operational Windmills on the 8x8 grid
        let windmillCount = 0;
        const px = plot.x !== undefined ? plot.x : (plot.plotIndex % 8);
        const py = plot.y !== undefined ? plot.y : Math.floor(plot.plotIndex / 8);
        const neighbors = [
          { x: px + 1, y: py },
          { x: px - 1, y: py },
          { x: px, y: py + 1 },
          { x: px, y: py - 1 }
        ];
        for (let n = 0; n < neighbors.length; n++) {
          const nb = neighbors[n];
          if (nb.x >= 0 && nb.x < 8 && nb.y >= 0 && nb.y < 8) {
            const nPlot = city.plots[nb.y * 8 + nb.x];
            if (nPlot && nPlot.buildingId === 'windmill' && (nPlot.level || 0) > 0 && !nPlot.demolishing && !nPlot.relocating) {
              windmillCount++;
            }
          }
        }

        const mult = 1.0 + (windmillCount * (WINDMILL_ADJACENCY_BONUS || 0.20));
        for (let pk = 0; pk < prodKeys.length; pk++) {
          const rk = prodKeys[pk];
          hourlyRates[rk] = (hourlyRates[rk] || 0) + ((prodHr[rk] || 0) * mult);
        }
      }
    }
    if (passiveEnabled && city.buildings) {
      // Fallback for synthetic/legacy city snapshots seeded via city.buildings without plot entries
      const bKeys = Object.keys(city.buildings);
      for (let k = 0; k < bKeys.length; k++) {
        const bId = bKeys[k];
        if (bId === 'meeting_hall' || seenPlotProdTypes[bId]) continue;
        const lvl = city.buildings[bId] || 0;
        if (lvl <= 0) continue;
        const prodHr = computeBuildingHourlyProduction(bId, lvl);
        const prodKeys = Object.keys(prodHr);
        for (let pk = 0; pk < prodKeys.length; pk++) {
          const rk = prodKeys[pk];
          hourlyRates[rk] = (hourlyRates[rk] || 0) + (prodHr[rk] || 0);
        }
      }
    }

    if (!city.productionCarry || typeof city.productionCarry !== 'object') {
      city.productionCarry = { wood: 0, stone: 0, food: 0, gold: 0, water: 0, ore: 0 };
    }
    const caps = computeCityStorageCaps(city);
    const gains = { wood: 0, stone: 0, food: 0, gold: 0, water: 0, ore: 0 };
    const resList = ['wood', 'stone', 'food', 'gold', 'water', 'ore'];
    for (let ri = 0; ri < resList.length; ri++) {
      const rk = resList[ri];
      const curAmt = Number(city.stockpile[rk] || 0);
      const capAmt = caps[rk];
      if (typeof capAmt === 'number' && curAmt >= capAmt) {
        // Full storage stops additional accumulation without banking hidden overflow carry
        city.productionCarry[rk] = 0;
        continue;
      }
      const nextCarry = (Number(city.productionCarry[rk]) || 0) + ((hourlyRates[rk] || 0) * tickHours);
      const whole = Math.floor(nextCarry + 1e-9);
      if (whole >= 1) {
        gains[rk] = whole;
        city.productionCarry[rk] = Math.max(0, nextCarry - whole);
      } else {
        city.productionCarry[rk] = nextCarry;
      }
    }

    // Add whole passive production gains up to per-resource storage caps (never deleting preexisting overflow!)
    creditCityResources(city, gains, { respectCaps: true, caps: caps });

    // 3. Population Sustenance Consumption & Starvation Dynamics (reconciled to hourly clock)
    if (!city.sustenanceCarry || typeof city.sustenanceCarry !== 'object') {
      city.sustenanceCarry = { food: 0, water: 0 };
    }
    const popUnits = Math.max(1, Math.ceil(city.population.current / 5));
    const hourlySustenance = popUnits * (LEGACY_TICK_TO_HOURLY_FACTOR || 5);
    const nextFoodSust = (Number(city.sustenanceCarry.food) || 0) + (hourlySustenance * tickHours);
    const nextWaterSust = (Number(city.sustenanceCarry.water) || 0) + (hourlySustenance * tickHours);
    const dueFood = Math.floor(nextFoodSust + 1e-9);
    const dueWater = Math.floor(nextWaterSust + 1e-9);
    city.sustenanceCarry.food = Math.max(0, nextFoodSust - dueFood);
    city.sustenanceCarry.water = Math.max(0, nextWaterSust - dueWater);

    const hasFood = (city.stockpile.food || 0) >= Math.max(1, dueFood);
    const hasWater = (city.stockpile.water || 0) >= Math.max(1, dueWater);

    if (hasFood && hasWater) {
      if (dueFood > 0) city.stockpile.food -= dueFood;
      if (dueWater > 0) city.stockpile.water -= dueWater;
      city.population.starving = false;
      city.population.starveTicks = 0;

      // Natural Population Growth: advances when food & water are satisfied
      if (city.population.current < city.population.max) {
        city.population.growthProgress = (city.population.growthProgress || 0) + 25;
        if (city.population.growthProgress >= 100) {
          city.population.current += 1;
          city.population.growthProgress = 0;
          popChanged = true;
        }
      }
    } else if (dueFood > 0 || dueWater > 0 || (city.stockpile.food || 0) <= 0 || (city.stockpile.water || 0) <= 0) {
      // Starvation: insufficient food or water!
      if (dueFood > 0) city.stockpile.food = Math.max(0, (city.stockpile.food || 0) - dueFood);
      if (dueWater > 0) city.stockpile.water = Math.max(0, (city.stockpile.water || 0) - dueWater);
      city.population.starving = true;
      city.population.growthProgress = 0;
      city.population.starveTicks = (city.population.starveTicks || 0) + 1;

      if (city.population.starveTicks >= 12 && city.population.current > 2) {
        city.population.current -= 1;
        city.population.starveTicks = 0;
        popChanged = true;
      }
    }

    if (eventStream && (gains.wood > 0 || gains.stone > 0 || gains.food > 0 || gains.gold > 0 || gains.water > 0 || gains.ore > 0)) {
      eventStream.publish(STREAM_TOPICS.RESOURCE_TICK, {
        cityId: city.id,
        cityName: city.name,
        gains: gains,
        stockpile: {
          wood: city.stockpile.wood,
          stone: city.stockpile.stone,
          food: city.stockpile.food,
          gold: city.stockpile.gold,
          water: city.stockpile.water,
          ore: city.stockpile.ore
        }
      }, state.world.clock.simTimeMs);
    }
  }

  // Retry blocked/eligible player construction queue heads, city crafting queues, and settler/hero recruitment queues
  if (scheduler) {
    activateAllPlayerConstructionQueues(state, scheduler, eventStream);
    retryAllCityCraftingQueues(state, scheduler, eventStream);
    activateAllCityRecruitQueues(state, scheduler, eventStream);
  }

  // Immediately re-evaluate Task DAG when population changes (e.g., Frontier Growth to 12)
  if (popChanged) {
    state._dirty = true;
    evaluateTaskDAG(state, eventStream);
  }
}

// Compute live 0..1 interpolation coordinates for smooth real-time unit rendering on the Overworld canvas
export function getUnitInterpolatedPosition(unit, currentSimTimeMs) {
  if (!unit) return { x: 0, y: 0, progress: 0 };
  if ((unit.status !== 'marching' && unit.status !== 'returning') || !unit.marchPlan) {
    return { x: unit.x, y: unit.y, progress: 0 };
  }
  const mp = unit.marchPlan;
  const start = mp.stepStartSimTimeMs || 0;
  const due   = mp.stepDueSimTimeMs   || (start + 1000);
  const dur   = Math.max(1, due - start);
  const elapsed = Math.max(0, Math.min(dur, currentSimTimeMs - start));
  const t = elapsed / dur;

  const ix = mp.fromX + (mp.toX - mp.fromX) * t;
  const iy = mp.fromY + (mp.toY - mp.fromY) * t;
  return { x: ix, y: iy, progress: t };
}
