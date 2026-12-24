// Authoritative Command Bus & Simulation Host Engine
// All player actions are dispatched as serializable Command Envelopes, validated, and applied to the World state.

import {
  CAMPAIGN_PHASES,
  WARGAME_VIEWS,
  STREAM_TOPICS,
  COMMAND_TYPES,
  RESOURCE_PRODUCTION_INTERVAL_MS,
  BASE_HERO_RECRUIT_DURATION_MS,
  SETTLER_RECRUIT_DURATION_MS,
  CITY_ESTABLISHMENT_DURATION_MS,
  BASE_BUILD_QUEUE_LIMIT,
  BASE_RECRUIT_QUEUE_LIMIT,
  BASE_TROOP_QUEUE_LIMIT,
  MAX_TROOP_BATCH_SIZE,
  DEMOLISH_SALVAGE_RATIO,
  CANCEL_CLEANUP_TIME_RATIO,
  BASE_MOVE_BUILDING_DURATION_MS,
  CITY_CENTER_PLOT_INDEX,
  CITY_TOTAL_PLOTS,
  BASE_MAX_HERO_ROSTER,
  CITY_STORAGE_BASE_CAPACITY
} from '../constants.js';
import {
  OVERWORLD_TERRAIN_DEFS,
  UNIT_ARCHETYPES
} from '../data/terrain.js';
import {
  ACCELERATOR_CATEGORIES,
  ACCELERATOR_SUPPORTED_TARGETS_INC_B,
  grantInitialAcceleratorPackageIfEligible,
  aggregateAndValidateAcceleratorUse,
  decrementPlayerAcceleratorStacks
} from '../data/accelerators.js';
import {
  getRecruitableHeroEntry,
  evaluateHeroRecruitmentEligibility
} from '../data/heroRecruitment.js';
import {
  isClassDungeonEligible,
  isHeroDungeonEligible
} from '../../data/classes.js';
import {
  SHOP_ITEMS,
  normalizeEquipmentItem,
  computeClassItemPreferenceScore,
  isItemSecured,
  resolveConsumableDefinition,
  getHeroConsumableCount,
  canAddHeroConsumable,
  addHeroConsumable,
  consumeHeroConsumable,
  syncHeroConsumablesMirror
} from '../../data/items.js';
import { GEM_CATALOG } from '../../data/gems.js';
import {
  CITY_BUILDINGS_CATALOG,
  MARKET_EXCHANGE_RATES,
  MARKET_RARITY_BASE_VALUES,
  computeBuildingUpgradeCost,
  computeBuildingDurationMs,
  evaluateCityBuildingLimit,
  isBuildingPrerequisiteMet,
  getBuildingPrerequisiteMissingReason,
  computeMaxPartySize,
  getCityRecruitableClasses,
  BLACKSMITH_FORGE_SLOTS,
  getBlacksmithForgeRecipePreview,
  getBlacksmithTemperPreview,
  isHeroPresentAtCity,
  getCityAcademyBenefitEffects,
  computePlayerAcademyRpPerSec
} from '../data/buildings.js';
import {
  DEFAULT_HERO_BAG_CAPACITY,
  MERCHANT_ITEM_CATEGORIES,
  getMerchantConfig,
  classifyMerchantItemCategory,
  isItemOfferedByMerchant,
  isItemAcceptedByMerchant,
  getMerchantItemUnlockLevel,
  computeMerchantBuyPrice,
  computeMerchantSellPrice
} from '../data/merchants.js';
import {
  ensureProgressionState,
  getPlayerResearchQueue,
  getPlayerTrainingQueue
} from '../../progression/progressionState.js';
import { assignQuickSlot, clearQuickSlot, swapQuickSlots } from '../../core/abilityEngine.js';
import {
  OWNER_TYPES,
  TRANSACTION_TYPES,
  executeAtomicPayment,
  recordCurrencyTransaction
} from '../../progression/currencyService.js';
import { EFFECT_TYPES, collectActiveEffects, resolveNumericStat } from '../../progression/benefitService.js';
import { processPassiveAccrual } from '../../progression/accrualService.js';
import {
  startOrEnqueueResearch,
  pauseResearchItem,
  resumeResearchItem,
  cancelResearchItem,
  reorderPendingQueue,
  advanceResearchProgress,
  REFUND_POLICIES
} from '../../progression/queueService.js';
import {
  startOrEnqueueTraining,
  cancelTrainingItem,
  advanceTrainingProgress,
  promotePendingTrainingQueue,
  SUBJECT_TYPES
} from '../../progression/trainingService.js';
import {
  PROTOTYPE_RESEARCH_ITEMS,
  getAllTrainingDefinitions
} from '../../progression/researchCatalog.js';
import {
  normalizeHeroDevelopment,
  grantHeroSubjectCredit,
  getSubjectThresholdForNextLevel,
  ensureQualificationRecord,
  recordQualificationProgress,
  completeQualification,
  getHeroCampaignPhase
} from '../../progression/heroDevelopment.js';
import { evaluateTreeMilestones } from '../../progression/milestonesAndAnalytics.js';
import { getConfigValue } from '../../progression/configRegistry.js';
import {
  normalizeActorAbilityState,
  grantAbilityAccess,
  revokeAbilityAccess
} from '../../core/abilityEngine.js';
import { getCanonicalPlayerId } from '../../core/canonicalIdentity.js';
import { CAMPAIGN_TASKS_DAG } from '../data/tasks.js';
import {
  findOverworldPath,
  isOverworldTilePassable,
  revealOverworldVision
} from './pathfinding.js';
import {
  isInOverworldBounds,
  getHexNeighborInDirection,
  areHexesAdjacent
} from './hexSpatial.js';
import {
  getTroopDefinition,
  getMissingTroopPrerequisites,
  getTroopMaxUnlockedLevel,
  computeTroopCostForLevel,
  computeTroopTrainingDurationMs,
  computeTroopUpgradeCost,
  computeTroopUpgradeDurationMs,
  getCityTroopCountAtLevel,
  getCityTroopCapacityUsage,
  TROOP_LOCATION_TYPES,
  ARMY_OBJECTIVE_TYPES,
  ARMY_OBJECTIVE_STATUS,
  MILITARY_TARGET_STATUS,
  allocateLowestArmyDisplayNumber,
  getMilitaryTargetById,
  getBlockingMilitaryTargetForAccess
} from '../data/troops.js';
import {
  scheduleNextMarchStep,
  resolveMarchStepJob,
  depositUnitCargoAtCity,
  activateNextCityBuildQueueItem,
  resolveBuildingCompleteJob,
  resolveBuildingDemolishJob,
  resolveBuildingMoveJob,
  activateNextCityRecruitQueueItem,
  activateAllCityRecruitQueues,
  resolveRecruitHeroJob,
  resolveSettlerRecruitJob,
  resolveCityEstablishmentJob,
  activateNextCityTroopQueueItem,
  addBarracksTroopsAtLevel,
  resolveTroopTrainUnitJob,
  resolveTroopUpgradeUnitJob,
  startArmyReturnHome,
  handleArmyArrival,
  resolveArmyObjectiveCompleteJob,
  processResourceProductionTick,
  activatePlayerConstructionQueue,
  activateAllPlayerConstructionQueues
} from './queues.js';
import {
  createDungeonEntryEnvelope,
  writeDungeonEntryHandoff
} from '../../engine/wargameBridge.js';
import { evaluateTaskDAG } from './taskEngine.js';
import {
  createNewCampaignWorldState,
  createDefaultCityPlots,
  createInventoryContainer,
  getPrimaryCity,
  getOwnedCities,
  resolveAuthoritativeCity,
  getCityOwnerPlayerId,
  buildCityScopePath,
  debitCityResourcesAtomic,
  creditCityResources,
  computeCityStorageCaps,
  computeCityStorageSlotCapacity,
  ensurePlayerConstructionQueue,
  getPlayerConstructionQueueConfig,
  getCityCraftingQueueConfig,
  syncAllCityBuildQueueMirrors,
  getSelectedOverworldUnit,
  refreshHeroDerivedStats
} from './state.js';
import {
  CRAFTING_JOB_TYPE,
  getBulkCraftingRecipe,
  ensureCityCraftingQueue,
  activateCityCraftingQueue,
  resolveCraftingCompleteJob,
  cancelCityCraftingJob,
  reorderCityCraftingQueue,
  previewBuildingDemolition,
  didDemolitionConsequencesWorsen,
  creditCityResourcesAccounted,
  retryAllCityCraftingQueues,
  getCityCompletedCivicLevel,
  resolveCraftingRecipeBoundsAndDuration,
  getCompletedOperationalFacilityLevel
} from './economicRules.js';
import {
  SETTLER_RECRUIT_JOB_TYPE,
  CITY_ESTABLISHMENT_JOB_TYPE,
  isExpansionRecruitmentJob,
  evaluateSettlerRecruitmentAdmission,
  computeUnitStrategicSpeedMultiplier,
  validateCityEstablishmentFootprint,
  claimCityEstablishmentFootprint,
  releaseCityEstablishmentFootprint
} from './expansionRules.js';
import { resolveScopedSetting } from '../../core/scopedSettings.js';
import { normalizeHeroBonusStats } from '../../core/heroStats.js';
import { normalizeHeroKnowledge } from '../../core/knowledge.js';

export function dispatchWargameCommand(commandEnvelope, state, scheduler, eventStream, runtime = null) {
  if (!commandEnvelope || !commandEnvelope.type) {
    return { ok: false, reason: 'Malformed command envelope' };
  }

  const cmdType = commandEnvelope.type;
  const payload = commandEnvelope.payload || {};
  const auth = (commandEnvelope._auth && typeof commandEnvelope._auth === 'object') ? commandEnvelope._auth : null;
  if (runtime && runtime.remoteHost === true && (!auth || !auth.actorPlayerId)) {
    return { ok: false, reason: 'Remote host execution requires router-derived _auth context' };
  }
  const execPlayerId = (auth && auth.actorPlayerId) || getCanonicalPlayerId(state);
  const execCityId = (auth && auth.resolvedCityId) || (typeof payload.cityId === 'string' && payload.cityId.trim() ? payload.cityId.trim() : null);
  const simTimeMs = (state && state.world && state.world.clock) ? state.world.clock.simTimeMs : 0;

  function resolveExecCityResult(explicitOverrideCityId) {
    const reqId = explicitOverrideCityId !== undefined ? explicitOverrideCityId : execCityId;
    const isRemote = Boolean(auth && auth.remoteHost === true);
    return resolveAuthoritativeCity(state, reqId, execPlayerId, {
      remoteHost: isRemote,
      allowLocalPrimaryFallback: !isRemote
    });
  }

  function resolveExecCity(explicitOverrideCityId) {
    const res = resolveExecCityResult(explicitOverrideCityId);
    return res.ok ? res.city : null;
  }

  function isOwnedHero(hero) {
    if (!hero) return false;
    const explicitOwner = hero.ownerPlayerId !== undefined ? hero.ownerPlayerId : hero.ownerId;
    if (explicitOwner === null) return false;
    const effective = explicitOwner || (world && world.player && world.player.id) || getCanonicalPlayerId(state);
    return effective === execPlayerId;
  }

  function reject(reason, extra) {
    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.COMMAND_REJECTED, {
        commandType: cmdType,
        reason: reason
      }, simTimeMs);
    }
    return extra && typeof extra === 'object'
      ? Object.assign({ ok: false, reason: reason, data: extra }, extra)
      : { ok: false, reason: reason };
  }

  function accept(resultPayload) {
    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.COMMAND_ACCEPTED, {
        commandType: cmdType,
        result: resultPayload
      }, simTimeMs);
    }
    return { ok: true, data: resultPayload };
  }

  // ---------------------------------------------------------------------------
  // 1. START NEW CAMPAIGN (Transitions from TITLE -> SETTLER_PIONEER)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.START_NEW_CAMPAIGN) {
    const fresh = createNewCampaignWorldState(payload);
    Object.keys(state).forEach(function(k) { delete state[k]; });
    Object.assign(state, fresh);
    if (scheduler) scheduler.clear();

    evaluateTaskDAG(state, eventStream);
    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.CAMPAIGN_STARTED, {
        houseName: state.world.player.houseName,
        worldName: state.world.name,
        seedCode: state.world.seedCode,
        settlerId: 'unit_settler_1'
      }, 0);
    }
    return accept({ campaignPhase: state.campaignPhase, worldName: state.world.name });
  }

  // Ensure an active world exists for all subsequent commands
  if (!state || !state.world) {
    return reject('No active campaign world');
  }

  const world = state.world;
  const ow = world.overworld;

  // ---------------------------------------------------------------------------
  // 2. ORDER UNIT MARCH (Real-Time A* Pathfinding & Scheduled Step Queue)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.ORDER_UNIT_MARCH) {
    const unitId = payload.unitId || ow.selectedUnitId;
    const unit = (ow.units || []).find(function(u) { return u.id === unitId && u.alive; });
    if (!unit) return reject('No active unit selected for march');
    if (unit.ownerPlayerId && unit.ownerPlayerId !== execPlayerId) {
      return reject('Actor does not own selected unit');
    }
    if (unit.status === 'in_dungeon') return reject('Unit is currently delving inside a dungeon');
    if (unit.status === 'establishing') {
      return reject('Settler is actively establishing a city; cancel establishment before marching');
    }
    const marchLockedHero = _cbGetUnitLockedHero(world, unit);
    if (marchLockedHero) {
      return reject(marchLockedHero.name + ' is committed to active formal training and cannot march');
    }

    const targetX = Number(payload.targetX);
    const targetY = Number(payload.targetY);
    if (isNaN(targetX) || isNaN(targetY)) return reject('Invalid destination coordinates');

    if (unit.x === targetX && unit.y === targetY) {
      return reject('Unit is already at that coordinate');
    }

    if (!isOverworldTilePassable(ow, targetX, targetY)) {
      const tId = (ow.tiles[targetY] && ow.tiles[targetY][targetX]) || 0;
      const tDef = OVERWORLD_TERRAIN_DEFS[tId];
      return reject('Impassable terrain: ' + (tDef ? tDef.name : 'Blocked'));
    }

    const path = findOverworldPath(ow, unit.x, unit.y, targetX, targetY);
    if (!path || path.length === 0) {
      return reject('No passable route to destination');
    }

    // Cancel existing march job if unit was already moving
    if (unit.marchPlan && unit.marchPlan.activeJobId && scheduler) {
      scheduler.cancelJob(unit.marchPlan.activeJobId);
    }

    const speedMult = computeUnitStrategicSpeedMultiplier(unit);
    const totalMs = path.reduce(function(sum, st) {
      return sum + Math.max(250, Math.round((st.stepDurationMs || 3000) / speedMult));
    }, 0);
    unit.marchPlan = {
      intent: payload.intent || 'move',
      targetPoiId: payload.targetPoiId || null,
      targetCityId: payload.targetCityId || null,
      targetX: targetX,
      targetY: targetY,
      remainingPath: path,
      totalDurationMs: totalMs,
      activeJobId: null,
      stepStartSimTimeMs: simTimeMs,
      stepDueSimTimeMs: simTimeMs,
      fromX: unit.x,
      fromY: unit.y,
      toX: path[0].x,
      toY: path[0].y
    };

    scheduleNextMarchStep(unit, state, scheduler);

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.UNIT_MARCH_STARTED, {
        unitId: unit.id,
        unitName: unit.shortName,
        fromX: unit.x,
        fromY: unit.y,
        targetX: targetX,
        targetY: targetY,
        stepsCount: path.length,
        totalDurationMs: totalMs
      }, simTimeMs);
    }

    return accept({
      unitId: unit.id,
      stepsCount: path.length,
      totalDurationMs: totalMs,
      path: path
    });
  }

  // ---------------------------------------------------------------------------
  // 3. STEP UNIT ADJACENT (Hex-validated 6-direction or legacy adjacent wrapper)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.STEP_UNIT_ADJACENT) {
    const unit = getSelectedOverworldUnit(state);
    if (!unit) return reject('No active unit selected');

    let targetX = null;
    let targetY = null;

    if (payload.hexDir !== undefined && payload.hexDir !== null) {
      const neighbor = getHexNeighborInDirection(unit.x, unit.y, payload.hexDir, ow);
      if (!neighbor) {
        return reject('Invalid or out-of-bounds hex direction');
      }
      targetX = neighbor.x;
      targetY = neighbor.y;
    } else {
      const dx = Number(payload.dx || 0);
      const dy = Number(payload.dy || 0);
      if (isNaN(dx) || isNaN(dy)) {
        return reject('Invalid step offset');
      }
      targetX = unit.x + dx;
      targetY = unit.y + dy;
      if (!isInOverworldBounds(ow, targetX, targetY) || !areHexesAdjacent(unit.x, unit.y, targetX, targetY)) {
        return reject('Target tile is not an adjacent hex');
      }
    }

    return dispatchWargameCommand({
      type: COMMAND_TYPES.ORDER_UNIT_MARCH,
      payload: {
        unitId: unit.id,
        targetX: targetX,
        targetY: targetY
      }
    }, state, scheduler, eventStream);
  }

  // ---------------------------------------------------------------------------
  // 4. CANCEL UNIT MARCH
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.CANCEL_UNIT_MARCH) {
    const unitId = payload.unitId || ow.selectedUnitId;
    const unit = (ow.units || []).find(function(u) { return u.id === unitId && u.alive; });
    if (!unit || unit.status !== 'marching' || !unit.marchPlan) {
      return reject('Unit is not currently marching');
    }
    if (unit.marchPlan.activeJobId && scheduler) {
      scheduler.cancelJob(unit.marchPlan.activeJobId);
    }
    unit.status = 'idle';
    unit.marchPlan = null;
    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.UNIT_MARCH_CANCELLED, {
        unitId: unit.id,
        unitName: unit.shortName,
        x: unit.x,
        y: unit.y
      }, simTimeMs);
    }
    return accept({ unitId: unit.id, x: unit.x, y: unit.y });
  }

  // ---------------------------------------------------------------------------
  // 5. FOUND CITY & SCHEDULED 1H EXPANSION ESTABLISHMENT (WP-A & WP-E / MC-042)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.FOUND_CITY) {
    const unitId = payload.unitId || ow.selectedUnitId;
    const unit = (ow.units || []).find(function(u) { return u.id === unitId && u.alive; });
    if (!unit || !unit.canFoundCity) {
      return reject('Selected unit cannot found a city');
    }
    const explicitUnitOwner = unit.ownerPlayerId !== undefined ? unit.ownerPlayerId : unit.ownerId;
    if (explicitUnitOwner === null || (runtime && runtime.remoteHost && !explicitUnitOwner) || (explicitUnitOwner && explicitUnitOwner !== execPlayerId)) {
      return reject('Actor does not own selected settler');
    }

    const ownedByActor = getOwnedCities(state, execPlayerId);
    const isExpansionFounding = Boolean(unit.isExpansionUnit === true || ownedByActor.length >= 1);

    // Additional-city founding ALWAYS executes the scheduled 1h establishment lifecycle (zero instant bypass!)
    if (isExpansionFounding) {
      if (unit.status === 'marching' || unit.status === 'returning') {
        return reject('Settler must arrive at destination before initiating city establishment');
      }
      if (unit.status === 'establishing') {
        return reject('Settler is already establishing a city on this footprint');
      }
      if (!scheduler) {
        return reject('Simulation scheduler is required for scheduled city establishment');
      }

      const fpCheck = validateCityEstablishmentFootprint(state, unit.x, unit.y, unit.id);
      if (!fpCheck.ok) {
        return reject(fpCheck.reason);
      }

      const existingCitiesCount = Object.keys(world.cities || {}).length;
      const requestedCityName = String(payload.cityName || '').trim() || ('Bastion ' + (existingCitiesCount + 1));
      const dur = CITY_ESTABLISHMENT_DURATION_MS || 3600000;
      const dueMs = simTimeMs + dur;
      const estJobId = 'establish_' + unit.id + '_' + fpCheck.claimKey + '_' + simTimeMs;

      const estJob = scheduler.scheduleJob({
        jobId: estJobId,
        jobType: CITY_ESTABLISHMENT_JOB_TYPE,
        ownerId: unit.id,
        startSimTimeMs: simTimeMs,
        dueSimTimeMs: dueMs,
        payload: {
          unitId: unit.id,
          ownerPlayerId: execPlayerId,
          x: fpCheck.x,
          y: fpCheck.y,
          claimKey: fpCheck.claimKey,
          cityName: requestedCityName
        }
      });

      const claim = claimCityEstablishmentFootprint(world, {
        x: fpCheck.x,
        y: fpCheck.y,
        unitId: unit.id,
        ownerPlayerId: execPlayerId,
        cityName: requestedCityName,
        jobId: estJob.jobId,
        startSimTimeMs: simTimeMs,
        dueSimTimeMs: dueMs
      });

      unit.status = 'establishing';
      unit.marchPlan = null;
      unit.establishmentPlan = {
        x: fpCheck.x,
        y: fpCheck.y,
        claimKey: fpCheck.claimKey,
        cityName: requestedCityName,
        jobId: estJob.jobId,
        startSimTimeMs: simTimeMs,
        dueSimTimeMs: dueMs,
        durationMs: dur
      };

      if (eventStream) {
        eventStream.publish(STREAM_TOPICS.CITY_ESTABLISHMENT_STARTED, {
          unitId: unit.id,
          ownerPlayerId: execPlayerId,
          cityName: requestedCityName,
          x: fpCheck.x,
          y: fpCheck.y,
          claimKey: fpCheck.claimKey,
          durationMs: dur,
          dueSimTimeMs: dueMs
        }, simTimeMs);
      }

      return accept({
        establishing: true,
        unitId: unit.id,
        x: fpCheck.x,
        y: fpCheck.y,
        claimKey: claim.claimKey,
        cityName: requestedCityName,
        durationMs: dur,
        dueSimTimeMs: dueMs
      });
    }

    // Starter First-City Pioneer Onboarding (preserves existing first-city entitlement)
    const fpFirstCheck = validateCityEstablishmentFootprint(state, unit.x, unit.y, unit.id);
    if (!fpFirstCheck.ok) {
      return reject(fpFirstCheck.reason);
    }

    // Cancel any active march
    if (unit.marchPlan && unit.marchPlan.activeJobId && scheduler) {
      scheduler.cancelJob(unit.marchPlan.activeJobId);
    }

    // Consume the settler unit
    unit.alive = false;
    unit.status = 'settled';
    unit.marchPlan = null;

    const existingCitiesCount = Object.keys(world.cities || {}).length;
    const cityId = (runtime && runtime.idGen && typeof runtime.idGen.nextId === 'function')
      ? runtime.idGen.nextId('city', world.cities || {})
      : ('city_' + (existingCitiesCount + 1));
    const cityName = String(payload.cityName || (existingCitiesCount === 0 ? 'Oakhaven Bastion' : 'Bastion ' + (existingCitiesCount + 1))).trim();

    // Transfer pioneer realm stockpile into the founded city + grant founding bonus
    const baseStock = world.realmStockpile || { wood: 50, stone: 50, food: 100, gold: 50 };
    const newCity = {
      id: cityId,
      ownerPlayerId: execPlayerId,
      name: cityName,
      x: unit.x,
      y: unit.y,
      level: 1,
      foundedAtSimMs: simTimeMs,
      stockpile: {
        wood:  (baseStock.wood  || 0) + 40,
        stone: (baseStock.stone || 0) + 40,
        food:  (baseStock.food  || 0) + 50,
        gold:  (baseStock.gold  || 0) + 25,
        water: (baseStock.water || 0) + 30,
        ore:   (baseStock.ore   || 0) + 15,
        ingots: 0
      },
      provisions: {
        potions: 2,
        recalls: 1
      },
      gems: {
        ruby: 1,
        emerald: 1,
        sapphire: 0,
        topaz: 0,
        void_diamond: 0
      },
      // IMPORTANT: Only canonical meeting_hall starts at level 1!
      buildings: {
        meeting_hall: 1
      },
      population: {
        current: 5,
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

    world.cities[cityId] = newCity;
    world.activeCityId = cityId;
    world.stats.citiesFounded = (world.stats.citiesFounded || 0) + 1;

    if (state.campaignPhase === CAMPAIGN_PHASES.SETTLER_PIONEER) {
      state.campaignPhase = CAMPAIGN_PHASES.CITY_ESTABLISHED;
    }

    revealOverworldVision(ow, newCity.x, newCity.y, 5, { simTimeMs: simTimeMs, eventStream: eventStream });

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.CITY_FOUNDED, {
        cityId: newCity.id,
        cityName: newCity.name,
        x: newCity.x,
        y: newCity.y
      }, simTimeMs);
    }

    if (existingCitiesCount === 0) {
      const accGrant = grantInitialAcceleratorPackageIfEligible(world, {
        simTimeMs: simTimeMs,
        wallNowMs: (runtime && runtime.clock && typeof runtime.clock.now === 'function') ? runtime.clock.now() : Date.now()
      });
      if (accGrant && accGrant.granted && eventStream) {
        eventStream.publish(STREAM_TOPICS.ACCELERATOR_GRANTED, {
          source: 'initial_entitlement',
          entitlementKey: accGrant.entitlement.entitlementKey,
          configVersion: accGrant.entitlement.configVersion,
          totalItems: accGrant.entitlement.totalItems
        }, simTimeMs);
      }
    }

    evaluateTaskDAG(state, eventStream);

    return accept({
      city: newCity,
      campaignPhase: state.campaignPhase
    });
  }

  // ---------------------------------------------------------------------------
  // 5B. CANCEL CITY ESTABLISHMENT (Releases Footprint Claim & Keeps Settler Alive)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.CANCEL_CITY_ESTABLISHMENT) {
    const unitId = payload.unitId || ow.selectedUnitId;
    const unit = (ow.units || []).find(function(u) { return u && u.id === unitId && u.alive; });
    if (!unit) return reject('Settler unit not found');
    const explicitUnitOwner = unit.ownerPlayerId !== undefined ? unit.ownerPlayerId : unit.ownerId;
    if (explicitUnitOwner === null || (runtime && runtime.remoteHost && !explicitUnitOwner) || (explicitUnitOwner && explicitUnitOwner !== execPlayerId)) {
      return reject('Actor does not own selected settler');
    }
    if (unit.status !== 'establishing' || !unit.establishmentPlan) {
      return reject('Settler is not currently establishing a city');
    }

    const plan = unit.establishmentPlan;
    if (plan.jobId && scheduler) {
      scheduler.cancelJob(plan.jobId);
    }
    releaseCityEstablishmentFootprint(world, unit.id, plan.claimKey || null);
    unit.status = 'idle';
    unit.establishmentPlan = null;

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.CITY_ESTABLISHMENT_CANCELLED, {
        unitId: unit.id,
        ownerPlayerId: execPlayerId,
        x: unit.x,
        y: unit.y,
        claimKey: plan.claimKey || null
      }, simTimeMs);
    }

    return accept({
      cancelled: true,
      unitId: unit.id,
      x: unit.x,
      y: unit.y
    });
  }

  // ---------------------------------------------------------------------------
  // 6. RESPAWN SETTLER (Safe Non-Permanent Loss Recovery before City Founding)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.RESPAWN_SETTLER) {
    if (Object.keys(world.cities || {}).length > 0) {
      return reject('Cannot respawn starter settler after a city has been established');
    }
    const existingAlive = (ow.units || []).find(function(u) { return u.unitType === 'settler' && u.alive; });
    if (existingAlive) {
      return reject('Pioneer Settler is still active on the Overworld');
    }

    const settlerArch = UNIT_ARCHETYPES.settler;
    const revived = {
      id: 'unit_settler_' + (ow.units.length + 1),
      name: settlerArch.name,
      shortName: settlerArch.shortName,
      unitType: 'settler',
      x: ow.spawnX,
      y: ow.spawnY,
      hp: settlerArch.maxHp,
      maxHp: settlerArch.maxHp,
      visionRadius: settlerArch.visionRadius,
      canFoundCity: true,
      canEnterDungeon: false,
      alive: true,
      status: 'idle',
      marchPlan: null
    };

    ow.units.push(revived);
    ow.selectedUnitId = revived.id;
    revealOverworldVision(ow, revived.x, revived.y, revived.visionRadius, { simTimeMs: simTimeMs, eventStream: eventStream });

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.SETTLER_RESPAWNED, {
        unitId: revived.id,
        x: revived.x,
        y: revived.y
      }, simTimeMs);
    }

    return accept({ settler: revived });
  }

  // ---------------------------------------------------------------------------
  // 6A. SELECT CITY (Presentation Selection Only — Never Changes Ownership or Location)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.SELECT_CITY) {
    const targetId = (typeof payload.cityId === 'string' && payload.cityId.trim()) ? payload.cityId.trim() : null;
    if (!targetId) return reject('Explicit cityId is required to select a city');
    const cRes = resolveAuthoritativeCity(state, targetId, execPlayerId, {
      remoteHost: Boolean(auth && auth.remoteHost === true),
      allowLocalPrimaryFallback: false
    });
    if (!cRes.ok) return reject(cRes.reason);
    world.activeCityId = cRes.city.id;
    return accept({ activeCityId: cRes.city.id, cityName: cRes.city.name });
  }

  // ---------------------------------------------------------------------------
  // 6B. SELECT CITY PLOT (Focus Inspector on Specific 8x8 Grid Plot)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.SELECT_CITY_PLOT) {
    const cRes = resolveExecCityResult();
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;
    const plotIndex = typeof payload.plotIndex === 'number' ? payload.plotIndex : -1;
    if (plotIndex < 0 || plotIndex >= (city.plots ? city.plots.length : (CITY_TOTAL_PLOTS || 64))) {
      return reject('Invalid city plot coordinate: ' + plotIndex);
    }
    city.selectedPlotIndex = plotIndex;
    return accept({ cityId: city.id, selectedPlotIndex: plotIndex });
  }

  // ---------------------------------------------------------------------------
  // 7. QUEUE BUILDING (Canonical Player-Level Sequential Construction Queue — MCF-01 Rev2)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.QUEUE_BUILDING) {
    const cRes = resolveExecCityResult();
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;

    const buildingId = payload.buildingId;
    const bDef = CITY_BUILDINGS_CATALOG[buildingId];
    if (!bDef) return reject('Unknown building type: ' + buildingId);

    const plotIndex = typeof payload.plotIndex === 'number' ? payload.plotIndex : -1;
    const plot = (city.plots || []).find(function(p) { return p.plotIndex === plotIndex; });
    if (!plot) return reject('Invalid city building plot');

    const playerQueue = ensurePlayerConstructionQueue(state, execPlayerId);
    const qCfg = getPlayerConstructionQueueConfig(state, execPlayerId);
    if (playerQueue.length >= qCfg.maxQueueSlots) {
      return reject('Player construction queue is full (' + qCfg.maxQueueSlots + ' slots)');
    }

    if (plot.underConstruction || plot.demolishing || plot.demolishingAwaitingConfirm || plot.relocating) {
      return reject('That plot already has an active order');
    }

    const isSameBuilding = (plot.buildingId === buildingId);

    if (plot.buildingId && !isSameBuilding) {
      return reject('Plot is already occupied by ' + plot.buildingId);
    }

    // Enforce configurable per-city construction limit on NEW builds (upgrades of existing building remain allowed)
    syncAllCityBuildQueueMirrors(state);
    if (!isSameBuilding) {
      const limitInfo = evaluateCityBuildingLimit(city, buildingId, state);
      if (limitInfo.atLimit) {
        return reject(limitInfo.reason || (bDef.name + ' is limited to ' + limitInfo.maxPerCity + ' per city'));
      }
    }

    const currentLevel = isSameBuilding ? (plot.level || 0) : 0;
    const targetLevel = currentLevel + 1;
    if (targetLevel > (bDef.maxLevel || 5)) {
      return reject(bDef.name + ' has reached maximum level');
    }

    // Check building prerequisites, population requirements & MC-D1.3 player research gates
    if (!isBuildingPrerequisiteMet(city, buildingId, { state: state, playerId: execPlayerId, targetLevel: targetLevel })) {
      const reason = getBuildingPrerequisiteMissingReason(city, buildingId, { state: state, playerId: execPlayerId, targetLevel: targetLevel });
      return reject(reason || 'Prerequisites not met');
    }

    // Meeting Hall Rule: No building in the city can exceed the COMPLETED level of the Meeting Hall (MC-044)
    if (buildingId !== 'meeting_hall') {
      const meetingHallLevel = Math.max(getCityCompletedCivicLevel(city), 1);
      if (targetLevel > meetingHallLevel) {
        return reject('Cannot exceed Meeting Hall level (' + meetingHallLevel + ')');
      }
    }

    const cost = computeBuildingUpgradeCost(buildingId, targetLevel);
    const durationMs = computeBuildingDurationMs(buildingId, targetLevel);
    const qId = (runtime && runtime.idGen && typeof runtime.idGen.nextId === 'function')
      ? runtime.idGen.nextId('q_' + city.id, {})
      : ('q_' + city.id + '_' + simTimeMs + '_' + playerQueue.length + '_' + Math.floor(Math.random() * 10000));

    // MCF-01 Rev2 §4.2.1: No resource debit or reservation at enqueue; validate & pay atomically at start
    const queueItem = {
      queueItemId: qId,
      ownerPlayerId: execPlayerId,
      cityId: city.id,
      cityName: city.name,
      plotIndex: plot.plotIndex,
      buildingId: buildingId,
      buildingName: bDef.name,
      type: 'build',
      targetLevel: targetLevel,
      previousLevel: currentLevel,
      cost: cost,
      durationMs: durationMs,
      status: 'queued', // 'queued' | 'blocked' | 'building'
      blockedReason: null,
      paid: false,
      jobId: null,
      startSimTimeMs: null,
      dueSimTimeMs: null
    };

    plot.underConstruction = true;
    city.selectedPlotIndex = plot.plotIndex;
    playerQueue.push(queueItem);

    // Attempt to start head of player queue (atomically validates & debits target city if eligible)
    activatePlayerConstructionQueue(execPlayerId, state, scheduler, eventStream);

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.BUILDING_QUEUED, {
        cityId: city.id,
        cityName: city.name,
        ownerPlayerId: execPlayerId,
        buildingId: buildingId,
        buildingName: bDef.name,
        targetLevel: targetLevel,
        plotIndex: plot.plotIndex,
        durationMs: durationMs,
        status: queueItem.status,
        blockedReason: queueItem.blockedReason
      }, simTimeMs);
    }

    return accept({
      queueItem: queueItem,
      stockpile: city.stockpile
    });
  }

  // ---------------------------------------------------------------------------
  // 7A. REORDER BUILDING QUEUE (Reorder Pending Items in Player Construction Queue)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.REORDER_BUILDING_QUEUE) {
    const playerQueue = ensurePlayerConstructionQueue(state, execPlayerId);
    const qId = typeof payload.queueItemId === 'string' ? payload.queueItemId.trim() : '';
    if (!qId) return reject('queueItemId is required to reorder construction queue');

    const curIdx = playerQueue.findIndex(function(q) { return q && q.queueItemId === qId; });
    if (curIdx === -1) return reject('Construction queue item not found');
    const item = playerQueue[curIdx];
    if (item.ownerPlayerId && item.ownerPlayerId !== execPlayerId) {
      return reject('Actor does not own this construction queue item');
    }
    if (item.status === 'building' || item.status === 'demolishing' || item.status === 'moving') {
      return reject('Active construction jobs cannot be reordered');
    }

    // Determine first non-active index strictly after ALL active/grandfathered jobs
    let firstPendingIdx = 0;
    for (let i = 0; i < playerQueue.length; i++) {
      const st = playerQueue[i] && playerQueue[i].status;
      if (st === 'building' || st === 'demolishing' || st === 'moving') {
        firstPendingIdx = i + 1;
      }
    }

    let destIdx = curIdx;
    if (typeof payload.targetIndex === 'number' && isFinite(payload.targetIndex)) {
      destIdx = Math.floor(payload.targetIndex);
    } else if (payload.direction === 'up') {
      destIdx = curIdx - 1;
    } else if (payload.direction === 'down') {
      destIdx = curIdx + 1;
    } else {
      return reject('Specify targetIndex or direction ("up" | "down") to reorder queue');
    }

    if (destIdx < firstPendingIdx || destIdx >= playerQueue.length) {
      return reject('Target queue position is out of pending range');
    }
    if (destIdx === curIdx) {
      return accept({ queue: playerQueue });
    }

    playerQueue.splice(curIdx, 1);
    playerQueue.splice(destIdx, 0, item);
    // Clear stale blocked status on non-head pending items
    for (let i = firstPendingIdx; i < playerQueue.length; i++) {
      if (playerQueue[i] && playerQueue[i].status === 'blocked') {
        playerQueue[i].status = 'queued';
        playerQueue[i].blockedReason = null;
      }
    }

    activatePlayerConstructionQueue(execPlayerId, state, scheduler, eventStream);
    return accept({ queue: playerQueue, movedItemId: qId, newIndex: destIdx });
  }

  // ---------------------------------------------------------------------------
  // 7A-ACC. USE PROGRESSION ACCELERATOR (ACC-01 Increment A: Active Construction Builds)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.USE_ACCELERATOR) {
    if (world.clock && world.clock.paused) {
      return { ok: false, code: 'CAMPAIGN_PAUSED', reason: 'Cannot apply accelerators while campaign clock is paused.' };
    }
    const targetType = typeof payload.targetType === 'string' ? payload.targetType.trim() : '';
    const targetJobId = typeof payload.targetJobId === 'string' ? payload.targetJobId.trim() : '';
    const allowExcess = payload.allowExcess === true;

    if (!targetJobId) {
      return { ok: false, code: 'INVALID_PAYLOAD', reason: 'targetJobId is required.' };
    }
    const agg = aggregateAndValidateAcceleratorUse(world, targetType, payload.items, {
      supportedTargets: ACCELERATOR_SUPPORTED_TARGETS_INC_B
    });
    if (!agg.ok) {
      return { ok: false, code: agg.code, reason: agg.reason };
    }

    // Increment A target: active construction build/upgrade job owned by execPlayerId
    if (targetType === ACCELERATOR_CATEGORIES.CONSTRUCTION) {
      const playerQueue = ensurePlayerConstructionQueue(state, execPlayerId);
      const qEntry = playerQueue.find(function(q) {
        return q && (q.queueItemId === targetJobId || q.jobId === targetJobId);
      }) || null;

      if (!qEntry) {
        return { ok: false, code: 'JOB_NOT_ACTIVE', reason: 'Target construction job not found or already completed.' };
      }
      if (qEntry.status !== 'building' && qEntry.status !== 'active') {
        return {
          ok: false,
          code: 'JOB_NOT_ACTIVE',
          reason: 'Only active in-progress construction builds can be accelerated (current status: ' + String(qEntry.status || 'unknown') + ').'
        };
      }
      if (qEntry.type && qEntry.type !== 'build' && qEntry.type !== 'upgrade') {
        return {
          ok: false,
          code: 'UNSUPPORTED_TARGET',
          reason: 'Building ' + String(qEntry.type) + ' operations are not eligible for construction accelerators.'
        };
      }
      const targetCity = world.cities && world.cities[qEntry.cityId];
      if (!targetCity || getCityOwnerPlayerId(targetCity, state) !== execPlayerId) {
        return { ok: false, code: 'UNAUTHORIZED_SCOPE', reason: 'Target construction job belongs to an inaccessible city.' };
      }
      if (payload.cityId && payload.cityId !== qEntry.cityId) {
        return { ok: false, code: 'INVALID_SCOPE', reason: 'Target construction job does not belong to specified city.' };
      }
      if (!scheduler) {
        return { ok: false, code: 'PRECONDITION_FAILED', reason: 'Simulation scheduler unavailable.' };
      }
      const allJobs = scheduler.serializeJobs();
      const activeJob = allJobs.find(function(j) {
        return j &&
          (j.jobType === 'CITY_BUILDING_COMPLETE' || j.jobType === 'BUILD_COMPLETE') &&
          (j.jobId === qEntry.jobId || (j.payload && j.payload.queueItemId === qEntry.queueItemId));
      }) || null;
      if (!activeJob) {
        return { ok: false, code: 'JOB_NOT_ACTIVE', reason: 'No active scheduled construction completion job found.' };
      }

      const remainingMs = Math.max(0, Number(activeJob.dueSimTimeMs) - simTimeMs);
      if (remainingMs <= 0) {
        return { ok: false, code: 'JOB_NOT_ACTIVE', reason: 'Target construction job is already due for completion.' };
      }

      const totalReductionMs = agg.totalReductionMs;
      if (totalReductionMs > remainingMs && !allowExcess) {
        return {
          ok: false,
          code: 'EXCESS_CONFIRMATION_REQUIRED',
          reason: 'Selected accelerators exceed remaining construction time; explicit confirmation is required because excess time is discarded.',
          data: {
            targetJobId: qEntry.queueItemId,
            remainingMs: remainingMs,
            totalReductionMs: totalReductionMs,
            excessMs: totalReductionMs - remainingMs
          }
        };
      }

      // Atomically decrement player stacks
      const decRes = decrementPlayerAcceleratorStacks(world, agg.aggregatedItems);
      if (!decRes.ok) {
        return { ok: false, code: decRes.code, reason: decRes.reason };
      }

      const newRemainingMs = Math.max(0, remainingMs - totalReductionMs);
      const excessDiscardedMs = Math.max(0, totalReductionMs - remainingMs);
      let completedNow = false;
      let completedJobId = null;

      if (newRemainingMs <= 0) {
        // Complete immediately at exact authoritative simTimeMs via the ordinary completion handler!
        const popped = scheduler.cancelJob(activeJob.jobId) || activeJob;
        popped.dueSimTimeMs = simTimeMs;
        qEntry.dueSimTimeMs = simTimeMs;
        qEntry.completesAtSimMs = simTimeMs;
        resolveBuildingCompleteJob(popped, state, scheduler, eventStream);
        completedNow = true;
        completedJobId = popped.jobId;
      } else {
        const nextDueMs = simTimeMs + newRemainingMs;
        const removed = scheduler.cancelJob(activeJob.jobId) || activeJob;
        scheduler.scheduleJob({
          jobId: removed.jobId,
          jobType: removed.jobType,
          ownerId: removed.ownerId,
          startSimTimeMs: removed.startSimTimeMs,
          dueSimTimeMs: nextDueMs,
          payload: removed.payload
        });
        qEntry.dueSimTimeMs = nextDueMs;
        qEntry.completesAtSimMs = nextDueMs;
        syncAllCityBuildQueueMirrors(state);
      }

      if (eventStream) {
        eventStream.publish(STREAM_TOPICS.ACCELERATOR_APPLIED, {
          targetType: targetType,
          targetJobId: qEntry.queueItemId,
          cityId: qEntry.cityId,
          buildingId: qEntry.buildingId,
          consumed: decRes.consumed,
          previousRemainingMs: remainingMs,
          totalReductionMs: totalReductionMs,
          resultingRemainingMs: newRemainingMs,
          excessDiscardedMs: excessDiscardedMs,
          completedNow: completedNow
        }, simTimeMs);
      }

      return accept({
        targetType: targetType,
        targetJobId: qEntry.queueItemId,
        cityId: qEntry.cityId,
        consumed: decRes.consumed,
        previousRemainingMs: remainingMs,
        totalReductionMs: totalReductionMs,
        resultingRemainingMs: newRemainingMs,
        excessDiscardedMs: excessDiscardedMs,
        completedNow: completedNow,
        completedJobId: completedJobId
      });
    }

    // Increment B target 1: Active Civilization Research entry owned by execPlayerId
    if (targetType === ACCELERATOR_CATEGORIES.RESEARCH) {
      const prog = ensureProgressionState(world);
      const primaryPid = getCanonicalPlayerId(state);
      const playerResearchQ = getPlayerResearchQueue(prog, execPlayerId, primaryPid);
      const activeItems = (playerResearchQ && Array.isArray(playerResearchQ.activeItems)) ? playerResearchQ.activeItems : [];
      const rEntry = activeItems.find(function(a) {
        return a && (a.queueEntryId === targetJobId || a.researchItemId === targetJobId);
      }) || null;

      if (!rEntry) {
        return { ok: false, code: 'JOB_NOT_ACTIVE', reason: 'Target research project is not active or already completed.' };
      }
      if (rEntry.status !== 'active') {
        return {
          ok: false,
          code: 'JOB_NOT_ACTIVE',
          reason: 'Only active unpaused research projects can be accelerated (current status: ' + String(rEntry.status || 'unknown') + ').'
        };
      }

      const elapsedNow = Number(rEntry.elapsedMs || 0) + Math.max(0, simTimeMs - Number(rEntry.lastTickAt || simTimeMs));
      const remainingMs = Math.max(0, Number(rEntry.effectiveDurationMs || 0) - elapsedNow);
      if (remainingMs <= 0) {
        return { ok: false, code: 'JOB_NOT_ACTIVE', reason: 'Target research project is already due for completion.' };
      }

      const totalReductionMs = agg.totalReductionMs;
      if (totalReductionMs > remainingMs && !allowExcess) {
        return {
          ok: false,
          code: 'EXCESS_CONFIRMATION_REQUIRED',
          reason: 'Selected accelerators exceed remaining research time; explicit confirmation is required because excess time is discarded.',
          data: {
            targetJobId: rEntry.queueEntryId,
            remainingMs: remainingMs,
            totalReductionMs: totalReductionMs,
            excessMs: totalReductionMs - remainingMs
          }
        };
      }

      const decRes = decrementPlayerAcceleratorStacks(world, agg.aggregatedItems);
      if (!decRes.ok) {
        return { ok: false, code: decRes.code, reason: decRes.reason };
      }

      const newRemainingMs = Math.max(0, remainingMs - totalReductionMs);
      const excessDiscardedMs = Math.max(0, totalReductionMs - remainingMs);
      const appliedReductionMs = Math.min(remainingMs, totalReductionMs);
      rEntry.elapsedMs = elapsedNow + appliedReductionMs;
      rEntry.lastTickAt = simTimeMs;

      let completedNow = false;
      let completedJobId = null;
      if (newRemainingMs <= 0) {
        // Complete via ordinary research progression path (exact unlocks + normal next-head promotion, zero spillover!)
        rEntry.elapsedMs = rEntry.effectiveDurationMs;
        advanceSimClockProgression(state, eventStream);
        if (scheduler) {
          activateAllPlayerConstructionQueues(state, scheduler, eventStream);
          activateAllCityRecruitQueues(state, scheduler, eventStream);
        }
        completedNow = true;
        completedJobId = 'research_' + execPlayerId + '_' + rEntry.queueEntryId;
      }

      if (eventStream) {
        eventStream.publish(STREAM_TOPICS.ACCELERATOR_APPLIED, {
          targetType: targetType,
          targetJobId: rEntry.queueEntryId,
          researchItemId: rEntry.researchItemId,
          consumed: decRes.consumed,
          previousRemainingMs: remainingMs,
          totalReductionMs: totalReductionMs,
          resultingRemainingMs: newRemainingMs,
          excessDiscardedMs: excessDiscardedMs,
          completedNow: completedNow
        }, simTimeMs);
      }

      return accept({
        targetType: targetType,
        targetJobId: rEntry.queueEntryId,
        researchItemId: rEntry.researchItemId,
        consumed: decRes.consumed,
        previousRemainingMs: remainingMs,
        totalReductionMs: totalReductionMs,
        resultingRemainingMs: newRemainingMs,
        excessDiscardedMs: excessDiscardedMs,
        completedNow: completedNow,
        completedJobId: completedJobId
      });
    }

    // Increment B target 2: Active Atomic Military Training/Upgrade Batch (GD09-11 / ACC-R09)
    if (targetType === ACCELERATOR_CATEGORIES.MILITARY_TRAINING) {
      const cRes = resolveExecCityResult();
      if (!cRes.ok) {
        return { ok: false, code: 'UNAUTHORIZED_SCOPE', reason: cRes.reason };
      }
      const targetCity = cRes.city;
      if (!targetCity || getCityOwnerPlayerId(targetCity, state) !== execPlayerId) {
        return { ok: false, code: 'UNAUTHORIZED_SCOPE', reason: 'Target military batch belongs to an inaccessible city.' };
      }
      const mQueue = Array.isArray(targetCity.troopTrainingQueue) ? targetCity.troopTrainingQueue : [];
      const mEntry = mQueue.find(function(q) {
        return q && (q.queueItemId === targetJobId || q.jobId === targetJobId);
      }) || null;

      if (!mEntry) {
        return { ok: false, code: 'JOB_NOT_ACTIVE', reason: 'Target military batch not found or already completed.' };
      }
      if (mEntry.status !== 'training' && mEntry.status !== 'upgrading') {
        return {
          ok: false,
          code: 'JOB_NOT_ACTIVE',
          reason: 'Only active in-progress military batches can be accelerated (current status: ' + String(mEntry.status || 'unknown') + ').'
        };
      }
      const mTroopDef = getTroopDefinition(mEntry.troopDefId) || null;
      if (mTroopDef) {
        const missingPrereqs = getMissingTroopPrerequisites(targetCity, mTroopDef);
        if (missingPrereqs && missingPrereqs.length > 0) {
          return {
            ok: false,
            code: 'JOB_NOT_ACTIVE',
            reason: 'Required military facility is unavailable or being demolished: ' + missingPrereqs.join(', ')
          };
        }
      }
      if (!scheduler) {
        return { ok: false, code: 'PRECONDITION_FAILED', reason: 'Simulation scheduler unavailable.' };
      }
      const allJobs = scheduler.serializeJobs();
      const activeJob = allJobs.find(function(j) {
        return j &&
          (j.jobType === 'TROOP_TRAIN_BATCH_COMPLETE' || j.jobType === 'TROOP_UPGRADE_BATCH_COMPLETE' ||
           j.jobType === 'TROOP_TRAIN_UNIT_COMPLETE' || j.jobType === 'TROOP_UPGRADE_UNIT_COMPLETE') &&
          (j.jobId === mEntry.jobId || (j.payload && j.payload.queueItemId === mEntry.queueItemId));
      }) || null;
      if (!activeJob) {
        return { ok: false, code: 'JOB_NOT_ACTIVE', reason: 'No active scheduled military batch job found.' };
      }

      const remainingMs = Math.max(0, Number(activeJob.dueSimTimeMs) - simTimeMs);
      if (remainingMs <= 0) {
        return { ok: false, code: 'JOB_NOT_ACTIVE', reason: 'Target military batch is already due for completion.' };
      }

      const totalReductionMs = agg.totalReductionMs;
      if (totalReductionMs > remainingMs && !allowExcess) {
        return {
          ok: false,
          code: 'EXCESS_CONFIRMATION_REQUIRED',
          reason: 'Selected accelerators exceed remaining batch duration; explicit confirmation is required because excess time is discarded.',
          data: {
            targetJobId: mEntry.queueItemId,
            remainingMs: remainingMs,
            totalReductionMs: totalReductionMs,
            excessMs: totalReductionMs - remainingMs
          }
        };
      }

      const decRes = decrementPlayerAcceleratorStacks(world, agg.aggregatedItems);
      if (!decRes.ok) {
        return { ok: false, code: decRes.code, reason: decRes.reason };
      }

      const newRemainingMs = Math.max(0, remainingMs - totalReductionMs);
      const excessDiscardedMs = Math.max(0, totalReductionMs - remainingMs);
      let completedNow = false;
      let completedJobId = null;

      if (newRemainingMs <= 0) {
        // Atomic whole-batch completion at simTimeMs (zero spillover to next batch!)
        const popped = scheduler.cancelJob(activeJob.jobId) || activeJob;
        popped.dueSimTimeMs = simTimeMs;
        mEntry.dueSimTimeMs = simTimeMs;
        if (mEntry.jobKind === 'upgrade') {
          resolveTroopUpgradeUnitJob(popped, state, scheduler, eventStream);
        } else {
          resolveTroopTrainUnitJob(popped, state, scheduler, eventStream);
        }
        completedNow = true;
        completedJobId = popped.jobId;
      } else {
        // Partial reduction: zero troops released early!
        const nextDueMs = simTimeMs + newRemainingMs;
        const removed = scheduler.cancelJob(activeJob.jobId) || activeJob;
        scheduler.scheduleJob({
          jobId: removed.jobId,
          jobType: removed.jobType,
          ownerId: removed.ownerId,
          startSimTimeMs: removed.startSimTimeMs,
          dueSimTimeMs: nextDueMs,
          payload: removed.payload
        });
        mEntry.dueSimTimeMs = nextDueMs;
      }

      if (eventStream) {
        eventStream.publish(STREAM_TOPICS.ACCELERATOR_APPLIED, {
          targetType: targetType,
          targetJobId: mEntry.queueItemId,
          cityId: targetCity.id,
          troopDefId: mEntry.troopDefId,
          quantity: mEntry.quantity,
          consumed: decRes.consumed,
          previousRemainingMs: remainingMs,
          totalReductionMs: totalReductionMs,
          resultingRemainingMs: newRemainingMs,
          excessDiscardedMs: excessDiscardedMs,
          completedNow: completedNow
        }, simTimeMs);
      }

      return accept({
        targetType: targetType,
        targetJobId: mEntry.queueItemId,
        cityId: targetCity.id,
        consumed: decRes.consumed,
        previousRemainingMs: remainingMs,
        totalReductionMs: totalReductionMs,
        resultingRemainingMs: newRemainingMs,
        excessDiscardedMs: excessDiscardedMs,
        completedNow: completedNow,
        completedJobId: completedJobId
      });
    }

    return { ok: false, code: 'UNSUPPORTED_TARGET', reason: 'Unsupported accelerator target.' };
  }

  // ---------------------------------------------------------------------------
  // 7B. MOVE BUILDING (Timed Relocation to an Empty 8x8 Grid Plot)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.MOVE_BUILDING) {
    const cRes = resolveExecCityResult();
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;

    const fromIdx = typeof payload.fromPlotIndex === 'number' ? payload.fromPlotIndex : -1;
    const toIdx   = typeof payload.toPlotIndex === 'number' ? payload.toPlotIndex : -1;

    const fromPlot = (city.plots || []).find(function(p) { return p.plotIndex === fromIdx; });
    const toPlot   = (city.plots || []).find(function(p) { return p.plotIndex === toIdx; });

    if (!fromPlot) return reject('Invalid source plot: ' + fromIdx);
    if (!toPlot)   return reject('Invalid destination plot: ' + toIdx);
    if (fromIdx === toIdx) return reject('Destination plot must be different from source');

    if (!fromPlot.buildingId || (fromPlot.level || 0) <= 0) {
      return reject('No building exists on source plot');
    }

    if (fromPlot.underConstruction || fromPlot.demolishing || fromPlot.relocating) {
      return reject('Source plot is currently undergoing an active order');
    }

    if (toPlot.buildingId || toPlot.underConstruction || toPlot.demolishing || toPlot.relocating) {
      return reject('Destination plot is already occupied or undergoing an order');
    }

    const playerQueue = ensurePlayerConstructionQueue(state, execPlayerId);
    const qCfg = getPlayerConstructionQueueConfig(state, execPlayerId);
    if (playerQueue.length >= qCfg.maxQueueSlots) {
      return reject('Player construction queue is full (' + qCfg.maxQueueSlots + ' slots)');
    }

    const bId = fromPlot.buildingId;
    const bDef = CITY_BUILDINGS_CATALOG[bId];
    const lvl = fromPlot.level || 1;
    const durMs = BASE_MOVE_BUILDING_DURATION_MS || 2500;

    const queueItem = {
      queueItemId: 'move_' + city.id + '_p' + fromIdx + '_to_p' + toIdx + '_' + simTimeMs + '_' + playerQueue.length,
      ownerPlayerId: execPlayerId,
      cityId: city.id,
      cityName: city.name,
      fromPlotIndex: fromIdx,
      toPlotIndex: toIdx,
      buildingId: bId,
      buildingName: bDef ? bDef.name : bId,
      level: lvl,
      type: 'move',
      durationMs: durMs,
      status: 'queued',
      blockedReason: null,
      paid: true,
      jobId: null,
      startSimTimeMs: null,
      dueSimTimeMs: null
    };

    fromPlot.relocating = true;
    toPlot.relocating = true;
    city.selectedPlotIndex = toIdx;
    playerQueue.push(queueItem);
    activatePlayerConstructionQueue(execPlayerId, state, scheduler, eventStream);

    return accept({ queueItem: queueItem });
  }

  // ---------------------------------------------------------------------------
  // 8. CANCEL BUILDING IN QUEUE (No Refund for Unpaid Pending; Prorated Refund + Cleanup for Active)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.CANCEL_BUILDING) {
    const playerQueue = ensurePlayerConstructionQueue(state, execPlayerId);
    if (playerQueue.length === 0) {
      return reject('No queued construction to cancel');
    }

    const qId = payload.queueItemId;
    let idx = -1;
    if (qId) {
      idx = playerQueue.findIndex(function(q) { return q && q.queueItemId === qId; });
    } else if (typeof payload.plotIndex === 'number') {
      const cRes = resolveExecCityResult();
      if (!cRes.ok) return reject(cRes.reason);
      idx = playerQueue.findIndex(function(q) { return q && q.cityId === cRes.city.id && q.plotIndex === payload.plotIndex; });
    } else {
      const cRes = resolveExecCityResult();
      if (!cRes.ok) return reject(cRes.reason);
      for (let i = playerQueue.length - 1; i >= 0; i--) {
        if (playerQueue[i] && playerQueue[i].cityId === cRes.city.id) { idx = i; break; }
      }
    }

    if (idx === -1) return reject('Construction item not found');
    const targetItem = playerQueue[idx];

    if (execCityId && targetItem.cityId !== execCityId) {
      return reject('Construction item does not belong to target city "' + execCityId + '"');
    }

    const city = world.cities[targetItem.cityId];
    if (!city || getCityOwnerPlayerId(city, state) !== execPlayerId) {
      return reject('Actor does not own target city for construction item');
    }

    if (targetItem.type === 'cleanup') {
      return reject('Site cleanup cannot be cancelled');
    }

    if (targetItem.type === 'move') {
      playerQueue.splice(idx, 1);
      if (targetItem.jobId && scheduler) {
        scheduler.cancelJob(targetItem.jobId);
      }
      const fromPlot = (city.plots || []).find(function(p) { return p.plotIndex === targetItem.fromPlotIndex; });
      const toPlot   = (city.plots || []).find(function(p) { return p.plotIndex === targetItem.toPlotIndex; });
      if (fromPlot) { fromPlot.relocating = false; fromPlot.activeJobId = null; }
      if (toPlot)   { toPlot.relocating = false; toPlot.activeJobId = null; }
      activatePlayerConstructionQueue(execPlayerId, state, scheduler, eventStream);
      return accept({ cancelled: targetItem });
    }

    if (targetItem.status === 'queued' || targetItem.status === 'blocked' || targetItem.status === 'awaiting_confirmation') {
      playerQueue.splice(idx, 1);
      // MCF-01 Rev2 / MC-038: Unpaid pending items incur zero refund; legacy pre-paid migrated pending items refund up to cap
      const costSrc = targetItem.lockedCost || targetItem.cost;
      if (targetItem.type !== 'demolish' && targetItem.paid && costSrc) {
        creditCityResourcesAccounted(city, costSrc, {
          respectCaps: true,
          reason: 'construction_cancel_refund',
          jobId: targetItem.queueItemId,
          facilityId: targetItem.buildingId,
          eventStream: eventStream,
          simTimeMs: simTimeMs
        });
      }
      const plot = (city.plots || []).find(function(p) { return p.plotIndex === targetItem.plotIndex; });
      if (plot) {
        plot.underConstruction = false;
        plot.upgradingToLevel = null;
        plot.demolishing = false;
        plot.demolishingAwaitingConfirm = false;
        plot.activeJobId = null;
      }
      activatePlayerConstructionQueue(execPlayerId, state, scheduler, eventStream);
      if (eventStream) {
        eventStream.publish(STREAM_TOPICS.BUILDING_CANCELLED, {
          cityId: city.id,
          buildingId: targetItem.buildingId,
          buildingName: targetItem.buildingName,
          refundRatio: (targetItem.type !== 'demolish' && targetItem.paid) ? 1.0 : 0.0
        }, simTimeMs);
      }
      return accept({ cancelled: targetItem, stockpile: city.stockpile });
    }

    // Active item (status === 'building' / 'demolishing'):
    if (targetItem.jobId && scheduler) {
      scheduler.cancelJob(targetItem.jobId);
    }
    const elapsed = Math.max(0, simTimeMs - (targetItem.startSimTimeMs || simTimeMs));
    const totalDur = Math.max(1, targetItem.lockedDurationMs || targetItem.durationMs || 4000);
    const unspentRatio = Math.max(0, Math.min(1, 1.0 - (elapsed / totalDur)));

    const activeCostSrc = targetItem.lockedCost || targetItem.cost;
    if (targetItem.type !== 'demolish' && targetItem.paid && activeCostSrc) {
      const refMap = {};
      const cKeys = Object.keys(activeCostSrc);
      for (let ck = 0; ck < cKeys.length; ck++) {
        const amt = Math.floor((activeCostSrc[cKeys[ck]] || 0) * unspentRatio);
        if (amt > 0) refMap[cKeys[ck]] = amt;
      }
      if (Object.keys(refMap).length > 0) {
        creditCityResourcesAccounted(city, refMap, {
          respectCaps: true,
          reason: 'construction_cancel_refund',
          jobId: targetItem.queueItemId,
          facilityId: targetItem.buildingId,
          eventStream: eventStream,
          simTimeMs: simTimeMs
        });
      }
    }

    // Cancelling an active scheduled demolition simply cancels the demolition without destroying the building!
    if (targetItem.type === 'demolish') {
      playerQueue.splice(idx, 1);
      const plot = (city.plots || []).find(function(p) { return p.plotIndex === targetItem.plotIndex; });
      if (plot) {
        plot.demolishing = false;
        plot.demolishingAwaitingConfirm = false;
        plot.activeJobId = null;
      }
      activatePlayerConstructionQueue(execPlayerId, state, scheduler, eventStream);
      if (eventStream) {
        eventStream.publish(STREAM_TOPICS.BUILDING_CANCELLED, {
          cityId: city.id,
          buildingId: targetItem.buildingId,
          buildingName: targetItem.buildingName,
          refundRatio: 0
        }, simTimeMs);
      }
      return accept({ cancelled: targetItem, stockpile: city.stockpile });
    }

    const cleanupDur = Math.max(1000, Math.floor(elapsed * (CANCEL_CLEANUP_TIME_RATIO || 0.50)));
    const cleanupItem = {
      queueItemId: 'cleanup_' + targetItem.queueItemId,
      ownerPlayerId: execPlayerId,
      cityId: city.id,
      cityName: city.name,
      plotIndex: targetItem.plotIndex,
      buildingId: targetItem.buildingId,
      buildingName: targetItem.buildingName,
      type: 'cleanup',
      previousLevel: targetItem.previousLevel || 0,
      durationMs: cleanupDur,
      status: 'queued',
      blockedReason: null,
      paid: true,
      jobId: null,
      startSimTimeMs: null,
      dueSimTimeMs: null
    };

    playerQueue.splice(idx, 1, cleanupItem);
    activatePlayerConstructionQueue(execPlayerId, state, scheduler, eventStream);

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.BUILDING_CANCELLED, {
        cityId: city.id,
        buildingId: targetItem.buildingId,
        buildingName: targetItem.buildingName,
        refundRatio: unspentRatio,
        cleanupDurationMs: cleanupDur
      }, simTimeMs);
    }

    return accept({ cancelled: targetItem, cleanup: cleanupItem, stockpile: city.stockpile });
  }

  // ---------------------------------------------------------------------------
  // 8B. DEMOLISH BUILDING (MC-038 Preview, Confirmation & Salvage + MC-044 Civic Guard)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.DEMOLISH_BUILDING) {
    const cRes = resolveExecCityResult();
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;

    const plotIndex = typeof payload.plotIndex === 'number' ? payload.plotIndex : -1;
    const plot = (city.plots || []).find(function(p) { return p.plotIndex === plotIndex; });
    if (!plot || !plot.buildingId || (plot.level || 0) <= 0) {
      return reject('No established building to demolish on this plot');
    }

    if (plot.underConstruction || plot.demolishing || plot.demolishingAwaitingConfirm) {
      return reject('Plot already has an active construction or demolition order');
    }

    const preview = previewBuildingDemolition(state, city.id, plotIndex, execPlayerId);
    if (!preview.ok || !preview.canDemolish) {
      return reject(preview.reason || 'Building cannot be demolished');
    }

    // MC-038: Require explicit confirmation when capacity excess loss or dependent active job termination would occur
    if (preview.requiresConfirmation) {
      if (payload.confirmDemolition !== true) {
        return reject('Demolition requires explicit confirmation due to resource excess loss or affected active jobs.', {
          code: 'CONFIRMATION_REQUIRED',
          preview: preview
        });
      }
      if (payload.confirmedSnapshot) {
        const worsenCheck = didDemolitionConsequencesWorsen(payload.confirmedSnapshot, preview);
        if (worsenCheck.worsened) {
          return reject('Demolition consequences worsened since preview: ' + worsenCheck.reasons.join('; '), {
            code: 'STALE_CONFIRMATION',
            preview: preview,
            worsenedReasons: worsenCheck.reasons
          });
        }
      }
    }

    const playerQueue = ensurePlayerConstructionQueue(state, execPlayerId);
    const qCfg = getPlayerConstructionQueueConfig(state, execPlayerId);
    if (playerQueue.length >= qCfg.maxQueueSlots) {
      return reject('Player construction queue is full (' + qCfg.maxQueueSlots + ' slots)');
    }

    const bId = plot.buildingId;
    const bDef = CITY_BUILDINGS_CATALOG[bId];
    const lvl = plot.level || 1;
    const baseDur = computeBuildingDurationMs(bId, lvl);
    const demolishDur = Math.max(2000, Math.floor(baseDur * (CANCEL_CLEANUP_TIME_RATIO || 0.50)));
    const salvage = preview.salvage;

    const queueItem = {
      queueItemId: 'demolish_' + city.id + '_p' + plot.plotIndex + '_' + simTimeMs + '_' + playerQueue.length,
      ownerPlayerId: execPlayerId,
      cityId: city.id,
      cityName: city.name,
      plotIndex: plot.plotIndex,
      buildingId: bId,
      buildingName: bDef ? bDef.name : bId,
      type: 'demolish',
      previousLevel: lvl,
      durationMs: demolishDur,
      salvage: salvage,
      confirmedSnapshot: preview.snapshot,
      status: 'queued',
      blockedReason: null,
      paid: true,
      jobId: null,
      startSimTimeMs: null,
      dueSimTimeMs: null
    };

    plot.demolishing = true;
    playerQueue.push(queueItem);
    activatePlayerConstructionQueue(execPlayerId, state, scheduler, eventStream);

    return accept({ queueItem: queueItem, salvage: salvage, preview: preview });
  }

  // ---------------------------------------------------------------------------
  // 8C. CONFIRM DEMOLISH COMPLETION (MC-038 Re-Confirm After Worsened Consequences)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.CONFIRM_DEMOLISH_COMPLETION) {
    const cRes = resolveExecCityResult();
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;
    const playerQueue = ensurePlayerConstructionQueue(state, execPlayerId);
    const qId = typeof payload.queueItemId === 'string' ? payload.queueItemId.trim() : '';
    let qItem = null;
    if (qId) {
      qItem = playerQueue.find(function(q) { return q && q.queueItemId === qId; }) || null;
    } else if (typeof payload.plotIndex === 'number') {
      qItem = playerQueue.find(function(q) { return q && q.cityId === city.id && q.plotIndex === payload.plotIndex && q.status === 'awaiting_confirmation'; }) || null;
    }
    if (!qItem || qItem.cityId !== city.id || qItem.type !== 'demolish' || qItem.status !== 'awaiting_confirmation') {
      return reject('No demolition awaiting confirmation found for target plot in ' + city.name);
    }

    const livePreview = previewBuildingDemolition(state, city.id, qItem.plotIndex, execPlayerId);
    if (!livePreview.ok || !livePreview.canDemolish) {
      return reject(livePreview.reason || 'Building can no longer be demolished');
    }
    const refSnap = payload.confirmedSnapshot || (qItem.pendingPreview && qItem.pendingPreview.snapshot) || qItem.confirmedSnapshot || null;
    const worsenCheck = didDemolitionConsequencesWorsen(refSnap, livePreview);
    if (worsenCheck.worsened) {
      qItem.pendingPreview = livePreview;
      qItem.worsenedReasons = worsenCheck.reasons;
      qItem.blockedReason = 'Demolition consequences worsened: ' + worsenCheck.reasons.join('; ');
      syncAllCityBuildQueueMirrors(state);
      return reject('Demolition consequences worsened again since re-preview: ' + worsenCheck.reasons.join('; '), {
        code: 'STALE_CONFIRMATION',
        preview: livePreview,
        worsenedReasons: worsenCheck.reasons
      });
    }

    resolveBuildingDemolishJob({
      jobId: 'confirm_demolish_' + qItem.queueItemId,
      jobType: 'CITY_BUILDING_DEMOLISH_COMPLETE',
      dueSimTimeMs: simTimeMs,
      payload: {
        cityId: city.id,
        ownerPlayerId: execPlayerId,
        queueItemId: qItem.queueItemId,
        plotIndex: qItem.plotIndex,
        buildingId: qItem.buildingId,
        actionType: 'demolish',
        previousLevel: qItem.previousLevel || 1,
        salvage: livePreview.salvage || qItem.salvage,
        confirmedSnapshot: livePreview.snapshot,
        bypassConfirmationCheck: true
      }
    }, state, scheduler, eventStream);

    return accept({
      completed: true,
      cityId: city.id,
      plotIndex: qItem.plotIndex,
      buildingId: qItem.buildingId,
      preview: livePreview
    });
  }

  // ---------------------------------------------------------------------------
  // 9. RECRUIT HERO (Real-Time 60s Training in Recruitment Queue)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.RECRUIT_HERO) {
    const cRes = resolveExecCityResult();
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;
    const classId = payload.classId || 'adventurer';
    const eligibility = evaluateHeroRecruitmentEligibility(city, world, classId);
    if (!eligibility.eligible) {
      return reject(eligibility.reason);
    }

    if (!Array.isArray(city.recruitmentQueue)) {
      city.recruitmentQueue = [];
    }

    const classDef = eligibility.classDef;
    city.stockpile.gold -= classDef.costGold;
    city.stockpile.food -= classDef.costFood;

    const heroIndex = (world.heroes || []).length + city.recruitmentQueue.length + 1;
    const heroName = String(payload.heroName || (classDef.name + ' #' + heroIndex)).trim();
    const recruitDurMs = classDef.durationMs || BASE_HERO_RECRUIT_DURATION_MS;
    const queueItem = {
      queueItemId: 'rec_' + city.id + '_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
      cityId: city.id,
      classId: classDef.classId,
      className: classDef.name,
      heroName: heroName,
      costGold: classDef.costGold,
      costFood: classDef.costFood,
      durationMs: recruitDurMs,
      status: 'queued',
      jobId: null,
      startSimTimeMs: null,
      dueSimTimeMs: null
    };

    city.recruitmentQueue.push(queueItem);
    activateNextCityRecruitQueueItem(city, state, scheduler);

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.HERO_RECRUIT_STARTED, {
        cityId: city.id,
        classId: classDef.classId,
        heroName: heroName,
        durationMs: recruitDurMs
      }, simTimeMs);
    }

    return accept({
      queueItem: queueItem,
      stockpile: city.stockpile
    });
  }

  // ---------------------------------------------------------------------------
  // 9A2. RECRUIT EXPANSION SETTLER (Civic Lv 5 + Expansion I — WP-D / MC-040 / MC-041 / MC-047)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.RECRUIT_SETTLER) {
    const cRes = resolveExecCityResult();
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;

    const adm = evaluateSettlerRecruitmentAdmission(state, city, execPlayerId);
    if (!adm.eligible) {
      return reject(adm.reason || 'Settler recruitment requirements are not met');
    }

    if (!Array.isArray(city.recruitmentQueue)) {
      city.recruitmentQueue = [];
    }

    const qId = (runtime && runtime.idGen && typeof runtime.idGen.nextId === 'function')
      ? runtime.idGen.nextId('settler_rec_' + city.id, {})
      : ('settler_rec_' + city.id + '_' + simTimeMs + '_' + city.recruitmentQueue.length + '_' + Math.floor(Math.random() * 10000));
    const unitName = String(payload.unitName || 'Pioneer Settler').trim() || 'Pioneer Settler';

    // Reserves expansion entitlement slot immediately; debits ZERO resources and ZERO population until job start!
    const queueItem = {
      queueItemId: qId,
      itemKind: 'expansion_unit',
      unitType: 'settler',
      expansionRole: 'settler',
      ownerPlayerId: execPlayerId,
      cityId: city.id,
      unitName: unitName,
      durationMs: SETTLER_RECRUIT_DURATION_MS || 14400000,
      status: 'queued',
      blockedReason: null,
      paid: false,
      populationConsumed: 0,
      lockedCost: null,
      lockedDurationMs: null,
      otherCommitmentsAtStart: null,
      jobId: null,
      startSimTimeMs: null,
      dueSimTimeMs: null
    };

    city.recruitmentQueue.push(queueItem);
    activateNextCityRecruitQueueItem(city, state, scheduler, eventStream);

    return accept({
      cityId: city.id,
      queueItem: queueItem,
      stockpile: city.stockpile,
      population: city.population
    });
  }

  // ---------------------------------------------------------------------------
  // 9B. CANCEL RECRUITMENT (Hero or Expansion Settler — Prorated Resource Refund)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.CANCEL_RECRUITMENT) {
    const cRes = resolveExecCityResult();
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;
    if (!city || !Array.isArray(city.recruitmentQueue) || city.recruitmentQueue.length === 0) {
      return reject('No queued recruitment item to cancel');
    }

    const qId = payload.queueItemId;
    const idx = qId
      ? city.recruitmentQueue.findIndex(function(q) { return q && q.queueItemId === qId; })
      : city.recruitmentQueue.length - 1;

    if (idx === -1) return reject('Recruitment item not found');
    const removed = city.recruitmentQueue.splice(idx, 1)[0];

    if (isExpansionRecruitmentJob(removed)) {
      let refundRatio = 0;
      let refundedResources = {};
      if (removed.status === 'training') {
        if (removed.jobId && scheduler) {
          scheduler.cancelJob(removed.jobId);
        }
        if (removed.paid && removed.lockedCost) {
          const elapsed = Math.max(0, simTimeMs - (removed.startSimTimeMs || simTimeMs));
          const totalDur = Math.max(1, removed.lockedDurationMs || removed.durationMs || SETTLER_RECRUIT_DURATION_MS || 14400000);
          refundRatio = Math.max(0, Math.min(1, 1.0 - (elapsed / totalDur)));
          const refMap = {};
          const cKeys = Object.keys(removed.lockedCost);
          for (let ck = 0; ck < cKeys.length; ck++) {
            const amt = Math.floor((removed.lockedCost[cKeys[ck]] || 0) * refundRatio);
            if (amt > 0) refMap[cKeys[ck]] = amt;
          }
          if (Object.keys(refMap).length > 0) {
            const creditRes = creditCityResourcesAccounted(city, refMap, {
              respectCaps: true,
              reason: 'settler_recruit_cancel_refund',
              jobId: removed.queueItemId,
              facilityId: 'meeting_hall',
              eventStream: eventStream,
              simTimeMs: simTimeMs
            });
            refundedResources = (creditRes && creditRes.ok) ? creditRes.credited : {};
          }
        }
      }

      // Note: Population consumed at start (2 pop) is NOT refunded (no population refund convention exists;
      // per MC-D1.3 packet guardrails, population refund is not invented without owner decision).
      activateNextCityRecruitQueueItem(city, state, scheduler, eventStream);

      if (eventStream) {
        eventStream.publish(STREAM_TOPICS.SETTLER_RECRUIT_CANCELLED, {
          cityId: city.id,
          queueItemId: removed.queueItemId,
          unitName: removed.unitName,
          wasPaid: Boolean(removed.paid),
          refundRatio: refundRatio,
          refunded: refundedResources
        }, simTimeMs);
      }

      return accept({
        cancelled: removed,
        refundRatio: refundRatio,
        refunded: refundedResources,
        populationRefunded: 0,
        stockpile: city.stockpile
      });
    }

    let refundRatio = 1.0;
    if (removed.status === 'training') {
      if (removed.jobId && scheduler) {
        scheduler.cancelJob(removed.jobId);
      }
      const elapsed = Math.max(0, simTimeMs - (removed.startSimTimeMs || simTimeMs));
      const totalDur = Math.max(1, removed.durationMs || BASE_HERO_RECRUIT_DURATION_MS);
      refundRatio = Math.max(0, Math.min(1, 1.0 - (elapsed / totalDur)));
    }

    const refGold = Math.floor((removed.costGold || 0) * refundRatio);
    const refFood = Math.floor((removed.costFood || 0) * refundRatio);
    creditCityResourcesAccounted(city, { gold: refGold, food: refFood }, {
      respectCaps: true,
      reason: 'hero_recruit_cancel_refund',
      jobId: removed.queueItemId,
      eventStream: eventStream,
      simTimeMs: simTimeMs
    });

    // Start next recruitment item if front was cancelled
    activateNextCityRecruitQueueItem(city, state, scheduler, eventStream);

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.HERO_RECRUIT_CANCEL, {
        cityId: city.id,
        classId: removed.classId,
        heroName: removed.heroName,
        refundGold: refGold,
        refundFood: refFood,
        refundRatio: refundRatio
      }, simTimeMs);
    }

    return accept({
      cancelled: removed,
      refundGold: refGold,
      refundFood: refFood,
      stockpile: city.stockpile
    });
  }

  // ---------------------------------------------------------------------------
  // 9B1. MILITARY TROOP RECRUITMENT, UPGRADING, CANCELLATION & DISBANDING (Task 05A / C2 / C3)
  // One shared city military queue (city.troopTrainingQueue) for both recruit & upgrade jobs.
  // ---------------------------------------------------------------------------
  function deductBarracksTroopsAtLevel(ownerId, cityId, troopDefId, level, qty) {
    if (!Array.isArray(world.troopGroups)) return false;
    let remaining = qty;
    for (let i = world.troopGroups.length - 1; i >= 0 && remaining > 0; i--) {
      const g = world.troopGroups[i];
      if (!g || g.ownerPlayerId !== ownerId || g.locationType !== TROOP_LOCATION_TYPES.BARRACKS) continue;
      if (g.locationId !== cityId || g.troopDefId !== troopDefId || (g.level || 1) !== level) continue;
      const take = Math.min(g.count || 0, remaining);
      if (take > 0) {
        g.count -= take;
        remaining -= take;
        if (g.count <= 0) {
          world.troopGroups.splice(i, 1);
        }
      }
    }
    return remaining === 0;
  }

  if (cmdType === COMMAND_TYPES.TRAIN_TROOPS) {
    const city = resolveExecCity();
    if (!city) {
      return reject('You must found a Bastion City before training military troops');
    }
    if (city.ownerPlayerId && city.ownerPlayerId !== execPlayerId) {
      return reject('You do not control this city');
    }

    const troopDef = getTroopDefinition(payload.troopDefId);
    if (!troopDef) {
      return reject('Unknown troop type: ' + payload.troopDefId);
    }

    const rawQty = payload.quantity !== undefined ? Number(payload.quantity) : 1;
    if (!isFinite(rawQty) || rawQty < 1 || Math.floor(rawQty) !== rawQty) {
      return reject('Training quantity must be a positive whole number');
    }
    const quantity = Math.floor(rawQty);

    const missingPrereqs = getMissingTroopPrerequisites(city, troopDef);
    if (missingPrereqs.length > 0) {
      const reqText = missingPrereqs.map(function(m) { return m.buildingName + ' Lv ' + m.requiredLevel; }).join(', ');
      return reject('Requires ' + reqText + ' to recruit ' + troopDef.name);
    }

    const maxUnlockedLevel = getTroopMaxUnlockedLevel(city, troopDef);
    const rawLevel = (payload.level !== undefined && payload.level !== null) ? Number(payload.level) : maxUnlockedLevel;
    if (!isFinite(rawLevel) || Math.floor(rawLevel) !== rawLevel || rawLevel < 1 || rawLevel > maxUnlockedLevel) {
      return reject(troopDef.name + ' Lv ' + rawLevel + ' is not unlocked (Max unlocked: Lv ' + maxUnlockedLevel + ')');
    }
    const targetLevel = Math.floor(rawLevel);

    if (!Array.isArray(city.troopTrainingQueue)) {
      city.troopTrainingQueue = [];
    }
    const maxSlots = city.maxTroopQueueSlots || BASE_TROOP_QUEUE_LIMIT || 3;
    if (city.troopTrainingQueue.length >= maxSlots) {
      return reject('Barracks military queue is full (' + city.troopTrainingQueue.length + '/' + maxSlots + ')');
    }

    const usage = getCityTroopCapacityUsage(world, city);
    const neededCap = quantity * (troopDef.capacityWeight || 1);
    if (usage.totalUsed + neededCap > usage.maxCapacity) {
      return reject('Insufficient Barracks troop capacity (' + usage.totalUsed + '/' + usage.maxCapacity + ', need +' + neededCap + ')');
    }

    const unitCostMap = computeTroopCostForLevel(troopDef, targetLevel);
    const costKeys = Object.keys(unitCostMap);
    for (let ck = 0; ck < costKeys.length; ck++) {
      const resKey = costKeys[ck];
      const need = (unitCostMap[resKey] || 0) * quantity;
      if (need > 0 && (city.stockpile[resKey] || 0) < need) {
        return reject('Insufficient ' + resKey + ' to recruit ' + quantity + '× ' + troopDef.name + ' Lv ' + targetLevel + ' (Need ' + need + ')');
      }
    }

    const costPerUnit = {};
    for (let ck = 0; ck < costKeys.length; ck++) {
      const resKey = costKeys[ck];
      const unitAmt = unitCostMap[resKey] || 0;
      if (unitAmt > 0) {
        costPerUnit[resKey] = unitAmt;
        city.stockpile[resKey] = (city.stockpile[resKey] || 0) - (unitAmt * quantity);
      }
    }

    const durPerUnit = computeTroopTrainingDurationMs(city, troopDef, targetLevel);
    const totalDur = durPerUnit * quantity;
    const queueItem = {
      queueItemId: 'ttrain_' + city.id + '_' + troopDef.id + '_lv' + targetLevel + '_' + simTimeMs + '_' + Math.floor(Math.random() * 10000),
      cityId: city.id,
      jobKind: 'recruit',
      troopDefId: troopDef.id,
      troopName: troopDef.name,
      level: targetLevel,
      quantity: quantity,
      completedCount: 0,
      costPerUnit: costPerUnit,
      durationMsPerUnit: durPerUnit,
      totalDurationMs: totalDur,
      batchModelVersion: 2,
      status: 'queued',
      jobId: null,
      startSimTimeMs: null,
      dueSimTimeMs: null
    };

    city.troopTrainingQueue.push(queueItem);
    activateNextCityTroopQueueItem(city, state, scheduler);

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.TROOP_TRAINING_STARTED, {
        cityId: city.id,
        queueItemId: queueItem.queueItemId,
        troopDefId: troopDef.id,
        troopName: troopDef.name,
        level: targetLevel,
        quantity: quantity,
        durationMsPerUnit: durPerUnit
      }, simTimeMs);
    }

    evaluateTaskDAG(state, eventStream);

    return accept({
      queueItem: queueItem,
      stockpile: city.stockpile
    });
  }

  if (cmdType === COMMAND_TYPES.UPGRADE_TROOPS) {
    const city = resolveExecCity();
    if (!city) {
      return reject('You must found a Bastion City before upgrading military troops');
    }
    const ownerId = execPlayerId;
    if (city.ownerPlayerId && city.ownerPlayerId !== ownerId) {
      return reject('You do not control this city');
    }

    const troopDef = getTroopDefinition(payload.troopDefId);
    if (!troopDef) {
      return reject('Unknown troop type: ' + payload.troopDefId);
    }

    const missingPrereqs = getMissingTroopPrerequisites(city, troopDef);
    if (missingPrereqs.length > 0) {
      const reqText = missingPrereqs.map(function(m) { return m.buildingName + ' Lv ' + m.requiredLevel; }).join(', ');
      return reject('Requires ' + reqText + ' to upgrade ' + troopDef.name);
    }

    const maxUnlockedLevel = getTroopMaxUnlockedLevel(city, troopDef);
    const fromLevel = Math.floor(Number(payload.fromLevel || 0));
    const toLevel = (payload.toLevel !== undefined && payload.toLevel !== null)
      ? Math.floor(Number(payload.toLevel))
      : maxUnlockedLevel;
    if (!isFinite(fromLevel) || !isFinite(toLevel) || fromLevel < 1 || toLevel <= fromLevel || toLevel > maxUnlockedLevel) {
      return reject('Invalid upgrade levels (Lv ' + fromLevel + ' -> Lv ' + toLevel + '; max unlocked: Lv ' + maxUnlockedLevel + ')');
    }

    const rawQty = payload.quantity !== undefined ? Number(payload.quantity) : 1;
    if (!isFinite(rawQty) || rawQty < 1 || Math.floor(rawQty) !== rawQty) {
      return reject('Upgrade quantity must be a positive whole number');
    }
    const quantity = Math.floor(rawQty);

    if (!Array.isArray(city.troopTrainingQueue)) {
      city.troopTrainingQueue = [];
    }
    const maxSlots = city.maxTroopQueueSlots || BASE_TROOP_QUEUE_LIMIT || 3;
    if (city.troopTrainingQueue.length >= maxSlots) {
      return reject('Barracks military queue is full (' + city.troopTrainingQueue.length + '/' + maxSlots + ')');
    }

    const availableAtLevel = getCityTroopCountAtLevel(world, city.id, troopDef.id, fromLevel);
    if (availableAtLevel < quantity) {
      return reject('Only ' + availableAtLevel + '× ' + troopDef.name + ' Lv ' + fromLevel + ' available in Barracks');
    }

    const upgCostMap = computeTroopUpgradeCost(troopDef, fromLevel, toLevel);
    const costKeys = Object.keys(upgCostMap);
    for (let ck = 0; ck < costKeys.length; ck++) {
      const resKey = costKeys[ck];
      const need = (upgCostMap[resKey] || 0) * quantity;
      if (need > 0 && (city.stockpile[resKey] || 0) < need) {
        return reject('Insufficient ' + resKey + ' to upgrade ' + quantity + '× ' + troopDef.name + ' (Need ' + need + ')');
      }
    }

    // Atomic reservation: deduct source troops & upgrade resources together
    const deducted = deductBarracksTroopsAtLevel(ownerId, city.id, troopDef.id, fromLevel, quantity);
    if (!deducted) {
      return reject('Unable to reserve source troops for upgrade');
    }

    const costPerUnit = {};
    for (let ck = 0; ck < costKeys.length; ck++) {
      const resKey = costKeys[ck];
      const unitAmt = upgCostMap[resKey] || 0;
      if (unitAmt > 0) {
        costPerUnit[resKey] = unitAmt;
        city.stockpile[resKey] = (city.stockpile[resKey] || 0) - (unitAmt * quantity);
      }
    }

    const durPerUnit = computeTroopUpgradeDurationMs(city, troopDef, fromLevel, toLevel);
    const totalDur = durPerUnit * quantity;
    const queueItem = {
      queueItemId: 'tupg_' + city.id + '_' + troopDef.id + '_' + fromLevel + 'to' + toLevel + '_' + simTimeMs + '_' + Math.floor(Math.random() * 10000),
      cityId: city.id,
      jobKind: 'upgrade',
      troopDefId: troopDef.id,
      troopName: troopDef.name,
      fromLevel: fromLevel,
      toLevel: toLevel,
      quantity: quantity,
      completedCount: 0,
      costPerUnit: costPerUnit,
      durationMsPerUnit: durPerUnit,
      totalDurationMs: totalDur,
      batchModelVersion: 2,
      status: 'queued',
      jobId: null,
      startSimTimeMs: null,
      dueSimTimeMs: null
    };

    city.troopTrainingQueue.push(queueItem);
    activateNextCityTroopQueueItem(city, state, scheduler);

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.TROOP_UPGRADE_STARTED, {
        cityId: city.id,
        queueItemId: queueItem.queueItemId,
        troopDefId: troopDef.id,
        troopName: troopDef.name,
        fromLevel: fromLevel,
        toLevel: toLevel,
        quantity: quantity,
        durationMsPerUnit: durPerUnit
      }, simTimeMs);
    }

    return accept({
      queueItem: queueItem,
      stockpile: city.stockpile
    });
  }

  if (cmdType === COMMAND_TYPES.CANCEL_TROOP_TRAINING || cmdType === COMMAND_TYPES.CANCEL_TROOP_UPGRADE) {
    const cRes = resolveExecCityResult();
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;
    if (!city || !Array.isArray(city.troopTrainingQueue) || city.troopTrainingQueue.length === 0) {
      return reject('No queued military job to cancel');
    }

    const qId = payload.queueItemId;
    const idx = qId
      ? city.troopTrainingQueue.findIndex(function(q) { return q && q.queueItemId === qId; })
      : city.troopTrainingQueue.length - 1;

    if (idx === -1) return reject('Military queue item not found');
    const removed = city.troopTrainingQueue.splice(idx, 1)[0];
    const isUpgrade = removed.jobKind === 'upgrade';
    const remainingTotal = Math.max(0, (removed.quantity || 0) - (removed.completedCount || 0));

    let refundFactor = remainingTotal;
    const isActive = (removed.status === 'training' || removed.status === 'upgrading');
    if (isActive && remainingTotal > 0) {
      if (removed.jobId && scheduler) {
        scheduler.cancelJob(removed.jobId);
      }
      // GD09-11 / D-01: Whole-batch cancellation refund prorated by remaining authoritative time
      const totalDur = Math.max(1, removed.totalDurationMs || ((removed.durationMsPerUnit || 8000) * remainingTotal));
      const remMs = (typeof removed.dueSimTimeMs === 'number' && isFinite(removed.dueSimTimeMs))
        ? Math.max(0, removed.dueSimTimeMs - simTimeMs)
        : Math.max(0, totalDur - Math.max(0, simTimeMs - (removed.startSimTimeMs || simTimeMs)));
      const remRatio = Math.max(0, Math.min(1, remMs / totalDur));
      refundFactor = remainingTotal * remRatio;
    }

    // Conservation rule: if cancelling an upgrade, return all remaining un-upgraded source troops to fromLevel
    if (isUpgrade && remainingTotal > 0) {
      const ownerIdForReturn = getCityOwnerPlayerId(city, state) || execPlayerId;
      addBarracksTroopsAtLevel(world, ownerIdForReturn, city.id, removed.troopDefId, removed.fromLevel || 1, remainingTotal, simTimeMs);
    }
    const refunded = {};
    const costKeys = Object.keys(removed.costPerUnit || {});
    for (let ck = 0; ck < costKeys.length; ck++) {
      const resKey = costKeys[ck];
      const refAmt = Math.floor((removed.costPerUnit[resKey] || 0) * refundFactor);
      if (refAmt > 0) {
        city.stockpile[resKey] = (city.stockpile[resKey] || 0) + refAmt;
        refunded[resKey] = refAmt;
      }
    }

    activateNextCityTroopQueueItem(city, state, scheduler);

    if (eventStream) {
      eventStream.publish(isUpgrade ? STREAM_TOPICS.TROOP_UPGRADE_CANCELLED : STREAM_TOPICS.TROOP_TRAINING_CANCELLED, {
        cityId: city.id,
        troopDefId: removed.troopDefId,
        troopName: removed.troopName,
        fromLevel: removed.fromLevel || null,
        toLevel: removed.toLevel || null,
        level: removed.level || null,
        completedCount: removed.completedCount || 0,
        cancelledCount: remainingTotal,
        refunded: refunded
      }, simTimeMs);
    }

    return accept({
      cancelled: removed,
      cancelledCount: remainingTotal,
      refunded: refunded,
      stockpile: city.stockpile
    });
  }

  if (cmdType === COMMAND_TYPES.DISBAND_TROOPS) {
    if (!Array.isArray(world.troopGroups)) {
      return reject('No Barracks troop groups exist');
    }
    const ownerId = execPlayerId;
    const targetCity = resolveExecCity();

    // Support disbanding by (troopDefId, level, quantity) across multiple groups OR by explicit troopGroupId
    if (payload.troopDefId && payload.level !== undefined) {
      const city = targetCity;
      if (!city) return reject('City not found');
      const lvl = Math.floor(Number(payload.level || 1));
      const available = getCityTroopCountAtLevel(world, city.id, payload.troopDefId, lvl);
      if (available <= 0) return reject('No matching Barracks troops found at Lv ' + lvl);
      const reqQty = payload.quantity !== undefined ? Math.floor(Number(payload.quantity)) : available;
      if (isNaN(reqQty) || reqQty < 1 || reqQty > available) {
        return reject('Invalid disband quantity (must be between 1 and ' + available + ')');
      }
      deductBarracksTroopsAtLevel(ownerId, city.id, payload.troopDefId, lvl, reqQty);
      const remaining = getCityTroopCountAtLevel(world, city.id, payload.troopDefId, lvl);
      if (eventStream) {
        eventStream.publish(STREAM_TOPICS.TROOPS_DISBANDED, {
          troopDefId: payload.troopDefId,
          level: lvl,
          cityId: city.id,
          disbandedCount: reqQty,
          remainingCount: remaining
        }, simTimeMs);
      }
      return accept({
        troopDefId: payload.troopDefId,
        level: lvl,
        disbandedCount: reqQty,
        remainingCount: remaining
      });
    }

    const gIdx = world.troopGroups.findIndex(function(g) { return g && g.id === payload.troopGroupId; });
    if (gIdx === -1) return reject('Troop group not found');

    const group = world.troopGroups[gIdx];
    if (group.ownerPlayerId && group.ownerPlayerId !== ownerId) {
      return reject('You do not own this troop group');
    }
    if (targetCity && group.locationId && group.locationId !== targetCity.id) {
      return reject('Troop group does not belong to the targeted city');
    }
    if (group.locationType !== TROOP_LOCATION_TYPES.BARRACKS) {
      return reject('Only Barracks troops can be disbanded from the Barracks');
    }

    const reqQty = payload.quantity !== undefined ? Math.floor(Number(payload.quantity)) : group.count;
    if (isNaN(reqQty) || reqQty < 1 || reqQty > group.count) {
      return reject('Invalid disband quantity (must be between 1 and ' + group.count + ')');
    }

    group.count -= reqQty;
    const removedGroup = group.count <= 0;
    if (removedGroup) {
      world.troopGroups.splice(gIdx, 1);
    }

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.TROOPS_DISBANDED, {
        troopGroupId: group.id,
        troopDefId: group.troopDefId,
        level: group.level || 1,
        cityId: group.locationId,
        disbandedCount: reqQty,
        remainingCount: removedGroup ? 0 : group.count
      }, simTimeMs);
    }

    return accept({
      troopGroupId: group.id,
      troopDefId: group.troopDefId,
      level: group.level || 1,
      disbandedCount: reqQty,
      remainingCount: removedGroup ? 0 : group.count
    });
  }

  // ---------------------------------------------------------------------------
  // 9B1b. FIELD ARMY DEPLOYMENT, REDIRECTION & RETURN POLICY (Task 05B-1)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.DEPLOY_ARMY) {
    const cRes = resolveExecCityResult(payload.homeCityId !== undefined ? payload.homeCityId : undefined);
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;
    if (!city) {
      return reject('You must found a Bastion City before deploying a Field Army');
    }
    const ownerId = getCanonicalPlayerId(state);
    if (city.ownerPlayerId && city.ownerPlayerId !== ownerId) {
      return reject('You do not control this city');
    }

    // Optional military target assignment (Task 05B-2)
    let militaryTarget = null;
    if (payload.targetId) {
      militaryTarget = getMilitaryTargetById(ow, payload.targetId);
      if (!militaryTarget) {
        return reject('Military target not found on Overworld');
      }
      const isTargetDiscovered = Boolean(
        militaryTarget.discovered ||
        (ow.explored && ow.explored[militaryTarget.y] && ow.explored[militaryTarget.y][militaryTarget.x])
      );
      if (!isTargetDiscovered) {
        return reject('Explore the Overworld to discover ' + militaryTarget.name + ' before deploying an army there');
      }
      if (militaryTarget.status === MILITARY_TARGET_STATUS.CLEARED) {
        return reject(militaryTarget.name + ' has already been cleared');
      }
    }

    const targetX = militaryTarget ? militaryTarget.x : Number(payload.targetX);
    const targetY = militaryTarget ? militaryTarget.y : Number(payload.targetY);
    if (!isFinite(targetX) || !isFinite(targetY) || Math.floor(targetX) !== targetX || Math.floor(targetY) !== targetY) {
      return reject('Invalid target coordinates for deployment');
    }
    if (!isInOverworldBounds(ow, targetX, targetY) || !isOverworldTilePassable(ow, targetX, targetY)) {
      return reject('Target hex (' + targetX + ', ' + targetY + ') is impassable or out of bounds');
    }
    if (targetX === city.x && targetY === city.y) {
      return reject('Select a destination outside the home city to deploy a Field Army');
    }

    const path = findOverworldPath(ow, city.x, city.y, targetX, targetY);
    if (!path || path.length === 0) {
      return reject('No passable hex route from ' + city.name + ' to (' + targetX + ', ' + targetY + ')');
    }

    const rawTroops = Array.isArray(payload.troops) ? payload.troops : [];
    if (rawTroops.length === 0) {
      return reject('Select at least one troop to deploy');
    }

    // Aggregate & validate all requested (troopDefId, level) quantities BEFORE mutating any state
    const aggregatedMap = {};
    const aggregatedList = [];
    let totalTroops = 0;
    for (let i = 0; i < rawTroops.length; i++) {
      const entry = rawTroops[i];
      if (!entry) continue;
      const td = getTroopDefinition(entry.troopDefId);
      if (!td) return reject('Unknown troop type in deployment: ' + entry.troopDefId);
      const lvl = Math.floor(Number(entry.level || 1));
      const qty = Number(entry.quantity);
      if (!isFinite(lvl) || lvl < 1 || !isFinite(qty) || qty < 1 || Math.floor(qty) !== qty) {
        return reject('Invalid troop level or quantity in deployment');
      }
      const key = td.id + ':' + lvl;
      if (!aggregatedMap[key]) {
        aggregatedMap[key] = { troopDefId: td.id, level: lvl, quantity: 0 };
        aggregatedList.push(aggregatedMap[key]);
      }
      aggregatedMap[key].quantity += Math.floor(qty);
      totalTroops += Math.floor(qty);
    }

    if (totalTroops <= 0) {
      return reject('Select at least one troop to deploy');
    }

    for (let i = 0; i < aggregatedList.length; i++) {
      const req = aggregatedList[i];
      const available = getCityTroopCountAtLevel(world, city.id, req.troopDefId, req.level);
      if (available < req.quantity) {
        return reject('Insufficient Barracks troops for ' + req.troopDefId + ' Lv ' + req.level + ' (need ' + req.quantity + ', have ' + available + ')');
      }
    }

    // Atomic transfer: deduct from Barracks & create Army-located troopGroups
    // Internal armyId is strictly monotonic & unique (never reused); displayNumber is the lowest
    // available positive integer among currently active deployed armies (Task 05B-1-C1).
    const existingArmies = (ow.units || []).filter(function(u) { return u && u.unitType === 'army'; }).length;
    const armySeq = existingArmies + 1;
    let armyId = 'army_' + armySeq + '_' + simTimeMs + '_' + Math.floor(Math.random() * 10000);
    let idSalt = 0;
    while ((ow.units || []).some(function(u) { return u && u.id === armyId; })) {
      idSalt++;
      armyId = 'army_' + armySeq + '_' + simTimeMs + '_' + Math.floor(Math.random() * 10000) + '_' + idSalt;
    }
    const displayNumber = allocateLowestArmyDisplayNumber(ow.units);
    if (!Array.isArray(world.troopGroups)) world.troopGroups = [];

    for (let i = 0; i < aggregatedList.length; i++) {
      const req = aggregatedList[i];
      deductBarracksTroopsAtLevel(ownerId, city.id, req.troopDefId, req.level, req.quantity);
      world.troopGroups.push({
        id: 'tg_' + armyId + '_' + req.troopDefId + '_lv' + req.level,
        ownerPlayerId: ownerId,
        troopDefId: req.troopDefId,
        count: req.quantity,
        level: req.level,
        xp: 0,
        condition: 100,
        locationType: TROOP_LOCATION_TYPES.ARMY,
        locationId: armyId,
        createdAtSimMs: simTimeMs
      });
    }

    const armyArch = UNIT_ARCHETYPES.army || { visionRadius: 4, maxHp: 100 };
    const stayDeployed = Boolean(payload.stayDeployed);
    const totalMs = path.reduce(function(sum, st) { return sum + (st.stepDurationMs || 3000); }, 0);
    const armyUnit = {
      id: armyId,
      ownerPlayerId: ownerId,
      unitType: 'army',
      displayNumber: displayNumber,
      name: 'Field Army #' + displayNumber,
      shortName: 'Army #' + displayNumber,
      homeCityId: city.id,
      x: city.x,
      y: city.y,
      hp: armyArch.maxHp || 100,
      maxHp: armyArch.maxHp || 100,
      visionRadius: armyArch.visionRadius || 4,
      canFoundCity: false,
      canEnterDungeon: false,
      alive: true,
      reintegrated: false,
      status: 'marching',
      stayDeployed: stayDeployed,
      objective: {
        id: 'obj_' + armyId + '_' + simTimeMs,
        type: militaryTarget ? ARMY_OBJECTIVE_TYPES.ENGAGE_TARGET : ARMY_OBJECTIVE_TYPES.PATROL_HEX,
        status: ARMY_OBJECTIVE_STATUS.TRAVELING,
        targetId: militaryTarget ? militaryTarget.id : null,
        targetName: militaryTarget ? militaryTarget.name : null,
        targetX: targetX,
        targetY: targetY,
        jobId: null,
        startSimTimeMs: simTimeMs,
        dueSimTimeMs: null
      },
      lastCombatResult: null,
      cargo: null,
      marchPlan: {
        intent: militaryTarget ? 'engage_target' : 'patrol_hex',
        targetId: militaryTarget ? militaryTarget.id : null,
        targetX: targetX,
        targetY: targetY,
        remainingPath: path,
        totalDurationMs: totalMs,
        activeJobId: null,
        stepStartSimTimeMs: simTimeMs,
        stepDueSimTimeMs: simTimeMs,
        fromX: city.x,
        fromY: city.y,
        toX: path[0].x,
        toY: path[0].y
      },
      createdAtSimMs: simTimeMs
    };

    if (!ow.units) ow.units = [];
    ow.units.push(armyUnit);
    ow.selectedUnitId = armyUnit.id;
    revealOverworldVision(ow, armyUnit.x, armyUnit.y, armyUnit.visionRadius, { simTimeMs: simTimeMs, eventStream: eventStream });
    scheduleNextMarchStep(armyUnit, state, scheduler);

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.ARMY_DEPLOYED, {
        armyId: armyUnit.id,
        displayNumber: armyUnit.displayNumber,
        armyName: armyUnit.shortName,
        homeCityId: city.id,
        homeCityName: city.name,
        targetId: militaryTarget ? militaryTarget.id : null,
        targetName: militaryTarget ? militaryTarget.name : null,
        objectiveType: armyUnit.objective.type,
        targetX: targetX,
        targetY: targetY,
        totalTroops: totalTroops,
        stayDeployed: stayDeployed
      }, simTimeMs);
    }

    return accept({
      armyId: armyUnit.id,
      displayNumber: armyUnit.displayNumber,
      army: armyUnit,
      targetId: militaryTarget ? militaryTarget.id : null,
      totalTroops: totalTroops,
      stepsCount: path.length
    });
  }

  if (cmdType === COMMAND_TYPES.REDIRECT_ARMY) {
    const ownerId = getCanonicalPlayerId(state);
    const army = (ow.units || []).find(function(u) {
      return u && u.alive && !u.reintegrated && u.unitType === 'army' && u.id === payload.armyId;
    });
    if (!army) return reject('Deployed Field Army not found');
    if (army.ownerPlayerId && army.ownerPlayerId !== ownerId) {
      return reject('You do not control this Field Army');
    }

    let militaryTarget = null;
    if (payload.targetId) {
      militaryTarget = getMilitaryTargetById(ow, payload.targetId);
      if (!militaryTarget) {
        return reject('Military target not found on Overworld');
      }
      const isTargetDiscovered = Boolean(
        militaryTarget.discovered ||
        (ow.explored && ow.explored[militaryTarget.y] && ow.explored[militaryTarget.y][militaryTarget.x])
      );
      if (!isTargetDiscovered) {
        return reject('Explore the Overworld to discover ' + militaryTarget.name + ' before assigning an army there');
      }
      if (militaryTarget.status === MILITARY_TARGET_STATUS.CLEARED) {
        return reject(militaryTarget.name + ' has already been cleared');
      }
    }

    const targetX = militaryTarget ? militaryTarget.x : Number(payload.targetX);
    const targetY = militaryTarget ? militaryTarget.y : Number(payload.targetY);
    if (!isFinite(targetX) || !isFinite(targetY) || Math.floor(targetX) !== targetX || Math.floor(targetY) !== targetY) {
      return reject('Invalid target coordinates for redirection');
    }
    if (!isInOverworldBounds(ow, targetX, targetY) || !isOverworldTilePassable(ow, targetX, targetY)) {
      return reject('Target hex (' + targetX + ', ' + targetY + ') is impassable or out of bounds');
    }

    const homeCity = (world.cities && army.homeCityId) ? world.cities[army.homeCityId] : null;
    if (!militaryTarget && homeCity && targetX === homeCity.x && targetY === homeCity.y) {
      const retRes = startArmyReturnHome(army, state, scheduler, simTimeMs, eventStream);
      if (!retRes || !retRes.ok) return reject((retRes && retRes.reason) || 'Unable to return home');
      return accept({ armyId: army.id, redirectedToReturnHome: true });
    }

    let path = [];
    if (army.x !== targetX || army.y !== targetY) {
      path = findOverworldPath(ow, army.x, army.y, targetX, targetY);
      if (!path || path.length === 0) {
        return reject('No passable hex route to (' + targetX + ', ' + targetY + ')');
      }
    }

    // Cancel active march or objective job and mark previous objective interrupted
    if (army.marchPlan && army.marchPlan.activeJobId && scheduler) {
      scheduler.cancelJob(army.marchPlan.activeJobId);
    }
    if (army.objective) {
      if (army.objective.jobId && scheduler) {
        scheduler.cancelJob(army.objective.jobId);
      }
      army.objective.status = ARMY_OBJECTIVE_STATUS.INTERRUPTED;
      army.objective.jobId = null;
    }

    if (typeof payload.stayDeployed === 'boolean') {
      army.stayDeployed = payload.stayDeployed;
    }

    army.objective = {
      id: 'obj_' + army.id + '_' + simTimeMs + '_' + Math.floor(Math.random() * 1000),
      type: militaryTarget ? ARMY_OBJECTIVE_TYPES.ENGAGE_TARGET : ARMY_OBJECTIVE_TYPES.PATROL_HEX,
      status: ARMY_OBJECTIVE_STATUS.ACCEPTED,
      targetId: militaryTarget ? militaryTarget.id : null,
      targetName: militaryTarget ? militaryTarget.name : null,
      targetX: targetX,
      targetY: targetY,
      jobId: null,
      startSimTimeMs: simTimeMs,
      dueSimTimeMs: null
    };

    if (path.length === 0) {
      army.marchPlan = null;
      handleArmyArrival(army, state, scheduler, simTimeMs, eventStream);
    } else {
      const totalMs = path.reduce(function(sum, st) { return sum + (st.stepDurationMs || 3000); }, 0);
      army.objective.status = ARMY_OBJECTIVE_STATUS.TRAVELING;
      army.marchPlan = {
        intent: militaryTarget ? 'engage_target' : 'patrol_hex',
        targetId: militaryTarget ? militaryTarget.id : null,
        targetX: targetX,
        targetY: targetY,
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
    }

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.ARMY_REDIRECTED, {
        armyId: army.id,
        armyName: army.shortName || army.name,
        targetId: militaryTarget ? militaryTarget.id : null,
        targetName: militaryTarget ? militaryTarget.name : null,
        objectiveType: army.objective.type,
        targetX: targetX,
        targetY: targetY,
        stayDeployed: Boolean(army.stayDeployed)
      }, simTimeMs);
    }

    return accept({
      armyId: army.id,
      targetId: militaryTarget ? militaryTarget.id : null,
      targetX: targetX,
      targetY: targetY,
      stayDeployed: Boolean(army.stayDeployed),
      stepsCount: path.length
    });
  }

  if (cmdType === COMMAND_TYPES.RETURN_ARMY_HOME) {
    const ownerId = getCanonicalPlayerId(state);
    const army = (ow.units || []).find(function(u) {
      return u && u.alive && !u.reintegrated && u.unitType === 'army' && u.id === payload.armyId;
    });
    if (!army) return reject('Deployed Field Army not found');
    if (army.ownerPlayerId && army.ownerPlayerId !== ownerId) {
      return reject('You do not control this Field Army');
    }
    const retRes = startArmyReturnHome(army, state, scheduler, simTimeMs, eventStream);
    if (!retRes || !retRes.ok) {
      return reject((retRes && retRes.reason) || 'Unable to begin return home');
    }
    return accept({ armyId: army.id, homeCityId: army.homeCityId, stepsCount: retRes.stepsCount || 0 });
  }

  if (cmdType === COMMAND_TYPES.SET_ARMY_RETURN_POLICY) {
    const ownerId = getCanonicalPlayerId(state);
    const army = (ow.units || []).find(function(u) {
      return u && u.alive && !u.reintegrated && u.unitType === 'army' && u.id === payload.armyId;
    });
    if (!army) return reject('Deployed Field Army not found');
    if (army.ownerPlayerId && army.ownerPlayerId !== ownerId) {
      return reject('You do not control this Field Army');
    }
    if (typeof payload.stayDeployed !== 'boolean') {
      return reject('stayDeployed must be a boolean');
    }
    army.stayDeployed = payload.stayDeployed;
    return accept({ armyId: army.id, stayDeployed: army.stayDeployed });
  }

  // ---------------------------------------------------------------------------
  // 9B2. EQUIP / UNEQUIP HERO EQUIPMENT (Shared Character Sheet Operations)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.EQUIP_HERO_ITEM) {
    const hero = (world.heroes || []).find(function(h) { return h.id === payload.heroId; });
    if (!hero) return reject('Hero not found');
    if (!isOwnedHero(hero)) return reject('Actor does not own hero "' + hero.id + '"');
    if (!Array.isArray(hero.bagGear)) hero.bagGear = [];
    if (!hero.equipment) hero.equipment = { weapon: null, armor: null, helm: null, boots: null, accessory: null, pickaxe: null };

    const itemIdx = hero.bagGear.findIndex(function(it) { return it.uid === payload.itemUid; });
    if (itemIdx === -1) return reject('Item not found in hero pack');
    const item = normalizeEquipmentItem(hero.bagGear.splice(itemIdx, 1)[0]);
    const slot = item.slot;
    if (!slot || !(slot in hero.equipment)) {
      hero.bagGear.push(item);
      return reject('Unsupported equipment slot: ' + slot);
    }

    const prev = hero.equipment[slot];
    if (prev) {
      hero.bagGear.push(prev);
    }
    hero.equipment[slot] = item;
    refreshHeroDerivedStats(hero);
    return accept({ heroId: hero.id, slot: slot, equipped: item, swappedOut: prev || null });
  }

  if (cmdType === COMMAND_TYPES.UNEQUIP_HERO_ITEM) {
    const hero = (world.heroes || []).find(function(h) { return h.id === payload.heroId; });
    if (!hero) return reject('Hero not found');
    if (!isOwnedHero(hero)) return reject('Actor does not own hero "' + hero.id + '"');
    const slot = payload.slot;
    if (slot === 'pickaxe') return reject('Pickaxe cannot be unequipped directly');
    if (!hero.equipment || !hero.equipment[slot]) return reject('No item equipped in ' + slot);
    if (!Array.isArray(hero.bagGear)) hero.bagGear = [];
    if (typeof hero.bagCapacity === 'number' && hero.bagCapacity > 0 && hero.bagGear.length >= hero.bagCapacity) {
      return reject('Hero pack is full (capacity ' + hero.bagCapacity + ')');
    }

    const removed = hero.equipment[slot];
    hero.equipment[slot] = null;
    if (!removed.uid || !hero.bagGear.some(function(g) { return g && g.uid === removed.uid; })) {
      hero.bagGear.push(removed);
    }
    refreshHeroDerivedStats(hero);
    return accept({ heroId: hero.id, slot: slot, unequipped: removed });
  }

  // ---------------------------------------------------------------------------
  // 9B3. PER-HERO UNIFIED QUICK-SLOT CONFIGURATION (AE-01)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.ASSIGN_HERO_QUICK_SLOT) {
    const hero = (world.heroes || []).find(function(h) { return h && h.id === payload.heroId; });
    if (!hero) return reject('Hero not found');
    const heroOwner = hero.ownerPlayerId || hero.ownerId || null;
    if (!heroOwner || (execPlayerId && heroOwner !== execPlayerId)) {
      return reject('Actor "' + (execPlayerId || 'unknown') + '" does not own hero "' + hero.id + '"');
    }
    if (payload.kind !== undefined && payload.kind !== null && payload.kind !== 'ability' && payload.kind !== 'item') {
      return reject('Invalid quick-slot kind "' + String(payload.kind) + '"');
    }
    const ctxId = payload.contextId || 'tactical_dungeon';
    const target = payload.kind === 'item'
      ? { kind: 'item', id: payload.id || payload.itemId }
      : { kind: 'ability', id: payload.id || payload.abilityId };
    const res = assignQuickSlot(hero, ctxId, payload.slotIndex, target);
    if (!res || !res.ok) return reject((res && res.reason) || 'Quick slot assignment rejected');
    return accept(res);
  }

  if (cmdType === COMMAND_TYPES.CLEAR_HERO_QUICK_SLOT) {
    const hero = (world.heroes || []).find(function(h) { return h && h.id === payload.heroId; });
    if (!hero) return reject('Hero not found');
    const heroOwner = hero.ownerPlayerId || hero.ownerId || null;
    if (!heroOwner || (execPlayerId && heroOwner !== execPlayerId)) {
      return reject('Actor "' + (execPlayerId || 'unknown') + '" does not own hero "' + hero.id + '"');
    }
    const res = clearQuickSlot(hero, payload.contextId || 'tactical_dungeon', payload.slotIndex);
    if (!res || !res.ok) return reject((res && res.reason) || 'Quick slot clear rejected');
    return accept(res);
  }

  if (cmdType === COMMAND_TYPES.SWAP_HERO_QUICK_SLOTS) {
    const hero = (world.heroes || []).find(function(h) { return h && h.id === payload.heroId; });
    if (!hero) return reject('Hero not found');
    const heroOwner = hero.ownerPlayerId || hero.ownerId || null;
    if (!heroOwner || (execPlayerId && heroOwner !== execPlayerId)) {
      return reject('Actor "' + (execPlayerId || 'unknown') + '" does not own hero "' + hero.id + '"');
    }
    const res = swapQuickSlots(hero, payload.contextId || 'tactical_dungeon', payload.idxA, payload.idxB);
    if (!res || !res.ok) return reject((res && res.reason) || 'Quick slot swap rejected');
    return accept(res);
  }

  if (cmdType === COMMAND_TYPES.AUTO_EQUIP_HERO) {
    const hero = (world.heroes || []).find(function(h) { return h.id === payload.heroId; });
    if (!hero) return reject('Hero not found');
    if (!isOwnedHero(hero)) return reject('Actor does not own hero "' + hero.id + '"');
    if (!Array.isArray(hero.bagGear)) hero.bagGear = [];
    if (!hero.equipment) hero.equipment = { weapon: null, armor: null, helm: null, boots: null, accessory: null, pickaxe: null };

    function scoreGear(it) {
      if (!it) return -1;
      normalizeEquipmentItem(it);
      return computeClassItemPreferenceScore(it, hero.classId);
    }

    const slots = ['weapon', 'armor', 'helm', 'boots', 'accessory', 'pickaxe'];
    let equippedCount = 0;
    for (let s = 0; s < slots.length; s++) {
      const sl = slots[s];
      const candidates = hero.bagGear.filter(function(g) { return g && g.slot === sl; });
      if (candidates.length === 0) continue;
      candidates.sort(function(a, b) { return scoreGear(b) - scoreGear(a); });
      const best = candidates[0];
      const cur = hero.equipment[sl];
      if (scoreGear(best) > scoreGear(cur)) {
        const idx = hero.bagGear.indexOf(best);
        if (idx !== -1) hero.bagGear.splice(idx, 1);
        hero.equipment[sl] = best;
        if (cur) hero.bagGear.push(cur);
        equippedCount++;
      }
    }
    refreshHeroDerivedStats(hero);
    return accept({ heroId: hero.id, equippedCount: equippedCount });
  }

  // ---------------------------------------------------------------------------
  // 9B3. HERO ROSTER MANAGEMENT (Dismiss Hero, Overall Leader, Garrison Party)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.DISMISS_HERO) {
    const heroIdx = (world.heroes || []).findIndex(function(h) { return h.id === payload.heroId; });
    if (heroIdx === -1) return reject('Hero not found in roster');
    const hero = world.heroes[heroIdx];
    if (!isOwnedHero(hero)) return reject('Actor does not own hero "' + hero.id + '"');
    const ownedCitiesDismiss = getOwnedCities(state, execPlayerId);
    let city = null;
    if (execCityId) {
      const explicitCityRes = resolveExecCityResult();
      if (!explicitCityRes.ok) return reject(explicitCityRes.reason);
      city = explicitCityRes.city;
    } else {
      city = ownedCitiesDismiss.find(function(c) { return isHeroPresentAtCity(world, c, hero); })
        || (hero.homeCityId && ownedCitiesDismiss.find(function(c) { return c.id === hero.homeCityId; }))
        || ownedCitiesDismiss[0]
        || null;
    }
    const activeLock = _cbGetHeroActivityLock(world, hero);
    if (activeLock && payload.confirmCancelTraining !== true) {
      return reject(hero.name + ' is currently committed to active training (' + (activeLock.courseName || activeLock.courseId) + '). Confirm training cancellation (0% refund) before dismissing.');
    }
    const progDismiss = ensureProgressionState(world);
    const primaryPidDismiss = getCanonicalPlayerId(state);
    const dismissHeroOwner = hero.ownerPlayerId || hero.ownerId || primaryPidDismiss;
    const dismissTrainQ = progDismiss ? getPlayerTrainingQueue(progDismiss, dismissHeroOwner, primaryPidDismiss) : null;
    if (activeLock && progDismiss && dismissTrainQ) {
      cancelTrainingItem(progDismiss, hero.id, activeLock.courseId, {
        queue: dismissTrainQ,
        queueEntryId: activeLock.queueEntryId || null,
        nowMs: simTimeMs,
        refundPolicy: REFUND_POLICIES.NONE,
        refundRatio: 0,
        stockpile: city ? city.stockpile : null,
        goldTreasury: 'stockpile'
      });
      if (hero.development) hero.development.activityLock = null;
    }
    if (dismissTrainQ && Array.isArray(dismissTrainQ.pendingItems)) {
      dismissTrainQ.pendingItems = dismissTrainQ.pendingItems.filter(function(p) {
        return !(p && p.subjectType === 'hero' && p.subjectId === hero.id);
      });
    }

    // Safely deposit all hero equipment & bag gear into City Vault Storage!
    if (city) {
      const dismissAtCity = isHeroPresentAtCity(world, city, hero);
      if (!city.storage || !Array.isArray(city.storage.items)) {
        city.storage = createInventoryContainer('city_storage_' + city.id, city.name + ' Vault Storage', CITY_STORAGE_BASE_CAPACITY || 200);
      }
      if (hero.equipment) {
        const eqKeys = Object.keys(hero.equipment);
        for (let i = 0; i < eqKeys.length; i++) {
          const it = hero.equipment[eqKeys[i]];
          if (it) {
            if (dismissAtCity) it.isSecured = true;
            city.storage.items.push(it);
          }
        }
      }
      if (Array.isArray(hero.bagGear)) {
        for (let i = 0; i < hero.bagGear.length; i++) {
          if (hero.bagGear[i]) {
            if (dismissAtCity) hero.bagGear[i].isSecured = true;
            city.storage.items.push(hero.bagGear[i]);
          }
        }
      }
    }

    world.heroes.splice(heroIdx, 1);

    // Remove Overworld unit led by this dismissed hero and reassign selection safely (HR-14 Issue A)
    if (ow && Array.isArray(ow.units)) {
      let dismissedSelected = false;
      const keptUnits = [];
      for (let u = 0; u < ow.units.length; u++) {
        const unit = ow.units[u];
        if (unit && unit.leaderHeroId === hero.id) {
          if (unit.marchPlan && unit.marchPlan.activeJobId && scheduler) {
            scheduler.cancelJob(unit.marchPlan.activeJobId);
          }
          if (ow.selectedUnitId === unit.id) {
            dismissedSelected = true;
          }
          continue;
        }
        keptUnits.push(unit);
      }
      ow.units = keptUnits;
      if (dismissedSelected) {
        const nextAlive = ow.units.find(function(u) { return u && u.alive; });
        ow.selectedUnitId = nextAlive ? nextAlive.id : null;
      }
    }

    // Remove from any party
    if (Array.isArray(world.parties)) {
      world.parties = world.parties.filter(function(pt) {
        if (Array.isArray(pt.memberHeroIds)) {
          pt.memberHeroIds = pt.memberHeroIds.filter(function(mid) { return mid !== hero.id; });
        }
        if (Array.isArray(pt.memberIds)) {
          pt.memberIds = pt.memberIds.filter(function(mid) { return mid !== hero.id; });
        }
        return pt.leaderHeroId !== hero.id;
      });
    }

    // Reassign Overall Leader if the dismissed hero was leader
    if (world.roster && world.roster.overallLeaderHeroId === hero.id) {
      world.roster.overallLeaderHeroId = world.heroes.length > 0 ? world.heroes[0].id : null;
    }

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.HERO_DISMISSED, {
        heroId: hero.id,
        heroName: hero.name
      }, simTimeMs);
    }
    return accept({ dismissedHeroId: hero.id, remainingHeroes: world.heroes.length });
  }

  if (cmdType === COMMAND_TYPES.SET_OVERALL_LEADER) {
    const hero = (world.heroes || []).find(function(h) { return h.id === payload.heroId; });
    if (!hero) return reject('Hero not found in roster');
    if (!world.roster) world.roster = { maxHeroes: BASE_MAX_HERO_ROSTER || 3, overallLeaderHeroId: null };
    world.roster.overallLeaderHeroId = hero.id;
    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.LEADER_CHANGED, {
        heroId: hero.id,
        heroName: hero.name
      }, simTimeMs);
    }
    return accept({ overallLeaderHeroId: hero.id });
  }

  if (cmdType === COMMAND_TYPES.ASSIGN_HERO_TO_PARTY) {
    const city = getPrimaryCity(state);
    if (!city) return reject('Requires an established City');
    const maxSize = computeMaxPartySize(city);
    const party = (world.parties || []).find(function(pt) { return pt.id === payload.partyId; });
    if (!party) return reject('Party not found');
    const hero = (world.heroes || []).find(function(h) { return h.id === payload.heroId; });
    if (!hero) return reject('Hero not found');
    const assignLock = _cbGetHeroActivityLock(world, hero);
    if (assignLock) {
      return reject(hero.name + ' is committed to active formal training and cannot join a field party');
    }
    if (!Array.isArray(party.memberIds)) party.memberIds = [];
    if (party.memberIds.indexOf(hero.id) !== -1) return reject('Hero is already in this party');
    if (party.memberIds.length >= maxSize) {
      return reject('Party is at maximum capacity (' + maxSize + '). Build or upgrade the City Garrison to add more Heroes to a Party.');
    }
    party.memberIds.push(hero.id);
    return accept({ partyId: party.id, memberIds: party.memberIds.slice(), maxPartySize: maxSize });
  }

  // ---------------------------------------------------------------------------
  // 9B4. CITY VAULT STORAGE CONTAINER (Deposit, Withdraw, Dump Bag — ADR-0012)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.DEPOSIT_TO_CITY_STORAGE) {
    const cRes = resolveExecCityResult();
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;
    if (!city.storage || !Array.isArray(city.storage.items)) {
      city.storage = createInventoryContainer('city_storage_' + city.id, city.name + ' Vault Storage', CITY_STORAGE_BASE_CAPACITY || 200);
    }
    const hero = (world.heroes || []).find(function(h) { return h.id === payload.heroId; });
    if (!hero || !Array.isArray(hero.bagGear)) return reject('Hero not found');
    if (!isOwnedHero(hero)) return reject('Actor does not own hero "' + hero.id + '"');
    const depositCap = computeCityStorageSlotCapacity(city);
    city.storage.capacity = depositCap;
    if (city.storage.items.length >= depositCap) {
      return reject('City Vault Storage is full (' + city.storage.items.length + '/' + depositCap + ')');
    }
    const idx = hero.bagGear.findIndex(function(it) { return it.uid === payload.itemUid; });
    if (idx === -1) return reject('Item not found in hero pack');
    const candidate = hero.bagGear[idx];
    const atCity = isHeroPresentAtCity(world, city, hero);
    // AR-02.2 + MCF-02A: Unsecured dungeon loot always requires physical presence; in multi-city mode, all vault transfers require physical presence
    if ((!isItemSecured(candidate) || getOwnedCities(state, execPlayerId).length > 1) && !atCity) {
      return reject(hero.name + ' must be physically present at ' + city.name + ' to deposit items into its Vault');
    }
    const item = hero.bagGear.splice(idx, 1)[0];
    if (atCity) {
      item.isSecured = true;
    }
    city.storage.items.push(item);
    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.STORAGE_UPDATED, { cityId: city.id, action: 'deposit', itemName: item.name }, simTimeMs);
    }
    return accept({ item: item, cityId: city.id, storageCount: city.storage.items.length });
  }

  if (cmdType === COMMAND_TYPES.WITHDRAW_FROM_CITY_STORAGE) {
    const cRes = resolveExecCityResult();
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;
    if (!city.storage || !Array.isArray(city.storage.items)) return reject('City Vault Storage unavailable');
    const hero = (world.heroes || []).find(function(h) { return h.id === payload.heroId; });
    if (!hero) return reject('Hero not found');
    if (!isOwnedHero(hero)) return reject('Actor does not own hero "' + hero.id + '"');
    if (getOwnedCities(state, execPlayerId).length > 1 && !isHeroPresentAtCity(world, city, hero)) {
      return reject(hero.name + ' must be physically present at ' + city.name + ' to withdraw items from its Vault');
    }
    if (!Array.isArray(hero.bagGear)) hero.bagGear = [];
    const idx = city.storage.items.findIndex(function(it) { return it.uid === payload.itemUid; });
    if (idx === -1) return reject('Item not found in City Vault Storage');
    const item = city.storage.items.splice(idx, 1)[0];
    hero.bagGear.push(item);
    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.STORAGE_UPDATED, { cityId: city.id, action: 'withdraw', itemName: item.name }, simTimeMs);
    }
    return accept({ item: item, cityId: city.id, storageCount: city.storage.items.length });
  }

  if (cmdType === COMMAND_TYPES.DUMP_HERO_BAG_TO_CITY) {
    const cRes = resolveExecCityResult();
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;
    if (!city.storage || !Array.isArray(city.storage.items)) {
      city.storage = createInventoryContainer('city_storage_' + city.id, city.name + ' Vault Storage', CITY_STORAGE_BASE_CAPACITY || 200);
    }
    const hero = (world.heroes || []).find(function(h) { return h.id === payload.heroId; });
    if (!hero || !Array.isArray(hero.bagGear) || hero.bagGear.length === 0) {
      return reject('Hero pack is already empty');
    }
    if (!isOwnedHero(hero)) return reject('Actor does not own hero "' + hero.id + '"');
    const cap = computeCityStorageSlotCapacity(city);
    city.storage.capacity = cap;
    const atCity = isHeroPresentAtCity(world, city, hero);
    if (getOwnedCities(state, execPlayerId).length > 1 && !atCity) {
      return reject(hero.name + ' must be physically present at ' + city.name + ' to store pack items in its Vault');
    }
    let movedCount = 0;
    let skippedUnsecuredCount = 0;
    const remainingBag = [];
    for (let bi = 0; bi < hero.bagGear.length; bi++) {
      const it = hero.bagGear[bi];
      if (!it) continue;
      if (city.storage.items.length >= cap) {
        remainingBag.push(it);
        continue;
      }
      if (!atCity && !isItemSecured(it)) {
        skippedUnsecuredCount++;
        remainingBag.push(it);
        continue;
      }
      if (atCity) {
        it.isSecured = true;
      }
      city.storage.items.push(it);
      movedCount++;
    }
    hero.bagGear = remainingBag;
    if (movedCount === 0 && skippedUnsecuredCount > 0) {
      return reject(hero.name + ' must return to ' + city.name + ' to bank unsecured dungeon loot');
    }
    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.STORAGE_UPDATED, { cityId: city.id, action: 'dump', count: movedCount }, simTimeMs);
    }
    return accept({ cityId: city.id, movedCount: movedCount, skippedUnsecuredCount: skippedUnsecuredCount, storageCount: city.storage.items.length });
  }

  // ---------------------------------------------------------------------------
  // 9B5 / 9B5B. SCHEDULED CITY BULK CRAFTING QUEUE & SMELT_INGOTS ADAPTER (WP-B / MC-D1.3)
  // Instant smelting gameplay bypass removed: CMD_SMELT_INGOTS routes directly through
  // the scheduled city crafting queue under identical validation and local payment-at-start.
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.SMELT_INGOTS || cmdType === COMMAND_TYPES.QUEUE_CRAFTING) {
    const cRes = resolveExecCityResult();
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;
    const recipeId = cmdType === COMMAND_TYPES.SMELT_INGOTS
      ? 'smelt_ingots'
      : (typeof payload.recipeId === 'string' && payload.recipeId.trim() ? payload.recipeId.trim() : 'smelt_ingots');
    const recipe = getBulkCraftingRecipe(recipeId);
    if (!recipe) return reject('Unknown bulk crafting recipe: ' + recipeId);

    const cfg = getCityCraftingQueueConfig(state, city, recipe.facilityId);
    if (cfg.allowedRecipes.indexOf(recipe.id) === -1) {
      return reject('Recipe "' + recipe.name + '" is disabled by active policy in ' + city.name);
    }

    const facLvl = getCompletedOperationalFacilityLevel(city, recipe.facilityId);
    if (facLvl < 1) {
      const fDef = CITY_BUILDINGS_CATALOG[recipe.facilityId] || { name: recipe.facilityId };
      return reject('Construct ' + fDef.name + ' in ' + city.name + ' before queuing ' + recipe.name);
    }

    const rawBatches = payload.batches === undefined
      ? (payload.quantity === undefined ? 1 : payload.quantity)
      : payload.batches;
    const spec = resolveCraftingRecipeBoundsAndDuration(state, city, recipe.id, rawBatches);
    if (typeof rawBatches !== 'number' || !isFinite(rawBatches) || Math.floor(rawBatches) !== rawBatches || rawBatches < spec.minBatches || rawBatches > spec.maxBatches) {
      return reject('Crafting quantity must be a whole number between ' + spec.minBatches + ' and ' + spec.maxBatches + ' for ' + (CITY_BUILDINGS_CATALOG[recipe.facilityId] ? CITY_BUILDINGS_CATALOG[recipe.facilityId].name : recipe.facilityId) + ' Lv ' + facLvl);
    }
    const batches = Math.floor(rawBatches);

    // Compatibility guard for legacy CMD_SMELT_INGOTS callers expecting explicit failure when local materials are absent and queue is empty:
    // Note: QUEUE_CRAFTING allows queuing pending jobs ahead of stock per MC-004, while CMD_SMELT_INGOTS adapter also enqueues into craftingQueue;
    // if CMD_SMELT_INGOTS is called with insufficient materials when craftingQueue is empty and caller explicitly omitted allowBlockedEnqueue,
    // wait — WP-B states: "Remove instant gameplay bypass including legacy command route; compatibility adapter may enqueue under identical validation."
    // Identical validation means both enqueue into city.craftingQueue under the exact same rules!
    const cQueue = ensureCityCraftingQueue(city);
    if (cQueue.length >= cfg.maxQueueSlots) {
      return reject(city.name + ' crafting queue is full (' + cfg.maxQueueSlots + ' slots)');
    }

    const qId = (runtime && runtime.idGen && typeof runtime.idGen.nextId === 'function')
      ? runtime.idGen.nextId('craftq_' + city.id, {})
      : ('craftq_' + city.id + '_' + simTimeMs + '_' + cQueue.length + '_' + Math.floor(Math.random() * 10000));

    // MC-037: No debit or reservation at enqueue; resources are validated & debited atomically when promoted to active.
    const item = {
      queueItemId: qId,
      cityId: city.id,
      recipeId: recipe.id,
      recipeName: recipe.name,
      facilityId: recipe.facilityId,
      batches: batches,
      status: 'queued',
      blockedCode: null,
      blockedReason: null,
      paid: false,
      lockedCost: null,
      lockedDurationMs: null,
      lockedOutput: null,
      jobId: null,
      startSimTimeMs: null,
      dueSimTimeMs: null
    };

    cQueue.push(item);
    activateCityCraftingQueue(city, state, scheduler, eventStream);

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.CRAFTING_QUEUED, {
        cityId: city.id,
        queueItemId: item.queueItemId,
        recipeId: recipe.id,
        facilityId: recipe.facilityId,
        batches: batches,
        status: item.status,
        blockedReason: item.blockedReason
      }, simTimeMs);
    }

    return accept({
      cityId: city.id,
      scheduled: true,
      queueItem: item,
      queueLength: cQueue.length
    });
  }

  if (cmdType === COMMAND_TYPES.CANCEL_CRAFTING) {
    const cRes = resolveExecCityResult();
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;
    const cancelRes = cancelCityCraftingJob(city, payload.queueItemId || null, state, scheduler, eventStream);
    if (!cancelRes.ok) return reject(cancelRes.reason);
    return accept(cancelRes);
  }

  if (cmdType === COMMAND_TYPES.REORDER_CRAFTING_QUEUE) {
    const cRes = resolveExecCityResult();
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;
    const dir = payload.direction === 'down' ? 'down' : 'up';
    const reordRes = reorderCityCraftingQueue(city, String(payload.queueItemId || ''), dir, state, scheduler, eventStream);
    if (!reordRes.ok) return reject(reordRes.reason);
    return accept({ cityId: city.id, queue: reordRes.queue });
  }

  if (cmdType === COMMAND_TYPES.BREW_PROVISION) {
    const cRes = resolveExecCityResult();
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;
    const apothLvl = (city.buildings && city.buildings.apothecary) || 0;
    if (apothLvl < 1) return reject('Construct an Alchemist Apothecary before brewing provisions');
    if (!city.provisions) city.provisions = { potions: 0, recalls: 0 };

    if (payload.kind !== undefined && payload.kind !== 'potions' && payload.kind !== 'recalls') {
      return reject('Unsupported provision kind: ' + String(payload.kind));
    }
    const kind = payload.kind === 'recalls' ? 'recalls' : 'potions';
    if (kind === 'potions') {
      const debitRes = debitCityResourcesAtomic(city, { food: 10, water: 10, gold: 10 });
      if (!debitRes.ok) {
        return reject('Need 10 Food, 10 Water, and 10 Gold in ' + city.name + ' to brew a Healing Tonic');
      }
      city.provisions.potions = (city.provisions.potions || 0) + 1;
    } else {
      const debitRes = debitCityResourcesAtomic(city, { gold: 25, ore: 5 });
      if (!debitRes.ok) {
        return reject('Need 25 Gold and 5 Ore in ' + city.name + ' to scribe an Astral Recall Scroll');
      }
      city.provisions.recalls = (city.provisions.recalls || 0) + 1;
    }

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.CRAFTING_COMPLETED, {
        cityId: city.id,
        facility: 'apothecary',
        itemName: kind === 'potions' ? 'Healing Tonic' : 'Astral Recall Scroll',
        qty: 1
      }, simTimeMs);
    }
    return accept({ cityId: city.id, kind: kind, provisions: Object.assign({}, city.provisions) });
  }

  // AR-02.3: Explicit authorized City <-> Hero consumable resupply transfer (zero free refills, no remote transfer)
  if (cmdType === COMMAND_TYPES.TRANSFER_CITY_PROVISION) {
    const cRes = resolveExecCityResult();
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;
    if (!city) return reject('No City founded');
    if (!city.provisions || typeof city.provisions !== 'object') {
      city.provisions = { potions: 0, recalls: 0 };
    }
    const hero = (world.heroes || []).find(function(h) { return h && h.id === payload.heroId; });
    if (!hero) return reject('Hero not found');
    if (!isOwnedHero(hero)) return reject('Actor does not own hero "' + hero.id + '"');
    if (!isHeroDungeonEligible(hero)) {
      return reject(hero.name + ' is not eligible to carry dungeon provisions');
    }
    if (!isHeroPresentAtCity(world, city, hero)) {
      return reject(hero.name + ' must be physically present at ' + city.name + ' to transfer provisions');
    }
    const def = resolveConsumableDefinition(payload.kind);
    if (!def) {
      return reject('Unsupported provision type: ' + String(payload.kind || ''));
    }
    const kindKey = def.consumableKey; // 'potions' | 'recalls'
    const rawQty = payload.quantity;
    if (typeof rawQty !== 'number' || !isFinite(rawQty) || Math.floor(rawQty) !== rawQty || rawQty <= 0) {
      return reject('Transfer quantity must be a positive whole number');
    }
    const qty = Math.floor(rawQty);
    const direction = payload.direction === 'to_city' ? 'to_city' : 'to_hero';

    if (direction === 'to_hero') {
      const avail = (typeof city.provisions[kindKey] === 'number' && isFinite(city.provisions[kindKey]))
        ? Math.max(0, Math.floor(city.provisions[kindKey]))
        : 0;
      if (avail < qty) {
        return reject('Insufficient ' + def.name + ' in ' + city.name + ' (Available: ' + avail + ', Requested: ' + qty + ')');
      }
      const capCheck = canAddHeroConsumable(hero, kindKey, qty, { isSecured: true });
      if (!capCheck.ok) {
        return reject(capCheck.reason || 'Hero carried pack cannot hold those supplies');
      }
      city.provisions[kindKey] = avail - qty;
      const addRes = addHeroConsumable(hero, kindKey, qty, { isSecured: true });
      if (!addRes || !addRes.ok) {
        // Atomic rollback if credit unexpectedly fails
        city.provisions[kindKey] = avail;
        return reject((addRes && addRes.reason) || 'Failed to credit hero provisions');
      }
      if (eventStream) {
        eventStream.publish(STREAM_TOPICS.STORAGE_UPDATED, {
          cityId: city.id,
          heroId: hero.id,
          action: 'resupply_to_hero',
          kind: kindKey,
          itemName: def.name,
          quantity: qty
        }, simTimeMs);
      }
      return accept({
        direction: 'to_hero',
        cityId: city.id,
        heroId: hero.id,
        kind: kindKey,
        itemName: def.name,
        quantity: qty,
        cityRemaining: city.provisions[kindKey],
        heroTotal: getHeroConsumableCount(hero, kindKey)
      });
    } else {
      const heroAvail = getHeroConsumableCount(hero, kindKey);
      if (heroAvail < qty) {
        return reject(hero.name + ' only carries ' + heroAvail + ' ' + def.name);
      }
      const spendRes = consumeHeroConsumable(hero, kindKey, qty);
      if (!spendRes || !spendRes.ok) {
        return reject('Failed to withdraw ' + def.name + ' from ' + hero.name);
      }
      const prevCity = (typeof city.provisions[kindKey] === 'number' && isFinite(city.provisions[kindKey]))
        ? Math.max(0, Math.floor(city.provisions[kindKey]))
        : 0;
      city.provisions[kindKey] = prevCity + qty;
      if (eventStream) {
        eventStream.publish(STREAM_TOPICS.STORAGE_UPDATED, {
          cityId: city.id,
          heroId: hero.id,
          action: 'return_to_city',
          kind: kindKey,
          itemName: def.name,
          quantity: qty
        }, simTimeMs);
      }
      return accept({
        direction: 'to_city',
        cityId: city.id,
        heroId: hero.id,
        kind: kindKey,
        itemName: def.name,
        quantity: qty,
        cityRemaining: city.provisions[kindKey],
        heroTotal: getHeroConsumableCount(hero, kindKey)
      });
    }
  }

  // ---------------------------------------------------------------------------
  // 9B6. CITY BLACKSMITH (Star-Forge) & LAPIDARY WORKSHOP (Inc 9.7)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.FORGE_EQUIPMENT) {
    const cRes = resolveExecCityResult();
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;
    const bsLvl = (city.buildings && city.buildings.blacksmith) || 0;
    if (bsLvl < 1) return reject('Construct a Blacksmith & Star-Forge before forging equipment');
    if (!city.storage || !Array.isArray(city.storage.items)) {
      city.storage = createInventoryContainer('city_storage_' + city.id, city.name + ' Vault Storage', CITY_STORAGE_BASE_CAPACITY || 200);
    }
    const forgeVaultCap = computeCityStorageSlotCapacity(city);
    city.storage.capacity = forgeVaultCap;
    if (city.storage.items.length >= forgeVaultCap) {
      return reject(city.name + ' Vault Storage is full (' + city.storage.items.length + '/' + forgeVaultCap + ')');
    }

    const slot = payload.slot || 'weapon';
    if (BLACKSMITH_FORGE_SLOTS.indexOf(slot) === -1) return reject('Invalid equipment slot: ' + slot);

    const recipe = getBlacksmithForgeRecipePreview(slot, bsLvl);
    const debitRes = debitCityResourcesAtomic(city, { ingots: recipe.ingotCost, gold: recipe.goldCost });
    if (!debitRes.ok) {
      return reject('Need ' + recipe.ingotCost + ' Forged Ingots and ' + recipe.goldCost + ' Gold in ' + city.name + ' to forge ' + recipe.name);
    }

    const existingForgeUids = {};
    for (let fi = 0; fi < city.storage.items.length; fi++) {
      if (city.storage.items[fi] && city.storage.items[fi].uid) existingForgeUids[city.storage.items[fi].uid] = true;
    }
    const forgedUid = (runtime && runtime.idGen && typeof runtime.idGen.nextId === 'function')
      ? runtime.idGen.nextId('forge_' + slot, existingForgeUids)
      : ('forge_' + slot + '_' + Date.now() + '_' + Math.floor(Math.random() * 10000));
    const forged = normalizeEquipmentItem({
      uid: forgedUid,
      slot: recipe.slot,
      name: recipe.name,
      rarity: recipe.rarity,
      atk: recipe.atk,
      def: recipe.def,
      maxHp: recipe.maxHp,
      tier: recipe.tier,
      maxDur: recipe.maxDur,
      curDur: recipe.curDur,
      maxSockets: recipe.maxSockets,
      sockets: [],
      affixes: [],
      temperRank: 0,
      value: recipe.value,
      isSecured: true
    });

    city.storage.items.push(forged);
    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.CRAFTING_COMPLETED, {
        cityId: city.id,
        facility: 'blacksmith',
        itemName: forged.name,
        qty: 1
      }, simTimeMs);
    }
    return accept({ item: forged, recipe: recipe, storageCount: city.storage.items.length });
  }

  if (cmdType === COMMAND_TYPES.TEMPER_EQUIPMENT) {
    const cRes = resolveExecCityResult();
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;
    const bsLvl = (city.buildings && city.buildings.blacksmith) || 0;
    if (bsLvl < 1) return reject('Requires Blacksmith & Star-Forge');

    const source = payload.source || 'vault';
    const itemUid = payload.itemUid;
    let item = null;
    let targetHero = null;

    if (source === 'vault') {
      if (!city.storage || !Array.isArray(city.storage.items)) return reject('City Vault Storage unavailable');
      item = city.storage.items.find(function(it) { return it && it.uid === itemUid; }) || null;
      if (!item) return reject('Item not found in City Vault Storage');
    } else if (source === 'carried' || source === 'equipped') {
      targetHero = (world.heroes || []).find(function(h) { return h && h.id === payload.heroId; }) || null;
      if (!targetHero) return reject('Hero not found');
      if (!isOwnedHero(targetHero)) return reject('Actor does not own hero "' + targetHero.id + '"');
      if (!isHeroPresentAtCity(world, city, targetHero)) {
        return reject(targetHero.name + ' must be at ' + city.name + ' to temper gear');
      }
      if (source === 'carried') {
        const bag = Array.isArray(targetHero.bagGear) ? targetHero.bagGear : [];
        item = bag.find(function(it) { return it && it.uid === itemUid; }) || null;
        if (!item) return reject('Item not found in ' + targetHero.name + '\'s carried pack');
      } else {
        const eq = targetHero.equipment || {};
        const eqSlots = ['weapon', 'armor', 'helm', 'boots', 'accessory', 'pickaxe'];
        for (let si = 0; si < eqSlots.length; si++) {
          const cand = eq[eqSlots[si]];
          if (cand && cand.uid === itemUid) {
            item = cand;
            break;
          }
        }
        if (!item) return reject('Item not found in ' + targetHero.name + '\'s equipped loadout');
      }
    } else {
      return reject('Invalid temper source: ' + source);
    }

    normalizeEquipmentItem(item);
    const preview = getBlacksmithTemperPreview(item);
    if (!preview.eligible) {
      return reject(preview.reason || 'Item cannot be tempered');
    }

    const temperDebit = debitCityResourcesAtomic(city, { ingots: preview.ingotCost, gold: preview.goldCost });
    if (!temperDebit.ok) {
      return reject('Need ' + preview.ingotCost + ' Forged Ingots and ' + preview.goldCost + ' Gold in ' + city.name + ' to temper equipment');
    }

    item.temperRank = preview.nextRank;
    item[preview.statKey] = preview.nextStat;
    item.value = (item.value || 30) + preview.valueDelta;

    if (source === 'equipped' && targetHero) {
      refreshHeroDerivedStats(targetHero);
    }

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.CRAFTING_COMPLETED, {
        cityId: city.id,
        facility: 'blacksmith',
        itemName: item.name + ' (+' + item.temperRank + ')',
        qty: 1
      }, simTimeMs);
    }
    return accept({
      item: item,
      source: source,
      heroId: targetHero ? targetHero.id : null,
      temperRank: item.temperRank,
      statKey: preview.statKey,
      statLabel: preview.statLabel,
      prevStat: preview.currentStat,
      nextStat: preview.nextStat
    });
  }

  if (cmdType === COMMAND_TYPES.PUNCH_SOCKET) {
    const cRes = resolveExecCityResult();
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;
    if (!city || !city.storage || !Array.isArray(city.storage.items)) return reject('City Vault Storage unavailable');
    const lapLvl = (city.buildings && city.buildings.lapidary) || 0;
    if (lapLvl < 1) return reject('Construct a Lapidary Workshop before punching gem sockets');

    const item = city.storage.items.find(function(it) { return it.uid === payload.itemUid; });
    if (!item) return reject('Item not found in City Vault Storage');
    normalizeEquipmentItem(item);
    if (item.slot === 'pickaxe') return reject('Pickaxes cannot hold Gem Sockets');
    const curMaxSockets = item.maxSockets || 0;
    if (curMaxSockets >= 2) return reject(item.name + ' already has the maximum 2 Gem Sockets');

    const punchDebit = debitCityResourcesAtomic(city, { ingots: 2, gold: 35 });
    if (!punchDebit.ok) {
      return reject('Need 2 Forged Ingots and 35 Gold in ' + city.name + ' to punch a Gem Socket');
    }

    item.maxSockets = curMaxSockets + 1;
    if (!Array.isArray(item.sockets)) item.sockets = [];
    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.CRAFTING_COMPLETED, {
        cityId: city.id,
        facility: 'lapidary',
        itemName: 'Gem Socket on ' + item.name,
        qty: 1
      }, simTimeMs);
    }
    return accept({ item: item, maxSockets: item.maxSockets });
  }

  if (cmdType === COMMAND_TYPES.SOCKET_CITY_GEM) {
    const cRes = resolveExecCityResult();
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;
    if (!city || !city.storage || !Array.isArray(city.storage.items)) return reject('City Vault Storage unavailable');
    const lapLvl = (city.buildings && city.buildings.lapidary) || 0;
    if (lapLvl < 1) return reject('Construct a Lapidary Workshop before socketing Astral Gems');
    if (!city.gems) city.gems = { ruby: 0, emerald: 0, sapphire: 0, topaz: 0, void_diamond: 0 };

    const item = city.storage.items.find(function(it) { return it.uid === payload.itemUid; });
    if (!item) return reject('Item not found in City Vault Storage');
    normalizeEquipmentItem(item);
    if (item.slot === 'pickaxe') return reject('Pickaxes cannot hold Astral Gems');
    if (item.sockets.length >= (item.maxSockets || 0)) return reject('No open Gem Sockets on ' + item.name);

    const gemId = payload.gemId || 'ruby';
    const gDef = GEM_CATALOG[gemId];
    if (!gDef) return reject('Unknown gem type: ' + gemId);
    if ((city.gems[gemId] || 0) < 1) return reject('No ' + gDef.name + ' available in City Gems');

    city.gems[gemId] -= 1;
    item.sockets.push(gemId);

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.CRAFTING_COMPLETED, {
        cityId: city.id,
        facility: 'lapidary',
        itemName: gDef.name + ' into ' + item.name,
        qty: 1
      }, simTimeMs);
    }
    return accept({ item: item, gemId: gemId, remainingGems: city.gems[gemId] });
  }

  if (cmdType === COMMAND_TYPES.UNSOCKET_CITY_GEM) {
    const cRes = resolveExecCityResult();
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;
    if (!city || !city.storage || !Array.isArray(city.storage.items)) return reject('City Vault Storage unavailable');
    const lapLvl = (city.buildings && city.buildings.lapidary) || 0;
    if (lapLvl < 1) return reject('Construct a Lapidary Workshop before extracting gems');
    if (!city.gems) city.gems = { ruby: 0, emerald: 0, sapphire: 0, topaz: 0, void_diamond: 0 };

    const item = city.storage.items.find(function(it) { return it.uid === payload.itemUid; });
    if (!item) return reject('Item not found in City Vault Storage');
    normalizeEquipmentItem(item);
    if (!Array.isArray(item.sockets) || item.sockets.length === 0) return reject('No socketed gems to extract');
    const unsocketDebit = debitCityResourcesAtomic(city, { gold: 20 });
    if (!unsocketDebit.ok) return reject('Need 20 Gold in ' + city.name + ' to safely extract a gem');
    const removedGemId = item.sockets.pop();
    city.gems[removedGemId] = (city.gems[removedGemId] || 0) + 1;

    return accept({ item: item, extractedGemId: removedGemId, cityGemCount: city.gems[removedGemId] });
  }

  // ---------------------------------------------------------------------------
  // 9B7. REUSABLE MERCHANT COMMERCE & LOCK PROTECTION (MCF-02A.1 D02 + MCF-02A.2)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.MARKET_TRADE) {
    return reject('Bulk resource trading is disabled at the Market; the Market deals exclusively in buying and selling equipment.');
  }

  if (cmdType === COMMAND_TYPES.MARKET_BUY_EQUIPMENT) {
    const cRes = resolveExecCityResult();
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;
    // Resolve strictly by merchantId against canonical/runtime-injected registry (never trust inline payload.merchantConfig)
    const merchantId = (typeof payload.merchantId === 'string' && payload.merchantId.trim())
      ? payload.merchantId.trim()
      : 'market_equipment_merchant';
    const merchant = getMerchantConfig(merchantId, runtime && runtime.merchantRegistry);
    if (!merchant) return reject('Unknown merchant configuration: ' + merchantId);

    const facilityId = merchant.facilityId || 'market_post';
    const facilityDef = CITY_BUILDINGS_CATALOG[facilityId] || { name: merchant.name || 'Market & Trade Post' };
    const facilityLvl = (city.buildings && city.buildings[facilityId]) || 0;
    const minFacilityLvl = (merchant.availability && typeof merchant.availability.minFacilityLevel === 'number')
      ? merchant.availability.minFacilityLevel
      : 1;
    if (facilityLvl < minFacilityLvl) {
      return reject('Construct ' + facilityDef.name + ' (Lv ' + minFacilityLvl + '+) before trading with ' + merchant.name);
    }

    const itemId = String(payload.itemId || '');
    const shopItem = SHOP_ITEMS.find(function(s) { return s && s.id === itemId; }) || null;
    if (!shopItem || !isItemOfferedByMerchant(merchant, shopItem)) {
      return reject(merchant.name + ' does not offer item: ' + itemId);
    }

    const requiredLvl = getMerchantItemUnlockLevel(merchant, shopItem);
    if (facilityLvl < requiredLvl) {
      return reject(shopItem.name + ' requires ' + facilityDef.name + ' Level ' + requiredLvl + ' in ' + city.name);
    }

    // Explicit inventory target policy: default to 'hero' when heroId is supplied, 'vault' for legacy
    // Vault-scoped callers omitting both. Never silently redirect between inventories.
    const rawTarget = (payload.inventoryTarget !== undefined && payload.inventoryTarget !== null)
      ? String(payload.inventoryTarget)
      : (payload.heroId ? 'hero' : 'vault');
    if (rawTarget !== 'hero' && rawTarget !== 'vault') {
      return reject('Unsupported inventory target: ' + rawTarget);
    }
    const allowedSources = (merchant.inventoryPolicy && Array.isArray(merchant.inventoryPolicy.allowedSources))
      ? merchant.inventoryPolicy.allowedSources
      : ['hero', 'vault'];
    if (allowedSources.indexOf(rawTarget) === -1) {
      return reject(merchant.name + ' does not support inventory target "' + rawTarget + '"');
    }

    const itemCat = classifyMerchantItemCategory(shopItem);
    let targetHero = null;
    if (rawTarget === 'hero') {
      if (!payload.heroId) return reject('Select an eligible hero physically present at ' + city.name + ' or switch to City Vault');
      targetHero = (world.heroes || []).find(function(h) { return h && h.id === payload.heroId; }) || null;
      if (!targetHero) return reject('Target hero not found');
      if (!isOwnedHero(targetHero)) return reject('Actor does not own hero "' + targetHero.id + '"');
      const requirePresence = !merchant.inventoryPolicy || merchant.inventoryPolicy.requireHeroPresence !== false;
      if (requirePresence && !isHeroPresentAtCity(world, city, targetHero)) {
        return reject(targetHero.name + ' must be physically present at ' + city.name + ' to purchase into their pack');
      }
      if (itemCat === MERCHANT_ITEM_CATEGORIES.CONSUMABLE) {
        const cDef = resolveConsumableDefinition(shopItem.id);
        if (!cDef || !canAddHeroConsumable(targetHero, cDef.id, 1)) {
          return reject(targetHero.name + ' cannot carry any more ' + shopItem.name);
        }
      } else {
        if (!Array.isArray(targetHero.bagGear)) targetHero.bagGear = [];
        const heroCap = (typeof targetHero.bagCapacity === 'number' && targetHero.bagCapacity > 0)
          ? targetHero.bagCapacity
          : DEFAULT_HERO_BAG_CAPACITY;
        if (targetHero.bagGear.length >= heroCap) {
          return reject(targetHero.name + '\'s pack is full (' + targetHero.bagGear.length + '/' + heroCap + ')');
        }
      }
    } else {
      if (itemCat === MERCHANT_ITEM_CATEGORIES.CONSUMABLE) {
        return reject('Consumables must be purchased into a physically present Hero\'s pack');
      }
      if (!city.storage || !Array.isArray(city.storage.items)) {
        city.storage = createInventoryContainer('city_storage_' + city.id, city.name + ' Vault Storage', CITY_STORAGE_BASE_CAPACITY || 200);
      }
      const slotCap = computeCityStorageSlotCapacity(city);
      if (city.storage.items.length >= slotCap) {
        return reject(city.name + ' Vault Storage is full (' + city.storage.items.length + '/' + slotCap + ')');
      }
    }

    const currencyKey = merchant.currencyResource || 'gold';
    const buyPrice = computeMerchantBuyPrice(merchant, shopItem);
    const debitSpec = {};
    debitSpec[currencyKey] = buyPrice;
    const debitRes = debitCityResourcesAtomic(city, debitSpec);
    if (!debitRes.ok) {
      return reject('Need ' + buyPrice + ' ' + (currencyKey.charAt(0).toUpperCase() + currencyKey.slice(1)) + ' in ' + city.name + ' to purchase ' + shopItem.name);
    }

    let boughtItem = null;
    if (itemCat === MERCHANT_ITEM_CATEGORIES.CONSUMABLE) {
      const cDef = resolveConsumableDefinition(shopItem.id);
      addHeroConsumable(targetHero, cDef.id, 1, { isSecured: true });
      boughtItem = {
        uid: cDef.id,
        id: cDef.id,
        catalogId: shopItem.id,
        name: shopItem.name,
        type: 'Consumable',
        itemType: 'consumable',
        purchasePrice: buyPrice,
        isSecured: true
      };
    } else {
      const existingUids = {};
      const vaultList = (city.storage && Array.isArray(city.storage.items)) ? city.storage.items : [];
      for (let i = 0; i < vaultList.length; i++) {
        if (vaultList[i] && vaultList[i].uid) existingUids[vaultList[i].uid] = true;
      }
      if (targetHero && Array.isArray(targetHero.bagGear)) {
        for (let hi = 0; hi < targetHero.bagGear.length; hi++) {
          if (targetHero.bagGear[hi] && targetHero.bagGear[hi].uid) existingUids[targetHero.bagGear[hi].uid] = true;
        }
      }
      const boughtUid = (runtime && runtime.idGen && typeof runtime.idGen.nextId === 'function')
        ? runtime.idGen.nextId('mkt_' + shopItem.id, existingUids)
        : ('mkt_' + shopItem.id + '_' + Date.now() + '_' + Math.floor(Math.random() * 10000));

      boughtItem = normalizeEquipmentItem({
        uid: boughtUid,
        catalogId: shopItem.id,
        name: shopItem.name,
        slot: shopItem.slot,
        rarity: shopItem.rarity || 'uncommon',
        atk: shopItem.atk || 0,
        def: shopItem.def || 0,
        str: shopItem.str || 0,
        dex: shopItem.dex || 0,
        int: shopItem.int || 0,
        vit: shopItem.vit || 0,
        spi: shopItem.spi || 0,
        crit: shopItem.crit || 0,
        dodge: shopItem.dodge || 0,
        magicPower: shopItem.magicPower || 0,
        maxHp: shopItem.maxHp || 0,
        maxMp: shopItem.maxMp || 0,
        maxDur: shopItem.maxDur || 0,
        curDur: shopItem.maxDur || 0,
        weaponFamily: shopItem.weaponFamily || undefined,
        handedness: shopItem.handedness || undefined,
        armorClass: shopItem.armorClass || undefined,
        weightClass: shopItem.weightClass || undefined,
        desc: shopItem.desc || undefined,
        value: Math.round(buyPrice * 0.6),
        purchasePrice: buyPrice,
        affixes: [],
        maxSockets: 0,
        sockets: [],
        isSecured: true
      });

      if (rawTarget === 'hero') {
        targetHero.bagGear.push(boughtItem);
      } else {
        city.storage.items.push(boughtItem);
      }
    }

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.MARKET_TRADE, {
        cityId: city.id,
        merchantId: merchant.id,
        inventoryTarget: rawTarget,
        heroId: targetHero ? targetHero.id : null,
        side: 'buy_equipment',
        itemId: shopItem.id,
        itemUid: boughtItem.uid,
        itemName: boughtItem.name,
        goldDelta: currencyKey === 'gold' ? -buyPrice : 0,
        currencyResource: currencyKey,
        pricePaid: buyPrice
      }, simTimeMs);
    }

    return accept({
      cityId: city.id,
      merchantId: merchant.id,
      inventoryTarget: rawTarget,
      heroId: targetHero ? targetHero.id : null,
      item: boughtItem,
      goldSpent: buyPrice,
      currencyResource: currencyKey,
      storageCount: (city.storage && Array.isArray(city.storage.items)) ? city.storage.items.length : 0,
      heroBagCount: (targetHero && Array.isArray(targetHero.bagGear)) ? targetHero.bagGear.length : null
    });
  }

  if (cmdType === COMMAND_TYPES.MARKET_LIQUIDATE_ITEM) {
    const cRes = resolveExecCityResult();
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;
    // Resolve strictly by merchantId against canonical/runtime-injected registry (never trust inline payload.merchantConfig)
    const merchantId = (typeof payload.merchantId === 'string' && payload.merchantId.trim())
      ? payload.merchantId.trim()
      : 'market_equipment_merchant';
    const merchant = getMerchantConfig(merchantId, runtime && runtime.merchantRegistry);
    if (!merchant) return reject('Unknown merchant configuration: ' + merchantId);

    const facilityId = merchant.facilityId || 'market_post';
    const facilityDef = CITY_BUILDINGS_CATALOG[facilityId] || { name: merchant.name || 'Market & Trade Post' };
    const facilityLvl = (city.buildings && city.buildings[facilityId]) || 0;
    const minFacilityLvl = (merchant.availability && typeof merchant.availability.minFacilityLevel === 'number')
      ? merchant.availability.minFacilityLevel
      : 1;
    if (facilityLvl < minFacilityLvl) {
      return reject('Construct ' + facilityDef.name + ' (Lv ' + minFacilityLvl + '+) before selling to ' + merchant.name);
    }

    if (typeof payload.itemUid !== 'string' || !payload.itemUid.trim()) {
      return reject('A valid equipment itemUid is required');
    }

    // Strict inventory target resolution: never silently redirect between Hero pack and City Vault.
    const rawTarget = (payload.inventoryTarget !== undefined && payload.inventoryTarget !== null)
      ? String(payload.inventoryTarget)
      : (payload.heroId ? 'hero' : 'vault');
    if (rawTarget !== 'hero' && rawTarget !== 'vault') {
      return reject('Unsupported inventory target: ' + rawTarget);
    }
    const allowedSources = (merchant.inventoryPolicy && Array.isArray(merchant.inventoryPolicy.allowedSources))
      ? merchant.inventoryPolicy.allowedSources
      : ['hero', 'vault'];
    if (allowedSources.indexOf(rawTarget) === -1) {
      return reject(merchant.name + ' does not support inventory target "' + rawTarget + '"');
    }

    let targetHero = null;
    let candidate = null;
    let sourceIdx = -1;
    let isHeroConsumableSale = false;
    let consumableDef = null;

    if (rawTarget === 'hero') {
      if (!payload.heroId) return reject('Select an eligible hero physically present at ' + city.name + ' or switch to City Vault');
      targetHero = (world.heroes || []).find(function(h) { return h && h.id === payload.heroId; }) || null;
      if (!targetHero) return reject('Target hero not found');
      if (!isOwnedHero(targetHero)) return reject('Actor does not own hero "' + targetHero.id + '"');
      const requirePresence = !merchant.inventoryPolicy || merchant.inventoryPolicy.requireHeroPresence !== false;
      if (requirePresence && !isHeroPresentAtCity(world, city, targetHero)) {
        return reject(targetHero.name + ' must be physically present at ' + city.name + ' to sell from their pack');
      }
      const bag = Array.isArray(targetHero.bagGear) ? targetHero.bagGear : [];
      sourceIdx = bag.findIndex(function(it) { return it && it.uid === payload.itemUid; });
      if (sourceIdx !== -1) {
        candidate = bag[sourceIdx];
      } else {
        const cDef = resolveConsumableDefinition(payload.itemUid);
        if (cDef && getHeroConsumableCount(targetHero, cDef.id) > 0) {
          isHeroConsumableSale = true;
          consumableDef = cDef;
          candidate = {
            uid: cDef.id,
            id: cDef.id,
            definitionId: cDef.definitionId,
            name: cDef.name,
            type: 'Consumable',
            itemType: 'consumable',
            val: cDef.val
          };
        }
      }
      if (!candidate) {
        return reject('Item not found in ' + targetHero.name + '\'s pack');
      }
    } else {
      if (!city || !city.storage || !Array.isArray(city.storage.items)) {
        return reject('City Vault Storage unavailable');
      }
      sourceIdx = city.storage.items.findIndex(function(it) { return it && it.uid === payload.itemUid; });
      if (sourceIdx === -1) return reject('Item not found in ' + city.name + ' Vault Storage');
      candidate = city.storage.items[sourceIdx];
    }

    if (candidate.locked === true) {
      return reject(candidate.name + ' is locked and cannot be sold at the ' + merchant.name);
    }
    if (!isItemAcceptedByMerchant(merchant, candidate)) {
      return reject(merchant.name + ' does not accept ' + classifyMerchantItemCategory(candidate) + ' items');
    }

    const prog = ensureProgressionState(world);
    const pid = execPlayerId;
    const pricing = merchant.pricing || {};
    const bonusPerLvl = typeof pricing.sellBonusPerFacilityLevel === 'number' ? pricing.sellBonusPerFacilityLevel : 0.05;
    const baseMult = 1 + (Math.max(0, facilityLvl - 1) * bonusPerLvl);
    let appraisalMult = baseMult;
    if (pricing.benefitModifierKey) {
      const activeEffs = collectActiveEffects(prog, { playerId: pid });
      appraisalMult = resolveNumericStat(baseMult, pricing.benefitModifierKey, activeEffs.modifiers).finalValue;
    }
    const payoutGold = computeMerchantSellPrice(merchant, candidate, {
      facilityLevel: facilityLvl,
      appraisalMult: appraisalMult
    });

    let soldItem = candidate;
    if (isHeroConsumableSale) {
      const cResConsume = consumeHeroConsumable(targetHero, consumableDef.id, 1);
      if (!cResConsume || !cResConsume.ok) {
        return reject('Could not consume ' + candidate.name + ' from ' + targetHero.name + '\'s pack');
      }
    } else if (rawTarget === 'hero') {
      soldItem = targetHero.bagGear.splice(sourceIdx, 1)[0];
    } else {
      soldItem = city.storage.items.splice(sourceIdx, 1)[0];
    }

    // City stockpile currency is the sole gameplay treasury (TR-02 — zero dual ledger writes)
    const currencyKey = merchant.currencyResource || 'gold';
    const creditSpec = {};
    creditSpec[currencyKey] = payoutGold;
    creditCityResources(city, creditSpec);

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.MARKET_TRADE, {
        cityId: city.id,
        merchantId: merchant.id,
        inventoryTarget: rawTarget,
        heroId: targetHero ? targetHero.id : null,
        side: 'liquidate',
        itemName: soldItem.name,
        goldDelta: currencyKey === 'gold' ? payoutGold : 0,
        currencyResource: currencyKey,
        appraisalMult: appraisalMult
      }, simTimeMs);
    }
    _cbRetryBlockedProgressionHeads(state, eventStream);
    return accept({
      cityId: city.id,
      merchantId: merchant.id,
      inventoryTarget: rawTarget,
      heroId: targetHero ? targetHero.id : null,
      item: soldItem,
      payoutGold: payoutGold,
      currencyResource: currencyKey,
      appraisalMult: appraisalMult
    });
  }

  if (cmdType === COMMAND_TYPES.TOGGLE_ITEM_LOCK) {
    const cRes = resolveExecCityResult();
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;
    if (typeof payload.itemUid !== 'string' || !payload.itemUid.trim()) {
      return reject('A valid equipment itemUid is required');
    }
    const rawTarget = (payload.inventoryTarget !== undefined && payload.inventoryTarget !== null)
      ? String(payload.inventoryTarget)
      : (payload.heroId ? 'hero' : 'vault');
    if (rawTarget !== 'hero' && rawTarget !== 'vault') {
      return reject('Unsupported inventory target: ' + rawTarget);
    }
    let item = null;
    if (rawTarget === 'hero') {
      const hero = (world.heroes || []).find(function(h) { return h && h.id === payload.heroId; }) || null;
      if (!hero) return reject('Hero not found');
      if (!isOwnedHero(hero)) return reject('Actor does not own hero "' + hero.id + '"');
      const bag = Array.isArray(hero.bagGear) ? hero.bagGear : [];
      item = bag.find(function(it) { return it && it.uid === payload.itemUid; }) || null;
      if (!item) return reject('Item not found in ' + hero.name + '\'s pack');
    } else {
      const vault = (city.storage && Array.isArray(city.storage.items)) ? city.storage.items : [];
      item = vault.find(function(it) { return it && it.uid === payload.itemUid; }) || null;
      if (!item) return reject('Item not found in ' + city.name + ' Vault Storage');
    }
    item.locked = !item.locked;
    return accept({
      cityId: city.id,
      inventoryTarget: rawTarget,
      itemUid: item.uid,
      itemName: item.name,
      locked: item.locked
    });
  }

  if (cmdType === COMMAND_TYPES.ACADEMY_STUDY_SESSION) {
    const cRes = resolveExecCityResult();
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;
    if (!city) return reject('No City founded');
    const acadLvl = (city.buildings && city.buildings.arcane_academy) || 0;
    if (acadLvl < 1) return reject('Construct an Arcane Academy & Library before funding study sessions');

    const prog = ensureProgressionState(world);
    const pid = execPlayerId;
    const payRes = executeAtomicPayment(prog.currencyLedger, [
      { kind: 'stockpile', resourceId: 'gold', amount: 25 },
      { kind: 'stockpile', resourceId: 'food', amount: 10 }
    ], {
      ownerId: pid,
      ownerType: OWNER_TYPES.PLAYER,
      stockpile: city.stockpile,
      nowMs: simTimeMs,
      source: 'academy_study_session',
      referenceId: city.id
    });
    if (!payRes.ok) {
      return reject('Need 25 Gold and 10 Food to fund an Arcane Academy Study Session');
    }

    const rpAward = Math.round((0.05 * acadLvl) * 100000) / 100000;
    recordCurrencyTransaction(prog.currencyLedger, {
      ownerId: pid,
      ownerType: OWNER_TYPES.PLAYER,
      currencyId: 'rp_general',
      amount: rpAward,
      transactionType: TRANSACTION_TYPES.AWARD,
      source: 'academy_study_session',
      referenceId: city.id + ':L' + acadLvl,
      nowMs: simTimeMs
    });

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.ACADEMY_STUDY, {
        cityId: city.id,
        academyLevel: acadLvl,
        rpAwarded: rpAward
      }, simTimeMs);
    }
    _cbRetryBlockedProgressionHeads(state, eventStream);
    return accept({ academyLevel: acadLvl, rpAwarded: rpAward });
  }

  // ---------------------------------------------------------------------------
  // 9C. MARCH TO DUNGEON (Quick-Order Hero Party to a Discovered Vault POI)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.MARCH_TO_DUNGEON) {
    const unitId = payload.unitId || ow.selectedUnitId;
    const unit = (ow.units || []).find(function(u) { return u.id === unitId && u.alive; });
    if (!unit || unit.canEnterDungeon !== true) {
      return reject('Select a Hero-led Vanguard Party to march on a Dungeon');
    }
    const marchLeaderHero = (world.heroes || []).find(function(h) { return h.id === unit.leaderHeroId; }) || null;
    if (marchLeaderHero ? !isHeroDungeonEligible(marchLeaderHero) : !isClassDungeonEligible(unit.heroClassId)) {
      return reject('Selected unit leader is not eligible to enter a Dungeon');
    }
    const dngMarchLockHero = _cbGetUnitLockedHero(world, unit);
    if (dngMarchLockHero) {
      return reject(dngMarchLockHero.name + ' is committed to active formal training and cannot march on a dungeon');
    }
    if (unit.status === 'in_dungeon') {
      return reject('Party is already delving inside a dungeon');
    }

    const poi = (ow.pois || []).find(function(p) {
      return p.type === 'dungeon_entrance' && (payload.poiId ? p.id === payload.poiId : true);
    });
    if (!poi) return reject('Dungeon entrance not found on Overworld');
    if (!poi.discovered && !(ow.explored[poi.y] && ow.explored[poi.y][poi.x])) {
      return reject('Scout the Overworld to discover ' + poi.name + ' before marching there');
    }
    const blockingTarget = getBlockingMilitaryTargetForAccess(ow, 'overworld_poi', poi.id);
    if (blockingTarget) {
      return reject('Access to ' + poi.name + ' is blocked by ' + blockingTarget.name + ' — clear it with a Field Army first');
    }

    if (unit.x === poi.x && unit.y === poi.y) {
      return accept({ alreadyAtEntrance: true, poiId: poi.id, dungeonId: poi.dungeonId });
    }

    return dispatchWargameCommand({
      type: COMMAND_TYPES.ORDER_UNIT_MARCH,
      payload: {
        unitId: unit.id,
        targetX: poi.x,
        targetY: poi.y,
        intent: 'enter_dungeon',
        targetPoiId: poi.id
      }
    }, state, scheduler, eventStream);
  }

  // ---------------------------------------------------------------------------
  // 9D. ENTER DUNGEON (Transition Hero Party into Turn-Based Tactical Engine)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.ENTER_DUNGEON) {
    const unitId = payload.unitId || ow.selectedUnitId;
    const unit = (ow.units || []).find(function(u) { return u.id === unitId && u.alive; });
    if (!unit || unit.canEnterDungeon !== true) {
      return reject('Requires an active Hero-led Vanguard Party to enter a Dungeon');
    }

    // HR-12: Authoritative fail-closed hero/class dungeon admission check before any state mutation
    const hero = (world.heroes || []).find(function(h) { return h.id === unit.leaderHeroId; }) || null;
    if (hero) {
      if (!isHeroDungeonEligible(hero)) {
        return reject('Hero ' + (hero.name || hero.id) + ' (' + (hero.classId || 'unknown') + ') is not eligible to enter a Dungeon');
      }
    } else if (!isClassDungeonEligible(unit.heroClassId)) {
      return reject('Party leader class (' + (unit.heroClassId || 'unknown') + ') is not eligible to enter a Dungeon');
    }
    const enterDngLockedHero = _cbGetUnitLockedHero(world, unit);
    if (enterDngLockedHero) {
      return reject(enterDngLockedHero.name + ' is committed to active formal training and cannot enter a Dungeon');
    }

    const poi = (ow.pois || []).find(function(p) {
      if (p.type !== 'dungeon_entrance') return false;
      if (payload.poiId) return p.id === payload.poiId;
      return unit.x === p.x && unit.y === p.y;
    });
    if (!poi) {
      return reject('Party must complete its march onto a Dungeon Entrance before entering');
    }
    if (unit.status === 'marching') {
      return reject('Wait until the party finishes moving into ' + poi.name + ' before entering');
    }
    if (unit.x !== poi.x || unit.y !== poi.y) {
      return reject('Party must stand directly on ' + poi.name + ' before entering');
    }
    const blockingTarget = getBlockingMilitaryTargetForAccess(ow, 'overworld_poi', poi.id);
    if (blockingTarget) {
      return reject('Access to ' + poi.name + ' is blocked by ' + blockingTarget.name + ' — clear it with a Field Army first');
    }

    if (unit.marchPlan && unit.marchPlan.activeJobId && scheduler) {
      scheduler.cancelJob(unit.marchPlan.activeJobId);
    }
    unit.x = poi.x;
    unit.y = poi.y;
    unit.status = 'in_dungeon';
    unit.marchPlan = null;
    unit.activeDungeonPoiId = poi.id;
    unit.activeDungeonId = poi.dungeonId;

    world.stats.dungeonsEntered = (world.stats.dungeonsEntered || 0) + 1;

    const city = getPrimaryCity(state);

    const envelopeData = {
      campaignId: world.campaignId || (world.id + '_' + (world.seedCode || 'STAR')),
      seedCode: world.seedCode || 'STAR-7777',
      houseName: (world.player && world.player.houseName) || 'House Vanguard',
      cityId: city ? city.id : null,
      cityName: city ? city.name : 'Oakhaven Bastion',
      cityCoords: city ? { x: city.x, y: city.y } : null,
      partyUnitId: unit.id,
      hero: hero ? {
        id: hero.id,
        name: hero.name,
        classId: hero.classId,
        canEnterDungeon: hero.canEnterDungeon,
        level: hero.level,
        xp: hero.xp,
        equipment: hero.equipment || null,
        cosmetics: hero.cosmetics || null
      } : {
        id: unit.leaderHeroId || 'hero_1',
        name: unit.shortName,
        classId: unit.heroClassId,
        canEnterDungeon: true,
        level: 1,
        xp: 0
      },
      dungeon: {
        poiId: poi.id,
        dungeonId: poi.dungeonId,
        profileId: poi.profileId || 'starfall_vaults',
        name: poi.name,
        coords: { x: poi.x, y: poi.y }
      }
    };

    const envelope = payload.skipStorageWrite
      ? createDungeonEntryEnvelope(envelopeData)
      : writeDungeonEntryHandoff(envelopeData);

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.DUNGEON_ENTERED, {
        unitId: unit.id,
        unitName: unit.shortName,
        poiId: poi.id,
        dungeonId: poi.dungeonId,
        dungeonName: poi.name
      }, simTimeMs);
    }

    evaluateTaskDAG(state, eventStream);
    return accept({
      unitId: unit.id,
      poiId: poi.id,
      dungeonId: poi.dungeonId,
      envelope: envelope
    });
  }

  // ---------------------------------------------------------------------------
  // 9D2. EXIT DUNGEON TO SURFACE (Safely surface a party marked in_dungeon)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.EXIT_DUNGEON_TO_SURFACE) {
    const unitId = payload.unitId || ow.selectedUnitId;
    const unit = (ow.units || []).find(function(u) { return u.id === unitId && u.alive; });
    if (!unit) return reject('No active party found');
    unit.status = 'idle';
    unit.marchPlan = null;
    unit.activeDungeonPoiId = null;
    unit.activeDungeonId = null;
    return accept({ unitId: unit.id, x: unit.x, y: unit.y, status: 'idle' });
  }

  // ---------------------------------------------------------------------------
  // 9E. RESOLVE DUNGEON RETURN (Extraction Return March, Recall Scroll, or Defeat)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.RESOLVE_DUNGEON_RETURN) {
    const outcome = payload.outcome === 'defeated' ? 'defeated' : 'extracted';
    const method = payload.method || 'Floor 1 Ascending Stairs (<)';
    const loot = payload.lootSummary || {};
    const city = getPrimaryCity(state);

    let unit = null;
    if (payload.partyUnitId) {
      unit = (ow.units || []).find(function(u) { return u.id === payload.partyUnitId && u.alive; });
    }
    if (!unit) {
      unit = (ow.units || []).find(function(u) { return u.status === 'in_dungeon' && u.alive; })
          || (ow.units || []).find(function(u) { return u.unitType === 'hero_party' && u.alive; });
    }
    if (!unit) return reject('No Vanguard Party found to resolve dungeon return');

    // Sync hero progression back to Overworld roster
    const hero = (world.heroes || []).find(function(h) {
      return h.id === (payload.heroId || unit.leaderHeroId);
    });
    if (hero) {
      if (typeof payload.heroLevel === 'number' && payload.heroLevel > hero.level) {
        hero.level = payload.heroLevel;
      }
      if (typeof payload.heroXp === 'number' && payload.heroXp >= 0) {
        hero.xp = payload.heroXp;
      }
      if (typeof payload.heroMaxXp === 'number' && payload.heroMaxXp > 0) {
        hero.maxXp = payload.heroMaxXp;
      }
      if (payload.heroBonusStats && typeof payload.heroBonusStats === 'object') {
        hero.bonusStats = normalizeHeroBonusStats(payload.heroBonusStats);
      }
      if (payload.heroKnowledge && typeof payload.heroKnowledge === 'object') {
        hero.knowledge = normalizeHeroKnowledge(payload.heroKnowledge);
      }
      if (payload.heroDevelopment && typeof payload.heroDevelopment === 'object') {
        const preservedLock = (hero.development && hero.development.activityLock) ? hero.development.activityLock : null;
        hero.development = JSON.parse(JSON.stringify(payload.heroDevelopment));
        if (preservedLock && !hero.development.activityLock) {
          hero.development.activityLock = preservedLock;
        }
        normalizeHeroDevelopment(hero);
      }
      if (typeof payload.heroStatPoints === 'number' && payload.heroStatPoints >= 0) {
        hero.statPoints = payload.heroStatPoints;
      }
      if (typeof payload.heroTalentPoints === 'number' && payload.heroTalentPoints >= 0) {
        hero.talentPoints = payload.heroTalentPoints;
      }
      if (payload.heroTalentsAllocated && typeof payload.heroTalentsAllocated === 'object') {
        hero.talentsAllocated = Object.assign({}, payload.heroTalentsAllocated);
      }
      if (payload.heroEquipment && typeof payload.heroEquipment === 'object') {
        const nextEq = Object.assign({}, hero.equipment || {});
        const eqKeys = ['weapon', 'armor', 'helm', 'boots', 'accessory', 'pickaxe'];
        for (let ei = 0; ei < eqKeys.length; ei++) {
          const ek = eqKeys[ei];
          if (Object.prototype.hasOwnProperty.call(payload.heroEquipment, ek)) {
            nextEq[ek] = payload.heroEquipment[ek] ? JSON.parse(JSON.stringify(payload.heroEquipment[ek])) : null;
          }
        }
        hero.equipment = nextEq;
      }
      if (Array.isArray(payload.heroBagGear)) {
        const wornUids = {};
        const eqKeys2 = ['weapon', 'armor', 'helm', 'boots', 'accessory', 'pickaxe'];
        for (let ei = 0; ei < eqKeys2.length; ei++) {
          const wIt = hero.equipment && hero.equipment[eqKeys2[ei]];
          if (wIt && wIt.uid) wornUids[wIt.uid] = true;
        }
        const seenBag = {};
        const nextBag = [];
        for (let bi = 0; bi < payload.heroBagGear.length; bi++) {
          const g = payload.heroBagGear[bi];
          if (!g || typeof g !== 'object') continue;
          if (g.uid && (wornUids[g.uid] || seenBag[g.uid])) continue;
          if (g.uid) seenBag[g.uid] = true;
          nextBag.push(normalizeEquipmentItem(JSON.parse(JSON.stringify(g))));
        }
        hero.bagGear = nextBag;
      }
      if (Array.isArray(payload.heroCarriedPack)) {
        hero.carriedPack = JSON.parse(JSON.stringify(payload.heroCarriedPack));
        hero._consumablesMigrated = true;
      }
      syncHeroConsumablesMirror(hero);
      if (payload.heroAbilityGrants && typeof payload.heroAbilityGrants === 'object') {
        hero.abilityGrants = JSON.parse(JSON.stringify(payload.heroAbilityGrants));
      }
      if (payload.heroQuickSlots && typeof payload.heroQuickSlots === 'object') {
        hero.quickSlots = JSON.parse(JSON.stringify(payload.heroQuickSlots));
      }
      if (typeof payload.heroQuickSlotsCustomized === 'boolean') {
        hero._quickSlotsCustomized = payload.heroQuickSlotsCustomized;
      }
      if (payload.heroQuickSlotsInitialized && typeof payload.heroQuickSlotsInitialized === 'object') {
        hero._quickSlotsInitialized = Object.assign({}, payload.heroQuickSlotsInitialized);
      }
      if (payload.heroAbilityCooldowns && typeof payload.heroAbilityCooldowns === 'object') {
        hero.abilityCooldowns = Object.assign({}, payload.heroAbilityCooldowns);
      }
      if (payload.heroAbilityCooldownUntilSimMs && typeof payload.heroAbilityCooldownUntilSimMs === 'object') {
        hero.abilityCooldownUntilSimMs = Object.assign({}, hero.abilityCooldownUntilSimMs || {}, payload.heroAbilityCooldownUntilSimMs);
      }
      normalizeActorAbilityState(hero);
      refreshHeroDerivedStats(hero, world.progression);
    }

    const poiId = payload.dungeonPoiId || unit.activeDungeonPoiId;
    const poi = (ow.pois || []).find(function(p) { return p.id === poiId; })
             || (ow.pois || []).find(function(p) { return p.type === 'dungeon_entrance'; });

    unit.activeDungeonPoiId = null;
    unit.activeDungeonId = null;
    ow.selectedUnitId = unit.id;

    if (outcome === 'defeated') {
      // Non-Permanent Defeat (Golden Rule #2): Express-return directly to City Adventurers Guild Hall
      if (unit.marchPlan && unit.marchPlan.activeJobId && scheduler) {
        scheduler.cancelJob(unit.marchPlan.activeJobId);
      }
      if (city) {
        unit.x = city.x;
        unit.y = city.y;
        if (loot.salvagedGold > 0) {
          city.stockpile.gold = (city.stockpile.gold || 0) + loot.salvagedGold;
        }
      }
      unit.status = 'idle';
      unit.marchPlan = null;
      unit.hp = unit.maxHp;
      unit.cargo = null;

      if (eventStream) {
        eventStream.publish(STREAM_TOPICS.DUNGEON_RETURNED, {
          outcome: 'defeated',
          method: 'Guild Scout Rescue',
          unitId: unit.id,
          unitName: unit.shortName,
          killerName: payload.killerName || 'Abyssal Guardian',
          floorDepth: payload.floorDepth || 1,
          salvagedGold: loot.salvagedGold || 0,
          cityName: city ? city.name : 'Bastion'
        }, simTimeMs);
      }

      evaluateTaskDAG(state, eventStream);
      return accept({ outcome: 'defeated', unitId: unit.id, x: unit.x, y: unit.y, salvagedGold: loot.salvagedGold || 0 });
    }

    // Outcome: 'extracted'
    unit.hp = unit.maxHp;
    unit.status = 'idle';
    unit.marchPlan = null;

    if (!unit.cargo) {
      unit.cargo = { gold: 0, ore: 0, gems: 0, gearCount: 0, gearItems: [] };
    }
    if (!Array.isArray(unit.cargo.gearItems)) unit.cargo.gearItems = [];
    const incomingGear = Array.isArray(payload.extractedGear) ? payload.extractedGear : [];
    const bagAlreadySynced = Boolean(hero && Array.isArray(payload.heroBagGear));
    if (!bagAlreadySynced) {
      for (let gi = 0; gi < incomingGear.length; gi++) {
        unit.cargo.gearItems.push(incomingGear[gi]);
      }
    }
    unit.cargo.gold      = (unit.cargo.gold      || 0) + (loot.gold      || 0);
    unit.cargo.ore       = (unit.cargo.ore       || 0) + (loot.ore       || 0);
    unit.cargo.gems      = (unit.cargo.gems      || 0) + (loot.gems      || 0);
    unit.cargo.gearCount = (unit.cargo.gearCount || 0) + Math.max(loot.gearCount || 0, incomingGear.length);

    const isRecallScroll = String(method).indexOf('Recall Scroll') !== -1;
    let returnMarchStarted = false;
    let surfacedAtEntrance = false;

    if (isRecallScroll) {
      // Astral Recall Scroll: Instant exit to the surface at the Dungeon Entrance POI (idle, cargo intact).
      // Player chooses which City or destination to march to next on the Overworld.
      if (poi) {
        unit.x = poi.x;
        unit.y = poi.y;
        revealOverworldVision(ow, unit.x, unit.y, unit.visionRadius || 5, { simTimeMs: simTimeMs, eventStream: eventStream });
      }
      surfacedAtEntrance = true;
    } else {
      // Surface extraction via Floor 1 Stairs or Boss Portal: Exit at Vault POI & begin timed Return March home
      if (poi) {
        unit.x = poi.x;
        unit.y = poi.y;
        revealOverworldVision(ow, unit.x, unit.y, unit.visionRadius || 5, { simTimeMs: simTimeMs, eventStream: eventStream });
      }
      if (city && (unit.x !== city.x || unit.y !== city.y)) {
        const marchRes = dispatchWargameCommand({
          type: COMMAND_TYPES.ORDER_UNIT_MARCH,
          payload: {
            unitId: unit.id,
            targetX: city.x,
            targetY: city.y,
            intent: 'return_city',
            targetCityId: city.id
          }
        }, state, scheduler, eventStream);
        returnMarchStarted = Boolean(marchRes && marchRes.ok);
      } else if (city) {
        depositUnitCargoAtCity(unit, city, state, simTimeMs, eventStream);
      }
    }

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.DUNGEON_RETURNED, {
        outcome: 'extracted',
        method: method,
        unitId: unit.id,
        unitName: unit.shortName,
        expressReturn: false,
        surfacedAtEntrance: surfacedAtEntrance,
        returnMarchStarted: returnMarchStarted,
        lootSummary: loot,
        cityName: city ? city.name : 'Bastion'
      }, simTimeMs);
    }

    evaluateTaskDAG(state, eventStream);
    return accept({
      outcome: 'extracted',
      expressReturn: false,
      surfacedAtEntrance: surfacedAtEntrance,
      returnMarchStarted: returnMarchStarted,
      unitId: unit.id,
      x: unit.x,
      y: unit.y
    });
  }

  // ---------------------------------------------------------------------------
  // 10. CLAIM TASK REWARD
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.CLAIM_TASK_REWARD) {
    const taskId = payload.taskId;
    const tDef = CAMPAIGN_TASKS_DAG.find(function(t) { return t.id === taskId; });
    if (!tDef) return reject('Unknown task ID: ' + taskId);

    evaluateTaskDAG(state, eventStream);
    const entry = world.tasks[taskId];
    if (!entry || entry.status !== 'completed') {
      return reject('Task is not ready to claim');
    }

    entry.status = 'claimed';
    entry.claimedAtSimMs = simTimeMs;

    const city = getPrimaryCity(state);
    const targetStock = city ? city.stockpile : world.realmStockpile;
    const r = tDef.reward || {};

    if (r.wood)  targetStock.wood  = (targetStock.wood  || 0) + r.wood;
    if (r.stone) targetStock.stone = (targetStock.stone || 0) + r.stone;
    if (r.food)  targetStock.food  = (targetStock.food  || 0) + r.food;
    if (r.gold)  targetStock.gold  = (targetStock.gold  || 0) + r.gold;

    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.TASK_CLAIMED, {
        taskId: taskId,
        title: tDef.title,
        rewardLabel: tDef.rewardLabel,
        reward: r
      }, simTimeMs);
    }

    evaluateTaskDAG(state, eventStream);

    return accept({
      taskId: taskId,
      reward: r,
      stockpile: targetStock
    });
  }

  // ---------------------------------------------------------------------------
  // 11. SET SIMULATION SPEED / PAUSE
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.SET_SIM_SPEED) {
    if (typeof payload.paused === 'boolean') {
      world.clock.paused = payload.paused;
      if (eventStream) {
        eventStream.publish(STREAM_TOPICS.CLOCK_PAUSED, { paused: world.clock.paused }, simTimeMs);
      }
    }
    if (typeof payload.speedMultiplier === 'number' && payload.speedMultiplier > 0) {
      world.clock.speedMultiplier = payload.speedMultiplier;
      if (eventStream) {
        eventStream.publish(STREAM_TOPICS.CLOCK_SPEED_CHANGED, { speedMultiplier: world.clock.speedMultiplier }, simTimeMs);
      }
    }
    return accept({
      paused: world.clock.paused,
      speedMultiplier: world.clock.speedMultiplier
    });
  }

  // ---------------------------------------------------------------------------
  // 12. SWITCH ACTIVE VIEWPORT (Respecting Campaign Phase Gating!)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.SWITCH_VIEW) {
    const targetView = payload.view;
    if (targetView === WARGAME_VIEWS.CITY && Object.keys(world.cities || {}).length === 0) {
      return reject('You must found your first Bastion City with your Pioneer Settler before entering City View');
    }
    if (targetView === WARGAME_VIEWS.GUILD) {
      const city = getPrimaryCity(state);
      const hasGuildHall = Boolean(city && city.buildings && city.buildings.guild_hall >= 1);
      if (!hasGuildHall) {
        return reject('Construct the Adventurers Guild Hall in your City before opening the Guild Recruitment Hall');
      }
    }
    state.activeView = targetView;
    return accept({ activeView: state.activeView });
  }

  // ---------------------------------------------------------------------------
  // 10B. AUTHORITATIVE PERSONAL RESEARCH & HERO TRAINING COMMANDS (TR-02 / MCF-02A)
  // ---------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.START_RESEARCH) {
    const cRes = resolveExecCityResult();
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;
    const prog = ensureProgressionState(world);
    const primaryPid = getCanonicalPlayerId(state);
    const pid = execPlayerId;
    const playerResearchQ = getPlayerResearchQueue(prog, pid, primaryPid);
    const researchItemId = String(payload.researchItemId || '');
    const itemDef = PROTOTYPE_RESEARCH_ITEMS[researchItemId] || null;
    if (!itemDef) return reject('Unknown research project: ' + researchItemId);
    if (itemDef.deprecated === true && payload.allowDeprecated !== true) {
      return reject(itemDef.name + ' is retired from active research');
    }
    const maxHeroLvl = (world.heroes || []).reduce(function(m, h) {
      if (!h || !isOwnedHero(h)) return m;
      return Math.max(m, h.level || 1);
    }, 1);
    const acadEffects = getCityAcademyBenefitEffects(city);
    const activeEffs = collectActiveEffects(prog, { playerId: pid, extraEffects: acadEffects });
    const speedAdditive = resolveNumericStat(0, 'personal', activeEffs.modifiers, { effectType: EFFECT_TYPES.RESEARCH_SPEED_MODIFIER }).finalValue;
    const globalResMult = getConfigValue(prog, 'global_research_speed_mult') || 1;
    const speedBonus = ((1 + speedAdditive) * globalResMult) - 1;
    const res = startOrEnqueueResearch(prog, {
      ownerId: pid,
      ownerType: OWNER_TYPES.PLAYER,
      researchItemId: researchItemId,
      fundingCityId: city.id,
      queue: playerResearchQ,
      nowMs: simTimeMs,
      stockpile: city.stockpile,
      goldTreasury: 'stockpile',
      speedBonus: speedBonus,
      eligibilityCtx: {
        city: city,
        buildings: city.buildings || {},
        heroLevel: maxHeroLvl,
        playerLevel: maxHeroLvl
      }
    });
    if (!res.ok) {
      const msg = (Array.isArray(res.unmetConditions) && res.unmetConditions[0] && res.unmetConditions[0].reason)
        ? res.unmetConditions[0].reason
        : (res.reason === 'unaffordable' && Array.isArray(res.shortfalls) && res.shortfalls.length > 0
          ? ('Insufficient funds in ' + city.name + ': ' + res.shortfalls.map(function(s) { return (s.resourceId || s.currencyId) + ' ' + Math.ceil(s.required || 0); }).join(', '))
          : ('Cannot start research: ' + res.reason));
      return reject(msg);
    }
    return accept({ queuedAs: res.queuedAs, entry: res.entry, fundingCityId: city.id });
  }

  if (cmdType === COMMAND_TYPES.PAUSE_RESEARCH) {
    const prog = ensureProgressionState(world);
    const playerResearchQ = getPlayerResearchQueue(prog, execPlayerId, getCanonicalPlayerId(state));
    const res = pauseResearchItem(prog, String(payload.researchItemId || ''), simTimeMs, playerResearchQ);
    if (!res.ok) return reject('Cannot pause research: ' + res.reason);
    return accept(res);
  }

  if (cmdType === COMMAND_TYPES.RESUME_RESEARCH) {
    const prog = ensureProgressionState(world);
    const playerResearchQ = getPlayerResearchQueue(prog, execPlayerId, getCanonicalPlayerId(state));
    const res = resumeResearchItem(prog, String(payload.researchItemId || ''), simTimeMs, playerResearchQ);
    if (!res.ok) return reject('Cannot resume research: ' + res.reason);
    return accept(res);
  }

  if (cmdType === COMMAND_TYPES.CANCEL_RESEARCH) {
    const prog = ensureProgressionState(world);
    const primaryPid = getCanonicalPlayerId(state);
    const playerResearchQ = getPlayerResearchQueue(prog, execPlayerId, primaryPid);
    const rId = String(payload.researchItemId || '');
    const activeMatch = (playerResearchQ.activeItems || []).find(function(a) { return a && a.researchItemId === rId; }) || null;
    let refundCity = null;
    if (activeMatch && activeMatch.fundingCityId && world.cities && world.cities[activeMatch.fundingCityId]) {
      const cand = world.cities[activeMatch.fundingCityId];
      if (getCityOwnerPlayerId(cand, state) === execPlayerId) refundCity = cand;
    }
    if (!refundCity && activeMatch) {
      const owned = getOwnedCities(state, execPlayerId);
      if (owned.length === 1) refundCity = owned[0];
    }
    const refundRatio = getConfigValue(prog, 'cancel_refund_ratio');
    const res = cancelResearchItem(prog, rId, {
      queue: playerResearchQ,
      nowMs: simTimeMs,
      refundPolicy: REFUND_POLICIES.FIXED_PERCENT,
      refundRatio: typeof refundRatio === 'number' ? refundRatio : 0.5,
      stockpile: refundCity ? refundCity.stockpile : null,
      goldTreasury: 'stockpile'
    });
    if (!res.ok) return reject('Cannot cancel research: ' + res.reason);
    advanceSimClockProgression(state, eventStream);
    return accept(Object.assign({}, res, { refundCityId: refundCity ? refundCity.id : null }));
  }

  if (cmdType === COMMAND_TYPES.REORDER_RESEARCH_QUEUE) {
    const prog = ensureProgressionState(world);
    const playerResearchQ = getPlayerResearchQueue(prog, execPlayerId, getCanonicalPlayerId(state));
    const res = reorderPendingQueue(prog, Number(payload.fromIdx), Number(payload.toIdx), playerResearchQ);
    if (!res.ok) return reject('Cannot reorder research queue: ' + res.reason);
    if (playerResearchQ && Array.isArray(playerResearchQ.pendingItems)) {
      for (let pi = 0; pi < playerResearchQ.pendingItems.length; pi++) {
        if (!playerResearchQ.pendingItems[pi]) continue;
        playerResearchQ.pendingItems[pi].status = 'pending';
        playerResearchQ.pendingItems[pi].blockedReason = null;
        playerResearchQ.pendingItems[pi].blockedCode = null;
      }
    }
    advanceSimClockProgression(state, eventStream);
    return accept(res);
  }

  if (cmdType === COMMAND_TYPES.START_HERO_TRAINING) {
    const cRes = resolveExecCityResult();
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;
    const hero = (world.heroes || []).find(function(h) { return h && h.id === payload.heroId; }) || null;
    if (!hero) return reject('Hero not found');
    if (!isOwnedHero(hero)) return reject('Actor does not own hero "' + hero.id + '"');
    normalizeHeroDevelopment(hero);

    const courseId = String(payload.trainingDefinitionId || payload.courseId || '');
    const catalog = getAllTrainingDefinitions();
    const courseDef = catalog[courseId] || null;
    if (!courseDef) return reject('Unknown training course: ' + courseId);
    if (courseDef.deprecated === true && payload.allowDeprecated !== true) {
      return reject(courseDef.name + ' is retired from active training');
    }

    const presentAtCity = isHeroPresentAtCity(world, city, hero);
    if (!presentAtCity) {
      return reject(hero.name + ' must be physically present at ' + city.name + ' to enroll in formal training');
    }

    const prog = ensureProgressionState(world);
    const primaryPid = getCanonicalPlayerId(state);
    const pid = execPlayerId;
    const playerTrainingQ = getPlayerTrainingQueue(prog, pid, primaryPid);
    const acadEffects = getCityAcademyBenefitEffects(city);
    const activeEffs = collectActiveEffects(prog, { playerId: pid, extraEffects: acadEffects });
    const trainSpeedAdditive = resolveNumericStat(0, 'hero', activeEffs.modifiers, { effectType: EFFECT_TYPES.TRAINING_SPEED_MODIFIER }).finalValue;
    const globalTrainMult = getConfigValue(prog, 'global_training_speed_mult') || 1;
    const speedBonus = ((1 + trainSpeedAdditive) * globalTrainMult) - 1;

    // Prevent enrolling a course whose qualification is already pending or already qualified
    const existingQual = hero.development && hero.development.qualifications && hero.development.qualifications[courseId];
    if (existingQual && existingQual.courseCompleted && !existingQual.qualified) {
      return reject(hero.name + ' already completed instruction for ' + courseDef.name + ' — complete the Guild Practice Hall trial to qualify');
    }
    if (courseDef.abilityGrant && hero.abilityGrants && Array.isArray(hero.abilityGrants.learned) && hero.abilityGrants.learned.indexOf(courseDef.abilityGrant) !== -1) {
      return reject(hero.name + ' has already learned ' + courseDef.name);
    }

    const eligCtx = _cbBuildTrainingEligContext(state, hero, city);
    const startRes = startOrEnqueueTraining(prog, {
      ownerId: pid,
      ownerType: OWNER_TYPES.PLAYER,
      fundingCityId: city.id,
      serviceCityId: city.id,
      queue: playerTrainingQ,
      subjectType: SUBJECT_TYPES.HERO,
      subjectId: hero.id,
      trainingDefinitionId: courseId,
      nowMs: simTimeMs,
      subjectAvailable: presentAtCity,
      stockpile: city.stockpile,
      goldTreasury: 'stockpile',
      speedBonus: speedBonus,
      eligibilityCtx: eligCtx,
      trainingCatalog: catalog,
      allowPending: payload.allowPending !== false
    });

    if (!startRes.ok) {
      const msg = (Array.isArray(startRes.unmetConditions) && startRes.unmetConditions[0] && startRes.unmetConditions[0].reason)
        ? startRes.unmetConditions[0].reason
        : (startRes.reason === 'unaffordable' && Array.isArray(startRes.shortfalls) && startRes.shortfalls.length > 0
          ? ('Insufficient funds in ' + city.name + ': ' + startRes.shortfalls.map(function(s) { return (s.resourceId || s.currencyId || 'gold') + ' ' + Math.ceil(s.required || 0); }).join(', '))
          : (startRes.reason === 'already_in_training_queue'
            ? (hero.name + ' already has ' + courseDef.name + ' in the Training Queue')
            : ('Cannot enroll ' + courseDef.name + ': ' + startRes.reason)));
      return reject(msg);
    }

    if (startRes.entry && courseDef) {
      let reqFac = courseDef.guildId || null;
      if (!reqFac && Array.isArray(courseDef.prerequisites)) {
        const bPrereq = courseDef.prerequisites.find(function(pr) { return pr && pr.type === 'building' && pr.buildingId; });
        if (bPrereq) reqFac = bPrereq.buildingId;
      }
      if (reqFac) startRes.entry.requiredFacilityId = reqFac;
      startRes.entry.courseName = courseDef.name;
    }

    if (startRes.queuedAs === 'active') {
      hero.development.activityLock = {
        type: 'formal_training',
        queueEntryId: startRes.entry.queueEntryId,
        courseId: courseId,
        courseName: courseDef.name,
        guildId: courseDef.guildId || null,
        cityId: city.id,
        startedAtSimMs: simTimeMs
      };
      if (eventStream) {
        eventStream.publish(STREAM_TOPICS.TRAINING_STARTED, {
          heroId: hero.id,
          heroName: hero.name,
          cityId: city.id,
          courseId: courseId,
          courseName: courseDef.name,
          guildId: courseDef.guildId || null,
          queuedAs: 'active',
          durationMs: startRes.entry.effectiveDurationMs
        }, simTimeMs);
      }
    } else if (eventStream) {
      eventStream.publish(STREAM_TOPICS.TRAINING_STARTED, {
        heroId: hero.id,
        heroName: hero.name,
        cityId: city.id,
        courseId: courseId,
        courseName: courseDef.name,
        guildId: courseDef.guildId || null,
        queuedAs: 'pending'
      }, simTimeMs);
    }

    return accept({ queuedAs: startRes.queuedAs, entry: startRes.entry, fundingCityId: city.id, goldRemaining: city.stockpile.gold });
  }

  if (cmdType === COMMAND_TYPES.CANCEL_HERO_TRAINING || cmdType === COMMAND_TYPES.REMOVE_QUEUED_HERO_TRAINING) {
    const prog = ensureProgressionState(world);
    const primaryPid = getCanonicalPlayerId(state);
    const playerTrainingQ = getPlayerTrainingQueue(prog, execPlayerId, primaryPid);
    const heroId = payload.heroId ? String(payload.heroId) : null;
    const courseId = payload.trainingDefinitionId || payload.courseId || null;
    const queueEntryId = payload.queueEntryId || null;

    if (cmdType === COMMAND_TYPES.REMOVE_QUEUED_HERO_TRAINING) {
      const pIdx = (playerTrainingQ && Array.isArray(playerTrainingQ.pendingItems))
        ? playerTrainingQ.pendingItems.findIndex(function(p) {
          if (queueEntryId && p.queueEntryId === queueEntryId) return true;
          return p.subjectId === heroId && p.trainingDefinitionId === courseId;
        })
        : -1;
      if (pIdx === -1) return reject('Queued training entry not found');
      const removed = playerTrainingQ.pendingItems.splice(pIdx, 1)[0];
      for (let pi = 0; pi < playerTrainingQ.pendingItems.length; pi++) {
        if (!playerTrainingQ.pendingItems[pi]) continue;
        playerTrainingQ.pendingItems[pi].status = 'pending';
        playerTrainingQ.pendingItems[pi].blockedReason = null;
        playerTrainingQ.pendingItems[pi].blockedCode = null;
      }
      if (eventStream) {
        eventStream.publish(STREAM_TOPICS.TRAINING_CANCELLED, {
          heroId: removed.subjectId,
          courseId: removed.trainingDefinitionId,
          courseName: removed.courseName || removed.trainingDefinitionId,
          removedFrom: 'pending',
          refundedRatio: 0
        }, simTimeMs);
      }
      advanceSimClockProgression(state, eventStream);
      return accept({ removedFrom: 'pending', entry: removed, refundedRatio: 0 });
    }

    // Active cancellation: resolve refund city strictly from the entry's bound fundingCityId (never arbitrary selected city)
    const activeMatch = (playerTrainingQ.activeItems || []).find(function(a) {
      if (queueEntryId && a.queueEntryId === queueEntryId) return true;
      return a.subjectId === heroId && a.trainingDefinitionId === courseId;
    }) || null;
    let refundCity = null;
    if (activeMatch && activeMatch.fundingCityId && world.cities && world.cities[activeMatch.fundingCityId]) {
      const cand = world.cities[activeMatch.fundingCityId];
      if (getCityOwnerPlayerId(cand, state) === execPlayerId) refundCity = cand;
    }
    if (!refundCity && activeMatch) {
      const owned = getOwnedCities(state, execPlayerId);
      if (owned.length === 1) refundCity = owned[0];
    }

    // Active cancellation: NO REFUND policy default (TR-02 §2.1), unfinished instruction lost, slot freed
    const refundRatioCfg = Number(getConfigValue(prog, 'training_active_cancel_refund') || 0);
    const cancelRes = cancelTrainingItem(prog, heroId, courseId, {
      queue: playerTrainingQ,
      queueEntryId: queueEntryId,
      nowMs: simTimeMs,
      refundPolicy: refundRatioCfg > 0 ? REFUND_POLICIES.FIXED_PERCENT : REFUND_POLICIES.NONE,
      refundRatio: refundRatioCfg,
      stockpile: refundCity ? refundCity.stockpile : null,
      goldTreasury: 'stockpile'
    });
    if (!cancelRes.ok) return reject('Cannot cancel training: ' + cancelRes.reason);

    const affectedHeroId = (cancelRes.entry && cancelRes.entry.subjectId) || heroId;
    const affectedHero = (world.heroes || []).find(function(h) { return h && h.id === affectedHeroId; }) || null;
    if (affectedHero && cancelRes.removedFrom === 'active') {
      normalizeHeroDevelopment(affectedHero);
      affectedHero.development.activityLock = null;
    }
    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.TRAINING_CANCELLED, {
        heroId: affectedHeroId,
        heroName: affectedHero ? affectedHero.name : affectedHeroId,
        courseId: cancelRes.entry ? cancelRes.entry.trainingDefinitionId : courseId,
        courseName: (cancelRes.entry && cancelRes.entry.courseName) || courseId,
        removedFrom: cancelRes.removedFrom,
        refundedRatio: cancelRes.refundedRatio || 0
      }, simTimeMs);
    }
    advanceSimClockProgression(state, eventStream);
    return accept(cancelRes);
  }

  if (cmdType === COMMAND_TYPES.REORDER_HERO_TRAINING_QUEUE) {
    const prog = ensureProgressionState(world);
    const playerTrainingQ = getPlayerTrainingQueue(prog, execPlayerId, getCanonicalPlayerId(state));
    const res = reorderPendingQueue(prog, Number(payload.fromIdx), Number(payload.toIdx), playerTrainingQ);
    if (!res.ok) return reject('Cannot reorder training queue: ' + res.reason);
    if (playerTrainingQ && Array.isArray(playerTrainingQ.pendingItems)) {
      for (let pi = 0; pi < playerTrainingQ.pendingItems.length; pi++) {
        if (!playerTrainingQ.pendingItems[pi]) continue;
        playerTrainingQ.pendingItems[pi].status = 'pending';
        playerTrainingQ.pendingItems[pi].blockedReason = null;
        playerTrainingQ.pendingItems[pi].blockedCode = null;
      }
    }
    advanceSimClockProgression(state, eventStream);
    return accept(res);
  }

  if (cmdType === COMMAND_TYPES.ENTER_PRACTICE_HALL) {
    const cRes = resolveExecCityResult();
    if (!cRes.ok) return reject(cRes.reason);
    const city = cRes.city;
    const hero = (world.heroes || []).find(function(h) { return h && h.id === payload.heroId; }) || null;
    if (!hero) return reject('Hero not found');
    if (!isOwnedHero(hero)) return reject('Actor does not own hero "' + hero.id + '"');
    normalizeHeroDevelopment(hero);
    if (!isHeroPresentAtCity(world, city, hero)) {
      return reject(hero.name + ' must be at ' + city.name + ' to enter the Guild Practice Hall');
    }
    const lock = _cbGetHeroActivityLock(world, hero);
    if (lock) {
      return reject(hero.name + ' is currently committed to active instruction (' + (lock.courseName || lock.courseId) + ')');
    }
    const courseId = String(payload.courseId || '');
    const courseDef = getAllTrainingDefinitions()[courseId] || null;
    if (!courseDef || !courseDef.qualification) {
      return reject('Selected course does not require a Practice Hall qualification');
    }
    if (courseDef.qualification.type === 'assigned_activity') {
      return reject(courseDef.name + ' qualifies through Overworld field activity rather than the indoor Practice Hall');
    }
    const qual = hero.development.qualifications && hero.development.qualifications[courseId];
    if (!qual || !qual.courseCompleted) {
      return reject(hero.name + ' must finish formal instruction for ' + courseDef.name + ' before entering the Practice Hall');
    }
    if (qual.qualified) {
      return reject(hero.name + ' has already passed qualification for ' + courseDef.name);
    }
    return accept({
      heroId: hero.id,
      cityId: city.id,
      courseId: courseId,
      courseName: courseDef.name,
      abilityGrant: courseDef.abilityGrant || null,
      guildId: courseDef.guildId || null,
      qualification: JSON.parse(JSON.stringify(qual))
    });
  }

  if (cmdType === COMMAND_TYPES.EXIT_PRACTICE_HALL) {
    const hero = (world.heroes || []).find(function(h) { return h && h.id === payload.heroId; }) || null;
    if (!hero) return reject('Hero not found');
    if (!isOwnedHero(hero)) return reject('Actor does not own hero "' + hero.id + '"');
    normalizeHeroDevelopment(hero);
    const courseId = String(payload.courseId || '');
    const courseDef = getAllTrainingDefinitions()[courseId] || null;
    if (!courseDef) return reject('Unknown training course: ' + courseId);

    // Strictly revoke any temporary practice_trial grant on exit (never leaks!)
    if (courseDef.abilityGrant) {
      revokeAbilityAccess(hero, courseDef.abilityGrant, 'practice_trial');
    }

    const qual = hero.development.qualifications && hero.development.qualifications[courseId];
    if (!qual || !qual.courseCompleted) {
      return accept({ heroId: hero.id, courseId: courseId, qualified: false, progress: 0, target: 0 });
    }

    // Merge ONLY authorized qualification progress (never accepts XP/loot/gold/codex from Practice Hall!)
    const reportedProgress = Math.max(0, Math.floor(Number(payload.progress || 0)));
    const delta = Math.max(0, reportedProgress - (qual.progress || 0));
    if (delta > 0 && !qual.qualified) {
      recordQualificationProgress(hero, courseId, delta, simTimeMs);
    }

    let newlyQualified = false;
    if (!qual.qualified && qual.progress >= (qual.target || 1)) {
      const doneRes = completeQualification(hero, courseId, simTimeMs);
      if (doneRes.ok && doneRes.newlyQualified) {
        newlyQualified = true;
        hero.development.completedCourses[courseId] = {
          completedAt: simTimeMs,
          qualifiedAt: simTimeMs
        };
        if (courseDef.abilityGrant) {
          grantAbilityAccess(hero, courseDef.abilityGrant, 'learned');
          if (eventStream) {
            eventStream.publish(STREAM_TOPICS.ABILITY_LEARNED, {
              heroId: hero.id,
              heroName: hero.name,
              abilityId: courseDef.abilityGrant,
              courseId: courseId,
              courseName: courseDef.name
            }, simTimeMs);
          }
          _cbPushProgressionNotice(state, {
            kind: 'ability_learned',
            heroId: hero.id,
            heroName: hero.name,
            courseId: courseId,
            courseName: courseDef.name,
            abilityId: courseDef.abilityGrant,
            simTimeMs: simTimeMs
          });
        }
        if (courseDef.subjectGrant && courseDef.subjectGrant.subjectId) {
          grantHeroSubjectCredit(hero, courseDef.subjectGrant.subjectId, courseDef.subjectGrant.credit || 100, {
            campaignPhase: getHeroCampaignPhase(world),
            source: 'practice_qualification:' + courseId
          });
        }
        if (eventStream) {
          eventStream.publish(STREAM_TOPICS.PRACTICE_QUALIFICATION_PASSED, {
            heroId: hero.id,
            heroName: hero.name,
            courseId: courseId,
            courseName: courseDef.name,
            abilityId: courseDef.abilityGrant || null
          }, simTimeMs);
        }
        refreshHeroDerivedStats(hero, world.progression);
      }
    }

    return accept({
      heroId: hero.id,
      courseId: courseId,
      qualified: Boolean(qual.qualified),
      newlyQualified: newlyQualified,
      progress: qual.progress,
      target: qual.target
    });
  }

  if (cmdType === COMMAND_TYPES.RESET_PRACTICE_HALL) {
    return accept({ resetAtSimMs: simTimeMs });
  }

  return reject('Unsupported command type: ' + cmdType);
}

export const MAX_CLOCK_STEPS_PER_ADVANCE = 500;
export const MAX_OFFLINE_CATCHUP_MS = 24 * 60 * 60 * 1000;
const MAX_OFFLINE_CATCHUP_ITERATIONS = 20;

function _cbGetHeroActivityLock(world, hero) {
  if (!world || !hero) return null;
  const prog = world.progression;
  if (prog) {
    const queuesToCheck = [];
    if (prog.trainingQueues && typeof prog.trainingQueues === 'object') {
      const qKeys = Object.keys(prog.trainingQueues);
      for (let qi = 0; qi < qKeys.length; qi++) {
        if (prog.trainingQueues[qKeys[qi]]) queuesToCheck.push(prog.trainingQueues[qKeys[qi]]);
      }
    }
    if (prog.trainingQueue && queuesToCheck.indexOf(prog.trainingQueue) === -1) {
      queuesToCheck.push(prog.trainingQueue);
    }
    for (let qi = 0; qi < queuesToCheck.length; qi++) {
      const q = queuesToCheck[qi];
      if (!q || !Array.isArray(q.activeItems)) continue;
      const active = q.activeItems.find(function(a) {
        return a && a.subjectType === 'hero' && a.subjectId === hero.id;
      });
      if (active) {
        return {
          type: 'formal_training',
          queueEntryId: active.queueEntryId || null,
          courseId: active.trainingDefinitionId,
          courseName: active.courseName || active.trainingDefinitionId,
          cityId: active.serviceCityId || active.fundingCityId || null
        };
      }
    }
  }
  if (hero.development && hero.development.activityLock) {
    return hero.development.activityLock;
  }
  return null;
}

function _cbGetUnitLockedHero(world, unit) {
  if (!world || !unit || !Array.isArray(world.heroes)) return null;
  const candidateIds = {};
  if (unit.leaderHeroId) candidateIds[unit.leaderHeroId] = true;
  if (Array.isArray(unit.heroIds)) {
    for (let i = 0; i < unit.heroIds.length; i++) {
      if (unit.heroIds[i]) candidateIds[unit.heroIds[i]] = true;
    }
  }
  if (Array.isArray(world.parties)) {
    for (let p = 0; p < world.parties.length; p++) {
      const pt = world.parties[p];
      if (!pt) continue;
      if (pt.id === unit.partyId || pt.unitId === unit.id || (unit.leaderHeroId && pt.leaderHeroId === unit.leaderHeroId)) {
        const mids = Array.isArray(pt.memberIds) ? pt.memberIds : [];
        for (let m = 0; m < mids.length; m++) {
          if (mids[m]) candidateIds[mids[m]] = true;
        }
      }
    }
  }
  const ids = Object.keys(candidateIds);
  for (let k = 0; k < ids.length; k++) {
    const h = world.heroes.find(function(hero) { return hero && hero.id === ids[k]; });
    if (h && _cbGetHeroActivityLock(world, h)) return h;
  }
  return null;
}

function _cbPushProgressionNotice(state, notice) {
  if (!state || !notice) return;
  if (!Array.isArray(state._pendingProgressionNotices)) {
    state._pendingProgressionNotices = [];
  }
  state._pendingProgressionNotices.push(notice);
  if (state._pendingProgressionNotices.length > 24) {
    state._pendingProgressionNotices.splice(0, state._pendingProgressionNotices.length - 24);
  }
}

function _cbBuildTrainingEligContext(state, hero, city) {
  const world = state && state.world ? state.world : null;
  const presentAtCity = Boolean(world && city && hero && isHeroPresentAtCity(world, city, hero));
  const locked = Boolean(world && hero && _cbGetHeroActivityLock(world, hero));
  return {
    hero: hero,
    heroLevel: hero ? (hero.level || 1) : 1,
    heroClassId: hero ? hero.classId : '',
    heroPresentAtCity: presentAtCity,
    heroBusy: locked,
    city: city,
    buildings: (city && city.buildings) ? city.buildings : {},
    campaignPhase: getHeroCampaignPhase(world)
  };
}

function _cbApplyCompletedTraining(state, completedItem, simNowMs, eventStream) {
  if (!state || !state.world || !completedItem || completedItem.subjectType !== 'hero') return;
  const world = state.world;
  const hero = (world.heroes || []).find(function(h) { return h && h.id === completedItem.subjectId; }) || null;
  if (!hero) return;
  normalizeHeroDevelopment(hero);
  hero.development.activityLock = null;

  const catalog = getAllTrainingDefinitions();
  const courseDef = catalog[completedItem.trainingDefinitionId] || null;
  const courseName = (courseDef && courseDef.name) || completedItem.courseName || completedItem.trainingDefinitionId;
  const phase = getHeroCampaignPhase(world);

  if (courseDef && courseDef.qualification) {
    ensureQualificationRecord(hero, courseDef, simNowMs);
    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.TRAINING_COMPLETED, {
        heroId: hero.id,
        heroName: hero.name,
        courseId: completedItem.trainingDefinitionId,
        courseName: courseName,
        requiresQualification: true,
        qualificationType: courseDef.qualification.type || 'practice_hall'
      }, simNowMs);
    }
    _cbPushProgressionNotice(state, {
      kind: 'training_completed',
      heroId: hero.id,
      heroName: hero.name,
      courseId: completedItem.trainingDefinitionId,
      courseName: courseName,
      requiresQualification: true,
      qualificationType: courseDef.qualification.type || 'practice_hall',
      simTimeMs: simNowMs
    });
  } else {
    hero.development.completedCourses[completedItem.trainingDefinitionId] = {
      completedAt: simNowMs,
      level: completedItem.completedLevel || 1
    };
    if (courseDef && courseDef.abilityGrant) {
      grantAbilityAccess(hero, courseDef.abilityGrant, 'learned');
      if (eventStream) {
        eventStream.publish(STREAM_TOPICS.ABILITY_LEARNED, {
          heroId: hero.id,
          heroName: hero.name,
          abilityId: courseDef.abilityGrant,
          courseId: completedItem.trainingDefinitionId,
          courseName: courseName
        }, simNowMs);
      }
      _cbPushProgressionNotice(state, {
        kind: 'ability_learned',
        heroId: hero.id,
        heroName: hero.name,
        courseId: completedItem.trainingDefinitionId,
        courseName: courseName,
        abilityId: courseDef.abilityGrant,
        simTimeMs: simNowMs
      });
    }
    const completedLvlDef = (courseDef && Array.isArray(courseDef.levels))
      ? courseDef.levels.find(function(l) { return l.level === (completedItem.completedLevel || 1); })
      : null;
    const subGrant = (completedLvlDef && completedLvlDef.subjectGrant) || (courseDef && courseDef.subjectGrant) || null;
    if (subGrant && subGrant.subjectId) {
      let creditToGrant = subGrant.credit || subGrant.creditBonus || getSubjectThresholdForNextLevel(subGrant.subjectId, 0);
      if (typeof subGrant.targetLevel === 'number' && subGrant.targetLevel > 0) {
        const curSub = hero.development.subjects[subGrant.subjectId];
        const curLvl = curSub ? (curSub.level || 0) : 0;
        const curCred = curSub ? (curSub.credit || 0) : 0;
        if (curLvl < subGrant.targetLevel) {
          let exactNeed = 0;
          for (let lvIdx = curLvl; lvIdx < subGrant.targetLevel; lvIdx++) {
            exactNeed += getSubjectThresholdForNextLevel(subGrant.subjectId, lvIdx);
          }
          creditToGrant = Math.max(1, Math.round((exactNeed - curCred) * 10000) / 10000);
        } else {
          // Already at or above course target level -> grant modest bounded training credit bonus (1/2 next threshold)
          const nextTh = getSubjectThresholdForNextLevel(subGrant.subjectId, curLvl);
          creditToGrant = Math.max(4, Math.min(nextTh, subGrant.creditBonus || Math.round(nextTh * 0.5)));
        }
      }
      const subRes = grantHeroSubjectCredit(hero, subGrant.subjectId, creditToGrant, {
        campaignPhase: phase,
        nowMs: simNowMs,
        source: 'formal_course:' + completedItem.trainingDefinitionId
      });
      // Stamp legacy migration key so reload backfill NEVER double-credits this completed rank
      const legacyMigKey = 'legacy_train:' + completedItem.trainingDefinitionId + ':' + (completedItem.completedLevel || 1);
      hero.development.completedCourses[legacyMigKey] = {
        completedAt: simNowMs,
        level: completedItem.completedLevel || 1
      };
      const unlockedMs = (subRes && Array.isArray(subRes.milestonesUnlocked)) ? subRes.milestonesUnlocked : [];
      if (unlockedMs.length > 0) {
        for (let mi = 0; mi < unlockedMs.length; mi++) {
          const ms = unlockedMs[mi];
          if (eventStream) {
            eventStream.publish(STREAM_TOPICS.TRAINING_MILESTONE, {
              heroId: hero.id,
              heroName: hero.name,
              subjectId: subGrant.subjectId,
              subjectName: (subRes && subRes.subjectName) || subGrant.subjectId,
              newLevel: ms.level,
              milestone: ms
            }, simNowMs);
          }
          _cbPushProgressionNotice(state, {
            kind: 'training_milestone',
            heroId: hero.id,
            heroName: hero.name,
            title: hero.name + ' — ' + ((subRes && subRes.subjectName) || subGrant.subjectId) + ' Lv ' + ms.level,
            subtitle: ms.label || ('Reached Level ' + ms.level),
            subjectId: subGrant.subjectId,
            milestoneLabel: ms.label || ('Level ' + ms.level),
            simTimeMs: simNowMs
          });
        }
      }
    }
    if (eventStream) {
      eventStream.publish(STREAM_TOPICS.TRAINING_COMPLETED, {
        heroId: hero.id,
        heroName: hero.name,
        courseId: completedItem.trainingDefinitionId,
        courseName: courseName,
        requiresQualification: false
      }, simNowMs);
    }
    _cbPushProgressionNotice(state, {
      kind: 'training_completed',
      heroId: hero.id,
      heroName: hero.name,
      courseId: completedItem.trainingDefinitionId,
      courseName: courseName,
      requiresQualification: false,
      simTimeMs: simNowMs
    });
  }

  refreshHeroDerivedStats(hero, world.progression);
}

function _cbCollectActiveProgressionPlayerIds(state, prog, primaryPid) {
  const seen = {};
  const list = [];
  function add(pid) {
    if (!pid || typeof pid !== 'string') return;
    if (!seen[pid]) {
      seen[pid] = true;
      list.push(pid);
    }
  }
  add(primaryPid);
  const cities = (state && state.world && state.world.cities) ? state.world.cities : {};
  const cKeys = Object.keys(cities);
  for (let i = 0; i < cKeys.length; i++) {
    const c = cities[cKeys[i]];
    if (c) add(getCityOwnerPlayerId(c, state));
  }
  if (prog && prog.researchQueues && typeof prog.researchQueues === 'object') {
    const rKeys = Object.keys(prog.researchQueues);
    for (let i = 0; i < rKeys.length; i++) add(rKeys[i]);
  }
  if (prog && prog.trainingQueues && typeof prog.trainingQueues === 'object') {
    const tKeys = Object.keys(prog.trainingQueues);
    for (let i = 0; i < tKeys.length; i++) add(tKeys[i]);
  }
  return list;
}

function _cbBestOwnedAcademyCity(ownedCities) {
  let best = null;
  let bestLvl = 0;
  for (let i = 0; i < ownedCities.length; i++) {
    const c = ownedCities[i];
    const lvl = (c && c.buildings && c.buildings.arcane_academy) ? Number(c.buildings.arcane_academy) : 0;
    if (lvl > bestLvl) {
      bestLvl = lvl;
      best = c;
    }
  }
  return best || (ownedCities.length > 0 ? ownedCities[0] : null);
}

function _cbRetryBlockedProgressionHeads(state, eventStream) {
  const prog = state && state.world && state.world.progression;
  if (!prog) return;
  let hasWaitingHead = false;
  const checkMap = function(qMap) {
    if (!qMap || typeof qMap !== 'object') return;
    const keys = Object.keys(qMap);
    for (let i = 0; i < keys.length; i++) {
      const q = qMap[keys[i]];
      if (q && Array.isArray(q.pendingItems) && q.pendingItems.length > 0 && (Array.isArray(q.activeItems) ? q.activeItems.length : 0) < (q.capacity || 1)) {
        hasWaitingHead = true;
        return;
      }
    }
  };
  checkMap(prog.researchQueues);
  if (!hasWaitingHead) checkMap(prog.trainingQueues);
  if (hasWaitingHead) {
    advanceSimClockProgression(state, eventStream);
  }
}

export function advanceSimClockProgression(state, eventStream) {
  if (!state || !state.world || !state.world.progression || !state.world.clock) return false;
  const world = state.world;
  const prog = ensureProgressionState(world);
  const simNowMs = world.clock.simTimeMs || 0;
  const primaryPid = getCanonicalPlayerId(state);
  const hasExplicitGenRateOverride = Boolean(
    prog.configOverrides &&
    typeof prog.configOverrides.passive_rp_general_per_sec === 'number' &&
    isFinite(prog.configOverrides.passive_rp_general_per_sec)
  );
  const globalResMult = getConfigValue(prog, 'global_research_speed_mult') || 1;
  const globalTrainMult = getConfigValue(prog, 'global_training_speed_mult') || 1;
  const trainingCatalog = getAllTrainingDefinitions();
  const activePlayerIds = _cbCollectActiveProgressionPlayerIds(state, prog, primaryPid);
  let anyResearchCompleted = false;

  for (let pIdx = 0; pIdx < activePlayerIds.length; pIdx++) {
    const pid = activePlayerIds[pIdx];
    const ownedCities = getOwnedCities(state, pid);
    const academySourceCity = _cbBestOwnedAcademyCity(ownedCities);
    const acadEffects = getCityAcademyBenefitEffects(academySourceCity);
    const activeEffs = collectActiveEffects(prog, { playerId: pid, extraEffects: acadEffects });
    const genAdditive = resolveNumericStat(0, 'rp_general', activeEffs.modifiers, { effectType: EFFECT_TYPES.ACCRUAL_MODIFIER }).finalValue;

    // MC-D1.3 WP-C: Passive General RP comes strictly from operational Academies (0.036 * 1.32^(L-1) RP/hr summed across owned cities)
    // unless an explicit Dev Portal/test configOverride was set — zero double-crediting of legacy passive rate!
    const playerGenRate = hasExplicitGenRateOverride
      ? prog.configOverrides.passive_rp_general_per_sec
      : computePlayerAcademyRpPerSec(state, pid);

    if (!prog.lastAccrualAtMsByPlayer || typeof prog.lastAccrualAtMsByPlayer !== 'object') {
      prog.lastAccrualAtMsByPlayer = {};
    }
    if (typeof prog.lastAccrualAtMsByPlayer[pid] !== 'number' || !isFinite(prog.lastAccrualAtMsByPlayer[pid])) {
      prog.lastAccrualAtMsByPlayer[pid] = (pid === primaryPid && typeof prog.lastAccrualAtMs === 'number' && isFinite(prog.lastAccrualAtMs))
        ? prog.lastAccrualAtMs
        : simNowMs;
    }
    if (pid === primaryPid && typeof prog.lastAccrualAtMs === 'number' && isFinite(prog.lastAccrualAtMs) && prog.lastAccrualAtMs !== prog.lastAccrualAtMsByPlayer[pid]) {
      // Preserve tests/dev tools that directly adjust prog.lastAccrualAtMs for the primary player
      prog.lastAccrualAtMsByPlayer[pid] = prog.lastAccrualAtMs;
    }
    if (simNowMs > prog.lastAccrualAtMsByPlayer[pid]) {
      if (typeof playerGenRate === 'number' && playerGenRate > 0) {
        processPassiveAccrual(prog, pid, simNowMs, {
          baseRatePerSec: playerGenRate,
          generationModifiers: { additiveBonus: genAdditive },
          perPlayerTimestamp: true,
          syncLegacyTimestamp: pid === primaryPid
        });
      } else {
        // Advance accrual timestamp cleanly so building an Academy later does not retroactively mint pre-Academy RP!
        prog.lastAccrualAtMsByPlayer[pid] = simNowMs;
        if (pid === primaryPid) prog.lastAccrualAtMs = simNowMs;
      }
    }

    const playerHeroes = (world.heroes || []).filter(function(h) {
      if (!h) return false;
      const hOwner = h.ownerPlayerId !== undefined ? h.ownerPlayerId : (h.ownerId || primaryPid);
      return hOwner === pid;
    });
    const maxHeroLvl = playerHeroes.reduce(function(m, h) { return Math.max(m, (h && h.level) || 1); }, 1);

    const playerResearchQ = getPlayerResearchQueue(prog, pid, primaryPid);
    const resAdv = advanceResearchProgress(prog, simNowMs, {
      queue: playerResearchQ,
      resolveResearchContext: function(pendingEntry) {
        let fCity = null;
        if (pendingEntry && pendingEntry.fundingCityId) {
          const cand = world.cities && world.cities[pendingEntry.fundingCityId];
          if (cand && getCityOwnerPlayerId(cand, state) === pid) {
            fCity = cand;
          } else {
            return {
              rejectPromotion: true,
              blockedCode: 'funding_city_unavailable',
              blockedReason: 'Bound funding city "' + pendingEntry.fundingCityId + '" is no longer available or owned'
            };
          }
        } else if (ownedCities.length === 1) {
          fCity = ownedCities[0];
        } else {
          return {
            rejectPromotion: true,
            blockedCode: 'funding_city_missing',
            blockedReason: 'Pending research requires an explicit owned funding city'
          };
        }
        const cityAcad = getCityAcademyBenefitEffects(fCity);
        const cityEffs = collectActiveEffects(prog, { playerId: pid, extraEffects: cityAcad });
        const citySpeedAdd = resolveNumericStat(0, 'personal', cityEffs.modifiers, { effectType: EFFECT_TYPES.RESEARCH_SPEED_MODIFIER }).finalValue;
        return {
          fundingCityId: fCity.id,
          stockpile: fCity.stockpile,
          goldTreasury: 'stockpile',
          speedBonus: ((1 + citySpeedAdd) * globalResMult) - 1,
          eligibilityCtx: {
            city: fCity,
            buildings: fCity.buildings || {},
            heroLevel: maxHeroLvl,
            playerLevel: maxHeroLvl
          }
        };
      }
    });

    // If personal research completed, refresh owned hero derived stats immediately
    if (resAdv && Array.isArray(resAdv.completedItems) && resAdv.completedItems.length > 0) {
      anyResearchCompleted = true;
      for (let hi = 0; hi < playerHeroes.length; hi++) {
        if (playerHeroes[hi]) refreshHeroDerivedStats(playerHeroes[hi], prog);
      }
    }

    const playerTrainingQ = getPlayerTrainingQueue(prog, pid, primaryPid);
    const trainingAdvOpts = {
      queue: playerTrainingQ,
      trainingCatalog: trainingCatalog,
      skipAutoPromote: true,
      resolveTrainingContext: function(pendingEntry) {
        const h = playerHeroes.find(function(x) { return x && x.id === pendingEntry.subjectId; }) || null;
        if (!h) {
          return {
            rejectPromotion: true,
            blockedCode: 'subject_unavailable',
            blockedReason: 'Assigned hero is unavailable or not owned'
          };
        }
        const boundCityId = pendingEntry.serviceCityId || pendingEntry.fundingCityId || null;
        let tCity = null;
        if (boundCityId) {
          const cand = world.cities && world.cities[boundCityId];
          if (cand && getCityOwnerPlayerId(cand, state) === pid) {
            tCity = cand;
          } else {
            return {
              rejectPromotion: true,
              blockedCode: 'service_city_unavailable',
              blockedReason: 'Bound training city "' + boundCityId + '" is no longer available or owned'
            };
          }
        } else if (ownedCities.length === 1) {
          tCity = ownedCities[0];
        } else {
          return {
            rejectPromotion: true,
            blockedCode: 'service_city_missing',
            blockedReason: 'Pending training requires an explicit owned funding/service city'
          };
        }
        const present = Boolean(isHeroPresentAtCity(world, tCity, h));
        const cityAcad = getCityAcademyBenefitEffects(tCity);
        const cityEffs = collectActiveEffects(prog, { playerId: pid, extraEffects: cityAcad });
        const cityTrainAdd = resolveNumericStat(0, 'hero', cityEffs.modifiers, { effectType: EFFECT_TYPES.TRAINING_SPEED_MODIFIER }).finalValue;
        return {
          hero: h,
          city: tCity,
          fundingCityId: tCity.id,
          serviceCityId: tCity.id,
          stockpile: tCity.stockpile,
          goldTreasury: 'stockpile',
          subjectAvailable: present,
          speedBonus: ((1 + cityTrainAdd) * globalTrainMult) - 1,
          eligibilityCtx: _cbBuildTrainingEligContext(state, h, tCity)
        };
      }
    };
    const trAdv = advanceTrainingProgress(prog, simNowMs, trainingAdvOpts);

    // 1. Apply completed course rewards & release hero activityLock BEFORE promoting pending head (MED-03 fix)
    if (trAdv && Array.isArray(trAdv.completedItems)) {
      for (let ci = 0; ci < trAdv.completedItems.length; ci++) {
        _cbApplyCompletedTraining(state, trAdv.completedItems[ci], simNowMs, eventStream);
      }
    }

    // 2. Now promote eligible pending queue head with freshly cleared locks and granted prerequisites
    const trProm = promotePendingTrainingQueue(prog, simNowMs, trainingAdvOpts);
    if (trProm && Array.isArray(trProm.promotedItems)) {
      for (let pi = 0; pi < trProm.promotedItems.length; pi++) {
        const entry = trProm.promotedItems[pi];
        if (!entry || entry.subjectType !== 'hero') continue;
        const h = playerHeroes.find(function(x) { return x && x.id === entry.subjectId; }) || null;
        if (h) {
          normalizeHeroDevelopment(h);
          h.development.activityLock = {
            type: 'formal_training',
            queueEntryId: entry.queueEntryId,
            courseId: entry.trainingDefinitionId,
            courseName: entry.courseName || entry.trainingDefinitionId,
            guildId: entry.guildId || null,
            cityId: entry.serviceCityId || entry.fundingCityId || null,
            startedAtSimMs: simNowMs
          };
          if (eventStream) {
            eventStream.publish(STREAM_TOPICS.TRAINING_STARTED, {
              heroId: h.id,
              heroName: h.name,
              cityId: entry.serviceCityId || entry.fundingCityId || null,
              courseId: entry.trainingDefinitionId,
              courseName: entry.courseName || entry.trainingDefinitionId,
              queuedAs: 'promoted',
              durationMs: entry.effectiveDurationMs
            }, simNowMs);
          }
        }
      }
    }

    const milestoneCity = (pid === primaryPid ? getPrimaryCity(state) : null) || ownedCities[0] || null;
    evaluateTreeMilestones(prog, pid, {
      nowMs: simNowMs,
      worldId: world.meta ? world.meta.worldName : 'aethelgard_prime',
      stockpile: milestoneCity ? milestoneCity.stockpile : null,
      goldTreasury: 'stockpile'
    });
  }
  return anyResearchCompleted;
}

// Chronological, monotonic, bounded, idempotent offline elapsed-time catch-up (TR-02 §2.2)
export function applyOfflineSimulationCatchUp(state, scheduler, eventStream, wallNowMs) {
  if (!state || !state.world || !state.world.clock) return { elapsedMs: 0, steps: 0 };
  const clock = state.world.clock;
  const nowWall = (typeof wallNowMs === 'number' && isFinite(wallNowMs)) ? wallNowMs : Date.now();
  const prevWall = (typeof clock.lastRealTimestamp === 'number' && isFinite(clock.lastRealTimestamp) && clock.lastRealTimestamp > 0)
    ? clock.lastRealTimestamp
    : nowWall;
  const rawElapsed = Math.max(0, nowWall - prevWall);
  clock.lastRealTimestamp = nowWall;

  if (clock.paused || rawElapsed < 1000) {
    return { elapsedMs: 0, steps: 0 };
  }

  const boundedElapsed = Math.min(rawElapsed, MAX_OFFLINE_CATCHUP_MS);
  const mult = clock.speedMultiplier || 1;
  const targetSimTime = clock.simTimeMs + Math.round(boundedElapsed * mult);
  let totalJobs = 0;
  let iterations = 0;
  const offlineIterLimit = Math.max(MAX_OFFLINE_CATCHUP_ITERATIONS, 50);

  state._inOfflineCatchUp = true;
  try {
    while (clock.simTimeMs < targetSimTime && iterations < offlineIterLimit) {
      const remSim = targetSimTime - clock.simTimeMs;
      const remReal = Math.max(1, Math.ceil(remSim / Math.max(0.1, mult)));
      const prevSim = clock.simTimeMs;
      totalJobs += advanceSimulationClock(remReal, state, scheduler, eventStream, { maxSteps: 2000 });
      iterations++;
      if (clock.simTimeMs <= prevSim) break;
    }
  } finally {
    delete state._inOfflineCatchUp;
  }

  return { elapsedMs: boundedElapsed, jobsExecuted: totalJobs, iterations: iterations, reachedTarget: clock.simTimeMs >= targetSimTime };
}

// Advance the authoritative simulation clock by deltaRealMs (multiplied by clock.speedMultiplier).
// Deterministic chronological ordering & tie-breaking:
//   1. Processes the single earliest due scheduled job OR periodic resource tick <= targetSimTime.
//   2. Exact timestamp tie (job.dueSimTimeMs === nextResourceTickMs): scheduled job executes BEFORE resource tick.
//   3. Same-timestamp jobs execute in ascending monotonic (seq, jobId) order from the min-heap.
//   4. Clock is strictly monotonic (never jumps backward).
//   5. Bounded step budget (MAX_CLOCK_STEPS_PER_ADVANCE): if budget is reached with remaining due work,
//      clock.simTimeMs stops at the last executed event timestamp so backlog resumes cleanly without drops/duplicates.
export function advanceSimulationClock(deltaRealMs, state, scheduler, eventStream, opts) {
  if (!state || !state.world || !state.world.clock) return 0;
  const clock = state.world.clock;
  if (clock.paused || deltaRealMs <= 0) return 0;

  const mult = clock.speedMultiplier || 1;
  const simDelta = Math.round(deltaRealMs * mult);
  const targetSimTime = clock.simTimeMs + simDelta;

  if (typeof clock.nextResourceTickMs !== 'number' || !isFinite(clock.nextResourceTickMs)) {
    clock.nextResourceTickMs = RESOURCE_PRODUCTION_INTERVAL_MS;
  }

  const maxSteps = (opts && typeof opts.maxSteps === 'number' && opts.maxSteps > 0)
    ? Math.floor(opts.maxSteps)
    : MAX_CLOCK_STEPS_PER_ADVANCE;

  let jobsExecuted = 0;
  let stepsExecuted = 0;

  while (stepsExecuted < maxSteps) {
    const nextJob = scheduler && typeof scheduler.peekNextJob === 'function'
      ? scheduler.peekNextJob()
      : null;
    const jobDue = (nextJob && nextJob.dueSimTimeMs <= targetSimTime) ? nextJob.dueSimTimeMs : Infinity;
    const tickDue = (clock.nextResourceTickMs <= targetSimTime) ? clock.nextResourceTickMs : Infinity;

    if (jobDue === Infinity && tickDue === Infinity) {
      break;
    }

    if (jobDue <= tickDue) {
      const job = scheduler.popNextDueJob(targetSimTime);
      if (!job) break;
      if (job.dueSimTimeMs > clock.simTimeMs) {
        clock.simTimeMs = job.dueSimTimeMs;
      }
      jobsExecuted++;
      stepsExecuted++;
      if (job.jobType === 'UNIT_MARCH_STEP') {
        resolveMarchStepJob(job, state, scheduler, eventStream);
      } else if (job.jobType === 'CITY_BUILDING_COMPLETE') {
        resolveBuildingCompleteJob(job, state, scheduler, eventStream);
      } else if (job.jobType === 'CITY_BUILDING_MOVE_COMPLETE') {
        resolveBuildingMoveJob(job, state, scheduler, eventStream);
      } else if (job.jobType === 'CITY_BUILDING_DEMOLISH_COMPLETE') {
        resolveBuildingDemolishJob(job, state, scheduler, eventStream);
      } else if (job.jobType === 'HERO_RECRUIT_COMPLETE') {
        resolveRecruitHeroJob(job, state, scheduler, eventStream);
      } else if (job.jobType === SETTLER_RECRUIT_JOB_TYPE) {
        resolveSettlerRecruitJob(job, state, scheduler, eventStream);
      } else if (job.jobType === CITY_ESTABLISHMENT_JOB_TYPE) {
        resolveCityEstablishmentJob(job, state, scheduler, eventStream, opts && opts.runtime ? opts.runtime : null);
      } else if (job.jobType === 'TROOP_TRAIN_BATCH_COMPLETE' || job.jobType === 'TROOP_TRAIN_UNIT_COMPLETE') {
        resolveTroopTrainUnitJob(job, state, scheduler, eventStream);
      } else if (job.jobType === 'TROOP_UPGRADE_BATCH_COMPLETE' || job.jobType === 'TROOP_UPGRADE_UNIT_COMPLETE') {
        resolveTroopUpgradeUnitJob(job, state, scheduler, eventStream);
      } else if (job.jobType === 'ARMY_OBJECTIVE_COMPLETE') {
        resolveArmyObjectiveCompleteJob(job, state, scheduler, eventStream);
      } else if (job.jobType === CRAFTING_JOB_TYPE) {
        resolveCraftingCompleteJob(job, state, scheduler, eventStream);
      }
    } else {
      if (tickDue > clock.simTimeMs) {
        clock.simTimeMs = tickDue;
      }
      processResourceProductionTick(state, eventStream, scheduler);
      clock.nextResourceTickMs += RESOURCE_PRODUCTION_INTERVAL_MS;
      stepsExecuted++;
    }
  }

  // Only advance clock.simTimeMs to targetSimTime if no due work remains within targetSimTime
  const remJob = scheduler && typeof scheduler.peekNextJob === 'function' ? scheduler.peekNextJob() : null;
  const hasDueBacklog = Boolean(
    (remJob && remJob.dueSimTimeMs <= targetSimTime) ||
    (clock.nextResourceTickMs <= targetSimTime)
  );
  if (!hasDueBacklog && targetSimTime > clock.simTimeMs) {
    clock.simTimeMs = targetSimTime;
  }

  // Advance sim-time progression queues authoritatively from the simulation clock
  const researchCompleted = advanceSimClockProgression(state, eventStream);
  if (researchCompleted && scheduler) {
    activateAllPlayerConstructionQueues(state, scheduler, eventStream);
    activateAllCityRecruitQueues(state, scheduler, eventStream);
  }

  return jobsExecuted;
}
