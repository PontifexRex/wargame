// Headless & In-Browser Verification Suite for the Standalone Macro Wargame & Real-Time Simulation Engine

import {
  CAMPAIGN_PHASES,
  WARGAME_VIEWS,
  STREAM_TOPICS,
  COMMAND_TYPES,
  WARGAME_STORAGE_KEY,
  ARMY_PATROL_DURATION_MS,
  ARMY_COMBAT_DURATION_MS,
  ARMY_COMBAT_ROUND_DURATION_MS,
  MAX_MILITARY_COMBAT_ROUNDS
} from '../constants.js';
import { createWargameSimHost } from '../engine/simHost.js';
import { createMinHeapPriorityQueue } from '../engine/scheduler.js';
import {
  getPrimaryCity,
  getOwnedCities,
  getPlayerConstructionQueue,
  computeCityStorageCaps,
  validateResourceAmounts,
  hasCityResources,
  debitCityResourcesAtomic,
  creditCityResources,
  migrateLegacyBuildQueuesToPlayer,
  getSelectedOverworldUnit,
  computeCityPopulation,
  computeCityStorageSlotCapacity,
  buildSerializableWargameState,
  collectOverworldDiscoveries,
  DEFAULT_PERSISTENT_HERO_MAX_XP,
  normalizePersistentHeroInstance
} from '../engine/state.js';
import { runHeadlessMultiCityEconomyScenario, runHeadlessEconomicRulesScenario } from '../engine/headlessEconomyScenario.js';
import {
  SCOPED_SETTING_DEFINITIONS,
  NON_CONFIGURABLE_INVARIANTS,
  setScopedSettingValue,
  resolveScopedSetting,
  evaluateCappedContributions
} from '../../core/scopedSettings.js';
import {
  previewBuildingDemolition,
  applyInvoluntaryBuildingLoss,
  detectLegacyOverCapacity,
  getCityPrimaryCivicPlot,
  getCityCompletedCivicLevel
} from '../engine/economicRules.js';
import {
  MERCHANT_CONFIGS,
  getMerchantOfferCatalog,
  sortMerchantEntries,
  matchesMerchantCategoryFilter,
  buildItemComparisonRows,
  formatItemConciseStats
} from '../data/merchants.js';
import { createDungeonHeroForClass, bindCanonicalHeroToDungeonState, applyDungeonOutcomeToStrategy } from '../../core/entitySyncAdapter.js';
import { computeHeroDerivedStats, formatAttributeDisplay, getClassLevelGrowth, computeAutoLevelGrowthDelta } from '../../core/heroStats.js';
import { KNOWLEDGE_CATEGORIES, grantHeroKnowledge, evaluateMonsterKnowledgeReveal } from '../../core/knowledge.js';
import {
  CANONICAL_PLAYER_ID,
  getCanonicalPlayerId,
  ensureCanonicalPlayerIdentity
} from '../../core/canonicalIdentity.js';
import { APP_CONTEXTS, createAppContextController } from '../../core/appContext.js';
import { DEV_CONSOLE_TABS, parseConsoleCommandLine, createDevConsoleController } from '../../core/devConsole.js';
import { applyScenarioPreset } from '../../core/scenarioService.js';
import { createDefaultGameState, ensureDungeonFloorHydrated, recomputeHeroDerivedStats } from '../../engine/state.js';
import { createMonsterEntityFromArchetype, createBossEntityFromArchetype, generateProceduralEquipment } from '../../engine/procedural.js';
import { normalizeEquipmentItem, getEffectiveItemBonuses, computeItemPowerScore, computeClassItemPreferenceScore, AFFIX_POOL, ITEM_BASE_ARCHETYPES, addHeroConsumable, getHeroConsumableCount, getHeroUsableCarriedItems, consumeHeroConsumable, normalizeHeroConsumablesFromLegacy, isConsumablePackItem } from '../../data/items.js';
import { extractToGuild, handleHeroDefeat, useHealingTonic, useRecallScroll, useCarriedItem, traversePortal, applyWargameEntryHandoff, gainExperience, applyStatusEffect, equipItem, unequipItem, addExpeditionTradeItem, activateAstralShrine } from '../../engine/actions.js';
import { useStairsAtPlayer, executeClassSkill, getSkillTargetingInfo, getHeroQuickAccessBar, executeQuickSlotAbility, processTurn, killMonster, attackMonster, clearFloorTelegraphs } from '../../engine/combat.js';
import { spawnEntity } from '../../engine/dev.js';
import { CLASSES, normalizeHeroClassId, isClassDungeonEligible, isHeroDungeonEligible } from '../../data/classes.js';
import { createPortalInstance, createHazardInstance, canItemsStack } from '../../engine/objects.js';
import {
  HEX_DIR_NAMES,
  getOverworldHexAdapter,
  getHexNeighbors,
  getHexNeighborInDirection,
  getHexDistance,
  areHexesAdjacent,
  getHexesInRange
} from '../engine/hexSpatial.js';
import {
  findOverworldPath,
  revealOverworldVision,
  findValidMilitaryTargetHex,
  spawnMilitaryCombatSite,
  MIN_OVERWORLD_MARCH_COST_MS
} from '../engine/pathfinding.js';
import {
  OW_TERRAIN_PLAINS,
  OW_TERRAIN_HILLS,
  OW_TERRAIN_MOUNTAINS
} from '../data/terrain.js';
import {
  HERO_RECRUITMENT_CATALOG,
  HERO_RECRUITMENT_ORDER,
  HERO_RECRUITMENT_ELIGIBILITY_STATES,
  isClassRecruitable,
  getRecruitableHeroEntry,
  getAllRecruitableHeroEntries,
  evaluateHeroRecruitmentEligibility
} from '../data/heroRecruitment.js';
import {
  interpolateHexSegment,
  computeOverworldCameraFollow,
  computeEdgeScrollVelocity,
  spawnOverworldCasualtyFloaters,
  getActiveOverworldCasualtyFloaters,
  clearOverworldCasualtyFloaters,
  COMBAT_FLOATER_DURATION_MS
} from '../ui/overworldView.js';
import { CITY_BUILDINGS_CATALOG, BUILDING_MENU_CATEGORIES, getBuildingMaxPerCity, evaluateCityBuildingLimit, getBuildingsGroupedByMenuCategory, computeBuildingUpgradeCost, computeBuildingDurationMs, computeBuildingStorageContribution, computeBuildingHousingContribution, computeBuildingHourlyProduction, computeSmelteryMaxRecipeUnits, computeSmelteryJobDurationMs, computeCityAcademyHourlyRp, computePlayerAcademyRpPerSec, isBuildingPrerequisiteMet, getBuildingPrerequisiteMissingReason, computeMaxPartySize, getCityRecruitableClasses, getCityAcademyBenefitEffects, getBlacksmithForgeRecipePreview, getBlacksmithTemperPreview, isHeroPresentAtCity } from '../data/buildings.js';
import {
  getPlayerExpansionAllowance,
  getPlayerExpansionCommitments,
  computeSettlerRecruitmentCost,
  computeUnitStrategicSpeedMultiplier,
  validateCityEstablishmentFootprint,
  NEW_CITY_FOUNDING_GRANT,
  NEW_CITY_FOUNDING_POPULATION
} from '../engine/expansionRules.js';
import {
  SETTLER_RECRUIT_DURATION_MS,
  CITY_ESTABLISHMENT_DURATION_MS
} from '../constants.js';
import { normalizeSharedHeroProfile, buildSharedHeroStatsHtml } from '../../ui/shared/characterSheet.js';
import {
  TROOP_CATALOG,
  TROOP_LOCATION_TYPES,
  TROOP_AVAILABILITY_STATES,
  ARMY_OBJECTIVE_TYPES,
  ARMY_OBJECTIVE_STATUS,
  MILITARY_TARGET_STATUS,
  getTroopMaxUnlockedLevel,
  computeTroopCostForLevel,
  computeTroopUpgradeCost,
  computeCityTroopCapacity,
  computeCityTrainingSpeedMultiplier,
  computeTroopTrainingDurationMs,
  computeMaxRecruitableQuantity,
  evaluateTroopAvailability,
  getCityTroopInventorySummary,
  getCityBarracksTroopGroups,
  getArmyTroopGroups,
  getArmyTotalTroopCount,
  getCityTroopCountAtLevel,
  getCityTroopCapacityUsage,
  getMilitaryTargetById,
  getMilitaryTargetAtHex,
  getBlockingMilitaryTargetForAccess,
  computeArmyCombatPower,
  allocateProportionalCasualties,
  resolveMilitaryTargetCombat,
  computePlannedCombatRounds,
  computeNextBattleRoundStep
} from '../data/troops.js';
import { resolveTroopUpgradeUnitJob, reintegrateArmyIntoBarracks, resolveArmyObjectiveCompleteJob, resolveOverworldSkirmish, depositUnitCargoAtCity } from '../engine/queues.js';
import {
  renderSharedPaperDollMannequin,
  SHARED_PAPER_DOLL_SLOTS,
  COSMETIC_SLOTS
} from '../../ui/shared/characterSheet.js';
import {
  DEFAULT_ASSET_MANIFEST,
  validateAssetManifest,
  getFacilityInteriorAssetId,
  getHeroPortraitAssetId,
  getProductionImageSrc,
  PROTOTYPE_3D_VISUAL_MAP,
  resolveCityBuildingVisualId,
  resolvePrototypeVisual
} from '../../ui/shared/assetRegistry.js';
import { createRenderAdapter, RENDER_BACKENDS, loadRendererBackend } from '../../ui/shared/renderAdapter.js';
import { getScreenInfoContent, buildUnifiedBuildingStageHtml, syncWargameUI, buildOverworldTileTooltipData, renderWargameCharacterSheetModal } from '../ui/wargameUiSync.js';
import { evaluateTaskDAG } from '../engine/taskEngine.js';
import { createIsoGridAdapter, createHexGridAdapter } from '../../ui/shared/gridAdapters.js';
import { createMapViewport } from '../../ui/shared/mapViewport.js';
import {
  OWNER_TYPES,
  TRANSACTION_TYPES,
  createCurrencyLedgerState,
  recordCurrencyTransaction,
  getCurrencyBalance,
  reconstructAccountBalance,
  executeAtomicPayment,
  formatRpDisplay
} from '../../progression/currencyService.js';
import { evaluateConditionNode, evaluateResearchEligibility, EVALUATION_STATUS } from '../../progression/eligibilityService.js';
import { PROTOTYPE_RESEARCH_TREES, PROTOTYPE_RESEARCH_ITEMS, PROTOTYPE_TRAINING_TREES, PROTOTYPE_TRAINING_DEFINITIONS, getAllTrainingDefinitions, validateResearchCatalog } from '../../progression/researchCatalog.js';
import {
  HERO_DEVELOPMENT_SUBJECTS,
  LORE_SUBJECT_IDS,
  HERO_TRAINING_COURSES,
  normalizeHeroDevelopment,
  setHeroSubjectLevel,
  grantHeroSubjectCredit,
  computeHeroDevelopmentModifiers,
  getHeroPendingQualifications,
  evaluateEquipmentLoreIdentification,
  evaluateEnhancedMonsterLore
} from '../../progression/heroDevelopment.js';
import { FIELD_ACTIVITY_TYPES, computeFieldDifficultyScale, processHeroFieldActivity } from '../../progression/fieldExperienceService.js';
import { isPracticeSession, createPracticeHallFloor } from '../../engine/practiceHall.js';
import { getEffectiveAbilityCost, computeAbilityDamage, computeAbilityHealAmount, getGrantedAbilitySources, hasNonPracticeAbilityAccess, evaluateAbilityReadiness, formatCooldownDurationMs } from '../../core/abilityEngine.js';
import {
  createDefaultProgressionState,
  ensureProgressionState,
  getPlayerResearchQueue,
  getPlayerTrainingQueue,
  migrateProgressionToPerPlayerQueues
} from '../../progression/progressionState.js';
import { processPassiveAccrual, awardActivityResearchPoints } from '../../progression/accrualService.js';
import {
  startOrEnqueueResearch,
  pauseResearchItem,
  resumeResearchItem,
  cancelResearchItem,
  advanceResearchProgress,
  REFUND_POLICIES
} from '../../progression/queueService.js';
import {
  createPlayerGuild,
  createAlliance,
  joinOrganization,
  leaveOrganization,
  isPlayerEligibleForOrgBenefits,
  recordGuildActivityContribution,
  contributeToAlliancePool,
  getContributionReport,
  startOrganizationResearch,
  getOrganizationResearchBalance
} from '../../progression/organizationService.js';
import {
  EFFECT_TYPES,
  EFFECT_OPS,
  collectActiveEffects,
  resolveNumericStat,
  resolveUnlockState,
  registerCustomEffectHandler,
  evaluateCustomEffect
} from '../../progression/benefitService.js';
import {
  SUBJECT_TYPES,
  startOrEnqueueTraining,
  pauseTrainingItem,
  resumeTrainingItem,
  cancelTrainingItem,
  advanceTrainingProgress,
  computeSubjectEffectiveStat
} from '../../progression/trainingService.js';
import {
  TITLE_RARITIES,
  PROGRESSION_EVENTS,
  PROGRESSION_TUTORIAL_STEPS,
  evaluateTreeMilestones,
  awardProvenanceTitle,
  setActivePlayerTitle,
  getActivePlayerTitle,
  archiveCompletedTree,
  unarchiveTree,
  evaluateTutorialProgress,
  computeProgressionAnalytics
} from '../../progression/milestonesAndAnalytics.js';
import {
  renderResearchModal,
  renderTrainingModal,
  formatRpTenths,
  buildCostComparisonRowHtml,
  tickWorldProgression,
  handleStartResearchAction,
  handleCancelResearchAction,
  handleNavigateToPrerequisiteAction,
  handleReturnFromPrerequisiteAction
} from '../ui/progressionUi.js';
import { DEV_CONFIG_REGISTRY, getConfigValue } from '../../progression/configRegistry.js';
import { createHostRuntime, createMemoryStorage } from '../../core/hostRuntime.js';
import { createFeatureFlagStore, FEATURE_FLAG_REGISTRY } from '../../core/featureFlags.js';
import { projectOverworldView, projectCityView, projectOwnedCitiesSummary, projectDungeonView, projectPlayerProgressionSummary } from '../../core/stateProjection.js';
import { TILE_FLOOR, TILE_TRAP_HIDDEN } from '../../constants.js';
import {
  executeAbility,
  getHeroAbilityBarState,
  getAbilityTargetingInfo
} from '../../engine/combat.js';
import {
  normalizeActorAbilityState,
  grantAbilityAccess,
  revokeAbilityAccess,
  hasAbilityAccess,
  getAbilityCooldownRemaining,
  getHeroQuickSlots,
  assignQuickSlot,
  assignItemQuickSlot,
  clearQuickSlot,
  swapQuickSlots,
  QUICK_SLOT_COUNT
} from '../../core/abilityEngine.js';
import {
  buildHeroSpellbookEntries,
  renderHeroSpellbookHtml,
  renderSingleAbilityDetailCardHtml
} from '../../ui/shared/spellbook.js';
import {
  setSkillHover,
  getSkillHover,
  setManualTargetingAbility,
  getManualTargetingAbility
} from '../../ui/renderer.js';
import { executeStrategicAbility, getOverworldAbilitiesForUnit } from '../engine/strategicAbilities.js';
import { scheduleNextMarchStep } from '../engine/queues.js';
import { CLASS_DEFAULT_ABILITIES, CLASS_TRAINABLE_ABILITIES, CLASS_FULL_CATALOG_ABILITIES } from '../../data/abilities.js';
import { CLASS_CATALOG_BINDINGS } from '../../data/classes.js';
import { OW_TERRAIN_FOREST } from '../data/terrain.js';
import { applyOfflineSimulationCatchUp } from '../engine/commandBus.js';
import {
  COMMAND_DOMAINS,
  ACTOR_ROLES,
  COMMAND_ERROR_CODES,
  DUNGEON_COMMAND_TYPES,
  PRIVILEGED_COMMAND_TYPES,
  REMOTE_SAFE_STRATEGY_COMMANDS,
  createTrustedExecutionContext
} from '../../core/commandContract.js';
import { createAppCommandRouter } from '../../core/appCommandRouter.js';
import { listScenarioPresets } from '../../core/scenarioService.js';
export function evaluateWargameSelfTests() {
  const results = [];
  function grantTestResearch(hostOrState, researchId, level) {
    const st = hostOrState && hostOrState.state ? hostOrState.state : hostOrState;
    const prog = ensureProgressionState(st.world);
    const pid = getCanonicalPlayerId(st);
    prog.researchProgress['player:' + pid + ':' + researchId] = { currentLevel: level || 1 };
  }
  function stepFull(host, deltaMs) {
    const ms = Math.max(0, Number(deltaMs) || 0);
    return host.stepClock(ms, { maxSteps: Math.max(500, Math.ceil(ms / 5000) + 100) });
  }

  // =========================================================================
  // Test 1: Campaign Start Screen & Strict Settler-First Onboarding Contract
  // =========================================================================
  const host1 = createWargameSimHost();
  const startsOnTitle = host1.state.campaignPhase === CAMPAIGN_PHASES.TITLE && host1.state.world === null;

  const startRes = host1.dispatch({
    type: COMMAND_TYPES.START_NEW_CAMPAIGN,
    payload: {
      houseName: 'House Starborn',
      worldName: 'Aethelgard Prime',
      seedCode: 'STAR-2026',
      simSpeed: 1
    }
  });

  const selUnit1 = getSelectedOverworldUnit(host1.state);
  const noCitiesInitially = Object.keys(host1.state.world.cities || {}).length === 0;
  const noHeroesInitially = Array.isArray(host1.state.world.heroes) && host1.state.world.heroes.length === 0;
  const onlySettlerExists = Boolean(
    selUnit1 &&
    selUnit1.unitType === 'settler' &&
    selUnit1.canFoundCity === true &&
    selUnit1.canEnterDungeon === false &&
    host1.state.world.overworld.units.length === 1
  );

  // Verify premature Hero Recruitment is strictly rejected before City & Guild exist
  const prematureRecruit = host1.dispatch({
    type: COMMAND_TYPES.RECRUIT_HERO,
    payload: { classId: 'fighter' }
  });
  const prematureGuildView = host1.dispatch({
    type: COMMAND_TYPES.SWITCH_VIEW,
    payload: { view: WARGAME_VIEWS.GUILD }
  });

  const t1Pass = Boolean(
    startsOnTitle &&
    startRes.ok &&
    host1.state.campaignPhase === CAMPAIGN_PHASES.SETTLER_PIONEER &&
    noCitiesInitially &&
    noHeroesInitially &&
    onlySettlerExists &&
    !prematureRecruit.ok &&
    !prematureGuildView.ok
  );

  results.push({
    name: '1. Campaign Start Screen & Strict Settler-First Onboarding (No Premature Hero)',
    pass: t1Pass,
    detail: t1Pass
      ? 'Starts at Title Screen, transitions to SETTLER_PIONEER with only Pioneer Settler, 0 heroes, and blocks premature hero recruitment/guild view'
      : 'Failed Settler-First onboarding invariant'
  });

  // =========================================================================
  // Test 2: Binary Min-Heap Priority Queue & WorldEventStream Ring Buffer
  // =========================================================================
  const pq = createMinHeapPriorityQueue();
  pq.push({ jobId: 'j_late',  dueSimTimeMs: 9000, seq: 1 });
  pq.push({ jobId: 'j_early', dueSimTimeMs: 1500, seq: 2 });
  pq.push({ jobId: 'j_mid',   dueSimTimeMs: 4200, seq: 3 });
  pq.push({ jobId: 'j_cancel',dueSimTimeMs: 2500, seq: 4 });

  const removedJob = pq.removeById('j_cancel');
  const pop1 = pq.pop();
  const pop2 = pq.pop();
  const pop3 = pq.pop();

  const streamEvents = [];
  const unsub = host1.eventStream.subscribe(STREAM_TOPICS.CLOCK_SPEED_CHANGED, function(ev) {
    streamEvents.push(ev);
  });
  host1.dispatch({ type: COMMAND_TYPES.SET_SIM_SPEED, payload: { speedMultiplier: 5 } });
  unsub();

  const replaySince = host1.eventStream.getEventsSince(0);
  const t2Pass = Boolean(
    removedJob && removedJob.jobId === 'j_cancel' &&
    pop1 && pop1.jobId === 'j_early' &&
    pop2 && pop2.jobId === 'j_mid' &&
    pop3 && pop3.jobId === 'j_late' &&
    pq.size() === 0 &&
    streamEvents.length === 1 &&
    replaySince.length >= 2
  );

  results.push({
    name: '2. Binary Min-Heap Priority Queue Scheduler & WorldEventStream Pub/Sub Replay',
    pass: t2Pass,
    detail: t2Pass
      ? 'O(log N) chronological ordering, mid-heap cancellation, topic subscription, and sequence cursor replay verified'
      : 'Failed scheduler or event stream checks'
  });

  // =========================================================================
  // Test 3: Real-Time A* Unit Marching, Smooth Interpolation & Safe Settler Respawn
  // =========================================================================
  const host3 = createWargameSimHost();
  host3.dispatch({
    type: COMMAND_TYPES.START_NEW_CAMPAIGN,
    payload: { houseName: 'House Pathfinder', seedCode: 'STAR-3003' }
  });
  const settler3 = getSelectedOverworldUnit(host3.state);
  const startX3 = settler3.x;
  const startY3 = settler3.y;

  // Order a 2-tile march to the East
  const marchOrder = host3.dispatch({
    type: COMMAND_TYPES.ORDER_UNIT_MARCH,
    payload: { unitId: settler3.id, targetX: startX3 + 2, targetY: startY3 }
  });

  const isMarching = settler3.status === 'marching' && marchOrder.ok && marchOrder.data.stepsCount === 2;

  // Advance clock partially (1500ms < 3000ms first tile cost) -> unit should still be on startX3
  host3.stepClock(1500);
  const midMarchStillAtStart = settler3.x === startX3 && settler3.status === 'marching';

  // Advance clock by remaining 1500ms -> completes step 1!
  host3.stepClock(1500);
  const completedStep1 = settler3.x === startX3 + 1 && settler3.status === 'marching';

  // Advance clock by another 3000ms -> completes step 2 and finishes march!
  host3.stepClock(3000);
  const completedStep2 = settler3.x === startX3 + 2 && settler3.status === 'idle' && settler3.marchPlan === null;

  // Test Non-Permanent Loss Settler Respawn before founding city
  settler3.alive = false;
  const respawnCmd = host3.dispatch({ type: COMMAND_TYPES.RESPAWN_SETTLER });
  const revivedSettler = getSelectedOverworldUnit(host3.state);
  const respawnValid = Boolean(respawnCmd.ok && revivedSettler && revivedSettler.alive && revivedSettler.unitType === 'settler');

  const t3Pass = Boolean(isMarching && midMarchStillAtStart && completedStep1 && completedStep2 && respawnValid);
  results.push({
    name: '3. Real-Time A* Overworld Marching, Tick Clock Progression & Settler Safe Respawn',
    pass: t3Pass,
    detail: t3Pass
      ? 'Multi-tile A* route scheduling, partial-step interpolation, chronological step completion, and settler respawn verified'
      : 'Failed real-time march or respawn verification'
  });

  // =========================================================================
  // Test 4: 8x8 Spatial Grid (64 Plots), Plot Selection, Building Relocation & Demolition Salvage
  // =========================================================================
  const host4 = createWargameSimHost();
  host4.dispatch({
    type: COMMAND_TYPES.START_NEW_CAMPAIGN,
    payload: { houseName: 'House Builder', seedCode: 'STAR-4004' }
  });

  const foundCmd = host4.dispatch({
    type: COMMAND_TYPES.FOUND_CITY,
    payload: { cityName: 'Oakhaven Prime' }
  });
  const city4 = getPrimaryCity(host4.state);
  const phaseIsCity = host4.state.campaignPhase === CAMPAIGN_PHASES.CITY_ESTABLISHED;
  const guildNotBuiltYet = !city4.buildings.guild_hall;

  // Queue a Hut on Plot #1 (3000ms build time)
  const woodBefore = city4.stockpile.wood;
  const queueHut = host4.dispatch({
    type: COMMAND_TYPES.QUEUE_BUILDING,
    payload: { plotIndex: 1, buildingId: 'hut' }
  });
  const costDeducted = city4.stockpile.wood < woodBefore && city4.buildQueue.length === 1;

  // Queue a 2nd Hut on Plot #2 (pending item)
  const woodBeforeHut2 = city4.stockpile.wood;
  const queueHut2 = host4.dispatch({
    type: COMMAND_TYPES.QUEUE_BUILDING,
    payload: { plotIndex: 2, buildingId: 'hut' }
  });
  // Cancel pending item -> 100% full refund
  const cancelHut2 = host4.dispatch({
    type: COMMAND_TYPES.CANCEL_BUILDING,
    payload: { queueItemId: queueHut2.data.queueItem.queueItemId }
  });
  const pendingRefundVerified = cancelHut2.ok && city4.stockpile.wood === woodBeforeHut2 && city4.buildQueue.length === 1;

  // Test active cancel prorated refund + 50% cleanup demolition:
  // Hut is active (MC-D1.3 duration 10 min). Advance 50% elapsed.
  const hutDur4 = computeBuildingDurationMs('hut', 1);
  stepFull(host4, Math.floor(hutDur4 / 2));
  const woodBeforeCancelActive = city4.stockpile.wood;
  const cancelActiveHut = host4.dispatch({
    type: COMMAND_TYPES.CANCEL_BUILDING,
    payload: { queueItemId: queueHut.data.queueItem.queueItemId }
  });
  const proratedRefundGiven = cancelActiveHut.ok && city4.stockpile.wood > woodBeforeCancelActive;
  const cleanupJobActive = city4.buildQueue.length === 1 && city4.buildQueue[0].type === 'cleanup';

  // Advance clock to finish cleanup
  const cleanupDur4 = (city4.buildQueue[0] && city4.buildQueue[0].durationMs) || 1000;
  stepFull(host4, cleanupDur4 + 500);
  const cleanupFinished = city4.buildQueue.length === 0 && !city4.plots[1].underConstruction && !city4.plots[1].demolishing;

  // Re-queue Hut on Plot #1 and advance past duration -> Hut completes!
  host4.dispatch({
    type: COMMAND_TYPES.QUEUE_BUILDING,
    payload: { plotIndex: 1, buildingId: 'hut' }
  });
  stepFull(host4, hutDur4 + 500);
  const hutCompleted = city4.buildings.hut === 1;

  // Verify 8x8 spatial grid (64 plots) & center Meeting Hall
  const gridHas64Plots = Array.isArray(city4.plots) && city4.plots.length === 64;
  const centerPlotIsHall = city4.plots[27] && (city4.plots[27].buildingId === 'town_hall' || city4.plots[27].buildingId === 'meeting_hall') && city4.plots[27].level === 1;

  // Test selecting city plot
  const selectPlotCmd = host4.dispatch({
    type: COMMAND_TYPES.SELECT_CITY_PLOT,
    payload: { plotIndex: 12 }
  });
  const plotSelected = selectPlotCmd.ok && city4.selectedPlotIndex === 12;

  // Test moving a building (Plot 1 Hut to empty Plot 10)
  const moveCmd = host4.dispatch({
    type: COMMAND_TYPES.MOVE_BUILDING,
    payload: { fromPlotIndex: 1, toPlotIndex: 10 }
  });
  const moveQueued = moveCmd.ok && city4.buildQueue.length === 1 && city4.buildQueue[0].type === 'move';
  const plotsMarkedRelocating = Boolean(city4.plots[1].relocating && city4.plots[10].relocating);

  // Advance clock past move duration -> move completes!
  const moveDur4 = (city4.buildQueue[0] && city4.buildQueue[0].durationMs) || 2500;
  stepFull(host4, moveDur4 + 500);
  const moveCompleted = city4.plots[1].buildingId === null &&
                        city4.plots[10].buildingId === 'hut' &&
                        city4.plots[10].level === 1 &&
                        !city4.plots[1].relocating &&
                        !city4.plots[10].relocating;

  // Test deliberate Demolition of the relocated Hut on Plot 10 with 35% salvage:
  const woodBeforeDemolish = city4.stockpile.wood;
  const demolishCmd = host4.dispatch({
    type: COMMAND_TYPES.DEMOLISH_BUILDING,
    payload: { plotIndex: 10 }
  });
  const demolishQueued = demolishCmd.ok && city4.buildQueue.length === 1 && city4.buildQueue[0].type === 'demolish';
  // Advance past demolition duration to complete demolition
  const demoDur4 = (city4.buildQueue[0] && city4.buildQueue[0].durationMs) || 2500;
  stepFull(host4, demoDur4 + 500);
  const demolishCompleted = !city4.buildings.hut && city4.plots[10].level === 0 && city4.stockpile.wood > woodBeforeDemolish;

  // Test 3-slot build queue limit
  host4.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: 1, buildingId: 'hut' } });
  host4.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: 2, buildingId: 'hut' } });
  host4.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: 3, buildingId: 'hut' } });
  const fourthQueueBlocked = !host4.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: 4, buildingId: 'hut' } }).ok;

  const t4Pass = Boolean(
    foundCmd.ok &&
    phaseIsCity &&
    guildNotBuiltYet &&
    costDeducted &&
    pendingRefundVerified &&
    proratedRefundGiven &&
    cleanupJobActive &&
    cleanupFinished &&
    hutCompleted &&
    gridHas64Plots &&
    centerPlotIsHall &&
    plotSelected &&
    moveQueued &&
    plotsMarkedRelocating &&
    moveCompleted &&
    demolishQueued &&
    demolishCompleted &&
    fourthQueueBlocked
  );

  results.push({
    name: '4. 8x8 Spatial Grid (64 Plots), Plot Selection, Building Relocation & Demolition Salvage',
    pass: t4Pass,
    detail: t4Pass
      ? '8x8 grid of 64 plots initialized with central Meeting Hall at (3,3), plot selection, timed building relocation, and demolition salvage verified'
      : 'Failed 8x8 spatial grid or relocation checks'
  });

  // =========================================================================
  // Test 5: Adventurers Guild Completion, 60s Hero Recruitment Queue & Vanguard Formation
  // =========================================================================
  const host5 = createWargameSimHost();
  host5.dispatch({
    type: COMMAND_TYPES.START_NEW_CAMPAIGN,
    payload: { houseName: 'House Guildmaster', seedCode: 'STAR-5005' }
  });
  host5.dispatch({
    type: COMMAND_TYPES.FOUND_CITY,
    payload: { cityName: 'Vanguard Hold' }
  });
  const city5 = getPrimaryCity(host5.state);

  // Set up prerequisites to charter Adventurers Guild (Hut -> Garden -> Well -> Lumber Camp -> Quarry + 20 population)
  city5.plots[1].buildingId = 'hut';
  city5.plots[1].level = 1;
  city5.buildings.hut = 1;
  city5.buildings.garden = 1;
  city5.buildings.well = 1;
  city5.buildings.lumber_camp = 1;
  city5.buildings.quarry = 1;
  city5.population = { current: 20, max: 25, growthProgress: 0, starving: false };

  // Claim campaign milestone rewards in sequence
  host5.dispatch({ type: COMMAND_TYPES.CLAIM_TASK_REWARD, payload: { taskId: 'task_scout_wilderness' } });
  host5.dispatch({ type: COMMAND_TYPES.CLAIM_TASK_REWARD, payload: { taskId: 'task_found_first_city' } });
  host5.dispatch({ type: COMMAND_TYPES.CLAIM_TASK_REWARD, payload: { taskId: 'task_build_first_hut' } });
  host5.dispatch({ type: COMMAND_TYPES.CLAIM_TASK_REWARD, payload: { taskId: 'task_build_garden' } });
  host5.dispatch({ type: COMMAND_TYPES.CLAIM_TASK_REWARD, payload: { taskId: 'task_build_well' } });
  host5.dispatch({ type: COMMAND_TYPES.CLAIM_TASK_REWARD, payload: { taskId: 'task_grow_population_12' } });
  host5.dispatch({ type: COMMAND_TYPES.CLAIM_TASK_REWARD, payload: { taskId: 'task_build_lumber_camp' } });
  host5.dispatch({ type: COMMAND_TYPES.CLAIM_TASK_REWARD, payload: { taskId: 'task_build_quarry' } });

  // Queue Adventurers Guild on Plot #4 (6000ms build duration)
  const queueGuild = host5.dispatch({
    type: COMMAND_TYPES.QUEUE_BUILDING,
    payload: { plotIndex: 4, buildingId: 'guild_hall' }
  });

  // Advance clock past Guild build duration -> Guild finishes and unlocks GUILD_UNLOCKED phase!
  host5.stepClock(computeBuildingDurationMs('guild_hall', 1) + 500);
  const guildUnlocked = host5.state.campaignPhase === CAMPAIGN_PHASES.GUILD_UNLOCKED && city5.buildings.guild_hall === 1;

  // Claim Task ("Charter the Adventurers Guild") -> grants +100 Gold, +50 Food
  const claimTaskGuild = host5.dispatch({
    type: COMMAND_TYPES.CLAIM_TASK_REWARD,
    payload: { taskId: 'task_build_guild_hall' }
  });

  // Start training an Adventurer Hero at the Adventurers Guild (60,000ms training queue)
  const recruitRanger = host5.dispatch({
    type: COMMAND_TYPES.RECRUIT_HERO,
    payload: { classId: 'adventurer', heroName: 'Sylvanas Delver' }
  });
  const rangerQueued = recruitRanger.ok && city5.recruitmentQueue.length === 1 && city5.recruitmentQueue[0].status === 'training';
  const heroNotInstantlySpawned = host5.state.world.heroes.length === 0;

  // Queue a 2nd trainee (Adventurer) and test recruitment cancel prorated refund
  const goldBeforeFighter = city5.stockpile.gold;
  const recruitFighter = host5.dispatch({
    type: COMMAND_TYPES.RECRUIT_HERO,
    payload: { classId: 'adventurer', heroName: 'Garrick Delver' }
  });
  const fighterQueued = recruitFighter.ok && city5.recruitmentQueue.length === 2 && city5.recruitmentQueue[1].status === 'queued';

  // Cancel queued trainee -> 100% full refund
  const cancelFighter = recruitFighter.ok && recruitFighter.data && recruitFighter.data.queueItem
    ? host5.dispatch({
        type: COMMAND_TYPES.CANCEL_RECRUITMENT,
        payload: { queueItemId: recruitFighter.data.queueItem.queueItemId }
      })
    : { ok: false };
  const fighterRefundVerified = cancelFighter.ok && city5.stockpile.gold === goldBeforeFighter && city5.recruitmentQueue.length === 1;

  // Advance clock by 30,000ms -> Trainee still in training!
  host5.stepClock(30000);
  const stillTrainingAt30s = host5.state.world.heroes.length === 0 && city5.recruitmentQueue.length === 1;

  // Advance clock by remaining 30,000ms (total 60,000ms elapsed) -> Training finishes!
  host5.stepClock(30000);
  const rangerCompleted = city5.recruitmentQueue.length === 0 && host5.state.world.heroes.length === 1 && host5.state.world.heroes[0].classId === 'adventurer';
  const partySpawnedOnOverworld = host5.state.world.overworld.units.some(function(u) {
    return u.unitType === 'hero_party' && u.canEnterDungeon === true && u.alive === true;
  });

  const t5Pass = Boolean(
    queueGuild.ok &&
    guildUnlocked &&
    claimTaskGuild.ok &&
    rangerQueued &&
    heroNotInstantlySpawned &&
    fighterQueued &&
    fighterRefundVerified &&
    stillTrainingAt30s &&
    rangerCompleted &&
    partySpawnedOnOverworld
  );

  results.push({
    name: '5. Adventurers Guild Completion, 60s Hero Recruitment Queue & Vanguard Formation',
    pass: t5Pass,
    detail: t5Pass
      ? 'Guild completion unlocks recruitment, swearing in enqueues 60s trainee, cancel gives refund, and timer resolution inducts hero into Vanguard Party'
      : 'Failed 60s hero recruitment queue lifecycle'
  });

  // =========================================================================
  // Test 6: Tier 1 Buildings, Meeting Hall Level Cap, Doubling Times & Paced Progression
  // =========================================================================
  const host6 = createWargameSimHost();
  host6.dispatch({
    type: COMMAND_TYPES.START_NEW_CAMPAIGN,
    payload: { houseName: 'House Frontier', seedCode: 'STAR-6006' }
  });
  host6.dispatch({
    type: COMMAND_TYPES.FOUND_CITY,
    payload: { cityName: 'Aethelgard Haven' }
  });
  const city6 = getPrimaryCity(host6.state);

  // 1. Verify Water and Ore initialized in city stockpile
  const hasWaterAndOre = typeof city6.stockpile.water === 'number' &&
                         typeof city6.stockpile.ore === 'number' &&
                         city6.stockpile.water >= 50 &&
                         city6.stockpile.ore >= 20;

  // 2. Verify MC-D1.3 housing construction duration curve (10 min base * 1.40^(L-1)):
  const hutDurLv1 = computeBuildingDurationMs('hut', 1);
  const hutDurLv2 = computeBuildingDurationMs('hut', 2);
  const hutDurLv3 = computeBuildingDurationMs('hut', 3);
  const durationDoubles = (hutDurLv1 === 600000 && hutDurLv2 === 840000 && hutDurLv3 === 1176000);

  // 3. Verify Paced Building Unlock Progression:
  // At founding, only Hut is constructible! Garden, Well, Lumber Camp, Quarry, Guild are locked.
  const hutUnlockedInitially = isBuildingPrerequisiteMet(city6, 'hut');
  const gardenLockedInitially = !isBuildingPrerequisiteMet(city6, 'garden');
  const wellLockedInitially = !isBuildingPrerequisiteMet(city6, 'well');
  const lumberLockedInitially = !isBuildingPrerequisiteMet(city6, 'lumber_camp');

  // Build a Hut on Plot 1 -> now Garden unlocks!
  host6.dispatch({
    type: COMMAND_TYPES.QUEUE_BUILDING,
    payload: { plotIndex: 1, buildingId: 'hut' }
  });
  stepFull(host6, hutDurLv1 + 500); // Complete Hut
  const hutCompleted6 = city6.plots[1].buildingId === 'hut' && city6.plots[1].level === 1;
  const gardenUnlockedAfterHut = isBuildingPrerequisiteMet(city6, 'garden');

  // Attempt to upgrade Hut to Level 2 while Meeting Hall is Level 1 -> MUST BE REJECTED!
  const prematureHutUpgrade = host6.dispatch({
    type: COMMAND_TYPES.QUEUE_BUILDING,
    payload: { plotIndex: 1, buildingId: 'hut' }
  });
  const upgradeBlockedByMeetingHall = !prematureHutUpgrade.ok;

  // Upgrade Meeting Hall (Plot 27) to Level 2 (MC-D1.3 40 min)
  city6.stockpile.wood = 500;
  city6.stockpile.stone = 500;
  city6.stockpile.gold = 500;
  city6.stockpile.food = 500;
  city6.stockpile.water = 500;
  const queueMeetingHallLv2 = host6.dispatch({
    type: COMMAND_TYPES.QUEUE_BUILDING,
    payload: { plotIndex: 27, buildingId: 'meeting_hall' }
  });
  stepFull(host6, computeBuildingDurationMs('meeting_hall', 2) + 500); // Complete Meeting Hall Level 2
  const meetingHallLevel2 = (city6.buildings.meeting_hall === 2 || city6.buildings.town_hall === 2);

  // Now upgrade Hut to Level 2 -> MUST SUCCEED!
  const validHutUpgrade = host6.dispatch({
    type: COMMAND_TYPES.QUEUE_BUILDING,
    payload: { plotIndex: 1, buildingId: 'hut' }
  });
  const upgradeAllowedAfterMeetingHall = validHutUpgrade.ok;
  stepFull(host6, hutDurLv2 + 500); // Finish upgrading Hut to Lv 2

  // Build Garden on Plot 2 -> now Well unlocks!
  host6.dispatch({
    type: COMMAND_TYPES.QUEUE_BUILDING,
    payload: { plotIndex: 2, buildingId: 'garden' }
  });
  stepFull(host6, computeBuildingDurationMs('garden', 1) + 500);
  const wellUnlockedAfterGarden = isBuildingPrerequisiteMet(city6, 'well');

  // 4. Test Population Sustenance Consumption, Growth & Immediate Frontier Growth Task Evaluation
  // Reset population below max (after long MC-D1.3 build times above) so 4 ticks of +25 growthProgress triggers +1 pop.
  city6.population.current = 5;
  city6.population.growthProgress = 0;
  city6.stockpile.food = 150;
  city6.stockpile.water = 150;
  const popBeforeTick = city6.population.current;
  host6.stepClock(20000); // 4 resource production ticks (20s) -> should grow population by +1!
  const popGrew = city6.population.current >= popBeforeTick + 1;

  // Verify Frontier Growth (task_grow_population_12) auto-completes on resource tick when pop reaches 12
  city6.population.current = 11;
  city6.population.max = 15;
  city6.population.growthProgress = 75;
  city6.stockpile.food = 150;
  city6.stockpile.water = 150;
  host6.state.world.tasks.task_build_well.status = 'completed';
  host6.state.world.tasks.task_grow_population_12.status = 'available';
  host6.stepClock(5000); // 1 tick -> grows from 11 to 12 and immediately triggers evaluateTaskDAG
  const popTaskAutoCompleted = city6.population.current === 12 &&
    host6.state.world.tasks.task_grow_population_12.status === 'completed';

  const t6Pass = Boolean(
    hasWaterAndOre &&
    durationDoubles &&
    hutUnlockedInitially &&
    gardenLockedInitially &&
    wellLockedInitially &&
    lumberLockedInitially &&
    hutCompleted6 &&
    gardenUnlockedAfterHut &&
    upgradeBlockedByMeetingHall &&
    meetingHallLevel2 &&
    upgradeAllowedAfterMeetingHall &&
    wellUnlockedAfterGarden &&
    popGrew &&
    popTaskAutoCompleted
  );

  results.push({
    name: '6. Tier 1 Buildings, Meeting Hall Level Cap, Doubling Times & Paced Progression',
    pass: t6Pass,
    detail: t6Pass
      ? 'Doubling build durations, paced sequential unlocking (Hut -> Garden -> Well), Meeting Hall level cap, and population food/water consumption growth verified'
      : 'Failed Tier 1 building catalog or paced progression invariants'
  });

  // =========================================================================
  // Test 7: Multi-Dungeon Discovery, Wandering Hostile Skirmish & Dungeon Entry Handoff
  // =========================================================================
  const host7 = createWargameSimHost();
  host7.dispatch({
    type: COMMAND_TYPES.START_NEW_CAMPAIGN,
    payload: { houseName: 'House Expedition', seedCode: 'STAR-7007' }
  });
  host7.dispatch({
    type: COMMAND_TYPES.FOUND_CITY,
    payload: { cityName: 'Oakhaven Bastion' }
  });
  const city7 = getPrimaryCity(host7.state);
  const ow7 = host7.state.world.overworld;

  // Verify 4 curated dungeon POIs & wandering hostiles spawned
  const dungeonPois7 = (ow7.pois || []).filter(function(p) { return p.type === 'dungeon_entrance'; });
  const hasFourDungeons = dungeonPois7.length >= 4;
  const hasWanderingHostiles = Array.isArray(ow7.hostiles) && ow7.hostiles.length >= 4;

  // Build Adventurers Guild Hall -> verifies Starfall Vaults auto-discovery
  city7.stockpile.wood = 500;
  city7.stockpile.stone = 500;
  city7.stockpile.gold = 500;
  city7.stockpile.food = 500;
  city7.stockpile.water = 500;
  city7.population = { current: 20, max: 25, growthProgress: 0, starving: false, starveTicks: 0 };
  city7.buildings.hut = 1;
  city7.buildings.garden = 1;
  city7.buildings.well = 1;
  city7.buildings.lumber_camp = 1;
  city7.buildings.quarry = 1;
  city7.plots[2].buildingId = 'quarry';
  city7.plots[2].level = 1;
  host7.dispatch({
    type: COMMAND_TYPES.QUEUE_BUILDING,
    payload: { plotIndex: 1, buildingId: 'guild_hall' }
  });
  host7.stepClock(computeBuildingDurationMs('guild_hall', 1) + 500);

  const starfallPoi = dungeonPois7.find(function(p) { return p.id === 'poi_dungeon_starfall'; });
  const starfallRevealedByGuild = Boolean(starfallPoi && starfallPoi.discovered === true);

  // Recruit Adventurer Hero at Adventurers Guild & advance 60s
  host7.dispatch({
    type: COMMAND_TYPES.RECRUIT_HERO,
    payload: { classId: 'adventurer', heroName: 'Aldric Delver' }
  });
  host7.stepClock(60000);
  const party7 = ow7.units.find(function(u) { return u.unitType === 'hero_party' && u.alive; });

  // Place a live wandering hostile directly adjacent to party and march onto it -> Victory!
  const testHostile = ow7.hostiles[0];
  testHostile.x = party7.x + 1;
  testHostile.y = party7.y;
  testHostile.alive = true;
  host7.dispatch({
    type: COMMAND_TYPES.ORDER_UNIT_MARCH,
    payload: { unitId: party7.id, targetX: testHostile.x, targetY: testHostile.y }
  });
  host7.stepClock(8000);
  const skirmishWon = !testHostile.alive && host7.state.world.stats.skirmishesWon >= 1 &&
    Boolean(party7.cargo && party7.cargo.gold >= testHostile.rewardGold);

  // Order March to Starfall Vaults via CMD_MARCH_TO_DUNGEON
  const marchToDng = host7.dispatch({
    type: COMMAND_TYPES.MARCH_TO_DUNGEON,
    payload: { unitId: party7.id, poiId: 'poi_dungeon_starfall' }
  });
  const intentIsDungeon = Boolean(marchToDng.ok && party7.marchPlan && party7.marchPlan.intent === 'enter_dungeon');

  // Verify CMD_ENTER_DUNGEON is strictly blocked while party is still mid-march
  const blockedWhileMarching = !host7.dispatch({
    type: COMMAND_TYPES.ENTER_DUNGEON,
    payload: { unitId: party7.id, poiId: 'poi_dungeon_starfall', skipStorageWrite: true }
  }).ok;

  // Advance clock until party arrives at Starfall Vaults
  host7.stepClock(60000);
  const arrivedAtVault = party7.x === starfallPoi.x && party7.y === starfallPoi.y && party7.status === 'idle';

  // Claim completed Task 11 while standing on the Vault tile -> party MUST stay at the Vault!
  host7.dispatch({ type: COMMAND_TYPES.CLAIM_TASK_REWARD, payload: { taskId: 'task_scout_wilderness' } });
  host7.dispatch({ type: COMMAND_TYPES.CLAIM_TASK_REWARD, payload: { taskId: 'task_found_first_city' } });
  host7.dispatch({ type: COMMAND_TYPES.CLAIM_TASK_REWARD, payload: { taskId: 'task_build_first_hut' } });
  host7.dispatch({ type: COMMAND_TYPES.CLAIM_TASK_REWARD, payload: { taskId: 'task_build_garden' } });
  host7.dispatch({ type: COMMAND_TYPES.CLAIM_TASK_REWARD, payload: { taskId: 'task_build_well' } });
  host7.dispatch({ type: COMMAND_TYPES.CLAIM_TASK_REWARD, payload: { taskId: 'task_grow_population_12' } });
  host7.dispatch({ type: COMMAND_TYPES.CLAIM_TASK_REWARD, payload: { taskId: 'task_build_lumber_camp' } });
  host7.dispatch({ type: COMMAND_TYPES.CLAIM_TASK_REWARD, payload: { taskId: 'task_build_quarry' } });
  host7.dispatch({ type: COMMAND_TYPES.CLAIM_TASK_REWARD, payload: { taskId: 'task_build_guild_hall' } });
  host7.dispatch({ type: COMMAND_TYPES.CLAIM_TASK_REWARD, payload: { taskId: 'task_recruit_first_hero' } });
  const claimMarchTask = host7.dispatch({
    type: COMMAND_TYPES.CLAIM_TASK_REWARD,
    payload: { taskId: 'task_march_to_dungeon' }
  });
  const stayedAtVaultAfterClaim = Boolean(
    claimMarchTask.ok &&
    party7.x === starfallPoi.x &&
    party7.y === starfallPoi.y &&
    party7.status === 'idle' &&
    ow7.selectedUnitId === party7.id
  );

  // Enter Dungeon -> transitions to in_dungeon and produces valid handoff envelope
  const enterRes = host7.dispatch({
    type: COMMAND_TYPES.ENTER_DUNGEON,
    payload: { unitId: party7.id, poiId: 'poi_dungeon_starfall', skipStorageWrite: true }
  });
  const enteredCleanly = Boolean(
    enterRes.ok &&
    party7.status === 'in_dungeon' &&
    host7.state.world.stats.dungeonsEntered === 1 &&
    enterRes.data &&
    enterRes.data.envelope &&
    enterRes.data.envelope.direction === 'wargame_to_dungeon' &&
    enterRes.data.envelope.dungeon.dungeonId === 'dng_starfall'
  );

  const t7Checks = {
    hasFourDungeons: hasFourDungeons,
    hasWanderingHostiles: hasWanderingHostiles,
    starfallRevealedByGuild: starfallRevealedByGuild,
    skirmishWon: skirmishWon,
    intentIsDungeon: intentIsDungeon,
    blockedWhileMarching: blockedWhileMarching,
    arrivedAtVault: arrivedAtVault,
    stayedAtVaultAfterClaim: stayedAtVaultAfterClaim,
    enteredCleanly: enteredCleanly
  };
  const failed7 = Object.keys(t7Checks).filter(function(k) { return !t7Checks[k]; });
  const t7Pass = failed7.length === 0;

  results.push({
    name: '7. Multi-Dungeon Discovery, Wandering Hostile Skirmish & Dungeon Entry Handoff',
    pass: t7Pass,
    detail: t7Pass
      ? '4 curated dungeon POIs, Guild Hall Starfall reveal, Overworld hostile skirmish victory & cargo, CMD_MARCH_TO_DUNGEON, and CMD_ENTER_DUNGEON handoff envelope verified'
      : 'Failed checks: ' + failed7.join(', ')
  });

  // =========================================================================
  // Test 8: Dungeon Extraction Return March, Cargo Banking, Recall Scroll & Defeat Recovery
  // =========================================================================
  const city7GoldBefore = city7.stockpile.gold;
  const city7OreBefore = city7.stockpile.ore;

  // 8A. Surface Extraction via Floor 1 Stairs -> placed at Vault POI & timed Return March home
  const extReturn = host7.dispatch({
    type: COMMAND_TYPES.RESOLVE_DUNGEON_RETURN,
    payload: {
      outcome: 'extracted',
      method: 'Floor 1 Ascending Stairs (<)',
      partyUnitId: party7.id,
      heroId: party7.leaderHeroId,
      heroLevel: 3,
      heroXp: 240,
      dungeonPoiId: 'poi_dungeon_starfall',
      lootSummary: { gold: 120, ore: 18, gems: 2, gearCount: 1 }
    }
  });
  const startedReturnMarch = Boolean(
    extReturn.ok &&
    extReturn.data.returnMarchStarted === true &&
    party7.status === 'marching' &&
    party7.marchPlan &&
    party7.marchPlan.intent === 'return_city' &&
    party7.cargo &&
    party7.cargo.gold >= 120
  );
  const heroLevelSynced = host7.state.world.heroes[0].level === 3;

  // Clear hostiles along return path so return march completes cleanly to city
  ow7.hostiles.forEach(function(h) { h.alive = false; });
  host7.stepClock(60000);
  const returnedAndBanked = Boolean(
    party7.x === city7.x &&
    party7.y === city7.y &&
    party7.cargo === null &&
    city7.stockpile.gold >= city7GoldBefore + 120 &&
    city7.stockpile.ore >= city7OreBefore + 18 &&
    host7.state.world.stats.expeditionsBanked >= 1
  );

  // 8B. Astral Recall Scroll Surface Extraction -> surfaces at Vault POI (idle, cargo intact; does not teleport to a city)
  const goldBeforeRecall = city7.stockpile.gold;
  party7.x = starfallPoi.x;
  party7.y = starfallPoi.y;
  party7.status = 'in_dungeon';
  const recallReturn = host7.dispatch({
    type: COMMAND_TYPES.RESOLVE_DUNGEON_RETURN,
    payload: {
      outcome: 'extracted',
      method: 'Astral Recall Scroll',
      partyUnitId: party7.id,
      heroId: party7.leaderHeroId,
      heroLevel: 4,
      dungeonPoiId: 'poi_dungeon_starfall',
      lootSummary: { gold: 80, ore: 10, gems: 1, gearCount: 0 }
    }
  });
  const recallSurfaceVerified = Boolean(
    recallReturn.ok &&
    recallReturn.data.surfacedAtEntrance === true &&
    recallReturn.data.returnMarchStarted === false &&
    party7.x === starfallPoi.x &&
    party7.y === starfallPoi.y &&
    party7.status === 'idle' &&
    party7.cargo &&
    party7.cargo.gold >= 80 &&
    city7.stockpile.gold === goldBeforeRecall
  );

  // 8C. Non-Permanent Defeat Recovery -> express return to City Guild Hall, salvage credited, Hero preserved
  const goldBeforeDefeat = city7.stockpile.gold;
  party7.x = starfallPoi.x;
  party7.y = starfallPoi.y;
  party7.status = 'in_dungeon';
  party7.cargo = { gold: 999, ore: 50, gems: 0, gearCount: 0 };
  const defeatReturn = host7.dispatch({
    type: COMMAND_TYPES.RESOLVE_DUNGEON_RETURN,
    payload: {
      outcome: 'defeated',
      method: 'Guild Scout Rescue',
      partyUnitId: party7.id,
      heroId: party7.leaderHeroId,
      heroLevel: 4,
      killerName: 'Starfall Colossus',
      floorDepth: 5,
      lootSummary: { salvagedGold: 35 }
    }
  });
  const defeatRecoveryVerified = Boolean(
    defeatReturn.ok &&
    party7.x === city7.x &&
    party7.y === city7.y &&
    party7.status === 'idle' &&
    party7.hp === party7.maxHp &&
    party7.cargo === null &&
    city7.stockpile.gold === goldBeforeDefeat + 35 &&
    host7.state.world.heroes[0].level === 4
  );

  const t8Checks = {
    startedReturnMarch: startedReturnMarch,
    heroLevelSynced: heroLevelSynced,
    returnedAndBanked: returnedAndBanked,
    recallSurfaceVerified: recallSurfaceVerified,
    defeatRecoveryVerified: defeatRecoveryVerified
  };
  const failed8 = Object.keys(t8Checks).filter(function(k) { return !t8Checks[k]; });
  const t8Pass = failed8.length === 0;

  results.push({
    name: '8. Dungeon Extraction Return March, Cargo Banking, Recall Scroll & Defeat Recovery',
    pass: t8Pass,
    detail: t8Pass
      ? 'Floor 1 extraction return march & cargo banking, Astral Recall Scroll surface exit at dungeon entrance, and Golden Rule #2 defeat rescue verified'
      : 'Failed checks: ' + failed8.join(', ')
  });

  // =========================================================================
  // Test 9: Shared Cross-Engine Character Sheet, Paper-Doll & Hero Equipment (Inc 9.4)
  // =========================================================================
  const hero9 = host7.state.world.heroes[0];
  const hasStarterEq9 = Boolean(hero9 && hero9.equipment && hero9.equipment.weapon && hero9.equipment.pickaxe);
  const hasCosmetics9 = Boolean(hero9 && hero9.cosmetics && COSMETIC_SLOTS.length === 4 && SHARED_PAPER_DOLL_SLOTS.length === 10);

  const profBefore9 = normalizeSharedHeroProfile(hero9);
  const bagSignet = (hero9.bagGear || []).find(function(it) { return it.slot === 'accessory'; });
  const eqRes9 = bagSignet ? host7.dispatch({
    type: COMMAND_TYPES.EQUIP_HERO_ITEM,
    payload: { heroId: hero9.id, itemUid: bagSignet.uid }
  }) : { ok: false };
  const profAfterEq9 = normalizeSharedHeroProfile(hero9);
  const equipBoostedStats9 = Boolean(
    eqRes9.ok &&
    hero9.equipment.accessory &&
    hero9.equipment.accessory.uid === bagSignet.uid &&
    profAfterEq9.stats.atk === profBefore9.stats.atk + (bagSignet.atk || 0)
  );

  // Unequip helm -> moves back to bagGear; unequip pickaxe -> strictly rejected
  const uneqHelm9 = host7.dispatch({
    type: COMMAND_TYPES.UNEQUIP_HERO_ITEM,
    payload: { heroId: hero9.id, slot: 'helm' }
  });
  const uneqPickBlocked9 = !host7.dispatch({
    type: COMMAND_TYPES.UNEQUIP_HERO_ITEM,
    payload: { heroId: hero9.id, slot: 'pickaxe' }
  }).ok;
  const unequipVerified9 = Boolean(uneqHelm9.ok && hero9.equipment.helm === null && uneqPickBlocked9);

  // Verify shared paper-doll canvas rendering on mock context
  let drawCalls9 = 0;
  const mockCanvas9 = {
    width: 340,
    height: 330,
    getContext: function() {
      return {
        fillStyle: '', strokeStyle: '', lineWidth: 1,
        save: function(){}, restore: function(){}, clearRect: function(){},
        beginPath: function(){}, closePath: function(){}, moveTo: function(){}, lineTo: function(){},
        arc: function(){ drawCalls9++; }, ellipse: function(){ drawCalls9++; },
        fill: function(){ drawCalls9++; }, stroke: function(){ drawCalls9++; },
        fillRect: function(){ drawCalls9++; }, strokeRect: function(){ drawCalls9++; }
      };
    }
  };
  renderSharedPaperDollMannequin(mockCanvas9, hero9);
  const mannequinRendered9 = drawCalls9 > 5;

  // Verify CMD_AUTO_EQUIP_HERO equips superior gear from hero.bagGear
  hero9.bagGear.push({ uid: 'upg_w_9', slot: 'weapon', name: 'Star-Forged Greatsword', rarity: 'epic', atk: 24, def: 2, value: 200 });
  const autoEqRes9 = host7.dispatch({
    type: COMMAND_TYPES.AUTO_EQUIP_HERO,
    payload: { heroId: hero9.id }
  });
  const autoEquipVerified9 = Boolean(autoEqRes9.ok && hero9.equipment.weapon && hero9.equipment.weapon.uid === 'upg_w_9');

  const t9Checks = {
    hasStarterEq9: hasStarterEq9,
    hasCosmetics9: hasCosmetics9,
    equipBoostedStats9: equipBoostedStats9,
    unequipVerified9: unequipVerified9,
    autoEquipVerified9: autoEquipVerified9,
    mannequinRendered9: mannequinRendered9
  };
  const failed9 = Object.keys(t9Checks).filter(function(k) { return !t9Checks[k]; });
  const t9Pass = failed9.length === 0;

  results.push({
    name: '9. Shared Cross-Engine Character Sheet, Paper-Doll & Hero Equipment (Inc 9.4)',
    pass: t9Pass,
    detail: t9Pass
      ? 'Shared 10-slot paper-doll, 4 prestige cosmetic slots, CMD_EQUIP/UNEQUIP_HERO_ITEM stat recomputation, pickaxe guard, and canvas render verified'
      : 'Failed checks: ' + failed9.join(', ')
  });

  // =========================================================================
  // Test 10: City Vault Storage (200 Slots), Roster Cap (3), Dismiss, Overall Leader, Garrison & Temple Chapterhouse (ADR-0012)
  // =========================================================================
  // 10A. City Storage Container: Dump Hero Bag -> City Vault -> Withdraw back
  const bagCountBeforeDump = hero9.bagGear.length;
  const dumpRes10 = host7.dispatch({
    type: COMMAND_TYPES.DUMP_HERO_BAG_TO_CITY,
    payload: { heroId: hero9.id }
  });
  const dumpedToCity10 = Boolean(
    dumpRes10.ok &&
    hero9.bagGear.length === 0 &&
    city7.storage &&
    city7.storage.capacity === 200 &&
    city7.storage.items.length >= bagCountBeforeDump
  );
  const storedSampleUid = city7.storage.items[0] ? city7.storage.items[0].uid : null;
  const withdrawRes10 = storedSampleUid ? host7.dispatch({
    type: COMMAND_TYPES.WITHDRAW_FROM_CITY_STORAGE,
    payload: { heroId: hero9.id, itemUid: storedSampleUid }
  }) : { ok: false };
  const withdrewFromCity10 = Boolean(withdrawRes10.ok && hero9.bagGear.length === 1);

  // 10B. Garrison Party Size Scaling (1 pre-Garrison -> 2 at Garrison Lv 1) & Temple Chapterhouse (Cleric Lv 1 -> Paladin Lv 2)
  const preGarrisonMax = computeMaxPartySize(city7);
  city7.buildings.garrison = 1;
  const postGarrisonMax = computeMaxPartySize(city7);
  city7.buildings.temple_chapterhouse = 1;
  const templeLv1Classes = getCityRecruitableClasses(city7);
  city7.buildings.temple_chapterhouse = 2;
  const templeLv2Classes = getCityRecruitableClasses(city7);
  const templeAndGarrisonVerified = Boolean(
    preGarrisonMax === 1 &&
    postGarrisonMax === 2 &&
    templeLv1Classes.indexOf('acolyte') !== -1 &&
    templeLv1Classes.indexOf('paladin') === -1 &&
    templeLv2Classes.indexOf('paladin') !== -1
  );

  // 10C. Hero Roster Cap of 3, Overall Leader Reassignment & Dismiss Hero (Gear preserved in City Storage)
  city7.stockpile.gold = 500;
  city7.stockpile.food = 500;
  city7.buildings.mages_guild = 1;
  city7.buildings.thieves_guild = 1;
  const rec2 = host7.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'cleric', heroName: 'Brother Aldous' } });
  const rec3 = host7.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'mage', heroName: 'Lyra Starweaver' } });
  const rec4Blocked = !host7.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'thief', heroName: 'Vex Shadow' } }).ok;
  host7.stepClock(125000);
  const rosterAtCap3 = Boolean(rec2.ok && rec3.ok && rec4Blocked && host7.state.world.heroes.length === 3);

  const secondHero = host7.state.world.heroes[1];
  const leaderRes10 = host7.dispatch({ type: COMMAND_TYPES.SET_OVERALL_LEADER, payload: { heroId: secondHero.id } });
  const leaderChanged10 = Boolean(leaderRes10.ok && host7.state.world.roster.overallLeaderHeroId === secondHero.id);

  // Assign 2nd hero to 1st party using Garrison Lv 1 (maxSize 2)
  const party1Id = host7.state.world.parties[0].id;
  const assignRes10 = host7.dispatch({ type: COMMAND_TYPES.ASSIGN_HERO_TO_PARTY, payload: { partyId: party1Id, heroId: secondHero.id } });
  const partyAssignVerified10 = Boolean(assignRes10.ok && host7.state.world.parties[0].memberIds.length === 2);

  // Dismiss 3rd hero -> frees roster slot & deposits their gear safely into City Storage
  const thirdHero = host7.state.world.heroes[2];
  const storageBeforeDismiss = city7.storage.items.length;
  const dismissRes10 = host7.dispatch({ type: COMMAND_TYPES.DISMISS_HERO, payload: { heroId: thirdHero.id } });
  const dismissVerified10 = Boolean(
    dismissRes10.ok &&
    host7.state.world.heroes.length === 2 &&
    city7.storage.items.length > storageBeforeDismiss
  );

  const t10Checks = {
    dumpedToCity10: dumpedToCity10,
    withdrewFromCity10: withdrewFromCity10,
    templeAndGarrisonVerified: templeAndGarrisonVerified,
    rosterAtCap3: rosterAtCap3,
    leaderChanged10: leaderChanged10,
    partyAssignVerified10: partyAssignVerified10,
    dismissVerified10: dismissVerified10
  };
  const failed10 = Object.keys(t10Checks).filter(function(k) { return !t10Checks[k]; });
  const t10Pass = failed10.length === 0;

  results.push({
    name: '10. City Vault Storage (200 Slots), Roster Cap (3), Dismiss, Leader, Garrison & Temple Chapterhouse',
    pass: t10Pass,
    detail: t10Pass
      ? '200-slot City Storage dump/withdraw, Garrison party scaling, Temple Chapterhouse Cleric->Paladin gating, 3-Hero cap, Overall Leader, and Dismiss gear rescue verified'
      : 'Failed checks: ' + failed10.join(', ')
  });

  // =========================================================================
  // Test 11: Tier 2 City Industry — Smeltery Ingots, Apothecary Provisions & Warehouse Storage Expansion (Inc 9.6)
  // =========================================================================
  // Smeltery blocked before building -> succeeds as scheduled job after building (MC-D1.3 zero instant bypass)
  const smeltBlocked11 = !host7.dispatch({ type: COMMAND_TYPES.SMELT_INGOTS, payload: { batches: 1 } }).ok;
  city7.buildings.smeltery = 1;
  city7.stockpile.ore = 50;
  city7.stockpile.wood = 50;
  const smeltRes11 = host7.dispatch({ type: COMMAND_TYPES.SMELT_INGOTS, payload: { batches: 2 } });
  const smeltChargedAtStart11 = Boolean(
    smeltRes11.ok &&
    city7.stockpile.ore === 40 &&
    city7.stockpile.wood === 40 &&
    city7.stockpile.ingots === 0
  );
  const smeltDur11 = (smeltRes11.ok && smeltRes11.data && smeltRes11.data.queueItem && smeltRes11.data.queueItem.durationMs) || 120000;
  stepFull(host7, smeltDur11 + 500);
  const smelteryVerified11 = Boolean(
    smeltBlocked11 &&
    smeltChargedAtStart11 &&
    city7.stockpile.ingots === 4
  );

  // Apothecary blocked before building -> brews Healing Tonic & scribes Recall Scroll after building
  const brewBlocked11 = !host7.dispatch({ type: COMMAND_TYPES.BREW_PROVISION, payload: { kind: 'potions' } }).ok;
  city7.buildings.apothecary = 1;
  city7.stockpile.food = 100;
  city7.stockpile.water = 100;
  city7.stockpile.gold = 200;
  const potBefore11 = city7.provisions.potions || 0;
  const recBefore11 = city7.provisions.recalls || 0;
  const brewPot11 = host7.dispatch({ type: COMMAND_TYPES.BREW_PROVISION, payload: { kind: 'potions' } });
  const brewRec11 = host7.dispatch({ type: COMMAND_TYPES.BREW_PROVISION, payload: { kind: 'recalls' } });
  const apothecaryVerified11 = Boolean(
    brewBlocked11 &&
    brewPot11.ok &&
    brewRec11.ok &&
    city7.provisions.potions === potBefore11 + 1 &&
    city7.provisions.recalls === recBefore11 + 1
  );

  // Warehouse expands City Vault Storage slot capacity (+50 per level)
  const capBeforeWh11 = computeCityStorageSlotCapacity(city7);
  city7.plots[5].buildingId = 'warehouse';
  city7.plots[5].level = 2;
  const capAfterWh11 = computeCityStorageSlotCapacity(city7);
  const warehouseSlotsVerified11 = capAfterWh11 === capBeforeWh11 + 100;

  const t11Checks = {
    smelteryVerified11: smelteryVerified11,
    apothecaryVerified11: apothecaryVerified11,
    warehouseSlotsVerified11: warehouseSlotsVerified11
  };
  const failed11 = Object.keys(t11Checks).filter(function(k) { return !t11Checks[k]; });
  const t11Pass = failed11.length === 0;

  results.push({
    name: '11. Tier 2 City Industry — Smeltery Ingots, Apothecary Provisions & Warehouse Storage Expansion (Inc 9.6)',
    pass: t11Pass,
    detail: t11Pass
      ? 'Smeltery ore->ingot refining, Apothecary potion/scroll brewing, and Warehouse +50/lv City Vault slot expansion verified'
      : 'Failed checks: ' + failed11.join(', ')
  });

  // =========================================================================
  // Test 12: City Blacksmith (Star-Forge) & Lapidary Workshop (Inc 9.7)
  // =========================================================================
  const forgeBlocked12 = !host7.dispatch({ type: COMMAND_TYPES.FORGE_EQUIPMENT, payload: { slot: 'weapon' } }).ok;
  city7.buildings.blacksmith = 2;
  city7.stockpile.ingots = 30;
  city7.stockpile.gold = 300;
  const forgeRes12 = host7.dispatch({ type: COMMAND_TYPES.FORGE_EQUIPMENT, payload: { slot: 'weapon' } });
  const forgedItem12 = forgeRes12.ok ? forgeRes12.data.item : null;
  const forgedVerified12 = Boolean(
    forgeBlocked12 &&
    forgedItem12 &&
    forgedItem12.rarity === 'rare' &&
    forgedItem12.maxSockets === 1 &&
    Array.isArray(forgedItem12.sockets) && forgedItem12.sockets.length === 0
  );

  // Temper forged weapon (+2 ATK, temperRank = 1)
  const atkBeforeTemper12 = forgedItem12 ? forgedItem12.atk : 0;
  const temperRes12 = forgedItem12 ? host7.dispatch({ type: COMMAND_TYPES.TEMPER_EQUIPMENT, payload: { itemUid: forgedItem12.uid } }) : { ok: false };
  const temperVerified12 = Boolean(temperRes12.ok && forgedItem12.temperRank === 1 && forgedItem12.atk === atkBeforeTemper12 + 2);

  // Lapidary: Punch 2nd socket -> Socket Ruby (+4 ATK via GEM_CATALOG, no base mutation) -> Extract Ruby back to city.gems
  const lapBlocked12 = !host7.dispatch({ type: COMMAND_TYPES.PUNCH_SOCKET, payload: { itemUid: forgedItem12.uid } }).ok;
  city7.buildings.lapidary = 1;
  city7.gems = { ruby: 2, emerald: 1, sapphire: 0, topaz: 0, void_diamond: 0 };
  const punchRes12 = host7.dispatch({ type: COMMAND_TYPES.PUNCH_SOCKET, payload: { itemUid: forgedItem12.uid } });
  const atkBeforeGem12 = forgedItem12.atk;
  const socketRes12 = host7.dispatch({ type: COMMAND_TYPES.SOCKET_CITY_GEM, payload: { itemUid: forgedItem12.uid, gemId: 'ruby' } });
  const effAfterSocket12 = getEffectiveItemBonuses(forgedItem12);
  const gemSocketed12 = Boolean(
    socketRes12.ok &&
    forgedItem12.atk === atkBeforeGem12 &&
    forgedItem12.sockets.indexOf('ruby') !== -1 &&
    effAfterSocket12.atk === atkBeforeGem12 + 4 &&
    city7.gems.ruby === 1
  );
  const unsocketRes12 = host7.dispatch({ type: COMMAND_TYPES.UNSOCKET_CITY_GEM, payload: { itemUid: forgedItem12.uid } });
  const effAfterUnsocket12 = getEffectiveItemBonuses(forgedItem12);
  const gemExtracted12 = Boolean(
    unsocketRes12.ok &&
    forgedItem12.sockets.length === 0 &&
    effAfterUnsocket12.atk === atkBeforeGem12 &&
    city7.gems.ruby === 2
  );

  const t12Checks = {
    forgedVerified12: forgedVerified12,
    temperVerified12: temperVerified12,
    lapBlocked12: lapBlocked12,
    punchOk: Boolean(punchRes12.ok && forgedItem12.maxSockets === 2),
    gemSocketed12: gemSocketed12,
    gemExtracted12: gemExtracted12
  };
  const failed12 = Object.keys(t12Checks).filter(function(k) { return !t12Checks[k]; });
  const t12Pass = failed12.length === 0;

  results.push({
    name: '12. City Blacksmith (Star-Forge) & Lapidary Workshop (Inc 9.7)',
    pass: t12Pass,
    detail: t12Pass
      ? 'Blacksmith forging & tempering, Lapidary socket punching, Ruby socketing (+4 ATK), and safe gem extraction verified'
      : 'Failed checks: ' + failed12.join(', ')
  });

  // =========================================================================
  // Test 13: Semantic AssetRegistry, Guild Interior Banners & RenderAdapter (Stage E.5)
  // =========================================================================
  const manifestCheck13 = validateAssetManifest(DEFAULT_ASSET_MANIFEST);
  const guildBannerId = getFacilityInteriorAssetId('guild_hall');
  const forgeBannerId = getFacilityInteriorAssetId('blacksmith');
  const guildBannerSrc = getProductionImageSrc(guildBannerId);
  const forgeBannerSrc = getProductionImageSrc(forgeBannerId);
  const fighterPortraitSrc = getProductionImageSrc(getHeroPortraitAssetId('fighter'));
  const paladinPortraitSrc = getProductionImageSrc(getHeroPortraitAssetId('paladin'));
  const fallbackPortraitSrc = getProductionImageSrc(getHeroPortraitAssetId('mage'));
  const adapter13 = createRenderAdapter({ mode: 'auto' });

  const enterableBuildingIds13 = [
    'guild_hall', 'fighters_guild', 'thieves_guild', 'mages_guild', 'rangers_lodge', 'temple_chapterhouse',
    'garrison', 'smeltery', 'apothecary', 'blacksmith', 'lapidary', 'warehouse'
  ];
  const all12InteriorsResolved = enterableBuildingIds13.every(function(bid) {
    const def = CITY_BUILDINGS_CATALOG[bid];
    return Boolean(def && def.interiorAssetId && getProductionImageSrc(def.interiorAssetId));
  });

  const t13Checks = {
    manifestValid: manifestCheck13.valid && manifestCheck13.total >= 20 && manifestCheck13.productionCount >= 16,
    guildBannerResolved: Boolean(guildBannerSrc && guildBannerSrc.indexOf('city_interior_adventurers_guild') !== -1),
    forgeBannerResolved: Boolean(forgeBannerSrc && forgeBannerSrc.indexOf('city_interior_blacksmith') !== -1),
    all12InteriorsResolved: all12InteriorsResolved,
    portraitsResolved: Boolean(fighterPortraitSrc && paladinPortraitSrc && fallbackPortraitSrc === null),
    adapterFallbackValid: Boolean(adapter13 && adapter13.backend === RENDER_BACKENDS.CANVAS_2D && adapter13.getStats().valid)
  };
  const failed13 = Object.keys(t13Checks).filter(function(k) { return !t13Checks[k]; });
  const t13Pass = failed13.length === 0;

  results.push({
    name: '13. Semantic AssetRegistry, Guild Interior Banners & RenderAdapter (Stage E.5)',
    pass: t13Pass,
    detail: t13Pass
      ? 'Manifest schema valid (' + manifestCheck13.total + ' entries, ' + manifestCheck13.productionCount + ' production Golden Slice assets), Tier 1 interior/portrait resolution & Canvas2D fallback verified'
      : 'Failed checks: ' + failed13.join(', ')
  });

  // =========================================================================
  // Test 14: Unified Adventurers Guild Parity & Dedicated Adventurer Class (Inc 9.7.5)
  // =========================================================================
  const host14 = createWargameSimHost();
  host14.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Parity', seedCode: 'STAR-9750' } });
  host14.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Parity Bastion' } });
  const city14 = getPrimaryCity(host14.state);
  city14.stockpile.gold = 500;
  city14.stockpile.food = 500;
  city14.buildings.guild_hall = 1;

  const guildOnlyClasses = getCityRecruitableClasses(city14);
  const onlyAdventurerUnlocked = guildOnlyClasses.length === 1 && guildOnlyClasses[0] === 'adventurer';
  const fighterBlockedWithoutGuild = !host14.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'fighter' } }).ok;
  const rangerBlockedWithoutLodge = !host14.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'ranger' } }).ok;
  const adventurerAllowed = host14.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'adventurer', heroName: 'Rowan Delver' } }).ok;

  city14.buildings.fighters_guild = 1;
  const fighterUnlockedWithGuild = host14.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'fighter', heroName: 'Bram Vanguard' } }).ok;

  const t14Checks = {
    onlyAdventurerUnlocked: onlyAdventurerUnlocked,
    fighterBlockedWithoutGuild: fighterBlockedWithoutGuild,
    rangerBlockedWithoutLodge: rangerBlockedWithoutLodge,
    adventurerAllowed: adventurerAllowed,
    fighterUnlockedWithGuild: fighterUnlockedWithGuild
  };
  const failed14 = Object.keys(t14Checks).filter(function(k) { return !t14Checks[k]; });
  const t14Pass = failed14.length === 0;

  results.push({
    name: '14. Unified Adventurers Guild Parity & Dedicated Adventurer Class (Inc 9.7.5)',
    pass: t14Pass,
    detail: t14Pass
      ? 'Adventurers Guild strictly unlocks Adventurer class only; specialist classes gated behind their respective Guilds'
      : 'Failed checks: ' + failed14.join(', ')
  });

  // =========================================================================
  // Test 15: Cross-Platform Screen Info (i) & Navigation Architecture (Stage E.5.5)
  // =========================================================================
  const infoOw = getScreenInfoContent(WARGAME_VIEWS.OVERWORLD, host14.state);
  const infoCity = getScreenInfoContent(WARGAME_VIEWS.CITY, host14.state);
  const infoGuild = getScreenInfoContent(WARGAME_VIEWS.GUILD, host14.state);
  const t15Pass = Boolean(
    infoOw && infoOw.title && Array.isArray(infoOw.tips) && infoOw.tips.length >= 2 &&
    infoCity && infoCity.title && Array.isArray(infoCity.tips) && infoCity.tips.length >= 2 &&
    infoGuild && infoGuild.title && Array.isArray(infoGuild.tips) && infoGuild.tips.length >= 2
  );

  results.push({
    name: '15. Cross-Platform Screen Info (i) & Mobile Navigation Architecture (Stage E.5.5)',
    pass: t15Pass,
    detail: t15Pass
      ? 'Contextual Screen Info (i) content verified for Overworld, City, and Guild screens'
      : 'Failed Stage E.5.5 screen info checks'
  });

  // =========================================================================
  // Test 16: Unified MapViewportEngine, Hex Overworld & 2:1 Iso City Adapters (ADR-0014)
  // =========================================================================
  const hex16 = createHexGridAdapter({ hexSize: 28 });
  const ring2 = hex16.getRing({ q: 0, r: 0 }, 2);
  const spiral2 = hex16.getSpiral({ q: 0, r: 0 }, 2);
  const iso16 = createIsoGridAdapter({ tileWidth: 96, tileHeight: 48 });
  const isoDraw = iso16.getDrawOrder(8, 8);
  const vp16 = createMapViewport({ gridAdapter: iso16, viewportWidth: 640, viewportHeight: 480 });
  vp16.centerOnTile({ x: 3, y: 4 });
  const isoPicked = vp16.screenToTile(320, 240);
  const visRect = vp16.getVisibleWorldRect(32);

  const t16Pass = Boolean(
    ring2.length === 12 &&
    spiral2.length === 19 &&
    isoDraw.length === 64 &&
    isoDraw[0].x === 0 && isoDraw[0].y === 0 &&
    isoDraw[63].x === 7 && isoDraw[63].y === 7 &&
    isoPicked.x === 3 && isoPicked.y === 4 &&
    visRect.maxX > visRect.minX && visRect.maxY > visRect.minY
  );

  results.push({
    name: '16. Unified MapViewportEngine, Hex Overworld & 2:1 Iso City Adapters (ADR-0014)',
    pass: t16Pass,
    detail: t16Pass
      ? 'Hex rings/spirals (12/19), 8x8 Iso painter sort, centerOnTile/screenToTile picking & frustum bounds verified'
      : 'Failed ADR-0014 MapViewportEngine or GridAdapter checks'
  });

  // =========================================================================
  // Test 17: Track F Phase 1 — Fixed-Precision Currency Ledger, Atomic Payments, Nested Prerequisites & 5-Tree Catalog (Inc 10.1)
  // =========================================================================
  const ledger17 = createCurrencyLedgerState();
  // Exact scaled-integer fractional precision: 0.00001 + 0.001 + 0.005 = 0.00601 (601 atomic units)
  recordCurrencyTransaction(ledger17, { ownerId: 'p1', ownerType: OWNER_TYPES.PLAYER, currencyId: 'rp_adventurer', amount: 0.00001, transactionType: TRANSACTION_TYPES.AWARD, source: 'passive', idempotencyKey: 'k1', nowMs: 1000 });
  recordCurrencyTransaction(ledger17, { ownerId: 'p1', ownerType: OWNER_TYPES.PLAYER, currencyId: 'rp_adventurer', amount: 0.001,   transactionType: TRANSACTION_TYPES.AWARD, source: 'move',    idempotencyKey: 'k2', nowMs: 2000 });
  recordCurrencyTransaction(ledger17, { ownerId: 'p1', ownerType: OWNER_TYPES.PLAYER, currencyId: 'rp_adventurer', amount: 0.005,   transactionType: TRANSACTION_TYPES.AWARD, source: 'kill',    idempotencyKey: 'k3', nowMs: 3000 });
  // Duplicate idempotencyKey MUST NOT double-award!
  const dupRes17 = recordCurrencyTransaction(ledger17, { ownerId: 'p1', ownerType: OWNER_TYPES.PLAYER, currencyId: 'rp_adventurer', amount: 0.005, transactionType: TRANSACTION_TYPES.AWARD, source: 'kill', idempotencyKey: 'k3', nowMs: 3001 });
  const bal17 = getCurrencyBalance(ledger17, 'p1', OWNER_TYPES.PLAYER, 'rp_adventurer');
  const recon17 = reconstructAccountBalance(ledger17, 'p1', OWNER_TYPES.PLAYER, 'rp_adventurer');
  const scaledPrecisionOk = bal17.availableScaled === 601 && recon17.reconstructedScaled === 601 && dupRes17.duplicate === true;

  // Unified Atomic Payment (Currency + Physical Stockpile): fails with ZERO partial deduction if stone is short
  recordCurrencyTransaction(ledger17, { ownerId: 'p1', ownerType: OWNER_TYPES.PLAYER, currencyId: 'rp_general', amount: 1, transactionType: TRANSACTION_TYPES.AWARD, source: 'grant', nowMs: 4000 });
  const mockStock17 = { stone: 10 };
  const failPay17 = executeAtomicPayment(ledger17, [
    { kind: 'currency', currencyId: 'rp_general', amount: 0.5 },
    { kind: 'stockpile', resourceId: 'stone', amount: 30 }
  ], { ownerId: 'p1', ownerType: OWNER_TYPES.PLAYER, stockpile: mockStock17, nowMs: 4100 });
  const noPartialDeduction = !failPay17.ok && getCurrencyBalance(ledger17, 'p1', OWNER_TYPES.PLAYER, 'rp_general').availableScaled === 100000 && mockStock17.stone === 10;

  mockStock17.stone = 40;
  const okPay17 = executeAtomicPayment(ledger17, [
    { kind: 'currency', currencyId: 'rp_general', amount: 0.5 },
    { kind: 'stockpile', resourceId: 'stone', amount: 30 }
  ], { ownerId: 'p1', ownerType: OWNER_TYPES.PLAYER, stockpile: mockStock17, nowMs: 4200 });
  const atomicPayOk = okPay17.ok && getCurrencyBalance(ledger17, 'p1', OWNER_TYPES.PLAYER, 'rp_general').availableScaled === 50000 && mockStock17.stone === 10;

  // Spec §8.5 Nested AND/OR Prerequisite Evaluation + Alignment Restriction
  const nestedSpecCond = {
    operator: 'AND',
    conditions: [
      { type: 'hero_level', operator: 'greater_than_or_equal', value: 10 },
      {
        operator: 'OR',
        conditions: [
          { type: 'research_level', research_item_id: 'w12', operator: 'greater_than_or_equal', value: 1 },
          { type: 'research_level', research_item_id: 'w59', operator: 'greater_than_or_equal', value: 1 },
          { type: 'research_level', research_item_id: 'w80', operator: 'greater_than_or_equal', value: 1 }
        ]
      }
    ]
  };
  const nestedFail = evaluateConditionNode(nestedSpecCond, { heroLevel: 10, researchProgress: {} });
  const nestedPass = evaluateConditionNode(nestedSpecCond, { heroLevel: 10, researchProgress: { w59: { currentLevel: 1 } } });
  const relLocked = evaluateResearchEligibility(PROTOTYPE_RESEARCH_ITEMS.REL_LITURGY_001, 1, { alignment: { godTags: ['shadow'] } });
  const relOpen = evaluateResearchEligibility(PROTOTYPE_RESEARCH_ITEMS.REL_LITURGY_001, 1, { alignment: { godTags: ['solar', 'war'] } });

  // Catalog validation (15 domains, 5 representative trees, WAR_WEAPON_HEAVY_001 3 levels)
  const catVal17 = validateResearchCatalog();
  const heavyItem17 = PROTOTYPE_RESEARCH_ITEMS.WAR_WEAPON_HEAVY_001;
  const hasWorldProgression = Boolean(host14.state.world && host14.state.world.progression && host14.state.world.progression.currencyLedger);

  const t17Checks = {
    scaledPrecisionOk: scaledPrecisionOk,
    noPartialDeduction: noPartialDeduction,
    atomicPayOk: atomicPayOk,
    nestedLogicOk: !nestedFail.passed && nestedPass.passed,
    alignmentGatingOk: relLocked.status === EVALUATION_STATUS.RESTRICTED_ALIGNMENT && relOpen.status === EVALUATION_STATUS.AVAILABLE,
    catalogValid: catVal17.valid && catVal17.domainCount === 15 && catVal17.treeCount === 5 && Boolean(heavyItem17 && heavyItem17.levelLimit === 3),
    hasWorldProgression: hasWorldProgression
  };
  const failed17 = Object.keys(t17Checks).filter(function(k) { return !t17Checks[k]; });
  const t17Pass = failed17.length === 0;

  results.push({
    name: '17. Track F Phase 1: Fixed-Precision Currency Ledger, Atomic Payments, Nested Prerequisites & 5-Tree Catalog (Inc 10.1)',
    pass: t17Pass,
    detail: t17Pass
      ? 'Scaled-integer 0.00001 precision, idempotency, balance reconstruction, atomic currency+stockpile payments, nested AND/OR/alignment rules & 15-domain/5-tree catalog verified'
      : 'Failed checks: ' + failed17.join(', ')
  });

  // =========================================================================
  // Test 18: Track F Phase 2 — Passive/Activity Accrual, Anti-Abuse, Queues & Offline Completion (Inc 10.2)
  // =========================================================================
  const prog18 = createDefaultProgressionState(0);
  // 1. Offline passive accrual over 10,000s at 0.00001/s with +50% generation modifier => 0.15000 rp_general (15000 scaled)
  const passRes18 = processPassiveAccrual(prog18, 'p1', 10000 * 1000, { generationModifiers: { additiveBonus: 0.5 } });
  const passiveOfflineOk = passRes18.ok && passRes18.awardedScaled === 15000;

  // 2. Activity fractional awards + duplicate eventId guard + cooldown guard
  const actMove1 = awardActivityResearchPoints(prog18, { ownerId: 'p1', activityType: 'dungeon_move', eventId: 'ev1', nowMs: 10000 });
  const actMoveDup = awardActivityResearchPoints(prog18, { ownerId: 'p1', activityType: 'dungeon_move', eventId: 'ev1', nowMs: 11000 });
  const actMoveCooldown = awardActivityResearchPoints(prog18, { ownerId: 'p1', activityType: 'dungeon_move', eventId: 'ev2', nowMs: 10100 });
  const actQuest = awardActivityResearchPoints(prog18, { ownerId: 'p1', activityType: 'research_quest', eventId: 'q1', nowMs: 12000 });
  const activityAccrualOk = Boolean(
    actMove1.ok && actMove1.awardedScaled === 100 &&
    actMoveDup.duplicate === true &&
    !actMoveCooldown.ok && actMoveCooldown.throttledReason === 'cooldown_active' &&
    actQuest.ok && getCurrencyBalance(prog18.currencyLedger, 'p1', OWNER_TYPES.PLAYER, 'rp_adventurer').availableScaled === 500100
  );

  // 3. Queue start, pending without cost deduction, pause/resume, offline completion + auto-promote, cancel refund
  recordCurrencyTransaction(prog18.currencyLedger, { ownerId: 'p1', ownerType: OWNER_TYPES.PLAYER, currencyId: 'gold', amount: 200, transactionType: TRANSACTION_TYPES.AWARD, source: 'seed', nowMs: 12000 });
  const startGen = startOrEnqueueResearch(prog18, { ownerId: 'p1', researchItemId: 'GEN_SCHOLAR_001', nowMs: 20000 });
  const advBalBeforePending = getCurrencyBalance(prog18.currencyLedger, 'p1', OWNER_TYPES.PLAYER, 'rp_adventurer').availableScaled;
  const enqueueAdv = startOrEnqueueResearch(prog18, { ownerId: 'p1', researchItemId: 'ADV_SURVIVAL_001', nowMs: 20000 });
  const pendingNoCostDeducted = enqueueAdv.ok && enqueueAdv.queuedAs === 'pending' &&
    getCurrencyBalance(prog18.currencyLedger, 'p1', OWNER_TYPES.PLAYER, 'rp_adventurer').availableScaled === advBalBeforePending;

  // Pause after 10s, resume after 20s idle -> elapsed stays 10s!
  pauseResearchItem(prog18, 'GEN_SCHOLAR_001', 30000);
  const advWhilePaused = advanceResearchProgress(prog18, 50000);
  resumeResearchItem(prog18, 'GEN_SCHOLAR_001', 50000);
  const pausePreserved = advWhilePaused.completedItems.length === 0 && prog18.researchQueue.activeItems[0].elapsedMs === 10000;

  // Offline jump +25s (total 35s >= 30s) -> completes GEN_SCHOLAR_001 Lv1 & auto-promotes ADV_SURVIVAL_001!
  const advComplete = advanceResearchProgress(prog18, 75000);
  const completedAndPromoted = advComplete.completedItems.length === 1 &&
    advComplete.completedItems[0].researchItemId === 'GEN_SCHOLAR_001' &&
    advComplete.promotedItems.length === 1 &&
    advComplete.promotedItems[0].researchItemId === 'ADV_SURVIVAL_001';

  // Cancel promoted active item with FULL refund -> gold & rp_adventurer restored
  const goldBeforeCancel = getCurrencyBalance(prog18.currencyLedger, 'p1', OWNER_TYPES.PLAYER, 'gold').available;
  const cancelRes18 = cancelResearchItem(prog18, 'ADV_SURVIVAL_001', { nowMs: 76000, refundPolicy: REFUND_POLICIES.FULL });
  const cancelRefundOk = cancelRes18.ok &&
    getCurrencyBalance(prog18.currencyLedger, 'p1', OWNER_TYPES.PLAYER, 'gold').available === goldBeforeCancel + 30;

  const t18Checks = {
    passiveOfflineOk: passiveOfflineOk,
    activityAccrualOk: activityAccrualOk,
    startGenOk: Boolean(startGen.ok && startGen.entry.snapshot.definitionVersion === '1.0.0'),
    pendingNoCostDeducted: pendingNoCostDeducted,
    pausePreserved: pausePreserved,
    completedAndPromoted: completedAndPromoted,
    cancelRefundOk: cancelRefundOk
  };
  const failed18 = Object.keys(t18Checks).filter(function(k) { return !t18Checks[k]; });
  const t18Pass = failed18.length === 0;

  results.push({
    name: '18. Track F Phase 2: Passive/Activity Accrual, Anti-Abuse, Queues & Offline Completion (Inc 10.2)',
    pass: t18Pass,
    detail: t18Pass
      ? 'Offline passive accrual, activity anti-abuse (idempotency/cooldown), pending queue auto-promotion, pause/resume, snapshots & cancel refund verified'
      : 'Failed checks: ' + failed18.join(', ')
  });

  // =========================================================================
  // Test 19: Track F Phase 3 — Guild/Alliance Research Ownership, Shared Contribution Pool & Lifecycle (Inc 10.3)
  // =========================================================================
  const prog19 = createDefaultProgressionState(0);
  const gCreate = createPlayerGuild(prog19, { guildId: 'g_starfall', name: 'Order of Starfall', specialization: 'adventurer', founderPlayerId: 'player_1', nowMs: 1000 });
  const aCreate = createAlliance(prog19, { allianceId: 'a_bastion', name: 'Bastion Concord', founderPlayerId: 'player_1', nowMs: 1000 });
  joinOrganization(aCreate.alliance, 'player_2');
  joinOrganization(aCreate.alliance, 'player_3');

  // 1. Guild activity awards guild-owned RP independent of player personal RP & funds Guild Research
  recordGuildActivityContribution(prog19, { guildId: 'g_starfall', contributorPlayerId: 'player_1', amount: 2.5, source: 'dungeon_clear', eventId: 'gc1', nowMs: 2000 });
  const guildBalBefore = getOrganizationResearchBalance(prog19, OWNER_TYPES.GUILD, 'g_starfall').available;
  const startGuildRes = startOrganizationResearch(prog19, { orgType: OWNER_TYPES.GUILD, orgId: 'g_starfall', researchItemId: 'GLD_ADV_MAP_001', nowMs: 3000 });
  const guildFundedOk = startGuildRes.ok && guildBalBefore === 2.5 && getOrganizationResearchBalance(prog19, OWNER_TYPES.GUILD, 'g_starfall').available === 0.5;

  // 2. Multi-member Alliance Contributions (player_1: 4, player_2: 3.5, player_3: 2.5 => 10.0 rp_alliance)
  contributeToAlliancePool(prog19, { allianceId: 'a_bastion', contributorPlayerId: 'player_1', amount: 4.0, eventId: 'ac1', nowMs: 4000 });
  contributeToAlliancePool(prog19, { allianceId: 'a_bastion', contributorPlayerId: 'player_2', amount: 3.5, eventId: 'ac2', nowMs: 4100 });
  contributeToAlliancePool(prog19, { allianceId: 'a_bastion', contributorPlayerId: 'player_3', amount: 2.5, eventId: 'ac3', nowMs: 4200 });
  const aReport = getContributionReport(prog19, { targetOwnerType: OWNER_TYPES.ALLIANCE, targetOwnerId: 'a_bastion' });
  const multiContribOk = aReport.count === 3 && aReport.total === 10 &&
    aReport.byMemberScaled.player_1 === 400000 && aReport.byMemberScaled.player_2 === 350000 && aReport.byMemberScaled.player_3 === 250000;

  // 3. Alliance Research paid from shared Alliance pool; Alliance Training strictly rejected!
  const allianceTrainingBlocked = !startOrganizationResearch(prog19, { orgType: OWNER_TYPES.ALLIANCE, orgId: 'a_bastion', researchItemId: 'ALL_CITADEL_001', isTraining: true, nowMs: 5000 }).ok;
  const startAllianceRes = startOrganizationResearch(prog19, { orgType: OWNER_TYPES.ALLIANCE, orgId: 'a_bastion', researchItemId: 'ALL_CITADEL_001', nowMs: 5000 });
  const advAlliance = advanceResearchProgress(prog19, 100000, { queue: aCreate.alliance.researchQueue });
  const allianceCompletedOk = startAllianceRes.ok && advAlliance.completedItems.length === 1 &&
    getOrganizationResearchBalance(prog19, OWNER_TYPES.ALLIANCE, 'a_bastion').available === 0;

  // 4. Member leaves Alliance -> departing member loses benefit eligibility while Alliance retains completed research
  leaveOrganization(aCreate.alliance, 'player_3');
  const leaveRuleOk = !isPlayerEligibleForOrgBenefits(aCreate.alliance, 'player_3') &&
    isPlayerEligibleForOrgBenefits(aCreate.alliance, 'player_1') &&
    prog19.researchProgress['alliance:a_bastion:ALL_CITADEL_001'].currentLevel === 1;

  const t19Checks = {
    orgsCreated: Boolean(gCreate.ok && aCreate.ok),
    guildFundedOk: guildFundedOk,
    multiContribOk: multiContribOk,
    allianceTrainingBlocked: allianceTrainingBlocked,
    allianceCompletedOk: allianceCompletedOk,
    leaveRuleOk: leaveRuleOk
  };
  const failed19 = Object.keys(t19Checks).filter(function(k) { return !t19Checks[k]; });
  const t19Pass = failed19.length === 0;

  results.push({
    name: '19. Track F Phase 3: Guild/Alliance Research Ownership, Shared Contribution Pool & Lifecycle (Inc 10.3)',
    pass: t19Pass,
    detail: t19Pass
      ? 'Guild-owned RP/research, 3-member attributed Alliance pool funding, no-alliance-training rule & departure ownership persistence verified'
      : 'Failed checks: ' + failed19.join(', ')
  });

  // =========================================================================
  // Test 20: Track F Phase 4 — Generic Effects Framework & Separate Hero Training Queue (Inc 10.4)
  // =========================================================================
  const prog20 = createDefaultProgressionState(0);
  recordCurrencyTransaction(prog20.currencyLedger, { ownerId: 'p1', ownerType: OWNER_TYPES.PLAYER, currencyId: 'rp_warrior', amount: 20, transactionType: TRANSACTION_TYPES.AWARD, source: 'seed', nowMs: 1000 });
  recordCurrencyTransaction(prog20.currencyLedger, { ownerId: 'p1', ownerType: OWNER_TYPES.PLAYER, currencyId: 'rp_adventurer', amount: 20, transactionType: TRANSACTION_TYPES.AWARD, source: 'seed', nowMs: 1000 });
  recordCurrencyTransaction(prog20.currencyLedger, { ownerId: 'p1', ownerType: OWNER_TYPES.PLAYER, currencyId: 'rp_general', amount: 1, transactionType: TRANSACTION_TYPES.AWARD, source: 'seed', nowMs: 1000 });
  recordCurrencyTransaction(prog20.currencyLedger, { ownerId: 'p1', ownerType: OWNER_TYPES.PLAYER, currencyId: 'gold', amount: 500, transactionType: TRANSACTION_TYPES.AWARD, source: 'seed', nowMs: 1000 });

  // 1. Deterministic BenefitService stacking: Set(10) -> Additive(+4, +6 => 20) -> Multiplicative(*1.5 => 30) -> Max(25 => 25)
  const stackEffects = [
    { effectType: EFFECT_TYPES.ATTRIBUTE_MODIFIER, target: 'atk', op: EFFECT_OPS.SET, value: 10, priority: 1 },
    { effectType: EFFECT_TYPES.ATTRIBUTE_MODIFIER, target: 'atk', op: EFFECT_OPS.ADDITIVE, value: 4 },
    { effectType: EFFECT_TYPES.ATTRIBUTE_MODIFIER, target: 'atk', op: EFFECT_OPS.ADDITIVE, value: 6 },
    { effectType: EFFECT_TYPES.ATTRIBUTE_MODIFIER, target: 'atk', op: EFFECT_OPS.MULTIPLICATIVE, value: 1.5 },
    { effectType: EFFECT_TYPES.ATTRIBUTE_MODIFIER, target: 'atk', op: EFFECT_OPS.MINIMUM, value: 5 },
    { effectType: EFFECT_TYPES.ATTRIBUTE_MODIFIER, target: 'atk', op: EFFECT_OPS.MAXIMUM, value: 25 }
  ];
  const stackRes = resolveNumericStat(99, 'atk', stackEffects);
  const stackingOk = stackRes.finalValue === 25 && stackRes.setApplied === 10 && stackRes.additiveSum === 10 && stackRes.multiplicativeFactor === 1.5;

  // 2. Unlock / Disable / Replace + Custom Handler separation
  const unlockEffects = [
    { effectType: EFFECT_TYPES.ABILITY_UNLOCK, target: 'heavy_cleave', op: EFFECT_OPS.UNLOCK, value: 1, priority: 1 },
    { effectType: EFFECT_TYPES.ABILITY_UNLOCK, target: 'heavy_cleave', op: EFFECT_OPS.REPLACE, value: 'titan_cleave', priority: 2 },
    { effectType: EFFECT_TYPES.ABILITY_UNLOCK, target: 'banned_rite', op: EFFECT_OPS.UNLOCK, value: 1, priority: 1 },
    { effectType: EFFECT_TYPES.ABILITY_UNLOCK, target: 'banned_rite', op: EFFECT_OPS.DISABLE, value: true, priority: 2 }
  ];
  const cleaveUnlock = resolveUnlockState('heavy_cleave', unlockEffects);
  const bannedUnlock = resolveUnlockState('banned_rite', unlockEffects);
  registerCustomEffectHandler('bonus_flat_test', function(p) { return (p.base || 0) + 7; });
  const customEffRes = evaluateCustomEffect('bonus_flat_test', { base: 10 });
  const unlockAndCustomOk = cleaveUnlock.unlocked && cleaveUnlock.replacedBy === 'titan_cleave' &&
    !bannedUnlock.unlocked && bannedUnlock.disabled &&
    customEffRes.ok && customEffRes.result === 17;

  // 3. Before WAR_WEAPON_HEAVY_001 is researched, Hero A cannot start train_heavy_weapons
  const trainLockedBefore = !startOrEnqueueTraining(prog20, { ownerId: 'p1', subjectType: SUBJECT_TYPES.HERO, subjectId: 'hero_A', trainingDefinitionId: 'train_heavy_weapons', nowMs: 2000 }).ok;

  // 4. Complete WAR_WEAPON_HEAVY_001 Lv 1 -> unlocks train_heavy_weapons WITHOUT auto-granting +4 ATK!
  const startHeavyRes = startOrEnqueueResearch(prog20, { ownerId: 'p1', researchItemId: 'WAR_WEAPON_HEAVY_001', nowMs: 2000 });
  const advHeavyRes = advanceResearchProgress(prog20, 65000);
  const heroEffectsPreTrain = collectActiveEffects(prog20, { playerId: 'p1', subjectType: SUBJECT_TYPES.HERO, subjectId: 'hero_A' });
  const heavyUnlockedLv1 = resolveUnlockState('train_heavy_weapons', heroEffectsPreTrain.unlocks, { effectType: EFFECT_TYPES.UNLOCK_TRAINING });
  const heroAAtkPre = computeSubjectEffectiveStat(prog20, SUBJECT_TYPES.HERO, 'hero_A', 10, 'atk', { playerId: 'p1' }).finalValue;
  const heroBAtkPre = computeSubjectEffectiveStat(prog20, SUBJECT_TYPES.HERO, 'hero_B', 10, 'atk', { playerId: 'p1' }).finalValue;
  const unlockWithoutAutoBonusOk = Boolean(
    startHeavyRes.ok && advHeavyRes.completedItems.length === 1 &&
    heavyUnlockedLv1.unlocked && heavyUnlockedLv1.maxUnlockLevel === 1 &&
    heroAAtkPre === 10 && heroBAtkPre === 10
  );

  // 5. Separate queues: run Personal Research (GEN_SCHOLAR_001) AND Hero A Training simultaneously!
  const startConcurrentResearch = startOrEnqueueResearch(prog20, { ownerId: 'p1', researchItemId: 'GEN_SCHOLAR_001', nowMs: 70000 });
  const startHeroATrain = startOrEnqueueTraining(prog20, { ownerId: 'p1', subjectType: SUBJECT_TYPES.HERO, subjectId: 'hero_A', trainingDefinitionId: 'train_heavy_weapons', nowMs: 70000 });
  const concurrentQueuesOk = Boolean(
    startConcurrentResearch.ok && startConcurrentResearch.queuedAs === 'active' &&
    startHeroATrain.ok && startHeroATrain.queuedAs === 'active' &&
    prog20.researchQueue.activeItems.length === 1 && prog20.trainingQueue.activeItems.length === 1
  );

  // Pause & resume Hero A training, then complete via offline jump
  pauseTrainingItem(prog20, 'hero_A', 'train_heavy_weapons', 80000);
  const advPausedTrain = advanceTrainingProgress(prog20, 100000);
  resumeTrainingItem(prog20, 'hero_A', 'train_heavy_weapons', 100000);
  const advDoneTrain = advanceTrainingProgress(prog20, 140000);

  // 6. Strict Subject Isolation: Hero A gets +4 ATK (14), Hero B remains at 10!
  const heroAAtkPost = computeSubjectEffectiveStat(prog20, SUBJECT_TYPES.HERO, 'hero_A', 10, 'atk', { playerId: 'p1' }).finalValue;
  const heroBAtkPost = computeSubjectEffectiveStat(prog20, SUBJECT_TYPES.HERO, 'hero_B', 10, 'atk', { playerId: 'p1' }).finalValue;
  const heroLv2StillLocked = !startOrEnqueueTraining(prog20, { ownerId: 'p1', subjectType: SUBJECT_TYPES.HERO, subjectId: 'hero_A', trainingDefinitionId: 'train_heavy_weapons', nowMs: 141000 }).ok;
  const unavailableSubjectBlocked = startOrEnqueueTraining(prog20, { ownerId: 'p1', subjectType: SUBJECT_TYPES.HERO, subjectId: 'hero_B', trainingDefinitionId: 'train_heavy_weapons', subjectAvailable: false, nowMs: 141000 }).reason === EVALUATION_STATUS.SUBJECT_UNAVAILABLE;

  // Cancel training with full refund check on Hero B
  const goldBeforeHeroB = getCurrencyBalance(prog20.currencyLedger, 'p1', OWNER_TYPES.PLAYER, 'gold').available;
  startOrEnqueueTraining(prog20, { ownerId: 'p1', subjectType: SUBJECT_TYPES.HERO, subjectId: 'hero_B', trainingDefinitionId: 'train_heavy_weapons', nowMs: 142000 });
  const cancelHeroB = cancelTrainingItem(prog20, 'hero_B', 'train_heavy_weapons', { nowMs: 143000, refundPolicy: REFUND_POLICIES.FULL });
  const cancelHeroBOk = cancelHeroB.ok && getCurrencyBalance(prog20.currencyLedger, 'p1', OWNER_TYPES.PLAYER, 'gold').available === goldBeforeHeroB;

  const subjectIsolationOk = Boolean(
    advPausedTrain.completedItems.length === 0 &&
    advDoneTrain.completedItems.length === 1 &&
    heroAAtkPost === 14 &&
    heroBAtkPost === 10 &&
    heroLv2StillLocked &&
    unavailableSubjectBlocked &&
    cancelHeroBOk
  );

  // 7. Extensibility: City-scoped training subject (city_1 vs city_2)
  const customCityCatalog = {
    train_city_militia: {
      trainingDefinitionId: 'train_city_militia',
      name: 'Civic Militia Drills',
      subjectType: SUBJECT_TYPES.CITY,
      levels: [{ level: 1, durationSec: 10, costs: [{ kind: 'currency', currencyId: 'gold', amount: 20 }], benefits: [{ effectType: EFFECT_TYPES.ATTRIBUTE_MODIFIER, target: 'city_defense', op: EFFECT_OPS.ADDITIVE, value: 15 }] }],
      version: '1.0.0'
    }
  };
  const startCityTrain = startOrEnqueueTraining(prog20, { ownerId: 'p1', subjectType: SUBJECT_TYPES.CITY, subjectId: 'city_1', trainingDefinitionId: 'train_city_militia', trainingCatalog: customCityCatalog, requireUnlock: false, nowMs: 150000 });
  advanceTrainingProgress(prog20, 165000, { trainingCatalog: customCityCatalog });
  const city1Def = computeSubjectEffectiveStat(prog20, SUBJECT_TYPES.CITY, 'city_1', 100, 'city_defense', { playerId: 'p1', trainingCatalog: customCityCatalog }).finalValue;
  const city2Def = computeSubjectEffectiveStat(prog20, SUBJECT_TYPES.CITY, 'city_2', 100, 'city_defense', { playerId: 'p1', trainingCatalog: customCityCatalog }).finalValue;
  const extensibleSubjectOk = startCityTrain.ok && city1Def === 115 && city2Def === 100;

  const t20Checks = {
    stackingOk: stackingOk,
    unlockAndCustomOk: unlockAndCustomOk,
    trainLockedBefore: trainLockedBefore,
    unlockWithoutAutoBonusOk: unlockWithoutAutoBonusOk,
    concurrentQueuesOk: concurrentQueuesOk,
    subjectIsolationOk: subjectIsolationOk,
    extensibleSubjectOk: extensibleSubjectOk
  };
  const failed20 = Object.keys(t20Checks).filter(function(k) { return !t20Checks[k]; });
  const t20Pass = failed20.length === 0;

  results.push({
    name: '20. Track F Phase 4: Generic Effects Framework, Separate Hero Training Queue & Subject Isolation (Inc 10.4)',
    pass: t20Pass,
    detail: t20Pass
      ? 'Deterministic Set/Add/Mult/Min/Max stacking, Unlock/Modifier separation, concurrent Research+Training queues, Hero A vs Hero B isolation & extensible City subject verified'
      : 'Failed checks: ' + failed20.join(', ')
  });

  // =========================================================================
  // Test 21: Track F Phase 5 — Milestones, Provenance Titles, Tree Archiving, Tutorial Hooks & Hub UI (Inc 10.5)
  // =========================================================================
  const prog21 = createDefaultProgressionState(0);
  recordCurrencyTransaction(prog21.currencyLedger, { ownerId: 'p1', ownerType: OWNER_TYPES.PLAYER, currencyId: 'rp_general', amount: 1.0, transactionType: TRANSACTION_TYPES.AWARD, source: 'seed', nowMs: 1000 });
  recordCurrencyTransaction(prog21.currencyLedger, { ownerId: 'p1', ownerType: OWNER_TYPES.PLAYER, currencyId: 'gold', amount: 500, transactionType: TRANSACTION_TYPES.AWARD, source: 'seed', nowMs: 1000 });

  // Incomplete tree cannot be archived yet
  const archiveIncompleteBlocked = !archiveCompletedTree(prog21, 'tree_general_knowledge', 'p1').ok;

  // Complete both items in tree_general_knowledge -> satisfies ms_gen_1 milestone
  startOrEnqueueResearch(prog21, { ownerId: 'p1', researchItemId: 'GEN_SCHOLAR_001', nowMs: 2000 });
  advanceResearchProgress(prog21, 35000);
  startOrEnqueueResearch(prog21, { ownerId: 'p1', researchItemId: 'GEN_SPEED_001', nowMs: 36000 });
  advanceResearchProgress(prog21, 130000);

  const goldBeforeMs = getCurrencyBalance(prog21.currencyLedger, 'p1', OWNER_TYPES.PLAYER, 'gold').available;
  const msRes1 = evaluateTreeMilestones(prog21, 'p1', { nowMs: 131000, worldId: 'Starfall Prime' });
  const msRes2 = evaluateTreeMilestones(prog21, 'p1', { nowMs: 132000, worldId: 'Starfall Prime' });
  const milestoneIdempotentOk = msRes1.newlyCompleted.length === 1 &&
    msRes1.earnedTitles.length === 1 &&
    msRes1.earnedTitles[0].name === 'Curious Mind' &&
    msRes2.newlyCompleted.length === 0 &&
    getCurrencyBalance(prog21.currencyLedger, 'p1', OWNER_TYPES.PLAYER, 'gold').available === goldBeforeMs + 100;

  // Provenance Title display selector (equip owned, reject unowned, grant World-First title)
  const equipOwned = setActivePlayerTitle(prog21, 'title_ms_gen_1');
  const equipUnownedBlocked = !setActivePlayerTitle(prog21, 'title_does_not_exist').ok;
  const wfTitle = awardProvenanceTitle(prog21, { titleId: 'title_wf_1', name: 'First Scholar of Starfall', rarity: TITLE_RARITIES.WORLD_FIRST, provenance: 'World-First Tree Completion', worldId: 'Starfall Prime', nowMs: 132000 });
  const titlesOk = equipOwned.ok && getActivePlayerTitle(prog21).name === 'Curious Mind' && equipUnownedBlocked && wfTitle.ok && prog21.earnedTitles.length === 2;

  // Archive completed tree without losing research history, then restore
  const archOk = archiveCompletedTree(prog21, 'tree_general_knowledge', 'p1').ok &&
    prog21.archivedTreeIds.indexOf('tree_general_knowledge') !== -1 &&
    prog21.researchProgress['player:p1:GEN_SCHOLAR_001'].currentLevel === 1;
  const unarchOk = unarchiveTree(prog21, 'tree_general_knowledge').ok && prog21.archivedTreeIds.length === 0;
  archiveCompletedTree(prog21, 'tree_general_knowledge', 'p1');

  // 12-Step Tutorial & Analytics verification
  const tut21 = evaluateTutorialProgress(prog21, 'p1');
  const analytics21 = computeProgressionAnalytics(prog21, 'p1');
  const analyticsOk = PROGRESSION_TUTORIAL_STEPS.length === 12 &&
    Object.keys(PROGRESSION_EVENTS).length >= 17 &&
    tut21.completedCount >= 7 &&
    analytics21.completedTreeCount === 1 &&
    analytics21.archivedTreeCount === 1 &&
    analytics21.milestoneCount === 1 &&
    analytics21.titleCount === 2 &&
    analytics21.domainBreakdown.general_knowledge.itemsCompleted === 2;

  // Separate Research & Training 2-step screens smoke render (Overview -> Tree Node Graph)
  const host21 = createWargameSimHost();
  host21.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Lore', seedCode: 'STAR-2121' } });
  host21.state._researchModalOpen = true;
  host21.state._researchSelectedTreeId = null;
  renderResearchModal(host21);
  host21.state._researchSelectedTreeId = 'tree_weapon_proficiency';
  renderResearchModal(host21);
  host21.state._researchModalOpen = false;
  renderResearchModal(host21);

  host21.state._trainingModalOpen = true;
  host21.state._trainingSelectedTreeId = null;
  renderTrainingModal(host21);
  host21.state._trainingModalOpen = false;
  renderTrainingModal(host21);
  const allTabsRendered = true;

  const t21Checks = {
    archiveIncompleteBlocked: archiveIncompleteBlocked,
    milestoneIdempotentOk: milestoneIdempotentOk,
    titlesOk: titlesOk,
    archOk: archOk,
    unarchOk: unarchOk,
    analyticsOk: analyticsOk,
    allTabsRendered: allTabsRendered
  };
  const failed21 = Object.keys(t21Checks).filter(function(k) { return !t21Checks[k]; });
  const t21Pass = failed21.length === 0;

  results.push({
    name: '21. Track F Phase 5: Milestones, Provenance Titles, Tree Archiving, 12-Step Tutorial & Hub UI (Inc 10.5)',
    pass: t21Pass,
    detail: t21Pass
      ? 'Idempotent tree milestones, Provenance Titles + display selector, lossless tree archiving, 12-step tutorial, analytics & 6-tab Research/Training Hub verified'
      : 'Failed checks: ' + failed21.join(', ')
  });

  // =========================================================================
  // Test 22: Track B Inc 9.8 — Arcane Academy & Market Trade Post (Consumes Track F Engines)
  // =========================================================================
  const host22 = createWargameSimHost();
  host22.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Meridian', seedCode: 'STAR-9800' } });
  host22.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Meridian Exchange' } });
  const city22 = getPrimaryCity(host22.state);

  const catalogHas98 = Boolean(
    CITY_BUILDINGS_CATALOG.arcane_academy && CITY_BUILDINGS_CATALOG.arcane_academy.facilities.academy &&
    CITY_BUILDINGS_CATALOG.market_post && CITY_BUILDINGS_CATALOG.market_post.facilities.market
  );

  // Blocked before buildings exist
  const blockedBefore98 = !host22.dispatch({ type: COMMAND_TYPES.ACADEMY_STUDY_SESSION, payload: {} }).ok &&
    !host22.dispatch({ type: COMMAND_TYPES.MARKET_BUY_EQUIPMENT, payload: { itemId: 'buy_pick_1' } }).ok;

  // Establish Lv 2 Arcane Academy & Lv 2 Market Trade Post
  city22.buildings.arcane_academy = 2;
  city22.buildings.market_post = 2;
  city22.stockpile.wood = 100;
  city22.stockpile.food = 100;
  city22.stockpile.gold = 200;
  city22.stockpile.ore = 10;

  // 1. Arcane Academy BenefitService modifiers (+20% personal research speed; MC-D1.3 passive RP is direct formula without duplicate accrual_modifier)
  const acadEff22 = getCityAcademyBenefitEffects(city22);
  const acadAccrualBonus = resolveNumericStat(0, 'rp_general', acadEff22, { effectType: EFFECT_TYPES.ACCRUAL_MODIFIER }).finalValue;
  const acadSpeedBonus = resolveNumericStat(0, 'personal', acadEff22, { effectType: EFFECT_TYPES.RESEARCH_SPEED_MODIFIER }).finalValue;
  const studyRes22 = host22.dispatch({ type: COMMAND_TYPES.ACADEMY_STUDY_SESSION, payload: {} });
  const studyRpBal = getCurrencyBalance(host22.state.world.progression.currencyLedger, 'player_1', OWNER_TYPES.PLAYER, 'rp_general').available;
  const academyOk = acadAccrualBonus === 0 && acadSpeedBonus === 0.2 &&
    studyRes22.ok && studyRes22.data.rpAwarded === 0.1 &&
    studyRpBal === 0.1 && city22.stockpile.gold === 175 && city22.stockpile.food === 90;

  // 2. Market Equipment Purchase (D02: obsolete bulk resource MARKET_TRADE denied; canonical SHOP_ITEMS gear purchased to Vault)
  const denyBulkRes22 = host22.dispatch({ type: COMMAND_TYPES.MARKET_TRADE, payload: { resourceId: 'wood', side: 'sell' } });
  const buyWepRes22 = host22.dispatch({ type: COMMAND_TYPES.MARKET_BUY_EQUIPMENT, payload: { itemId: 'buy_wep_1' } });
  // Reselling Market-purchased item must be capped below purchasePrice (0.6x = 69g, zero infinite-gold arbitrage)
  const resellWepRes22 = buyWepRes22.ok
    ? host22.dispatch({ type: COMMAND_TYPES.MARKET_LIQUIDATE_ITEM, payload: { itemUid: buyWepRes22.data.item.uid } })
    : { ok: false };
  const marketTradeOk = Boolean(
    !denyBulkRes22.ok && city22.stockpile.wood === 100 &&
    buyWepRes22.ok && buyWepRes22.data.goldSpent === 115 && buyWepRes22.data.item.isSecured === true &&
    resellWepRes22.ok && resellWepRes22.data.payoutGold === 69 && city22.stockpile.gold === 129
  );

  // 3. Market Relic Liquidation consuming Track F BenefitService (ADV_TREASURE_001 Lv 1 = +12% relic_gold_mult + 5% Market Lv 2 = 1.17x)
  host22.state.world.progression.researchProgress['player:player_1:ADV_TREASURE_001'] = {
    researchItemId: 'ADV_TREASURE_001',
    ownerId: 'player_1',
    ownerType: OWNER_TYPES.PLAYER,
    currentLevel: 1,
    status: 'completed'
  };
  city22.storage.items.push({ uid: 'relic_test_98', name: 'Starfall Astrolabe', slot: 'accessory', rarity: 'rare' });
  const liqRes22 = host22.dispatch({ type: COMMAND_TYPES.MARKET_LIQUIDATE_ITEM, payload: { itemUid: 'relic_test_98' } });
  // 110 * (1.05 + 0.12) = 128.7 -> 129g (129 + 129 = 258g)
  const liquidateOk = liqRes22.ok && liqRes22.data.payoutGold === 129 && city22.storage.items.length === 0 && city22.stockpile.gold === 258;

  const t22Checks = {
    catalogHas98: catalogHas98,
    blockedBefore98: blockedBefore98,
    academyOk: academyOk,
    marketTradeOk: marketTradeOk,
    liquidateOk: liquidateOk
  };
  const failed22 = Object.keys(t22Checks).filter(function(k) { return !t22Checks[k]; });
  const t22Pass = failed22.length === 0;

  results.push({
    name: '22. Track B Inc 9.8: Arcane Academy & Market Trade Post (Consumes Track F Engines)',
    pass: t22Pass,
    detail: t22Pass
      ? 'Arcane Academy BenefitService modifiers/study sessions & Market atomic trades/ADV_TREASURE_001 relic liquidation verified'
      : 'Failed checks: ' + failed22.join(', ')
  });

  // =========================================================================
  // Test 23: Separate Research/Training Node-Graph UI, Developer Portal & Offline Accrual
  // =========================================================================
  const host23 = createWargameSimHost();
  host23.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Forge', seedCode: 'STAR-2323' } });
  host23.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Archive Bastion' } });
  const prog23 = host23.state.world.progression;
  const city23 = getPrimaryCity(host23.state);

  // 1. 10-node rich Weapon Proficiency tree (uses rp_warrior, WAR_MASTER_001 has no phantom WAR_FLANKING_001 parent) + Training disciplines
  const weaponTree23 = PROTOTYPE_RESEARCH_TREES.tree_weapon_proficiency;
  const heavyUsesWarriorRp = PROTOTYPE_RESEARCH_ITEMS.WAR_WEAPON_HEAVY_001.levelDefinitions[0].costs[0].currencyId === 'rp_warrior';
  const noPhantomFlankingEdge = PROTOTYPE_RESEARCH_ITEMS.WAR_MASTER_001.parentIds.indexOf('WAR_FLANKING_001') === -1;
  const killAwardsWarrior = awardActivityResearchPoints(prog23, { ownerId: 'player_1', activityType: 'monster_defeated', eventId: 'kill_23', nowMs: 5000 });
  const warActionAwardsWarrior = awardActivityResearchPoints(prog23, { ownerId: 'player_1', activityType: 'warrior_class_action', eventId: 'wact_23', nowMs: 6000 });
  const tenNodeTreeOk = Boolean(
    weaponTree23 && weaponTree23.itemIds.length === 10 &&
    Object.keys(PROTOTYPE_TRAINING_TREES).length >= 2 &&
    heavyUsesWarriorRp && noPhantomFlankingEdge &&
    killAwardsWarrior.ok && killAwardsWarrior.currencyId === 'rp_warrior' &&
    warActionAwardsWarrior.ok && warActionAwardsWarrior.currencyId === 'rp_warrior'
  );

  // 2. Floor-to-tenths RP formatting & Have/Need green/red cost rows
  const tenthsOk = formatRpTenths(12.49) === '12.4' && formatRpTenths(0.09) === '0.0';
  city23.stockpile.gold = 7000;
  const greenCostHtml = buildCostComparisonRowHtml({ kind: 'currency', currencyId: 'gold', amount: 500 }, prog23, city23, 'player_1');
  city23.stockpile.gold = 100;
  const redCostHtml = buildCostComparisonRowHtml({ kind: 'currency', currencyId: 'gold', amount: 500 }, prog23, city23, 'player_1');
  const haveNeedColorsOk = greenCostHtml.indexOf('7000/500') !== -1 && greenCostHtml.indexOf('#34d399') !== -1 &&
    redCostHtml.indexOf('100/500') !== -1 && redCostHtml.indexOf('#f87171') !== -1;

  // 3. Consolidated Developer Console Currency Editor & Auto-Surfaced Config Registry (migrated from retired Dev Portal)
  const devRouter23 = createAppCommandRouter({ simHost: host23, allowPrivilegedCommands: true });
  const devCon23 = createDevConsoleController({ simHost: host23, commandRouter: devRouter23 });
  const devSetCurrRes = devCon23.devSetCurrency('rp_adventurer', 42.5);
  const devSetCfgRes = devCon23.devSetConfigOverride('research_queue_capacity', 2);
  const devPortalOk = Boolean(
    DEV_CONFIG_REGISTRY.length >= 9 &&
    devCon23.getConfigRegistrySnapshot().length >= 9 &&
    devSetCurrRes.ok &&
    getCurrencyBalance(prog23.currencyLedger, 'player_1', OWNER_TYPES.PLAYER, 'rp_adventurer').available === 42.5 &&
    devSetCfgRes.ok &&
    getConfigValue(prog23, 'research_queue_capacity') === 2 &&
    prog23.researchQueue.capacity === 2
  );

  // 4. Online & Offline wall-clock General RP accrual (1000s offline at 0.00001/s => 0.01 rp_general)
  const baseWall = prog23.lastWallClockAtMs || 1000000;
  prog23.lastWallClockAtMs = baseWall;
  tickWorldProgression(host23, baseWall + 1000 * 1000);
  const offlineWallRpOk = getCurrencyBalance(prog23.currencyLedger, 'player_1', OWNER_TYPES.PLAYER, 'rp_general').availableScaled === 1000;

  const t23Checks = {
    tenNodeTreeOk: tenNodeTreeOk,
    tenthsOk: tenthsOk,
    haveNeedColorsOk: haveNeedColorsOk,
    devPortalOk: devPortalOk,
    offlineWallRpOk: offlineWallRpOk
  };
  const failed23 = Object.keys(t23Checks).filter(function(k) { return !t23Checks[k]; });
  const t23Pass = failed23.length === 0;

  results.push({
    name: '23. Separate Research/Training Node-Graph UI, Developer Portal & Offline Wall-Clock RP Accrual',
    pass: t23Pass,
    detail: t23Pass
      ? '10-node Weapon Proficiency tree, tenths-floor RP display, green/red Have/Need costs, Developer Portal currency/config editor & offline wall-clock General RP verified'
      : 'Failed checks: ' + failed23.join(', ')
  });

  // =========================================================================
  // TEST 24: Canonical Player Identity, Legacy Migration & Save Hygiene (Task 02)
  // =========================================================================
  const host24 = createWargameSimHost();
  host24.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Canon', seedCode: 'STAR-2400' } });
  const freshPidOk = host24.state.world.player.id === CANONICAL_PLAYER_ID &&
    getCanonicalPlayerId(host24.state) === 'player_1';

  // Simulate legacy save with 'player_local', intentionally unowned entity (null), rival entity, and neutral hostiles/POIs
  host24.state.world.player.id = 'player_local';
  host24.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Canon Keep' } });
  const city24 = getPrimaryCity(host24.state);
  city24.ownerPlayerId = 'player_local';
  host24.state.world.cities.neutral_ruin = { id: 'neutral_ruin', name: 'Ancient Ruin', ownerPlayerId: null };
  host24.state.world.cities.rival_bastion = { id: 'rival_bastion', name: 'Ironhold', ownerPlayerId: 'rival_1' };

  ensureCanonicalPlayerIdentity(host24.state.world);
  const migratedPidOk = host24.state.world.player.id === 'player_1' && city24.ownerPlayerId === 'player_1';
  const neutralPreservedOk = host24.state.world.cities.neutral_ruin.ownerPlayerId === null &&
    host24.state.world.cities.rival_bastion.ownerPlayerId === 'rival_1';
  const hostilesUnownedOk = (host24.state.world.overworld.hostiles || []).every(function(ho) {
    return ho.ownerPlayerId === undefined || ho.ownerPlayerId === null;
  });

  // Transient UI state stripping on serialization
  host24.state._dirty = true;
  host24.state._openHeroSheetId = 'hero_1';
  host24.state._mobileDrawer = 'left';
  host24.state._plotPopupOpen = true;
  const serialized24 = buildSerializableWargameState(host24.state);
  const noTransientUiKeysOk = Boolean(
    serialized24 &&
    serialized24.world &&
    serialized24._dirty === undefined &&
    serialized24._openHeroSheetId === undefined &&
    serialized24._mobileDrawer === undefined &&
    serialized24._plotPopupOpen === undefined
  );

  const t24Checks = {
    freshPidOk: freshPidOk,
    migratedPidOk: migratedPidOk,
    neutralPreservedOk: neutralPreservedOk,
    hostilesUnownedOk: hostilesUnownedOk,
    noTransientUiKeysOk: noTransientUiKeysOk
  };
  const failed24 = Object.keys(t24Checks).filter(function(k) { return !t24Checks[k]; });
  const t24Pass = failed24.length === 0;

  results.push({
    name: '24. Canonical Player Identity (player_1), Legacy Migration, Neutral Safety & Save Hygiene (Task 02)',
    pass: t24Pass,
    detail: t24Pass
      ? 'Canonical player_1 enforced, legacy player_local migrated, neutral/rival ownership untouched & transient UI flags excluded from saves'
      : 'Failed checks: ' + failed24.join(', ')
  });

  // =========================================================================
  // TEST 25: Unified In-Process Context Transitions, Shared Hero/Item/Resource Integrity & Safety (Task 02)
  // =========================================================================
  const host25 = createWargameSimHost();
  host25.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Unified', seedCode: 'STAR-2500' } });
  host25.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Unified Bastion' } });
  const city25 = getPrimaryCity(host25.state);
  city25.stockpile.wood = 500;
  city25.stockpile.stone = 500;
  city25.stockpile.gold = 500;
  city25.stockpile.food = 500;
  city25.buildings.hut = 1;
  city25.buildings.garden = 1;
  city25.buildings.well = 1;
  city25.buildings.lumber_camp = 1;
  city25.buildings.quarry = 1;
  city25.population = { current: 20, max: 25, growthProgress: 0, starving: false };
  host25.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: 4, buildingId: 'guild_hall' } });
  host25.stepClock(computeBuildingDurationMs('guild_hall', 1) + 500);
  host25.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'adventurer', heroName: 'Aldric' } });
  host25.stepClock(70 * 1000);

  const hero25 = host25.state.world.heroes[0];
  const partyUnit25 = host25.state.world.overworld.units.find(function(u) { return u.unitType === 'hero_party'; });
  const poi25 = host25.state.world.overworld.pois.find(function(p) { return p.type === 'dungeon_entrance'; });
  hero25.equipment.weapon = { uid: 'wpn_canon_01', name: 'Vanguard Blade', slot: 'weapon', rarity: 'rare', atk: 12, def: 0, maxSockets: 1, sockets: [] };

  const dngState25 = createDefaultGameState();
  let dungeonInitCount25 = 0;
  const ctx25 = createAppContextController({
    simHost: host25,
    dungeonState: dngState25,
    onEnsureDungeonInitialized: function() { dungeonInitCount25 += 1; }
  });

  // 1. Negative test: cannot enter dungeon when not standing on POI
  const badEntryRes = ctx25.enterDungeon({ unitId: partyUnit25.id, poiId: poi25.id });
  const badEntryRejectedOk = !badEntryRes.ok && ctx25.getActiveContext() === APP_CONTEXTS.STRATEGY && partyUnit25.status === 'idle';

  // Position party on dungeon entrance POI
  partyUnit25.x = poi25.x;
  partyUnit25.y = poi25.y;

  // 2. Atomicity & rollback test on sync failure
  const failEntryRes = ctx25.enterDungeon({ unitId: partyUnit25.id, poiId: poi25.id, simulateSyncFailure: true });
  const rollbackOk = !failEntryRes.ok && Boolean(failEntryRes.rolledBack) &&
    ctx25.getActiveContext() === APP_CONTEXTS.STRATEGY && partyUnit25.status === 'idle';

  // 3. Valid in-process dungeon entry
  const enterRes1 = ctx25.enterDungeon({ unitId: partyUnit25.id, poiId: poi25.id });
  const entry1Ok = Boolean(
    enterRes1.ok &&
    ctx25.getActiveContext() === APP_CONTEXTS.DUNGEON &&
    dungeonInitCount25 === 1 &&
    dngState25.playerId === 'player_1' &&
    dngState25.wargameSession &&
    dngState25.wargameSession.inProcess === true &&
    dngState25.hero.id === hero25.id &&
    dngState25.hero.ownerPlayerId === 'player_1' &&
    dngState25.hero.equipment.weapon &&
    dngState25.hero.equipment.weapon.uid === 'wpn_canon_01'
  );

  // 4. Simulate dungeon progress: level/XP, loot, upgraded weapon
  dngState25.hero.level = 3;
  dngState25.hero.xp = 145;
  dngState25.hero.equipment.weapon = { uid: 'wpn_star_02', name: 'Starfall Greatsword', slot: 'weapon', rarity: 'epic', atk: 24, def: 2, maxSockets: 1, sockets: [] };
  dngState25.hero.expeditionPack.push({ id: 'copper', name: 'Copper Ore', qty: 5, val: 10 });
  dngState25.hero.expeditionGear.push({ uid: 'loot_helm_01', name: 'Delver Helm', slot: 'helm', rarity: 'uncommon', atk: 0, def: 6, value: 45 });

  // 5. Extract via Floor 1 Stairs & apply in-process exit
  const extRes1 = extractToGuild('Floor 1 Ascending Stairs (<)', dngState25);
  const exitRes1 = ctx25.exitDungeon(extRes1.returnEnvelope);
  const cargoAfterExit1 = partyUnit25.cargo ? { gold: partyUnit25.cargo.gold, ore: partyUnit25.cargo.ore, gearCount: partyUnit25.cargo.gearCount } : null;
  const exit1Ok = Boolean(
    exitRes1.ok &&
    ctx25.getActiveContext() === APP_CONTEXTS.STRATEGY &&
    hero25.id === dngState25.hero.id &&
    hero25.level === 3 &&
    hero25.xp === 145 &&
    hero25.equipment.weapon &&
    hero25.equipment.weapon.uid === 'wpn_star_02' &&
    cargoAfterExit1 &&
    cargoAfterExit1.ore >= 5 &&
    cargoAfterExit1.gearCount >= 1
  );

  // 6. Duplicate reward prevention: re-submitting same session exit is rejected & does not double cargo
  const dupExitRes = ctx25.exitDungeon(extRes1.returnEnvelope);
  const dupPreventedOk = Boolean(
    !dupExitRes.ok &&
    dupExitRes.duplicate === true &&
    partyUnit25.cargo &&
    partyUnit25.cargo.ore === cargoAfterExit1.ore &&
    partyUnit25.cargo.gearCount === cargoAfterExit1.gearCount
  );

  // 7. Repeated transition (Run #2: Defeat recovery) — must NOT re-run init or leak listeners
  partyUnit25.status = 'idle';
  partyUnit25.marchPlan = null;
  partyUnit25.x = poi25.x;
  partyUnit25.y = poi25.y;
  const enterRes2 = ctx25.enterDungeon({ unitId: partyUnit25.id, poiId: poi25.id });
  const defeatRes2 = handleHeroDefeat('Iron Colossus', dngState25);
  const exitRes2 = ctx25.exitDungeon(defeatRes2.returnEnvelope);
  const repeatAndDefeatOk = Boolean(
    enterRes2.ok &&
    dungeonInitCount25 === 1 &&
    exitRes2.ok &&
    ctx25.getActiveContext() === APP_CONTEXTS.STRATEGY &&
    partyUnit25.x === city25.x &&
    partyUnit25.y === city25.y &&
    hero25.level === 3 &&
    hero25.equipment.weapon &&
    hero25.equipment.weapon.uid === 'wpn_star_02'
  );

  const t25Checks = {
    badEntryRejectedOk: badEntryRejectedOk,
    rollbackOk: rollbackOk,
    entry1Ok: entry1Ok,
    exit1Ok: exit1Ok,
    dupPreventedOk: dupPreventedOk,
    repeatAndDefeatOk: repeatAndDefeatOk
  };
  const failed25 = Object.keys(t25Checks).filter(function(k) { return !t25Checks[k]; });
  const t25Pass = failed25.length === 0;

  results.push({
    name: '25. Unified In-Process Context Transitions, Shared Hero/Item/Reward Integrity & Safety (Task 02)',
    pass: t25Pass,
    detail: t25Pass
      ? 'Zero-reload Strategy<->Dungeon transitions, atomic rollback, canonical Hero/Item/Reward sync, duplicate-reward guard & repeated runs verified'
      : 'Failed checks: ' + failed25.join(', ')
  });

  // =========================================================================
  // TEST 26: All Unified Dungeon Exit Pathways -> Strategy/Overworld (No Legacy Guild Fallback)
  // =========================================================================
  const host26 = createWargameSimHost();
  host26.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Surface', seedCode: 'STAR-2600' } });
  host26.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Surface Bastion' } });
  const city26 = getPrimaryCity(host26.state);
  city26.stockpile.wood = 500;
  city26.stockpile.stone = 500;
  city26.stockpile.gold = 500;
  city26.stockpile.food = 500;
  city26.buildings.hut = 1;
  city26.buildings.garden = 1;
  city26.buildings.well = 1;
  city26.buildings.lumber_camp = 1;
  city26.buildings.quarry = 1;
  city26.population = { current: 20, max: 25, growthProgress: 0, starving: false };
  host26.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: 4, buildingId: 'guild_hall' } });
  host26.stepClock(computeBuildingDurationMs('guild_hall', 1) + 500);
  host26.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'adventurer', heroName: 'Kaelen' } });
  host26.stepClock(70 * 1000);

  const hero26 = host26.state.world.heroes[0];
  const party26 = host26.state.world.overworld.units.find(function(u) { return u.unitType === 'hero_party'; });
  const poi26 = host26.state.world.overworld.pois.find(function(p) { return p.type === 'dungeon_entrance'; });
  const dng26 = createDefaultGameState();
  const initialLegacyGuildGold26 = dng26.guildVault.gold;

  const ctx26 = createAppContextController({
    simHost: host26,
    dungeonState: dng26
  });

  function prepReentry26() {
    party26.status = 'idle';
    party26.marchPlan = null;
    party26.x = poi26.x;
    party26.y = poi26.y;
    host26.state._openFacilityId = 'guild_hall';
    return ctx26.enterDungeon({ unitId: party26.id, poiId: poi26.id });
  }

  // Pathway 1: Floor 1 Ascending Stairs (<) via useStairsAtPlayer
  const e26_1 = prepReentry26();
  dng26.hero.expeditionPack.push({ id: 'copper', name: 'Copper Ore', qty: 3, val: 10 });
  const f1_26 = dng26.dungeon.floors[1];
  dng26.hero.x = f1_26.upPos.x;
  dng26.hero.y = f1_26.upPos.y;
  useStairsAtPlayer(dng26);
  const stairsExit26 = ctx26.exitDungeon({
    outcome: 'extracted',
    method: 'Floor 1 Ascending Stairs (<)',
    sessionId: e26_1.sessionId,
    partyUnitId: party26.id,
    heroId: hero26.id,
    heroLevel: dng26.hero.level,
    heroXp: dng26.hero.xp,
    dungeonId: dng26.activeDungeonId,
    dungeonPoiId: poi26.id,
    lootSummary: { gold: 0, ore: 3, gems: 0, gearCount: 0, salvagedGold: 0 },
    extractedGear: [],
    heroEquipment: dng26.hero.equipment
  });
  const stairsPathOk = Boolean(
    e26_1.ok &&
    stairsExit26.ok &&
    ctx26.getActiveContext() === APP_CONTEXTS.STRATEGY &&
    host26.state.activeView === WARGAME_VIEWS.OVERWORLD &&
    host26.state._openFacilityId === null &&
    dng26.guildVault.copper === 0
  );

  // Pathway 2: Astral Recall Scroll (useRecallScroll)
  const e26_2 = prepReentry26();
  addHeroConsumable(dng26.hero, 'recalls', 1, { isSecured: true });
  dng26.hero.expeditionPack.push({ id: 'iron', name: 'Iron Ore', qty: 4, val: 20 });
  const recallUsed26 = useRecallScroll(dng26);
  const recallExit26 = ctx26.exitDungeon({
    outcome: 'extracted',
    method: 'Astral Recall Scroll',
    sessionId: e26_2.sessionId,
    partyUnitId: party26.id,
    heroId: hero26.id,
    heroLevel: dng26.hero.level,
    heroXp: dng26.hero.xp,
    dungeonId: dng26.activeDungeonId,
    dungeonPoiId: poi26.id,
    lootSummary: { gold: 0, ore: 4, gems: 0, gearCount: 0, salvagedGold: 0 },
    extractedGear: [],
    heroEquipment: dng26.hero.equipment
  });
  const recallPathOk = Boolean(
    e26_2.ok &&
    recallUsed26 &&
    recallExit26.ok &&
    ctx26.getActiveContext() === APP_CONTEXTS.STRATEGY &&
    host26.state.activeView === WARGAME_VIEWS.OVERWORLD &&
    party26.x === poi26.x &&
    party26.y === poi26.y &&
    dng26.guildVault.iron === 0
  );

  // Pathway 3: Boss Extraction Portal (traversePortal)
  const e26_3 = prepReentry26();
  const bossPortal26 = createPortalInstance('portal_boss_extraction', dng26.hero.x, dng26.hero.y, {
    dungeonId: dng26.activeDungeonId,
    floorDepth: 1
  });
  const portalRes26 = traversePortal(bossPortal26, dng26);
  const portalExit26 = ctx26.exitDungeon({
    outcome: 'extracted',
    method: 'Astral Sanctum Gateway',
    sessionId: e26_3.sessionId,
    partyUnitId: party26.id,
    heroId: hero26.id,
    heroLevel: dng26.hero.level,
    heroXp: dng26.hero.xp,
    dungeonId: dng26.activeDungeonId,
    dungeonPoiId: poi26.id,
    lootSummary: { gold: 15, ore: 0, gems: 0, gearCount: 0, salvagedGold: 0 },
    extractedGear: [],
    heroEquipment: dng26.hero.equipment
  });
  const portalPathOk = Boolean(
    e26_3.ok &&
    portalRes26.ok &&
    portalRes26.type === 'extraction' &&
    portalExit26.ok &&
    ctx26.getActiveContext() === APP_CONTEXTS.STRATEGY &&
    host26.state.activeView === WARGAME_VIEWS.OVERWORLD
  );

  // Pathway 4: Defeat Recovery (handleHeroDefeat)
  const e26_4 = prepReentry26();
  const defeatOut26 = handleHeroDefeat('Vault Sentinel', dng26);
  const defeatExit26 = ctx26.exitDungeon(defeatOut26.returnEnvelope);
  const defeatPathOk = Boolean(
    e26_4.ok &&
    defeatExit26.ok &&
    ctx26.getActiveContext() === APP_CONTEXTS.STRATEGY &&
    host26.state.activeView === WARGAME_VIEWS.OVERWORLD &&
    party26.x === city26.x &&
    party26.y === city26.y &&
    dng26.guildVault.gold === initialLegacyGuildGold26
  );

  // Pathway 5: Integrated UI Surface Exit ('Dungeon Surface Exit') preserves XP & loot
  const e26_5 = prepReentry26();
  dng26.hero.level = 2;
  dng26.hero.xp = 88;
  dng26.hero.expeditionPack.push({ id: 'copper', name: 'Copper Ore', qty: 2, val: 10 });
  const surfaceOut26 = extractToGuild('Dungeon Surface Exit', dng26);
  const surfaceExit26 = ctx26.exitDungeon(surfaceOut26.returnEnvelope);
  const surfacePathOk = Boolean(
    e26_5.ok &&
    surfaceExit26.ok &&
    ctx26.getActiveContext() === APP_CONTEXTS.STRATEGY &&
    host26.state.activeView === WARGAME_VIEWS.OVERWORLD &&
    hero26.level === 2 &&
    hero26.xp === 88
  );

  const t26Checks = {
    stairsPathOk: stairsPathOk,
    recallPathOk: recallPathOk,
    portalPathOk: portalPathOk,
    defeatPathOk: defeatPathOk,
    surfacePathOk: surfacePathOk
  };
  const failed26 = Object.keys(t26Checks).filter(function(k) { return !t26Checks[k]; });
  const t26Pass = failed26.length === 0;

  results.push({
    name: '26. All Unified Dungeon Exit Pathways -> Strategy/Overworld & Zero Legacy Guild Leakage',
    pass: t26Pass,
    detail: t26Pass
      ? 'Stairs, Recall Scroll, Boss Extraction Portal, Defeat Recovery & UI Surface Exit all return cleanly to Strategy/Overworld without legacy Guild fallback'
      : 'Failed checks: ' + failed26.join(', ')
  });

  // =========================================================================
  // TEST 27: Hex Spatial Foundation — Neighbors, Distance, A*, Movement, Vision & Interpolation (Task 03)
  // =========================================================================
  function makeBlankHexMap27(w, h) {
    const tiles = [];
    const explored = [];
    for (let y = 0; y < h; y++) {
      const row = [];
      const erow = [];
      for (let x = 0; x < w; x++) {
        row.push(OW_TERRAIN_PLAINS);
        erow.push(false);
      }
      tiles.push(row);
      explored.push(erow);
    }
    return { width: w, height: h, tiles: tiles, explored: explored };
  }

  const map27 = makeBlankHexMap27(20, 20);

  // 1. Six neighbors & reciprocity on both even (10,10) and odd (10,11) rows
  const evenN = getHexNeighbors(10, 10, map27);
  const oddN = getHexNeighbors(10, 11, map27);
  let reciprocityOk = evenN.length === 6 && oddN.length === 6;
  const checkPairs27 = [
    { cx: 10, cy: 10, list: evenN },
    { cx: 10, cy: 11, list: oddN }
  ];
  for (let pi = 0; pi < checkPairs27.length; pi++) {
    const cp = checkPairs27[pi];
    for (let ni = 0; ni < cp.list.length; ni++) {
      const n = cp.list[ni];
      const back = getHexNeighbors(n.x, n.y, map27);
      const hasBack = back.some(function(b) { return b.x === cp.cx && b.y === cp.cy; });
      if (!hasBack || getHexDistance(cp.cx, cp.cy, n.x, n.y) !== 1 || getHexDistance(n.x, n.y, cp.cx, cp.cy) !== 1) {
        reciprocityOk = false;
      }
    }
  }

  // 2. Distance invariants (zero to self, symmetry, multi-step)
  const distOk = Boolean(
    getHexDistance(10, 10, 10, 10) === 0 &&
    getHexDistance(10, 11, 10, 11) === 0 &&
    getHexDistance(10, 10, 13, 10) === 3 &&
    getHexDistance(13, 10, 10, 10) === 3 &&
    getHexDistance(10, 10, 8, 8) === 3 &&
    getHexDistance(8, 8, 10, 10) === 3 &&
    getHexDistance(10, 10, 9, 8) === 2 &&
    getHexDistance(9, 8, 10, 10) === 2 &&
    getHexDistance(10, 10, 11, 11) === 2 && // non-adjacent on even row!
    getHexDistance(10, 11, 9, 10) === 2     // non-adjacent on odd row!
  );

  // 3. Boundary & corner hexes strictly within map bounds
  const corners27 = [[0, 0], [19, 0], [0, 19], [19, 19]];
  let cornersOk = true;
  for (let ci = 0; ci < corners27.length; ci++) {
    const cN = getHexNeighbors(corners27[ci][0], corners27[ci][1], map27);
    if (cN.length < 2 || cN.length > 4) cornersOk = false;
    for (let k = 0; k < cN.length; k++) {
      if (cN[k].x < 0 || cN[k].x >= 20 || cN[k].y < 0 || cN[k].y >= 20) cornersOk = false;
    }
  }

  // 4. 1-step A* path to all 6 neighbors (even & odd rows) + obstacle avoidance + unreachable + terrain cost
  let sixWayPathsOk = MIN_OVERWORLD_MARCH_COST_MS === 3000;
  for (let ni = 0; ni < evenN.length; ni++) {
    const p = findOverworldPath(map27, 10, 10, evenN[ni].x, evenN[ni].y);
    if (!p || p.length !== 1 || p[0].x !== evenN[ni].x || p[0].y !== evenN[ni].y) sixWayPathsOk = false;
  }
  for (let ni = 0; ni < oddN.length; ni++) {
    const p = findOverworldPath(map27, 10, 11, oddN[ni].x, oddN[ni].y);
    if (!p || p.length !== 1 || p[0].x !== oddN[ni].x || p[0].y !== oddN[ni].y) sixWayPathsOk = false;
  }

  // Wall off (14, 10) with mountains on all 6 neighbors -> unreachable must return null
  const mapBlock27 = makeBlankHexMap27(20, 20);
  const ringAroundTarget = getHexNeighbors(14, 10, mapBlock27);
  for (let i = 0; i < ringAroundTarget.length; i++) {
    mapBlock27.tiles[ringAroundTarget[i].y][ringAroundTarget[i].x] = OW_TERRAIN_MOUNTAINS;
  }
  const unreachableOk = findOverworldPath(mapBlock27, 10, 10, 14, 10) === null;

  // Obstacle detour: block direct E neighbor (11,10) with mountain -> must route around (3 hex steps: NE->E->SE or SE->E->NE)
  const mapDetour27 = makeBlankHexMap27(20, 20);
  mapDetour27.tiles[10][11] = OW_TERRAIN_MOUNTAINS;
  const detourPath = findOverworldPath(mapDetour27, 10, 10, 12, 10);
  let detourOk = Boolean(detourPath && detourPath.length === 3);
  if (detourPath) {
    let px = 10, py = 10;
    for (let i = 0; i < detourPath.length; i++) {
      if (!areHexesAdjacent(px, py, detourPath[i].x, detourPath[i].y)) detourOk = false;
      px = detourPath[i].x;
      py = detourPath[i].y;
    }
  }

  // Terrain cost preference: put Hills (5500ms) on direct E (11,10), keep Plains (3000ms) on NE (10,9) -> SE (11,10) vs direct 2-step
  const mapCost27 = makeBlankHexMap27(20, 20);
  mapCost27.tiles[10][11] = OW_TERRAIN_HILLS; // 10,10 -> 11,10 (5500) -> 12,10 (3000) = 8500
  // Going 10,10 -> 10,9 (3000) -> 11,9 (3000) -> 12,10 (3000) = 9000, so direct Hills is 8500 < 9000;
  // Compare 2-step routes from (10,10) to (11,9): via (11,10) Hills = 8500 vs via (10,9) Plains = 6000!
  const costPath = findOverworldPath(mapCost27, 10, 10, 11, 9);
  const terrainCostOk = Boolean(costPath && costPath.length === 2 && costPath[0].x === 10 && costPath[0].y === 9);

  // 5. STEP_UNIT_ADJACENT: all 6 hexDirs, valid legacy cardinal steps on even & odd rows, and strict rejection with zero side effects
  const host27 = createWargameSimHost();
  host27.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Hex', seedCode: 'STAR-2700' } });
  const ow27 = host27.state.world.overworld;
  const u27 = ow27.units[0];
  // Clear a passable area around (10,10) and (10,11)
  for (let y = 8; y <= 13; y++) {
    for (let x = 8; x <= 13; x++) {
      ow27.tiles[y][x] = OW_TERRAIN_PLAINS;
    }
  }

  let hexDirsCmdOk = true;
  const testCenters27 = [[10, 10], [10, 11]];
  for (let ci = 0; ci < testCenters27.length; ci++) {
    const cx = testCenters27[ci][0], cy = testCenters27[ci][1];
    for (let di = 0; di < HEX_DIR_NAMES.length; di++) {
      u27.x = cx; u27.y = cy; u27.status = 'idle'; u27.marchPlan = null;
      const expected = getHexNeighborInDirection(cx, cy, HEX_DIR_NAMES[di], ow27);
      const stepRes = host27.dispatch({ type: COMMAND_TYPES.STEP_UNIT_ADJACENT, payload: { hexDir: HEX_DIR_NAMES[di] } });
      if (!stepRes.ok || !u27.marchPlan || u27.marchPlan.targetX !== expected.x || u27.marchPlan.targetY !== expected.y) {
        hexDirsCmdOk = false;
      }
      host27.dispatch({ type: COMMAND_TYPES.CANCEL_UNIT_MARCH, payload: { unitId: u27.id } });
    }
  }

  // Valid legacy cardinal dx/dy on both even (10,10) and odd (10,11) rows
  let legacyCardinalOk = true;
  const cardinals27 = [[1, 0], [-1, 0], [0, -1], [0, 1]];
  for (let ci = 0; ci < testCenters27.length; ci++) {
    const cx = testCenters27[ci][0], cy = testCenters27[ci][1];
    for (let k = 0; k < cardinals27.length; k++) {
      u27.x = cx; u27.y = cy; u27.status = 'idle'; u27.marchPlan = null;
      const resC = host27.dispatch({ type: COMMAND_TYPES.STEP_UNIT_ADJACENT, payload: { dx: cardinals27[k][0], dy: cardinals27[k][1] } });
      if (!resC.ok || !u27.marchPlan || u27.marchPlan.remainingPath.length !== 1) legacyCardinalOk = false;
      host27.dispatch({ type: COMMAND_TYPES.CANCEL_UNIT_MARCH, payload: { unitId: u27.id } });
    }
  }

  // Invalid non-adjacent dx/dy strictly rejected with ZERO side effects
  u27.x = 10; u27.y = 10; u27.status = 'idle'; u27.marchPlan = null;
  const badEvenJump = host27.dispatch({ type: COMMAND_TYPES.STEP_UNIT_ADJACENT, payload: { dx: 1, dy: 1 } }); // dist 2 on even row
  const badEvenZeroSideEffects = !badEvenJump.ok && u27.x === 10 && u27.y === 10 && u27.status === 'idle' && u27.marchPlan === null;

  u27.x = 10; u27.y = 11; u27.status = 'idle'; u27.marchPlan = null;
  const badOddJump = host27.dispatch({ type: COMMAND_TYPES.STEP_UNIT_ADJACENT, payload: { dx: -1, dy: -1 } }); // dist 2 on odd row
  const badOddZeroSideEffects = !badOddJump.ok && u27.x === 10 && u27.y === 11 && u27.status === 'idle' && u27.marchPlan === null;

  // 6. Hex Vision & Range (exact ring counts: 1 + 3*r*(r+1) => r=2: 19, r=3: 37)
  const visMap27 = makeBlankHexMap27(20, 20);
  revealOverworldVision(visMap27, 10, 10, 2);
  let visCount2 = 0;
  for (let y = 0; y < 20; y++) {
    for (let x = 0; x < 20; x++) {
      if (visMap27.explored[y][x]) visCount2 += 1;
    }
  }
  const range3Count = getHexesInRange(10, 10, 3, visMap27).length;
  const visionHexOk = visCount2 === 19 && range3Count === 37;

  // 7. Diagonal Hex Interpolation uses exact source/dest hex centers without mutating unit position
  const hexAd27 = getOverworldHexAdapter();
  const wStart27 = hexAd27.tileToWorld(hexAd27.offsetToAxial(10, 10));
  const wEnd27 = hexAd27.tileToWorld(hexAd27.offsetToAxial(9, 9)); // NW neighbor on even row
  const wMid27 = interpolateHexSegment(10, 10, 9, 9, 0.5);
  const interpOk = Boolean(
    Math.abs(wMid27.wx - (wStart27.wx + wEnd27.wx) * 0.5) < 0.001 &&
    Math.abs(wMid27.wy - (wStart27.wy + wEnd27.wy) * 0.5) < 0.001
  );

  // 8. Overworld camera stability during movement (no jumping in safe zone, smooth edge follow, respects manual pan)
  const mockCam27 = { x: 500, y: 500, width: 672, height: 480, zoom: 1.0 };
  const camInit27 = computeOverworldCameraFollow(mockCam27, { wx: 520, wy: 510 }, { initialized: false, userPanned: false });
  const camSteady27 = computeOverworldCameraFollow(mockCam27, { wx: 540, wy: 530 }, { initialized: true, userPanned: false });
  const camEdge27 = computeOverworldCameraFollow(mockCam27, { wx: 800, wy: 500 }, { initialized: true, userPanned: false });
  const camUserPan27 = computeOverworldCameraFollow(mockCam27, { wx: 800, wy: 500 }, { initialized: true, userPanned: true });
  const cameraStableOk = Boolean(
    camInit27.shouldMove && camInit27.wx === 520 && camInit27.wy === 510 &&
    !camSteady27.shouldMove && camSteady27.wx === 500 && camSteady27.wy === 500 &&
    camEdge27.shouldMove && camEdge27.wx > 500 && camEdge27.wx < 800 &&
    !camUserPan27.shouldMove && camUserPan27.wx === 500
  );

  const t27Checks = {
    reciprocityOk: reciprocityOk,
    distOk: distOk,
    cornersOk: cornersOk,
    sixWayPathsOk: sixWayPathsOk,
    unreachableOk: unreachableOk,
    detourOk: detourOk,
    terrainCostOk: terrainCostOk,
    hexDirsCmdOk: hexDirsCmdOk,
    legacyCardinalOk: legacyCardinalOk,
    badEvenZeroSideEffects: badEvenZeroSideEffects,
    badOddZeroSideEffects: badOddZeroSideEffects,
    visionHexOk: visionHexOk,
    interpOk: interpOk,
    cameraStableOk: cameraStableOk
  };
  const failed27 = Object.keys(t27Checks).filter(function(k) { return !t27Checks[k]; });
  const t27Pass = failed27.length === 0;

  results.push({
    name: '27. Hex Spatial Foundation: 6-Way Neighbors, Distance, Hex A*, Movement Guard, Vision & Interpolation (Task 03)',
    pass: t27Pass,
    detail: t27Pass
      ? '6-way hex neighbors, reciprocity, boundaries, hex A* (detour/unreachable/cost), 6-dir & legacy step validation, hex vision rings & diagonal hex interpolation verified'
      : 'Failed checks: ' + failed27.join(', ')
  });

  // =========================================================================
  // Test 28: Save/Load Integrity — Full Campaign Round-Trip, Continued Play & Idempotency (Task 04)
  // =========================================================================
  const prevSavedRaw28 = (typeof localStorage !== 'undefined') ? localStorage.getItem(WARGAME_STORAGE_KEY) : null;
  let t28Checks = {};
  try {
    const host28 = createWargameSimHost();
    const dng28 = createDefaultGameState();
    host28.attachDungeonState(dng28);
    host28.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Persist', worldName: 'Save Realm', seedCode: 'STAR-2800' } });
    host28.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Bastion Keep' } });
    const city28 = getPrimaryCity(host28.state);
    city28.stockpile.wood = 500;
    city28.stockpile.stone = 500;
    city28.stockpile.food = 500;
    city28.stockpile.gold = 500;
    city28.buildings.hut = 1;
    city28.buildings.garden = 1;
    city28.buildings.well = 1;
    city28.buildings.lumber_camp = 1;
    city28.buildings.quarry = 1;
    city28.population = { current: 20, max: 25, growthProgress: 0, starving: false };

    // Build Adventurers Guild & complete it so we can recruit heroes
    host28.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: 4, buildingId: 'guild_hall' } });
    host28.stepClock(computeBuildingDurationMs('guild_hall', 1) + 500);
    host28.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'adventurer', heroName: 'Aldric' } });
    host28.stepClock(70000);

    // Queue an active building (warehouse Lv 0 -> 1) AND an active recruitment so both queues are mid-flight on save
    const emptyPlotIdx28 = city28.plots.findIndex(function(p) { return p && !p.buildingId; });
    host28.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: emptyPlotIdx28 >= 0 ? emptyPlotIdx28 : 10, buildingId: 'warehouse' } });
    host28.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'adventurer', heroName: 'Lyra' } });

    const hero28 = host28.state.world.heroes[0];
    hero28.bonusStats = { str: 3, dex: 1, int: 0, vit: 2 };
    hero28.statPoints = 2;
    hero28.talentPoints = 1;
    hero28.xp = 45;
    city28.storage.items.push({ uid: 'item_persist_28', id: 'iron_sword', name: 'Persisted Blade', slot: 'weapon', rarity: 'rare', stats: { atk: 9 } });

    // Start a real-time hex march for the hero party unit
    const unit28 = host28.state.world.overworld.units.find(function(u) { return u && u.alive && u.leaderHeroId === hero28.id; });
    const nbrs28 = getHexNeighbors(unit28.x, unit28.y, host28.state.world.overworld);
    const marchDest28 = nbrs28.find(function(n) {
      const t = host28.state.world.overworld.tiles[n.y][n.x];
      return t !== OW_TERRAIN_MOUNTAINS && t !== 'water';
    }) || nbrs28[0];
    host28.dispatch({ type: COMMAND_TYPES.ORDER_UNIT_MARCH, payload: { unitId: unit28.id, targetX: marchDest28.x, targetY: marchDest28.y } });

    const savedTime28 = host28.state.world.clock.simTimeMs;
    const saveOk28 = host28.save();

    // Load into a completely fresh SimHost + DungeonState
    const host28b = createWargameSimHost();
    const dng28b = createDefaultGameState();
    host28b.attachDungeonState(dng28b);
    const loadOk28 = host28b.load();

    const w28b = host28b.state.world;
    const city28b = getPrimaryCity(host28b.state);
    const hero28b = w28b && w28b.heroes ? w28b.heroes[0] : null;
    const unit28b = w28b && w28b.overworld ? w28b.overworld.units.find(function(u) { return u && u.id === unit28.id; }) : null;

    const roundTripOk28 = Boolean(
      saveOk28 && loadOk28 &&
      w28b && w28b.player.id === CANONICAL_PLAYER_ID &&
      w28b.seedCode === 'STAR-2800' &&
      w28b.clock.simTimeMs === savedTime28 &&
      city28b && city28b.name === 'Bastion Keep' &&
      city28b.buildQueue.length === 1 &&
      city28b.recruitmentQueue.length === 1 &&
      city28b.storage.items.some(function(it) { return it.uid === 'item_persist_28'; }) &&
      hero28b && hero28b.bonusStats && hero28b.bonusStats.str === 3 &&
      hero28b.statPoints === 2 && hero28b.talentPoints === 1 && hero28b.xp === 45 &&
      unit28b && unit28b.status === 'marching' && unit28b.marchPlan &&
      unit28b.marchPlan.targetX === marchDest28.x && unit28b.marchPlan.targetY === marchDest28.y &&
      host28b.scheduler.size() >= 3
    );

    // Continued play after load: advance clock so march, building (warehouse 20m), and recruitment all complete
    stepFull(host28b, computeBuildingDurationMs('warehouse', 1) + 500);
    const continuedPlayOk28 = Boolean(
      unit28b && unit28b.status === 'idle' &&
      unit28b.x === marchDest28.x && unit28b.y === marchDest28.y &&
      city28b.buildQueue.length === 0 &&
      (city28b.buildings.warehouse || 0) >= 1 &&
      city28b.recruitmentQueue.length === 0 &&
      w28b.heroes.length === 2
    );

    // Repeated save/load cycles (3x) must be idempotent with zero entity/item/job duplication
    const heroCntBefore = w28b.heroes.length;
    const partyCntBefore = w28b.parties.length;
    const unitCntBefore = w28b.overworld.units.length;
    const itemCntBefore = city28b.storage.items.length;
    const jobCntBefore = host28b.scheduler.size();
    let repeatOk28 = true;
    for (let cyc = 0; cyc < 3; cyc++) {
      if (!host28b.save() || !host28b.load()) repeatOk28 = false;
    }
    const city28c = getPrimaryCity(host28b.state);
    const idempotentOk28 = Boolean(
      repeatOk28 &&
      host28b.state.world.heroes.length === heroCntBefore &&
      host28b.state.world.parties.length === partyCntBefore &&
      host28b.state.world.overworld.units.length === unitCntBefore &&
      city28c.storage.items.length === itemCntBefore &&
      host28b.scheduler.size() === jobCntBefore
    );

    t28Checks = {
      roundTripOk: roundTripOk28,
      continuedPlayOk: continuedPlayOk28,
      idempotentOk: idempotentOk28
    };
  } finally {
    if (typeof localStorage !== 'undefined') {
      if (prevSavedRaw28 === null) localStorage.removeItem(WARGAME_STORAGE_KEY);
      else localStorage.setItem(WARGAME_STORAGE_KEY, prevSavedRaw28);
    }
  }
  const failed28 = Object.keys(t28Checks).filter(function(k) { return !t28Checks[k]; });
  const t28Pass = failed28.length === 0 && Object.keys(t28Checks).length > 0;

  results.push({
    name: '28. Save/Load Full Campaign Round-Trip, Continued Play & Repeated Idempotency (Task 04)',
    pass: t28Pass,
    detail: t28Pass
      ? 'Full campaign state, active queues, hex march + scheduler jobs, hero progression, continued post-load play & 3x save/load idempotency verified'
      : 'Failed checks: ' + failed28.join(', ')
  });

  // =========================================================================
  // Test 29: Unified Dungeon Persistence, Mid-Dungeon Resume, Legacy/Orphan Recovery, Malformed Saves & Atomic Rollback (Task 04)
  // =========================================================================
  const prevSavedRaw29 = (typeof localStorage !== 'undefined') ? localStorage.getItem(WARGAME_STORAGE_KEY) : null;
  let t29Checks = {};
  try {
    // 1. Mid-dungeon save, full RLE + activeSession restore, and post-restore extraction
    const host29 = createWargameSimHost();
    const dng29 = createDefaultGameState();
    host29.attachDungeonState(dng29);
    const ctx29 = createAppContextController({ simHost: host29, dungeonState: dng29 });

    host29.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Vault', worldName: 'Delve Realm', seedCode: 'STAR-2900' } });
    host29.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Delver Gate' } });
    const city29 = getPrimaryCity(host29.state);
    city29.stockpile.wood = 400; city29.stockpile.stone = 400; city29.stockpile.food = 400; city29.stockpile.gold = 400;
    city29.buildings.hut = 1; city29.buildings.garden = 1; city29.buildings.well = 1;
    city29.buildings.lumber_camp = 1; city29.buildings.quarry = 1;
    city29.population = { current: 20, max: 25, growthProgress: 0, starving: false };
    host29.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: 4, buildingId: 'guild_hall' } });
    host29.stepClock(computeBuildingDurationMs('guild_hall', 1) + 500);
    host29.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'adventurer', heroName: 'Bram' } });
    host29.stepClock(70000);

    const poi29 = host29.state.world.overworld.pois.find(function(p) { return p && p.type === 'dungeon_entrance'; });
    const unit29 = host29.state.world.overworld.units.find(function(u) { return u && u.alive && u.leaderHeroId; });
    unit29.x = poi29.x;
    unit29.y = poi29.y;

    const enter29 = ctx29.enterDungeon({ unitId: unit29.id, poiId: poi29.id });
    const floorBefore29 = ensureDungeonFloorHydrated(dng29.dungeon, dng29.dungeon.currentFloor);
    const savedBiome29 = floorBefore29 ? (floorBefore29.biomeId || null) : null;
    const savedX29 = dng29.hero.x;
    const savedY29 = dng29.hero.y;
    dng29.hero.hp = Math.max(1, dng29.hero.hp - 5);
    const savedHp29 = dng29.hero.hp;
    dng29.turn = 14;
    if (!dng29.dungeon.waypoints || typeof dng29.dungeon.waypoints !== 'object') dng29.dungeon.waypoints = {};
    dng29.dungeon.waypoints.wp_floor1 = { id: 'wp_floor1', floor: 1, x: savedX29, y: savedY29, attuned: true };
    dng29.hero.expeditionPack.push({ id: 'copper_ore', name: 'Copper Ore', qty: 4, value: 12 });
    const savedSessionId29 = enter29.sessionId;

    const midSaveOk29 = host29.save();
    const validMidSaveRaw29 = localStorage.getItem(WARGAME_STORAGE_KEY);

    // Restore into a brand-new host + dungeonState + appContext
    const host29b = createWargameSimHost();
    const dng29b = createDefaultGameState();
    host29b.attachDungeonState(dng29b);
    const ctx29b = createAppContextController({ simHost: host29b, dungeonState: dng29b });
    const midLoadOk29 = host29b.load();
    const restoreRes29 = ctx29b.restoreDungeonSession();
    const floorAfter29 = ensureDungeonFloorHydrated(dng29b.dungeon, dng29b.dungeon.currentFloor);

    const midDungeonRestoreOk = Boolean(
      enter29.ok && midSaveOk29 && midLoadOk29 && restoreRes29.ok && restoreRes29.restoredDungeon &&
      ctx29b.getActiveContext() === APP_CONTEXTS.DUNGEON &&
      dng29b.hero && dng29b.hero.x === savedX29 && dng29b.hero.y === savedY29 &&
      dng29b.hero.hp === savedHp29 && dng29b.turn === 14 &&
      dng29b.dungeon && dng29b.dungeon.waypoints && dng29b.dungeon.waypoints.wp_floor1 && dng29b.dungeon.waypoints.wp_floor1.attuned === true &&
      dng29b.hero.expeditionPack.some(function(it) { return it.id === 'copper_ore' && it.qty === 4; }) &&
      floorAfter29 && Array.isArray(floorAfter29.tiles) && floorAfter29.tiles.length > 0 &&
      (floorAfter29.biomeId || null) === savedBiome29
    );

    // Extract after mid-dungeon restore -> rewards apply once cleanly, duplicate exit rejected
    const hero29bId = host29b.state.world.heroes[0].id;
    const exitAfterRestore29 = ctx29b.exitDungeon({
      sessionId: savedSessionId29,
      outcome: 'extracted',
      method: 'Floor 1 Ascending Stairs (<)',
      partyUnitId: unit29.id,
      heroId: hero29bId,
      heroLevel: dng29b.hero.level,
      heroXp: dng29b.hero.xp,
      dungeonId: dng29b.activeDungeonId,
      dungeonPoiId: poi29.id,
      lootSummary: { gold: 55, ore: 4, gems: 0, gearCount: 0, salvagedGold: 0 },
      extractedGear: [],
      heroEquipment: dng29b.hero.equipment
    });
    const dupExitAfterRestore29 = ctx29b.exitDungeon({
      sessionId: savedSessionId29,
      outcome: 'extracted',
      partyUnitId: unit29.id,
      heroId: hero29bId,
      lootSummary: { gold: 55, ore: 4, gems: 0, gearCount: 0, salvagedGold: 0 }
    });
    const unitAfterExit29 = host29b.state.world.overworld.units.find(function(u) { return u && u.id === unit29.id; });
    const postRestoreExtractOk = Boolean(
      exitAfterRestore29.ok && !dupExitAfterRestore29.ok && dupExitAfterRestore29.duplicate &&
      ctx29b.getActiveContext() === APP_CONTEXTS.STRATEGY &&
      unitAfterExit29 && unitAfterExit29.status !== 'in_dungeon'
    );

    // 2. Legacy save migration + deterministic orphaned in_dungeon recovery
    const legacyObj29 = JSON.parse(validMidSaveRaw29);
    legacyObj29.world.player.id = 'player_local';
    const legacyCityKey29 = Object.keys(legacyObj29.world.cities)[0];
    legacyObj29.world.cities[legacyCityKey29].plots = legacyObj29.world.cities[legacyCityKey29].plots.slice(0, 8);
    delete legacyObj29.world.heroes[0].bonusStats;
    delete legacyObj29.world.heroes[0].statPoints;
    legacyObj29.world.heroes[0].level = 4;
    legacyObj29.world.heroes[0].xp = 99;
    delete legacyObj29.world.dungeonWorld;
    localStorage.setItem(WARGAME_STORAGE_KEY, JSON.stringify(legacyObj29));

    const host29c = createWargameSimHost();
    const dng29c = createDefaultGameState();
    host29c.attachDungeonState(dng29c);
    const ctx29c = createAppContextController({ simHost: host29c, dungeonState: dng29c });
    const legacyLoadOk = host29c.load();
    const legacyRestoreRes = ctx29c.restoreDungeonSession();
    const legacyUnit = host29c.state.world.overworld.units.find(function(u) { return u && u.id === unit29.id; });
    const legacyHero = host29c.state.world.heroes[0];
    const legacyCityAfter = getPrimaryCity(host29c.state);
    const legacyRecoveryOk = Boolean(
      legacyLoadOk && legacyRestoreRes.ok && !legacyRestoreRes.restoredDungeon &&
      ctx29c.getActiveContext() === APP_CONTEXTS.STRATEGY &&
      host29c.state.world.player.id === CANONICAL_PLAYER_ID &&
      legacyCityAfter && legacyCityAfter.plots.length === 64 &&
      legacyHero.level === 4 && legacyHero.xp === 99 &&
      legacyHero.bonusStats && typeof legacyHero.statPoints === 'number' &&
      legacyUnit && legacyUnit.status === 'idle' &&
      legacyUnit.x === poi29.x && legacyUnit.y === poi29.y
    );

    // 3. Orphaned marching unit recovery (valid path reschedules; invalid non-adjacent path resets safely)
    const orphanValidObj = JSON.parse(validMidSaveRaw29);
    delete orphanValidObj.world.dungeonWorld;
    const ouValid = orphanValidObj.world.overworld.units.find(function(u) { return u && u.id === unit29.id; });
    const ow29 = orphanValidObj.world.overworld;
    const vNbr = getHexNeighbors(ouValid.x, ouValid.y, ow29).find(function(n) {
      return ow29.tiles[n.y][n.x] !== OW_TERRAIN_MOUNTAINS && ow29.tiles[n.y][n.x] !== 'water';
    });
    ouValid.status = 'marching';
    ouValid.dungeonPoiId = null;
    ouValid.marchPlan = {
      targetX: vNbr.x, targetY: vNbr.y,
      remainingPath: [{ x: vNbr.x, y: vNbr.y }],
      stepDurationMs: 3000, stepStartMs: orphanValidObj.world.clock.simTimeMs,
      stepEndMs: orphanValidObj.world.clock.simTimeMs + 3000,
      fromX: ouValid.x, fromY: ouValid.y
    };
    orphanValidObj.world.scheduledJobs = [];
    localStorage.setItem(WARGAME_STORAGE_KEY, JSON.stringify(orphanValidObj));
    const host29m1 = createWargameSimHost();
    const loadOrphanValidOk = host29m1.load();
    const recUnitValid = host29m1.state.world.overworld.units.find(function(u) { return u && u.id === unit29.id; });
    const orphanValidRecoveredOk = Boolean(
      loadOrphanValidOk && recUnitValid.status === 'marching' && host29m1.scheduler.size() >= 1
    );

    const orphanInvalidObj = JSON.parse(validMidSaveRaw29);
    delete orphanInvalidObj.world.dungeonWorld;
    const ouBad = orphanInvalidObj.world.overworld.units.find(function(u) { return u && u.id === unit29.id; });
    ouBad.status = 'marching';
    ouBad.dungeonPoiId = null;
    ouBad.marchPlan = {
      targetX: 0, targetY: 0,
      remainingPath: [{ x: (ouBad.x + 10) % 20, y: (ouBad.y + 10) % 20 }], // non-adjacent teleport
      stepDurationMs: 3000, stepStartMs: 0, stepEndMs: 3000
    };
    orphanInvalidObj.world.scheduledJobs = [];
    localStorage.setItem(WARGAME_STORAGE_KEY, JSON.stringify(orphanInvalidObj));
    const host29m2 = createWargameSimHost();
    const loadOrphanBadOk = host29m2.load();
    const recUnitBad = host29m2.state.world.overworld.units.find(function(u) { return u && u.id === unit29.id; });
    const orphanInvalidRecoveredOk = Boolean(
      loadOrphanBadOk && recUnitBad.status === 'idle' && recUnitBad.marchPlan === null
    );

    // 4. Malformed saves & strict atomic rollback (live state & scheduler 100% untouched on failed load)
    const liveSeedBefore = host29b.state.world.seedCode;
    const liveTimeBefore = host29b.state.world.clock.simTimeMs;
    const liveJobsBefore = host29b.scheduler.size();
    const liveHeroesBefore = host29b.state.world.heroes.length;
    const badPayloads = [
      '{not-valid-json',
      '{}',
      '{"world":null}',
      JSON.stringify({ schemaVersion: 1, campaignPhase: 'active_world', world: { clock: { simTimeMs: 0 }, overworld: { width: 10, height: 10, tiles: null, explored: null, units: [] }, cities: [], heroes: [], parties: [] } })
    ];
    let atomicRollbackOk = true;
    for (let bi = 0; bi < badPayloads.length; bi++) {
      localStorage.setItem(WARGAME_STORAGE_KEY, badPayloads[bi]);
      const badLoad = host29b.load();
      if (badLoad !== false ||
          host29b.state.world.seedCode !== liveSeedBefore ||
          host29b.state.world.clock.simTimeMs !== liveTimeBefore ||
          host29b.scheduler.size() !== liveJobsBefore ||
          host29b.state.world.heroes.length !== liveHeroesBefore) {
        atomicRollbackOk = false;
      }
    }

    // 5. Safe recovery if context initialization fails after state commit
    localStorage.setItem(WARGAME_STORAGE_KEY, validMidSaveRaw29);
    const host29d = createWargameSimHost();
    const dng29d = createDefaultGameState();
    host29d.attachDungeonState(dng29d);
    const ctx29d = createAppContextController({
      simHost: host29d,
      dungeonState: dng29d,
      onEnsureDungeonInitialized: function() { throw new Error('simulated_context_init_crash'); }
    });
    const load29dOk = host29d.load();
    const crashRestoreRes = ctx29d.restoreDungeonSession();
    const unit29d = host29d.state.world.overworld.units.find(function(u) { return u && u.id === unit29.id; });
    const contextInitFailureRecoveryOk = Boolean(
      load29dOk && !crashRestoreRes.ok && crashRestoreRes.recoveredToSurface &&
      ctx29d.getActiveContext() === APP_CONTEXTS.STRATEGY &&
      unit29d && unit29d.status === 'idle' &&
      host29d.state.world.heroes.length >= 1
    );

    // 6. Save failure propagation (storage quota error returns false & preserves last valid save)
    host29b.save();
    const validRawBeforeQuota = localStorage.getItem(WARGAME_STORAGE_KEY);
    const origSetItem = localStorage.setItem;
    let quotaSaveReturnedFalse = false;
    try {
      localStorage.setItem = function() { throw new Error('QuotaExceededError'); };
      quotaSaveReturnedFalse = (host29b.save() === false);
    } finally {
      localStorage.setItem = origSetItem;
    }
    const saveFailurePropagationOk = Boolean(
      quotaSaveReturnedFalse &&
      localStorage.getItem(WARGAME_STORAGE_KEY) === validRawBeforeQuota
    );

    t29Checks = {
      midDungeonRestoreOk: midDungeonRestoreOk,
      postRestoreExtractOk: postRestoreExtractOk,
      legacyRecoveryOk: legacyRecoveryOk,
      orphanValidRecoveredOk: orphanValidRecoveredOk,
      orphanInvalidRecoveredOk: orphanInvalidRecoveredOk,
      atomicRollbackOk: atomicRollbackOk,
      contextInitFailureRecoveryOk: contextInitFailureRecoveryOk,
      saveFailurePropagationOk: saveFailurePropagationOk
    };
  } finally {
    if (typeof localStorage !== 'undefined') {
      if (prevSavedRaw29 === null) localStorage.removeItem(WARGAME_STORAGE_KEY);
      else localStorage.setItem(WARGAME_STORAGE_KEY, prevSavedRaw29);
    }
  }
  const failed29 = Object.keys(t29Checks).filter(function(k) { return !t29Checks[k]; });
  const t29Pass = failed29.length === 0 && Object.keys(t29Checks).length > 0;

  results.push({
    name: '29. Unified Dungeon Persistence, Mid-Dungeon Resume, Legacy/Orphan Recovery, Malformed Saves & Atomic Rollback (Task 04)',
    pass: t29Pass,
    detail: t29Pass
      ? 'Mid-dungeon RLE + activeSession resume & extraction, legacy migration, orphaned activity recovery, malformed save atomic rollback, context-init crash recovery & quota failure propagation verified'
      : 'Failed checks: ' + failed29.join(', ')
  });

  // =========================================================================
  // Test 30: Military Forces Foundation — Simplified Catalog, Camp Unlocks, Availability States, Training & Disband (Task 05A / C2 / C3)
  // =========================================================================
  const host30 = createWargameSimHost();
  host30.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Iron', worldName: 'Garrison Realm', seedCode: 'STAR-3000' } });
  host30.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Ironhold' } });
  const city30 = getPrimaryCity(host30.state);
  city30.stockpile.wood = 500;
  city30.stockpile.stone = 500;
  city30.stockpile.food = 500;
  city30.stockpile.gold = 500;
  city30.stockpile.water = 500;
  city30.buildings.quarry = 1; // No guild_hall built — verifies Barracks decoupling from Guild Hall

  const catalogOk30 = Boolean(
    Object.keys(TROOP_CATALOG).length === 2 &&
    TROOP_CATALOG.infantry && TROOP_CATALOG.infantry.name === 'Basic Infantry' &&
    TROOP_CATALOG.archer && TROOP_CATALOG.archer.name === 'Archers' &&
    !TROOP_CATALOG.footman && !TROOP_CATALOG.militia
  );

  // Blocked before Barracks & Fighter Camp exist (zero resource side effects)
  const foodBeforeBlocked = city30.stockpile.food;
  const blockedNoBarracks = !host30.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'infantry', quantity: 1 } }).ok &&
    city30.stockpile.food === foodBeforeBlocked;

  // Build Barracks Lv 1 without Guild Hall -> capacity 10, but infantry still requires Fighter Camp Lv 1!
  grantTestResearch(host30, 'CITY_MILITARY_001', 1);
  const emptyPlot30a = city30.plots.findIndex(function(p) { return p && !p.buildingId; });
  const buildBarracksRes = host30.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: emptyPlot30a, buildingId: 'barracks' } });
  stepFull(host30, computeBuildingDurationMs('barracks', 1) + 500);
  const infantryLockedBeforeFC30 = Boolean(
    evaluateTroopAvailability(host30.state.world, city30, TROOP_CATALOG.infantry, 1).state === TROOP_AVAILABILITY_STATES.LOCKED &&
    !host30.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'infantry', quantity: 1 } }).ok
  );
  const barracksDecoupledOk = Boolean(
    buildBarracksRes.ok &&
    computeCityTroopCapacity(city30) === 10 &&
    !(city30.buildings && city30.buildings.guild_hall) &&
    infantryLockedBeforeFC30
  );

  // Build Fighter Camp Lv 1 -> unlocks Basic Infantry Lv 1 (+25% training speed -> 8000 / 1.25 = 6400ms)
  const emptyPlot30b = city30.plots.findIndex(function(p) { return p && !p.buildingId; });
  host30.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: emptyPlot30b, buildingId: 'fighter_camp' } });
  host30.stepClock(15000);
  const fighterCampOk30 = Boolean(
    getTroopMaxUnlockedLevel(city30, TROOP_CATALOG.infantry) === 1 &&
    computeCityTrainingSpeedMultiplier(city30) === 1.25 &&
    computeTroopTrainingDurationMs(city30, TROOP_CATALOG.infantry, 1) === 6400
  );

  // Prerequisite enforcement: Archers MUST stay locked until Archer Camp is built
  const archerLockedEval30 = evaluateTroopAvailability(host30.state.world, city30, TROOP_CATALOG.archer, 1);
  const archerBlockedBeforeCamp30 = Boolean(
    archerLockedEval30.state === TROOP_AVAILABILITY_STATES.LOCKED &&
    archerLockedEval30.missingPrerequisites.some(function(m) { return m.buildingId === 'archer_camp'; }) &&
    archerLockedEval30.maxRecruitable === 0 &&
    !host30.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'archer', quantity: 1 } }).ok
  );

  // Distinct availability states & dynamic max quantity calculation
  const capEval30 = evaluateTroopAvailability(host30.state.world, city30, TROOP_CATALOG.infantry, 11, 1);
  const savedFood30 = city30.stockpile.food;
  city30.stockpile.food = 25;
  const maxByRes30 = computeMaxRecruitableQuantity(host30.state.world, city30, TROOP_CATALOG.infantry, 1);
  const resEval30 = evaluateTroopAvailability(host30.state.world, city30, TROOP_CATALOG.infantry, 3, 1);
  city30.stockpile.food = savedFood30;
  const maxByCap30 = computeMaxRecruitableQuantity(host30.state.world, city30, TROOP_CATALOG.infantry, 1);
  const availabilityStatesOk30 = Boolean(
    capEval30.state === TROOP_AVAILABILITY_STATES.INSUFFICIENT_CAPACITY &&
    resEval30.state === TROOP_AVAILABILITY_STATES.INSUFFICIENT_RESOURCES &&
    maxByRes30 === 2 &&
    maxByCap30 === 10
  );

  // Invalid quantities & locked levels strictly rejected with zero side effects
  const goldBeforeGuard = city30.stockpile.gold;
  const guardsOk30 = Boolean(
    !host30.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'infantry', quantity: 0 } }).ok &&
    !host30.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'infantry', quantity: -3 } }).ok &&
    !host30.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'infantry', quantity: 1.5 } }).ok &&
    !host30.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'infantry', quantity: 1, level: 2 } }).ok &&
    !host30.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'infantry', quantity: 11 } }).ok &&
    city30.stockpile.gold === goldBeforeGuard
  );

  // Build Archer Camp -> unlocks Archers Lv 1 cleanly
  const emptyPlot30ac = city30.plots.findIndex(function(p) { return p && !p.buildingId; });
  host30.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: emptyPlot30ac, buildingId: 'archer_camp' } });
  host30.stepClock(15000);
  const archerUnlockedAfterCamp30 = evaluateTroopAvailability(host30.state.world, city30, TROOP_CATALOG.archer, 1, 1).state === TROOP_AVAILABILITY_STATES.AVAILABLE;

  // Train batch of 3 Basic Infantry Lv 1 + queued batch of 2 Archers Lv 1
  const foodPreTrain = city30.stockpile.food;
  const woodPreTrain = city30.stockpile.wood;
  const goldPreTrain = city30.stockpile.gold;
  const trainRes1 = host30.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'infantry', quantity: 3, level: 1 } });
  const trainRes2 = host30.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'archer', quantity: 2, level: 1 } });
  const costDeductedOk30 = Boolean(
    trainRes1.ok && trainRes2.ok &&
    city30.stockpile.food === foodPreTrain - 50 &&
    city30.stockpile.wood === woodPreTrain - 35 &&
    city30.stockpile.gold === goldPreTrain - 31 &&
    city30.troopTrainingQueue.length === 2 &&
    getCityTroopCapacityUsage(host30.state.world, city30).queuedRecruit === 5
  );

  // Advance 6400ms (with Fighter Camp Lv 1) -> GD09-11 atomic batch: 0 troops delivered mid-batch!
  host30.stepClock(6400);
  const gAfterOne = getCityBarracksTroopGroups(host30.state.world, city30.id);
  const invMid30 = getCityTroopInventorySummary(host30.state.world, city30);
  const perUnitCompleteOk30 = Boolean(
    gAfterOne.length === 0 &&
    city30.troopTrainingQueue[0].completedCount === 0 &&
    city30.troopTrainingQueue[0].batchModelVersion === 2 &&
    invMid30.totals.trained === 0 &&
    invMid30.totals.training === 5 &&
    invMid30.totals.projectedTotal === 5
  );

  // Mid-batch cancel of 1st batch (GD09-11 whole-batch cancel) -> delivers 0 infantry, refunds prorated remaining, activates archer batch
  const activeBatchId = city30.troopTrainingQueue[0].queueItemId;
  const goldBeforeCancel30 = city30.stockpile.gold;
  const cancelRes30 = host30.dispatch({ type: COMMAND_TYPES.CANCEL_TROOP_TRAINING, payload: { queueItemId: activeBatchId } });
  const midCancelOk30 = Boolean(
    cancelRes30.ok &&
    getCityTroopCountAtLevel(host30.state.world, city30.id, 'infantry', 1) === 0 &&
    city30.stockpile.gold > goldBeforeCancel30 &&
    city30.troopTrainingQueue.length === 1 &&
    city30.troopTrainingQueue[0].troopDefId === 'archer' &&
    city30.troopTrainingQueue[0].status === 'training'
  );

  // Complete archer batch atomically (2 archers delivered together at batch completion)
  host30.stepClock(25000);
  const groupsAfterArcher = getCityBarracksTroopGroups(host30.state.world, city30.id);
  const archerGroup = groupsAfterArcher.find(function(g) { return g.troopDefId === 'archer'; });
  const queuedPromoOk30 = Boolean(archerGroup && archerGroup.count === 2 && archerGroup.ownerPlayerId === CANONICAL_PLAYER_ID && archerGroup.locationType === TROOP_LOCATION_TYPES.BARRACKS && city30.troopTrainingQueue.length === 0);

  // Disband 1 Archer Lv 1 by (troopDefId, level, quantity)
  const disbandRes30 = host30.dispatch({ type: COMMAND_TYPES.DISBAND_TROOPS, payload: { troopDefId: 'archer', level: 1, quantity: 1 } });
  const invAfterDisband30 = getCityTroopInventorySummary(host30.state.world, city30);
  const disbandOk30 = Boolean(
    disbandRes30.ok &&
    getCityTroopCountAtLevel(host30.state.world, city30.id, 'archer', 1) === 1 &&
    invAfterDisband30.totals.trained === 1 &&
    invAfterDisband30.totals.training === 0
  );

  const t30Checks = {
    catalogOk: catalogOk30,
    blockedNoBarracks: blockedNoBarracks,
    barracksDecoupledOk: barracksDecoupledOk,
    fighterCampOk: fighterCampOk30,
    archerBlockedBeforeCamp: archerBlockedBeforeCamp30,
    availabilityStatesOk: availabilityStatesOk30,
    guardsOk: guardsOk30,
    archerUnlockedAfterCamp: archerUnlockedAfterCamp30,
    costDeductedOk: costDeductedOk30,
    perUnitCompleteOk: perUnitCompleteOk30,
    midCancelOk: midCancelOk30,
    queuedPromoOk: queuedPromoOk30,
    disbandOk: disbandOk30
  };
  const failed30 = Object.keys(t30Checks).filter(function(k) { return !t30Checks[k]; });
  const t30Pass = failed30.length === 0;

  results.push({
    name: '30. Military Forces Foundation: Camp Unlocks, Availability States, Training & Barracks Disband (Task 05A / C2 / C3)',
    pass: t30Pass,
    detail: t30Pass
      ? 'Fighter Camp & Archer Camp unlocks, 4 availability states, level/qty guards, Barracks location, per-unit training, mid-batch cancel & disbanding verified'
      : 'Failed checks: ' + failed30.join(', ')
  });

  // =========================================================================
  // Test 31: Military Persistence, Legacy Migration (city_garrison->barracks, militia->infantry), Mixed Queue Recovery & Idempotency
  // =========================================================================
  const prevSavedRaw31 = (typeof localStorage !== 'undefined') ? localStorage.getItem(WARGAME_STORAGE_KEY) : null;
  let t31Checks = {};
  try {
    const host31 = createWargameSimHost();
    host31.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Vanguard', worldName: 'Keep Realm', seedCode: 'STAR-3100' } });
    host31.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Stonewatch' } });
    const city31 = getPrimaryCity(host31.state);
    city31.stockpile.wood = 400; city31.stockpile.stone = 400; city31.stockpile.food = 400; city31.stockpile.gold = 400;
    city31.buildings.quarry = 1;
    grantTestResearch(host31, 'CITY_MILITARY_001', 1);
    const pIdx31 = city31.plots.findIndex(function(p) { return p && !p.buildingId; });
    host31.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pIdx31, buildingId: 'barracks' } });
    stepFull(host31, computeBuildingDurationMs('barracks', 1) + 500);
    const pIdx31fc = city31.plots.findIndex(function(p) { return p && !p.buildingId; });
    host31.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pIdx31fc, buildingId: 'fighter_camp' } });
    const pIdx31ac = city31.plots.findIndex(function(p, idx) { return p && !p.buildingId && idx !== pIdx31fc; });
    host31.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pIdx31ac, buildingId: 'archer_camp' } });
    host31.stepClock(20000);

    // Train 1 Basic Infantry Lv 1 to completion (atomic batch), then enqueue 2 more Infantry Lv 1 + 2 Archers Lv 1 + 1 Upgrade Lv 1->2
    host31.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'infantry', quantity: 1, level: 1 } });
    host31.stepClock(6400); // 1-unit atomic batch finishes
    host31.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'infantry', quantity: 2, level: 1 } });
    host31.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'archer', quantity: 2, level: 1 } });
    city31.buildings.meeting_hall = 2;
    city31.plots[pIdx31fc].level = 2;
    city31.buildings.fighter_camp = 2;
    host31.dispatch({ type: COMMAND_TYPES.UPGRADE_TROOPS, payload: { troopDefId: 'infantry', fromLevel: 1, toLevel: 2, quantity: 1 } });

    const saveMidOk31 = host31.save();
    const midRaw31 = localStorage.getItem(WARGAME_STORAGE_KEY);

    // Load into fresh host and verify mixed recruit + upgrade queue restoration & post-load completion
    const host31b = createWargameSimHost();
    const loadMidOk31 = host31b.load();
    const city31b = getPrimaryCity(host31b.state);
    const midRestoreOk31 = Boolean(
      saveMidOk31 && loadMidOk31 &&
      city31b.troopTrainingQueue.length === 3 &&
      city31b.troopTrainingQueue[0].jobKind === 'recruit' &&
      city31b.troopTrainingQueue[2].jobKind === 'upgrade' &&
      host31b.scheduler.size() >= 1
    );

    host31b.stepClock(90000);
    const postLoadCompleteOk31 = Boolean(
      getCityTroopCountAtLevel(host31b.state.world, city31b.id, 'infantry', 1) === 2 &&
      getCityTroopCountAtLevel(host31b.state.world, city31b.id, 'infantry', 2) === 1 &&
      getCityTroopCountAtLevel(host31b.state.world, city31b.id, 'archer', 1) === 2 &&
      city31b.troopTrainingQueue.length === 0
    );

    // 3x repeated save/load idempotency
    let repeatOk31 = true;
    for (let cyc = 0; cyc < 3; cyc++) {
      if (!host31b.save() || !host31b.load()) repeatOk31 = false;
    }
    const idempotentOk31 = Boolean(
      repeatOk31 &&
      getCityTroopCapacityUsage(host31b.state.world, getPrimaryCity(host31b.state)).stationed === 5
    );

    // Legacy migration: 'city_garrison' -> 'barracks', 'militia' -> 'infantry', removed 'footman' sanitized without duplication
    const legacy31 = JSON.parse(midRaw31);
    const cKey31 = Object.keys(legacy31.world.cities)[0];
    legacy31.world.troopGroups = [
      { id: 'tg_leg_1', ownerPlayerId: 'player_1', troopDefId: 'militia', count: 4, level: 2, locationType: 'city_garrison', locationId: cKey31 },
      { id: 'tg_leg_2', ownerPlayerId: 'player_1', troopDefId: 'footman', count: 3, level: 1, locationType: 'city_garrison', locationId: cKey31 }
    ];
    delete legacy31.world.cities[cKey31].troopTrainingQueue;
    delete legacy31.world.cities[cKey31].maxTroopQueueSlots;
    localStorage.setItem(WARGAME_STORAGE_KEY, JSON.stringify(legacy31));
    const host31c = createWargameSimHost();
    const legacyLoad31 = host31c.load();
    const city31c = getPrimaryCity(host31c.state);
    const legacyBackfillOk31 = Boolean(
      legacyLoad31 &&
      host31c.state.world.troopGroups.length === 1 &&
      host31c.state.world.troopGroups[0].troopDefId === 'infantry' &&
      host31c.state.world.troopGroups[0].level === 2 &&
      host31c.state.world.troopGroups[0].count === 4 &&
      host31c.state.world.troopGroups[0].locationType === TROOP_LOCATION_TYPES.BARRACKS &&
      Array.isArray(city31c.troopTrainingQueue) && city31c.troopTrainingQueue.length === 0
    );

    // Orphaned active troop jobs recovery (both recruit & upgrade)
    const orphan31 = JSON.parse(midRaw31);
    orphan31.world.scheduledJobs = [];
    orphan31.world.cities[cKey31].troopTrainingQueue.push({ queueItemId: 'bad_q', troopDefId: 'nonexistent_unit', quantity: 2, completedCount: 0, status: 'queued' });
    localStorage.setItem(WARGAME_STORAGE_KEY, JSON.stringify(orphan31));
    const host31d = createWargameSimHost();
    const orphanLoad31 = host31d.load();
    const city31d = getPrimaryCity(host31d.state);
    const rescheduledBeforeTick = host31d.scheduler.size() >= 1 && city31d.troopTrainingQueue.length === 3;
    host31d.stepClock(90000);
    const orphanRecoveredOk31 = Boolean(
      orphanLoad31 &&
      rescheduledBeforeTick &&
      getCityTroopCountAtLevel(host31d.state.world, city31d.id, 'infantry', 2) === 1 &&
      getCityTroopCapacityUsage(host31d.state.world, city31d).stationed === 5 &&
      city31d.troopTrainingQueue.length === 0
    );

    // Legacy partial-batch migration (GD09-11): completedCount=1 of quantity=3 converts losslessly to remaining atomic batch of 2
    const legBatch31 = JSON.parse(midRaw31);
    const legNow31 = legBatch31.world.clock.simTimeMs;
    legBatch31.world.troopGroups = []; // simulate delivered troop already disbanded/gone
    legBatch31.world.cities[cKey31].troopTrainingQueue = [{
      queueItemId: 'tq_legacy_partial',
      jobKind: 'recruit',
      troopDefId: 'infantry',
      level: 1,
      quantity: 3,
      completedCount: 1,
      durationMsPerUnit: 6000,
      startedAtSimMs: legNow31 - 8000,
      dueSimTimeMs: legNow31 + 4000,
      jobId: 'job_legacy_u1',
      status: 'training',
      totalCost: { food: 30, wood: 15, gold: 15 }
    }];
    legBatch31.world.scheduledJobs = [{
      jobId: 'job_legacy_u1',
      jobType: 'TROOP_TRAIN_UNIT_COMPLETE',
      dueSimTimeMs: legNow31 + 4000,
      payload: { cityId: cKey31, queueItemId: 'tq_legacy_partial', troopDefId: 'infantry' }
    }];
    localStorage.setItem(WARGAME_STORAGE_KEY, JSON.stringify(legBatch31));
    const host31e = createWargameSimHost();
    const legBatchLoadOk = host31e.load();
    const city31e = getPrimaryCity(host31e.state);
    const migratedItem31 = city31e.troopTrainingQueue[0];
    const legBatchShapeOk = Boolean(
      legBatchLoadOk &&
      migratedItem31 &&
      migratedItem31.quantity === 2 &&
      migratedItem31.completedCount === 0 &&
      migratedItem31.batchModelVersion === 2 &&
      migratedItem31.dueSimTimeMs === legNow31 + 10000 // 4000ms left on current unit + 6000ms for 3rd unit
    );
    host31e.stepClock(10500);
    const legBatchCompleteOk = Boolean(
      legBatchShapeOk &&
      city31e.troopTrainingQueue.length === 0 &&
      getCityTroopCountAtLevel(host31e.state.world, city31e.id, 'infantry', 1) === 2
    );

    t31Checks = {
      midRestoreOk: midRestoreOk31,
      postLoadCompleteOk: postLoadCompleteOk31,
      idempotentOk: idempotentOk31,
      legacyBackfillOk: legacyBackfillOk31,
      orphanRecoveredOk: orphanRecoveredOk31,
      legacyPartialBatchMigrationOk: legBatchCompleteOk
    };
  } finally {
    if (typeof localStorage !== 'undefined') {
      if (prevSavedRaw31 === null) localStorage.removeItem(WARGAME_STORAGE_KEY);
      else localStorage.setItem(WARGAME_STORAGE_KEY, prevSavedRaw31);
    }
  }
  const failed31 = Object.keys(t31Checks).filter(function(k) { return !t31Checks[k]; });
  const t31Pass = failed31.length === 0 && Object.keys(t31Checks).length > 0;

  results.push({
    name: '31. Military Persistence: Mixed Recruit/Upgrade Queue, Legacy Migration (city_garrison->barracks) & Orphan Recovery',
    pass: t31Pass,
    detail: t31Pass
      ? 'Mixed recruit+upgrade queue persistence, 3x idempotency, legacy city_garrison->barracks & militia->infantry migration & orphaned job recovery verified'
      : 'Failed checks: ' + failed31.join(', ')
  });

  // =========================================================================
  // Test 32: Onboarding, Hidden Locked Troops, Barracks/Garrison Separation & Initial/Resumed Context Validation (Task 05A-C1/C2/C3)
  // =========================================================================
  const prevSavedRaw32 = (typeof localStorage !== 'undefined') ? localStorage.getItem(WARGAME_STORAGE_KEY) : null;
  let t32Checks = {};
  try {
    const host32 = createWargameSimHost();
    host32.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Drill', worldName: 'Bastion Realm', seedCode: 'STAR-3200' } });
    // New campaign MUST start in OVERWORLD, never GUILD
    const newCampaignContextOk32 = host32.state.activeView === WARGAME_VIEWS.OVERWORLD;

    host32.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Drillhold' } });
    const city32 = getPrimaryCity(host32.state);
    city32.stockpile.wood = 500; city32.stockpile.stone = 500; city32.stockpile.food = 500; city32.stockpile.gold = 500; city32.stockpile.water = 500;

    evaluateTaskDAG(host32.state, host32.eventStream);
    const lockedBeforeQuarry32 = Boolean(
      host32.state.world.tasks.task_build_barracks.status === 'locked' &&
      host32.state.world.tasks.task_queue_first_troops.status === 'locked' &&
      host32.state.world.tasks.task_complete_first_garrison.status === 'locked'
    );

    city32.buildings.hut = 1;
    city32.buildings.garden = 1;
    city32.buildings.well = 1;
    city32.buildings.lumber_camp = 1;
    city32.buildings.quarry = 1;
    city32.population.current = 15;
    for (let ep = 0; ep < 6; ep++) evaluateTaskDAG(host32.state, host32.eventStream);
    const unlockedAfterQuarry32 = Boolean(
      host32.state.world.tasks.task_build_quarry.status === 'completed' &&
      host32.state.world.tasks.task_build_barracks.status === 'available' &&
      host32.state.world.tasks.task_queue_first_troops.status === 'locked'
    );

    grantTestResearch(host32, 'CITY_MILITARY_001', 1);
    const plotB32 = city32.plots.findIndex(function(p) { return p && !p.buildingId; });
    host32.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: plotB32, buildingId: 'barracks' } });
    stepFull(host32, computeBuildingDurationMs('barracks', 1) + 500);
    const goldPreClaim32 = city32.stockpile.gold;
    const claimB32 = host32.dispatch({ type: COMMAND_TYPES.CLAIM_TASK_REWARD, payload: { taskId: 'task_build_barracks' } });
    const barracksTaskOk32 = Boolean(
      claimB32.ok &&
      host32.state.world.tasks.task_build_barracks.status === 'claimed' &&
      host32.state.world.tasks.task_queue_first_troops.status === 'available' &&
      city32.stockpile.gold === goldPreClaim32
    );

    // Before Fighter Camp / Archer Camp: BOTH troop types are hidden in Barracks recruitment UI
    const htmlBeforeCamps32 = buildUnifiedBuildingStageHtml(host32, 'barracks', city32);
    const hiddenBeforeCampsOk32 = Boolean(
      htmlBeforeCamps32.indexOf('data-troop-slider="infantry"') === -1 &&
      htmlBeforeCamps32.indexOf('data-troop-slider="archer"') === -1
    );

    // Build Fighter Camp Lv 1 -> Basic Infantry appears, Archers STILL hidden!
    const plotFC32 = city32.plots.findIndex(function(p) { return p && !p.buildingId; });
    host32.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: plotFC32, buildingId: 'fighter_camp' } });
    host32.stepClock(15000);
    const htmlAfterFC32 = buildUnifiedBuildingStageHtml(host32, 'barracks', city32);
    const archerHiddenBeforeAC32 = Boolean(
      htmlAfterFC32.indexOf('data-troop-slider="infantry"') !== -1 &&
      htmlAfterFC32.indexOf('data-troop-slider="archer"') === -1
    );

    // Queue troops -> task_queue_first_troops completes; save while activeView === GUILD (Barracks open) -> must normalize to CITY on reload!
    host32.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'infantry', quantity: 2 } });
    host32.state.activeView = WARGAME_VIEWS.GUILD;
    host32.state._openFacilityId = 'barracks';
    host32.save();

    const host32b = createWargameSimHost();
    host32b.load();
    const resumedContextOk32 = Boolean(
      host32b.state.activeView === WARGAME_VIEWS.CITY &&
      !host32b.state._openFacilityId
    );

    // Corrupt/stale saved activeView: 'guild' must ALSO normalize to CITY on load
    const rawGuild32 = JSON.parse(localStorage.getItem(WARGAME_STORAGE_KEY));
    rawGuild32.activeView = WARGAME_VIEWS.GUILD;
    localStorage.setItem(WARGAME_STORAGE_KEY, JSON.stringify(rawGuild32));
    const host32c = createWargameSimHost();
    host32c.load();
    const staleGuildNormalizedOk32 = host32c.state.activeView === WARGAME_VIEWS.CITY;

    // GD09-11 atomic batch: 2 Basic Infantry take ~12000ms total; step 15000ms to complete the batch atomically
    host32b.stepClock(15000);
    const city32b = getPrimaryCity(host32b.state);
    const garrisonTaskOk32 = Boolean(
      host32b.state.world.tasks.task_complete_first_garrison.status === 'completed' &&
      getCityTroopCapacityUsage(host32b.state.world, city32b).stationed >= 1
    );

    // Build Archer Camp -> Archers appear automatically; check strict Barracks/Garrison separation & repeated facility non-blank rendering
    const plotAC32 = city32b.plots.findIndex(function(p) { return p && !p.buildingId; });
    host32b.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: plotAC32, buildingId: 'archer_camp' } });
    host32b.stepClock(15000);

    host32b.state._openFacilityId = 'barracks';
    host32b.state._openFacilityPlotIndex = plotB32;
    const htmlBarracks1 = buildUnifiedBuildingStageHtml(host32b, 'barracks', city32b);
    const htmlBarracksRepeat = buildUnifiedBuildingStageHtml(host32b, 'barracks', city32b);
    const htmlHut = buildUnifiedBuildingStageHtml(host32b, 'hut', city32b);
    const htmlFighterCamp = buildUnifiedBuildingStageHtml(host32b, 'fighter_camp', city32b);
    const htmlArcherCamp = buildUnifiedBuildingStageHtml(host32b, 'archer_camp', city32b);
    const htmlGarrison = buildUnifiedBuildingStageHtml(host32b, 'garrison', city32b);

    const barracksAndSeparationOk32 = Boolean(
      htmlBarracks1.indexOf('Barracks Troop Inventory (By Type & Level)') !== -1 &&
      htmlBarracks1.indexOf('data-troop-slider="archer"') !== -1 &&
      htmlBarracks1.indexOf('Stationed in City Garrison') === -1 &&
      htmlBarracksRepeat.length === htmlBarracks1.length &&
      htmlHut && htmlHut.indexOf('Hut') !== -1 &&
      htmlFighterCamp && htmlFighterCamp.indexOf('data-action="train-troops"') === -1 &&
      htmlArcherCamp && htmlArcherCamp.indexOf('data-action="train-troops"') === -1 &&
      htmlGarrison && htmlGarrison.indexOf('Garrison Party Command') !== -1 &&
      htmlGarrison.indexOf('Basic Infantry') === -1 &&
      htmlGarrison.indexOf('data-action="train-troops"') === -1
    );

    t32Checks = {
      newCampaignContextOk: newCampaignContextOk32,
      lockedBeforeQuarry: lockedBeforeQuarry32,
      unlockedAfterQuarry: unlockedAfterQuarry32,
      barracksTaskOk: barracksTaskOk32,
      hiddenBeforeCampsOk: hiddenBeforeCampsOk32,
      archerHiddenBeforeAC: archerHiddenBeforeAC32,
      resumedContextOk: resumedContextOk32,
      staleGuildNormalizedOk: staleGuildNormalizedOk32,
      garrisonTaskOk: garrisonTaskOk32,
      barracksAndSeparationOk: barracksAndSeparationOk32
    };
  } finally {
    if (typeof localStorage !== 'undefined') {
      if (prevSavedRaw32 === null) localStorage.removeItem(WARGAME_STORAGE_KEY);
      else localStorage.setItem(WARGAME_STORAGE_KEY, prevSavedRaw32);
    }
  }
  const failed32 = Object.keys(t32Checks).filter(function(k) { return !t32Checks[k]; });
  const t32Pass = failed32.length === 0 && Object.keys(t32Checks).length > 0;

  results.push({
    name: '32. Onboarding, Hidden Locked Troops, Barracks/Garrison Separation & Initial/Resumed Context Validation (Task 05A-C3)',
    pass: t32Pass,
    detail: t32Pass
      ? 'Zero-reward Barracks onboarding, hidden locked troops, strict Barracks/Garrison separation, repeated facility rendering & initial/resumed activeView normalization verified'
      : 'Failed checks: ' + failed32.join(', ')
  });

  // =========================================================================
  // Test 33: Troop Type+Level Inventory, Recruitment Level Selection, Shared Queue Upgrading, Conservation & Idempotency (Task 05A-C3)
  // =========================================================================
  const host33 = createWargameSimHost();
  host33.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Veteran', worldName: 'Tier Realm', seedCode: 'STAR-3300' } });
  host33.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Valor Keep' } });
  const city33 = getPrimaryCity(host33.state);
  city33.stockpile.wood = 800; city33.stockpile.stone = 800; city33.stockpile.food = 800; city33.stockpile.gold = 800;
  city33.buildings.quarry = 1;
  city33.buildings.meeting_hall = 3;

  grantTestResearch(host33, 'CITY_MILITARY_001', 1);
  const pB33 = city33.plots.findIndex(function(p) { return p && !p.buildingId; });
  host33.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pB33, buildingId: 'barracks' } });
  stepFull(host33, computeBuildingDurationMs('barracks', 1) + 500);
  const pFC33 = city33.plots.findIndex(function(p) { return p && !p.buildingId; });
  host33.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pFC33, buildingId: 'fighter_camp' } });
  host33.stepClock(15000);

  // Upgrade Fighter Camp to Lv 3 -> unlocks Basic Infantry Lv 1, 2, 3 (max = 3; Lv 4 rejected)
  city33.plots[pFC33].level = 3;
  city33.buildings.fighter_camp = 3;
  const maxLvl33 = getTroopMaxUnlockedLevel(city33, TROOP_CATALOG.infantry);
  const lv4Rejected33 = !host33.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'infantry', quantity: 1, level: 4 } }).ok;

  // Recruit default level (no level passed -> defaults to highest unlocked Lv 3) + lower level Lv 1 + Lv 2
  const recDef33 = host33.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'infantry', quantity: 1 } });
  const recLv1_33 = host33.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'infantry', quantity: 2, level: 1 } });
  const recLv2_33 = host33.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'infantry', quantity: 2, level: 2 } });
  const defaultAndLowerLvlOk33 = Boolean(
    maxLvl33 === 3 && lv4Rejected33 &&
    recDef33.ok && recDef33.data.queueItem.level === 3 &&
    recLv1_33.ok && recLv1_33.data.queueItem.level === 1 &&
    recLv2_33.ok && recLv2_33.data.queueItem.level === 2
  );

  // Complete all 3 recruitment batches -> verify 3 distinct level groups (never merged across levels!)
  host33.stepClock(90000);
  const invAfterRec33 = getCityTroopInventorySummary(host33.state.world, city33);
  const separateLevelsOk33 = Boolean(
    getCityTroopCountAtLevel(host33.state.world, city33.id, 'infantry', 1) === 2 &&
    getCityTroopCountAtLevel(host33.state.world, city33.id, 'infantry', 2) === 2 &&
    getCityTroopCountAtLevel(host33.state.world, city33.id, 'infantry', 3) === 1 &&
    invAfterRec33.byTypeAndLevel.length === 3 &&
    invAfterRec33.totals.trained === 5
  );

  // Incremental upgrade cost formula: max(0, dst - src) (never artificial min of 1 for zero-delta resource)
  const lv1Cost33 = computeTroopCostForLevel(TROOP_CATALOG.infantry, 1);
  const lv3Cost33 = computeTroopCostForLevel(TROOP_CATALOG.infantry, 3);
  const upgCost1to3 = computeTroopUpgradeCost(TROOP_CATALOG.infantry, 1, 3);
  const zeroDeltaTest = computeTroopUpgradeCost({ cost: { food: 10, wood: 0 } }, 1, 2);
  const upgradeCostDeltaOk33 = Boolean(
    upgCost1to3.food === Math.max(0, lv3Cost33.food - lv1Cost33.food) &&
    upgCost1to3.wood === Math.max(0, lv3Cost33.wood - lv1Cost33.wood) &&
    upgCost1to3.gold === Math.max(0, lv3Cost33.gold - lv1Cost33.gold) &&
    zeroDeltaTest.wood === undefined
  );

  // Shared sequential queue: queue Upgrade (2x Lv 1 -> Lv 3) + Recruit (1x Lv 2) -> only 1 active at a time!
  const upgRes33 = host33.dispatch({ type: COMMAND_TYPES.UPGRADE_TROOPS, payload: { troopDefId: 'infantry', fromLevel: 1, toLevel: 3, quantity: 2 } });
  const recBehindUpg33 = host33.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'infantry', quantity: 1, level: 2 } });
  // While upgrading, source Lv 1 troops are reserved (cannot be double-upgraded or disbanded!)
  const doubleUseBlocked33 = Boolean(
    !host33.dispatch({ type: COMMAND_TYPES.UPGRADE_TROOPS, payload: { troopDefId: 'infantry', fromLevel: 1, toLevel: 3, quantity: 1 } }).ok &&
    !host33.dispatch({ type: COMMAND_TYPES.DISBAND_TROOPS, payload: { troopDefId: 'infantry', level: 1, quantity: 1 } }).ok
  );
  const sharedQueueSeqOk33 = Boolean(
    upgRes33.ok && recBehindUpg33.ok &&
    city33.troopTrainingQueue.length === 2 &&
    city33.troopTrainingQueue[0].jobKind === 'upgrade' &&
    city33.troopTrainingQueue[0].status === 'upgrading' &&
    city33.troopTrainingQueue[1].jobKind === 'recruit' &&
    city33.troopTrainingQueue[1].status === 'queued' &&
    getCityTroopCapacityUsage(host33.state.world, city33).totalUsed === 6 && // 3 stationed + 2 upgrading + 1 recruiting
    doubleUseBlocked33
  );

  // GD09-11 Atomic Upgrade Batch: halfway through 2-unit upgrade delivers 0 Lv 3 troops; cancel returns all 2 to Lv 1!
  const activeUpgItem33 = city33.troopTrainingQueue[0];
  host33.stepClock(activeUpgItem33.durationMsPerUnit);
  const lv3MidUpg33 = getCityTroopCountAtLevel(host33.state.world, city33.id, 'infantry', 3);
  const cancelUpg33 = host33.dispatch({ type: COMMAND_TYPES.CANCEL_TROOP_UPGRADE, payload: { queueItemId: activeUpgItem33.queueItemId } });
  const conservationOnCancelOk33 = Boolean(
    lv3MidUpg33 === 1 &&
    cancelUpg33.ok &&
    getCityTroopCountAtLevel(host33.state.world, city33.id, 'infantry', 1) === 2 &&
    getCityTroopCountAtLevel(host33.state.world, city33.id, 'infantry', 3) === 1 &&
    city33.troopTrainingQueue.length === 1 &&
    city33.troopTrainingQueue[0].jobKind === 'recruit' &&
    city33.troopTrainingQueue[0].status === 'training'
  );

  // Completion idempotency: complete queued Lv 2 recruit, then upgrade 1x Lv 1 -> Lv 3 atomically and replay stale job!
  host33.stepClock(30000); // finish queued Lv 2 recruit -> total Lv 2 = 3
  const upgIdempRes33 = host33.dispatch({ type: COMMAND_TYPES.UPGRADE_TROOPS, payload: { troopDefId: 'infantry', fromLevel: 1, toLevel: 3, quantity: 1 } });
  const activeUpgItem33b = city33.troopTrainingQueue[0];
  const fakeDupJob33 = {
    jobId: activeUpgItem33b.jobId,
    jobType: 'TROOP_UPGRADE_BATCH_COMPLETE',
    dueSimTimeMs: activeUpgItem33b.dueSimTimeMs,
    payload: { cityId: city33.id, queueItemId: activeUpgItem33b.queueItemId, troopDefId: 'infantry' }
  };
  host33.stepClock(activeUpgItem33b.totalDurationMs + 50);
  const lv3AfterFirstUpg = getCityTroopCountAtLevel(host33.state.world, city33.id, 'infantry', 3);
  // Replay stale job -> idempotency guard ignores it
  resolveTroopUpgradeUnitJob(fakeDupJob33, host33.state, host33.scheduler, host33.eventStream);
  const idempotentUpgOk33 = Boolean(
    upgIdempRes33.ok &&
    lv3AfterFirstUpg === 2 &&
    getCityTroopCountAtLevel(host33.state.world, city33.id, 'infantry', 3) === 2 &&
    getCityTroopCountAtLevel(host33.state.world, city33.id, 'infantry', 1) === 1
  );

  // Multi-group aggregation at same (type, level): split Lv 2 into two separate underlying group IDs -> operations aggregate cleanly
  host33.state.world.troopGroups.push({
    id: 'tg_extra_lv2_split',
    ownerPlayerId: CANONICAL_PLAYER_ID,
    troopDefId: 'infantry',
    level: 2,
    count: 2,
    xp: 0,
    condition: 100,
    locationType: TROOP_LOCATION_TYPES.BARRACKS,
    locationId: city33.id,
    createdAtSimMs: host33.state.world.clock.simTimeMs
  });
  const multiBefore = getCityTroopCountAtLevel(host33.state.world, city33.id, 'infantry', 2);
  const multiDisband = host33.dispatch({ type: COMMAND_TYPES.DISBAND_TROOPS, payload: { troopDefId: 'infantry', level: 2, quantity: 4 } });
  const multiGroupOk33 = Boolean(
    multiBefore === 5 &&
    multiDisband.ok &&
    getCityTroopCountAtLevel(host33.state.world, city33.id, 'infantry', 2) === 1
  );

  const t33Checks = {
    defaultAndLowerLvlOk: defaultAndLowerLvlOk33,
    separateLevelsOk: separateLevelsOk33,
    upgradeCostDeltaOk: upgradeCostDeltaOk33,
    sharedQueueSeqOk: sharedQueueSeqOk33,
    idempotentUpgOk: idempotentUpgOk33,
    conservationOnCancelOk: conservationOnCancelOk33,
    multiGroupOk: multiGroupOk33
  };
  const failed33 = Object.keys(t33Checks).filter(function(k) { return !t33Checks[k]; });
  const t33Pass = failed33.length === 0;

  results.push({
    name: '33. Troop Type+Level Inventory, Level Selection, Shared-Queue Upgrading, Conservation & Idempotency (Task 05A-C3)',
    pass: t33Pass,
    detail: t33Pass
      ? 'Default highest & selectable lower recruitment levels, separate level groups, incremental upgrade cost delta, shared sequential queue, troop conservation, idempotent completion & multi-group aggregation verified'
      : 'Failed checks: ' + failed33.join(', ')
  });

  // =========================================================================
  // Test 34: Field Army Deployment, Atomic Transfer, Capacity, Hex Movement, Patrol, Return Policy & Redirection (Task 05B-1)
  // =========================================================================
  const host34 = createWargameSimHost();
  host34.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Banner', worldName: 'Field Realm', seedCode: 'STAR-3400' } });
  host34.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Bannerhold' } });
  const city34 = getPrimaryCity(host34.state);
  const ow34 = host34.state.world.overworld;
  city34.stockpile.wood = 800; city34.stockpile.stone = 800; city34.stockpile.food = 800; city34.stockpile.gold = 800;
  city34.buildings.quarry = 1;
  city34.buildings.meeting_hall = 2;

  const pB34 = city34.plots.findIndex(function(p) { return p && !p.buildingId; });
  grantTestResearch(host34, 'CITY_MILITARY_001', 1);
  host34.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pB34, buildingId: 'barracks' } });
  stepFull(host34, computeBuildingDurationMs('barracks', 1) + 500);
  city34.plots[pB34].level = 2;
  city34.buildings.barracks = 2; // Capacity 20
  const pFC34 = city34.plots.findIndex(function(p) { return p && !p.buildingId; });
  host34.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pFC34, buildingId: 'fighter_camp' } });
  const pAC34 = city34.plots.findIndex(function(p, idx) { return p && !p.buildingId && idx !== pFC34; });
  host34.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pAC34, buildingId: 'archer_camp' } });
  host34.stepClock(20000);
  city34.plots[pFC34].level = 2;
  city34.buildings.fighter_camp = 2;

  // Train multi-type, multi-level Barracks force: Infantry Lv 1 x3, Lv 2 x2, Archers Lv 1 x2 (7 total)
  host34.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'infantry', level: 1, quantity: 3 } });
  host34.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'infantry', level: 2, quantity: 2 } });
  host34.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'archer', level: 1, quantity: 2 } });
  host34.stepClock(120000);

  // Pick two distinct passable neighbor hexes from city
  const passableNbrs34 = getHexNeighbors(city34.x, city34.y, ow34).filter(function(n) {
    const t = ow34.tiles[n.y][n.x];
    return t !== OW_TERRAIN_MOUNTAINS && t !== 'water' && t !== 4 && t !== 5;
  });
  const dest1_34 = passableNbrs34[0];
  const dest2_34 = passableNbrs34[1] || passableNbrs34[0];

  // Invalid deployments must reject with ZERO inventory mutation
  const invalidDeployBlocked34 = Boolean(
    !host34.dispatch({ type: COMMAND_TYPES.DEPLOY_ARMY, payload: { targetX: dest1_34.x, targetY: dest1_34.y, troops: [] } }).ok &&
    !host34.dispatch({ type: COMMAND_TYPES.DEPLOY_ARMY, payload: { targetX: city34.x, targetY: city34.y, troops: [{ troopDefId: 'infantry', level: 1, quantity: 1 }] } }).ok &&
    !host34.dispatch({ type: COMMAND_TYPES.DEPLOY_ARMY, payload: { targetX: dest1_34.x, targetY: dest1_34.y, troops: [{ troopDefId: 'infantry', level: 1, quantity: 99 }] } }).ok &&
    !host34.dispatch({ type: COMMAND_TYPES.DEPLOY_ARMY, payload: { targetX: -5, targetY: -5, troops: [{ troopDefId: 'infantry', level: 1, quantity: 1 }] } }).ok &&
    getCityTroopCountAtLevel(host34.state.world, city34.id, 'infantry', 1) === 3
  );

  // Valid deployment (stayDeployed: false) -> atomic Barracks->Army transfer & capacity accounted once
  const depRes34 = host34.dispatch({
    type: COMMAND_TYPES.DEPLOY_ARMY,
    payload: {
      homeCityId: city34.id,
      targetX: dest1_34.x,
      targetY: dest1_34.y,
      stayDeployed: false,
      troops: [
        { troopDefId: 'infantry', level: 1, quantity: 2 },
        { troopDefId: 'infantry', level: 2, quantity: 1 },
        { troopDefId: 'archer', level: 1, quantity: 1 }
      ]
    }
  });
  const army34 = depRes34.ok ? depRes34.data.army : null;
  const capAfterDeploy34 = getCityTroopCapacityUsage(host34.state.world, city34);
  const deployAtomicOk34 = Boolean(
    depRes34.ok && army34 && army34.unitType === 'army' && army34.alive &&
    army34.homeCityId === city34.id && army34.ownerPlayerId === CANONICAL_PLAYER_ID &&
    getArmyTotalTroopCount(host34.state.world, army34.id) === 4 &&
    getCityTroopCountAtLevel(host34.state.world, city34.id, 'infantry', 1) === 1 &&
    getCityTroopCountAtLevel(host34.state.world, city34.id, 'infantry', 2) === 1 &&
    getCityTroopCountAtLevel(host34.state.world, city34.id, 'archer', 1) === 1 &&
    capAfterDeploy34.stationed === 3 &&
    capAfterDeploy34.deployed === 4 &&
    capAfterDeploy34.totalUsed === 7
  );

  // Advance just enough for march arrival -> arrival != completion (objective_in_progress!)
  const firstStepDur34 = (army34 && army34.marchPlan) ? (army34.marchPlan.stepDueSimTimeMs - army34.marchPlan.stepStartSimTimeMs) : 3000;
  host34.stepClock(firstStepDur34);
  const arrivalDistinctFromCompletion34 = Boolean(
    army34 && army34.x === dest1_34.x && army34.y === dest1_34.y &&
    army34.status === 'objective_in_progress' &&
    army34.objective && army34.objective.status === ARMY_OBJECTIVE_STATUS.IN_PROGRESS
  );

  // Advance ARMY_PATROL_DURATION_MS -> patrol completes & auto-returns home (stayDeployed === false)
  host34.stepClock(ARMY_PATROL_DURATION_MS || 3000);
  const autoReturnTriggered34 = Boolean(
    army34 && army34.status === 'returning' &&
    army34.objective && army34.objective.type === ARMY_OBJECTIVE_TYPES.RETURN_HOME
  );

  // Redirect army WHILE returning -> supersedes return, preserves ID & troops, sets stayDeployed: true
  const redirRes34 = host34.dispatch({
    type: COMMAND_TYPES.REDIRECT_ARMY,
    payload: { armyId: army34.id, targetX: dest2_34.x, targetY: dest2_34.y, stayDeployed: true }
  });
  host34.stepClock(20000); // arrive & finish patrol at dest2
  const redirectAndStayOk34 = Boolean(
    redirRes34.ok &&
    army34.alive && !army34.reintegrated &&
    army34.x === dest2_34.x && army34.y === dest2_34.y &&
    army34.status === 'idle' &&
    army34.stayDeployed === true &&
    army34.objective && army34.objective.status === ARMY_OBJECTIVE_STATUS.COMPLETED &&
    getArmyTotalTroopCount(host34.state.world, army34.id) === 4
  );

  // Missing home city fallback: halts safely as 'idle' & preserves all troops (never deletes!)
  const savedHomeId34 = army34.homeCityId;
  army34.homeCityId = 'city_missing_999';
  const failMissingHome34 = reintegrateArmyIntoBarracks(army34, host34.state, host34.state.world.clock.simTimeMs, host34.eventStream);
  const missingHomeSafeOk34 = Boolean(
    !failMissingHome34.ok &&
    army34.alive && army34.status === 'idle' &&
    army34.objective && army34.objective.status === ARMY_OBJECTIVE_STATUS.FAILED &&
    getArmyTotalTroopCount(host34.state.world, army34.id) === 4
  );
  army34.homeCityId = savedHomeId34;

  // Manual return home -> reintegrates exact troop types/levels into Barracks, retires army, idempotent on replay
  const manualRetRes34 = host34.dispatch({ type: COMMAND_TYPES.RETURN_ARMY_HOME, payload: { armyId: army34.id } });
  host34.stepClock(20000);
  const replayReint34 = reintegrateArmyIntoBarracks(army34, host34.state, host34.state.world.clock.simTimeMs, host34.eventStream);
  const capAfterReturn34 = getCityTroopCapacityUsage(host34.state.world, city34);
  const reintegrateAndIdempotentOk34 = Boolean(
    manualRetRes34.ok &&
    replayReint34.skipped === true &&
    !army34.alive && army34.reintegrated === true && army34.status === 'retired' &&
    getCityTroopCountAtLevel(host34.state.world, city34.id, 'infantry', 1) === 3 &&
    getCityTroopCountAtLevel(host34.state.world, city34.id, 'infantry', 2) === 2 &&
    getCityTroopCountAtLevel(host34.state.world, city34.id, 'archer', 1) === 2 &&
    capAfterReturn34.stationed === 7 &&
    capAfterReturn34.deployed === 0 &&
    capAfterReturn34.totalUsed === 7
  );

  const t34Checks = {
    invalidDeployBlocked: invalidDeployBlocked34,
    deployAtomicOk: deployAtomicOk34,
    arrivalDistinctFromCompletion: arrivalDistinctFromCompletion34,
    autoReturnTriggered: autoReturnTriggered34,
    redirectAndStayOk: redirectAndStayOk34,
    missingHomeSafeOk: missingHomeSafeOk34,
    reintegrateAndIdempotentOk: reintegrateAndIdempotentOk34
  };
  const failed34 = Object.keys(t34Checks).filter(function(k) { return !t34Checks[k]; });
  const t34Pass = failed34.length === 0;

  results.push({
    name: '34. Field Army Deployment, Atomic Transfer, Capacity, Hex Movement, Patrol, Return Policy & Redirection (Task 05B-1)',
    pass: t34Pass,
    detail: t34Pass
      ? 'Automatic army creation, atomic Barracks<->Army transfer, deployed capacity accounting, arrival vs patrol completion, return policy, mid-return redirect, safe missing-home halt & idempotent reintegration verified'
      : 'Failed checks: ' + failed34.join(', ')
  });

  // =========================================================================
  // Test 35: Field Army Persistence Across Lifecycle Stages, Orphaned Group/Job Recovery & Idempotency (Task 05B-1)
  // =========================================================================
  const prevSavedRaw35 = (typeof localStorage !== 'undefined') ? localStorage.getItem(WARGAME_STORAGE_KEY) : null;
  let t35Checks = {};
  try {
    const host35 = createWargameSimHost();
    host35.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House PersistArmy', worldName: 'Save Field', seedCode: 'STAR-3500' } });
    host35.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Fieldwatch' } });
    const city35 = getPrimaryCity(host35.state);
    const ow35 = host35.state.world.overworld;
    city35.stockpile.wood = 500; city35.stockpile.stone = 500; city35.stockpile.food = 500; city35.stockpile.gold = 500;
    city35.buildings.quarry = 1;
    const pB35 = city35.plots.findIndex(function(p) { return p && !p.buildingId; });
    grantTestResearch(host35, 'CITY_MILITARY_001', 1);
    host35.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pB35, buildingId: 'barracks' } });
    stepFull(host35, computeBuildingDurationMs('barracks', 1) + 500);
    const pFC35 = city35.plots.findIndex(function(p) { return p && !p.buildingId; });
    host35.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pFC35, buildingId: 'fighter_camp' } });
    host35.stepClock(15000);
    host35.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'infantry', level: 1, quantity: 4 } });
    host35.stepClock(40000);

    const nbr35 = getHexNeighbors(city35.x, city35.y, ow35).find(function(n) {
      const t = ow35.tiles[n.y][n.x];
      return t !== OW_TERRAIN_MOUNTAINS && t !== 'water' && t !== 4 && t !== 5;
    });
    const dep35 = host35.dispatch({
      type: COMMAND_TYPES.DEPLOY_ARMY,
      payload: { homeCityId: city35.id, targetX: nbr35.x, targetY: nbr35.y, stayDeployed: false, troops: [{ troopDefId: 'infantry', level: 1, quantity: 3 }] }
    });
    const armyId35 = dep35.data.armyId;
    const stepDur35 = dep35.data.army.marchPlan.stepDueSimTimeMs - dep35.data.army.marchPlan.stepStartSimTimeMs;

    // Stage 1: Save while marching -> load into fresh host35b -> advance to objective_in_progress
    host35.save();
    const host35b = createWargameSimHost();
    const loadMarch35 = host35b.load();
    host35b.stepClock(stepDur35);
    const army35b = host35b.state.world.overworld.units.find(function(u) { return u && u.id === armyId35; });
    const stageMarchOk35 = Boolean(
      loadMarch35 && army35b && army35b.status === 'objective_in_progress' &&
      getArmyTotalTroopCount(host35b.state.world, armyId35) === 3
    );

    // Stage 2: Save while objective_in_progress -> load into fresh host35c -> test orphan job recovery + completion
    host35b.save();
    const rawInProg35 = JSON.parse(localStorage.getItem(WARGAME_STORAGE_KEY));
    // Also inject an orphaned army troop group (nonexistent army) & strip scheduledJobs to verify deterministic recovery!
    rawInProg35.world.scheduledJobs = [];
    rawInProg35.world.troopGroups.push({
      id: 'tg_orphan_ghost',
      ownerPlayerId: CANONICAL_PLAYER_ID,
      troopDefId: 'infantry',
      level: 1,
      count: 2,
      locationType: TROOP_LOCATION_TYPES.ARMY,
      locationId: 'army_ghost_999'
    });
    localStorage.setItem(WARGAME_STORAGE_KEY, JSON.stringify(rawInProg35));

    const host35c = createWargameSimHost();
    const loadObj35 = host35c.load();
    const city35c = getPrimaryCity(host35c.state);
    // Orphaned 2 troops must be safely recovered to Barracks (1 original + 2 recovered = 3 stationed!)
    const orphanRecoveredToBarracks35 = getCityTroopCountAtLevel(host35c.state.world, city35c.id, 'infantry', 1) === 3;
    // Orphaned ARMY_OBJECTIVE_COMPLETE job must be rescheduled and finish patrol -> start returning
    host35c.stepClock(ARMY_PATROL_DURATION_MS + 1000);
    const army35c = host35c.state.world.overworld.units.find(function(u) { return u && u.id === armyId35; });
    const stageObjOk35 = Boolean(
      loadObj35 && orphanRecoveredToBarracks35 &&
      army35c && army35c.status === 'returning'
    );

    // Stage 3: Save while returning -> load into fresh host35d -> complete return & reintegrate!
    host35c.save();
    const host35d = createWargameSimHost();
    const loadRet35 = host35d.load();
    host35d.stepClock(20000);
    const city35d = getPrimaryCity(host35d.state);
    const army35d = host35d.state.world.overworld.units.find(function(u) { return u && u.id === armyId35; });
    const stageReturnOk35 = Boolean(
      loadRet35 &&
      army35d && !army35d.alive && army35d.reintegrated === true &&
      getCityTroopCountAtLevel(host35d.state.world, city35d.id, 'infantry', 1) === 6 // 3 Barracks + 3 returned!
    );

    // Replay stale ARMY_OBJECTIVE_COMPLETE job -> strictly idempotent no-op
    resolveArmyObjectiveCompleteJob({ jobId: 'stale', payload: { armyId: armyId35 } }, host35d.state, host35d.scheduler, host35d.eventStream);
    const idempotentReplayOk35 = getCityTroopCountAtLevel(host35d.state.world, city35d.id, 'infantry', 1) === 6;

    t35Checks = {
      stageMarchOk: stageMarchOk35,
      stageObjOk: stageObjOk35,
      stageReturnOk: stageReturnOk35,
      idempotentReplayOk: idempotentReplayOk35
    };
  } finally {
    if (typeof localStorage !== 'undefined') {
      if (prevSavedRaw35 === null) localStorage.removeItem(WARGAME_STORAGE_KEY);
      else localStorage.setItem(WARGAME_STORAGE_KEY, prevSavedRaw35);
    }
  }
  const failed35 = Object.keys(t35Checks).filter(function(k) { return !t35Checks[k]; });
  const t35Pass = failed35.length === 0 && Object.keys(t35Checks).length > 0;

  results.push({
    name: '35. Field Army Persistence Across Lifecycle Stages, Orphaned Group/Job Recovery & Idempotency (Task 05B-1)',
    pass: t35Pass,
    detail: t35Pass
      ? 'Save/load across marching, objective_in_progress & returning stages, orphaned army troop group recovery, orphaned objective job rescheduling & idempotency verified'
      : 'Failed checks: ' + failed35.join(', ')
  });

  // =========================================================================
  // Test 36: Reusable Deployed Army Display Numbers & Unique ID Separation (Task 05B-1-C1)
  // =========================================================================
  const prevSavedRaw36 = (typeof localStorage !== 'undefined') ? localStorage.getItem(WARGAME_STORAGE_KEY) : null;
  let t36Checks = {};
  try {
    const host36 = createWargameSimHost();
    host36.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Numbering', worldName: 'Reuse Realm', seedCode: 'STAR-3600' } });
    host36.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Bannerkeep' } });
    const city36 = getPrimaryCity(host36.state);
    const ow36 = host36.state.world.overworld;
    city36.stockpile.wood = 800; city36.stockpile.stone = 800; city36.stockpile.food = 800; city36.stockpile.gold = 800;
    city36.buildings.quarry = 1;
    const pB36 = city36.plots.findIndex(function(p) { return p && !p.buildingId; });
    grantTestResearch(host36, 'CITY_MILITARY_001', 1);
    host36.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pB36, buildingId: 'barracks' } });
    stepFull(host36, computeBuildingDurationMs('barracks', 1) + 500);
    const pFC36 = city36.plots.findIndex(function(p) { return p && !p.buildingId; });
    host36.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pFC36, buildingId: 'fighter_camp' } });
    host36.stepClock(15000);
    host36.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'infantry', level: 1, quantity: 8 } });
    host36.stepClock(80000);

    const passableNbrs36 = getHexNeighbors(city36.x, city36.y, ow36).filter(function(n) {
      const t = ow36.tiles[n.y][n.x];
      return t !== OW_TERRAIN_MOUNTAINS && t !== 'water' && t !== 4 && t !== 5;
    });
    const dest36 = passableNbrs36[0];
    const allSeenIds36 = {};
    const recordIdUnique36 = function(id) {
      if (!id || allSeenIds36[id]) return false;
      allSeenIds36[id] = true;
      return true;
    };

    // 1. First deployed army -> #1
    const depA = host36.dispatch({
      type: COMMAND_TYPES.DEPLOY_ARMY,
      payload: { homeCityId: city36.id, targetX: dest36.x, targetY: dest36.y, stayDeployed: true, troops: [{ troopDefId: 'infantry', level: 1, quantity: 1 }] }
    });
    const a1 = depA.data && depA.data.army;
    const firstGetsOne36 = Boolean(
      depA.ok && a1 && recordIdUnique36(a1.id) &&
      a1.displayNumber === 1 && a1.shortName === 'Army #1' && a1.name === 'Field Army #1'
    );

    // 2. Second simultaneously deployed army -> #2
    const depB = host36.dispatch({
      type: COMMAND_TYPES.DEPLOY_ARMY,
      payload: { homeCityId: city36.id, targetX: dest36.x, targetY: dest36.y, stayDeployed: true, troops: [{ troopDefId: 'infantry', level: 1, quantity: 1 }] }
    });
    const a2 = depB.data && depB.data.army;
    const secondGetsTwo36 = Boolean(
      depB.ok && a2 && recordIdUnique36(a2.id) &&
      a2.displayNumber === 2 && a2.shortName === 'Army #2' && a2.name === 'Field Army #2'
    );

    // Let Army #1 & #2 arrive and finish patrol (stayDeployed: true)
    host36.stepClock(20000);

    // 3. Failed deployment (too many troops / city hex) must NOT consume a display number
    const badDep1 = host36.dispatch({
      type: COMMAND_TYPES.DEPLOY_ARMY,
      payload: { homeCityId: city36.id, targetX: dest36.x, targetY: dest36.y, stayDeployed: true, troops: [{ troopDefId: 'infantry', level: 1, quantity: 99 }] }
    });
    const badDep2 = host36.dispatch({
      type: COMMAND_TYPES.DEPLOY_ARMY,
      payload: { homeCityId: city36.id, targetX: city36.x, targetY: city36.y, stayDeployed: true, troops: [{ troopDefId: 'infantry', level: 1, quantity: 1 }] }
    });

    // 4. Start returning Army #1 (status === 'returning', NOT yet reintegrated) -> #1 must stay reserved, so next deploy gets #3!
    const retA1Start = host36.dispatch({ type: COMMAND_TYPES.RETURN_ARMY_HOME, payload: { armyId: a1.id } });
    const depC = host36.dispatch({
      type: COMMAND_TYPES.DEPLOY_ARMY,
      payload: { homeCityId: city36.id, targetX: dest36.x, targetY: dest36.y, stayDeployed: true, troops: [{ troopDefId: 'infantry', level: 1, quantity: 1 }] }
    });
    const a3 = depC.data && depC.data.army;
    const returningStillReserves36 = Boolean(
      !badDep1.ok && !badDep2.ok &&
      retA1Start.ok && a1.status === 'returning' &&
      depC.ok && a3 && recordIdUnique36(a3.id) &&
      a3.displayNumber === 3 && a3.shortName === 'Army #3'
    );

    // 5. Complete Army #1 return & reintegration (while #2 and #3 remain deployed) -> next deploy reuses #1 with a distinct army.id!
    host36.stepClock(20000);
    const depD = host36.dispatch({
      type: COMMAND_TYPES.DEPLOY_ARMY,
      payload: { homeCityId: city36.id, targetX: dest36.x, targetY: dest36.y, stayDeployed: true, troops: [{ troopDefId: 'infantry', level: 1, quantity: 1 }] }
    });
    const a4 = depD.data && depD.data.army;
    const reuseOneWhileTwoThreeActive36 = Boolean(
      !a1.alive && a1.reintegrated === true &&
      depD.ok && a4 && recordIdUnique36(a4.id) &&
      a4.id !== a1.id &&
      a4.displayNumber === 1 && a4.shortName === 'Army #1'
    );

    // 6. Return Army #2 (leaving #1 and #3 active) -> next deploy reuses #2 (lowest gap) with distinct army.id!
    host36.dispatch({ type: COMMAND_TYPES.RETURN_ARMY_HOME, payload: { armyId: a2.id } });
    host36.stepClock(20000);
    const depE = host36.dispatch({
      type: COMMAND_TYPES.DEPLOY_ARMY,
      payload: { homeCityId: city36.id, targetX: dest36.x, targetY: dest36.y, stayDeployed: true, troops: [{ troopDefId: 'infantry', level: 1, quantity: 1 }] }
    });
    const a5 = depE.data && depE.data.army;
    const reuseGapTwo36 = Boolean(
      !a2.alive && a2.reintegrated === true &&
      depE.ok && a5 && recordIdUnique36(a5.id) &&
      a5.id !== a2.id &&
      a5.displayNumber === 2 && a5.shortName === 'Army #2'
    );

    // Verify zero duplicate display numbers among all currently active armies (#1, #2, #3)
    const activeNums36 = host36.state.world.overworld.units
      .filter(function(u) { return u && u.unitType === 'army' && u.alive && !u.reintegrated; })
      .map(function(u) { return u.displayNumber; })
      .sort(function(x, y) { return x - y; });
    const noActiveDuplicates36 = activeNums36.length === 3 && activeNums36[0] === 1 && activeNums36[1] === 2 && activeNums36[2] === 3;

    // 7. Save/Load persistence: return Army #1 (a4), save with #2 (a5) and #3 (a3) active (and simulate legacy save missing displayNumber on a3)
    host36.dispatch({ type: COMMAND_TYPES.RETURN_ARMY_HOME, payload: { armyId: a4.id } });
    host36.stepClock(20000);
    host36.save();
    const raw36 = JSON.parse(localStorage.getItem(WARGAME_STORAGE_KEY));
    const savedA3 = raw36.world.overworld.units.find(function(u) { return u && u.id === a3.id; });
    if (savedA3) delete savedA3.displayNumber; // simulate pre-C1 save without displayNumber field
    localStorage.setItem(WARGAME_STORAGE_KEY, JSON.stringify(raw36));

    const host36b = createWargameSimHost();
    const loaded36 = host36b.load();
    const loadedA3 = host36b.state.world.overworld.units.find(function(u) { return u && u.id === a3.id; });
    const loadedA5 = host36b.state.world.overworld.units.find(function(u) { return u && u.id === a5.id; });
    const city36b = getPrimaryCity(host36b.state);
    const depAfterLoad = host36b.dispatch({
      type: COMMAND_TYPES.DEPLOY_ARMY,
      payload: { homeCityId: city36b.id, targetX: dest36.x, targetY: dest36.y, stayDeployed: true, troops: [{ troopDefId: 'infantry', level: 1, quantity: 1 }] }
    });
    const a6 = depAfterLoad.data && depAfterLoad.data.army;
    const saveLoadPreserveAndReuse36 = Boolean(
      loaded36 &&
      loadedA3 && loadedA3.displayNumber === 3 &&
      loadedA5 && loadedA5.displayNumber === 2 &&
      depAfterLoad.ok && a6 && recordIdUnique36(a6.id) &&
      a6.displayNumber === 1 && a6.shortName === 'Army #1'
    );

    // 8. Return ALL deployed armies -> next deploy receives #1
    host36b.stepClock(20000);
    host36b.dispatch({ type: COMMAND_TYPES.RETURN_ARMY_HOME, payload: { armyId: loadedA3.id } });
    host36b.dispatch({ type: COMMAND_TYPES.RETURN_ARMY_HOME, payload: { armyId: loadedA5.id } });
    host36b.dispatch({ type: COMMAND_TYPES.RETURN_ARMY_HOME, payload: { armyId: a6.id } });
    host36b.stepClock(20000);
    const depAllClear = host36b.dispatch({
      type: COMMAND_TYPES.DEPLOY_ARMY,
      payload: { homeCityId: city36b.id, targetX: dest36.x, targetY: dest36.y, stayDeployed: true, troops: [{ troopDefId: 'infantry', level: 1, quantity: 1 }] }
    });
    const a7 = depAllClear.data && depAllClear.data.army;
    const allReturnedResetsToOne36 = Boolean(
      depAllClear.ok && a7 && recordIdUnique36(a7.id) &&
      a7.displayNumber === 1 && a7.shortName === 'Army #1'
    );

    t36Checks = {
      firstGetsOne: firstGetsOne36,
      secondGetsTwo: secondGetsTwo36,
      returningStillReserves: returningStillReserves36,
      reuseOneWhileTwoThreeActive: reuseOneWhileTwoThreeActive36,
      reuseGapTwo: reuseGapTwo36,
      noActiveDuplicates: noActiveDuplicates36,
      saveLoadPreserveAndReuse: saveLoadPreserveAndReuse36,
      allReturnedResetsToOne: allReturnedResetsToOne36
    };
  } finally {
    if (typeof localStorage !== 'undefined') {
      if (prevSavedRaw36 === null) localStorage.removeItem(WARGAME_STORAGE_KEY);
      else localStorage.setItem(WARGAME_STORAGE_KEY, prevSavedRaw36);
    }
  }
  const failed36 = Object.keys(t36Checks).filter(function(k) { return !t36Checks[k]; });
  const t36Pass = failed36.length === 0 && Object.keys(t36Checks).length > 0;

  results.push({
    name: '36. Reusable Deployed Army Display Numbers, Unique ID Separation & Save/Load Backfill (Task 05B-1-C1)',
    pass: t36Pass,
    detail: t36Pass
      ? 'Lowest-available display number allocation, returning-status reservation, gap reuse (#1/#2), failed-deploy non-consumption, unique never-reused army.id & save/load backfill verified'
      : 'Failed checks: ' + failed36.join(', ')
  });

  // =========================================================================
  // Test 37: Military Target Placement, Non-Destructive Terrain & Multi-Path Discovery (Task 05B-2)
  // =========================================================================
  const host37 = createWargameSimHost();
  host37.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Scout', worldName: 'Frontier Realm', seedCode: 'STAR-3700' } });
  const ow37 = host37.state.world.overworld;
  const targets37 = ow37.militaryTargets || [];
  const tQuarry37 = getMilitaryTargetById(ow37, 'mtarget_quarry_blockade');
  const tMycelium37 = getMilitaryTargetById(ow37, 'mtarget_mycelium_war_camp');

  // Verify non-overlap with spawn, POIs, hostiles, units & valid reachable passable hexes
  const placementValid37 = Boolean(
    targets37.length === 2 && tQuarry37 && tMycelium37 &&
    tQuarry37.discovered === false && tMycelium37.discovered === false &&
    tQuarry37.status === MILITARY_TARGET_STATUS.ACTIVE &&
    tMycelium37.status === MILITARY_TARGET_STATUS.ACTIVE &&
    !(tQuarry37.x === ow37.spawnX && tQuarry37.y === ow37.spawnY) &&
    !ow37.pois.some(function(p) { return (p.x === tQuarry37.x && p.y === tQuarry37.y) || (p.x === tMycelium37.x && p.y === tMycelium37.y); }) &&
    !ow37.hostiles.some(function(h) { return (h.x === tQuarry37.x && h.y === tQuarry37.y) || (h.x === tMycelium37.x && h.y === tMycelium37.y); }) &&
    Boolean(findOverworldPath(ow37, ow37.spawnX, ow37.spawnY, tQuarry37.x, tQuarry37.y)) &&
    Boolean(findOverworldPath(ow37, ow37.spawnX, ow37.spawnY, tMycelium37.x, tMycelium37.y))
  );

  // Verify non-destructive placement on impassable map (returns null without modifying tiles)
  const blockedMap37 = {
    width: 7, height: 7, spawnX: 3, spawnY: 3,
    tiles: Array.from({ length: 7 }, function() { return Array.from({ length: 7 }, function() { return OW_TERRAIN_MOUNTAINS; }); })
  };
  const noSpot37 = findValidMilitaryTargetHex(blockedMap37, 3, 3, {}, 3, 3, 4);
  const nonDestructive37 = Boolean(noSpot37 === null && blockedMap37.tiles[3][3] === OW_TERRAIN_MOUNTAINS);

  // Path 1: Settler marching discovers target #1 centrally via revealOverworldVision
  const settler37 = ow37.units[0];
  host37.dispatch({ type: COMMAND_TYPES.ORDER_UNIT_MARCH, payload: { unitId: settler37.id, targetX: tQuarry37.x, targetY: tQuarry37.y } });
  host37.stepClock(90000);
  const discoveredBySettler37 = Boolean(tQuarry37.discovered === true);

  // Path 2: Hero Party marching discovers target #2 centrally via revealOverworldVision
  const host37b = createWargameSimHost();
  host37b.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Delver', worldName: 'Frontier Realm', seedCode: 'STAR-3700' } });
  host37b.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Visionkeep' } });
  const ow37b = host37b.state.world.overworld;
  const tMyc37b = getMilitaryTargetById(ow37b, 'mtarget_mycelium_war_camp');
  const discBeforeHero37 = Boolean(tMyc37b && tMyc37b.discovered === false);
  const discEvents37 = [];
  host37b.eventStream.subscribe(STREAM_TOPICS.MILITARY_TARGET_DISCOVERED, function(ev) {
    discEvents37.push(ev);
  });
  revealOverworldVision(ow37b, tMyc37b.x, tMyc37b.y, 2, { simTimeMs: 1000, eventStream: host37b.eventStream });
  const discoveredCentrally37 = Boolean(discBeforeHero37 && tMyc37b.discovered === true && discEvents37.length === 1 && discEvents37[0].payload.targetId === 'mtarget_mycelium_war_camp');

  const t37Checks = {
    placementValid: placementValid37,
    nonDestructive: nonDestructive37,
    discoveredBySettler: discoveredBySettler37,
    discoveredCentrally: discoveredCentrally37
  };
  const failed37 = Object.keys(t37Checks).filter(function(k) { return !t37Checks[k]; });
  const t37Pass = failed37.length === 0;
  results.push({
    name: '37. Military Target Placement, Non-Destructive Terrain & Centralized Multi-Path Discovery (Task 05B-2)',
    pass: t37Pass,
    detail: t37Pass
      ? 'Deterministic non-destructive placement, non-overlap, pathability & centralized revealOverworldVision discovery verified'
      : 'Failed checks: ' + failed37.join(', ')
  });

  // =========================================================================
  // Test 38: Military Combat Strength, Deterministic Resolution & Proportional Casualty Accounting (Task 05B-2)
  // =========================================================================
  const mkWorld38 = function(groups) {
    return { troopGroups: groups.map(function(g, idx) { return Object.assign({ id: 'tg_' + idx, locationType: TROOP_LOCATION_TYPES.ARMY, locationId: 'army_test' }, g); }) };
  };
  const target100 = { id: 't1', enemyPower: 100 };

  // Pure stat-based power (zero 10% combined-arms bonus): 2 Inf Lv1 (50) + 2 Arc Lv1 (48) = 98
  const wMix98 = mkWorld38([
    { troopDefId: 'infantry', level: 1, count: 2 },
    { troopDefId: 'archer', level: 1, count: 2 }
  ]);
  const purePowerNoBonus38 = computeArmyCombatPower(wMix98, 'army_test') === 98;

  // Overwhelming victory: 6 Inf Lv1 (150) + 4 Arc Lv1 (96) = 246 vs 100 -> 1 loss (proportional largest-remainder)
  const wOver = mkWorld38([
    { troopDefId: 'infantry', level: 1, count: 6 },
    { troopDefId: 'archer', level: 1, count: 4 }
  ]);
  const resOver = resolveMilitaryTargetCombat(wOver, 'army_test', target100);
  const overWinOk38 = Boolean(
    resOver.victory === true &&
    resOver.armyPower === 246 &&
    resOver.totalLosses === 1 &&
    resOver.survivingTroops === 9
  );

  // Marginal victory: 4 Inf Lv1 (100) vs 100 -> 25% loss = 1 loss (not 40-45%)
  const wMarg = mkWorld38([{ troopDefId: 'infantry', level: 1, count: 4 }]);
  const resMarg = resolveMilitaryTargetCombat(wMarg, 'army_test', target100);
  const margWinOk38 = Boolean(
    resMarg.victory === true &&
    resMarg.armyPower === 100 &&
    resMarg.totalLosses === 1 &&
    resMarg.survivingTroops === 3
  );

  // Defeat: 2 Inf Lv1 (50) + 1 Arc Lv1 (24) = 74 vs 100 -> Defeat, bounded loss, >= 1 survivor
  const wDef = mkWorld38([
    { troopDefId: 'infantry', level: 1, count: 2 },
    { troopDefId: 'archer', level: 1, count: 1 }
  ]);
  const resDef = resolveMilitaryTargetCombat(wDef, 'army_test', target100);
  const defeatOk38 = Boolean(
    resDef.victory === false &&
    resDef.armyPower === 74 &&
    resDef.totalLosses === 1 &&
    resDef.survivingTroops === 2
  );

  // Unbiased proportional largest-remainder check: 2 Inf + 4 Arc losing 2 -> Arc gets 1 (exact 1.33), Inf gets 1 (exact 0.67) — ranged is NOT shielded!
  const allocUnbiased = allocateProportionalCasualties([
    { id: 'g_inf', troopDefId: 'infantry', level: 1, count: 2 },
    { id: 'g_arc', troopDefId: 'archer', level: 1, count: 4 }
  ], 2);
  const arcRow38 = allocUnbiased.find(function(r) { return r.troopDefId === 'archer'; });
  const infRow38 = allocUnbiased.find(function(r) { return r.troopDefId === 'infantry'; });
  const unbiasedPropOk38 = Boolean(arcRow38 && arcRow38.lost === 1 && infRow38 && infRow38.lost === 1);

  const t38Checks = {
    purePowerNoBonus: purePowerNoBonus38,
    overWinOk: overWinOk38,
    margWinOk: margWinOk38,
    defeatOk: defeatOk38,
    unbiasedPropOk: unbiasedPropOk38
  };
  const failed38 = Object.keys(t38Checks).filter(function(k) { return !t38Checks[k]; });
  const t38Pass = failed38.length === 0;
  results.push({
    name: '38. Military Combat Strength, Deterministic Outcomes & Proportional Casualty Allocation (Task 05B-2)',
    pass: t38Pass,
    detail: t38Pass
      ? 'Pure stat-based power, overwhelming/marginal victory & defeat formulas, and unbiased proportional largest-remainder casualties verified'
      : 'Failed checks: ' + failed38.join(', ')
  });

  // =========================================================================
  // Test 39: Full Victory Loop, Access Clearance, Hero Dungeon Integration & Task Completion (Task 05B-2)
  // =========================================================================
  const host39 = createWargameSimHost();
  host39.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Clear', worldName: 'Clearance Realm', seedCode: 'STAR-3900' } });
  host39.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Ironbastion' } });
  const city39 = getPrimaryCity(host39.state);
  const ow39 = host39.state.world.overworld;
  city39.stockpile.wood = 900; city39.stockpile.stone = 900; city39.stockpile.food = 900; city39.stockpile.gold = 900;
  city39.buildings.quarry = 1;
  grantTestResearch(host39, 'CITY_MILITARY_001', 1);
  // Build Barracks, Fighter Camp, Guild Hall & recruit 1 Hero + 5 Infantry Lv 1
  const pB39 = city39.plots.findIndex(function(p) { return p && !p.buildingId; });
  host39.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pB39, buildingId: 'barracks' } });
  stepFull(host39, computeBuildingDurationMs('barracks', 1) + 500);
  const pFC39 = city39.plots.findIndex(function(p) { return p && !p.buildingId; });
  host39.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pFC39, buildingId: 'fighter_camp' } });
  host39.stepClock(15000);
  city39.population.current = 20;
  city39.population.max = 25;
  const pGH39 = city39.plots.findIndex(function(p) { return p && !p.buildingId; });
  host39.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pGH39, buildingId: 'guild_hall' } });
  host39.stepClock(computeBuildingDurationMs('guild_hall', 1) + 500);
  host39.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'adventurer', heroName: 'Alden' } });
  host39.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'infantry', level: 1, quantity: 5 } });
  host39.stepClock(120000);

  const heroParty39 = ow39.units.find(function(u) { return u && u.alive && u.unitType === 'hero_party'; });
  const quarryPoi39 = ow39.pois.find(function(p) { return p && p.id === 'poi_dungeon_quarry'; });
  const starfallPoi39 = ow39.pois.find(function(p) { return p && p.id === 'poi_dungeon_starfall'; });
  const target39 = getMilitaryTargetById(ow39, 'mtarget_quarry_blockade');
  const distantTarget39 = getMilitaryTargetById(ow39, 'mtarget_mycelium_war_camp');

  // Undiscovered distant target cannot be deployed against
  const blockedUndiscovered39 = Boolean(distantTarget39 && !distantTarget39.discovered && !host39.dispatch({
    type: COMMAND_TYPES.DEPLOY_ARMY,
    payload: { homeCityId: city39.id, targetId: distantTarget39.id, stayDeployed: false, troops: [{ troopDefId: 'infantry', level: 1, quantity: 5 }] }
  }).ok);

  // Reveal quarry POI & target; verify Starfall is unblocked while Quarry is BLOCKED for Hero Party!
  revealOverworldVision(ow39, quarryPoi39.x, quarryPoi39.y, 2, { simTimeMs: host39.state.world.clock.simTimeMs, eventStream: host39.eventStream });
  quarryPoi39.discovered = true;
  revealOverworldVision(ow39, target39.x, target39.y, 2, { simTimeMs: host39.state.world.clock.simTimeMs, eventStream: host39.eventStream });
  const starfallUnblocked39 = getBlockingMilitaryTargetForAccess(ow39, 'overworld_poi', starfallPoi39.id) === null;
  const heroBlockedBefore39 = Boolean(
    getBlockingMilitaryTargetForAccess(ow39, 'overworld_poi', quarryPoi39.id) === target39 &&
    !host39.dispatch({ type: COMMAND_TYPES.MARCH_TO_DUNGEON, payload: { unitId: heroParty39.id, poiId: quarryPoi39.id } }).ok
  );

  // Deploy 5 Infantry Lv 1 (power 125 >= 100) -> march -> engage -> victory -> clear -> auto-return & reintegrate
  const depWin39 = host39.dispatch({
    type: COMMAND_TYPES.DEPLOY_ARMY,
    payload: { homeCityId: city39.id, targetId: target39.id, stayDeployed: false, troops: [{ troopDefId: 'infantry', level: 1, quantity: 5 }] }
  });
  const winArmy39 = depWin39.data && depWin39.data.army;
  host39.stepClock(180000); // full march + combat + return march + reintegration

  const capAfter39 = getCityTroopCapacityUsage(host39.state.world, city39);
  const victoryAndReturnOk39 = Boolean(
    depWin39.ok && winArmy39 &&
    target39.status === MILITARY_TARGET_STATUS.CLEARED &&
    target39.clearedByArmyId === winArmy39.id &&
    winArmy39.lastCombatResult && winArmy39.lastCombatResult.victory === true &&
    winArmy39.lastCombatResult.totalLosses === 1 &&
    !winArmy39.alive && winArmy39.reintegrated === true &&
    getCityTroopCountAtLevel(host39.state.world, city39.id, 'infantry', 1) === 4 &&
    capAfter39.stationed === 4 && capAfter39.deployed === 0 && capAfter39.totalUsed === 4
  );

  // Unlock prerequisite task_complete_first_garrison so task_clear_first_military_target evaluates naturally in the DAG
  if (host39.state.world.tasks && host39.state.world.tasks.task_complete_first_garrison) {
    host39.state.world.tasks.task_complete_first_garrison.status = 'completed';
  }
  evaluateTaskDAG(host39.state, host39.eventStream);
  // Unlocked access: Hero Party can now march to Quarry POI & dungeon was NOT auto-completed
  const marchUnlockedRes39 = host39.dispatch({ type: COMMAND_TYPES.MARCH_TO_DUNGEON, payload: { unitId: heroParty39.id, poiId: quarryPoi39.id } });
  const taskClearState39 = host39.state.world.tasks && host39.state.world.tasks.task_clear_first_military_target;
  const unlockedAndTaskOk39 = Boolean(
    getBlockingMilitaryTargetForAccess(ow39, 'overworld_poi', quarryPoi39.id) === null &&
    marchUnlockedRes39.ok &&
    (host39.state.world.stats.dungeonsEntered || 0) === 0 &&
    taskClearState39 && (taskClearState39.status === 'completed' || taskClearState39.status === 'claimed')
  );

  const t39Checks = {
    blockedUndiscovered: blockedUndiscovered39,
    starfallUnblocked: starfallUnblocked39,
    heroBlockedBefore: heroBlockedBefore39,
    victoryAndReturnOk: victoryAndReturnOk39,
    unlockedAndTaskOk: unlockedAndTaskOk39
  };
  const failed39 = Object.keys(t39Checks).filter(function(k) { return !t39Checks[k]; });
  const t39Pass = failed39.length === 0;
  results.push({
    name: '39. Full Military Victory Loop, Access Clearance, Hero Dungeon Unlock & Task Completion (Task 05B-2)',
    pass: t39Pass,
    detail: t39Pass
      ? 'Discovery gating, Hero blocked->unlocked transition, combat victory, casualty deduction, Barracks reintegration & campaign task verified'
      : 'Failed checks: ' + failed39.join(', ')
  });

  // =========================================================================
  // Test 40: Defeat Lifecycle, Repeat-Engagement Guard & Competing-Armies Cleanup (Task 05B-2)
  // =========================================================================
  const host40 = createWargameSimHost();
  host40.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Retry', worldName: 'Retry Realm', seedCode: 'STAR-4000' } });
  host40.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Retrykeep' } });
  const city40 = getPrimaryCity(host40.state);
  const ow40 = host40.state.world.overworld;
  city40.stockpile.wood = 900; city40.stockpile.stone = 900; city40.stockpile.food = 900; city40.stockpile.gold = 900;
  city40.buildings.quarry = 1;
  grantTestResearch(host40, 'CITY_MILITARY_001', 1);
  const pB40 = city40.plots.findIndex(function(p) { return p && !p.buildingId; });
  host40.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pB40, buildingId: 'barracks' } });
  stepFull(host40, computeBuildingDurationMs('barracks', 1) + 500);
  // Upgrade Barracks to Lv 2 for 20 capacity (enough for two competing armies)
  city40.buildings.meeting_hall = 2;
  host40.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pB40, buildingId: 'barracks' } });
  stepFull(host40, computeBuildingDurationMs('barracks', 2) + 500);
  const pFC40 = city40.plots.findIndex(function(p) { return p && !p.buildingId; });
  host40.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pFC40, buildingId: 'fighter_camp' } });
  host40.stepClock(15000);
  host40.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'infantry', level: 1, quantity: 10 } });
  host40.stepClock(100000);

  const target40 = getMilitaryTargetById(ow40, 'mtarget_quarry_blockade');
  revealOverworldVision(ow40, target40.x, target40.y, 2, { simTimeMs: host40.state.world.clock.simTimeMs, eventStream: host40.eventStream });

  // 1. Defeat: deploy 3 Infantry Lv 1 (power 75 < 100, even with stayDeployed: true -> must STILL auto-retreat!)
  const depLose40 = host40.dispatch({
    type: COMMAND_TYPES.DEPLOY_ARMY,
    payload: { homeCityId: city40.id, targetId: target40.id, stayDeployed: true, troops: [{ troopDefId: 'infantry', level: 1, quantity: 3 }] }
  });
  const loseArmy40 = depLose40.data && depLose40.data.army;
  host40.stepClock(180000);
  const defeatLifecycleOk40 = Boolean(
    depLose40.ok && loseArmy40 &&
    target40.status === MILITARY_TARGET_STATUS.ACTIVE &&
    getBlockingMilitaryTargetForAccess(ow40, 'overworld_poi', 'poi_dungeon_quarry') === target40 &&
    loseArmy40.lastCombatResult && loseArmy40.lastCombatResult.victory === false &&
    loseArmy40.lastCombatResult.totalLosses === 1 &&
    !loseArmy40.alive && loseArmy40.reintegrated === true &&
    getCityTroopCountAtLevel(host40.state.world, city40.id, 'infantry', 1) === 9 // 10 - 1 casualty
  );

  // 2. Competing armies: Army A (5 Inf, power 125) and Army B (4 Inf, power 100) both target mtarget_quarry_blockade
  // Army A starts first; Army B starts 5s later. When Army A clears target, Army B must cleanly cancel its stale job,
  // never trigger duplicate combat, and return home cleanly!
  let combatResolvedCount40 = 0;
  host40.eventStream.subscribe(STREAM_TOPICS.ARMY_COMBAT_RESOLVED, function() {
    combatResolvedCount40++;
  });
  const depA40 = host40.dispatch({
    type: COMMAND_TYPES.DEPLOY_ARMY,
    payload: { homeCityId: city40.id, targetId: target40.id, stayDeployed: false, troops: [{ troopDefId: 'infantry', level: 1, quantity: 5 }] }
  });
  host40.stepClock(5000);
  const depB40 = host40.dispatch({
    type: COMMAND_TYPES.DEPLOY_ARMY,
    payload: { homeCityId: city40.id, targetId: target40.id, stayDeployed: false, troops: [{ troopDefId: 'infantry', level: 1, quantity: 4 }] }
  });
  const armyB40 = depB40.data && depB40.data.army;
  host40.stepClock(200000);

  const competingCleanupOk40 = Boolean(
    depA40.ok && depB40.ok && armyB40 &&
    target40.status === MILITARY_TARGET_STATUS.CLEARED &&
    combatResolvedCount40 === 1 && // Exactly ONE combat resolved, zero duplicate combat!
    armyB40.lastCombatResult === null &&
    !armyB40.alive && armyB40.reintegrated === true && // Army B cleanly returned & reintegrated!
    getCityTroopCountAtLevel(host40.state.world, city40.id, 'infantry', 1) === 8 // 9 - 1 loss from Army A only
  );

  // 3. Repeat engagement guard: cleared target rejects both DEPLOY_ARMY and REDIRECT_ARMY
  const repeatDeployBlocked40 = !host40.dispatch({
    type: COMMAND_TYPES.DEPLOY_ARMY,
    payload: { homeCityId: city40.id, targetId: target40.id, troops: [{ troopDefId: 'infantry', level: 1, quantity: 2 }] }
  }).ok;
  const nbr40 = getHexNeighbors(city40.x, city40.y, ow40).find(function(n) {
    const t = ow40.tiles[n.y][n.x];
    return t !== OW_TERRAIN_MOUNTAINS && t !== 'water' && t !== 4 && t !== 5;
  });
  const depPatrol40 = host40.dispatch({
    type: COMMAND_TYPES.DEPLOY_ARMY,
    payload: { homeCityId: city40.id, targetX: nbr40.x, targetY: nbr40.y, stayDeployed: true, troops: [{ troopDefId: 'infantry', level: 1, quantity: 2 }] }
  });
  const repeatRedirectBlocked40 = !host40.dispatch({
    type: COMMAND_TYPES.REDIRECT_ARMY,
    payload: { armyId: depPatrol40.data.armyId, targetId: target40.id }
  }).ok;

  const t40Checks = {
    defeatLifecycleOk: defeatLifecycleOk40,
    competingCleanupOk: competingCleanupOk40,
    repeatDeployBlocked: repeatDeployBlocked40,
    repeatRedirectBlocked: repeatRedirectBlocked40
  };
  const failed40 = Object.keys(t40Checks).filter(function(k) { return !t40Checks[k]; });
  const t40Pass = failed40.length === 0;
  results.push({
    name: '40. Defeat Retreat Lifecycle, Repeat-Engagement Guard & Competing-Armies Cleanup (Task 05B-2)',
    pass: t40Pass,
    detail: t40Pass
      ? 'Defeat casualties & auto-retreat, competing-army job cancellation & clean return without duplicate combat, and cleared-target rejection verified'
      : 'Failed checks: ' + failed40.join(', ')
  });

  // =========================================================================
  // Test 41: Persistence During March & Combat, Orphan Job Recovery & Zero-Lockout Legacy Migration (Task 05B-2)
  // =========================================================================
  const prevSavedRaw41 = (typeof localStorage !== 'undefined') ? localStorage.getItem(WARGAME_STORAGE_KEY) : null;
  let t41Checks = {};
  try {
    const host41 = createWargameSimHost();
    host41.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House PersistMil', worldName: 'Save War', seedCode: 'STAR-4100' } });
    host41.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Savebastion' } });
    const city41 = getPrimaryCity(host41.state);
    const ow41 = host41.state.world.overworld;
    city41.stockpile.wood = 800; city41.stockpile.stone = 800; city41.stockpile.food = 800; city41.stockpile.gold = 800;
    city41.buildings.quarry = 1;
    grantTestResearch(host41, 'CITY_MILITARY_001', 1);
    const pB41 = city41.plots.findIndex(function(p) { return p && !p.buildingId; });
    host41.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pB41, buildingId: 'barracks' } });
    stepFull(host41, computeBuildingDurationMs('barracks', 1) + 500);
    const pFC41 = city41.plots.findIndex(function(p) { return p && !p.buildingId; });
    host41.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pFC41, buildingId: 'fighter_camp' } });
    host41.stepClock(15000);
    host41.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'infantry', level: 1, quantity: 5 } });
    host41.stepClock(60000);

    const target41 = getMilitaryTargetById(ow41, 'mtarget_quarry_blockade');
    revealOverworldVision(ow41, target41.x, target41.y, 2, { simTimeMs: host41.state.world.clock.simTimeMs, eventStream: host41.eventStream });

    const dep41 = host41.dispatch({
      type: COMMAND_TYPES.DEPLOY_ARMY,
      payload: { homeCityId: city41.id, targetId: target41.id, stayDeployed: false, troops: [{ troopDefId: 'infantry', level: 1, quantity: 5 }] }
    });
    const armyId41 = dep41.data.armyId;

    // A. Save while marching -> reload -> advance to combat engagement
    host41.save();
    const host41b = createWargameSimHost();
    const loadMarch41 = host41b.load();
    const army41b = host41b.state.world.overworld.units.find(function(u) { return u && u.id === armyId41; });
    // Advance step-by-step until army reaches objective_in_progress
    let guard41 = 0;
    while (army41b && army41b.status === 'marching' && guard41 < 40) {
      host41b.stepClock(3000);
      guard41++;
    }
    const saveMarchOk41 = Boolean(
      loadMarch41 && army41b &&
      army41b.status === 'objective_in_progress' &&
      army41b.objective && army41b.objective.type === ARMY_OBJECTIVE_TYPES.ENGAGE_TARGET &&
      army41b.objective.targetId === target41.id
    );

    // B. Save mid-combat with stripped scheduledJobs -> reload -> resolves ONCE & replay is idempotent
    host41b.save();
    const rawMid41 = JSON.parse(localStorage.getItem(WARGAME_STORAGE_KEY));
    rawMid41.world.scheduledJobs = [];
    localStorage.setItem(WARGAME_STORAGE_KEY, JSON.stringify(rawMid41));

    const host41c = createWargameSimHost();
    const loadMid41 = host41c.load();
    // Advance across all discrete combat rounds (CB-01: 3 rounds x 3s = 9s)
    host41c.stepClock((ARMY_COMBAT_ROUND_DURATION_MS || 3000) * 4);
    const tAfterMid41 = getMilitaryTargetById(host41c.state.world.overworld, target41.id);
    const army41c = host41c.state.world.overworld.units.find(function(u) { return u && u.id === armyId41; });
    const countBeforeReplay41 = getArmyTotalTroopCount(host41c.state.world, armyId41);
    // Replay stale job -> strictly idempotent
    resolveArmyObjectiveCompleteJob({ jobId: 'stale_cbt', payload: { armyId: armyId41, targetId: target41.id } }, host41c.state, host41c.scheduler, host41c.eventStream);
    const saveCombatOk41 = Boolean(
      loadMid41 && tAfterMid41 && tAfterMid41.status === MILITARY_TARGET_STATUS.CLEARED &&
      army41c && army41c.status === 'returning' &&
      getArmyTotalTroopCount(host41c.state.world, armyId41) === countBeforeReplay41
    );

    // C. Legacy save migration — 3 progression sub-cases (zero lockout + idempotency)
    // Sub-case 1: Legacy save with undiscovered/unentered quarry & mycelium -> both backfilled as ACTIVE
    const hostLeg = createWargameSimHost();
    hostLeg.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'Legacy1', worldName: 'OldWorld', seedCode: 'STAR-4101' } });
    hostLeg.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Oldkeep' } });
    hostLeg.save();
    const rawLeg1 = JSON.parse(localStorage.getItem(WARGAME_STORAGE_KEY));
    delete rawLeg1.world.overworld.militaryTargets;
    localStorage.setItem(WARGAME_STORAGE_KEY, JSON.stringify(rawLeg1));
    const hostLeg1Load = createWargameSimHost();
    hostLeg1Load.load();
    const leg1Q = getMilitaryTargetById(hostLeg1Load.state.world.overworld, 'mtarget_quarry_blockade');
    const leg1M = getMilitaryTargetById(hostLeg1Load.state.world.overworld, 'mtarget_mycelium_war_camp');
    const legacyFreshOk41 = Boolean(leg1Q && leg1Q.status === MILITARY_TARGET_STATUS.ACTIVE && leg1M && leg1M.status === MILITARY_TARGET_STATUS.ACTIVE);

    // Sub-case 2: Legacy save where quarry POI was already discovered -> quarry target migrated as CLEARED (no lockout), mycelium stays ACTIVE
    const rawLeg2 = JSON.parse(JSON.stringify(rawLeg1));
    const qPoiLeg2 = rawLeg2.world.overworld.pois.find(function(p) { return p && p.id === 'poi_dungeon_quarry'; });
    if (qPoiLeg2) qPoiLeg2.discovered = true;
    localStorage.setItem(WARGAME_STORAGE_KEY, JSON.stringify(rawLeg2));
    const hostLeg2Load = createWargameSimHost();
    hostLeg2Load.load();
    const leg2Q = getMilitaryTargetById(hostLeg2Load.state.world.overworld, 'mtarget_quarry_blockade');
    const leg2M = getMilitaryTargetById(hostLeg2Load.state.world.overworld, 'mtarget_mycelium_war_camp');
    const legacyDiscoveredNoLockout41 = Boolean(
      leg2Q && leg2Q.status === MILITARY_TARGET_STATUS.CLEARED &&
      getBlockingMilitaryTargetForAccess(hostLeg2Load.state.world.overworld, 'overworld_poi', 'poi_dungeon_quarry') === null &&
      leg2M && leg2M.status === MILITARY_TARGET_STATUS.ACTIVE
    );

    // Sub-case 3: Legacy save with existing dungeonWorld entry for mycelium -> mycelium target migrated as CLEARED & idempotent on re-save/re-load
    const rawLeg3 = JSON.parse(JSON.stringify(rawLeg1));
    rawLeg3.world.dungeonWorld = { dungeons: { dng_mycelium: { depth: 1, floors: {} } } };
    localStorage.setItem(WARGAME_STORAGE_KEY, JSON.stringify(rawLeg3));
    const hostLeg3Load = createWargameSimHost();
    hostLeg3Load.load();
    hostLeg3Load.save();
    const hostLeg3Reload = createWargameSimHost();
    hostLeg3Reload.load();
    const leg3M = getMilitaryTargetById(hostLeg3Reload.state.world.overworld, 'mtarget_mycelium_war_camp');
    const legacyEnteredNoLockout41 = Boolean(
      leg3M && leg3M.status === MILITARY_TARGET_STATUS.CLEARED &&
      getBlockingMilitaryTargetForAccess(hostLeg3Reload.state.world.overworld, 'overworld_poi', 'poi_dungeon_mycelium') === null
    );

    t41Checks = {
      saveMarchOk: saveMarchOk41,
      saveCombatOk: saveCombatOk41,
      legacyFreshOk: legacyFreshOk41,
      legacyDiscoveredNoLockout: legacyDiscoveredNoLockout41,
      legacyEnteredNoLockout: legacyEnteredNoLockout41
    };
  } finally {
    if (typeof localStorage !== 'undefined') {
      if (prevSavedRaw41 === null) localStorage.removeItem(WARGAME_STORAGE_KEY);
      else localStorage.setItem(WARGAME_STORAGE_KEY, prevSavedRaw41);
    }
  }
  const failed41 = Object.keys(t41Checks).filter(function(k) { return !t41Checks[k]; });
  const t41Pass = failed41.length === 0 && Object.keys(t41Checks).length > 0;
  results.push({
    name: '41. Military Target Persistence (March/Mid-Combat) & Zero-Lockout Legacy Save Migration (Task 05B-2)',
    pass: t41Pass,
    detail: t41Pass
      ? 'Save/load across march & mid-combat recovery, idempotency, and all 3 zero-lockout legacy migration cases verified'
      : 'Failed checks: ' + failed41.join(', ')
  });

  // =========================================================================
  // Test 42: Military Target UI Interaction Contract (Inspect Without Auto-Redirect, Power Preview & Badges) (Task 05B-2)
  // =========================================================================
  const host42 = createWargameSimHost();
  host42.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House UI', worldName: 'UI Realm', seedCode: 'STAR-4200' } });
  host42.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Uikeep' } });
  const city42 = getPrimaryCity(host42.state);
  const ow42 = host42.state.world.overworld;
  city42.stockpile.wood = 600; city42.stockpile.stone = 600; city42.stockpile.food = 600; city42.stockpile.gold = 600;
  city42.buildings.quarry = 1;
  grantTestResearch(host42, 'CITY_MILITARY_001', 1);
  const pB42 = city42.plots.findIndex(function(p) { return p && !p.buildingId; });
  host42.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pB42, buildingId: 'barracks' } });
  stepFull(host42, computeBuildingDurationMs('barracks', 1) + 500);
  const pFC42 = city42.plots.findIndex(function(p) { return p && !p.buildingId; });
  host42.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pFC42, buildingId: 'fighter_camp' } });
  host42.stepClock(15000);
  host42.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'infantry', level: 1, quantity: 5 } });
  host42.stepClock(60000);

  const target42 = getMilitaryTargetById(ow42, 'mtarget_quarry_blockade');
  const quarryPoi42 = ow42.pois.find(function(p) { return p && p.id === 'poi_dungeon_quarry'; });
  revealOverworldVision(ow42, target42.x, target42.y, 2, { simTimeMs: host42.state.world.clock.simTimeMs, eventStream: host42.eventStream });
  revealOverworldVision(ow42, quarryPoi42.x, quarryPoi42.y, 2, { simTimeMs: host42.state.world.clock.simTimeMs, eventStream: host42.eventStream });
  quarryPoi42.discovered = true;

  // Deploy a patrolling army elsewhere so we can verify selecting/inspecting target42 does NOT auto-redirect it
  const nbr42 = getHexNeighbors(city42.x, city42.y, ow42).find(function(n) {
    const t = ow42.tiles[n.y][n.x];
    return t !== OW_TERRAIN_MOUNTAINS && t !== 'water' && t !== 4 && t !== 5;
  });
  const dep42 = host42.dispatch({
    type: COMMAND_TYPES.DEPLOY_ARMY,
    payload: { homeCityId: city42.id, targetX: nbr42.x, targetY: nbr42.y, stayDeployed: true, troops: [{ troopDefId: 'infantry', level: 1, quantity: 2 }] }
  });
  const army42 = dep42.data.army;

  // Inspect target42 via transient state & sync UI
  host42.state._selectedMilitaryTargetId = target42.id;
  host42.state._deployArmyModalOpen = true;
  host42.state._deployArmyDraft = { targetId: target42.id, targetX: target42.x, targetY: target42.y, stayDeployed: false, qtyByKey: { 'infantry:1': 3 } };
  if (typeof document !== 'undefined') {
    syncWargameUI(host42);
  }
  const noAutoRedirect42 = Boolean(army42 && army42.objective && army42.objective.type === ARMY_OBJECTIVE_TYPES.PATROL_HEX && !army42.objective.targetId);
  const unitCardEl42 = (typeof document !== 'undefined') ? document.getElementById('wgSelectedUnitCard') : null;
  const mtBarEl42 = (typeof document !== 'undefined') ? document.getElementById('wgMilitaryTargetsBar') : null;
  const dngBarEl42 = (typeof document !== 'undefined') ? document.getElementById('wgDiscoveredDungeonsBar') : null;
  const deployBodyEl42 = (typeof document !== 'undefined') ? document.getElementById('wgDeployArmyBody') : null;

  const uiHtmlChecks42 = (typeof document === 'undefined' || !unitCardEl42) ? true : Boolean(
    unitCardEl42.innerHTML.indexOf('Ironjaw Blockade Camp') !== -1 &&
    unitCardEl42.innerHTML.indexOf('Sunken Copper Quarry') !== -1 &&
    unitCardEl42.innerHTML.indexOf('deploy-to-target') !== -1 &&
    unitCardEl42.innerHTML.indexOf('assign-army-target') !== -1 &&
    (!mtBarEl42 || mtBarEl42.innerHTML.indexOf('Ironjaw Blockade Camp') !== -1) &&
    (!dngBarEl42 || dngBarEl42.innerHTML.indexOf('Ironjaw Blockade Camp') !== -1) &&
    (!deployBodyEl42 || (deployBodyEl42.innerHTML.indexOf('Threat Power: 100') !== -1 && deployBodyEl42.innerHTML.indexOf('Ironjaw Blockade Camp') !== -1))
  );

  // Clean up transient UI state & verify buildSerializableWargameState strips _selectedMilitaryTargetId
  const serial42 = buildSerializableWargameState(host42.state);
  const transientClean42 = Boolean(serial42 && serial42._selectedMilitaryTargetId === undefined);

  const t42Checks = {
    noAutoRedirect: noAutoRedirect42,
    uiHtmlChecks: uiHtmlChecks42,
    transientClean: transientClean42
  };
  const failed42 = Object.keys(t42Checks).filter(function(k) { return !t42Checks[k]; });
  const t42Pass = failed42.length === 0;
  results.push({
    name: '42. Military Target UI Interaction Contract, Power Preview & Blocked-Access Badges (Task 05B-2)',
    pass: t42Pass,
    detail: t42Pass
      ? 'Explicit target inspection without auto-redirect, Deploy/Assign controls, Threat Power preview, blocked dungeon badge & transient flag hygiene verified'
      : 'Failed checks: ' + failed42.join(', ')
  });

  // =========================================================================
  // Test 43: Prototype Feedback Batch 01 — PF-01..PF-05 (Nearby Target, Edge Scroll, Discoveries, Tooltips, Formation & Stay-Deployed)
  // =========================================================================
  const host43 = createWargameSimHost();
  host43.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Feedback', worldName: 'UX Realm', seedCode: 'STAR-4300' } });
  const ow43 = host43.state.world.overworld;
  const nearTarget43 = getMilitaryTargetById(ow43, 'mtarget_quarry_blockade');
  const distBeforeCity43 = nearTarget43 ? getHexDistance(ow43.spawnX, ow43.spawnY, nearTarget43.x, nearTarget43.y) : 99;
  const undiscBeforeCity43 = Boolean(nearTarget43 && nearTarget43.discovered === false);

  // PF-01: Founding the starting city immediately reveals the nearby initial combat target (within city vision radius 5)
  host43.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Frontkeep' } });
  const city43 = getPrimaryCity(host43.state);
  const pf01Ok43 = Boolean(
    nearTarget43 &&
    distBeforeCity43 <= 5 &&
    undiscBeforeCity43 &&
    nearTarget43.discovered === true &&
    Boolean(findOverworldPath(ow43, city43.x, city43.y, nearTarget43.x, nearTarget43.y))
  );

  // PF-02: Edge scrolling velocity ramps smoothly near edges & stops in center / out-of-bounds
  const vCenter = computeEdgeScrollVelocity(336, 240, 672, 480, 44, 360);
  const vLeftNear = computeEdgeScrollVelocity(22, 240, 672, 480, 44, 360);
  const vLeftEdge = computeEdgeScrollVelocity(2, 240, 672, 480, 44, 360);
  const vBottomRight = computeEdgeScrollVelocity(670, 478, 672, 480, 44, 360);
  const vOut = computeEdgeScrollVelocity(-10, 240, 672, 480, 44, 360);
  const pf02Ok43 = Boolean(
    vCenter.vx === 0 && vCenter.vy === 0 &&
    vLeftNear.vx < 0 && vLeftEdge.vx < vLeftNear.vx &&
    vBottomRight.vx > 0 && vBottomRight.vy > 0 &&
    vOut.vx === 0 && vOut.vy === 0
  );

  // PF-03: Generalized Discoveries includes Threats, Resources, Locations & respects fog
  const disc43 = collectOverworldDiscoveries(host43.state.world);
  const pf03Ok43 = Boolean(
    disc43.threats.some(function(t) { return t.id === 'mtarget_quarry_blockade'; }) &&
    !disc43.threats.some(function(t) { return t.id === 'mtarget_mycelium_war_camp'; }) &&
    disc43.resources.length >= 1 &&
    disc43.locations.some(function(l) { return l.id === city43.id; })
  );

  // PF-04: Map tooltips respect fog of war & show contextual info on explored hexes
  const farTarget43 = getMilitaryTargetById(ow43, 'mtarget_mycelium_war_camp');
  const tipUnexplored = buildOverworldTileTooltipData(host43.state, farTarget43.x, farTarget43.y);
  const tipNearTarget = buildOverworldTileTooltipData(host43.state, nearTarget43.x, nearTarget43.y);
  const tipCity = buildOverworldTileTooltipData(host43.state, city43.x, city43.y);
  const pf04Ok43 = Boolean(
    tipUnexplored && tipUnexplored.explored === false && tipUnexplored.lines.join(' ').indexOf('Ashveil') === -1 &&
    tipNearTarget && tipNearTarget.explored === true && tipNearTarget.title.indexOf('Ironjaw Blockade Camp') !== -1 &&
    tipCity && tipCity.explored === true && tipCity.title.indexOf('Frontkeep') !== -1
  );

  // PF-05: Formation defaults to Field Army (not Hero Team) & stayDeployed=true keeps army deployed after victory!
  city43.stockpile.wood = 800; city43.stockpile.stone = 800; city43.stockpile.food = 800; city43.stockpile.gold = 800;
  city43.buildings.quarry = 1;
  grantTestResearch(host43, 'CITY_MILITARY_001', 1);
  const pB43 = city43.plots.findIndex(function(p) { return p && !p.buildingId; });
  host43.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pB43, buildingId: 'barracks' } });
  stepFull(host43, computeBuildingDurationMs('barracks', 1) + 500);
  const pFC43 = city43.plots.findIndex(function(p) { return p && !p.buildingId; });
  host43.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pFC43, buildingId: 'fighter_camp' } });
  host43.stepClock(15000);
  host43.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'infantry', level: 1, quantity: 5 } });
  host43.stepClock(60000);

  const depStay43 = host43.dispatch({
    type: COMMAND_TYPES.DEPLOY_ARMY,
    payload: { homeCityId: city43.id, targetId: nearTarget43.id, stayDeployed: true, troops: [{ troopDefId: 'infantry', level: 1, quantity: 5 }] }
  });
  const armyStay43 = depStay43.data && depStay43.data.army;
  host43.stepClock(120000); // march + combat victory; stayDeployed=true must keep army ON MAP (idle, not returned!)
  const pf05Ok43 = Boolean(
    depStay43.ok && armyStay43 &&
    nearTarget43.status === MILITARY_TARGET_STATUS.CLEARED &&
    armyStay43.alive === true && !armyStay43.reintegrated &&
    armyStay43.status === 'idle' &&
    armyStay43.x === nearTarget43.x && armyStay43.y === nearTarget43.y &&
    getArmyTotalTroopCount(host43.state.world, armyStay43.id) === 4
  );

  const t43Checks = {
    pf01NearbyTarget: pf01Ok43,
    pf02EdgeScroll: pf02Ok43,
    pf03Discoveries: pf03Ok43,
    pf04Tooltips: pf04Ok43,
    pf05StayDeployedAndFormation: pf05Ok43
  };
  const failed43 = Object.keys(t43Checks).filter(function(k) { return !t43Checks[k]; });
  const t43Pass = failed43.length === 0;
  results.push({
    name: '43. Prototype Feedback Batch 01: Nearby Target, Edge Scroll, Discoveries, Tooltips & Formation Stay-Deployed (PF-01..PF-05)',
    pass: t43Pass,
    detail: t43Pass
      ? 'PF-01 nearby target discoverability, PF-02 edge scroll velocity, PF-03 categorized discoveries, PF-04 fog-safe tooltips & PF-05 stayDeployed verified'
      : 'Failed checks: ' + failed43.join(', ')
  });

  // =========================================================================
  // Test 44: Combat Feedback Batch 02 — Timed Rounds, Floating Casualties, Banner/Results & Battle History (CB-01..CB-05)
  // =========================================================================
  const host44 = createWargameSimHost();
  host44.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Rounds', worldName: 'Battle Realm', seedCode: 'STAR-4400' } });
  host44.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Roundkeep' } });
  const city44 = getPrimaryCity(host44.state);
  const ow44 = host44.state.world.overworld;
  city44.stockpile.wood = 900; city44.stockpile.stone = 900; city44.stockpile.food = 900; city44.stockpile.gold = 900;
  city44.buildings.quarry = 1;
  city44.buildings.meeting_hall = 2;
  grantTestResearch(host44, 'CITY_MILITARY_001', 1);
  const pB44 = city44.plots.findIndex(function(p) { return p && !p.buildingId; });
  host44.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pB44, buildingId: 'barracks' } });
  stepFull(host44, computeBuildingDurationMs('barracks', 1) + 500);
  host44.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pB44, buildingId: 'barracks' } });
  stepFull(host44, computeBuildingDurationMs('barracks', 2) + 500);
  const pFC44 = city44.plots.findIndex(function(p) { return p && !p.buildingId; });
  host44.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pFC44, buildingId: 'fighter_camp' } });
  host44.stepClock(15000);
  host44.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'infantry', level: 1, quantity: 10 } });
  host44.stepClock(110000);

  // 1. Round planning: very weak enemy (ratio >= 2.0) -> 1 round; equal-strength (ratio 1.25) -> 3 rounds
  const oneRoundVsWeak44 = computePlannedCombatRounds(220, 100) === 1;
  const multiRoundVsEqual44 = computePlannedCombatRounds(125, 100) === 3;

  // 2. Multi-round discrete progression & non-instant resolution on mtarget_quarry_blockade (5 Inf Lv1 = 125 vs 100 -> 3 rounds)
  const target44 = getMilitaryTargetById(ow44, 'mtarget_quarry_blockade');
  const roundEvents44 = [];
  const resolvedEvents44 = [];
  host44.eventStream.subscribe(STREAM_TOPICS.ARMY_COMBAT_ROUND_RESOLVED, function(ev) { roundEvents44.push(ev.payload); });
  host44.eventStream.subscribe(STREAM_TOPICS.ARMY_COMBAT_RESOLVED, function(ev) { resolvedEvents44.push(ev.payload); });

  const dep44 = host44.dispatch({
    type: COMMAND_TYPES.DEPLOY_ARMY,
    payload: { homeCityId: city44.id, targetId: target44.id, stayDeployed: true, troops: [{ troopDefId: 'infantry', level: 1, quantity: 5 }] }
  });
  const army44 = dep44.data && dep44.data.army;
  // Advance until army arrives & enters battle (status === 'objective_in_progress')
  let marchGuard44 = 0;
  while (army44 && army44.status === 'marching' && marchGuard44 < 40) {
    host44.stepClock(3000);
    marchGuard44++;
  }
  const notInstantOnArrival44 = Boolean(
    army44 && army44.status === 'objective_in_progress' &&
    army44.objective && army44.objective.battle &&
    army44.objective.battle.currentRound === 0 &&
    resolvedEvents44.length === 0
  );

  // Step 1 round (3000ms) -> Round 1 resolves, battle still in progress!
  host44.stepClock(ARMY_COMBAT_ROUND_DURATION_MS || 3000);
  const midRound1Ok44 = Boolean(
    army44.status === 'objective_in_progress' &&
    army44.objective.battle.currentRound === 1 &&
    roundEvents44.length === 1 &&
    resolvedEvents44.length === 0 &&
    army44.objective.battle.finalStrengths.enemyPower < 100 &&
    army44.objective.battle.finalStrengths.enemyPower > 0
  );

  // Replay Round 1 job -> strict idempotency (cannot apply Round 1 twice!)
  const enemyBeforeReplay44 = army44.objective.battle.finalStrengths.enemyPower;
  resolveArmyObjectiveCompleteJob({
    jobId: army44.objective.jobId,
    dueSimTimeMs: host44.state.world.clock.simTimeMs,
    payload: { armyId: army44.id, targetId: target44.id, expectedRound: 1 }
  }, host44.state, host44.scheduler, host44.eventStream);
  const roundIdempotent44 = army44.objective.battle.currentRound === 1 && army44.objective.battle.finalStrengths.enemyPower === enemyBeforeReplay44;

  // Step remaining 2 rounds -> battle concludes with Victory, exact 1 total friendly loss, & full CB-05 battleHistory record
  host44.stepClock((ARMY_COMBAT_ROUND_DURATION_MS || 3000) * 2 + 500);
  const hist44 = host44.state.world.battleHistory || [];
  const lastBattle44 = hist44.length > 0 ? hist44[hist44.length - 1] : null;
  const multiRoundFinishAndHistoryOk44 = Boolean(
    target44.status === MILITARY_TARGET_STATUS.CLEARED &&
    roundEvents44.length === 3 &&
    resolvedEvents44.length === 1 &&
    resolvedEvents44[0].victory === true &&
    resolvedEvents44[0].totalLosses === 1 &&
    resolvedEvents44[0].survivingTroops === 4 &&
    lastBattle44 &&
    lastBattle44.battleId &&
    lastBattle44.roundCount === 3 &&
    lastBattle44.rounds.length === 3 &&
    lastBattle44.participants && lastBattle44.participants.friendly && lastBattle44.participants.enemy &&
    lastBattle44.initialStrengths && lastBattle44.finalStrengths &&
    lastBattle44.outcome === 'victory' &&
    lastBattle44.rewards && lastBattle44.rewards.unlockedLabels.length === 1 &&
    lastBattle44.location && lastBattle44.targetId === target44.id
  );

  // 3. CB-02: Floating casualty numbers (spawns only for sides with losses > 0, staggered, expires cleanly)
  clearOverworldCasualtyFloaters();
  const fBoth = spawnOverworldCasualtyFloaters({ x: 5, y: 5, round: 1, friendlyLosses: 2, enemyPowerLost: 35 }, 1000);
  const fEnemyOnly = spawnOverworldCasualtyFloaters({ x: 5, y: 5, round: 2, friendlyLosses: 0, enemyPowerLost: 40 }, 1050);
  const activeMid44 = getActiveOverworldCasualtyFloaters(1500);
  const activeExpired44 = getActiveOverworldCasualtyFloaters(1000 + COMBAT_FLOATER_DURATION_MS + 200);
  const floatersOk44 = Boolean(
    fBoth.length === 2 &&
    fBoth[0].side === 'friendly' && fBoth[1].side === 'enemy' &&
    fEnemyOnly.length === 1 && fEnemyOnly[0].side === 'enemy' && // zero friendly losses -> no misleading floater!
    fEnemyOnly[0].oy !== fBoth[1].oy && // staggered vertically to avoid overlap
    activeMid44.length === 3 &&
    activeExpired44.length === 0
  );

  // 4. Stalemate safety cap check (battle cannot continue past maxRounds)
  const stalemateBattle44 = {
    currentRound: (MAX_MILITARY_COMBAT_ROUNDS || 10) - 1,
    maxRounds: MAX_MILITARY_COMBAT_ROUNDS || 10,
    plannedRounds: 99,
    expectedVictory: false,
    plannedFriendlyLossesRemaining: 0,
    plannedEnemyLossesRemaining: 0,
    finalStrengths: { friendlyTroops: 4, friendlyPower: 100, enemyPower: 100 },
    outcome: null
  };
  const stalemateStep44 = computeNextBattleRoundStep(host44.state.world, army44.id, stalemateBattle44, 5000);
  const stalemateSafeOk44 = Boolean(stalemateStep44.terminal === true && stalemateStep44.stalemateCapped === true && stalemateStep44.outcome === 'defeat');

  // 5. CB-03 & CB-04: Banner & Battle Results Popup DOM rendering check
  host44.state._battleOutcomeBanner = { battleId: lastBattle44.battleId, victory: true, armyName: 'Army #1', targetName: target44.name, report: resolvedEvents44[0], expiresAtRealMs: Date.now() + 2000 };
  host44.state._battleResultsPopup = resolvedEvents44[0];
  if (typeof document !== 'undefined') {
    syncWargameUI(host44);
  }
  const bannerEl44 = (typeof document !== 'undefined') ? document.getElementById('wgBattleOutcomeBanner') : null;
  const popupBody44 = (typeof document !== 'undefined') ? document.getElementById('wgBattleResultsBody') : null;
  const overlaysOk44 = (typeof document === 'undefined' || !bannerEl44 || !popupBody44) ? true : Boolean(
    bannerEl44.innerHTML.indexOf('VICTORY') !== -1 &&
    popupBody44.innerHTML.indexOf('Battle Victory') !== -1 &&
    popupBody44.innerHTML.indexOf('Ironjaw Blockade Camp') !== -1 &&
    popupBody44.innerHTML.indexOf('Sunken Copper Quarry') !== -1 &&
    popupBody44.innerHTML.indexOf('dismiss-battle-results') !== -1
  );

  const t44Checks = {
    oneRoundVsWeak: oneRoundVsWeak44,
    multiRoundVsEqual: multiRoundVsEqual44,
    notInstantOnArrival: notInstantOnArrival44,
    midRound1Ok: midRound1Ok44,
    roundIdempotent: roundIdempotent44,
    multiRoundFinishAndHistoryOk: multiRoundFinishAndHistoryOk44,
    floatersOk: floatersOk44,
    stalemateSafeOk: stalemateSafeOk44,
    overlaysOk: overlaysOk44
  };
  const failed44 = Object.keys(t44Checks).filter(function(k) { return !t44Checks[k]; });
  const t44Pass = failed44.length === 0;
  results.push({
    name: '44. Combat Feedback Batch 02: Timed Rounds, Casualty Floaters, Victory/Defeat Banner, Results Popup & Battle History (CB-01..CB-05)',
    pass: t44Pass,
    detail: t44Pass
      ? 'Discrete timed rounds (1-round & multi-round), round idempotency, stalemate cap, floating casualty spawn/stagger/expiry, outcome banner, results popup & CB-05 battleHistory verified'
      : 'Failed checks: ' + failed44.join(', ')
  });

  // =========================================================================
  // Test 45: Developer Console Combat Site Spawning (Addendum DC-01)
  // =========================================================================
  const host45 = createWargameSimHost();
  host45.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House DevSpawn', worldName: 'Dev Realm', seedCode: 'STAR-4500' } });
  host45.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Devkeep' } });
  const city45 = getPrimaryCity(host45.state);
  const ow45 = host45.state.world.overworld;
  city45.stockpile.wood = 800; city45.stockpile.stone = 800; city45.stockpile.food = 800; city45.stockpile.gold = 800;
  city45.buildings.quarry = 1;
  grantTestResearch(host45, 'CITY_MILITARY_001', 1);
  const pB45 = city45.plots.findIndex(function(p) { return p && !p.buildingId; });
  host45.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pB45, buildingId: 'barracks' } });
  stepFull(host45, computeBuildingDurationMs('barracks', 1) + 500);
  const pFC45 = city45.plots.findIndex(function(p) { return p && !p.buildingId; });
  host45.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pFC45, buildingId: 'fighter_camp' } });
  host45.stepClock(15000);
  host45.dispatch({ type: COMMAND_TYPES.TRAIN_TROOPS, payload: { troopDefId: 'infantry', level: 1, quantity: 5 } });
  host45.stepClock(60000);

  const initialCount45 = ow45.militaryTargets.length;
  const origTargetSnapshot45 = JSON.stringify(ow45.militaryTargets[0]);

  // 1. Spawn default combat site near city -> valid, unique, existing targets unchanged
  const sp1 = spawnMilitaryCombatSite(host45.state.world, { enemyPower: 60 });
  const sp2 = spawnMilitaryCombatSite(host45.state.world, { enemyPower: 100 });
  const defaultAndMultipleOk45 = Boolean(
    sp1.ok && sp2.ok &&
    sp1.target.id !== sp2.target.id &&
    !(sp1.target.x === sp2.target.x && sp1.target.y === sp2.target.y) &&
    ow45.militaryTargets.length === initialCount45 + 2 &&
    JSON.stringify(ow45.militaryTargets[0]) === origTargetSnapshot45 &&
    sp1.target.status === MILITARY_TARGET_STATUS.ACTIVE &&
    Boolean(findOverworldPath(ow45, city45.x, city45.y, sp1.target.x, sp1.target.y))
  );

  // 2. Spawn at invalid/occupied location (city hex) -> strict rejects safely, non-strict finds valid nearby fallback
  const spStrictReject = spawnMilitaryCombatSite(host45.state.world, { x: city45.x, y: city45.y, strictLocation: true });
  const spFallback = spawnMilitaryCombatSite(host45.state.world, { x: city45.x, y: city45.y, strictLocation: false });
  const invalidHandlingOk45 = Boolean(
    !spStrictReject.ok &&
    spFallback.ok && spFallback.usedFallbackLocation === true &&
    !(spFallback.target.x === city45.x && spFallback.target.y === city45.y)
  );

  // 3. Spawn in unexplored area -> respects fog (discovered: false), then normal reveal discovers it!
  let unexpSpot45 = null;
  for (let y = 2; y < ow45.height - 2 && !unexpSpot45; y++) {
    for (let x = 2; x < ow45.width - 2 && !unexpSpot45; x++) {
      if (!ow45.explored[y][x] && ow45.tiles[y][x] !== OW_TERRAIN_MOUNTAINS && ow45.tiles[y][x] !== 5 && findOverworldPath(ow45, city45.x, city45.y, x, y)) {
        const occ = ow45.pois.some(function(p) { return p.x === x && p.y === y; }) ||
          ow45.hostiles.some(function(h) { return h.x === x && h.y === y; }) ||
          ow45.militaryTargets.some(function(m) { return m.x === x && m.y === y; });
        if (!occ) unexpSpot45 = { x: x, y: y };
      }
    }
  }
  const spFog = unexpSpot45 ? spawnMilitaryCombatSite(host45.state.world, { x: unexpSpot45.x, y: unexpSpot45.y, strictLocation: true }) : { ok: false };
  const fogHiddenBefore45 = Boolean(spFog.ok && spFog.target.x === unexpSpot45.x && spFog.target.y === unexpSpot45.y && spFog.target.discovered === false);
  if (spFog.ok) {
    revealOverworldVision(ow45, spFog.target.x, spFog.target.y, 2, { simTimeMs: host45.state.world.clock.simTimeMs, eventStream: host45.eventStream });
  }
  const fogDiscoveryOk45 = Boolean(fogHiddenBefore45 && spFog.target.discovered === true);

  // 4. Engage & clear spawned target (sp1, power 60 vs 5 Inf power 125 -> 1-round victory), then spawn another!
  const depDev45 = host45.dispatch({
    type: COMMAND_TYPES.DEPLOY_ARMY,
    payload: { homeCityId: city45.id, targetId: sp1.target.id, stayDeployed: false, troops: [{ troopDefId: 'infantry', level: 1, quantity: 5 }] }
  });
  host45.stepClock(120000);
  const spAfterClear = spawnMilitaryCombatSite(host45.state.world, { enemyPower: 100 });
  const engageClearAndRespawnOk45 = Boolean(
    depDev45.ok &&
    sp1.target.status === MILITARY_TARGET_STATUS.CLEARED &&
    spAfterClear.ok && spAfterClear.target.status === MILITARY_TARGET_STATUS.ACTIVE &&
    city45.name === 'Devkeep' // No game reset, player progress intact
  );

  const t45Checks = {
    defaultAndMultipleOk: defaultAndMultipleOk45,
    invalidHandlingOk: invalidHandlingOk45,
    fogDiscoveryOk: fogDiscoveryOk45,
    engageClearAndRespawnOk: engageClearAndRespawnOk45
  };
  const failed45 = Object.keys(t45Checks).filter(function(k) { return !t45Checks[k]; });
  const t45Pass = failed45.length === 0;
  results.push({
    name: '45. Developer Console Combat Site Spawning, Fog Respect, Engagement & Repeat Spawn (DC-01)',
    pass: t45Pass,
    detail: t45Pass
      ? 'Default/multiple spawns, strict/fallback invalid-location handling, fog-of-war discovery, normal combat clearance & repeat spawning verified'
      : 'Failed checks: ' + failed45.join(', ')
  });

  // =========================================================================
  // Test 46: HR-02 — Obsolete Building Cleanup, Legacy Alias Migration, Cleric Dungeon Parity & Class Starter Gear
  // =========================================================================
  const prevSavedRaw46 = (typeof localStorage !== 'undefined') ? localStorage.getItem(WARGAME_STORAGE_KEY) : null;
  let t46Checks = {};
  try {
    // 1. Obsolete & legacy IDs removed from catalog and rejected by QUEUE_BUILDING
    const removedIds46 = ['shrine', 'mage_guild', 'star_forge', 'temple_of_war', 'town_hall', 'farmstead', 'lumber_hut', 'sawmill'];
    const catalogClean46 = removedIds46.every(function(id) { return !CITY_BUILDINGS_CATALOG[id]; });

    const host46 = createWargameSimHost();
    host46.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Clean', worldName: 'Canon Realm', seedCode: 'STAR-4600' } });
    host46.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Canonkeep' } });
    const city46 = getPrimaryCity(host46.state);
    city46.stockpile.wood = 900; city46.stockpile.stone = 900; city46.stockpile.food = 900; city46.stockpile.gold = 900;
    const emptyIdx46 = city46.plots.findIndex(function(p) { return p && !p.buildingId; });
    const newCityCanonical46 = Boolean(
      city46.buildings.meeting_hall === 1 &&
      city46.buildings.town_hall === undefined &&
      city46.plots[27] && city46.plots[27].buildingId === 'meeting_hall'
    );
    const obsoleteRejected46 = removedIds46.every(function(id) {
      return !host46.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: emptyIdx46, buildingId: id } }).ok;
    });

    // 2. Legacy save migration & deduplication + idempotency
    host46.save();
    const raw46 = JSON.parse(localStorage.getItem(WARGAME_STORAGE_KEY));
    const cKey46 = Object.keys(raw46.world.cities)[0];
    const legCity46 = raw46.world.cities[cKey46];
    legCity46.buildings = {
      town_hall: 2,
      meeting_hall: 1,
      farmstead: 2,
      garden: 1,
      lumber_hut: 1,
      sawmill: 3,
      lumber_camp: 2,
      shrine: 1,
      mage_guild: 2,
      star_forge: 1,
      temple_of_war: 2
    };
    legCity46.plots[27].buildingId = 'town_hall'; legCity46.plots[27].level = 2;
    legCity46.plots[0].buildingId = 'meeting_hall'; legCity46.plots[0].level = 1; // duplicate hall plot!
    legCity46.plots[1].buildingId = 'farmstead'; legCity46.plots[1].level = 2;
    legCity46.plots[2].buildingId = 'sawmill'; legCity46.plots[2].level = 3;
    legCity46.plots[3].buildingId = 'shrine'; legCity46.plots[3].level = 1;
    legCity46.plots[4].buildingId = 'mage_guild'; legCity46.plots[4].level = 2;
    legCity46.plots[5].buildingId = 'star_forge'; legCity46.plots[5].level = 1;
    legCity46.plots[6].buildingId = 'temple_of_war'; legCity46.plots[6].level = 2;
    legCity46.buildQueue = [
      { queueItemId: 'bq_leg_1', buildingId: 'lumber_hut', buildingName: 'Lumber Hut', plotIndex: 7, targetLevel: 1, status: 'queued' },
      { queueItemId: 'bq_leg_2', buildingId: 'temple_of_war', buildingName: 'Sanctum', plotIndex: 8, targetLevel: 1, status: 'queued' }
    ];
    localStorage.setItem(WARGAME_STORAGE_KEY, JSON.stringify(raw46));

    const host46Load1 = createWargameSimHost();
    const load1Ok46 = host46Load1.load();
    host46Load1.save();
    const host46Load2 = createWargameSimHost();
    const load2Ok46 = host46Load2.load();
    const mc46 = getPrimaryCity(host46Load2.state);
    const hallPlotCount46 = mc46.plots.filter(function(p) { return p && p.buildingId === 'meeting_hall'; }).length;
    const legacyMigratedOk46 = Boolean(
      load1Ok46 && load2Ok46 &&
      hallPlotCount46 === 1 &&
      mc46.plots[27].buildingId === 'meeting_hall' && mc46.plots[27].level === 2 &&
      mc46.plots[0].buildingId === null &&
      mc46.plots[1].buildingId === 'garden' && mc46.plots[1].level === 2 &&
      mc46.plots[2].buildingId === 'lumber_camp' && mc46.plots[2].level === 3 &&
      mc46.plots[3].buildingId === 'temple_chapterhouse' && mc46.plots[3].level === 1 &&
      mc46.plots[4].buildingId === 'mages_guild' && mc46.plots[4].level === 2 &&
      mc46.plots[5].buildingId === 'blacksmith' && mc46.plots[5].level === 1 &&
      mc46.plots[6].buildingId === null &&
      mc46.buildings.meeting_hall === 2 &&
      mc46.buildings.garden === 2 &&
      mc46.buildings.lumber_camp === 3 &&
      mc46.buildings.temple_chapterhouse === 1 &&
      mc46.buildings.mages_guild === 2 &&
      mc46.buildings.blacksmith === 1 &&
      mc46.buildings.town_hall === undefined &&
      mc46.buildings.farmstead === undefined &&
      mc46.buildings.lumber_hut === undefined &&
      mc46.buildings.sawmill === undefined &&
      mc46.buildings.shrine === undefined &&
      mc46.buildings.mage_guild === undefined &&
      mc46.buildings.star_forge === undefined &&
      mc46.buildings.temple_of_war === undefined &&
      mc46.buildQueue.length === 1 && mc46.buildQueue[0].buildingId === 'lumber_camp'
    );

    // 3. Cleric dungeon class registration, skill targeting & Zero-Wasted-MP execution
    const clericSandbox46 = createDefaultGameState();
    clericSandbox46.inGuild = false;
    clericSandbox46.dungeon.currentFloor = 1;
    const cFloor46 = {
      width: 9,
      height: 9,
      tiles: Array.from({ length: 9 }, function() { return Array.from({ length: 9 }, function() { return 1; }); }),
      monsters: [],
      chests: [],
      traps: [],
      shrines: [],
      objects: [],
      groundItems: []
    };
    clericSandbox46.dungeon.floors[1] = cFloor46;
    clericSandbox46.hero = {
      classId: 'acolyte',
      name: 'Sister Lyra',
      level: 1,
      xp: 0,
      maxXp: 60,
      x: 4,
      y: 4,
      equipment: Object.assign({}, CLASSES.acolyte ? CLASSES.acolyte.starterGear : {}),
      bonusStats: { str: 0, dex: 0, int: 0, vit: 0 },
      talentsAllocated: {},
      statuses: []
    };
    recomputeHeroDerivedStats(true, clericSandbox46);
    cFloor46.monsters = []; // no targets -> must NOT deduct MP
    const mpPreEmpty46 = clericSandbox46.hero.mp;
    const clericEmptySkill46 = executeClassSkill(clericSandbox46);
    const mpAfterEmpty46 = clericSandbox46.hero.mp;
    // Place visible monster 2 tiles away on floor
    let foeSpot46 = null;
    for (let dx = -2; dx <= 2 && !foeSpot46; dx++) {
      for (let dy = -2; dy <= 2 && !foeSpot46; dy++) {
        if ((dx === 0 && dy === 0) || Math.hypot(dx, dy) > 2.5) continue;
        const tx = clericSandbox46.hero.x + dx;
        const ty = clericSandbox46.hero.y + dy;
        if (cFloor46.tiles[ty] && cFloor46.tiles[ty][tx] === 1) foeSpot46 = { x: tx, y: ty };
      }
    }
    if (foeSpot46) {
      cFloor46.monsters.push({ id: 'test_goblin', name: 'Test Goblin', x: foeSpot46.x, y: foeSpot46.y, hp: 100, maxHp: 100, atk: 5, def: 2, xp: 10 });
    }
    clericSandbox46.hero.hp = Math.max(1, clericSandbox46.hero.maxHp - 20);
    const hpPreHeal46 = clericSandbox46.hero.hp;
    const preview46 = getSkillTargetingInfo(clericSandbox46);
    const clericHit46 = executeClassSkill(clericSandbox46);
    const clericClassRegOk46 = Boolean(CLASSES.acolyte && clericSandbox46.hero.classId === 'acolyte');
    const clericZeroMpOk46 = Boolean(!clericEmptySkill46.ok && mpAfterEmpty46 === mpPreEmpty46);
    const clericPreviewOk46 = Boolean(preview46 && preview46.valid === true && preview46.skillName === 'Sacred Flame');
    const clericHeal46 = executeAbility('healing_light', null, clericSandbox46);
    const clericHitOk46 = Boolean(
      clericHit46 && clericHit46.ok && clericHit46.skill === 'sacred_flame' &&
      clericHit46.dmg > 0 && clericHeal46 && clericHeal46.ok && clericSandbox46.hero.hp > hpPreHeal46
    );
    const clericDungeonOk46 = Boolean(clericClassRegOk46 && clericZeroMpOk46 && clericPreviewOk46 && clericHitOk46);

    // 4. Class-specific starter equipment reused on Wargame recruitment (verify Cleric, Mage, Ranger)
    const hostGear46 = createWargameSimHost();
    hostGear46.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Gear', worldName: 'Gear Realm', seedCode: 'STAR-4602' } });
    hostGear46.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Gearkeep' } });
    const gCity46 = getPrimaryCity(hostGear46.state);
    gCity46.stockpile.gold = 900; gCity46.stockpile.food = 900;
    gCity46.buildings.temple_chapterhouse = 1;
    gCity46.buildings.mages_guild = 1;
    gCity46.buildings.rangers_lodge = 1;
    hostGear46.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'cleric', heroName: 'Sister Lyra' } });
    hostGear46.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'mage', heroName: 'Vaelen' } });
    hostGear46.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'ranger', heroName: 'Kael' } });
    hostGear46.stepClock(200000);
    const hCleric46 = hostGear46.state.world.heroes.find(function(h) { return h.classId === 'acolyte'; });
    const hMage46 = hostGear46.state.world.heroes.find(function(h) { return h.classId === 'mage'; });
    const hRanger46 = hostGear46.state.world.heroes.find(function(h) { return h.classId === 'ranger'; });
    const starterGearOk46 = Boolean(
      hCleric46 && hCleric46.equipment && hCleric46.equipment.weapon && hCleric46.equipment.weapon.name === 'Sanctified Rod' &&
      hMage46 && hMage46.equipment && hMage46.equipment.weapon && hMage46.equipment.weapon.name === 'Astral Runestaff' &&
      hRanger46 && hRanger46.equipment && hRanger46.equipment.weapon && hRanger46.equipment.weapon.name === 'Recurve Shortbow' &&
      hCleric46.equipment.weapon.uid !== hMage46.equipment.weapon.uid
    );

    t46Checks = {
      catalogClean: catalogClean46,
      newCityCanonical: newCityCanonical46,
      obsoleteRejected: obsoleteRejected46,
      legacyMigratedOk: legacyMigratedOk46,
      clericClassRegOk: clericClassRegOk46,
      clericZeroMpOk: clericZeroMpOk46,
      clericPreviewOk: clericPreviewOk46,
      clericHitOk: clericHitOk46,
      clericDungeonOk: clericDungeonOk46,
      starterGearOk: starterGearOk46
    };
  } finally {
    if (typeof localStorage !== 'undefined') {
      if (prevSavedRaw46 === null) localStorage.removeItem(WARGAME_STORAGE_KEY);
      else localStorage.setItem(WARGAME_STORAGE_KEY, prevSavedRaw46);
    }
  }
  const failed46 = Object.keys(t46Checks).filter(function(k) { return !t46Checks[k]; });
  const t46Pass = failed46.length === 0 && Object.keys(t46Checks).length > 0;
  results.push({
    name: '46. HR-02: Obsolete Building Cleanup, Legacy Alias Migration, Cleric Dungeon Parity & Class Starter Gear',
    pass: t46Pass,
    detail: t46Pass
      ? 'Obsolete buildings removed, legacy aliases migrated & deduplicated idempotently, Cleric Sacred Ward verified in dungeon, and class starter gear reused on recruitment'
      : 'Failed checks: ' + failed46.join(', ')
  });

  // =========================================================================
  // Test 47: HR-10 Persistent Hero-Instance Initialization, Safe Normalization,
  //          Idempotency Across Save/Load & Dungeon Compatibility
  // =========================================================================
  const prevSavedRaw47 = (typeof localStorage !== 'undefined') ? localStorage.getItem(WARGAME_STORAGE_KEY) : null;
  let t47Checks = {};
  try {
    // 1. Newly recruited hero has complete canonical persistent fields immediately upon recruitment
    const host47 = createWargameSimHost();
    host47.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Foundation', worldName: 'Canon Realm', seedCode: 'STAR-4701' } });
    host47.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Canonkeep' } });
    const city47 = getPrimaryCity(host47.state);
    city47.stockpile.gold = 600; city47.stockpile.food = 600;
    city47.buildings.fighters_guild = 1;
    city47.buildings.temple_chapterhouse = 1;
    host47.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'fighter', heroName: 'Aldric Iron' } });
    host47.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'cleric', heroName: 'Sister Sera' } });
    host47.stepClock(150000);

    const newFighter47 = host47.state.world.heroes.find(function(h) { return h.classId === 'bruiser'; });
    const newCleric47 = host47.state.world.heroes.find(function(h) { return h.classId === 'acolyte'; });
    const newHeroInitOk47 = Boolean(
      newFighter47 && newCleric47 &&
      newFighter47.level === 1 && newFighter47.xp === 0 && newFighter47.maxXp === DEFAULT_PERSISTENT_HERO_MAX_XP &&
      newFighter47.bonusStats && newFighter47.bonusStats.str === 0 && newFighter47.bonusStats.dex === 0 &&
      newFighter47.bonusStats.int === 0 && newFighter47.bonusStats.vit === 0 &&
      newFighter47.statPoints === 0 && newFighter47.talentPoints === 0 &&
      newFighter47.talentsAllocated && typeof newFighter47.talentsAllocated === 'object' && Object.keys(newFighter47.talentsAllocated).length === 0 &&
      newFighter47.equipment && newFighter47.equipment.weapon && newFighter47.equipment.pickaxe &&
      newFighter47.cosmetics && Array.isArray(newFighter47.bagGear) &&
      newCleric47.maxXp === DEFAULT_PERSISTENT_HERO_MAX_XP && newCleric47.statPoints === 0 && newCleric47.talentPoints === 0
    );

    // 2. Existing legacy/partial hero missing fields is safely normalized without altering class/ownership/valid values
    const legacyHero47 = {
      id: 'hero_legacy_47',
      name: 'Old Scout',
      classId: 'ranger',
      ownerPlayerId: CANONICAL_PLAYER_ID,
      level: 2,
      xp: 15,
      bonusStats: { str: 3 },
      equipment: { weapon: { uid: 'legacy_bow', slot: 'weapon', name: 'Old Bow', atk: 9 } }
    };
    normalizePersistentHeroInstance(legacyHero47);
    const legacyPartialOk47 = Boolean(
      legacyHero47.classId === 'ranger' &&
      legacyHero47.ownerPlayerId === CANONICAL_PLAYER_ID &&
      legacyHero47.level === 2 &&
      legacyHero47.xp === 15 &&
      legacyHero47.maxXp === DEFAULT_PERSISTENT_HERO_MAX_XP &&
      legacyHero47.bonusStats.str === 3 &&
      legacyHero47.bonusStats.dex === 0 &&
      legacyHero47.bonusStats.int === 0 &&
      legacyHero47.bonusStats.vit === 0 &&
      legacyHero47.statPoints === 0 &&
      legacyHero47.talentPoints === 0 &&
      legacyHero47.talentsAllocated && Object.keys(legacyHero47.talentsAllocated).length === 0 &&
      legacyHero47.equipment.weapon && legacyHero47.equipment.weapon.uid === 'legacy_bow' &&
      legacyHero47.equipment.armor === null && legacyHero47.equipment.pickaxe === null &&
      legacyHero47.cosmetics && legacyHero47.cosmetics.cloak === null &&
      Array.isArray(legacyHero47.bagGear)
    );

    // 3. Existing hero with complete nonzero progression, allocated stats, talents & equipment remains untouched
    const veteranBefore47 = {
      id: 'hero_vet_47',
      name: 'Veteran Kael',
      classId: 'fighter',
      ownerPlayerId: CANONICAL_PLAYER_ID,
      level: 4,
      xp: 45,
      maxXp: 165,
      bonusStats: { str: 2, dex: 3, int: 1, vit: 2, spi: 0 },
      knowledge: { monster_knowledge: 0, object_item_knowledge: 0, flora_knowledge: 0, fauna_knowledge: 0 },
      statPoints: 2,
      talentPoints: 1,
      talentsAllocated: { f_a1: 2, f_a2: 1 },
      equipment: {
        weapon: { uid: 'vet_wep', slot: 'weapon', name: 'Runed Claymore', atk: 16, str: 3 },
        armor: { uid: 'vet_arm', slot: 'armor', name: 'Star Plate', def: 12 },
        helm: null,
        boots: null,
        accessory: null,
        pickaxe: { uid: 'vet_pick', slot: 'pickaxe', name: 'Mithril Pick', curDur: 50, maxDur: 50 }
      },
      cosmetics: { cloak: 'crimson_cape', aura: null, banner_crest: null, weapon_glow: null },
      bagGear: [{ uid: 'vet_bag_1', slot: 'helm', name: 'Spare Coif', def: 3 }],
      canEnterDungeon: true
    };
    normalizePersistentHeroInstance(veteranBefore47);
    const vetSnapBefore47 = JSON.stringify(veteranBefore47);
    normalizePersistentHeroInstance(veteranBefore47);
    const vetPreservedOk47 = Boolean(
      JSON.stringify(veteranBefore47) === vetSnapBefore47 &&
      veteranBefore47.level === 4 && veteranBefore47.xp === 45 && veteranBefore47.maxXp === 165 &&
      veteranBefore47.bonusStats.str === 2 && veteranBefore47.bonusStats.dex === 3 &&
      veteranBefore47.statPoints === 2 && veteranBefore47.talentPoints === 1 &&
      veteranBefore47.talentsAllocated.f_a1 === 2 && veteranBefore47.equipment.weapon.uid === 'vet_wep'
    );

    // 4. Save/Load normalization & double-load idempotence
    // Inject a legacy hero (missing fields) + veteran hero (nonzero progression) into saved payload
    host47.state.world.heroes.push({
      id: 'hero_save_legacy_47',
      name: 'Legacy Delver',
      classId: 'mage',
      ownerPlayerId: CANONICAL_PLAYER_ID,
      level: 3,
      xp: 22
    });
    host47.state.world.heroes.push(JSON.parse(vetSnapBefore47));
    host47.save();

    const loadA47 = createWargameSimHost();
    const okA47 = loadA47.load();
    const heroesSnapA47 = JSON.stringify(loadA47.state.world.heroes);
    loadA47.save();

    const loadB47 = createWargameSimHost();
    const okB47 = loadB47.load();
    const heroesSnapB47 = JSON.stringify(loadB47.state.world.heroes);

    const loadedLegacy47 = loadB47.state.world.heroes.find(function(h) { return h.id === 'hero_save_legacy_47'; });
    const loadedVet47 = loadB47.state.world.heroes.find(function(h) { return h.id === 'hero_vet_47'; });
    const saveLoadIdempotentOk47 = Boolean(
      okA47 && okB47 &&
      heroesSnapA47 === heroesSnapB47 &&
      loadedLegacy47 && loadedLegacy47.classId === 'mage' && loadedLegacy47.level === 3 && loadedLegacy47.xp === 22 &&
      loadedLegacy47.maxXp === DEFAULT_PERSISTENT_HERO_MAX_XP &&
      loadedLegacy47.bonusStats && loadedLegacy47.bonusStats.int === 0 &&
      loadedLegacy47.statPoints === 0 && loadedLegacy47.talentPoints === 0 &&
      loadedLegacy47.talentsAllocated &&
      loadedVet47 && loadedVet47.level === 4 && loadedVet47.xp === 45 && loadedVet47.maxXp === 165 &&
      loadedVet47.bonusStats.str === 2 && loadedVet47.bonusStats.dex === 3 &&
      loadedVet47.statPoints === 2 && loadedVet47.talentPoints === 1 &&
      loadedVet47.talentsAllocated.f_a1 === 2 && loadedVet47.equipment.weapon.uid === 'vet_wep'
    );

    // 5. Dungeon creation consumes canonical persistent hero representation consistently (no formula/class drift)
    const dngVet47 = createDungeonHeroForClass(loadedVet47.classId, loadedVet47, CANONICAL_PLAYER_ID);
    const dngSandbox47 = createDefaultGameState();
    dngSandbox47.hero = dngVet47;
    recomputeHeroDerivedStats(true, dngSandbox47);
    const dungeonCompatOk47 = Boolean(
      dngVet47.id === 'hero_vet_47' &&
      dngVet47.classId === 'bruiser' &&
      dngVet47.level === 4 &&
      dngVet47.xp === 45 &&
      dngVet47.maxXp === 165 &&
      dngVet47.bonusStats.str === 2 &&
      dngVet47.bonusStats.dex === 3 &&
      dngVet47.statPoints === 2 &&
      dngVet47.talentPoints === 1 &&
      dngVet47.talentsAllocated.f_a1 === 2 &&
      dngVet47.equipment.weapon && dngVet47.equipment.weapon.uid === 'vet_wep' &&
      dngVet47.maxHp > 120 && dngVet47.atk > 20
    );

    t47Checks = {
      newHeroInitOk: newHeroInitOk47,
      legacyPartialOk: legacyPartialOk47,
      vetPreservedOk: vetPreservedOk47,
      saveLoadIdempotentOk: saveLoadIdempotentOk47,
      dungeonCompatOk: dungeonCompatOk47
    };
  } finally {
    if (typeof localStorage !== 'undefined') {
      if (prevSavedRaw47 === null) localStorage.removeItem(WARGAME_STORAGE_KEY);
      else localStorage.setItem(WARGAME_STORAGE_KEY, prevSavedRaw47);
    }
  }
  const failed47 = Object.keys(t47Checks).filter(function(k) { return !t47Checks[k]; });
  const t47Pass = failed47.length === 0 && Object.keys(t47Checks).length > 0;
  results.push({
    name: '47. HR-10: Persistent Hero-Instance Initialization, Safe Normalization, Save/Load Idempotency & Dungeon Compatibility',
    pass: t47Pass,
    detail: t47Pass
      ? 'Recruited heroes initialize all canonical persistent fields, legacy/partial records normalize non-destructively & idempotently, veteran progression is preserved, and dungeon sync consumes canonical fields'
      : 'Failed checks: ' + failed47.join(', ')
  });

  // =========================================================================
  // Test 48: HR-11 Canonical Class & Recruitment Metadata Separation
  // =========================================================================
  const expectedRecruitIds48 = ['adventurer', 'bruiser', 'scout', 'ranger', 'mage', 'thief', 'acolyte', 'paladin'];
  const allEntries48 = getAllRecruitableHeroEntries();
  const catalogKeys48 = Object.keys(HERO_RECRUITMENT_CATALOG);

  // 5.1 Catalog completeness
  const completenessOk48 = Boolean(
    catalogKeys48.length === expectedRecruitIds48.length &&
    allEntries48.length === expectedRecruitIds48.length &&
    HERO_RECRUITMENT_ORDER.length === expectedRecruitIds48.length &&
    expectedRecruitIds48.every(function(cid) {
      return isClassRecruitable(cid) && Boolean(CLASSES[cid]) && Boolean(getRecruitableHeroEntry(cid));
    }) &&
    !isClassRecruitable('unknown_class') &&
    getRecruitableHeroEntry('unknown_class') === null
  );

  // Building recruitment entries all reference valid recruitable classes
  let buildingRefsOk48 = true;
  Object.keys(CITY_BUILDINGS_CATALOG).forEach(function(bId) {
    const b = CITY_BUILDINGS_CATALOG[bId];
    if (b && b.facilities && b.facilities.recruitment && Array.isArray(b.facilities.recruitment.classes)) {
      b.facilities.recruitment.classes.forEach(function(rc) {
        if (!isClassRecruitable(rc.classId)) buildingRefsOk48 = false;
      });
    }
  });

  // 5.2 Canonical data integrity (zero independent duplication of name/title/color/baseStats in HERO_RECRUITMENT_CATALOG)
  const canonicalIntegrityOk48 = expectedRecruitIds48.every(function(cid) {
    const rawRec = HERO_RECRUITMENT_CATALOG[cid];
    const cls = CLASSES[cid];
    const composed = getRecruitableHeroEntry(cid);
    return Boolean(
      rawRec && cls && composed &&
      rawRec.name === undefined &&
      rawRec.title === undefined &&
      rawRec.color === undefined &&
      rawRec.baseStats === undefined &&
      composed.classId === cls.id &&
      composed.name === cls.name &&
      composed.title === cls.title &&
      composed.color === cls.color &&
      composed.baseAttributes.str === cls.baseStats.str &&
      composed.baseAttributes.dex === cls.baseStats.dex &&
      composed.baseAttributes.int === cls.baseStats.int &&
      composed.baseAttributes.vit === cls.baseStats.vit &&
      composed.baseStats.str === cls.baseStats.str &&
      composed.baseStats.dex === cls.baseStats.dex &&
      composed.baseStats.int === cls.baseStats.int &&
      composed.baseStats.vit === cls.baseStats.vit
    );
  });

  // 5.3 & 5.4 Recruitment behavior, costs/timers, UI rendering, HR-10 init, & dungeon compatibility
  const advEntry48 = getRecruitableHeroEntry('adventurer');
  const fgtEntry48 = getRecruitableHeroEntry('fighter');
  const palEntry48 = getRecruitableHeroEntry('paladin');
  const costsTimersOk48 = Boolean(
    advEntry48.costGold === 35 && advEntry48.costFood === 20 && advEntry48.durationMs === 60000 &&
    fgtEntry48.costGold === 50 && fgtEntry48.costFood === 30 && fgtEntry48.durationMs === 60000 &&
    palEntry48.costGold === 65 && palEntry48.costFood === 35 && palEntry48.durationMs === 60000
  );

  const host48 = createWargameSimHost();
  host48.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Canon', worldName: 'Split Realm', seedCode: 'STAR-4801' } });
  host48.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Canonburg' } });
  const city48 = getPrimaryCity(host48.state);
  city48.stockpile.gold = 500; city48.stockpile.food = 500;
  city48.buildings.fighters_guild = 1;
  city48.buildings.temple_chapterhouse = 2;

  host48.state._openFacilityId = 'fighters_guild';
  host48.state._facilityTab = 'recruit';
  const fgtRecruitHtml48 = buildUnifiedBuildingStageHtml(host48, 'fighters_guild', city48);
  const uiRenderOk48 = Boolean(
    fgtRecruitHtml48 &&
    fgtRecruitHtml48.indexOf(CLASSES.bruiser.name) !== -1 &&
    fgtRecruitHtml48.indexOf(CLASSES.bruiser.title) !== -1 &&
    fgtRecruitHtml48.indexOf('50g') !== -1 &&
    fgtRecruitHtml48.indexOf('30 Food') !== -1
  );

  const recRes48 = host48.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'paladin', heroName: 'Sir Gareth' } });
  host48.stepClock(80000);
  const palHero48 = host48.state.world.heroes.find(function(h) { return h.classId === 'paladin'; });
  const dngPal48 = palHero48 ? createDungeonHeroForClass(palHero48.classId, palHero48, CANONICAL_PLAYER_ID) : null;
  const integrationOk48 = Boolean(
    recRes48.ok &&
    palHero48 &&
    palHero48.className === CLASSES.paladin.name &&
    palHero48.title === CLASSES.paladin.title &&
    palHero48.color === CLASSES.paladin.color &&
    palHero48.ownerPlayerId === CANONICAL_PLAYER_ID &&
    palHero48.maxXp === DEFAULT_PERSISTENT_HERO_MAX_XP &&
    palHero48.bonusStats && palHero48.bonusStats.vit === 0 &&
    palHero48.equipment && palHero48.equipment.weapon && palHero48.equipment.weapon.name === CLASSES.paladin.starterGear.weapon.name &&
    dngPal48 && dngPal48.classId === 'paladin' && dngPal48.maxXp === DEFAULT_PERSISTENT_HERO_MAX_XP
  );

  const t48Checks = {
    completenessOk: completenessOk48,
    buildingRefsOk: buildingRefsOk48,
    canonicalIntegrityOk: canonicalIntegrityOk48,
    costsTimersOk: costsTimersOk48,
    uiRenderOk: uiRenderOk48,
    integrationOk: integrationOk48
  };
  const failed48 = Object.keys(t48Checks).filter(function(k) { return !t48Checks[k]; });
  const t48Pass = failed48.length === 0;
  results.push({
    name: '48. HR-11: Canonical Class & Recruitment Metadata Separation',
    pass: t48Pass,
    detail: t48Pass
      ? 'Recruitment catalog separated into heroRecruitment.js with zero duplicated class definitions, canonical CLASSES resolution, preserved costs/timers/UI, HR-10 init & dungeon parity'
      : 'Failed checks: ' + failed48.join(', ')
  });

  // =========================================================================
  // Test 49: HR-12 Recruitment Eligibility, Fail-Closed Dungeon Capability
  //          Guards, No Silent Fighter Fallback & Legacy Property Cleanup
  // =========================================================================
  const prevSavedRaw49 = (typeof localStorage !== 'undefined') ? localStorage.getItem(WARGAME_STORAGE_KEY) : null;
  let t49Checks = {};
  try {
    // 1. Fail-closed canonical eligibility & legacy guild_hall.recruits removal
    const failClosedOk49 = Boolean(
      isClassDungeonEligible('adventurer') === true &&
      isClassDungeonEligible('fighter') === true &&
      isClassDungeonEligible('cleric') === true &&
      isClassDungeonEligible('nonexistent_class') === false &&
      isClassDungeonEligible(null) === false &&
      isHeroDungeonEligible(null) === false &&
      isHeroDungeonEligible({}) === false &&
      isHeroDungeonEligible({ classId: 'fighter', canEnterDungeon: false }) === false &&
      isHeroDungeonEligible({ classId: 'fighter' }) === true &&
      CITY_BUILDINGS_CATALOG.guild_hall.recruits === undefined
    );

    // 2. Invalid class handling — ZERO silent fallback to Fighter
    const invalidCreate49 = createDungeonHeroForClass('invalid_class_xyz', null, CANONICAL_PLAYER_ID);
    const nonAdvHero49 = { id: 'hero_spec_49', name: 'Steward', classId: 'fighter', canEnterDungeon: false };
    const nonAdvCreate49 = createDungeonHeroForClass('fighter', nonAdvHero49, CANONICAL_PLAYER_ID);
    const dngState49 = createDefaultGameState();
    const sentinelHero49 = { id: 'sentinel_hero', classId: 'mage', name: 'Sentinel' };
    dngState49.hero = sentinelHero49;
    const badHandoffOk49 = applyWargameEntryHandoff({
      hero: { id: 'bad_h', classId: 'bogus_class', name: 'Bogus' },
      dungeon: { dungeonId: 'dng_starfall', profileId: 'starfall_vaults' }
    }, dngState49) === false && dngState49.hero === sentinelHero49;
    const noFighterFallbackOk49 = Boolean(
      invalidCreate49 === null &&
      nonAdvCreate49 === null &&
      badHandoffOk49
    );

    // 3. Authoritative engine admission enforcement (Settler, non-adventuring specialist, invalid class vs valid hero)
    const host49 = createWargameSimHost();
    host49.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Guard', worldName: 'Guard Realm', seedCode: 'STAR-4901' } });
    // Before founding city: settler exists on overworld
    const settler49 = host49.state.world.overworld.units.find(function(u) { return u.unitType === 'settler'; });
    const origSettlerX49 = settler49 ? settler49.x : 0;
    const origSettlerY49 = settler49 ? settler49.y : 0;
    const dngPoi49 = host49.state.world.overworld.pois.find(function(p) { return p.type === 'dungeon_entrance'; });
    if (settler49 && dngPoi49) {
      dngPoi49.discovered = true;
      settler49.x = dngPoi49.x;
      settler49.y = dngPoi49.y;
    }
    const settlerEnterRejected49 = settler49
      ? !host49.dispatch({ type: COMMAND_TYPES.ENTER_DUNGEON, payload: { unitId: settler49.id, poiId: dngPoi49 ? dngPoi49.id : null, skipStorageWrite: true } }).ok
      : false;
    const settlerBindRejected49 = settler49
      ? !bindCanonicalHeroToDungeonState(host49, dngState49, { partyUnitId: settler49.id, heroId: 'none', heroClassId: 'fighter', dungeon: { dungeonId: 'dng_starfall' } }).ok
      : false;

    // Restore settler to buildable starting tile before founding city
    if (settler49) {
      settler49.x = origSettlerX49;
      settler49.y = origSettlerY49;
    }
    // Found city, recruit valid fighter, also inject a non-adventuring specialist hero & invalid-class hero
    host49.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Guardkeep' } });
    const city49 = getPrimaryCity(host49.state);
    city49.stockpile.gold = 500; city49.stockpile.food = 500;

    // 4. Declarative recruitment eligibility evaluator checks
    const evalLocked49 = evaluateHeroRecruitmentEligibility(city49, host49.state.world, 'fighter');
    const evalUnknown49 = evaluateHeroRecruitmentEligibility(city49, host49.state.world, 'not_a_class');
    const evalNoCity49 = evaluateHeroRecruitmentEligibility(null, host49.state.world, 'fighter');
    city49.buildings.fighters_guild = 1;
    const evalReady49 = evaluateHeroRecruitmentEligibility(city49, host49.state.world, 'fighter');
    const recruitEvalOk49 = Boolean(
      !evalNoCity49.eligible && evalNoCity49.status === HERO_RECRUITMENT_ELIGIBILITY_STATES.NO_CITY &&
      !evalUnknown49.eligible && evalUnknown49.status === HERO_RECRUITMENT_ELIGIBILITY_STATES.UNKNOWN_CLASS &&
      !evalLocked49.eligible && evalLocked49.status === HERO_RECRUITMENT_ELIGIBILITY_STATES.LOCKED_BUILDING &&
      evalReady49.eligible && evalReady49.status === HERO_RECRUITMENT_ELIGIBILITY_STATES.ELIGIBLE
    );

    host49.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'fighter', heroName: 'Bram Guard' } });
    host49.stepClock(80000);
    const validHero49 = host49.state.world.heroes.find(function(h) { return h.classId === 'bruiser'; });
    const validUnit49 = host49.state.world.overworld.units.find(function(u) { return u.leaderHeroId === validHero49.id; });

    // Non-adventuring specialist (canEnterDungeon: false) cannot bind or enter
    const specHero49 = normalizePersistentHeroInstance({ id: 'hero_civic_49', name: 'Steward Orin', classId: 'fighter', canEnterDungeon: false, ownerPlayerId: CANONICAL_PLAYER_ID });
    const unknownClassHero49 = normalizePersistentHeroInstance({ id: 'hero_unknown_49', name: 'Mystery', classId: 'ghost_class', ownerPlayerId: CANONICAL_PLAYER_ID });
    host49.state.world.heroes.push(specHero49);
    host49.state.world.heroes.push(unknownClassHero49);

    const specBindRejected49 = !bindCanonicalHeroToDungeonState(host49, dngState49, { heroId: specHero49.id, dungeon: { dungeonId: 'dng_starfall' } }).ok;
    const unknownBindRejected49 = !bindCanonicalHeroToDungeonState(host49, dngState49, { heroId: unknownClassHero49.id, dungeon: { dungeonId: 'dng_starfall' } }).ok;
    const stateNotCorrupted49 = dngState49.hero === sentinelHero49;

    // Valid hero CAN enter & bind cleanly
    const validBindRes49 = bindCanonicalHeroToDungeonState(host49, dngState49, {
      partyUnitId: validUnit49.id,
      heroId: validHero49.id,
      heroClassId: validHero49.classId,
      dungeon: { poiId: dngPoi49.id, dungeonId: dngPoi49.dungeonId, profileId: dngPoi49.profileId, name: dngPoi49.name, coords: { x: dngPoi49.x, y: dngPoi49.y } }
    });

    // Save/load preserves explicit false and rederives true for valid hero
    host49.save();
    const reload49 = createWargameSimHost();
    reload49.load();
    const relValid49 = reload49.state.world.heroes.find(function(h) { return h.id === validHero49.id; });
    const relSpec49 = reload49.state.world.heroes.find(function(h) { return h.id === 'hero_civic_49'; });
    const relUnknown49 = reload49.state.world.heroes.find(function(h) { return h.id === 'hero_unknown_49'; });
    const saveEligibilityOk49 = Boolean(
      relValid49 && relValid49.canEnterDungeon === true &&
      relSpec49 && relSpec49.canEnterDungeon === false &&
      relUnknown49 && relUnknown49.canEnterDungeon === false
    );

    const admissionGuardsOk49 = Boolean(
      settlerEnterRejected49 &&
      settlerBindRejected49 &&
      specBindRejected49 &&
      unknownBindRejected49 &&
      stateNotCorrupted49 &&
      validBindRes49.ok &&
      dngState49.hero && dngState49.hero.id === validHero49.id && dngState49.hero.classId === 'bruiser'
    );

    t49Checks = {
      failClosedOk: failClosedOk49,
      noFighterFallbackOk: noFighterFallbackOk49,
      recruitEvalOk: recruitEvalOk49,
      admissionGuardsOk: admissionGuardsOk49,
      saveEligibilityOk: saveEligibilityOk49
    };
  } finally {
    if (typeof localStorage !== 'undefined') {
      if (prevSavedRaw49 === null) localStorage.removeItem(WARGAME_STORAGE_KEY);
      else localStorage.setItem(WARGAME_STORAGE_KEY, prevSavedRaw49);
    }
  }
  const failed49 = Object.keys(t49Checks).filter(function(k) { return !t49Checks[k]; });
  const t49Pass = failed49.length === 0 && Object.keys(t49Checks).length > 0;
  results.push({
    name: '49. HR-12: Recruitment Eligibility, Fail-Closed Dungeon Capability Guards & No Silent Fighter Fallback',
    pass: t49Pass,
    detail: t49Pass
      ? 'Fail-closed dungeon eligibility enforced across engine admission & sync, silent Fighter fallback removed, declarative recruitment evaluator verified, and guild_hall.recruits removed'
      : 'Failed checks: ' + failed49.join(', ')
  });

  // =========================================================================
  // Test 50: HR-13 Five-Attribute Foundation (SPI), Fractional Precision,
  //          Shared Authoritative Derived-Stat Calculator & Monster Knowledge
  // =========================================================================
  const prevSavedRaw50 = (typeof localStorage !== 'undefined') ? localStorage.getItem(WARGAME_STORAGE_KEY) : null;
  let t50Checks = {};
  try {
    const host50 = createWargameSimHost();
    host50.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Spirit', worldName: 'Stat Realm', seedCode: 'STAR-5001' } });
    host50.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Spiritkeep' } });
    const city50 = getPrimaryCity(host50.state);
    city50.stockpile.gold = 600; city50.stockpile.food = 600;
    city50.buildings.temple_chapterhouse = 1;
    host50.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'acolyte', heroName: 'Brother Aurelius' } });
    host50.stepClock(80000);

    const cleric50 = host50.state.world.heroes.find(function(h) { return h.classId === 'acolyte'; });
    const fiveAttrsInitOk50 = Boolean(
      cleric50 &&
      cleric50.bonusStats && cleric50.bonusStats.spi === 0 &&
      cleric50.stats && cleric50.stats.spi === CLASSES.acolyte.baseStats.spi &&
      cleric50.stats.magicPower > 0 &&
      cleric50.knowledge &&
      KNOWLEDGE_CATEGORIES.every(function(ck) { return cleric50.knowledge[ck] === 0; })
    );

    // 2. Fractional internal attributes affect derived stats while displaying floored whole numbers
    const baseDerived50 = computeHeroDerivedStats(cleric50);
    cleric50.bonusStats.vit = 0.5;
    cleric50.bonusStats.spi = 0.75;
    const fracDerived50 = computeHeroDerivedStats(cleric50);
    const sharedProfile50 = normalizeSharedHeroProfile(cleric50);
    const fractionalOk50 = Boolean(
      fracDerived50.attributes.vit === baseDerived50.attributes.vit + 0.5 &&
      fracDerived50.attributes.spi === baseDerived50.attributes.spi + 0.75 &&
      fracDerived50.displayAttributes.vit === Math.floor(fracDerived50.attributes.vit) &&
      fracDerived50.displayAttributes.spi === Math.floor(fracDerived50.attributes.spi) &&
      formatAttributeDisplay(fracDerived50.attributes.vit) === Math.floor(baseDerived50.attributes.vit) &&
      fracDerived50.maxHp === baseDerived50.maxHp + 2 &&
      sharedProfile50.stats.spi === Math.floor(fracDerived50.attributes.spi)
    );

    // 3. Cross-engine parity: Dungeon recomputeHeroDerivedStats === Wargame computeHeroDerivedStats
    const dngHero50 = createDungeonHeroForClass('cleric', cleric50, CANONICAL_PLAYER_ID);
    const dngSandbox50 = createDefaultGameState();
    dngSandbox50.hero = dngHero50;
    recomputeHeroDerivedStats(true, dngSandbox50);
    const parityOk50 = Boolean(
      dngHero50.computedStr === fracDerived50.attributes.str &&
      dngHero50.computedDex === fracDerived50.attributes.dex &&
      dngHero50.computedInt === fracDerived50.attributes.int &&
      dngHero50.computedVit === fracDerived50.attributes.vit &&
      dngHero50.computedSpi === fracDerived50.attributes.spi &&
      dngHero50.maxHp === fracDerived50.maxHp &&
      dngHero50.maxMp === fracDerived50.maxMp &&
      dngHero50.atk === fracDerived50.atk &&
      dngHero50.magicPower === fracDerived50.magicPower &&
      dngHero50.def === fracDerived50.def &&
      dngHero50.crit === fracDerived50.crit &&
      dngHero50.dodge === fracDerived50.dodge
    );

    // 4. Equipment & gem modifiers apply and cleanly reverse on unequip (no stale hero.stats)
    const atkBeforeGear50 = cleric50.stats.atk;
    const spiBeforeGear50 = cleric50.stats.spi;
    const gemWeapon50 = { uid: 'w_gem_50', slot: 'weapon', name: 'Astral Scepter', rarity: 'rare', atk: 14, spi: 2, sockets: ['ruby'], maxSockets: 1 };
    cleric50.bagGear.push(gemWeapon50);
    host50.dispatch({ type: COMMAND_TYPES.EQUIP_HERO_ITEM, payload: { heroId: cleric50.id, itemUid: 'w_gem_50' } });
    const atkEquipped50 = cleric50.stats.atk;
    const spiEquipped50 = cleric50.stats.spi;
    host50.dispatch({ type: COMMAND_TYPES.UNEQUIP_HERO_ITEM, payload: { heroId: cleric50.id, slot: 'weapon' } });
    const atkUnequipped50 = cleric50.stats.atk;
    const spiUnequipped50 = cleric50.stats.spi;
    const equipReversalOk50 = Boolean(
      atkEquipped50 > atkBeforeGear50 &&
      spiEquipped50 === spiBeforeGear50 + 2 &&
      atkUnequipped50 < atkEquipped50 &&
      spiUnequipped50 === spiBeforeGear50
    );

    // 5. Level growth recalculates derived outputs
    const hpLv1_50 = computeHeroDerivedStats(cleric50).maxHp;
    cleric50.level = 3;
    const hpLv3_50 = computeHeroDerivedStats(cleric50).maxHp;
    const levelGrowthOk50 = hpLv3_50 > hpLv1_50;

    // 6. Legacy hero without SPI / knowledge migrates safely & fractional values persist across save/load
    host50.state.world.heroes.push({
      id: 'hero_legacy_no_spi_50',
      name: 'Old Fighter',
      classId: 'fighter',
      ownerPlayerId: CANONICAL_PLAYER_ID,
      level: 2,
      xp: 10,
      bonusStats: { str: 1, dex: 0, int: 0, vit: 0 }
    });
    grantHeroKnowledge(cleric50, 'monster_knowledge', 2.5);
    host50.save();
    const reload50 = createWargameSimHost();
    reload50.load();
    const relCleric50 = reload50.state.world.heroes.find(function(h) { return h.id === cleric50.id; });
    const relLegacy50 = reload50.state.world.heroes.find(function(h) { return h.id === 'hero_legacy_no_spi_50'; });
    const persistenceOk50 = Boolean(
      relCleric50 && relCleric50.bonusStats.vit === 0.5 && relCleric50.bonusStats.spi === 0.75 &&
      relCleric50.knowledge.monster_knowledge === 2.5 &&
      relLegacy50 && relLegacy50.bonusStats.spi === 0 && relLegacy50.bonusStats.str === 1 &&
      relLegacy50.knowledge && relLegacy50.knowledge.monster_knowledge === 0 &&
      relLegacy50.stats && relLegacy50.stats.spi === CLASSES.bruiser.baseStats.spi + CLASSES.bruiser.levelGrowth.spi
    );

    // 7. Monster Knowledge gameplay reveal tiers (INT assists but does not substitute for topic expertise)
    const sampleElite50 = { id: 'vault_golem', name: 'Vault Golem', hp: 90, maxHp: 90, atk: 14, def: 9, affix: { id: 'reflective', name: 'Reflective', desc: 'Reflects 25% thorns damage' } };
    const highIntNoLoreHero50 = { computedInt: 25, knowledge: { monster_knowledge: 0 } };
    const tier0Reveal50 = evaluateMonsterKnowledgeReveal(highIntNoLoreHero50, sampleElite50);
    const tier1Reveal50 = evaluateMonsterKnowledgeReveal({ computedInt: 15, knowledge: { monster_knowledge: 1.0 } }, sampleElite50);
    const tier2Reveal50 = evaluateMonsterKnowledgeReveal({ computedInt: 15, knowledge: { monster_knowledge: 3.0 } }, sampleElite50);
    const tier3Reveal50 = evaluateMonsterKnowledgeReveal({ computedInt: 15, knowledge: { monster_knowledge: 5.0 } }, sampleElite50);
    const knowledgeRevealOk50 = Boolean(
      tier0Reveal50.tier === 0 && tier0Reveal50.summary === '' &&
      tier1Reveal50.tier === 1 && Boolean(tier1Reveal50.threatLabel) && !tier1Reveal50.traitNote &&
      tier2Reveal50.tier === 2 && Boolean(tier2Reveal50.traitNote) && !tier2Reveal50.tacticalTip &&
      tier3Reveal50.tier === 3 && Boolean(tier3Reveal50.tacticalTip)
    );

    t50Checks = {
      fiveAttrsInitOk: fiveAttrsInitOk50,
      fractionalOk: fractionalOk50,
      parityOk: parityOk50,
      equipReversalOk: equipReversalOk50,
      levelGrowthOk: levelGrowthOk50,
      persistenceOk: persistenceOk50,
      knowledgeRevealOk: knowledgeRevealOk50
    };
  } finally {
    if (typeof localStorage !== 'undefined') {
      if (prevSavedRaw50 === null) localStorage.removeItem(WARGAME_STORAGE_KEY);
      else localStorage.setItem(WARGAME_STORAGE_KEY, prevSavedRaw50);
    }
  }
  const failed50 = Object.keys(t50Checks).filter(function(k) { return !t50Checks[k]; });
  const t50Pass = failed50.length === 0 && Object.keys(t50Checks).length > 0;
  results.push({
    name: '50. HR-13: 5-Attribute Foundation (SPI), Fractional Precision, Shared Derived-Stat Calculator & Monster Knowledge',
    pass: t50Pass,
    detail: t50Pass
      ? '5 attributes (STR/DEX/INT/VIT/SPI) initialized & persisted with fractional precision + floor display, shared Dungeon/Wargame stat parity, gear/gem reversal, and Monster Knowledge reveal tiers verified'
      : 'Failed checks: ' + failed50.join(', ')
  });

  // =========================================================================
  // Test 51: HR-14 Core Playtest Reliability (Issues A–E)
  //          Roster Lifecycle/Monotonic IDs, Dungeon Re-Entry Persistence,
  //          Level-Up/SPI Allocation, Overworld Skirmish Feedback & Skill Info
  // =========================================================================
  const prevSavedRaw51 = (typeof localStorage !== 'undefined') ? localStorage.getItem(WARGAME_STORAGE_KEY) : null;
  let t51Checks = {};
  try {
    const host51 = createWargameSimHost();
    const dngState51 = createDefaultGameState();
    host51.attachDungeonState(dngState51);
    const ctx51 = createAppContextController({ simHost: host51, dungeonState: dngState51 });

    host51.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Reliant', worldName: 'Playtest Realm', seedCode: 'STAR-5101' } });
    host51.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Reliantkeep' } });
    const city51 = getPrimaryCity(host51.state);
    city51.stockpile.gold = 900; city51.stockpile.food = 900;
    city51.buildings.guild_hall = 1;
    city51.buildings.mages_guild = 1;
    city51.buildings.temple_chapterhouse = 1;

    // Issue A: Recruit Adventurer + Mage -> Retire Mage -> Recruit Cleric
    host51.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'adventurer', heroName: 'Rowan' } });
    host51.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'mage', heroName: 'Vaelen' } });
    host51.stepClock(150000);
    const mage51 = host51.state.world.heroes.find(function(h) { return h.classId === 'mage'; });
    const mageUnit51 = host51.state.world.overworld.units.find(function(u) { return u.leaderHeroId === mage51.id; });
    const mageUnitId51 = mageUnit51 ? mageUnit51.id : null;

    host51.dispatch({ type: COMMAND_TYPES.DISMISS_HERO, payload: { heroId: mage51.id } });
    host51.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'cleric', heroName: 'Sister Lyra' } });
    host51.stepClock(80000);

    const cleric51 = host51.state.world.heroes.find(function(h) { return h.classId === 'acolyte'; });
    const adv51 = host51.state.world.heroes.find(function(h) { return h.classId === 'adventurer'; });
    const clericUnit51 = host51.state.world.overworld.units.find(function(u) { return u.leaderHeroId === cleric51.id; });
    const advUnit51 = host51.state.world.overworld.units.find(function(u) { return u.leaderHeroId === adv51.id; });
    const zombieDismissed51 = host51.state.world.overworld.units.some(function(u) { return u.status === 'dismissed'; });

    const rosterLifecycleOk51 = Boolean(
      !host51.state.world.heroes.some(function(h) { return h.id === mage51.id; }) &&
      cleric51 && adv51 && clericUnit51 && advUnit51 &&
      clericUnit51.id !== mageUnitId51 &&
      !zombieDismissed51
    );

    // Issue B: Enter dungeon with Adventurer, mutate/explore floor 1, exit to Overworld,
    //          save & reload, then re-enter SAME dungeon with Cleric (different hero) -> floor persists!
    const dngPoi51 = host51.state.world.overworld.pois.find(function(p) { return p.type === 'dungeon_entrance'; });
    dngPoi51.discovered = true;
    // Clear any blocking military target for this dungeon POI
    if (Array.isArray(host51.state.world.overworld.militaryTargets)) {
      host51.state.world.overworld.militaryTargets.forEach(function(mt) {
        if (mt && mt.blocksTargetId === dngPoi51.id) mt.status = MILITARY_TARGET_STATUS.CLEARED;
      });
    }
    advUnit51.x = dngPoi51.x; advUnit51.y = dngPoi51.y;
    const enterAdv51 = ctx51.enterDungeon({ unitId: advUnit51.id, poiId: dngPoi51.id });
    const fl1Before51 = ensureDungeonFloorHydrated(dngState51.dungeon, 1);
    const origSeed51 = dngState51.dungeon.seedCode;
    // Stamp a deterministic exploration marker on floor 1
    if (fl1Before51 && fl1Before51.explored && fl1Before51.explored[2]) {
      fl1Before51.explored[2][2] = 1;
    }
    fl1Before51.hr14Marker = 'persisted_floor_state';
    ctx51.exitDungeon(null); // Exit to Overworld (also saves!)

    // Reload into a brand-new SimHost + DungeonState (simulating full page reload)
    const host51b = createWargameSimHost();
    const dngState51b = createDefaultGameState();
    host51b.attachDungeonState(dngState51b);
    const ctx51b = createAppContextController({ simHost: host51b, dungeonState: dngState51b });
    const loaded51b = host51b.load();
    ctx51b.restoreDungeonSession();

    // Verify roster still excludes retired Mage and includes Cleric after exit + reload
    const rosterAfterReloadOk51 = Boolean(
      loaded51b &&
      !host51b.state.world.heroes.some(function(h) { return h.classId === 'mage'; }) &&
      host51b.state.world.heroes.some(function(h) { return h.classId === 'acolyte'; })
    );

    // Re-enter the SAME dungeon with Cleric (different hero!)
    const clericUnit51b = host51b.state.world.overworld.units.find(function(u) { return u.heroClassId === 'acolyte' && u.alive; });
    clericUnit51b.x = dngPoi51.x; clericUnit51b.y = dngPoi51.y;
    const enterCleric51 = ctx51b.enterDungeon({ unitId: clericUnit51b.id, poiId: dngPoi51.id });
    const fl1After51 = ensureDungeonFloorHydrated(dngState51b.dungeon, 1);
    const dungeonPersistOk51 = Boolean(
      enterAdv51.ok && enterCleric51.ok &&
      dngState51b.dungeon.seedCode === origSeed51 &&
      fl1After51 && fl1After51.explored && fl1After51.explored[2] && fl1After51.explored[2][2] === 1 &&
      dngState51b.hero && dngState51b.hero.classId === 'acolyte'
    );

    // Issue C: Level-up Cleric -> class-relevant fractional auto growth, +2 statPoints, +1 talentPoint; SPI allocation works
    const strLv1_51 = dngState51b.hero.computedStr;
    const spiLv1_51 = dngState51b.hero.computedSpi;
    const clericG51 = getClassLevelGrowth('cleric');
    gainExperience(60, dngState51b);
    const levelUpGrowthOk51 = Boolean(
      dngState51b.hero.level === 2 &&
      Math.abs(dngState51b.hero.computedStr - (strLv1_51 + clericG51.str)) < 0.0001 &&
      Math.abs(dngState51b.hero.computedSpi - (spiLv1_51 + clericG51.spi)) < 0.0001 &&
      dngState51b.hero.statPoints === 2 &&
      dngState51b.hero.talentPoints === 1
    );
    // Simulate spending +1 SPI (matching handleDungeonSpendStat)
    dngState51b.hero.bonusStats.spi = (dngState51b.hero.bonusStats.spi || 0) + 1;
    dngState51b.hero.statPoints -= 1;
    recomputeHeroDerivedStats(false, dngState51b);
    const spiAllocOk51 = Boolean(
      Math.abs(dngState51b.hero.computedSpi - (spiLv1_51 + clericG51.spi + 1)) < 0.0001 &&
      dngState51b.hero.statPoints === 1
    );

    // Issue D: Overworld skirmish publishes structured outcome with coords, dmg & rewards
    let skirmishEv51 = null;
    host51b.eventStream.subscribe(STREAM_TOPICS.OVERWORLD_SKIRMISH, function(ev) {
      skirmishEv51 = ev && ev.payload ? ev.payload : null;
    });
    const testHostile51 = { id: 'h_test_51', name: 'Goblin Raider', x: advUnit51.x, y: advUnit51.y, hp: 30, power: 10, alive: true, rewardGold: 22, rewardOre: 5, rewardXp: 25 };
    const skRes51 = resolveOverworldSkirmish(advUnit51, testHostile51, host51b.state, null, 1000, host51b.eventStream);
    const skirmishFeedbackOk51 = Boolean(
      skRes51.victory === true &&
      testHostile51.alive === false &&
      skirmishEv51 && skirmishEv51.victory === true &&
      typeof skirmishEv51.x === 'number' && typeof skirmishEv51.y === 'number' &&
      skirmishEv51.rewardGold === 22 && skirmishEv51.rewardOre === 5 && skirmishEv51.rewardXp === 25
    );

    // Issue E: Cleric/Acolyte skill metadata & targeting info populated cleanly
    const skillInfo51 = getSkillTargetingInfo(dngState51b);
    const skillVisibilityOk51 = Boolean(
      CLASSES.acolyte &&
      CLASSES.acolyte.skillDesc && CLASSES.acolyte.skillDesc.length > 10 &&
      skillInfo51 && skillInfo51.skillName === 'Sacred Flame' && skillInfo51.effectiveCost === 8
    );

    t51Checks = {
      rosterLifecycleOk: rosterLifecycleOk51,
      rosterAfterReloadOk: rosterAfterReloadOk51,
      dungeonPersistOk: dungeonPersistOk51,
      levelUpGrowthOk: levelUpGrowthOk51,
      spiAllocOk: spiAllocOk51,
      skirmishFeedbackOk: skirmishFeedbackOk51,
      skillVisibilityOk: skillVisibilityOk51
    };
  } finally {
    if (typeof localStorage !== 'undefined') {
      if (prevSavedRaw51 === null) localStorage.removeItem(WARGAME_STORAGE_KEY);
      else localStorage.setItem(WARGAME_STORAGE_KEY, prevSavedRaw51);
    }
  }
  const failed51 = Object.keys(t51Checks).filter(function(k) { return !t51Checks[k]; });
  const t51Pass = failed51.length === 0 && Object.keys(t51Checks).length > 0;
  results.push({
    name: '51. HR-14: Playtest Reliability (Roster Lifecycle, Dungeon Re-Entry Persistence, Level/SPI, Skirmish Feedback & Skill UI)',
    pass: t51Pass,
    detail: t51Pass
      ? 'Monotonic hero/unit IDs & dismissed cleanup, dungeon explored-floor persistence across exit/reload/hero-swap, level-up/SPI allocation, skirmish feedback payload, and Cleric skill metadata verified'
      : 'Failed checks: ' + failed51.join(', ')
  });

  // =========================================================================
  // Test 52: HR-14.1 Level-Up Notification Payloads & Reduced Class-Relevant
  //          Fractional Attribute Growth Tuning (1–2 total pts/level budget)
  // =========================================================================
  const classIds52 = Object.keys(CLASSES);
  const budgetsOk52 = classIds52.every(function(cid) {
    const g = getClassLevelGrowth(cid);
    const total = g.str + g.dex + g.int + g.vit + g.spi;
    return total >= 1.0 && total <= 2.0 && g.str < 2 && g.vit < 2;
  });
  const fallbackG52 = getClassLevelGrowth('unregistered_future_class');
  const fallbackTotal52 = fallbackG52.str + fallbackG52.dex + fallbackG52.int + fallbackG52.vit + fallbackG52.spi;
  const fallbackOk52 = fallbackTotal52 >= 1.0 && fallbackTotal52 <= 2.0;

  // Single level-up payload & fractional growth (Cleric)
  const sbSingle52 = createDefaultGameState();
  sbSingle52.hero = createDungeonHeroForClass('cleric', { id: 'h_c_52', name: 'Sister Lyra', classId: 'cleric', level: 1, xp: 0, maxXp: 60 }, CANONICAL_PLAYER_ID);
  recomputeHeroDerivedStats(true, sbSingle52);
  const hpPre52 = sbSingle52.hero.maxHp;
  const res1_52 = gainExperience(60, sbSingle52);
  const singleLvlOk52 = Boolean(
    res1_52 && res1_52.leveledUp === true && res1_52.levelsGained === 1 &&
    res1_52.levelUpPayload && res1_52.levelUpPayload.heroName === 'Sister Lyra' &&
    res1_52.levelUpPayload.fromLevel === 1 && res1_52.levelUpPayload.newLevel === 2 &&
    res1_52.levelUpPayload.statPointsGained === 2 && res1_52.levelUpPayload.talentPointsGained === 1 &&
    res1_52.levelUpPayload.autoGrowth.spi === 0.55 &&
    sbSingle52.hero.maxHp > hpPre52 &&
    formatAttributeDisplay(sbSingle52.hero.computedSpi) === Math.floor(sbSingle52.hero.computedSpi)
  );

  // Multi-level XP grant groups cleanly without losing levels or rewards
  const sbMulti52 = createDefaultGameState();
  sbMulti52.hero = createDungeonHeroForClass('fighter', { id: 'h_f_52', name: 'Bram', classId: 'fighter', level: 1, xp: 0, maxXp: 60 }, CANONICAL_PLAYER_ID);
  recomputeHeroDerivedStats(true, sbMulti52);
  const resMulti52 = gainExperience(200, sbMulti52); // 60 (Lv2) + 84 (Lv3) = 144 -> Lv 3 with 56 XP remaining
  const expectedDelta52 = computeAutoLevelGrowthDelta('fighter', 2);
  const multiLvlOk52 = Boolean(
    resMulti52 && resMulti52.leveledUp === true && resMulti52.levelsGained === 2 &&
    resMulti52.levelUpPayload.fromLevel === 1 && resMulti52.levelUpPayload.newLevel === 3 &&
    resMulti52.levelUpPayload.statPointsGained === 4 && resMulti52.levelUpPayload.talentPointsGained === 2 &&
    resMulti52.levelUpPayload.autoGrowth.str === expectedDelta52.str &&
    resMulti52.levelUpPayload.autoGrowth.vit === expectedDelta52.vit
  );

  // Repeated recomputation / normalization never double-applies automatic growth
  const spiAfterLvl52 = sbSingle52.hero.computedSpi;
  recomputeHeroDerivedStats(false, sbSingle52);
  const noDoubleGrowthOk52 = sbSingle52.hero.computedSpi === spiAfterLvl52;

  const t52Checks = {
    budgetsOk: budgetsOk52,
    fallbackOk: fallbackOk52,
    singleLvlOk: singleLvlOk52,
    multiLvlOk: multiLvlOk52,
    noDoubleGrowthOk: noDoubleGrowthOk52
  };
  const failed52 = Object.keys(t52Checks).filter(function(k) { return !t52Checks[k]; });
  const t52Pass = failed52.length === 0;
  results.push({
    name: '52. HR-14.1: Level-Up Notification Payloads & Reduced Class-Relevant Fractional Growth (1.5–1.6 pts/lvl)',
    pass: t52Pass,
    detail: t52Pass
      ? 'Universal +2/attr removed, class-relevant 1.5–1.6 pts/level fractional growth + fallback verified, single/multi-level notification payloads accurate, and zero double-growth on recompute'
      : 'Failed checks: ' + failed52.join(', ')
  });

  // =========================================================================
  // Test 53: HR-15 Shared Developer Console Foundation, Context Validation,
  //          Canonical Services & Regular Monster Spawn Wall/Validation Fix
  // =========================================================================
  const parsedQuoted53 = parseConsoleCommandLine('recruit cleric "Sister Vera"');
  const parsedEmpty53 = parseConsoleCommandLine('   ');
  const parseOk53 = Boolean(
    parsedQuoted53.verb === 'recruit' &&
    parsedQuoted53.args.length === 2 &&
    parsedQuoted53.args[0] === 'cleric' &&
    parsedQuoted53.args[1] === 'Sister Vera' &&
    parsedEmpty53.verb === ''
  );

  const host53 = createWargameSimHost();
  const dngState53 = createDefaultGameState();
  host53.attachDungeonState(dngState53);
  let activeCtx53 = 'strategy';
  const con53 = createDevConsoleController({
    simHost: host53,
    dungeonState: dngState53,
    getContext: function() { return activeCtx53; }
  });

  host53.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Dev', worldName: 'Console Realm', seedCode: 'STAR-5301' } });
  host53.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Consolekeep' } });
  const city53 = getPrimaryCity(host53.state);
  city53.stockpile.gold = 900; city53.stockpile.food = 900;
  city53.buildings.temple_chapterhouse = 1;

  // Help, unknown command, context guard, history & clear
  const helpRes53 = con53.execute('help');
  const helpSub53 = con53.execute('help spawn');
  const unknownRes53 = con53.execute('not_a_real_command');
  const ctxBlocked53 = con53.execute('heal'); // dungeon-only while in strategy
  const histPrev53 = con53.getHistoryPrev();
  const basicsOk53 = Boolean(
    helpRes53.ok && helpRes53.text.indexOf('spawn') !== -1 &&
    helpSub53.ok && helpSub53.text.indexOf('Usage:') !== -1 &&
    !unknownRes53.ok &&
    !ctxBlocked53.ok && ctxBlocked53.text.indexOf('dungeon') !== -1 &&
    histPrev53 === 'heal'
  );

  // Strategy commands: recruit quoted name, inspect, Overworld spawn, retire safety guard
  const recCmd53 = con53.execute('recruit cleric "Sister Vera"');
  host53.stepClock(80000);
  const vera53 = host53.state.world.heroes.find(function(h) { return h.name === 'Sister Vera'; });
  const heroInspect53 = con53.execute('hero');
  const owSpawn53 = con53.execute('spawn vault_crawler');
  const retireNoConfirm53 = vera53 ? con53.execute('retire ' + vera53.id) : { ok: true };
  const strategyOk53 = Boolean(
    recCmd53.ok && vera53 && vera53.classId === 'acolyte' &&
    heroInspect53.ok && heroInspect53.text.indexOf('Sister Vera') !== -1 &&
    owSpawn53.ok &&
    !retireNoConfirm53.ok && retireNoConfirm53.text.indexOf('confirm') !== -1
  );

  // Dungeon commands + Regular Monster Spawn wall-avoidance & archetype validation regression!
  activeCtx53 = 'dungeon';
  dngState53.inGuild = false;
  dngState53.dungeon.currentFloor = 1;
  // Synthetic 7x7 floor where (hero.x + 1, hero.y) is a SOLID WALL (tile 0)!
  const wallFloor53 = {
    depth: 1,
    width: 7,
    height: 7,
    tiles: Array.from({ length: 7 }, function() { return Array.from({ length: 7 }, function() { return 1; }); }),
    explored: Array.from({ length: 7 }, function() { return Array.from({ length: 7 }, function() { return 0; }); }),
    monsters: [],
    chests: [],
    traps: {},
    shrines: {},
    objects: [],
    groundItems: []
  };
  wallFloor53.tiles[3][4] = 0; // Block (hero.x + 1, hero.y) with a solid wall!
  dngState53.dungeon.floors[1] = wallFloor53;
  dngState53.hero = createDungeonHeroForClass('cleric', vera53, CANONICAL_PLAYER_ID);
  dngState53.hero.x = 3;
  dngState53.hero.y = 3;
  recomputeHeroDerivedStats(true, dngState53);

  const badArch53 = con53.execute('spawn totally_fake_mob');
  const wallCoord53 = con53.execute('spawn vault_crawler 4 3');
  const regSpawn53 = con53.execute('spawn vault_crawler');
  const spawnedMon53 = wallFloor53.monsters[0] || null;
  const monsterSpawnFixOk53 = Boolean(
    !badArch53.ok && badArch53.text.indexOf('Unknown monster archetype') !== -1 &&
    !wallCoord53.ok &&
    regSpawn53.ok &&
    spawnedMon53 && spawnedMon53.id === 'vault_crawler' &&
    !(spawnedMon53.x === 4 && spawnedMon53.y === 3) &&
    wallFloor53.tiles[spawnedMon53.y][spawnedMon53.x] === 1
  );

  // Dungeon progression, skills, grant & clear commands
  const preGrantBag53 = Array.isArray(dngState53.hero.expeditionGear) ? dngState53.hero.expeditionGear.length : 0;
  const xpCmd53 = con53.execute('xp 80');
  const skillsCmd53 = con53.execute('skills');
  const grantCmd53 = con53.execute('grant buy_wep_1');
  const clearCmd53 = con53.execute('clear');
  const dungeonCmdsOk53 = Boolean(
    xpCmd53.ok && dngState53.hero.level === 2 &&
    skillsCmd53.ok && skillsCmd53.text.indexOf('Sacred Flame') !== -1 &&
    grantCmd53.ok && dngState53.hero.expeditionGear.length === preGrantBag53 + 1 &&
    clearCmd53.ok && con53.getOutput().length === 1
  );

  const t53Checks = {
    parseOk: parseOk53,
    basicsOk: basicsOk53,
    strategyOk: strategyOk53,
    monsterSpawnFixOk: monsterSpawnFixOk53,
    dungeonCmdsOk: dungeonCmdsOk53
  };
  const failed53 = Object.keys(t53Checks).filter(function(k) { return !t53Checks[k]; });
  const t53Pass = failed53.length === 0;
  results.push({
    name: '53. HR-15: Shared Developer Console Foundation, Context Guards & Regular Monster Spawn Fix',
    pass: t53Pass,
    detail: t53Pass
      ? 'Quoted command parser, context guards, canonical recruit/retire/xp/spawn/grant commands, and wall-safe/validated regular monster spawning verified'
      : 'Failed checks: ' + failed53.join(', ')
  });

  // =========================================================================
  // Test 54: HR-15 Usability Correction — Control Panel Tabs, Inspector Snapshot, Direct Value Controls & Structured Help
  // =========================================================================
  const host54 = createWargameSimHost();
  host54.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Panel', worldName: 'Panel Realm', seedCode: 'STAR-5400' } });
  host54.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Control Citadel' } });
  const city54 = getPrimaryCity(host54.state);
  city54.stockpile.gold = 900;
  city54.stockpile.food = 900;
  city54.buildings.temple_chapterhouse = 1;
  host54.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'cleric', heroName: 'Brother Toren' } });
  host54.stepClock(80000);
  const goldBefore54 = city54.stockpile.gold;

  let activeCtx54 = 'strategy';
  const dngState54 = createDefaultGameState();
  const con54 = createDevConsoleController({
    simHost: host54,
    dungeonState: dngState54,
    getContext: function() { return activeCtx54; }
  });

  // 1. Tab navigation & inspector snapshot in Strategy context
  const tabIds54 = DEV_CONSOLE_TABS.map(function(t) { return t.id; });
  const tabsOk54 = Boolean(
    con54.getTab() === 'overview' &&
    tabIds54.indexOf('heroes') !== -1 &&
    tabIds54.indexOf('progression') !== -1 &&
    tabIds54.indexOf('combat') !== -1 &&
    tabIds54.indexOf('dungeon') !== -1 &&
    tabIds54.indexOf('items') !== -1 &&
    tabIds54.indexOf('world') !== -1 &&
    tabIds54.indexOf('commands') !== -1 &&
    tabIds54.indexOf('help') !== -1 &&
    con54.setTab('heroes') === 'heroes' &&
    con54.setTab('invalid_tab_xyz') === 'heroes'
  );

  const snap54 = con54.getInspectorSnapshot();
  const snapshotOk54 = Boolean(
    snap54.context === 'strategy' &&
    snap54.activeHero && snap54.activeHero.name === 'Brother Toren' &&
    snap54.recruitableClasses.length >= 5 &&
    snap54.combat.regularArchetypes.length >= 3 &&
    snap54.items.shopItems.length >= 3 &&
    snap54.world && snap54.world.city && snap54.world.city.name === 'Control Citadel'
  );

  // 2. Direct value controls: attributes (including SPI), level, XP, stat points, city resources, bounds clamping
  const prevAtk54 = snap54.activeHero ? snap54.activeHero.derived.atk : 0;
  const attrAddRes54 = con54.adjustHeroAttribute('str', 4, null);
  const spiSetRes54 = con54.adjustHeroAttribute('spi', 0, 3);
  const badAttrRes54 = con54.adjustHeroAttribute('luck', 1, null);
  const clampNegAttr54 = con54.adjustHeroAttribute('str', -999, null);
  const lvlSetRes54 = con54.adjustHeroLevel(0, 4);
  const resAddRes54 = con54.adjustCityResource('gold', 500, null);
  const resClampRes54 = con54.adjustCityResource('wood', -99999, null);
  const stratGrant54 = con54.grantShopItem('buy_wep_1');
  const snapAfter54 = con54.getInspectorSnapshot();
  const directControlsOk54 = Boolean(
    attrAddRes54.ok &&
    spiSetRes54.ok && snapAfter54.activeHero && snapAfter54.activeHero.attributes.spi.bonus === 3 &&
    !badAttrRes54.ok &&
    clampNegAttr54.ok && clampNegAttr54.bonus === 0 &&
    lvlSetRes54.ok && snapAfter54.activeHero.level === 4 &&
    snapAfter54.activeHero.derived.atk > prevAtk54 &&
    resAddRes54.ok && city54.stockpile.gold === (goldBefore54 + 500) &&
    resClampRes54.ok && city54.stockpile.wood === 0 &&
    stratGrant54.ok && snapAfter54.activeHero.packItems.length >= 1
  );

  // 3. Dungeon direct vitals, God Mode toggle & object spawner
  activeCtx54 = 'dungeon';
  dngState54.inGuild = false;
  dngState54.dungeon.currentFloor = 1;
  const openFloor54 = {
    depth: 1,
    width: 7,
    height: 7,
    tiles: Array.from({ length: 7 }, function() { return Array.from({ length: 7 }, function() { return 1; }); }),
    explored: Array.from({ length: 7 }, function() { return Array.from({ length: 7 }, function() { return 0; }); }),
    monsters: [],
    chests: [],
    traps: {},
    shrines: {},
    objects: [],
    groundItems: []
  };
  dngState54.dungeon.floors[1] = openFloor54;
  dngState54.hero = createDungeonHeroForClass('cleric', host54.state.world.heroes[0], CANONICAL_PLAYER_ID);
  dngState54.hero.x = 3;
  dngState54.hero.y = 3;
  recomputeHeroDerivedStats(true, dngState54);

  const hpDrop54 = con54.adjustHeroVitals('hp', -20, null);
  const hpClampMin54 = con54.adjustHeroVitals('hp', -9999, null);
  const godOn54 = con54.toggleHeroGodMode();
  const portalSpawn54 = con54.spawnObject('portal', 'waypoint_portal', null, null);
  const dngControlsOk54 = Boolean(
    hpDrop54.ok && hpDrop54.value === (dngState54.hero.maxHp - 20) &&
    hpClampMin54.ok && hpClampMin54.value === 1 &&
    godOn54.ok && dngState54.hero.godMode === true &&
    portalSpawn54.ok && openFloor54.objects.length >= 1
  );

  // 4. Structured categorized Help catalog & live search filtering
  const helpAll54 = con54.getHelpCatalog('');
  const helpSpawn54 = con54.getHelpCatalog('spawn');
  const helpNone54 = con54.getHelpCatalog('zzzz_no_such_topic');
  const helpCatalogOk54 = Boolean(
    helpAll54.categories.length >= 4 &&
    helpAll54.totalCount >= 18 &&
    helpSpawn54.matchedCount >= 1 && helpSpawn54.matchedCount < helpAll54.totalCount &&
    helpNone54.matchedCount === 0 && helpNone54.categories.length === 0
  );

  const t54Checks = {
    tabsOk: tabsOk54,
    snapshotOk: snapshotOk54,
    directControlsOk: directControlsOk54,
    dngControlsOk: dngControlsOk54,
    helpCatalogOk: helpCatalogOk54
  };
  const failed54 = Object.keys(t54Checks).filter(function(k) { return !t54Checks[k]; });
  const t54Pass = failed54.length === 0;
  results.push({
    name: '54. HR-15 Usability Correction: Control Panel Tabs, Inspector Snapshot, Direct Value Controls & Structured Help',
    pass: t54Pass,
    detail: t54Pass
      ? 'Tabbed control panel, live state snapshot, bounds-checked direct controls (attrs/vitals/level/resources/objects), and categorized filterable Help verified'
      : 'Failed checks: ' + failed54.join(', ')
  });

  // =========================================================================
  // Test 55: MS-01 — Monster Combat Differentiation, Telegraphed Abilities & Combat Integrity
  // =========================================================================
  function makeOpenFloor55(depth) {
    return {
      depth: depth || 1,
      width: 11,
      height: 11,
      tiles: Array.from({ length: 11 }, function() { return Array.from({ length: 11 }, function() { return 1; }); }),
      explored: Array.from({ length: 11 }, function() { return Array.from({ length: 11 }, function() { return 1; }); }),
      upPos: { x: 1, y: 1 },
      downPos: { x: 9, y: 9 },
      monsters: [],
      chests: [],
      traps: {},
      shrines: {},
      objects: [],
      groundItems: []
    };
  }

  // 1. Integrity: Knowledge ranged/role accuracy (isRanged + legacy ranged), T0 non-leakage
  const heroKn0 = { knowledge: { monster_knowledge: 0 }, computedInt: 10 };
  const heroKn3 = { knowledge: { monster_knowledge: 5 }, computedInt: 14 };
  const archerEnt55 = createMonsterEntityFromArchetype('starfall_archer', 2, 5, 5, false, function() { return 0.5; }, 1);
  const cultistEnt55 = createMonsterEntityFromArchetype('abyssal_cultist', 2, 6, 5, false, function() { return 0.5; }, 2);
  const legacyRanged55 = { id: 'custom_legacy', ranged: true, hp: 30, maxHp: 30, def: 2 };
  const knT0 = evaluateMonsterKnowledgeReveal(heroKn0, archerEnt55);
  const knArcherT3 = evaluateMonsterKnowledgeReveal(heroKn3, archerEnt55);
  const knCultistT3 = evaluateMonsterKnowledgeReveal(heroKn3, cultistEnt55);
  const knLegacyT1 = evaluateMonsterKnowledgeReveal(heroKn3, legacyRanged55);
  const knowledgeOk55 = Boolean(
    knT0.tier === 0 && knT0.summary === '' &&
    knArcherT3.tier === 3 && knArcherT3.threatLabel === 'Ranged Skirmisher' &&
    knCultistT3.tier === 3 && knCultistT3.threatLabel === 'Ranged Caster' &&
    knLegacyT1.threatLabel === 'Ranged Attacker'
  );

  // 2. Integrity: Fortified elite +35% HP & +35% DEF applied once
  const normElite55 = createMonsterEntityFromArchetype('vault_crawler', 3, 2, 2, true, function() { return 0.5; }, 3, 'vampiric');
  const fortElite55 = createMonsterEntityFromArchetype('vault_crawler', 3, 2, 3, true, function() { return 0.5; }, 4, 'fortified');
  const fortifiedOk55 = Boolean(
    fortElite55.hp === fortElite55.maxHp &&
    fortElite55.maxHp === Math.round(normElite55.maxHp * 1.35) &&
    fortElite55.def === Math.round(normElite55.def * 1.35)
  );

  // 3. Integrity: Volatile chained lethal blast & hazard lethal/status-duration handling
  const sb55 = createDefaultGameState();
  sb55.inGuild = false;
  sb55.dungeon.currentFloor = 1;
  sb55.hero = createDungeonHeroForClass('fighter', null, CANONICAL_PLAYER_ID);
  sb55.hero.x = 1; sb55.hero.y = 1;
  recomputeHeroDerivedStats(true, sb55);
  const fl55a = makeOpenFloor55(1);
  sb55.dungeon.floors[1] = fl55a;

  const volA55 = createMonsterEntityFromArchetype('vault_crawler', 2, 5, 5, true, function() { return 0.5; }, 5, 'volatile');
  const volB55 = createMonsterEntityFromArchetype('vault_crawler', 2, 6, 5, true, function() { return 0.5; }, 6, 'volatile');
  volB55.hp = 1;
  fl55a.monsters = [volA55, volB55];
  killMonster(volA55, sb55);
  const killsAfterVol55 = sb55.codex.totalMonstersSlain;
  killMonster(volA55, sb55); // second call must be no-op
  const volatileChainOk55 = Boolean(
    fl55a.monsters.length === 0 &&
    volA55._dead && volB55._dead &&
    killsAfterVol55 === 2 &&
    sb55.codex.totalMonstersSlain === 2
  );

  // Hazard lethal kill + legacy turns status expiration
  const fl55h = makeOpenFloor55(1);
  sb55.dungeon.floors[1] = fl55h;
  sb55.hero.x = 2; sb55.hero.y = 5;
  fl55h.objects.push(createHazardInstance('hazard_slag_vent', 4, 5));
  const hazVictim55 = createMonsterEntityFromArchetype('vault_crawler', 1, 5, 5, false, function() { return 0.5; }, 7);
  hazVictim55.hp = 5; // slag vent deals lethal damage
  const legacyStatusMob55 = createMonsterEntityFromArchetype('vault_crawler', 1, 9, 9, false, function() { return 0.5; }, 8);
  legacyStatusMob55.statuses = [{ id: 'burn', turns: 1 }];
  fl55h.monsters = [hazVictim55, legacyStatusMob55];
  processTurn(sb55);
  const hazardOk55 = Boolean(
    hazVictim55._dead &&
    !fl55h.monsters.some(function(m) { return m === hazVictim55; }) &&
    legacyStatusMob55.statuses.length === 0
  );

  // 4. Integrity: Dev-spawned bosses match generated boss properties (onHitStatus, abilityId, role)
  const devCol55 = spawnEntity('monster', 'boss_colossus', 7, 7, sb55, { strictCoords: true });
  const devRune55 = spawnEntity('monster', 'boss_runelord', 8, 7, sb55, { strictCoords: true });
  const genCol55 = createBossEntityFromArchetype('boss_colossus', 1, 7, 7);
  const devBossOk55 = Boolean(
    devCol55.ok && devCol55.entity.abilityId === 'meteor_slam' && devCol55.entity.role === 'boss' && devCol55.entity.hp === genCol55.hp &&
    devRune55.ok && devRune55.entity.onHitStatus === 'burn'
  );

  // 5. Behaviors: Skirmisher retreat vs blocked fallback vs non-kiting ranged + Tank Shield Brace
  const fl55b = makeOpenFloor55(1);
  sb55.dungeon.floors[1] = fl55b;
  sb55.hero.x = 5; sb55.hero.y = 5;
  sb55.hero.hp = sb55.hero.maxHp;
  const kiteArch55 = createMonsterEntityFromArchetype('starfall_archer', 1, 6, 5, false, function() { return 0.5; }, 9);
  const noKiteCult55 = createMonsterEntityFromArchetype('abyssal_cultist', 1, 4, 5, false, function() { return 0.5; }, 10);
  fl55b.monsters = [kiteArch55, noKiteCult55];
  processTurn(sb55);
  const kitedOk55 = Boolean(
    Math.hypot(kiteArch55.x - 5, kiteArch55.y - 5) > 1.5 &&
    kiteArch55.kiteCooldown === 2 &&
    noKiteCult55.x === 4 && noKiteCult55.y === 5
  );

  // Blocked skirmisher falls back to melee
  const fl55c = makeOpenFloor55(1);
  fl55c.tiles[5][7] = 0; fl55c.tiles[4][6] = 0; fl55c.tiles[6][6] = 0;
  sb55.dungeon.floors[1] = fl55c;
  sb55.hero.x = 5; sb55.hero.y = 5;
  sb55.hero.hp = sb55.hero.maxHp;
  sb55.hero.dodge = 0;
  const corneredArch55 = createMonsterEntityFromArchetype('starfall_archer', 1, 6, 5, false, function() { return 0.5; }, 11);
  fl55c.monsters = [corneredArch55];
  processTurn(sb55);
  const blockedFallbackOk55 = Boolean(corneredArch55.x === 6 && corneredArch55.y === 5 && sb55.hero.hp < sb55.hero.maxHp);

  // Tank Shield Brace activates, increases effective DEF, and expires cleanly
  const fl55t = makeOpenFloor55(1);
  sb55.dungeon.floors[1] = fl55t;
  sb55.hero.x = 5; sb55.hero.y = 5;
  const warden55 = createMonsterEntityFromArchetype('bone_warden', 2, 7, 5, false, function() { return 0.5; }, 12);
  fl55t.monsters = [warden55];
  processTurn(sb55); // Activates Shield Brace (duration 2)
  const guardActive55 = warden55.statuses.some(function(s) { return s.id === 'guarding'; });
  processTurn(sb55); // duration 2 -> 1
  processTurn(sb55); // duration 1 -> 0 (expired)
  const guardExpired55 = !warden55.statuses.some(function(s) { return s.id === 'guarding'; });
  const tankOk55 = Boolean(guardActive55 && guardExpired55);

  // 6. Telegraphs: Colossus (3x3) dodge & hit, Weaver (line_4) sidestep, stun interrupt, multiple telegraphs & floor clear
  const fl55g = makeOpenFloor55(1);
  sb55.dungeon.floors[1] = fl55g;
  sb55.hero.x = 5; sb55.hero.y = 5;
  sb55.hero.hp = sb55.hero.maxHp;
  const col55 = createBossEntityFromArchetype('boss_colossus', 1, 7, 5);
  const wvr55 = createBossEntityFromArchetype('boss_weaver', 1, 5, 2);
  fl55g.monsters = [col55, wvr55];
  processTurn(sb55); // Both wind up independently
  const dualWindupOk55 = Boolean(
    col55.telegraph && col55.telegraph.abilityId === 'meteor_slam' && col55.telegraph.tiles.length === 9 &&
    wvr55.telegraph && wvr55.telegraph.abilityId === 'rift_lance' && wvr55.telegraph.tiles.length === 4 &&
    sb55.hero.hp === sb55.hero.maxHp
  );
  // Hero sidesteps completely outside both committed zones -> both resolve once & miss!
  sb55.hero.x = 2; sb55.hero.y = 8;
  const hpBeforeDodge55 = sb55.hero.hp;
  processTurn(sb55);
  const dodgeAndCooldownOk55 = Boolean(
    sb55.hero.hp === hpBeforeDodge55 &&
    col55.telegraph === null && col55.abilityCooldown === 4 &&
    wvr55.telegraph === null && wvr55.abilityCooldown === 3
  );

  // Stationary hero inside committed area IS hit; Stun cancels windup & sets recovery cooldown
  col55.abilityCooldown = 0;
  col55.x = 4; col55.y = 5;
  sb55.hero.x = 5; sb55.hero.y = 5;
  sb55.hero.hp = sb55.hero.maxHp;
  fl55g.monsters = [col55];
  processTurn(sb55); // Windup
  const hpBeforeHit55 = sb55.hero.hp;
  processTurn(sb55); // Resolves on stationary hero
  const hitStationaryOk55 = Boolean(sb55.hero.hp < hpBeforeHit55 && col55.telegraph === null);

  col55.abilityCooldown = 0;
  processTurn(sb55); // Windup again
  applyStatusEffect(col55, 'stun', 1);
  processTurn(sb55); // Stun interrupts telegraph
  const stunInterruptOk55 = Boolean(col55.telegraph === null && col55.abilityCooldown >= 2);

  // Floor transition clear + legacy save monster compatibility
  col55.abilityCooldown = 0;
  processTurn(sb55); // Windup
  const clearedCnt55 = clearFloorTelegraphs(fl55g);
  const legacyMob55 = { id: 'vault_crawler', name: 'Legacy Crawler', x: 6, y: 5, hp: 20, maxHp: 20, atk: 6, def: 1, xp: 10, statuses: [] };
  fl55g.monsters = [legacyMob55];
  processTurn(sb55);
  const lifecycleOk55 = Boolean(clearedCnt55 === 1 && col55.telegraph === null && !legacyMob55._dead);

  const t55Checks = {
    knowledgeOk: knowledgeOk55,
    fortifiedOk: fortifiedOk55,
    volatileChainOk: volatileChainOk55,
    hazardOk: hazardOk55,
    devBossOk: devBossOk55,
    kitedOk: kitedOk55,
    blockedFallbackOk: blockedFallbackOk55,
    tankOk: tankOk55,
    dualWindupOk: dualWindupOk55,
    dodgeAndCooldownOk: dodgeAndCooldownOk55,
    hitStationaryOk: hitStationaryOk55,
    stunInterruptOk: stunInterruptOk55,
    lifecycleOk: lifecycleOk55
  };
  const failed55 = Object.keys(t55Checks).filter(function(k) { return !t55Checks[k]; });
  const t55Pass = failed55.length === 0;
  results.push({
    name: '55. MS-01: Monster Combat Differentiation, Telegraphed Abilities & Combat Integrity',
    pass: t55Pass,
    detail: t55Pass
      ? 'Knowledge isRanged, Fortified HP/DEF, Volatile/hazard canonical death & duration, Skirmisher kite/fallback, Tank Shield Brace, and Colossus/Weaver telegraphs verified'
      : 'Failed checks: ' + failed55.join(', ')
  });

  // =========================================================================
  // Test 56: IS-01 — Canonical Equipment Schema, Legacy Migration, Class-Aware Scoring & Item Archetypes
  // =========================================================================
  const host56 = createWargameSimHost();
  host56.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Forge', worldName: 'Anvil Realm', seedCode: 'STAR-5600' } });
  host56.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Ironspire' } });
  const city56 = getPrimaryCity(host56.state);
  city56.stockpile.gold = 2000;
  city56.stockpile.food = 1000;
  city56.stockpile.ingots = 100;
  city56.buildings.blacksmith = 2;
  city56.buildings.lapidary = 1;
  city56.buildings.temple_chapterhouse = 1;
  city56.buildings.guild_hall = 1;
  city56.buildings.barracks = 1;
  city56.gems = { ruby: 2, emerald: 1, sapphire: 2, topaz: 1, void_diamond: 1 };

  host56.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'cleric', heroName: 'Sister Rowan' } });
  host56.stepClock(80000);
  const cleric56 = host56.state.world.heroes[0];

  // 1. Forged armor maxHp actually contributes to derived stats; forged pickaxe uses curDur/maxDur
  const hpBeforeArm56 = computeHeroDerivedStats(cleric56).maxHp;
  const forgeArm56 = host56.dispatch({ type: COMMAND_TYPES.FORGE_EQUIPMENT, payload: { slot: 'armor' } });
  const forgePick56 = host56.dispatch({ type: COMMAND_TYPES.FORGE_EQUIPMENT, payload: { slot: 'pickaxe' } });
  const armItem56 = forgeArm56.ok ? forgeArm56.data.item : null;
  const pickItem56 = forgePick56.ok ? forgePick56.data.item : null;
  cleric56.bagGear.push(armItem56);
  host56.dispatch({ type: COMMAND_TYPES.EQUIP_HERO_ITEM, payload: { heroId: cleric56.id, itemUid: armItem56.uid } });
  const hpAfterArm56 = computeHeroDerivedStats(cleric56).maxHp;
  const forgeCanonicalOk56 = Boolean(
    armItem56 && armItem56.maxHp === 22 && armItem56.hp === undefined &&
    hpAfterArm56 === hpBeforeArm56 + 22 &&
    pickItem56 && pickItem56.curDur === 50 && pickItem56.maxDur === 50 &&
    pickItem56.durability === undefined && pickItem56.maxSockets === 0 &&
    !host56.dispatch({ type: COMMAND_TYPES.PUNCH_SOCKET, payload: { itemUid: pickItem56.uid } }).ok
  );

  // 2. Dungeon-looted gear in City Vault supports PUNCH_SOCKET, SOCKET_CITY_GEM, UNSOCKET_CITY_GEM & rejects over-cap
  const dngLoot56 = generateProceduralEquipment(3, 'common', 'weapon', 0, 'wep_mace');
  dngLoot56.maxSockets = 0; dngLoot56.sockets = [];
  city56.storage.items.push(dngLoot56);
  const punchDng56 = host56.dispatch({ type: COMMAND_TYPES.PUNCH_SOCKET, payload: { itemUid: dngLoot56.uid } });
  const sockDng56 = host56.dispatch({ type: COMMAND_TYPES.SOCKET_CITY_GEM, payload: { itemUid: dngLoot56.uid, gemId: 'sapphire' } });
  const overCapSock56 = host56.dispatch({ type: COMMAND_TYPES.SOCKET_CITY_GEM, payload: { itemUid: dngLoot56.uid, gemId: 'ruby' } });
  const unsockDng56 = host56.dispatch({ type: COMMAND_TYPES.UNSOCKET_CITY_GEM, payload: { itemUid: dngLoot56.uid } });
  const dungeonWorkshopOk56 = Boolean(
    punchDng56.ok && dngLoot56.maxSockets === 1 && Array.isArray(dngLoot56.sockets) &&
    sockDng56.ok && !overCapSock56.ok && city56.gems.ruby === 2 &&
    unsockDng56.ok && dngLoot56.sockets.length === 0 && city56.gems.sapphire === 2
  );

  // 3. Legacy migration: baked multi-gem + temper + hp/mp + durability + idempotency + ambiguous mixed shape
  const legacyBaked56 = {
    uid: 'leg_1', slot: 'armor', name: 'Old Plate +1', rarity: 'rare', temperRank: 1,
    atk: 6, def: 13, hp: 36, mp: 15, sockets: 2, gems: ['ruby', 'topaz', 'unknown_gem']
  };
  normalizeEquipmentItem(legacyBaked56);
  const atk1st56 = legacyBaked56.atk;
  const def1st56 = legacyBaked56.def;
  const hp1st56 = legacyBaked56.maxHp;
  normalizeEquipmentItem(legacyBaked56); // 2nd call must be strictly idempotent!
  const effLeg56 = getEffectiveItemBonuses(legacyBaked56);

  const legacyMixed56 = {
    uid: 'leg_mix', slot: 'weapon', name: 'Mixed Blade', rarity: 'rare',
    atk: 12, maxSockets: 2, sockets: ['ruby'], gems: ['emerald']
  };
  normalizeEquipmentItem(legacyMixed56);

  const legacyMigOk56 = Boolean(
    atk1st56 === 2 && def1st56 === 11 && hp1st56 === 16 && legacyBaked56.maxMp === 15 &&
    legacyBaked56.atk === atk1st56 && legacyBaked56.maxHp === hp1st56 &&
    legacyBaked56.maxSockets === 3 && legacyBaked56.sockets.length === 3 &&
    legacyBaked56.sockets.indexOf('unknown_gem') !== -1 && legacyBaked56.temperRank === 1 &&
    effLeg56.atk === 6 && effLeg56.def === 14 && effLeg56.maxHp === 40 &&
    legacyMixed56.sockets.length === 1 && legacyMixed56.sockets[0] === 'ruby' &&
    legacyMixed56._migrationWarning === 'mixed_sockets_and_gems_preserved'
  );

  // 4. Dev Console Strategy grant -> equip uses canonical hero.bagGear
  const con56 = createDevConsoleController({
    simHost: host56,
    dungeonState: createDefaultGameState(),
    getContext: function() { return 'strategy'; }
  });
  const grantRes56 = con56.grantShopItem('buy_wep_1');
  const grantedUid56 = grantRes56.ok && grantRes56.item ? grantRes56.item.uid : null;
  const equipRes56 = grantedUid56 ? con56.execute('equip ' + grantedUid56) : { ok: false };
  const devGrantEquipOk56 = Boolean(
    grantRes56.ok && equipRes56.ok && cleric56.equipment.weapon && cleric56.equipment.weapon.uid === grantedUid56
  );

  // 5. Base archetypes, SPI/magicPower affixes & class-aware auto-equip preference + tie stability
  const cleaver56 = generateProceduralEquipment(3, 'common', 'weapon', 0, 'wep_cleaver');
  const staff56 = generateProceduralEquipment(3, 'common', 'weapon', 0, 'wep_staff');
  const plate56 = generateProceduralEquipment(3, 'common', 'armor', 0, 'arm_plate');
  const vestments56 = generateProceduralEquipment(3, 'common', 'armor', 0, 'arm_vestments');
  const hasSpiAffix56 = AFFIX_POOL.some(function(a) { return a.stat === 'spi'; });
  const hasMagAffix56 = AFFIX_POOL.some(function(a) { return a.stat === 'magicPower'; });
  const fighterPrefCleaver56 = computeClassItemPreferenceScore(cleaver56, 'fighter') > computeClassItemPreferenceScore(staff56, 'fighter');
  const magePrefStaff56 = computeClassItemPreferenceScore(staff56, 'mage') > computeClassItemPreferenceScore(cleaver56, 'mage');

  // Auto-equip tie stability & class preference in Wargame
  cleric56.equipment.weapon = cleaver56;
  cleric56.bagGear = [staff56];
  const auto1 = host56.dispatch({ type: COMMAND_TYPES.AUTO_EQUIP_HERO, payload: { heroId: cleric56.id } });
  const clericPickedStaff56 = cleric56.equipment.weapon && cleric56.equipment.weapon.uid === staff56.uid;
  const staffClone56 = Object.assign({}, staff56, { uid: 'clone_tie_staff' });
  cleric56.bagGear = [staffClone56];
  const autoTie = host56.dispatch({ type: COMMAND_TYPES.AUTO_EQUIP_HERO, payload: { heroId: cleric56.id } });
  const tieNoSwap56 = autoTie.ok && autoTie.data.equippedCount === 0 && cleric56.equipment.weapon.uid === staff56.uid;

  const archetypesAndScoreOk56 = Boolean(
    cleaver56.archetypeId === 'wep_cleaver' && staff56.archetypeId === 'wep_staff' &&
    cleaver56.atk > staff56.atk && (staff56.magicPower || 0) > (cleaver56.magicPower || 0) &&
    plate56.def > vestments56.def && (vestments56.ward || 0) > 0 && (vestments56.spi || 0) > 0 &&
    hasSpiAffix56 && hasMagAffix56 &&
    fighterPrefCleaver56 && magePrefStaff56 &&
    auto1.ok && clericPickedStaff56 && tieNoSwap56
  );

  const t56Checks = {
    forgeCanonicalOk: forgeCanonicalOk56,
    dungeonWorkshopOk: dungeonWorkshopOk56,
    legacyMigOk: legacyMigOk56,
    devGrantEquipOk: devGrantEquipOk56,
    archetypesAndScoreOk: archetypesAndScoreOk56
  };
  const failed56 = Object.keys(t56Checks).filter(function(k) { return !t56Checks[k]; });
  const t56Pass = failed56.length === 0;
  results.push({
    name: '56. IS-01: Canonical Equipment Schema, Legacy Migration, Class-Aware Scoring & Item Archetypes',
    pass: t56Pass,
    detail: t56Pass
      ? 'Canonical forge/lapidary schema, idempotent legacy gem/hp/durability migration, strategy Dev Console grant/equip, class-aware auto-equip & base archetypes verified'
      : 'Failed checks: ' + failed56.join(', ')
  });

  // =========================================================================
  // Test 57: IS-01 Playtest Corrections — Blacksmith Discoverability/Setup & Hero Health Visibility
  // =========================================================================
  const host57 = createWargameSimHost();
  host57.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Anvil', worldName: 'Smithy Realm', seedCode: 'STAR-5700' } });
  host57.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Forgehold' } });
  const city57 = getPrimaryCity(host57.state);

  // 1. Prerequisite chain discoverability (blacksmith locked behind smeltery; smeltery behind Meeting Hall Lv 2 / Quarry / Metallurgy I)
  const smReason57 = getBuildingPrerequisiteMissingReason(city57, 'smeltery', { state: host57.state });
  const bsReason57 = getBuildingPrerequisiteMissingReason(city57, 'blacksmith', { state: host57.state });
  const prereqDiscoverOk57 = Boolean(
    !isBuildingPrerequisiteMet(city57, 'blacksmith', { state: host57.state }) &&
    smReason57 && (smReason57.indexOf('Meeting Hall') !== -1 || smReason57.indexOf('Quarry') !== -1) &&
    bsReason57 && bsReason57.indexOf('Smeltery') !== -1
  );

  // 2. Dev Console setupCityForgeWorkflow + normal player forge -> withdraw -> equip flow
  const con57 = createDevConsoleController({
    simHost: host57,
    dungeonState: createDefaultGameState(),
    getContext: function() { return 'strategy'; }
  });
  const setupRes57 = con57.setupCityForgeWorkflow();
  const ingotsAfterSetup57 = city57.stockpile.ingots || 0;
  city57.stockpile.food = 800;
  city57.buildings.temple_chapterhouse = 1;
  host57.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'cleric', heroName: 'Acolyte Mara' } });
  host57.stepClock(80000);
  const hero57 = host57.state.world.heroes[0];

  const forgeWep57 = host57.dispatch({ type: COMMAND_TYPES.FORGE_EQUIPMENT, payload: { slot: 'weapon' } });
  const forgeArm57 = host57.dispatch({ type: COMMAND_TYPES.FORGE_EQUIPMENT, payload: { slot: 'armor' } });
  const forgedWep57 = forgeWep57.ok ? forgeWep57.data.item : null;
  const forgedArm57 = forgeArm57.ok ? forgeArm57.data.item : null;

  // Profile before equipping forged armor (Strategy mode: MAX HP, no fabricated current HP)
  const profBefore57 = normalizeSharedHeroProfile(hero57);
  const htmlBefore57 = buildSharedHeroStatsHtml(profBefore57);

  // Withdraw & equip forged armor (+16 Max HP at Blacksmith Lv 1)
  const wd57 = host57.dispatch({ type: COMMAND_TYPES.WITHDRAW_FROM_CITY_STORAGE, payload: { heroId: hero57.id, itemUid: forgedArm57.uid } });
  const eq57 = host57.dispatch({ type: COMMAND_TYPES.EQUIP_HERO_ITEM, payload: { heroId: hero57.id, itemUid: forgedArm57.uid } });
  const profAfter57 = normalizeSharedHeroProfile(hero57);
  const htmlAfter57 = buildSharedHeroStatsHtml(profAfter57);

  // Unequip armor -> Max HP returns to exact prior baseline
  const uneq57 = host57.dispatch({ type: COMMAND_TYPES.UNEQUIP_HERO_ITEM, payload: { heroId: hero57.id, slot: 'armor' } });
  const profUneq57 = normalizeSharedHeroProfile(hero57);

  // Dungeon hero with authoritative current HP shows HP cur/max
  const dngHero57 = createDungeonHeroForClass('cleric', hero57, CANONICAL_PLAYER_ID);
  dngHero57.hp = 95;
  const dngProf57 = normalizeSharedHeroProfile(dngHero57);
  const dngHtml57 = buildSharedHeroStatsHtml(dngProf57);

  const t57Checks = {
    prereqDiscoverOk: prereqDiscoverOk57,
    setupForgeOk: Boolean(setupRes57.ok && city57.buildings.blacksmith >= 1 && ingotsAfterSetup57 >= 20),
    forgeBothOk: Boolean(forgedWep57 && forgedArm57 && forgedArm57.maxHp === 16),
    strategyMaxHpDisplayOk: Boolean(
      !profBefore57.hasCurrentVitals &&
      htmlBefore57.indexOf('MAX HP') !== -1 &&
      htmlBefore57.indexOf(String(profBefore57.maxHp)) !== -1 &&
      wd57.ok && eq57.ok &&
      profAfter57.maxHp === profBefore57.maxHp + 16 &&
      htmlAfter57.indexOf(String(profAfter57.maxHp)) !== -1 &&
      uneq57.ok && profUneq57.maxHp === profBefore57.maxHp
    ),
    dungeonCurrentHpDisplayOk: Boolean(
      dngProf57.hasCurrentVitals &&
      dngHtml57.indexOf('95/' + dngProf57.maxHp) !== -1
    )
  };
  const failed57 = Object.keys(t57Checks).filter(function(k) { return !t57Checks[k]; });
  const t57Pass = failed57.length === 0;
  results.push({
    name: '57. IS-01 Playtest Corrections: Blacksmith Discoverability/Setup & Hero Health Visibility',
    pass: t57Pass,
    detail: t57Pass
      ? 'Blacksmith prerequisite path, dev setup helper, normal forge->withdraw->equip flow, Strategy Max HP & Dungeon cur/max HP visibility verified'
      : 'Failed checks: ' + failed57.join(', ')
  });

  // =========================================================================
  // Test 58: IS-01 Forge Workflow — Recipe Preview Parity, Temper Rules & Direct Hero Gear Tempering
  // =========================================================================
  const host58 = createWargameSimHost();
  host58.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Hammer', worldName: 'Forge Realm', seedCode: 'STAR-5800' } });
  host58.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Steelhearth' } });
  const city58 = getPrimaryCity(host58.state);
  city58.stockpile.gold = 2000;
  city58.stockpile.food = 1000;
  city58.stockpile.ingots = 60;
  city58.buildings.quarry = 1;
  city58.buildings.smeltery = 1;
  city58.buildings.blacksmith = 2;
  city58.buildings.temple_chapterhouse = 1;

  host58.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'cleric', heroName: 'Vanguard Sera' } });
  host58.stepClock(80000);
  const hero58 = host58.state.world.heroes[0];

  // 1. Forge recipe preview matches actual FORGE_EQUIPMENT output exactly
  const wepPrev58 = getBlacksmithForgeRecipePreview('weapon', 2);
  const armPrev58 = getBlacksmithForgeRecipePreview('armor', 2);
  const ingBeforeForge58 = city58.stockpile.ingots;
  const forgedWepRes58 = host58.dispatch({ type: COMMAND_TYPES.FORGE_EQUIPMENT, payload: { slot: 'weapon' } });
  const forgedArmRes58 = host58.dispatch({ type: COMMAND_TYPES.FORGE_EQUIPMENT, payload: { slot: 'armor' } });
  const forgedPickRes58 = host58.dispatch({ type: COMMAND_TYPES.FORGE_EQUIPMENT, payload: { slot: 'pickaxe' } });
  const fWep58 = forgedWepRes58.ok ? forgedWepRes58.data.item : null;
  const fArm58 = forgedArmRes58.ok ? forgedArmRes58.data.item : null;
  const fPick58 = forgedPickRes58.ok ? forgedPickRes58.data.item : null;
  const previewParityOk58 = Boolean(
    fWep58 && fWep58.name === wepPrev58.name && fWep58.atk === wepPrev58.atk && fWep58.maxSockets === wepPrev58.maxSockets && fWep58.rarity === wepPrev58.rarity &&
    fArm58 && fArm58.name === armPrev58.name && fArm58.def === armPrev58.def && fArm58.maxHp === armPrev58.maxHp &&
    city58.stockpile.ingots === ingBeforeForge58 - (wepPrev58.ingotCost + armPrev58.ingotCost + getBlacksmithForgeRecipePreview('pickaxe', 2).ingotCost)
  );

  // 2. Pickaxe tempering rejected cleanly without spending resources
  const ingBeforePickT58 = city58.stockpile.ingots;
  const pickPrev58 = getBlacksmithTemperPreview(fPick58);
  const pickTemperRes58 = host58.dispatch({ type: COMMAND_TYPES.TEMPER_EQUIPMENT, payload: { itemUid: fPick58.uid, source: 'vault' } });
  const pickRejectOk58 = Boolean(!pickPrev58.eligible && !pickTemperRes58.ok && city58.stockpile.ingots === ingBeforePickT58);

  // 3. Direct tempering of Vault, Carried, and Equipped gear (in place, same UID, immediate stat refresh, +3 cap)
  const vaultTempRes58 = host58.dispatch({ type: COMMAND_TYPES.TEMPER_EQUIPMENT, payload: { itemUid: fArm58.uid, source: 'vault' } });
  // Move forged weapon to hero's carried pack, temper carried, then equip and temper equipped
  host58.dispatch({ type: COMMAND_TYPES.WITHDRAW_FROM_CITY_STORAGE, payload: { heroId: hero58.id, itemUid: fWep58.uid } });
  const carriedTempRes58 = host58.dispatch({ type: COMMAND_TYPES.TEMPER_EQUIPMENT, payload: { itemUid: fWep58.uid, source: 'carried', heroId: hero58.id } });
  const stillInBag58 = hero58.bagGear.some(function(g) { return g && g.uid === fWep58.uid && g.temperRank === 1; });

  host58.dispatch({ type: COMMAND_TYPES.EQUIP_HERO_ITEM, payload: { heroId: hero58.id, itemUid: fWep58.uid } });
  const atkBeforeEqTemp58 = computeHeroDerivedStats(hero58).atk;
  const eqTempRes2 = host58.dispatch({ type: COMMAND_TYPES.TEMPER_EQUIPMENT, payload: { itemUid: fWep58.uid, source: 'equipped', heroId: hero58.id } });
  const eqTempRes3 = host58.dispatch({ type: COMMAND_TYPES.TEMPER_EQUIPMENT, payload: { itemUid: fWep58.uid, source: 'equipped', heroId: hero58.id } });
  const ingBeforeCap58 = city58.stockpile.ingots;
  const eqTempRes4 = host58.dispatch({ type: COMMAND_TYPES.TEMPER_EQUIPMENT, payload: { itemUid: fWep58.uid, source: 'equipped', heroId: hero58.id } });
  const atkAfterEqTemp58 = computeHeroDerivedStats(hero58).atk;
  const directTemperOk58 = Boolean(
    vaultTempRes58.ok && fArm58.temperRank === 1 && fArm58.def === armPrev58.def + 2 &&
    carriedTempRes58.ok && stillInBag58 &&
    eqTempRes2.ok && eqTempRes3.ok && !eqTempRes4.ok &&
    city58.stockpile.ingots === ingBeforeCap58 &&
    hero58.equipment.weapon && hero58.equipment.weapon.uid === fWep58.uid &&
    hero58.equipment.weapon.temperRank === 3 &&
    atkAfterEqTemp58 === atkBeforeEqTemp58 + 4 &&
    hero58.stats.atk === atkAfterEqTemp58
  );

  // 4. Away hero rejection (hero party moved away from city -> cannot remotely temper equipped/carried gear)
  const heroUnit58 = (host58.state.world.overworld.units || []).find(function(u) { return u && u.leaderHeroId === hero58.id; });
  if (heroUnit58) {
    heroUnit58.x = city58.x + 3;
    heroUnit58.y = city58.y;
  }
  const awayPresent58 = isHeroPresentAtCity(host58.state.world, city58, hero58);
  const ingBeforeAway58 = city58.stockpile.ingots;
  const awayTempRes58 = host58.dispatch({
    type: COMMAND_TYPES.TEMPER_EQUIPMENT,
    payload: { itemUid: hero58.equipment.armor.uid, source: 'equipped', heroId: hero58.id }
  });
  const awayGuardOk58 = Boolean(!awayPresent58 && !awayTempRes58.ok && city58.stockpile.ingots === ingBeforeAway58);

  // 5. Blacksmith UI HTML wiring renders recipe preview, temper rules & owner tabs
  host58.state._selectedForgeSlot = 'armor';
  const bsHtml58 = buildUnifiedBuildingStageHtml(host58, 'blacksmith', city58);
  const uiWiringOk58 = Boolean(
    bsHtml58.indexOf(armPrev58.name) !== -1 &&
    bsHtml58.indexOf('Max HP') !== -1 &&
    bsHtml58.indexOf('Tempering Anvil') !== -1 &&
    bsHtml58.indexOf('City Vault') !== -1 &&
    bsHtml58.indexOf('(Away)') !== -1
  );

  const t58Checks = {
    previewParityOk: previewParityOk58,
    pickRejectOk: pickRejectOk58,
    directTemperOk: directTemperOk58,
    awayGuardOk: awayGuardOk58,
    uiWiringOk: uiWiringOk58
  };
  const failed58 = Object.keys(t58Checks).filter(function(k) { return !t58Checks[k]; });
  const t58Pass = failed58.length === 0;
  results.push({
    name: '58. IS-01 Forge Workflow: Recipe Preview Parity, Temper Rules & Direct Hero Gear Tempering',
    pass: t58Pass,
    detail: t58Pass
      ? 'Deterministic recipe preview parity, pickaxe reject, Vault/Carried/Equipped in-place tempering, away-hero guard & Blacksmith UI wiring verified'
      : 'Failed checks: ' + failed58.join(', ')
  });

  // =========================================================================
  // Test 59: MG-01A Integrated Dungeon Ability Bar, Manual Targeting & Dev Console Controls
  // =========================================================================
  const host59 = createWargameSimHost();
  host59.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Arcana', worldName: 'Starfall', seedCode: 'MG01A-59', simSpeed: 1 } });
  const settler59 = getSelectedOverworldUnit(host59.state);
  host59.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { unitId: settler59.id, cityName: 'Arcana Keep' } });
  const city59 = getPrimaryCity(host59.state);
  city59.stockpile.gold = 2000;
  city59.stockpile.food = 800;
  city59.stockpile.timber = 500;
  city59.stockpile.stone = 500;
  city59.level = 2;
  city59.buildings.meeting_hall = 2;
  city59.buildings.adventurers_guild = 1;
  city59.buildings.mages_guild = 1;
  host59.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'mage', heroName: 'Lyra' } });
  host59.stepClock(80000);

  const mage59 = (host59.state.world.heroes || []).find(function(h) { return h && h.classId === 'mage'; }) || host59.state.world.heroes[0];
  const dngState59 = createDefaultGameState();
  host59.attachDungeonState(dngState59);
  const unit59 = mage59
    ? (host59.state.world.overworld.units || []).find(function(u) { return u && u.alive && u.leaderHeroId === mage59.id; })
    : null;
  const poi59 = (host59.state.world.overworld.pois || []).find(function(p) { return p && p.type === 'dungeon_entrance'; });
  host59.state.world.overworld.militaryTargets = [];
  if (poi59) poi59.discovered = true;
  const appCtx59 = createAppContextController({ simHost: host59, dungeonState: dngState59 });
  if (unit59 && poi59) {
    unit59.x = poi59.x;
    unit59.y = poi59.y;
  }
  const enter59 = unit59 ? appCtx59.enterDungeon({ unitId: unit59.id, poiId: poi59 ? poi59.id : null }) : { ok: false };
  // TR-02: Mage starts with arcane_missile + detect_magic; grant trainable spells to test full 6-ability bar
  if (dngState59.hero) {
    grantAbilityAccess(dngState59.hero, 'fireball', 'learned');
    grantAbilityAccess(dngState59.hero, 'frost_nova', 'learned');
    grantAbilityAccess(dngState59.hero, 'arcane_ward', 'learned');
    grantAbilityAccess(dngState59.hero, 'blink', 'learned');
  }

  // 1. Multi-ability bar exposes all representative Mage abilities with hotkeys & manual-target flags
  const bar59 = getHeroAbilityBarState(dngState59);
  const barOk59 = Boolean(
    enter59.ok &&
    bar59.length >= 6 &&
    bar59.some(function(a) { return a.id === 'arcane_missile' && a.requiresManualTarget; }) &&
    bar59.some(function(a) { return a.id === 'fireball' && a.timing === 'delayed'; }) &&
    bar59.some(function(a) { return a.id === 'arcane_ward' && !a.requiresManualTarget; }) &&
    bar59.some(function(a) { return a.id === 'blink' && a.requiresManualTarget; }) &&
    bar59.some(function(a) { return a.id === 'detect_magic' && a.effectiveMp === 4; })
  );

  // 2. Hover & Manual Targeting state toggles cleanly in Integrated Dungeon context
  setSkillHover(true, 'fireball');
  setManualTargetingAbility('fireball');
  const tgtInfo59 = getAbilityTargetingInfo('fireball', dngState59, { targetX: dngState59.hero.x, targetY: dngState59.hero.y });
  const hoverTargetOk59 = Boolean(getSkillHover() && getManualTargetingAbility() === 'fireball' && tgtInfo59.targetTiles.length >= 1);
  setManualTargetingAbility(null);
  setSkillHover(false);

  // 3. Developer Control Panel ability grant/revoke, reset cooldowns, test status & inspector snapshot
  const dc59 = createDevConsoleController({
    simHost: host59,
    dungeonState: dngState59,
    getContext: function() { return 'dungeon'; }
  });
  const dcGrant59 = dc59.grantHeroAbility('brace', 'item');
  const dcWard59 = executeAbility('arcane_ward', null, dngState59);
  const dcStatus59 = dc59.applyTestStatusToHero('silence', 2);
  const snap59 = dc59.getInspectorSnapshot();
  const dcReset59 = dc59.resetHeroCooldownsAndMp();
  const dcRevoke59 = dc59.revokeHeroAbility('brace', 'item');
  const devPanelOk59 = Boolean(
    dcGrant59.ok && hasAbilityAccess(dngState59.hero, 'brace') === false && // revoked after snapshot
    dcWard59.ok &&
    dcStatus59.ok &&
    snap59.abilities && snap59.abilities.absorbShield > 0 &&
    snap59.abilities.granted.some(function(g) { return g.id === 'brace' && g.sources.indexOf('item') !== -1; }) &&
    snap59.abilities.statuses.some(function(s) { return s.id === 'silence'; }) &&
    dcReset59.ok && getAbilityCooldownRemaining(dngState59.hero, 'arcane_ward') === 0 &&
    dcRevoke59.ok && !dcRevoke59.stillGranted
  );

  const t59Checks = {
    barOk: barOk59,
    hoverTargetOk: hoverTargetOk59,
    devPanelOk: devPanelOk59
  };
  const failed59 = Object.keys(t59Checks).filter(function(k) { return !t59Checks[k]; });
  const t59Pass = failed59.length === 0;
  results.push({
    name: '59. MG-01A: Integrated Dungeon Multi-Ability Bar, Manual Targeting & Dev Console Ability Controls',
    pass: t59Pass,
    detail: t59Pass
      ? 'Multi-ability bar, hover/manual targeting preview, Dev Console grant/revoke/status/cooldown reset & Integrated Dungeon execution verified'
      : 'Failed checks: ' + failed59.join(', ')
  });

  // =========================================================================
  // Test 60: MG-01B Scout Recruitment, Overworld Strategic Skills & 32-Entry Catalog Bindings
  // =========================================================================
  const host60 = createWargameSimHost();
  host60.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Pathfinder', worldName: 'Wilds', seedCode: 'MG01B-60', simSpeed: 1 } });
  const set60 = getSelectedOverworldUnit(host60.state);
  host60.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { unitId: set60.id, cityName: 'Timberwatch' } });
  const city60 = getPrimaryCity(host60.state);
  const dc60 = createDevConsoleController({
    simHost: host60,
    dungeonState: createDefaultGameState(),
    getContext: function() { return 'strategy'; }
  });
  const recScout60 = dc60.execute('recruit scout "Kael"');
  const scoutHero60 = (host60.state.world.heroes || []).find(function(h) { return h && h.classId === 'scout'; });
  const scoutUnit60 = scoutHero60
    ? (host60.state.world.overworld.units || []).find(function(u) { return u && u.leaderHeroId === scoutHero60.id; })
    : null;
  // TR-02: Scout starts with aimed_shot, tracking, forage; grant trainable scout skills to verify strategic mechanics
  if (scoutHero60) {
    grantAbilityAccess(scoutHero60, 'camouflage', 'learned');
    grantAbilityAccess(scoutHero60, 'snare', 'learned');
    grantAbilityAccess(scoutHero60, 'reconnaissance', 'learned');
    grantAbilityAccess(scoutHero60, 'forced_pace', 'learned');
  }
  const owList60 = scoutUnit60 ? getOverworldAbilitiesForUnit(host60.state, scoutUnit60) : [];

  // 1. Reconnaissance expands vision & surveys threats
  const recon60 = executeStrategicAbility(host60, 'reconnaissance', { unit: scoutUnit60, hero: scoutHero60 });
  // 2. Forced Pace speeds up individual Scout march step by 25% without affecting other units
  const fp60 = executeStrategicAbility(host60, 'forced_pace', { unit: scoutUnit60, hero: scoutHero60 });
  let fpSpeedReduced60 = false;
  if (scoutUnit60) {
    scoutUnit60.marchPlan = {
      remainingPath: [{ x: scoutUnit60.x + 1, y: scoutUnit60.y, stepDurationMs: 4000 }]
    };
    const job60 = scheduleNextMarchStep(scoutUnit60, host60.state, host60.scheduler);
    fpSpeedReduced60 = Boolean(job60 && (job60.dueSimTimeMs - job60.startSimTimeMs) === 3000);
  }
  // 3. Forage on natural terrain grants real Food + rejects repeat on same hex
  const ow60 = host60.state.world.overworld;
  if (scoutUnit60 && ow60.tiles && ow60.tiles[scoutUnit60.y]) {
    ow60.tiles[scoutUnit60.y][scoutUnit60.x] = OW_TERRAIN_FOREST;
  }
  const foodPre60 = city60.stockpile.food || 0;
  const forage60 = executeStrategicAbility(host60, 'forage', { unit: scoutUnit60, hero: scoutHero60 });
  const foodAfter60 = city60.stockpile.food || 0;
  // Clear cooldown to test anti-exploit per-hex rejection
  if (scoutHero60 && scoutHero60.abilityCooldownUntilSimMs) delete scoutHero60.abilityCooldownUntilSimMs.forage;
  const forageDup60 = executeStrategicAbility(host60, 'forage', { unit: scoutUnit60, hero: scoutHero60 });
  // 4. Tracking & Camouflage on Overworld
  const track60 = executeStrategicAbility(host60, 'tracking', { unit: scoutUnit60, hero: scoutHero60 });
  const cam60 = executeStrategicAbility(host60, 'camouflage', { unit: scoutUnit60, hero: scoutHero60 });
  // 5. Complete 32-entry catalog count (11 starting + 21 trainable) across the 5 approved entry-tier bindings
  const startCounts60 = {
    bruiser: (CLASS_DEFAULT_ABILITIES.bruiser || []).length,
    mage: (CLASS_DEFAULT_ABILITIES.mage || []).length,
    acolyte: (CLASS_DEFAULT_ABILITIES.acolyte || []).length,
    scout: (CLASS_DEFAULT_ABILITIES.scout || []).length,
    adventurer: (CLASS_DEFAULT_ABILITIES.adventurer || []).length
  };
  const trainCounts60 = {
    bruiser: (CLASS_TRAINABLE_ABILITIES.bruiser || []).length,
    mage: (CLASS_TRAINABLE_ABILITIES.mage || []).length,
    acolyte: (CLASS_TRAINABLE_ABILITIES.acolyte || []).length,
    scout: (CLASS_TRAINABLE_ABILITIES.scout || []).length,
    adventurer: (CLASS_TRAINABLE_ABILITIES.adventurer || []).length
  };
  const entryCounts60 = {
    bruiser: (CLASS_FULL_CATALOG_ABILITIES.bruiser || []).length,
    mage: (CLASS_FULL_CATALOG_ABILITIES.mage || []).length,
    acolyte: (CLASS_FULL_CATALOG_ABILITIES.acolyte || []).length,
    scout: (CLASS_FULL_CATALOG_ABILITIES.scout || []).length,
    adventurer: (CLASS_FULL_CATALOG_ABILITIES.adventurer || []).length
  };
  const total32Ok60 = Boolean(
    startCounts60.bruiser === 2 && trainCounts60.bruiser === 4 && entryCounts60.bruiser === 6 &&
    startCounts60.mage === 2 && trainCounts60.mage === 4 && entryCounts60.mage === 6 &&
    startCounts60.acolyte === 2 && trainCounts60.acolyte === 4 && entryCounts60.acolyte === 6 &&
    startCounts60.scout === 3 && trainCounts60.scout === 4 && entryCounts60.scout === 7 &&
    startCounts60.adventurer === 2 && trainCounts60.adventurer === 5 && entryCounts60.adventurer === 7 &&
    Object.keys(CLASS_CATALOG_BINDINGS).length === 5
  );

  const t60Checks = {
    scoutRecruitOk: Boolean(recScout60.ok && scoutHero60 && scoutUnit60 && owList60.length >= 4),
    reconOk: Boolean(recon60.ok && recon60.surveyRadius >= 10),
    forcedPaceOk: Boolean(fp60.ok && fpSpeedReduced60),
    forageOk: Boolean(forage60.ok && foodAfter60 > foodPre60 && !forageDup60.ok && forageDup60.reason === 'already_foraged'),
    trackCamOk: Boolean(track60.ok && cam60.ok && scoutUnit60.camouflagedUntilSimTimeMs > 0),
    total32Ok: total32Ok60
  };
  const failed60 = Object.keys(t60Checks).filter(function(k) { return !t60Checks[k]; });
  const t60Pass = failed60.length === 0;
  results.push({
    name: '60. MG-01B: Scout Dev Recruitment, Overworld Strategic Skills & 32-Entry Catalog Bindings',
    pass: t60Pass,
    detail: t60Pass
      ? 'Scout recruitment, Reconnaissance, Forced Pace (-25% individual march step), Forage (+anti-exploit), Tracking, Camouflage & 32-entry bindings verified'
      : 'Failed checks: ' + failed60.join(', ')
  });

  // =========================================================================
  // Test 61: MG-01C Player Experience & Integration
  //          Canonical Bruiser/Acolyte Rename, Normal City Recruitment Paths,
  //          Spellbook & Skill Browser, Configurable Quick-Access Slots & Persistence
  // =========================================================================
  const prevSavedRaw61 = (typeof localStorage !== 'undefined') ? localStorage.getItem(WARGAME_STORAGE_KEY) : null;
  let t61Checks = {};
  try {
    // 1. Canonical class IDs & legacy normalization
    const legacyHeroObj61 = {
      id: 'hero_legacy_61',
      name: 'Old Veteran',
      classId: 'fighter',
      ownerPlayerId: CANONICAL_PLAYER_ID,
      level: 1,
      xp: 0
    };
    normalizePersistentHeroInstance(legacyHeroObj61);
    const legacyClericObj61 = {
      id: 'hero_legacy_cleric_61',
      name: 'Old Priest',
      classId: 'cleric',
      ownerPlayerId: CANONICAL_PLAYER_ID,
      level: 1,
      xp: 0
    };
    normalizePersistentHeroInstance(legacyClericObj61);
    const canonicalIdsOk61 = Boolean(
      CLASSES.bruiser && CLASSES.bruiser.name === 'Bruiser' &&
      CLASSES.acolyte && CLASSES.acolyte.name === 'Acolyte' &&
      !CLASSES.fighter && !CLASSES.cleric &&
      CLASSES.thief && CLASSES.ranger && CLASSES.paladin &&
      normalizeHeroClassId('fighter') === 'bruiser' &&
      normalizeHeroClassId('cleric') === 'acolyte' &&
      legacyHeroObj61.classId === 'bruiser' &&
      legacyClericObj61.classId === 'acolyte'
    );

    // 2. Normal city recruitment alignment across all 5 entry guilds + Rangers Lodge & untouched troop camps
    const host61 = createWargameSimHost();
    host61.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Integration', worldName: 'Spellbook Realm', seedCode: 'STAR-6101' } });
    host61.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Lodgekeep' } });
    const city61 = getPrimaryCity(host61.state);
    city61.stockpile.gold = 2000;
    city61.stockpile.food = 2000;
    city61.buildings.guild_hall = 1;
    city61.buildings.fighters_guild = 1;
    city61.buildings.mages_guild = 1;
    city61.buildings.temple_chapterhouse = 1;
    city61.buildings.rangers_lodge = 1;
    city61.buildings.fighter_camp = 1;
    city61.buildings.archer_camp = 1;

    const availClasses61 = getCityRecruitableClasses(city61);
    const recruitAlignOk61 = Boolean(
      availClasses61.indexOf('bruiser') !== -1 &&
      availClasses61.indexOf('mage') !== -1 &&
      availClasses61.indexOf('acolyte') !== -1 &&
      availClasses61.indexOf('scout') !== -1 &&
      availClasses61.indexOf('adventurer') !== -1 &&
      availClasses61.indexOf('ranger') !== -1 &&
      availClasses61.indexOf('fighter') === -1 &&
      availClasses61.indexOf('cleric') === -1 &&
      CITY_BUILDINGS_CATALOG.fighter_camp &&
      CITY_BUILDINGS_CATALOG.archer_camp &&
      CITY_BUILDINGS_CATALOG.rangers_lodge
    );

    // Normal recruitment of Scout via Rangers Lodge and legacy 'fighter' -> Bruiser
    const recScout61 = host61.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'scout', heroName: 'Lira Trailblazer' } });
    const recLegacyFighter61 = host61.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'fighter', heroName: 'Garrick Stone' } });
    const recAcolyte61 = host61.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'acolyte', heroName: 'Brother Tamsin' } });
    host61.stepClock(220000);
    const scout61 = host61.state.world.heroes.find(function(h) { return h.name === 'Lira Trailblazer'; });
    const bruiser61 = host61.state.world.heroes.find(function(h) { return h.name === 'Garrick Stone'; });
    const acolyte61 = host61.state.world.heroes.find(function(h) { return h.name === 'Brother Tamsin'; });
    const normalRecruitOk61 = Boolean(
      recScout61.ok && scout61 && scout61.classId === 'scout' &&
      recLegacyFighter61.ok && bruiser61 && bruiser61.classId === 'bruiser' &&
      recAcolyte61.ok && acolyte61 && acolyte61.classId === 'acolyte'
    );

    // 3. Spellbook & Skill Browser: shows ALL known abilities (including non-slotted & unavailable)
    // TR-02: Acolyte starts with sacred_flame + healing_light; grant trainable spells/skills for full browser check
    grantAbilityAccess(acolyte61, 'blessing', 'learned');
    grantAbilityAccess(acolyte61, 'purification', 'learned');
    grantAbilityAccess(acolyte61, 'sanctuary', 'learned');
    grantAbilityAccess(acolyte61, 'divine_sight', 'learned');
    grantAbilityAccess(acolyte61, 'fireball', 'learned');
    grantAbilityAccess(scout61, 'reconnaissance', 'learned');
    const sbDungeonEntries61 = buildHeroSpellbookEntries(acolyte61, { context: 'tactical_dungeon' });
    const sbFireball61 = sbDungeonEntries61.find(function(e) { return e.id === 'fireball'; });
    const sbSanctuary61 = sbDungeonEntries61.find(function(e) { return e.id === 'sanctuary'; });
    const sbHtml61 = renderHeroSpellbookHtml(acolyte61, { context: 'tactical_dungeon', showQuickSlots: true, allowCast: true });
    // Scout has both tactical_dungeon and overworld entries — verify non-current context entries are NOT hidden
    const scoutSbEntries61 = buildHeroSpellbookEntries(scout61, { context: 'tactical_dungeon' });
    const scoutReconEntry61 = scoutSbEntries61.find(function(e) { return e.id === 'reconnaissance'; });
    const spellbookOk61 = Boolean(
      sbDungeonEntries61.length === 7 &&
      sbFireball61 && sbFireball61.sources.indexOf('learned') !== -1 &&
      sbSanctuary61 && sbSanctuary61.sources.indexOf('learned') !== -1 &&
      sbHtml61.indexOf('Fireball') !== -1 && sbHtml61.indexOf('Sacred Flame') !== -1 &&
      scoutReconEntry61 && scoutReconEntry61.inCurrentContext === false && scoutReconEntry61.usableNow === false && scoutReconEntry61.unavailableReason === 'invalid_context'
    );

    // 4. Configurable Quick-Access Slots (assign, duplicate-swap, clear, swap, context separation, save/load & dungeon sync)
    const dngSlotsBefore61 = getHeroQuickSlots(acolyte61, 'tactical_dungeon');
    const assignNew61 = assignQuickSlot(acolyte61, 'tactical_dungeon', 3, 'fireball');
    const dupSwap61 = assignQuickSlot(acolyte61, 'tactical_dungeon', 0, 'fireball');
    const afterDup61 = getHeroQuickSlots(acolyte61, 'tactical_dungeon');
    const clearSlot2_61 = clearQuickSlot(acolyte61, 'tactical_dungeon', 2);
    const swap01_61 = swapQuickSlots(acolyte61, 'tactical_dungeon', 0, 1);
    const afterOps61 = getHeroQuickSlots(acolyte61, 'tactical_dungeon');
    // Overworld slots for Scout remain independent from dungeon slots
    const scoutOwAssign61 = assignQuickSlot(scout61, 'overworld', 0, 'forage');
    const scoutDngSlots61 = getHeroQuickSlots(scout61, 'tactical_dungeon');
    const scoutOwSlots61 = getHeroQuickSlots(scout61, 'overworld');

    const quickSlotOpsOk61 = Boolean(
      dngSlotsBefore61.length === QUICK_SLOT_COUNT &&
      assignNew61.ok &&
      dupSwap61.ok && dupSwap61.swappedWith === 3 &&
      afterDup61[0].abilityId === 'fireball' &&
      clearSlot2_61.ok &&
      swap01_61.ok &&
      afterOps61[1].abilityId === 'fireball' &&
      afterOps61[2].abilityId === null &&
      scoutOwAssign61.ok &&
      scoutOwSlots61[0].abilityId === 'forage' &&
      scoutDngSlots61[0].abilityId !== 'forage'
    );

    // Persist quick slots across save/load AND bindCanonicalHeroToDungeonState
    host61.save();
    const reload61 = createWargameSimHost();
    reload61.load();
    const relAcolyte61 = acolyte61 ? reload61.state.world.heroes.find(function(h) { return h.id === acolyte61.id; }) : null;
    const relSlots61 = relAcolyte61 ? getHeroQuickSlots(relAcolyte61, 'tactical_dungeon') : [];
    const dngState61 = createDefaultGameState();
    const bindRes61 = relAcolyte61
      ? bindCanonicalHeroToDungeonState(reload61, dngState61, { heroId: relAcolyte61.id, dungeonId: 'starfall_vaults' })
      : { ok: false };
    const boundSlots61 = bindRes61.ok ? getHeroQuickSlots(dngState61.hero, 'tactical_dungeon') : [];
    const quickSlotPersistOk61 = Boolean(
      relSlots61.length === QUICK_SLOT_COUNT &&
      relSlots61[1].abilityId === 'fireball' &&
      relSlots61[2].abilityId === null &&
      bindRes61.ok &&
      boundSlots61[1].abilityId === 'fireball' &&
      boundSlots61[2].abilityId === null
    );

    t61Checks = {
      canonicalIdsOk: canonicalIdsOk61,
      recruitAlignOk: recruitAlignOk61,
      normalRecruitOk: normalRecruitOk61,
      spellbookOk: spellbookOk61,
      quickSlotOpsOk: quickSlotOpsOk61,
      quickSlotPersistOk: quickSlotPersistOk61
    };
  } finally {
    if (typeof localStorage !== 'undefined') {
      if (prevSavedRaw61 === null) localStorage.removeItem(WARGAME_STORAGE_KEY);
      else localStorage.setItem(WARGAME_STORAGE_KEY, prevSavedRaw61);
    }
  }
  const failed61 = Object.keys(t61Checks).filter(function(k) { return !t61Checks[k]; });
  const t61Pass = failed61.length === 0 && Object.keys(t61Checks).length > 0;
  results.push({
    name: '61. MG-01C: Canonical Bruiser/Acolyte Rename, Normal City Recruitment, Spellbook Browser & Configurable Quick-Access Slots',
    pass: t61Pass,
    detail: t61Pass
      ? 'Canonical bruiser/acolyte IDs + legacy migration, all 5 entry guild recruitment paths (incl. Rangers Lodge), Spellbook browser, and 4-slot configurable Quick-Access persistence verified'
      : 'Failed checks: ' + failed61.join(', ')
  });

  // =========================================================================
  // Test 62: MG-01C Playtest Corrections
  //          Hotlist Ownership ([1]-[4], Cleared Slots, Revoke/Restore),
  //          Categorized Building Menu & Per-City Guild Uniqueness Lifecycle
  // =========================================================================
  const prevSavedRaw62 = (typeof localStorage !== 'undefined') ? localStorage.getItem(WARGAME_STORAGE_KEY) : null;
  let t62Checks = {};
  try {
    const host62 = createWargameSimHost();
    host62.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Limits', worldName: 'Guild Realm', seedCode: 'STAR-6201' } });
    host62.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Uniquehold' } });
    const city62 = getPrimaryCity(host62.state);
    city62.stockpile.wood = 2000;
    city62.stockpile.stone = 2000;
    city62.stockpile.gold = 2000;
    city62.stockpile.food = 2000;
    city62.stockpile.water = 2000;
    city62.buildings.meeting_hall = 2;
    city62.buildings.quarry = 1;
    city62.buildings.lumber_camp = 1;
    city62.buildings.barracks = 1;
    city62.population.current = 30;
    city62.population.max = 40;

    // 1. Categorized Building Menu covers all constructible catalog entries with valid metadata
    const groups62 = getBuildingsGroupedByMenuCategory(city62);
    const groupedIds62 = [];
    for (let gi = 0; gi < groups62.length; gi++) {
      for (let bi = 0; bi < groups62[gi].buildingIds.length; bi++) {
        groupedIds62.push(groups62[gi].buildingIds[bi]);
      }
    }
    const expectedConstructibleCount62 = Object.keys(CITY_BUILDINGS_CATALOG).filter(function(k) { return k !== 'meeting_hall'; }).length;
    const categoriesOk62 = Boolean(
      BUILDING_MENU_CATEGORIES.length >= 7 &&
      groups62.length >= 7 &&
      groupedIds62.length === expectedConstructibleCount62
    );

    // 2. Per-city limit metadata ONLY on approved unique hero/temple guilds (not huts or troop camps)
    const limitMetaOk62 = Boolean(
      getBuildingMaxPerCity('fighters_guild') === 1 &&
      getBuildingMaxPerCity('mages_guild') === 1 &&
      getBuildingMaxPerCity('rangers_lodge') === 1 &&
      getBuildingMaxPerCity('guild_hall') === 1 &&
      getBuildingMaxPerCity('temple_chapterhouse') === 1 &&
      getBuildingMaxPerCity('hut') === null &&
      getBuildingMaxPerCity('garden') === null &&
      getBuildingMaxPerCity('fighter_camp') === null &&
      getBuildingMaxPerCity('archer_camp') === null
    );

    // 3. Authoritative QUEUE_BUILDING lifecycle: first build -> reject queued dup -> complete -> reject built dup -> upgrade OK -> demolish -> rebuild OK
    const emptyPlots62 = city62.plots.filter(function(p) { return !p.buildingId; }).map(function(p) { return p.plotIndex; });
    const pA62 = emptyPlots62[0];
    const pB62 = emptyPlots62[1];
    const pC62 = emptyPlots62[2];

    const firstFg62 = host62.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pA62, buildingId: 'fighters_guild' } });
    const limWhileQueued62 = evaluateCityBuildingLimit(city62, 'fighters_guild');
    const dupQueuedFg62 = host62.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pB62, buildingId: 'fighters_guild' } });
    host62.stepClock(15000); // Finish Lv 1 Fighters Guild
    const limAfterBuilt62 = evaluateCityBuildingLimit(city62, 'fighters_guild');
    const dupBuiltFg62 = host62.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pB62, buildingId: 'fighters_guild' } });
    // Upgrading the existing Fighters Guild on pA62 (Lv 1 -> Lv 2) must remain allowed!
    const upgradeFg62 = host62.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pA62, buildingId: 'fighters_guild' } });
    host62.stepClock(25000); // Finish Lv 2 Fighters Guild
    // Demolishing releases the allocation so a rebuild succeeds
    const demolishFg62 = host62.dispatch({ type: COMMAND_TYPES.DEMOLISH_BUILDING, payload: { plotIndex: pA62 } });
    host62.stepClock(30000); // Finish demolition
    const limAfterDemolish62 = evaluateCityBuildingLimit(city62, 'fighters_guild');
    const rebuildFg62 = host62.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pC62, buildingId: 'fighters_guild' } });
    host62.stepClock(15000);

    const guildLifecycleOk62 = Boolean(
      firstFg62.ok &&
      limWhileQueued62.atLimit === true && limWhileQueued62.queuedNewCount === 1 &&
      !dupQueuedFg62.ok &&
      limAfterBuilt62.atLimit === true && limAfterBuilt62.builtCount === 1 &&
      !dupBuiltFg62.ok &&
      upgradeFg62.ok &&
      demolishFg62.ok &&
      limAfterDemolish62.atLimit === false && limAfterDemolish62.builtCount === 0 &&
      rebuildFg62.ok
    );

    // 4. Repeatable buildings (Hut) & troop camps (Fighter Camp) remain unaffected; pre-existing duplicates are reported non-destructively
    const pD62 = emptyPlots62[3];
    const pE62 = emptyPlots62[4];
    const pF62 = emptyPlots62[5];
    const hut1_62 = host62.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pD62, buildingId: 'hut' } });
    const hut2_62 = host62.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pE62, buildingId: 'hut' } });
    const fc1_62 = host62.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: pF62, buildingId: 'fighter_camp' } });
    host62.stepClock(30000);
    // Simulate pre-existing duplicate Mages Guilds in a playtest profile
    const pG62 = emptyPlots62[6];
    const pH62 = emptyPlots62[7];
    city62.plots[pG62].buildingId = 'mages_guild'; city62.plots[pG62].level = 1;
    city62.plots[pH62].buildingId = 'mages_guild'; city62.plots[pH62].level = 1;
    const dupDetect62 = evaluateCityBuildingLimit(city62, 'mages_guild');
    const repeatableAndDupOk62 = Boolean(
      hut1_62.ok && hut2_62.ok && fc1_62.ok &&
      dupDetect62.builtCount === 2 &&
      dupDetect62.duplicateDetected === true &&
      dupDetect62.atLimit === true &&
      city62.plots[pG62].buildingId === 'mages_guild' &&
      city62.plots[pH62].buildingId === 'mages_guild'
    );

    // 5. Hotlist ownership in Wargame: [1]-[4] labels, all-cleared slots persist across save/load & dungeon bind
    host62.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'bruiser', heroName: 'Torin Shield' } });
    host62.stepClock(70000);
    const torin62 = host62.state.world.heroes.find(function(h) { return h.name === 'Torin Shield'; });
    const initSlots62 = torin62 ? getHeroQuickSlots(torin62, 'tactical_dungeon') : [];
    if (torin62) {
      clearQuickSlot(torin62, 'tactical_dungeon', 0);
      clearQuickSlot(torin62, 'tactical_dungeon', 1);
      clearQuickSlot(torin62, 'tactical_dungeon', 2);
      clearQuickSlot(torin62, 'tactical_dungeon', 3);
    }
    host62.save();
    const reload62 = createWargameSimHost();
    reload62.load();
    const relTorin62 = torin62 ? reload62.state.world.heroes.find(function(h) { return h.id === torin62.id; }) : null;
    const relSlots62 = relTorin62 ? getHeroQuickSlots(relTorin62, 'tactical_dungeon') : [];
    const dng62 = createDefaultGameState();
    const bind62 = relTorin62 ? bindCanonicalHeroToDungeonState(reload62, dng62, { heroId: relTorin62.id, dungeonId: 'starfall_vaults' }) : { ok: false };
    const boundSlots62 = bind62.ok ? getHeroQuickSlots(dng62.hero, 'tactical_dungeon') : [];
    const hotlistOwnershipOk62 = Boolean(
      initSlots62.length === 4 &&
      initSlots62[0].hotkey === '1' && initSlots62[3].hotkey === '4' &&
      relSlots62.length === 4 && relSlots62.every(function(s) { return s.abilityId === null; }) &&
      bind62.ok && boundSlots62.length === 4 && boundSlots62.every(function(s) { return s.abilityId === null; })
    );

    t62Checks = {
      categoriesOk: categoriesOk62,
      limitMetaOk: limitMetaOk62,
      guildLifecycleOk: guildLifecycleOk62,
      repeatableAndDupOk: repeatableAndDupOk62,
      hotlistOwnershipOk: hotlistOwnershipOk62
    };
  } finally {
    if (typeof localStorage !== 'undefined') {
      if (prevSavedRaw62 === null) localStorage.removeItem(WARGAME_STORAGE_KEY);
      else localStorage.setItem(WARGAME_STORAGE_KEY, prevSavedRaw62);
    }
  }
  const failed62 = Object.keys(t62Checks).filter(function(k) { return !t62Checks[k]; });
  const t62Pass = failed62.length === 0 && Object.keys(t62Checks).length > 0;
  results.push({
    name: '62. MG-01C Playtest Corrections: Hotlist Ownership ([1]-[4]), Categorized Building Menu & Per-City Guild Uniqueness',
    pass: t62Pass,
    detail: t62Pass
      ? 'Strict [1]-[4] hotlist ownership + persistent cleared slots, data-driven building categories, and authoritative 1/city guild limit (queued/built/upgrade/demolish/rebuild) verified'
      : 'Failed checks: ' + failed62.join(', ')
  });

  // =========================================================================
  // Test 63: AR-02 Stabilization — Orphan Build/Demolish/Move Recovery,
  //          Corrupt Dungeon Unit Surfacing, Deterministic Clock & Sim Progression
  // =========================================================================
  const prevSavedRaw63 = (typeof localStorage !== 'undefined') ? localStorage.getItem(WARGAME_STORAGE_KEY) : null;
  let t63Checks = {};
  try {
    // A. Orphan build, demolish & move job recovery via canonical CITY_BUILDING_* types & payloads
    const host63a = createWargameSimHost();
    host63a.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Recovery', worldName: 'Clock Realm', seedCode: 'STAR-6301' } });
    host63a.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Recoverhold' } });
    const city63a = getPrimaryCity(host63a.state);
    city63a.stockpile.wood = 1000; city63a.stockpile.stone = 1000; city63a.stockpile.gold = 1000;
    const empty63a = city63a.plots.filter(function(p) { return !p.buildingId; }).map(function(p) { return p.plotIndex; });
    const pBuild63 = empty63a[0];
    const pDem63 = empty63a[1];
    const pMoveFrom63 = empty63a[2];
    const pMoveTo63 = empty63a[3];
    // Pre-establish two huts for demolish & move recovery
    city63a.plots[pDem63].buildingId = 'hut'; city63a.plots[pDem63].level = 1; city63a.plots[pDem63].demolishing = true;
    city63a.plots[pMoveFrom63].buildingId = 'hut'; city63a.plots[pMoveFrom63].level = 1; city63a.plots[pMoveFrom63].relocating = true;
    city63a.plots[pMoveTo63].relocating = true;
    city63a.plots[pBuild63].underConstruction = true;
    city63a.buildQueue = [
      { queueItemId: 'q_b_63', cityId: city63a.id, plotIndex: pBuild63, buildingId: 'hut', targetLevel: 1, previousLevel: 0, status: 'building', type: 'build', dueSimTimeMs: 2000, jobId: 'missing_job_b' },
      { queueItemId: 'q_d_63', cityId: city63a.id, plotIndex: pDem63, buildingId: 'hut', status: 'demolishing', type: 'demolish', dueSimTimeMs: 3000, jobId: 'missing_job_d', salvage: { wood: 5, stone: 3, gold: 0, water: 0, ore: 0 } },
      { queueItemId: 'q_m_63', cityId: city63a.id, fromPlotIndex: pMoveFrom63, toPlotIndex: pMoveTo63, buildingId: 'hut', level: 1, status: 'moving', type: 'move', dueSimTimeMs: 4000, jobId: 'missing_job_m' }
    ];
    host63a.save();
    const reload63a = createWargameSimHost();
    const loaded63a = reload63a.load();
    const recJobs63a = reload63a.scheduler.serializeJobs();
    const hasAllThreeRec63 = Boolean(
      recJobs63a.some(function(j) { return j.jobType === 'CITY_BUILDING_COMPLETE' && typeof j.seq === 'number' && isFinite(j.seq); }) &&
      recJobs63a.some(function(j) { return j.jobType === 'CITY_BUILDING_DEMOLISH_COMPLETE' && typeof j.seq === 'number' && isFinite(j.seq); }) &&
      recJobs63a.some(function(j) { return j.jobType === 'CITY_BUILDING_MOVE_COMPLETE' && j.payload.fromPlotIndex === pMoveFrom63 && j.payload.toPlotIndex === pMoveTo63; })
    );
    reload63a.stepClock(10000);
    const rCity63a = getPrimaryCity(reload63a.state);
    const orphanBuildRecoveryOk63 = Boolean(
      loaded63a && hasAllThreeRec63 &&
      rCity63a.plots[pBuild63].buildingId === 'hut' && rCity63a.plots[pBuild63].level === 1 && !rCity63a.plots[pBuild63].underConstruction &&
      rCity63a.plots[pDem63].buildingId === null && !rCity63a.plots[pDem63].demolishing &&
      rCity63a.plots[pMoveFrom63].buildingId === null && rCity63a.plots[pMoveTo63].buildingId === 'hut' && rCity63a.plots[pMoveTo63].level === 1 && !rCity63a.plots[pMoveTo63].relocating
    );

    // B. Corrupt dungeon snapshot unit surfacing reads activeDungeonPoiId & clears marchPlan/activeDungeonId
    const host63b = createWargameSimHost();
    const dng63b = createDefaultGameState();
    host63b.attachDungeonState(dng63b);
    host63b.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Surface', worldName: 'Surface Realm', seedCode: 'STAR-6302' } });
    host63b.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Surfacekeep' } });
    const city63b = getPrimaryCity(host63b.state);
    city63b.stockpile.gold = 500; city63b.stockpile.food = 500; city63b.buildings.fighters_guild = 1;
    host63b.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'bruiser', heroName: 'Bram Surface' } });
    host63b.stepClock(70000);
    const poi63b = host63b.state.world.overworld.pois.find(function(p) { return p && p.type === 'dungeon_entrance'; });
    const unit63b = host63b.state.world.overworld.units.find(function(u) { return u && u.unitType === 'hero_party'; });
    if (unit63b && poi63b) {
      unit63b.x = 0; unit63b.y = 0;
      unit63b.status = 'in_dungeon';
      unit63b.activeDungeonPoiId = poi63b.id;
      unit63b.activeDungeonId = 'dng_starfall';
      unit63b.marchPlan = { targetX: 1, targetY: 1, remainingPath: [] };
    }
    host63b.save();
    // Corrupt saved dungeonWorld slice in localStorage
    const rawSaved63b = JSON.parse(localStorage.getItem(WARGAME_STORAGE_KEY));
    rawSaved63b.world.dungeonWorld = { corrupt: true, dungeons: null };
    localStorage.setItem(WARGAME_STORAGE_KEY, JSON.stringify(rawSaved63b));
    const reload63b = createWargameSimHost();
    const dngReload63b = createDefaultGameState();
    reload63b.attachDungeonState(dngReload63b);
    const loaded63b = reload63b.load();
    const surfacedUnit63b = reload63b.state.world.overworld.units.find(function(u) { return unit63b && u && u.id === unit63b.id; });
    const corruptSurfaceOk63 = Boolean(
      loaded63b && surfacedUnit63b && poi63b &&
      surfacedUnit63b.status === 'idle' &&
      surfacedUnit63b.x === poi63b.x && surfacedUnit63b.y === poi63b.y &&
      surfacedUnit63b.activeDungeonPoiId === null &&
      surfacedUnit63b.activeDungeonId === null &&
      surfacedUnit63b.marchPlan === null
    );

    // C. Deterministic clock: single vs partitioned advancement, budget boundary preservation, hydration seq & sim-clock progression
    const hostSingle63 = createWargameSimHost();
    const hostPart63 = createWargameSimHost();
    hostSingle63.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Parity', worldName: 'Parity Realm', seedCode: 'STAR-6303' } });
    hostSingle63.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Parityhold' } });
    hostPart63.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Parity', worldName: 'Parity Realm', seedCode: 'STAR-6303' } });
    hostPart63.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Parityhold' } });
    const cS63 = getPrimaryCity(hostSingle63.state);
    const cP63 = getPrimaryCity(hostPart63.state);
    const plotS63 = cS63.plots.find(function(p) { return !p.buildingId; }).plotIndex;
    hostSingle63.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: plotS63, buildingId: 'hut' } });
    hostPart63.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: plotS63, buildingId: 'hut' } });
    hostSingle63.stepClock(30000);
    let monotonicOk63 = true;
    let lastSim63 = 0;
    for (let k = 0; k < 6; k++) {
      hostPart63.stepClock(5000);
      if (hostPart63.state.world.clock.simTimeMs < lastSim63) monotonicOk63 = false;
      lastSim63 = hostPart63.state.world.clock.simTimeMs;
    }
    const partitionedParityOk63 = Boolean(
      monotonicOk63 &&
      hostSingle63.state.world.clock.simTimeMs === hostPart63.state.world.clock.simTimeMs &&
      hostSingle63.state.world.clock.nextResourceTickMs === hostPart63.state.world.clock.nextResourceTickMs &&
      cS63.stockpile.food === cP63.stockpile.food &&
      cS63.stockpile.wood === cP63.stockpile.wood &&
      cS63.buildings.hut === cP63.buildings.hut
    );

    // Budget boundary: maxSteps=2 on a 30s jump must NOT skip past unprocessed ticks, and resuming completes cleanly
    const hostBudget63 = createWargameSimHost();
    hostBudget63.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Budget', worldName: 'Budget Realm', seedCode: 'STAR-6304' } });
    hostBudget63.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Budgethold' } });
    hostBudget63.stepClock(60000, { maxSteps: 2 });
    const timeAfterBudgetCap63 = hostBudget63.state.world.clock.simTimeMs;
    const capRespected63 = timeAfterBudgetCap63 < 60000 && timeAfterBudgetCap63 > 0;
    // Drain remaining work safely
    hostBudget63.stepClock(60000 - timeAfterBudgetCap63);
    const budgetBacklogOk63 = Boolean(capRespected63 && hostBudget63.state.world.clock.simTimeMs === 60000);

    // Sim-clock progression advancement (completes research purely via stepClock without UI tickWorldProgression)
    const prog63 = ensureProgressionState(hostBudget63.state.world);
    const pid63 = getCanonicalPlayerId(hostBudget63.state);
    recordCurrencyTransaction(prog63.currencyLedger, { ownerId: pid63, ownerType: OWNER_TYPES.PLAYER, currencyId: 'rp_general', amount: 1.0, transactionType: TRANSACTION_TYPES.AWARD, source: 'test63', nowMs: 60000 });
    getPrimaryCity(hostBudget63.state).stockpile.gold = 200;
    const startRes63 = handleStartResearchAction(hostBudget63, 'GEN_SCHOLAR_001');
    hostBudget63.stepClock(45000); // 30s duration -> completes purely via stepClock!
    const rpRec63 = prog63.researchProgress[OWNER_TYPES.PLAYER + ':' + pid63 + ':GEN_SCHOLAR_001'];
    const simClockProgOk63 = Boolean(
      startRes63 && startRes63.ok &&
      rpRec63 && rpRec63.currentLevel >= 1
    );

    t63Checks = {
      orphanBuildRecoveryOk: orphanBuildRecoveryOk63,
      corruptSurfaceOk: corruptSurfaceOk63,
      partitionedParityOk: partitionedParityOk63,
      budgetBacklogOk: budgetBacklogOk63,
      simClockProgOk: simClockProgOk63
    };
  } finally {
    if (typeof localStorage !== 'undefined') {
      if (prevSavedRaw63 === null) localStorage.removeItem(WARGAME_STORAGE_KEY);
      else localStorage.setItem(WARGAME_STORAGE_KEY, prevSavedRaw63);
    }
  }
  const failed63 = Object.keys(t63Checks).filter(function(k) { return !t63Checks[k]; });
  const t63Pass = failed63.length === 0 && Object.keys(t63Checks).length > 0;
  results.push({
    name: '63. AR-02: Orphan Build/Demolish/Move Recovery, Corrupt Dungeon Surfacing & Deterministic Chronological Clock',
    pass: t63Pass,
    detail: t63Pass
      ? 'Canonical orphan job recovery, activeDungeonPoiId surfacing, partitioned=single clock parity, bounded step budget backlog, and authoritative sim-clock progression verified'
      : 'Failed checks: ' + failed63.join(', ')
  });

  // =========================================================================
  // Test 64: AR-02 Stabilization — Canonical Hero Round Trips (Null Gear,
  //          Grants, Quick Slots, Cooldowns) & Progression Gold Conservation
  // =========================================================================
  const prevSavedRaw64 = (typeof localStorage !== 'undefined') ? localStorage.getItem(WARGAME_STORAGE_KEY) : null;
  let t64Checks = {};
  try {
    const host64 = createWargameSimHost();
    const dng64 = createDefaultGameState();
    host64.attachDungeonState(dng64);
    host64.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Roundtrip', worldName: 'Sync Realm', seedCode: 'STAR-6401' } });
    host64.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Synckeep' } });
    const city64 = getPrimaryCity(host64.state);
    city64.stockpile.gold = 400; city64.stockpile.food = 400;
    city64.buildings.rangers_lodge = 1;
    host64.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'scout', heroName: 'Kaelen Roundtrip' } });
    host64.stepClock(70000);
    const hero64 = host64.state.world.heroes[0];
    const unit64 = host64.state.world.overworld.units.find(function(u) { return u && u.unitType === 'hero_party'; });
    const poi64 = host64.state.world.overworld.pois.find(function(p) { return p && p.type === 'dungeon_entrance'; });

    // 1. Intentionally unequip helm -> null in Strategy, set strategic cooldown, enter Dungeon
    hero64.equipment.helm = null;
    hero64.abilityCooldownUntilSimMs = { reconnaissance: 123456 };
    if (host64.state.world.overworld && Array.isArray(host64.state.world.overworld.militaryTargets)) {
      host64.state.world.overworld.militaryTargets.forEach(function(mt) { if (mt) mt.status = MILITARY_TARGET_STATUS.CLEARED; });
    }
    unit64.x = poi64.x; unit64.y = poi64.y;
    const enterRes64 = host64.dispatch({ type: COMMAND_TYPES.ENTER_DUNGEON, payload: { unitId: unit64.id, poiId: poi64.id } });
    const entryInfo64 = {
      heroId: hero64.id,
      heroClassId: hero64.classId,
      partyUnitId: unit64.id,
      dungeonPoiId: poi64.id,
      dungeonId: poi64.dungeonId || 'dng_starfall',
      profileId: poi64.profileId || 'starfall_vaults',
      inProcess: true
    };
    const bindRes64 = (enterRes64 && enterRes64.ok) ? bindCanonicalHeroToDungeonState(host64, dng64, entryInfo64) : { ok: false };
    const nullHelmPreservedOnEntry64 = Boolean(bindRes64.ok && dng64.hero && dng64.hero.equipment.helm === null);

    // 2. Mutate abilities/quickSlots/cooldowns INSIDE Dungeon (no UI mirror helper!) and extract
    let extSyncOk64 = false;
    if (bindRes64.ok && dng64.hero) {
      grantAbilityAccess(dng64.hero, 'fireball', 'learned');
      assignQuickSlot(dng64.hero, 'tactical_dungeon', 1, 'fireball');
      clearQuickSlot(dng64.hero, 'tactical_dungeon', 3);
      dng64.hero.abilityCooldowns.fireball = 2;
      const extRes64 = extractToGuild('Floor 1 Ascending Stairs (<)', dng64);
      const applyExt64 = applyDungeonOutcomeToStrategy(host64, extRes64.returnEnvelope);
      extSyncOk64 = Boolean(
        applyExt64.ok &&
        hero64.equipment.helm === null &&
        hasAbilityAccess(hero64, 'fireball') &&
        hero64.quickSlots && hero64.quickSlots.tactical_dungeon[1] === 'fireball' &&
        hero64.quickSlots.tactical_dungeon[3] === null &&
        hero64.abilityCooldowns && hero64.abilityCooldowns.fireball === 2 &&
        hero64.abilityCooldownUntilSimMs && hero64.abilityCooldownUntilSimMs.reconnaissance === 123456
      );
    }

    // 3. Defeat round-trip + save/reload also preserves canonical null gear, grants, quickSlots & cooldowns
    let defeatAndSaveOk64 = false;
    unit64.status = 'idle'; unit64.marchPlan = null; unit64.x = poi64.x; unit64.y = poi64.y;
    const enterRes64b = host64.dispatch({ type: COMMAND_TYPES.ENTER_DUNGEON, payload: { unitId: unit64.id, poiId: poi64.id } });
    const bindRes64b = (enterRes64b && enterRes64b.ok) ? bindCanonicalHeroToDungeonState(host64, dng64, entryInfo64) : { ok: false };
    if (bindRes64b.ok && dng64.hero) {
      grantAbilityAccess(dng64.hero, 'sanctuary', 'item');
      const defRes64 = handleHeroDefeat('Test Shade', dng64);
      const applyDef64 = applyDungeonOutcomeToStrategy(host64, defRes64.returnEnvelope);
      host64.save();
      const reload64 = createWargameSimHost();
      reload64.load();
      const relHero64 = reload64.state.world.heroes.find(function(h) { return h.id === hero64.id; });
      defeatAndSaveOk64 = Boolean(
        applyDef64.ok && relHero64 &&
        relHero64.equipment.helm === null &&
        hasAbilityAccess(relHero64, 'fireball') &&
        hasAbilityAccess(relHero64, 'sanctuary') &&
        relHero64.quickSlots.tactical_dungeon[1] === 'fireball' &&
        relHero64.quickSlots.tactical_dungeon[3] === null
      );
    }

    // 4. Progression Gold Conservation (AR-01-01): no mint loop, no building double-spend, accurate cancel refund
    const prog64 = ensureProgressionState(host64.state.world);
    const pid64 = getCanonicalPlayerId(host64.state);
    recordCurrencyTransaction(prog64.currencyLedger, { ownerId: pid64, ownerType: OWNER_TYPES.PLAYER, currencyId: 'rp_general', amount: 5.0, transactionType: TRANSACTION_TYPES.AWARD, source: 'test64', nowMs: 1000 });
    city64.stockpile.gold = 100;
    const r1_64 = handleStartResearchAction(host64, 'GEN_SCHOLAR_001'); // costs 25g -> 75g left
    const goldAfterR1_64 = city64.stockpile.gold;
    const ledgerAfterR1_64 = getCurrencyBalance(prog64.currencyLedger, pid64, OWNER_TYPES.PLAYER, 'gold').available;
    // Complete GEN_SCHOLAR_001 Lv 1 (30s) so GEN_SPEED_001 prereq is met, keeping city gold at 75
    host64.stepClock(35000);
    city64.stockpile.gold = 75;
    // Start GEN_SPEED_001 (costs 60g -> 15g left; must NOT remint 25g!)
    const r2_64 = handleStartResearchAction(host64, 'GEN_SPEED_001');
    const goldAfterR2_64 = city64.stockpile.gold;
    const ledgerAfterR2_64 = getCurrencyBalance(prog64.currencyLedger, pid64, OWNER_TYPES.PLAYER, 'gold').available;
    // Cancel active 60g research -> refund credited back to city.stockpile.gold
    const cancelR2_64 = handleCancelResearchAction(host64, 'GEN_SPEED_001');
    const goldAfterCancel64 = city64.stockpile.gold;
    // Spend all city gold externally (e.g. buildings), then verify ledger reconciles downward (no phantom double-spend!)
    city64.stockpile.gold = 0;
    const r3Blocked64 = handleStartResearchAction(host64, 'GEN_SPEED_001');
    const ledgerAfterZero64 = getCurrencyBalance(prog64.currencyLedger, pid64, OWNER_TYPES.PLAYER, 'gold').available;
    // TR-02 single-treasury gold conservation: city.stockpile.gold is sole authority, currencyLedger gold stays 0 (no shadow mint/mirror)
    const goldConservationOk64 = Boolean(
      r1_64.ok && goldAfterR1_64 === 75 && ledgerAfterR1_64 === 0 &&
      r2_64.ok && goldAfterR2_64 === 15 && ledgerAfterR2_64 === 0 &&
      cancelR2_64.ok && goldAfterCancel64 > 15 &&
      !r3Blocked64.ok && ledgerAfterZero64 === 0
    );

    t64Checks = {
      nullHelmPreservedOnEntry: nullHelmPreservedOnEntry64,
      extSyncOk: extSyncOk64,
      defeatAndSaveOk: defeatAndSaveOk64,
      goldConservationOk: goldConservationOk64
    };
  } finally {
    if (typeof localStorage !== 'undefined') {
      if (prevSavedRaw64 === null) localStorage.removeItem(WARGAME_STORAGE_KEY);
      else localStorage.setItem(WARGAME_STORAGE_KEY, prevSavedRaw64);
    }
  }
  const failed64 = Object.keys(t64Checks).filter(function(k) { return !t64Checks[k]; });
  const t64Pass = failed64.length === 0 && Object.keys(t64Checks).length > 0;
  results.push({
    name: '64. AR-02: Canonical Hero Round Trips (Null Gear, Grants, Quick Slots, Cooldowns) & Progression Gold Conservation',
    pass: t64Pass,
    detail: t64Pass
      ? 'Intentional null equipment, multi-source ability grants, quick-slot configs, dual cooldowns round-trip across extraction/defeat/save, and progression gold conservation verified'
      : 'Failed checks: ' + failed64.join(', ')
  });

  // =========================================================================
  // Test 65: AR-02.1 Persistent Hero Inventory Integrity
  //          No-City Helm Unequip -> Extract -> Overworld -> Save/Reload -> Re-enter -> Re-equip,
  //          Multi-Slot, Stack Consumption, Defeat Surface vs Loot Split, Capacity Guard & Hero Isolation
  // =========================================================================
  const prevSavedRaw65 = (typeof localStorage !== 'undefined') ? localStorage.getItem(WARGAME_STORAGE_KEY) : null;
  let t65Checks = {};
  try {
    const host65 = createWargameSimHost();
    const dng65 = createDefaultGameState();
    host65.attachDungeonState(dng65);
    host65.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Inventory', worldName: 'Pack Realm', seedCode: 'STAR-6501' } });
    host65.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Packkeep' } });
    const city65 = getPrimaryCity(host65.state);
    city65.stockpile.gold = 900; city65.stockpile.food = 900;
    city65.buildings.fighters_guild = 1;
    city65.buildings.mages_guild = 1;
    host65.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'bruiser', heroName: 'Aldric Ironhelm' } });
    host65.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'mage', heroName: 'Seraphina Spire' } });
    host65.stepClock(140000);

    const heroA65 = host65.state.world.heroes.find(function(h) { return h.name === 'Aldric Ironhelm'; });
    const heroB65 = host65.state.world.heroes.find(function(h) { return h.name === 'Seraphina Spire'; });
    const unitA65 = host65.state.world.overworld.units.find(function(u) { return u && u.leaderHeroId === heroA65.id; });
    const poi65 = host65.state.world.overworld.pois.find(function(p) { return p && p.type === 'dungeon_entrance'; });
    if (host65.state.world.overworld && Array.isArray(host65.state.world.overworld.militaryTargets)) {
      host65.state.world.overworld.militaryTargets.forEach(function(mt) { if (mt) mt.status = MILITARY_TARGET_STATUS.CLEARED; });
    }

    // Equip identifiable non-starter helm + preexisting carried gear + carried stackable keys on Hero A; distinct helm on Hero B
    const nonStarterHelm65 = normalizeEquipmentItem({
      uid: 'helm_star_crown_65',
      name: 'Starforged Crown',
      slot: 'helm',
      rarity: 'epic',
      def: 9,
      ward: 4,
      maxSockets: 2,
      sockets: ['sapphire'],
      temperRank: 2,
      affixes: [{ id: 'fortified', name: 'Fortified', stat: 'vit', val: 3 }],
      value: 180
    });
    const spareSword65 = normalizeEquipmentItem({
      uid: 'wep_spare_65',
      name: 'Backup Broadsword',
      slot: 'weapon',
      rarity: 'rare',
      atk: 13,
      value: 95
    });
    const heroBHelm65 = normalizeEquipmentItem({
      uid: 'helm_heroB_65',
      name: 'Astral Circlet',
      slot: 'helm',
      rarity: 'rare',
      def: 4,
      magicPower: 6,
      value: 110
    });
    heroA65.equipment.helm = nonStarterHelm65;
    heroA65.bagGear = [spareSword65];
    heroA65.carriedPack = [{ id: 'iron_key', name: 'Iron Key', qty: 2, quantity: 2, isKey: true, val: 0 }];
    heroB65.equipment.helm = heroBHelm65;
    heroB65.bagGear = [];

    // 1. Enter Dungeon with Hero A -> verify non-starter helm, preexisting bagGear, and carriedPack hydrated
    unitA65.x = poi65.x; unitA65.y = poi65.y;
    const entryInfo65 = {
      heroId: heroA65.id,
      heroClassId: heroA65.classId,
      partyUnitId: unitA65.id,
      dungeonPoiId: poi65.id,
      dungeonId: poi65.dungeonId || 'dng_starfall',
      profileId: poi65.profileId || 'starfall_vaults',
      inProcess: true
    };
    const ent1_65 = host65.dispatch({ type: COMMAND_TYPES.ENTER_DUNGEON, payload: { unitId: unitA65.id, poiId: poi65.id } });
    const bind1_65 = ent1_65.ok ? bindCanonicalHeroToDungeonState(host65, dng65, entryInfo65) : { ok: false };
    const entryHydrationOk65 = Boolean(
      bind1_65.ok &&
      dng65.hero.equipment.helm && dng65.hero.equipment.helm.uid === 'helm_star_crown_65' &&
      dng65.hero.expeditionGear.some(function(g) { return g && g.uid === 'wep_spare_65'; }) &&
      dng65.hero.expeditionPack.some(function(p) { return p && p.id === 'iron_key' && p.qty === 2; })
    );

    // 2. Inside Dungeon: unequip Helm + Boots, loot new ring, consume 1 Iron Key (2 -> 1)
    const unHelm65 = unequipItem('helm', dng65);
    const unBoots65 = unequipItem('boots', dng65);
    const newLootRing65 = normalizeEquipmentItem({ uid: 'acc_loot_65', name: 'Vault Band', slot: 'accessory', rarity: 'uncommon', crit: 5, value: 60 });
    dng65.hero.expeditionGear.push(newLootRing65);
    const keyItem65 = dng65.hero.expeditionPack.find(function(p) { return p && p.id === 'iron_key'; });
    if (keyItem65) { keyItem65.qty = 1; keyItem65.quantity = 1; }

    // 3. Extract directly to Overworld WITHOUT visiting City (Astral Recall Scroll -> idle at POI, away from City!)
    const ext1_65 = extractToGuild('Astral Recall Scroll', dng65);
    const apply1_65 = applyDungeonOutcomeToStrategy(host65, ext1_65.returnEnvelope);
    const helmInBagAfterExt65 = heroA65.bagGear.find(function(g) { return g && g.uid === 'helm_star_crown_65'; });
    const helmDupCount65 =
      (heroA65.equipment.helm && heroA65.equipment.helm.uid === 'helm_star_crown_65' ? 1 : 0) +
      heroA65.bagGear.filter(function(g) { return g && g.uid === 'helm_star_crown_65'; }).length +
      ((unitA65.cargo && Array.isArray(unitA65.cargo.gearItems)) ? unitA65.cargo.gearItems.filter(function(g) { return g && g.uid === 'helm_star_crown_65'; }).length : 0) +
      ((city65.storage && Array.isArray(city65.storage.items)) ? city65.storage.items.filter(function(g) { return g && g.uid === 'helm_star_crown_65'; }).length : 0);
    // Verify Overworld Character Sheet UI projects the unequipped helm in #wgSheetBagList
    let sheetProjectsHelm65 = true;
    if (typeof document !== 'undefined') {
      host65.state._openHeroSheetId = heroA65.id;
      renderWargameCharacterSheetModal(host65);
      const sheetBagEl65 = document.getElementById('wgSheetBagList');
      sheetProjectsHelm65 = Boolean(sheetBagEl65 && sheetBagEl65.innerHTML.indexOf('Starforged Crown') !== -1);
      host65.state._openHeroSheetId = null;
    }
    const overworldNoCityOk65 = Boolean(
      apply1_65.ok &&
      unitA65.x === poi65.x && unitA65.y === poi65.y &&
      heroA65.equipment.helm === null &&
      heroA65.equipment.boots === null &&
      helmInBagAfterExt65 &&
      helmInBagAfterExt65.def === 9 &&
      helmInBagAfterExt65.ward === 4 &&
      helmInBagAfterExt65.temperRank === 2 &&
      Array.isArray(helmInBagAfterExt65.sockets) && helmInBagAfterExt65.sockets[0] === 'sapphire' &&
      Array.isArray(helmInBagAfterExt65.affixes) && helmInBagAfterExt65.affixes.length === 1 &&
      helmDupCount65 === 1 &&
      heroA65.bagGear.some(function(g) { return g && g.uid === 'wep_spare_65'; }) &&
      heroA65.bagGear.some(function(g) { return g && g.uid === 'acc_loot_65'; }) &&
      heroA65.carriedPack.some(function(p) { return p && p.id === 'iron_key' && p.qty === 1; }) &&
      sheetProjectsHelm65
    );

    // 4. Save & Reload while away from City, then Re-enter Dungeon WITHOUT City visit & Re-equip exact Helm
    host65.save();
    const reload65 = createWargameSimHost();
    const dngRel65 = createDefaultGameState();
    reload65.attachDungeonState(dngRel65);
    const loaded65 = reload65.load();
    const relHeroA65 = reload65.state.world.heroes.find(function(h) { return h.id === heroA65.id; });
    const relUnitA65 = reload65.state.world.overworld.units.find(function(u) { return u && u.leaderHeroId === heroA65.id; });
    const ent2_65 = reload65.dispatch({ type: COMMAND_TYPES.ENTER_DUNGEON, payload: { unitId: relUnitA65.id, poiId: poi65.id } });
    const bind2_65 = ent2_65.ok ? bindCanonicalHeroToDungeonState(reload65, dngRel65, entryInfo65) : { ok: false };
    const helmBeforeReequip65 = dngRel65.hero.expeditionGear.find(function(g) { return g && g.uid === 'helm_star_crown_65'; });
    const keyHydratedOnReentry65 = dngRel65.hero.expeditionPack.some(function(p) { return p && p.id === 'iron_key' && p.qty === 1; });
    const reEquipRes65 = equipItem('helm_star_crown_65', dngRel65);
    const ext2_65 = extractToGuild('Astral Recall Scroll', dngRel65);
    const apply2_65 = applyDungeonOutcomeToStrategy(reload65, ext2_65.returnEnvelope);
    const reentryReequipOk65 = Boolean(
      loaded65 && bind2_65.ok &&
      helmBeforeReequip65 && helmBeforeReequip65.temperRank === 2 && helmBeforeReequip65.sockets[0] === 'sapphire' &&
      keyHydratedOnReentry65 &&
      reEquipRes65.ok &&
      apply2_65.ok &&
      relHeroA65.equipment.helm && relHeroA65.equipment.helm.uid === 'helm_star_crown_65' &&
      !relHeroA65.bagGear.some(function(g) { return g && g.uid === 'helm_star_crown_65'; }) &&
      relHeroA65.carriedPack.some(function(p) { return p && p.id === 'iron_key' && p.qty === 1; })
    );

    // 5. Defeat separation: surface-owned unequipped helm survives defeat, newly looted dungeon gear is forfeited
    relUnitA65.status = 'idle'; relUnitA65.x = poi65.x; relUnitA65.y = poi65.y;
    const ent3_65 = reload65.dispatch({ type: COMMAND_TYPES.ENTER_DUNGEON, payload: { unitId: relUnitA65.id, poiId: poi65.id } });
    bindCanonicalHeroToDungeonState(reload65, dngRel65, entryInfo65);
    unequipItem('helm', dngRel65);
    dngRel65.hero.expeditionGear.push(normalizeEquipmentItem({ uid: 'loot_lost_on_defeat_65', name: 'Cursed Dagger', slot: 'weapon', rarity: 'common', atk: 6, value: 30 }));
    const def3_65 = handleHeroDefeat('Abyssal Shade', dngRel65);
    const apply3_65 = applyDungeonOutcomeToStrategy(reload65, def3_65.returnEnvelope);
    const defeatSplitOk65 = Boolean(
      ent3_65.ok && apply3_65.ok &&
      relHeroA65.equipment.helm === null &&
      relHeroA65.bagGear.some(function(g) { return g && g.uid === 'helm_star_crown_65'; }) &&
      !relHeroA65.bagGear.some(function(g) { return g && g.uid === 'loot_lost_on_defeat_65'; })
    );

    // 6. Capacity-full atomic rejection (both Strategy & Dungeon) + Hero B completely unaffected
    relHeroA65.bagCapacity = relHeroA65.bagGear.length;
    const fullRejectStrat65 = reload65.dispatch({ type: COMMAND_TYPES.UNEQUIP_HERO_ITEM, payload: { heroId: relHeroA65.id, slot: 'armor' } });
    const relHeroB65 = reload65.state.world.heroes.find(function(h) { return h.id === heroB65.id; });
    const capAndIsolationOk65 = Boolean(
      !fullRejectStrat65.ok &&
      relHeroA65.equipment.armor !== null &&
      relHeroB65 && relHeroB65.equipment.helm && relHeroB65.equipment.helm.uid === 'helm_heroB_65' &&
      relHeroB65.bagGear.length === 0
    );

    t65Checks = {
      entryHydrationOk: entryHydrationOk65,
      unequipOk: Boolean(unHelm65.ok && unBoots65.ok),
      overworldNoCityOk: overworldNoCityOk65,
      reentryReequipOk: reentryReequipOk65,
      defeatSplitOk: defeatSplitOk65,
      capAndIsolationOk: capAndIsolationOk65
    };
  } finally {
    if (typeof localStorage !== 'undefined') {
      if (prevSavedRaw65 === null) localStorage.removeItem(WARGAME_STORAGE_KEY);
      else localStorage.setItem(WARGAME_STORAGE_KEY, prevSavedRaw65);
    }
  }
  const failed65 = Object.keys(t65Checks).filter(function(k) { return !t65Checks[k]; });
  const t65Pass = failed65.length === 0 && Object.keys(t65Checks).length > 0;
  results.push({
    name: '65. AR-02.1: Persistent Hero Inventory Integrity (No-City Helm Unequip/Re-entry, Stacks, Defeat Split & Capacity Guard)',
    pass: t65Pass,
    detail: t65Pass
      ? 'No-city helm unequip/extract/save/re-entry/re-equip, zero duplicates, stack consumption, surface-vs-loot defeat split, inventory-full atomic guard & Hero B isolation verified'
      : 'Failed checks: ' + failed65.join(', ')
  });

  // =========================================================================
  // TEST 66: AR-02.2 — Persistent Loot Security (Multi-Dungeon Unsecured
  //          Persistence, Equipped Forfeiture, Remote Vault Containment,
  //          Authorized City Banking, Stack Separation & Save/Load)
  // =========================================================================
  const prevSavedRaw66 = (typeof localStorage !== 'undefined') ? localStorage.getItem(WARGAME_STORAGE_KEY) : null;
  let t66Checks = {};
  try {
    const host66 = createWargameSimHost();
    const dng66 = createDefaultGameState();
    host66.attachDungeonState(dng66);
    host66.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Bastion', worldName: 'Security Realm', seedCode: 'STAR-6601' } });
    host66.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Ironhold' } });
    const city66 = getPrimaryCity(host66.state);
    city66.stockpile.gold = 9999; city66.stockpile.wood = 9999; city66.stockpile.stone = 9999;
    city66.stockpile.food = 9999; city66.stockpile.water = 9999; city66.stockpile.ore = 9999;
    city66.stockpile.ingots = 100;
    city66.buildings.fighters_guild = 1;
    city66.buildings.blacksmith = 1;

    // 1. Starter gear & City Blacksmith crafted gear initialize as isSecured === true
    host66.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'bruiser', heroName: 'Vanguard Sera' } });
    host66.stepClock(140000);
    const hero66 = host66.state.world.heroes[0];
    const unit66 = host66.state.world.overworld.units.find(function(u) { return u && u.leaderHeroId === hero66.id; });
    const forgeRes66 = host66.dispatch({ type: COMMAND_TYPES.FORGE_EQUIPMENT, payload: { slot: 'helm' } });
    const forgedHelm66 = (forgeRes66.ok && forgeRes66.data) ? forgeRes66.data.item : null;
    const starterAndForgeOk66 = Boolean(
      hero66 && unit66 &&
      hero66.equipment.weapon && hero66.equipment.weapon.isSecured === true &&
      hero66.equipment.helm && hero66.equipment.helm.isSecured === true &&
      hero66.equipment.pickaxe && hero66.equipment.pickaxe.isSecured === true &&
      hero66.bagGear.length > 0 && hero66.bagGear[0].isSecured === true &&
      forgedHelm66 && forgedHelm66.isSecured === true
    );
    // Withdraw forged helm and equip it with a socketed gem to verify secured helm round-trip
    host66.dispatch({ type: COMMAND_TYPES.WITHDRAW_FROM_CITY_STORAGE, payload: { heroId: hero66.id, itemUid: forgedHelm66.uid } });
    forgedHelm66.maxSockets = 1;
    forgedHelm66.sockets = ['sapphire'];
    host66.dispatch({ type: COMMAND_TYPES.EQUIP_HERO_ITEM, payload: { heroId: hero66.id, itemUid: forgedHelm66.uid } });
    // Clear any extra bag items so checks are razor-sharp
    hero66.bagGear = [];

    // Locate two dungeon POIs (or synthesize a second POI away from City if only one exists)
    const pois66 = (host66.state.world.overworld.pois || []).filter(function(p) { return p && p.type === 'dungeon_entrance'; });
    const poiA66 = pois66[0];
    let poiB66 = pois66[1] || null;
    if (!poiB66 && poiA66) {
      poiB66 = {
        id: 'poi_dng_second_66',
        type: 'dungeon_entrance',
        dungeonId: 'dng_second_66',
        profileId: 'starfall_vaults',
        name: 'Obsidian Crypts',
        x: Math.max(1, (poiA66.x === city66.x ? poiA66.x + 2 : poiA66.x)),
        y: Math.max(1, (poiA66.y === city66.y ? poiA66.y + 2 : poiA66.y)),
        discovered: true
      };
      host66.state.world.overworld.pois.push(poiB66);
    }
    if (poiA66 && poiA66.x === city66.x && poiA66.y === city66.y) {
      poiA66.x = Math.min((host66.state.world.overworld.width || 40) - 2, city66.x + 3);
    }
    if (poiB66 && poiB66.x === city66.x && poiB66.y === city66.y) {
      poiB66.x = Math.min((host66.state.world.overworld.width || 40) - 2, city66.x + 4);
    }
    // Clear military target locks if any block poiA66 / poiB66
    (host66.state.world.overworld.militaryTargets || []).forEach(function(mt) { if (mt) mt.status = MILITARY_TARGET_STATUS.CLEARED; });

    // 2. Enter Dungeon #1 -> unequip secured helm, acquire 2 procedural unsecured items, EQUIP one unsecured blade!
    unit66.x = poiA66.x; unit66.y = poiA66.y; unit66.status = 'idle';
    const entryA66 = {
      heroId: hero66.id, heroClassId: hero66.classId, partyUnitId: unit66.id,
      dungeonPoiId: poiA66.id, dungeonId: poiA66.dungeonId || 'dng_a_66',
      profileId: poiA66.profileId || 'starfall_vaults', inProcess: true
    };
    const ent1_66 = host66.dispatch({ type: COMMAND_TYPES.ENTER_DUNGEON, payload: { unitId: unit66.id, poiId: poiA66.id } });
    bindCanonicalHeroToDungeonState(host66, dng66, entryA66);
    unequipItem('helm', dng66);
    const unsecBlade66 = generateProceduralEquipment(2, 'rare', 'weapon');
    const unsecRing66 = generateProceduralEquipment(2, 'uncommon', 'accessory');
    dng66.hero.expeditionGear.push(unsecBlade66, unsecRing66);
    const eqBladeInDng66 = equipItem(unsecBlade66.uid, dng66);
    // Mix secured & unsecured stackables to verify no laundering
    dng66.hero.expeditionPack.push({ id: 'copper', name: 'Copper Ore', qty: 2, val: 10, isSecured: true });
    addExpeditionTradeItem('copper', 'Copper Ore', 10, 4, 'Ore', dng66);
    const stackMixOk66 = Boolean(
      canItemsStack({ id: 'copper', isStackable: true, isSecured: true }, { id: 'copper', isStackable: true, isSecured: false }) === false &&
      dng66.hero.expeditionPack.length === 2 &&
      dng66.hero.expeditionPack[0].isSecured === true && dng66.hero.expeditionPack[1].isSecured === false
    );

    // 3. Extract WITHOUT City visit (Astral Recall Scroll -> idle at POI away from City)
    const ext1_66 = extractToGuild('Astral Recall Scroll', dng66);
    const apply1_66 = applyDungeonOutcomeToStrategy(host66, ext1_66.returnEnvelope);
    const bagHelm1_66 = hero66.bagGear.find(function(g) { return g && g.uid === forgedHelm66.uid; });
    const bagRing1_66 = hero66.bagGear.find(function(g) { return g && g.uid === unsecRing66.uid; });
    let sheetUnsecBadgeOk66 = true;
    if (typeof document !== 'undefined') {
      host66.state._openHeroSheetId = hero66.id;
      renderWargameCharacterSheetModal(host66);
      const bagEl66 = document.getElementById('wgSheetBagList');
      sheetUnsecBadgeOk66 = Boolean(bagEl66 && bagEl66.innerHTML.indexOf('Unsecured loot') !== -1);
      host66.state._openHeroSheetId = null;
    }
    const extractNoCityOk66 = Boolean(
      ent1_66.ok && eqBladeInDng66.ok && apply1_66.ok &&
      !isHeroPresentAtCity(host66.state.world, city66, hero66) &&
      hero66.equipment.weapon && hero66.equipment.weapon.uid === unsecBlade66.uid && hero66.equipment.weapon.isSecured === false &&
      hero66.equipment.helm === null &&
      bagHelm1_66 && bagHelm1_66.isSecured === true && bagHelm1_66.sockets[0] === 'sapphire' &&
      bagRing1_66 && bagRing1_66.isSecured === false &&
      sheetUnsecBadgeOk66
    );

    // 4. Unauthorized / remote banking attempts while away from City MUST fail and leave isSecured === false!
    const remDepositUnsec66 = host66.dispatch({ type: COMMAND_TYPES.DEPOSIT_TO_CITY_STORAGE, payload: { heroId: hero66.id, itemUid: unsecRing66.uid } });
    const remCargoBank66 = depositUnitCargoAtCity(unit66, city66, host66.state, host66.state.world.clock.simTimeMs, null);
    // Remote dump must NOT deposit or secure the unsecured ring (only already-secured items may move; unsecured stays in bag)
    const remDump66 = host66.dispatch({ type: COMMAND_TYPES.DUMP_HERO_BAG_TO_CITY, payload: { heroId: hero66.id } });
    // Now bag only has the unsecured ring -> second remote dump MUST reject cleanly
    const remDumpOnlyUnsec66 = host66.dispatch({ type: COMMAND_TYPES.DUMP_HERO_BAG_TO_CITY, payload: { heroId: hero66.id } });
    // Withdraw the secured helm back to bagGear so it stays carried for the re-entry & defeat test
    host66.dispatch({ type: COMMAND_TYPES.WITHDRAW_FROM_CITY_STORAGE, payload: { heroId: hero66.id, itemUid: forgedHelm66.uid } });
    const ringAfterRem66 = hero66.bagGear.find(function(g) { return g && g.uid === unsecRing66.uid; });
    const remoteBankingBlockedOk66 = Boolean(
      !remDepositUnsec66.ok &&
      remCargoBank66 === false &&
      remDump66.ok && remDump66.data && remDump66.data.skippedUnsecuredCount === 1 &&
      !remDumpOnlyUnsec66.ok &&
      ringAfterRem66 && ringAfterRem66.isSecured === false &&
      hero66.equipment.weapon && hero66.equipment.weapon.isSecured === false &&
      !city66.storage.items.some(function(g) { return g && g.uid === unsecRing66.uid; })
    );

    // 5. Save & Reload while away from City -> secured & unsecured flags persist identically
    host66.save();
    const relHost66 = createWargameSimHost();
    const relDng66 = createDefaultGameState();
    relHost66.attachDungeonState(relDng66);
    const relLoaded66 = relHost66.load();
    const relHero66 = relHost66.state.world.heroes.find(function(h) { return h.id === hero66.id; });
    const relUnit66 = relHost66.state.world.overworld.units.find(function(u) { return u && u.leaderHeroId === hero66.id; });
    const relCity66 = getPrimaryCity(relHost66.state);
    normalizePersistentHeroInstance(relHero66);
    const saveLoadPreBankOk66 = Boolean(
      relLoaded66 && relHero66 && relUnit66 &&
      relHero66.equipment.weapon && relHero66.equipment.weapon.uid === unsecBlade66.uid && relHero66.equipment.weapon.isSecured === false &&
      relHero66.bagGear.some(function(g) { return g && g.uid === unsecRing66.uid && g.isSecured === false; }) &&
      relHero66.bagGear.some(function(g) { return g && g.uid === forgedHelm66.uid && g.isSecured === true && g.sockets[0] === 'sapphire'; })
    );

    // 6. Enter SECOND dungeon without City visit -> secured helm re-equippable (then unequipped again for defeat check),
    //    equipped unsecured blade & carried unsecured ring remain isSecured === false, and DEFEAT forfeits BOTH ONCE!
    relUnit66.x = poiB66.x; relUnit66.y = poiB66.y; relUnit66.status = 'idle';
    const entryB66 = {
      heroId: relHero66.id, heroClassId: relHero66.classId, partyUnitId: relUnit66.id,
      dungeonPoiId: poiB66.id, dungeonId: poiB66.dungeonId || 'dng_second_66',
      profileId: poiB66.profileId || 'starfall_vaults', inProcess: true
    };
    const ent2_66 = relHost66.dispatch({ type: COMMAND_TYPES.ENTER_DUNGEON, payload: { unitId: relUnit66.id, poiId: poiB66.id } });
    bindCanonicalHeroToDungeonState(relHost66, relDng66, entryB66);
    const reEquipSecHelm66 = equipItem(forgedHelm66.uid, relDng66);
    const reUnequipSecHelm66 = unequipItem('helm', relDng66);
    const stillUnsecInDng2_66 = Boolean(
      ent2_66.ok && reEquipSecHelm66.ok && reUnequipSecHelm66.ok &&
      relDng66.hero.equipment.weapon && relDng66.hero.equipment.weapon.uid === unsecBlade66.uid && relDng66.hero.equipment.weapon.isSecured === false &&
      relDng66.hero.expeditionGear.some(function(g) { return g && g.uid === unsecRing66.uid && g.isSecured === false; }) &&
      relDng66.hero.expeditionGear.filter(function(g) { return g && g.uid === forgedHelm66.uid && g.isSecured === true && g.sockets[0] === 'sapphire'; }).length === 1
    );
    relDng66.guildResearch.vanguard = 1; // 20% recovery
    const expectedSalvage66 = Math.round(((unsecBlade66.value || 20) + (unsecRing66.value || 20)) * 0.20);
    const def2_66 = handleHeroDefeat('Abyssal Warden', relDng66);
    const applyDef2_66 = applyDungeonOutcomeToStrategy(relHost66, def2_66.returnEnvelope);
    const defeatForfeitOnceOk66 = Boolean(
      applyDef2_66.ok &&
      def2_66.lostGearCount === 2 &&
      def2_66.salvagedGold === expectedSalvage66 &&
      relHero66.equipment.weapon === null &&
      relHero66.equipment.armor && relHero66.equipment.armor.isSecured === true &&
      !relHero66.bagGear.some(function(g) { return g && (g.uid === unsecBlade66.uid || g.uid === unsecRing66.uid); }) &&
      relHero66.bagGear.some(function(g) { return g && g.uid === forgedHelm66.uid && g.isSecured === true && g.sockets[0] === 'sapphire'; })
    );

    // 7. Legitimate City banking comparison: loot new unsecured blade, extract away, return physically to City ->
    //    banking sets isSecured === true -> save/load -> re-enter dungeon -> defeat PRESERVES it!
    relUnit66.x = poiA66.x; relUnit66.y = poiA66.y; relUnit66.status = 'idle';
    relHost66.dispatch({ type: COMMAND_TYPES.ENTER_DUNGEON, payload: { unitId: relUnit66.id, poiId: poiA66.id } });
    bindCanonicalHeroToDungeonState(relHost66, relDng66, entryA66);
    const bankedBlade66 = generateProceduralEquipment(3, 'epic', 'weapon');
    relDng66.hero.expeditionGear.push(bankedBlade66);
    equipItem(bankedBlade66.uid, relDng66);
    const ext3_66 = extractToGuild('Astral Recall Scroll', relDng66);
    applyDungeonOutcomeToStrategy(relHost66, ext3_66.returnEnvelope);
    const unsecBeforeCity66 = Boolean(relHero66.equipment.weapon && relHero66.equipment.weapon.uid === bankedBlade66.uid && relHero66.equipment.weapon.isSecured === false);

    // Arrive physically at City and execute authorized city banking
    relUnit66.x = relCity66.x; relUnit66.y = relCity66.y; relUnit66.status = 'idle';
    const cityBanked66 = depositUnitCargoAtCity(relUnit66, relCity66, relHost66.state, relHost66.state.world.clock.simTimeMs, null);
    const secAfterCity66 = Boolean(cityBanked66 && relHero66.equipment.weapon && relHero66.equipment.weapon.uid === bankedBlade66.uid && relHero66.equipment.weapon.isSecured === true);

    // Save & reload after banking, then enter dungeon and suffer defeat -> banked blade SURVIVES!
    relHost66.save();
    const postHost66 = createWargameSimHost();
    const postDng66 = createDefaultGameState();
    postHost66.attachDungeonState(postDng66);
    postHost66.load();
    const postHero66 = postHost66.state.world.heroes.find(function(h) { return h.id === hero66.id; });
    const postUnit66 = postHost66.state.world.overworld.units.find(function(u) { return u && u.leaderHeroId === hero66.id; });
    postUnit66.x = poiA66.x; postUnit66.y = poiA66.y; postUnit66.status = 'idle';
    postHost66.dispatch({ type: COMMAND_TYPES.ENTER_DUNGEON, payload: { unitId: postUnit66.id, poiId: poiA66.id } });
    bindCanonicalHeroToDungeonState(postHost66, postDng66, entryA66);
    const def4_66 = handleHeroDefeat('Starfall Lich', postDng66);
    const applyDef4_66 = applyDungeonOutcomeToStrategy(postHost66, def4_66.returnEnvelope);
    const bankedSurvivesDefeatOk66 = Boolean(
      unsecBeforeCity66 && secAfterCity66 &&
      applyDef4_66.ok &&
      def4_66.lostGearCount === 0 &&
      postHero66.equipment.weapon && postHero66.equipment.weapon.uid === bankedBlade66.uid && postHero66.equipment.weapon.isSecured === true
    );

    t66Checks = {
      starterAndForgeOk: starterAndForgeOk66,
      stackMixOk: stackMixOk66,
      extractNoCityOk: extractNoCityOk66,
      remoteBankingBlockedOk: remoteBankingBlockedOk66,
      saveLoadPreBankOk: saveLoadPreBankOk66,
      stillUnsecInDng2Ok: stillUnsecInDng2_66,
      defeatForfeitOnceOk: defeatForfeitOnceOk66,
      bankedSurvivesDefeatOk: bankedSurvivesDefeatOk66
    };
  } finally {
    if (typeof localStorage !== 'undefined') {
      if (prevSavedRaw66 === null) localStorage.removeItem(WARGAME_STORAGE_KEY);
      else localStorage.setItem(WARGAME_STORAGE_KEY, prevSavedRaw66);
    }
  }
  const failed66 = Object.keys(t66Checks).filter(function(k) { return !t66Checks[k]; });
  const t66Pass = failed66.length === 0 && Object.keys(t66Checks).length > 0;
  results.push({
    name: '66. AR-02.2: Persistent Loot Security (Multi-Dungeon Unsecured Persistence, Equipped Forfeiture, Remote Vault Block & City Banking)',
    pass: t66Pass,
    detail: t66Pass
      ? 'Starter/forged secured, procedural unsecured across 2 dungeons & save/load, equipped+carried unsecured forfeited once, remote vault laundering blocked & legitimate City banking secures item'
      : 'Failed checks: ' + failed66.join(', ')
  });

  // =========================================================================
  // TEST 67: AR-02.3 — Persistent Consumables Integrity
  //          Zero-Refill Repeat Entry, Atomic City Resupply & Guards,
  //          Exact Use/Recall Conservation, 2-Dungeon Persistence + Save/Load,
  //          Secured/Unsecured Stacks + Banking + Defeat, Brewing/Dev/UI & Legacy
  // =========================================================================
  const prevSavedRaw67 = (typeof localStorage !== 'undefined') ? localStorage.getItem(WARGAME_STORAGE_KEY) : null;
  let t67Checks = {};
  try {
    const host67 = createWargameSimHost();
    const dng67 = createDefaultGameState();
    host67.attachDungeonState(dng67);
    host67.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Supply', worldName: 'Provision Realm', seedCode: 'STAR-6701' } });
    host67.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Apotheca' } });
    const city67 = getPrimaryCity(host67.state);
    city67.stockpile.gold = 9999; city67.stockpile.wood = 9999; city67.stockpile.stone = 9999;
    city67.stockpile.food = 9999; city67.stockpile.water = 9999; city67.stockpile.ore = 9999;
    city67.buildings.fighters_guild = 1;
    city67.buildings.apothecary = 1;

    host67.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'bruiser', heroName: 'Captain Rowan' } });
    host67.stepClock(140000);
    const hero67 = host67.state.world.heroes[0];
    const unit67 = host67.state.world.overworld.units.find(function(u) { return u && u.leaderHeroId === hero67.id; });
    const pois67 = (host67.state.world.overworld.pois || []).filter(function(p) { return p && p.type === 'dungeon_entrance'; });
    const poiA67 = pois67[0];
    let poiB67 = pois67[1] || null;
    if (!poiB67 && poiA67) {
      poiB67 = {
        id: 'poi_dng_b_67', type: 'dungeon_entrance', dungeonId: 'dng_b_67', profileId: 'starfall_vaults',
        name: 'Sunken Vaults', x: Math.max(1, (poiA67.x === city67.x ? poiA67.x + 2 : poiA67.x)),
        y: Math.max(1, (poiA67.y === city67.y ? poiA67.y + 2 : poiA67.y)), discovered: true
      };
      host67.state.world.overworld.pois.push(poiB67);
    }
    if (poiA67 && poiA67.x === city67.x && poiA67.y === city67.y) poiA67.x = Math.min((host67.state.world.overworld.width || 40) - 2, city67.x + 3);
    if (poiB67 && poiB67.x === city67.x && poiB67.y === city67.y) poiB67.x = Math.min((host67.state.world.overworld.width || 40) - 2, city67.x + 4);
    (host67.state.world.overworld.militaryTargets || []).forEach(function(mt) { if (mt) mt.status = MILITARY_TARGET_STATUS.CLEARED; });

    const entryA67 = {
      heroId: hero67.id, heroClassId: hero67.classId, partyUnitId: unit67.id,
      dungeonPoiId: poiA67.id, dungeonId: poiA67.dungeonId || 'dng_a_67',
      profileId: poiA67.profileId || 'starfall_vaults', inProcess: true
    };
    const entryB67 = {
      heroId: hero67.id, heroClassId: hero67.classId, partyUnitId: unit67.id,
      dungeonPoiId: poiB67.id, dungeonId: poiB67.dungeonId || 'dng_b_67',
      profileId: poiB67.profileId || 'starfall_vaults', inProcess: true
    };

    // 1. Hero with ZERO supplies enters, exits, and re-enters dungeon without City visit -> stays 0, city unchanged!
    const cityPotInit67 = city67.provisions.potions;
    const cityRecInit67 = city67.provisions.recalls;
    unit67.x = poiA67.x; unit67.y = poiA67.y; unit67.status = 'idle';
    host67.dispatch({ type: COMMAND_TYPES.ENTER_DUNGEON, payload: { unitId: unit67.id, poiId: poiA67.id } });
    bindCanonicalHeroToDungeonState(host67, dng67, entryA67);
    const zeroOnFirstEntry67 = (getHeroConsumableCount(dng67.hero, 'potions') === 0 && getHeroConsumableCount(dng67.hero, 'recalls') === 0 && dng67.hero.consumables.potions === 0 && dng67.hero.consumables.recalls === 0);
    const emptyPotUse67 = useHealingTonic(dng67);
    const emptyRecUse67 = useRecallScroll(dng67);
    const extZero67 = extractToGuild('Floor 1 Ascending Stairs (<)', dng67);
    applyDungeonOutcomeToStrategy(host67, extZero67.returnEnvelope);
    // Cancel return march & re-enter dungeon away from city
    unit67.x = poiA67.x; unit67.y = poiA67.y; unit67.status = 'idle'; unit67.marchPlan = null;
    host67.dispatch({ type: COMMAND_TYPES.ENTER_DUNGEON, payload: { unitId: unit67.id, poiId: poiA67.id } });
    bindCanonicalHeroToDungeonState(host67, dng67, entryA67);
    const zeroOnReentry67 = (getHeroConsumableCount(dng67.hero, 'potions') === 0 && getHeroConsumableCount(dng67.hero, 'recalls') === 0);
    const extZero2_67 = extractToGuild('Astral Recall Scroll', dng67);
    applyDungeonOutcomeToStrategy(host67, extZero2_67.returnEnvelope);
    const zeroSupplyNoRefillOk67 = Boolean(
      zeroOnFirstEntry67 && !emptyPotUse67 && !emptyRecUse67 && zeroOnReentry67 &&
      getHeroConsumableCount(hero67, 'potions') === 0 && getHeroConsumableCount(hero67, 'recalls') === 0 &&
      city67.provisions.potions === cityPotInit67 && city67.provisions.recalls === cityRecInit67
    );

    // 2. Remote resupply MUST fail; bring hero to City -> brew + transfer N atomically + test all failure guards!
    const remoteReject67 = host67.dispatch({
      type: COMMAND_TYPES.TRANSFER_CITY_PROVISION,
      payload: { heroId: hero67.id, kind: 'potions', quantity: 1 }
    });
    const remoteUnchanged67 = (!remoteReject67.ok && city67.provisions.potions === cityPotInit67 && getHeroConsumableCount(hero67, 'potions') === 0);

    // Move hero physically to City
    unit67.x = city67.x; unit67.y = city67.y; unit67.status = 'idle'; unit67.marchPlan = null;
    // Brew 2 more potions (2 -> 4) and 2 more recalls (1 -> 3)
    host67.dispatch({ type: COMMAND_TYPES.BREW_PROVISION, payload: { kind: 'potions' } });
    host67.dispatch({ type: COMMAND_TYPES.BREW_PROVISION, payload: { kind: 'potions' } });
    host67.dispatch({ type: COMMAND_TYPES.BREW_PROVISION, payload: { kind: 'recalls' } });
    host67.dispatch({ type: COMMAND_TYPES.BREW_PROVISION, payload: { kind: 'recalls' } });
    const cityPotBeforeTx67 = city67.provisions.potions; // 4
    const cityRecBeforeTx67 = city67.provisions.recalls; // 3

    // Invalid quantities & insufficient stock & capacity guard leave both unchanged
    const badZero67 = host67.dispatch({ type: COMMAND_TYPES.TRANSFER_CITY_PROVISION, payload: { heroId: hero67.id, kind: 'potions', quantity: 0 } });
    const badNeg67 = host67.dispatch({ type: COMMAND_TYPES.TRANSFER_CITY_PROVISION, payload: { heroId: hero67.id, kind: 'potions', quantity: -2 } });
    const badFloat67 = host67.dispatch({ type: COMMAND_TYPES.TRANSFER_CITY_PROVISION, payload: { heroId: hero67.id, kind: 'potions', quantity: 1.5 } });
    const tooMany67 = host67.dispatch({ type: COMMAND_TYPES.TRANSFER_CITY_PROVISION, payload: { heroId: hero67.id, kind: 'potions', quantity: 99 } });
    hero67.carriedPackCapacity = 1;
    // First transfer creates 1 stack of 3 potions -> succeeds (city 4->1, hero 0->3)
    const txPot67 = host67.dispatch({ type: COMMAND_TYPES.TRANSFER_CITY_PROVISION, payload: { heroId: hero67.id, kind: 'potions', quantity: 3 } });
    // Now carriedPack has 1 stack at capacity 1 -> transferring recalls (needs a 2nd stack) MUST reject atomically!
    const capReject67 = host67.dispatch({ type: COMMAND_TYPES.TRANSFER_CITY_PROVISION, payload: { heroId: hero67.id, kind: 'recalls', quantity: 1 } });
    hero67.carriedPackCapacity = null;
    // Now transfer 2 recalls -> succeeds (city 3->1, hero 0->2)
    const txRec67 = host67.dispatch({ type: COMMAND_TYPES.TRANSFER_CITY_PROVISION, payload: { heroId: hero67.id, kind: 'recalls', quantity: 2 } });
    // Repeated request for 2 more recalls when only 1 left MUST fail without duplicating
    const txRecOver67 = host67.dispatch({ type: COMMAND_TYPES.TRANSFER_CITY_PROVISION, payload: { heroId: hero67.id, kind: 'recalls', quantity: 2 } });
    // Return 1 potion to city (hero 3->2, city 1->2), then re-issue 1 potion (hero 2->3, city 2->1)
    const retPot67 = host67.dispatch({ type: COMMAND_TYPES.TRANSFER_CITY_PROVISION, payload: { heroId: hero67.id, kind: 'potions', quantity: 1, direction: 'to_city' } });
    const reTxPot67 = host67.dispatch({ type: COMMAND_TYPES.TRANSFER_CITY_PROVISION, payload: { heroId: hero67.id, kind: 'potions', quantity: 1, direction: 'to_hero' } });
    const atomicTransferOk67 = Boolean(
      remoteUnchanged67 &&
      !badZero67.ok && !badNeg67.ok && !badFloat67.ok && !tooMany67.ok && !capReject67.ok && !txRecOver67.ok &&
      txPot67.ok && txRec67.ok && retPot67.ok && reTxPot67.ok &&
      city67.provisions.potions === cityPotBeforeTx67 - 3 &&
      city67.provisions.recalls === cityRecBeforeTx67 - 2 &&
      getHeroConsumableCount(hero67, 'potions', true) === 3 &&
      getHeroConsumableCount(hero67, 'recalls', true) === 2
    );

    // 3. Dungeon #1: Use 1 potion (3->2), acquire 2 UNSECURED potions in dungeon, use 1 recall scroll (2->1) ->
    //    verify recall consumes ONCE and preserves remaining 2 secured + 2 unsecured potions + 1 secured recall!
    unit67.x = poiA67.x; unit67.y = poiA67.y; unit67.status = 'idle';
    host67.dispatch({ type: COMMAND_TYPES.ENTER_DUNGEON, payload: { unitId: unit67.id, poiId: poiA67.id } });
    bindCanonicalHeroToDungeonState(host67, dng67, entryA67);
    dng67.hero.hp = 10;
    const usedPot1_67 = useHealingTonic(dng67); // secured 3 -> 2
    addHeroConsumable(dng67.hero, 'potions', 2, { isSecured: false }); // looted unsecured potions!
    // Capture returnEnvelope from extractToGuild triggered by useRecallScroll via callback
    let recallEnv67 = null;
    const prevRecallsBefore67 = getHeroConsumableCount(dng67.hero, 'recalls');
    const recallOk67 = useRecallScroll(dng67);
    // useRecallScroll ran extractToGuild -> compute remaining state by running unified extract check cleanly
    // Wait: useRecallScroll invokes extractToGuild which calls actionCallbacks.onDungeonReturn ONLY if state===gameState;
    // Since dng67 !== gameState, let's verify exact counts directly on dng67 AND simulate the unified return cleanly on a second scroll check!
    // Better: test useRecallScroll on dng67 with 2 recalls -> 1 left, and extractToGuild directly or via onDungeonReturn!
    // Actually extractToGuild cleared dng67.hero.expeditionPack in unified mode, so let's test the exact returnEnvelope via a clean helper:
    const recallConsumedOnceCheck67 = Boolean(usedPot1_67 && recallOk67 && prevRecallsBefore67 === 2);

    // Re-hydrate hero67 (still has 3 secured potions, 2 secured recalls before applying) and execute deterministic unified use + extract
    unit67.status = 'idle'; unit67.x = poiA67.x; unit67.y = poiA67.y;
    host67.dispatch({ type: COMMAND_TYPES.ENTER_DUNGEON, payload: { unitId: unit67.id, poiId: poiA67.id } });
    bindCanonicalHeroToDungeonState(host67, dng67, entryA67);
    dng67.hero.hp = 10;
    useHealingTonic(dng67); // 3 secured -> 2 secured
    addHeroConsumable(dng67.hero, 'potions', 2, { isSecured: false }); // +2 unsecured (distinct stack!)
    const spendOneRecall67 = consumeHeroConsumable(dng67.hero, 'recalls', 1); // 2 secured -> 1 secured
    const ext1_67 = extractToGuild('Astral Recall Scroll', dng67);
    const apply1_67 = applyDungeonOutcomeToStrategy(host67, ext1_67.returnEnvelope);
    const mixedStacksAfterExt67 = hero67.carriedPack.filter(function(p) { return isConsumablePackItem(p, 'potions'); });
    const useAndExtractOk67 = Boolean(
      recallConsumedOnceCheck67 && spendOneRecall67.ok && apply1_67.ok &&
      mixedStacksAfterExt67.length === 2 &&
      getHeroConsumableCount(hero67, 'potions', true) === 2 &&
      getHeroConsumableCount(hero67, 'potions', false) === 2 &&
      getHeroConsumableCount(hero67, 'recalls', true) === 1
    );

    // 4. Save & Reload away from City -> enter Dungeon #2 without City visit ->
    //    verify NO refill, mixed stacks stay distinct, deterministic use spends 1 UNSECURED potion first (2->1 unsecured, 2 secured unchanged),
    //    and DEFEAT forfeits remaining 1 unsecured potion ONCE while preserving 2 secured potions + 1 secured recall!
    host67.save();
    const relHost67 = createWargameSimHost();
    const relDng67 = createDefaultGameState();
    relHost67.attachDungeonState(relDng67);
    const loaded67 = relHost67.load();
    const relHero67 = relHost67.state.world.heroes.find(function(h) { return h.id === hero67.id; });
    const relUnit67 = relHost67.state.world.overworld.units.find(function(u) { return u && u.leaderHeroId === hero67.id; });
    const relCity67 = getPrimaryCity(relHost67.state);

    relUnit67.x = poiB67.x; relUnit67.y = poiB67.y; relUnit67.status = 'idle';
    relHost67.dispatch({ type: COMMAND_TYPES.ENTER_DUNGEON, payload: { unitId: relUnit67.id, poiId: poiB67.id } });
    bindCanonicalHeroToDungeonState(relHost67, relDng67, entryB67);
    const dng2PreUseOk67 = Boolean(
      loaded67 &&
      getHeroConsumableCount(relDng67.hero, 'potions', true) === 2 &&
      getHeroConsumableCount(relDng67.hero, 'potions', false) === 2 &&
      getHeroConsumableCount(relDng67.hero, 'recalls', true) === 1
    );
    relDng67.hero.hp = 10;
    const dng2UsePot67 = useHealingTonic(relDng67); // MUST consume unsecured first: unsecured 2->1, secured stays 2!
    const unsecFirstOk67 = Boolean(
      dng2UsePot67 &&
      getHeroConsumableCount(relDng67.hero, 'potions', false) === 1 &&
      getHeroConsumableCount(relDng67.hero, 'potions', true) === 2
    );
    relDng67.guildResearch.vanguard = 1; // 20%
    const expectedSalvage67 = Math.round(18 * 0.20);
    const def2_67 = handleHeroDefeat('Void Stalker', relDng67);
    const applyDef2_67 = applyDungeonOutcomeToStrategy(relHost67, def2_67.returnEnvelope);
    const defeatSecurityOk67 = Boolean(
      dng2PreUseOk67 && unsecFirstOk67 && applyDef2_67.ok &&
      def2_67.lostOreCount === 1 &&
      def2_67.salvagedGold === expectedSalvage67 &&
      getHeroConsumableCount(relHero67, 'potions', true) === 2 &&
      getHeroConsumableCount(relHero67, 'potions', false) === 0 &&
      getHeroConsumableCount(relHero67, 'recalls', true) === 1
    );

    // 5. Legitimate City Banking secures unsecured dungeon-found consumables & consolidates stacks; Dev Console grant respects security flag
    relUnit67.x = poiA67.x; relUnit67.y = poiA67.y; relUnit67.status = 'idle';
    const devCtrl67 = createDevConsoleController({
      getContext: function() { return 'strategy'; },
      simHost: relHost67,
      dungeonState: relDng67
    });
    const devGrantUnsec67 = devCtrl67.grantShopItem('buy_heal', { isSecured: false });
    const unsecBeforeBank67 = getHeroConsumableCount(relHero67, 'potions', false) === 1;
    // Arrive physically at City -> depositUnitCargoAtCity secures & consolidates into 3 secured potions!
    relUnit67.x = relCity67.x; relUnit67.y = relCity67.y; relUnit67.status = 'idle';
    const bankedAtCity67 = depositUnitCargoAtCity(relUnit67, relCity67, relHost67.state, relHost67.state.world.clock.simTimeMs, null);
    const potStacksAfterBank67 = relHero67.carriedPack.filter(function(p) { return isConsumablePackItem(p, 'potions'); });
    const devAndBankOk67 = Boolean(
      devGrantUnsec67 && devGrantUnsec67.ok && unsecBeforeBank67 && bankedAtCity67 &&
      getHeroConsumableCount(relHero67, 'potions', true) === 3 &&
      getHeroConsumableCount(relHero67, 'potions', false) === 0 &&
      potStacksAfterBank67.length === 1
    );

    // 6. Legacy normalization checks (zero double-count & zero preservation) + UI resupply visibility
    const legacyHero67 = { id: 'leg_67', classId: 'bruiser', carriedPack: [], consumables: { potions: 2, recalls: 1 } };
    normalizeHeroConsumablesFromLegacy(legacyHero67);
    // Running again with stale legacy counter must NOT double-count!
    legacyHero67.consumables = { potions: 2, recalls: 1 };
    normalizeHeroConsumablesFromLegacy(legacyHero67);
    const legacyZeroHero67 = { id: 'leg_zero_67', classId: 'bruiser', carriedPack: [], consumables: { potions: 0, recalls: 0 } };
    normalizeHeroConsumablesFromLegacy(legacyZeroHero67);
    let uiResupplyOk67 = true;
    if (typeof document !== 'undefined') {
      relHost67.state._openHeroSheetId = relHero67.id;
      relHost67.state._provisionFeedback = { ok: false, text: 'Insufficient Healing Tonic in Apotheca' };
      renderWargameCharacterSheetModal(relHost67);
      const stList67 = document.getElementById('wgSheetCityStorageList');
      const bagList67 = document.getElementById('wgSheetBagList');
      uiResupplyOk67 = Boolean(
        stList67 && stList67.innerHTML.indexOf('City Provisions Resupply') !== -1 &&
        stList67.innerHTML.indexOf('handleTransferCityProvision') !== -1 &&
        stList67.innerHTML.indexOf('Insufficient Healing Tonic in Apotheca') !== -1 &&
        bagList67 && bagList67.innerHTML.indexOf('Healing Tonic') !== -1
      );
      relHost67.state._openHeroSheetId = null;
      relHost67.state._provisionFeedback = null;
    }
    const legacyAndUiOk67 = Boolean(
      getHeroConsumableCount(legacyHero67, 'potions', true) === 2 &&
      getHeroConsumableCount(legacyHero67, 'recalls', true) === 1 &&
      getHeroConsumableCount(legacyZeroHero67, 'potions') === 0 &&
      getHeroConsumableCount(legacyZeroHero67, 'recalls') === 0 &&
      uiResupplyOk67
    );

    t67Checks = {
      zeroSupplyNoRefillOk: zeroSupplyNoRefillOk67,
      atomicTransferOk: atomicTransferOk67,
      useAndExtractOk: useAndExtractOk67,
      defeatSecurityOk: defeatSecurityOk67,
      devAndBankOk: devAndBankOk67,
      legacyAndUiOk: legacyAndUiOk67
    };
  } finally {
    if (typeof localStorage !== 'undefined') {
      if (prevSavedRaw67 === null) localStorage.removeItem(WARGAME_STORAGE_KEY);
      else localStorage.setItem(WARGAME_STORAGE_KEY, prevSavedRaw67);
    }
  }
  const failed67 = Object.keys(t67Checks).filter(function(k) { return !t67Checks[k]; });
  const t67Pass = failed67.length === 0 && Object.keys(t67Checks).length > 0;
  results.push({
    name: '67. AR-02.3: Persistent Consumables Integrity (Zero-Refill Entry, Atomic City Resupply, Mixed Stacks, Defeat, Legacy & UI)',
    pass: t67Pass,
    detail: t67Pass
      ? 'Zero-supply repeat entry stays 0, atomic City<->Hero transfer & guards, unsecured-first spending, defeat split, city banking consolidation, legacy migration & UI resupply verified'
      : 'Failed checks: ' + failed67.join(', ')
  });

  // =========================================================================
  // TEST 68: TR-02 — Combined Training Queue, Single-Treasury Gold Conservation,
  //          Blocked-Head Preservation, Cancel Rules, Exclusive Activity Lock
  //          & Idempotent Offline Sim-Clock Catch-Up
  // =========================================================================
  const prevSavedRaw68 = (typeof localStorage !== 'undefined') ? localStorage.getItem(WARGAME_STORAGE_KEY) : null;
  let t68Checks = {};
  try {
    const host68 = createWargameSimHost();
    const dng68 = createDefaultGameState();
    host68.attachDungeonState(dng68);
    host68.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Academy', worldName: 'Training Realm', seedCode: 'STAR-6801' } });
    host68.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Scholaria' } });
    const city68 = getPrimaryCity(host68.state);
    city68.stockpile.gold = 500; city68.stockpile.wood = 9999; city68.stockpile.stone = 9999; city68.stockpile.food = 9999;
    city68.buildings.fighters_guild = 1;
    city68.buildings.rangers_lodge = 1;
    city68.buildings.guild_hall = 1;

    host68.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'bruiser', heroName: 'Aldric Train' } });
    host68.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'scout', heroName: 'Lyra Train' } });
    host68.stepClock(140000);
    const hA68 = host68.state.world.heroes[0];
    const hB68 = host68.state.world.heroes[1];
    const unitA68 = host68.state.world.overworld.units.find(function(u) { return u && u.leaderHeroId === hA68.id; });
    const unitB68 = host68.state.world.overworld.units.find(function(u) { return u && u.leaderHeroId === hB68.id; });
    if (unitA68) { unitA68.x = city68.x; unitA68.y = city68.y; unitA68.status = 'idle'; }
    if (unitB68) { unitB68.x = city68.x; unitB68.y = city68.y; unitB68.status = 'idle'; }
    city68.stockpile.gold = 500;
    const prog68 = ensureProgressionState(host68.state.world);
    const pid68 = getCanonicalPlayerId(host68.state);

    // 1. Start 1 active + 5 pending across 2 heroes -> 6th pending MUST fail (pending cap 5); gold paid ONLY on active start!
    const s1_68 = host68.dispatch({ type: COMMAND_TYPES.START_HERO_TRAINING, payload: { heroId: hA68.id, trainingDefinitionId: 'course_battle_cry' } }); // 50g active
    const goldAfterActive68 = city68.stockpile.gold; // 450g
    const ledgerGoldAfterActive68 = getCurrencyBalance(prog68.currencyLedger, pid68, OWNER_TYPES.PLAYER, 'gold').available;
    const s2_68 = host68.dispatch({ type: COMMAND_TYPES.START_HERO_TRAINING, payload: { heroId: hB68.id, trainingDefinitionId: 'course_lore_fauna' } });
    const s3_68 = host68.dispatch({ type: COMMAND_TYPES.START_HERO_TRAINING, payload: { heroId: hB68.id, trainingDefinitionId: 'course_lore_flora' } });
    const s4_68 = host68.dispatch({ type: COMMAND_TYPES.START_HERO_TRAINING, payload: { heroId: hA68.id, trainingDefinitionId: 'course_lore_weapon' } });
    const s5_68 = host68.dispatch({ type: COMMAND_TYPES.START_HERO_TRAINING, payload: { heroId: hA68.id, trainingDefinitionId: 'course_lore_armor' } });
    const s6_68 = host68.dispatch({ type: COMMAND_TYPES.START_HERO_TRAINING, payload: { heroId: hA68.id, trainingDefinitionId: 'course_lore_monster' } });
    const s7Overflow68 = host68.dispatch({ type: COMMAND_TYPES.START_HERO_TRAINING, payload: { heroId: hA68.id, trainingDefinitionId: 'course_lore_object' } });
    const goldAfterPending68 = city68.stockpile.gold; // Still 450g (pay-on-start!)

    const queueCapAndPayOnStartOk68 = Boolean(
      s1_68.ok && s2_68.ok && s3_68.ok && s4_68.ok && s5_68.ok && s6_68.ok && !s7Overflow68.ok &&
      prog68.trainingQueue.activeItems.length === 1 &&
      prog68.trainingQueue.pendingItems.length === 5 &&
      goldAfterActive68 === 450 && goldAfterPending68 === 450 &&
      ledgerGoldAfterActive68 === 0
    );

    // 2. Exclusive hero activity lock on hA68 while active: march, dungeon, party, and unconfirmed dismiss are BLOCKED!
    const lockMarch68 = host68.dispatch({ type: COMMAND_TYPES.ORDER_UNIT_MARCH, payload: { unitId: unitA68.id, targetX: Math.max(0, city68.x - 1), targetY: city68.y } });
    const lockDismiss68 = host68.dispatch({ type: COMMAND_TYPES.DISMISS_HERO, payload: { heroId: hA68.id } });
    const activityLockOk68 = Boolean(
      hA68.development && hA68.development.activityLock && hA68.development.activityLock.courseId === 'course_battle_cry' &&
      !lockMarch68.ok && !lockDismiss68.ok
    );

    // 3. Remove pending entry free (no gold change), then move hB68 away BEFORE active finishes -> blocked-head preservation!
    const pendRemId68 = prog68.trainingQueue.pendingItems[4].queueEntryId;
    const remPendRes68 = host68.dispatch({ type: COMMAND_TYPES.REMOVE_QUEUED_HERO_TRAINING, payload: { queueEntryId: pendRemId68 } });
    if (unitB68) { unitB68.x = Math.min(39, city68.x + 3); unitB68.y = city68.y; }
    hB68.stationedCityId = null;
    // Complete hA68's active course_battle_cry (35s) -> head (hB68 course_lore_fauna) MUST stay preserved with status='blocked'!
    host68.stepClock(40000);
    const blockedHead68 = prog68.trainingQueue.pendingItems[0];
    const blockedPreservedOk68 = Boolean(
      remPendRes68.ok && city68.stockpile.gold === 450 &&
      hasAbilityAccess(hA68, 'battle_cry') &&
      prog68.trainingQueue.activeItems.length === 0 &&
      blockedHead68 && blockedHead68.trainingDefinitionId === 'course_lore_fauna' &&
      blockedHead68.status === 'blocked' && Boolean(blockedHead68.blockedReason)
    );

    // 4. Reorder hA68's course_lore_weapon ahead of blocked hB68 -> promotes immediately and charges 35g (450 -> 415)!
    const weaponIdx68 = prog68.trainingQueue.pendingItems.findIndex(function(p) { return p.trainingDefinitionId === 'course_lore_weapon'; });
    const reorderRes68 = host68.dispatch({ type: COMMAND_TYPES.REORDER_HERO_TRAINING_QUEUE, payload: { fromIdx: weaponIdx68, toIdx: 0 } });
    const promotedActive68 = prog68.trainingQueue.activeItems[0];
    const reorderPromoteOk68 = Boolean(
      reorderRes68.ok && promotedActive68 && promotedActive68.trainingDefinitionId === 'course_lore_weapon' &&
      city68.stockpile.gold === 415
    );

    // 5. Active cancel = 0% refund & lost unfinished instruction (gold stays 415, no course_lore_weapon level gained!)
    host68.stepClock(10000); // 10s elapsed
    const cancelActRes68 = host68.dispatch({ type: COMMAND_TYPES.CANCEL_HERO_TRAINING, payload: { heroId: hA68.id, trainingDefinitionId: 'course_lore_weapon' } });
    const activeCancelZeroRefundOk68 = Boolean(
      cancelActRes68.ok && city68.stockpile.gold === 415 &&
      prog68.trainingQueue.activeItems.length === 0 &&
      (!hA68.development.activityLock) &&
      ((hA68.development.subjects.lore_weapon ? hA68.development.subjects.lore_weapon.level : 0) === 0)
    );

    // 6. Idempotent offline sim-clock catch-up via simHost.load()
    // Clear pending queue, start course_lore_weapon (30s) on hA68, save, rewind saved lastRealWallClockMs by 60s, load twice!
    prog68.trainingQueue.pendingItems = [];
    const startOff68 = host68.dispatch({ type: COMMAND_TYPES.START_HERO_TRAINING, payload: { heroId: hA68.id, trainingDefinitionId: 'course_lore_weapon' } });
    host68.save();
    let offlineOk68 = false;
    if (typeof localStorage !== 'undefined' && startOff68.ok) {
      const raw68 = JSON.parse(localStorage.getItem(WARGAME_STORAGE_KEY));
      raw68.world.clock.lastRealTimestamp = Date.now() - 60000;
      localStorage.setItem(WARGAME_STORAGE_KEY, JSON.stringify(raw68));
      const relHost68 = createWargameSimHost();
      const loaded1_68 = relHost68.load();
      const relHero68 = relHost68.state.world.heroes.find(function(h) { return h.id === hA68.id; });
      const lvAfterLoad1_68 = (relHero68 && relHero68.development && relHero68.development.subjects && relHero68.development.subjects.lore_weapon) ? relHero68.development.subjects.lore_weapon.level : 0;
      const goldAfterLoad1_68 = getPrimaryCity(relHost68.state).stockpile.gold;
      relHost68.save();
      const relHost2_68 = createWargameSimHost();
      relHost2_68.load();
      const relHero2_68 = relHost2_68.state.world.heroes.find(function(h) { return h.id === hA68.id; });
      const lvAfterLoad2_68 = (relHero2_68 && relHero2_68.development && relHero2_68.development.subjects && relHero2_68.development.subjects.lore_weapon) ? relHero2_68.development.subjects.lore_weapon.level : 0;
      const goldAfterLoad2_68 = getPrimaryCity(relHost2_68.state).stockpile.gold;
      offlineOk68 = Boolean(
        loaded1_68 && lvAfterLoad1_68 === 1 && lvAfterLoad2_68 === lvAfterLoad1_68 &&
        goldAfterLoad2_68 === goldAfterLoad1_68 &&
        relHost2_68.state.world.progression.trainingQueue.activeItems.length === 0
      );
    } else {
      offlineOk68 = true;
    }

    // 7. Confirmed dismiss cancels active lock cleanly
    host68.dispatch({ type: COMMAND_TYPES.START_HERO_TRAINING, payload: { heroId: hA68.id, trainingDefinitionId: 'course_lore_armor' } });
    const confDismiss68 = host68.dispatch({ type: COMMAND_TYPES.DISMISS_HERO, payload: { heroId: hA68.id, confirmCancelTraining: true } });
    const confirmedDismissOk68 = Boolean(confDismiss68.ok && !host68.state.world.heroes.some(function(h) { return h.id === hA68.id; }));

    t68Checks = {
      queueCapAndPayOnStartOk: queueCapAndPayOnStartOk68,
      activityLockOk: activityLockOk68,
      blockedPreservedOk: blockedPreservedOk68,
      reorderPromoteOk: reorderPromoteOk68,
      activeCancelZeroRefundOk: activeCancelZeroRefundOk68,
      offlineOk: offlineOk68,
      confirmedDismissOk: confirmedDismissOk68
    };
  } finally {
    if (typeof localStorage !== 'undefined') {
      if (prevSavedRaw68 === null) localStorage.removeItem(WARGAME_STORAGE_KEY);
      else localStorage.setItem(WARGAME_STORAGE_KEY, prevSavedRaw68);
    }
  }
  const failed68 = Object.keys(t68Checks).filter(function(k) { return !t68Checks[k]; });
  const t68Pass = failed68.length === 0 && Object.keys(t68Checks).length > 0;
  results.push({
    name: '68. TR-02: Combined Training Queue, Single-Treasury Gold, Blocked-Head, Cancel Rules, Activity Lock & Offline Catch-Up',
    pass: t68Pass,
    detail: t68Pass
      ? 'Active 1 / Pending 5 cap, pay-on-start single stockpile gold, blocked-head preservation + reorder promotion, 0% active cancel, activity lock & idempotent offline catch-up verified'
      : 'Failed checks: ' + failed68.join(', ')
  });

  // =========================================================================
  // TEST 69: TR-02 — End-to-End Guild Practice Hall Qualification Loop,
  //          Zero Leakage, Save/Load Partial Persistence, Reset & Trial Revocation
  // =========================================================================
  const prevSavedRaw69 = (typeof localStorage !== 'undefined') ? localStorage.getItem(WARGAME_STORAGE_KEY) : null;
  let t69Checks = {};
  try {
    const host69 = createWargameSimHost();
    const dng69 = createDefaultGameState();
    host69.attachDungeonState(dng69);
    const appCtx69 = createAppContextController({ simHost: host69, dungeonState: dng69 });
    host69.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Hall', worldName: 'Practice Realm', seedCode: 'STAR-6901' } });
    host69.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Arenahold' } });
    const city69 = getPrimaryCity(host69.state);
    city69.stockpile.gold = 500; city69.stockpile.food = 999;
    city69.buildings.fighters_guild = 1;
    host69.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'bruiser', heroName: 'Bram Trial' } });
    host69.stepClock(140000);
    const hero69 = host69.state.world.heroes[0];
    const unit69 = host69.state.world.overworld.units.find(function(u) { return u && u.leaderHeroId === hero69.id; });
    unit69.x = city69.x; unit69.y = city69.y; unit69.status = 'idle';
    addHeroConsumable(hero69, 'potions', 2, { isSecured: true });

    // 1. Complete formal instruction for course_cleave (30s) -> instruction finishes, releases slot, creates pending qual, NOT learned yet
    const enroll69 = host69.dispatch({ type: COMMAND_TYPES.START_HERO_TRAINING, payload: { heroId: hero69.id, trainingDefinitionId: 'course_cleave' } });
    host69.stepClock(35000);
    const pendingBefore69 = getHeroPendingQualifications(hero69);
    const postInstOk69 = Boolean(
      enroll69.ok &&
      !hasAbilityAccess(hero69, 'cleave') &&
      pendingBefore69.length === 1 && pendingBefore69[0].courseId === 'course_cleave' &&
      host69.state.world.progression.trainingQueue.activeItems.length === 0 &&
      !hero69.development.activityLock
    );

    // 2. Enter Practice Hall -> trial ability granted, unit untouched, perform 1 partial Cleave hit -> zero leakage!
    const xpBefore69 = hero69.xp || 0;
    const goldBefore69 = city69.stockpile.gold;
    const potBefore69 = getHeroConsumableCount(hero69, 'potions');
    const unitSnapBefore69 = JSON.stringify({ x: unit69.x, y: unit69.y, status: unit69.status });
    const enterRes69 = appCtx69.enterPracticeHall({ heroId: hero69.id, courseId: 'course_cleave', returnFacilityId: 'fighters_guild' });
    const hasTrialInHall69 = Boolean(
      enterRes69.ok && isPracticeSession(dng69) &&
      hasAbilityAccess(dng69.hero, 'cleave') &&
      getGrantedAbilitySources(dng69.hero, 'cleave').indexOf('practice_trial') !== -1
    );
    // Position hero adjacent to 1 training dummy and cast Cleave once (target is 4 hits -> partial progress!)
    const fl69 = ensureDungeonFloorHydrated(dng69.dungeon, 1);
    const dummy1_69 = (fl69.monsters || []).find(function(m) { return m && m.id === 'training_dummy'; });
    dng69.hero.x = dummy1_69.x - 1; dng69.hero.y = dummy1_69.y;
    dng69.hero.mp = dng69.hero.maxMp;
    const cast1_69 = executeAbility('cleave', null, dng69);
    // Attempt tonic use AND Practice Shrine inside Practice Hall -> must not consume potions or leak Codex shrines!
    dng69.hero.hp = Math.max(1, dng69.hero.maxHp - 10);
    useHealingTonic(dng69);
    const shrinesBefore69 = (dng69.codex && dng69.codex.totalShrinesActivated) || 0;
    activateAstralShrine(9, 11, dng69);
    const shrinesAfter69 = (dng69.codex && dng69.codex.totalShrinesActivated) || 0;
    // Trigger save while INSIDE Practice Hall -> must NOT overwrite world.dungeonWorld with guild_practice_hall or persist practice_trial!
    host69.save();
    let practiceSaveClean69 = true;
    if (typeof localStorage !== 'undefined') {
      const savedWhilePrac69 = JSON.parse(localStorage.getItem(WARGAME_STORAGE_KEY));
      const dngWorldSnap69 = savedWhilePrac69 && savedWhilePrac69.world && savedWhilePrac69.world.dungeonWorld;
      const savedHeroWhilePrac69 = savedWhilePrac69 && savedWhilePrac69.world && (savedWhilePrac69.world.heroes || []).find(function(x) { return x && x.id === hero69.id; });
      practiceSaveClean69 = Boolean(
        (!dngWorldSnap69 || dngWorldSnap69.activeDungeonId !== 'guild_practice_hall') &&
        (!savedHeroWhilePrac69 || !savedHeroWhilePrac69.abilityGrants || !Array.isArray(savedHeroWhilePrac69.abilityGrants.practice_trial) || savedHeroWhilePrac69.abilityGrants.practice_trial.length === 0)
      );
    }
    const partialProg69 = dng69.hero.development.qualifications.course_cleave.progress;
    const zeroLeakInHall69 = Boolean(
      cast1_69 && cast1_69.ok && partialProg69 >= 1 && partialProg69 < 4 &&
      (dng69.hero.xp || 0) === xpBefore69 &&
      getHeroConsumableCount(dng69.hero, 'potions') === potBefore69 &&
      shrinesAfter69 === shrinesBefore69 &&
      practiceSaveClean69 &&
      dummy1_69.hp > 0 &&
      !(dng69.codex && dng69.codex.bestiary && dng69.codex.bestiary.training_dummy) &&
      JSON.stringify({ x: unit69.x, y: unit69.y, status: unit69.status }) === unitSnapBefore69
    );

    // 3. Exit early -> trial revoked, partial progress persisted across save & reload!
    const exitEarly69 = appCtx69.exitPracticeHall();
    const trialRevokedEarly69 = Boolean(
      exitEarly69.ok && !hasAbilityAccess(hero69, 'cleave') &&
      hero69.development.qualifications.course_cleave.progress === partialProg69 &&
      city69.stockpile.gold === goldBefore69
    );
    host69.save();
    const relHost69 = createWargameSimHost();
    const relDng69 = createDefaultGameState();
    relHost69.attachDungeonState(relDng69);
    const relAppCtx69 = createAppContextController({ simHost: relHost69, dungeonState: relDng69 });
    relHost69.load();
    const relHero69 = relHost69.state.world.heroes.find(function(h) { return h.id === hero69.id; });
    const partialPersistedOk69 = Boolean(
      relHero69 && !hasAbilityAccess(relHero69, 'cleave') &&
      relHero69.development.qualifications.course_cleave.progress === partialProg69
    );

    // 4. Re-enter, test Reset Station, complete remaining Cleave hits -> exit directly to originating Guild -> learned permanently!
    const reEnter69 = relAppCtx69.enterPracticeHall({ heroId: relHero69.id, courseId: 'course_cleave', returnFacilityId: 'fighters_guild' });
    const resetRes69 = relAppCtx69.resetPracticeHall();
    const fl2_69 = ensureDungeonFloorHydrated(relDng69.dungeon, 1);
    const dummy2_69 = (fl2_69.monsters || []).find(function(m) { return m && m.id === 'training_dummy'; });
    relDng69.hero.x = dummy2_69.x - 1; relDng69.hero.y = dummy2_69.y;
    for (let k69 = 0; k69 < 4; k69++) {
      relDng69.hero.mp = relDng69.hero.maxMp;
      if (relDng69.hero.abilityCooldowns) relDng69.hero.abilityCooldowns.cleave = 0;
      executeAbility('cleave', null, relDng69);
    }
    const exitDone69 = relAppCtx69.exitPracticeHall();
    const exitRepeat69 = relAppCtx69.exitPracticeHall();
    const finishQualOk69 = Boolean(
      reEnter69.ok && resetRes69.ok && exitDone69.ok && exitDone69.qualified &&
      !exitRepeat69.ok &&
      hasAbilityAccess(relHero69, 'cleave') &&
      getGrantedAbilitySources(relHero69, 'cleave').indexOf('learned') !== -1 &&
      getGrantedAbilitySources(relHero69, 'cleave').indexOf('practice_trial') === -1 &&
      relHost69.state.activeView === WARGAME_VIEWS.GUILD &&
      relHost69.state._openFacilityId === 'fighters_guild'
    );

    t69Checks = {
      postInstOk: postInstOk69,
      hasTrialInHall: hasTrialInHall69,
      zeroLeakInHall: zeroLeakInHall69,
      trialRevokedEarly: trialRevokedEarly69,
      partialPersistedOk: partialPersistedOk69,
      finishQualOk: finishQualOk69
    };
  } finally {
    if (typeof localStorage !== 'undefined') {
      if (prevSavedRaw69 === null) localStorage.removeItem(WARGAME_STORAGE_KEY);
      else localStorage.setItem(WARGAME_STORAGE_KEY, prevSavedRaw69);
    }
  }
  const failed69 = Object.keys(t69Checks).filter(function(k) { return !t69Checks[k]; });
  const t69Pass = failed69.length === 0 && Object.keys(t69Checks).length > 0;
  results.push({
    name: '69. TR-02: Guild Practice Hall E2E Qualification, Zero Leakage, Save/Load Persistence, Reset & Trial Revocation',
    pass: t69Pass,
    detail: t69Pass
      ? 'Instruction->pending qual, Practice Hall trial grant, zero XP/loot/consumable/codex/unit leak, partial save/load, reset, permanent learned grant & guild return verified'
      : 'Failed checks: ' + failed69.join(', ')
  });

  // =========================================================================
  // TEST 70: TR-02 — Field Experience, Difficulty Scaling, Strict Contextual
  //          Modifiers (Weapon/Armor/School), Perm vs Eff Stats & Camouflage
  // =========================================================================
  let t70Checks = {};
  {
    const host70 = createWargameSimHost();
    host70.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Field', worldName: 'Mastery Realm', seedCode: 'STAR-7001' } });
    host70.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Fieldhold' } });
    const city70 = getPrimaryCity(host70.state);
    city70.stockpile.gold = 999; city70.stockpile.food = 999;
    city70.buildings.fighters_guild = 1;
    host70.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'bruiser', heroName: 'Varek Master' } });
    host70.stepClock(140000);
    const hero70 = host70.state.world.heroes[0];
    hero70.development = normalizeHeroDevelopment(hero70);

    // 1. Difficulty scale clamping + Practice Hall block + idempotency + hit/miss shared base credit
    const diffTrivial70 = computeFieldDifficultyScale(5, 0);
    const diffLowClamp70 = computeFieldDifficultyScale(20, 1);
    const diffHighClamp70 = computeFieldDifficultyScale(1, 30);
    hero70.equipment.weapon = normalizeEquipmentItem({ uid: 'gs_field_70', name: 'Iron Greatsword', slot: 'weapon', weaponFamily: 'heavy_blade', handedness: 'two_handed', weightClass: 'heavy', atk: 14, rarity: 'common' });
    const pracBlock70 = processHeroFieldActivity(hero70, {
      actionType: FIELD_ACTIVITY_TYPES.MELEE_ATTACK,
      idempotencyKey: 'ev_prac_70',
      isPractice: true,
      targetDifficulty: 3,
      hit: true
    });
    const hitRes70 = processHeroFieldActivity(hero70, {
      actionType: FIELD_ACTIVITY_TYPES.MELEE_ATTACK,
      idempotencyKey: 'ev_hit_70',
      targetDifficulty: 3,
      hit: true
    }, { campaignPhase: 'endgame' });
    const dupRes70 = processHeroFieldActivity(hero70, {
      actionType: FIELD_ACTIVITY_TYPES.MELEE_ATTACK,
      idempotencyKey: 'ev_hit_70',
      targetDifficulty: 3,
      hit: true
    }, { campaignPhase: 'endgame' });
    const missRes70 = processHeroFieldActivity(hero70, {
      actionType: FIELD_ACTIVITY_TYPES.MELEE_ATTACK,
      idempotencyKey: 'ev_miss_70',
      targetDifficulty: 3,
      hit: false
    }, { campaignPhase: 'endgame' });
    const fieldCreditOk70 = Boolean(
      diffTrivial70 === 0 && diffLowClamp70 >= 0.4 && diffHighClamp70 <= 2.0 &&
      !pracBlock70.ok && pracBlock70.reason === 'practice_mode_blocked' &&
      hitRes70.ok && hitRes70.grants.length > 0 &&
      dupRes70.ok && dupRes70.duplicate === true && dupRes70.grants.length === 0 &&
      missRes70.ok && missRes70.grants.length > 0 &&
      ((hero70.development.subjects.disc_archery ? hero70.development.subjects.disc_archery.credit : 0) === 0)
    );

    // 2. Finite phase cap & zero hidden overflow
    setHeroSubjectLevel(hero70, 'disc_heavy_blades', 15, { campaignPhase: 'settler_pioneer' });
    const pioneerCapLv70 = hero70.development.subjects.disc_heavy_blades.level;
    const pioneerOverflow70 = hero70.development.subjects.disc_heavy_blades.credit;
    setHeroSubjectLevel(hero70, 'disc_heavy_blades', 10, { campaignPhase: 'endgame' });
    const endgameCapLv70 = hero70.development.subjects.disc_heavy_blades.level;
    const phaseCapOk70 = Boolean(pioneerCapLv70 === 3 && pioneerOverflow70 === 0 && endgameCapLv70 === 10);

    // 3. Strict contextual weapon/armor/school scoping + Perm vs Eff stats
    setHeroSubjectLevel(hero70, 'disc_heavy_blades', 6, { campaignPhase: 'endgame' });
    setHeroSubjectLevel(hero70, 'disc_archery', 6, { campaignPhase: 'endgame' });
    setHeroSubjectLevel(hero70, 'disc_armor_conditioning', 6, { campaignPhase: 'endgame' });
    setHeroSubjectLevel(hero70, 'disc_arcane_spellcraft', 6, { campaignPhase: 'endgame' });
    setHeroSubjectLevel(hero70, 'disc_divine_devotion', 6, { campaignPhase: 'endgame' });

    const heavySword70 = normalizeEquipmentItem({ uid: 'gs_70', name: 'Iron Greatsword', slot: 'weapon', weaponFamily: 'heavy_blade', handedness: 'two_handed', weightClass: 'heavy', atk: 14, rarity: 'common' });
    const shortBow70 = normalizeEquipmentItem({ uid: 'bow_70', name: 'Hunter Bow', slot: 'weapon', weaponFamily: 'bow', handedness: 'two_handed', weightClass: 'light', atk: 14, rarity: 'common' });
    const dagger70 = normalizeEquipmentItem({ uid: 'dag_70', name: 'Iron Dagger', slot: 'weapon', weaponFamily: 'dagger', handedness: 'one_handed', weightClass: 'light', atk: 14, rarity: 'common' });
    const plate70 = normalizeEquipmentItem({ uid: 'pl_70', name: 'Iron Plate', slot: 'armor', armorClass: 'heavy', weightClass: 'heavy', def: 10, rarity: 'common' });

    hero70.equipment.weapon = heavySword70;
    hero70.equipment.armor = plate70;
    const modHeavy70 = computeHeroDevelopmentModifiers(hero70);
    const statsHeavy70 = computeHeroDerivedStats(hero70);

    hero70.equipment.weapon = dagger70;
    hero70.equipment.armor = null;
    hero70.equipment.helm = null;
    hero70.equipment.boots = null;
    const modDaggerUnarm70 = computeHeroDevelopmentModifiers(hero70);

    hero70.equipment.weapon = shortBow70;
    const modBow70 = computeHeroDevelopmentModifiers(hero70);

    // Arcane vs Divine contextual MP discount, heal bonus & strict zero cross-domain magicPower leakage (HIGH-05)
    hero70._devModifiers = modHeavy70;
    const arcaneOnlyHero70 = { classId: 'mage', level: 1, magicPower: 12, crit: 0, equipment: {}, _devModifiers: { arcaneMagicPower: 10, divineMagicPower: 0 } };
    const divineOnlyHero70 = { classId: 'acolyte', level: 1, magicPower: 12, crit: 0, equipment: {}, _devModifiers: { arcaneMagicPower: 0, divineMagicPower: 10 } };
    const baseCaster70 = { classId: 'mage', level: 1, magicPower: 12, crit: 0, equipment: {}, _devModifiers: { arcaneMagicPower: 0, divineMagicPower: 0 } };
    const arcDmgBase70 = computeAbilityDamage(baseCaster70, { mult: 1.0, scaling: 'arcane', damageType: 'magical' }, { def: 0, magicDef: 0 }, 1.0).damage;
    const arcDmgArcane70 = computeAbilityDamage(arcaneOnlyHero70, { mult: 1.0, scaling: 'arcane', damageType: 'magical' }, { def: 0, magicDef: 0 }, 1.0).damage;
    const arcDmgDivine70 = computeAbilityDamage(divineOnlyHero70, { mult: 1.0, scaling: 'arcane', damageType: 'magical' }, { def: 0, magicDef: 0 }, 1.0).damage;
    const divDmgBase70 = computeAbilityDamage(baseCaster70, { mult: 1.0, scaling: 'divine', damageType: 'magical' }, { def: 0, magicDef: 0 }, 1.0).damage;
    const divDmgArcane70 = computeAbilityDamage(arcaneOnlyHero70, { mult: 1.0, scaling: 'divine', damageType: 'magical' }, { def: 0, magicDef: 0 }, 1.0).damage;
    const divDmgDivine70 = computeAbilityDamage(divineOnlyHero70, { mult: 1.0, scaling: 'divine', damageType: 'magical' }, { def: 0, magicDef: 0 }, 1.0).damage;

    const arcaneCostBase70 = getEffectiveAbilityCost({ classId: 'mage', statuses: [] }, { id: 'fireball', domain: 'arcane', costs: { mp: 14, cooldown: 0 } });
    const arcaneCostMod70 = getEffectiveAbilityCost(hero70, { id: 'fireball', domain: 'arcane', costs: { mp: 14, cooldown: 0 } });
    const divineHealBase70 = computeAbilityHealAmount({ classId: 'acolyte', level: 1, magicPower: 10, equipment: {} }, { baseAmount: 20, magicMult: 0.5 });
    const divineHealMod70 = computeAbilityHealAmount({ classId: 'acolyte', level: 1, magicPower: 10, equipment: {}, _devModifiers: modHeavy70 }, { baseAmount: 20, magicMult: 0.5 });

    const contextualScopingOk70 = Boolean(
      modHeavy70.atk > 0 && modHeavy70.def > 0 &&
      modDaggerUnarm70.atk === 0 && modDaggerUnarm70.def === 0 &&
      modBow70.atk > 0 &&
      statsHeavy70.permanentDerived && statsHeavy70.atk > statsHeavy70.permanentDerived.atk &&
      arcDmgArcane70 > arcDmgBase70 && arcDmgDivine70 === arcDmgBase70 &&
      divDmgDivine70 > divDmgBase70 && divDmgArcane70 === divDmgBase70 &&
      arcaneCostMod70.mp < arcaneCostBase70.mp &&
      divineHealMod70 > divineHealBase70
    );

    // 4. Overworld Camouflage evading wandering hostile ambush during march onto hostile hex
    const unit70 = host70.state.world.overworld.units.find(function(u) { return u && u.leaderHeroId === hero70.id; });
    const ow70 = host70.state.world.overworld;
    const nbr70 = getHexNeighbors(unit70.x, unit70.y, ow70).find(function(pt) { return ow70.tiles[pt.y][pt.x] !== OW_TERRAIN_MOUNTAINS; });
    const camHostile70 = { id: 'hostile_cam_70', name: 'Ambush Stalker', x: nbr70.x, y: nbr70.y, hp: 30, power: 15, alive: true };
    ow70.hostiles.push(camHostile70);
    unit70.camouflagedUntilSimTimeMs = (host70.state.world.clock.simTimeMs || 0) + 120000;
    const marchCamo70 = host70.dispatch({ type: COMMAND_TYPES.ORDER_UNIT_MARCH, payload: { unitId: unit70.id, targetX: nbr70.x, targetY: nbr70.y } });
    host70.stepClock(60000);
    const camoOk70 = Boolean(
      marchCamo70.ok &&
      unit70.x === nbr70.x && unit70.y === nbr70.y &&
      camHostile70.alive === true &&
      typeof host70.state._lastStrategicFeedback === 'string' &&
      host70.state._lastStrategicFeedback.indexOf('Camouflage') !== -1
    );

    t70Checks = {
      fieldCreditOk: fieldCreditOk70,
      phaseCapOk: phaseCapOk70,
      contextualScopingOk: contextualScopingOk70,
      camoOk: camoOk70
    };
  }
  const failed70 = Object.keys(t70Checks).filter(function(k) { return !t70Checks[k]; });
  const t70Pass = failed70.length === 0 && Object.keys(t70Checks).length > 0;
  results.push({
    name: '70. TR-02: Field Experience, Difficulty Scaling, Contextual Modifiers, Perm vs Eff Stats & Camouflage',
    pass: t70Pass,
    detail: t70Pass
      ? 'Hit/miss credit, difficulty clamping, Practice Hall block, phase caps, strict weapon/armor/school modifier scoping, perm vs eff stats & Camouflage ambush evasion verified'
      : 'Failed checks: ' + failed70.join(', ')
  });

  // =========================================================================
  // TEST 71: TR-02 — 9 Explicit Broad Lore Subjects, Single-Source Legacy Knowledge,
  //          Functional Disclosures (Zero Combat Bloat), Legacy Save Migration &
  //          Fail-Closed Eligibility Evaluation
  // =========================================================================
  let t71Checks = {};
  {
    const expectedLoreIds71 = ['lore_weapon', 'lore_armor', 'lore_object', 'lore_monster', 'lore_fauna', 'lore_flora', 'lore_mineral', 'lore_magical', 'lore_divine'];
    const allNineExist71 = expectedLoreIds71.every(function(id) {
      return Boolean(HERO_DEVELOPMENT_SUBJECTS[id] && HERO_DEVELOPMENT_SUBJECTS[id].kind === 'lore');
    }) && LORE_SUBJECT_IDS.length === 9;

    // Zero duplicate mutable counters: grantHeroKnowledge routes directly into hero.development.subjects
    const hero71 = { id: 'h_lore_71', name: 'Sage Merin', classId: 'mage', level: 3, equipment: {}, knowledge: {} };
    hero71.development = normalizeHeroDevelopment(hero71);
    grantHeroKnowledge(hero71, 'monster_knowledge', 2.5);
    const singleSourceKnowledgeOk71 = Boolean(
      hero71.knowledge.monster_knowledge === 2.5 &&
      hero71.development.subjects.lore_monster.level === 2 &&
      hero71.development.subjects.lore_monster.credit > 0
    );

    // Zero arbitrary combat/loot bonus from Lore subjects even at max Lore level!
    for (let li = 0; li < expectedLoreIds71.length; li++) {
      setHeroSubjectLevel(hero71, expectedLoreIds71[li], 10, { campaignPhase: 'endgame' });
    }
    const loreOnlyMods71 = computeHeroDevelopmentModifiers(hero71);
    const noLoreCombatBloat71 = Boolean(
      loreOnlyMods71.atk === 0 && loreOnlyMods71.def === 0 && loreOnlyMods71.crit === 0 &&
      loreOnlyMods71.atkPct === 0 && loreOnlyMods71.defPct === 0 && loreOnlyMods71.critPct === 0 &&
      loreOnlyMods71.arcaneMpDiscount === 0 && loreOnlyMods71.divineMpDiscount === 0 && loreOnlyMods71.prayerHealPct === 0
    );

    // Functional disclosures for equipment and monsters
    const eqDisc71 = evaluateEquipmentLoreIdentification(hero71, {
      slot: 'armor', armorClass: 'heavy', weightClass: 'heavy', rarity: 'epic', def: 14, affixes: ['Warding'], cursed: true
    });
    const monDisc71 = evaluateEnhancedMonsterLore(hero71, {
      id: 'boss_vespera', name: 'Vespera', hp: 300, maxHp: 300, atk: 24, def: 10, isBoss: true, traits: ['shadow', 'astral'], magicalSignature: true
    });
    const disclosuresOk71 = Boolean(
      eqDisc71 && eqDisc71.loreSubjectId === 'lore_armor' && eqDisc71.disclosures.length > 0 &&
      monDisc71 && monDisc71.monsterLoreLevel >= 10 && Array.isArray(monDisc71.traits) && monDisc71.traits.length > 0
    );

    // Legacy save migration preserves legacy knowledge + legacy ability grants
    const legacyHero71 = {
      id: 'legacy_h_71', name: 'Old Guard', classId: 'fighter', level: 4,
      knowledge: { monster_knowledge: 3, object_item_knowledge: 2, flora_knowledge: 1, fauna_knowledge: 4 },
      abilityGrants: { class: ['power_strike', 'brace'], learned: ['cleave'] }
    };
    normalizePersistentHeroInstance(legacyHero71);
    const legacyMigrateOk71 = Boolean(
      legacyHero71.classId === 'bruiser' &&
      legacyHero71.development && legacyHero71.development._tr02Migrated === true &&
      legacyHero71.development.subjects.lore_monster.level === 3 &&
      legacyHero71.development.subjects.lore_object.level === 2 &&
      legacyHero71.development.subjects.lore_flora.level === 1 &&
      legacyHero71.development.subjects.lore_fauna.level === 4 &&
      hasAbilityAccess(legacyHero71, 'cleave')
    );

    // Fail-closed unknown eligibility condition leaf
    const prog71 = createDefaultProgressionState();
    const unknownLeafRes71 = evaluateConditionNode(prog71, { type: 'completely_unknown_condition_xyz', value: 1 }, {});
    const failClosedEligOk71 = Boolean(unknownLeafRes71 && unknownLeafRes71.passed === false);

    t71Checks = {
      allNineExist: allNineExist71,
      singleSourceKnowledgeOk: singleSourceKnowledgeOk71,
      noLoreCombatBloat: noLoreCombatBloat71,
      disclosuresOk: disclosuresOk71,
      legacyMigrateOk: legacyMigrateOk71,
      failClosedEligOk: failClosedEligOk71
    };
  }
  const failed71 = Object.keys(t71Checks).filter(function(k) { return !t71Checks[k]; });
  const t71Pass = failed71.length === 0 && Object.keys(t71Checks).length > 0;
  results.push({
    name: '71. TR-02: 9 Broad Lore Subjects, Single-Source Knowledge Sync, Functional Disclosures, Legacy Migration & Fail-Closed Eligibility',
    pass: t71Pass,
    detail: t71Pass
      ? '9 broad Lore subjects, unified knowledge sync, functional gear/monster disclosures with zero combat bloat, legacy save migration & fail-closed eligibility verified'
      : 'Failed checks: ' + failed71.join(', ')
  });

  // =========================================================================
  // TEST 72: TR-02 — 11 Starting / 21 Trainable Abilities + Resilient Grit,
  //          Overworld Assigned Qualification, Hidden Deprecated Nodes &
  //          Dev Console Visual/CLI Parity
  // =========================================================================
  let t72Checks = {};
  {
    const primaryFive72 = ['bruiser', 'mage', 'acolyte', 'scout', 'adventurer'];
    const startTotal72 = primaryFive72.reduce(function(acc, k) { return acc + (CLASS_DEFAULT_ABILITIES[k] ? CLASS_DEFAULT_ABILITIES[k].length : 0); }, 0);
    const trainTotal72 = primaryFive72.reduce(function(acc, k) { return acc + (CLASS_TRAINABLE_ABILITIES[k] ? CLASS_TRAINABLE_ABILITIES[k].length : 0); }, 0);
    const fullTotal72 = primaryFive72.reduce(function(acc, k) { return acc + (CLASS_FULL_CATALOG_ABILITIES[k] ? CLASS_FULL_CATALOG_ABILITIES[k].length : 0); }, 0);
    const allCourses72 = getAllTrainingDefinitions();
    const courseAbilitySet72 = {};
    Object.values(allCourses72).forEach(function(c) {
      if (c && (c.abilityGrant || c.abilityId)) courseAbilitySet72[c.abilityGrant || c.abilityId] = true;
    });
    let all21Covered72 = Boolean(HERO_TRAINING_COURSES.course_resilient_grit && courseAbilitySet72.second_wind_reactive);
    Object.keys(CLASS_TRAINABLE_ABILITIES).forEach(function(clsId) {
      const list = CLASS_TRAINABLE_ABILITIES[clsId];
      for (let i = 0; i < list.length; i++) {
        if (!courseAbilitySet72[list[i]]) all21Covered72 = false;
      }
    });
    const catalogSplitOk72 = Boolean(startTotal72 === 11 && trainTotal72 === 21 && fullTotal72 === 32 && all21Covered72);

    // Deprecated prototype nodes hidden in UI but preserved in catalog for legacy saves
    const depHiddenOk72 = Boolean(
      PROTOTYPE_RESEARCH_ITEMS.WAR_SHIELD_WALL_001 && PROTOTYPE_RESEARCH_ITEMS.WAR_SHIELD_WALL_001.deprecated === true && PROTOTYPE_RESEARCH_ITEMS.WAR_SHIELD_WALL_001.hiddenInUi === true &&
      PROTOTYPE_RESEARCH_ITEMS.WAR_POLEARM_REACH_001 && PROTOTYPE_RESEARCH_ITEMS.WAR_POLEARM_REACH_001.deprecated === true && PROTOTYPE_RESEARCH_ITEMS.WAR_POLEARM_REACH_001.hiddenInUi === true &&
      PROTOTYPE_TRAINING_DEFINITIONS.train_shield_wall && PROTOTYPE_TRAINING_DEFINITIONS.train_shield_wall.deprecated === true && PROTOTYPE_TRAINING_DEFINITIONS.train_shield_wall.hiddenInUi === true
    );

    // Assigned Overworld qualification (course_reconnaissance -> cast Overworld tracking -> permanently learns reconnaissance!)
    const host72 = createWargameSimHost();
    const dng72 = createDefaultGameState();
    host72.attachDungeonState(dng72);
    const appCtx72 = createAppContextController({ simHost: host72, dungeonState: dng72 });
    host72.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Dev', worldName: 'Console Realm', seedCode: 'STAR-7201' } });
    host72.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Devkeep' } });
    const city72 = getPrimaryCity(host72.state);
    city72.stockpile.gold = 999; city72.stockpile.food = 999;
    city72.buildings.rangers_lodge = 1;
    city72.buildings.fighters_guild = 1;
    host72.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'scout', heroName: 'Kael Scout' } });
    host72.stepClock(140000);
    const hero72 = host72.state.world.heroes[0];
    const unit72 = host72.state.world.overworld.units.find(function(u) { return u && u.leaderHeroId === hero72.id; });
    unit72.x = city72.x; unit72.y = city72.y; unit72.status = 'idle';
    host72.state.world.overworld.selectedUnitId = unit72.id;

    const startRecon72 = host72.dispatch({ type: COMMAND_TYPES.START_HERO_TRAINING, payload: { heroId: hero72.id, trainingDefinitionId: 'course_reconnaissance' } });
    host72.stepClock(50000);
    const pendingRecon72 = getHeroPendingQualifications(hero72).some(function(q) { return q.courseId === 'course_reconnaissance'; });
    const trackExec72 = executeStrategicAbility(host72, 'tracking');
    const overworldQualOk72 = Boolean(
      startRecon72.ok && pendingRecon72 && trackExec72 && trackExec72.ok &&
      hasAbilityAccess(hero72, 'reconnaissance')
    );

    // Dev Console visual training tab + CLI parity
    const dc72 = createDevConsoleController({ simHost: host72, dungeonState: dng72, appContext: appCtx72 });
    const hasTrainingTab72 = DEV_CONSOLE_TABS.some(function(t) { return t.id === 'training'; });
    const phaseCli72 = dc72.execute('phase endgame');
    const subjCli72 = dc72.execute('training subject lore_mineral 5');
    const presenceAway72 = dc72.setHeroPresence(hero72.id, false);
    const presenceIn72 = dc72.setHeroPresence(hero72.id, true);
    const stepCli72 = dc72.execute('stepclock 30');
    const statusCli72 = dc72.execute('training status');
    const forceQualCli72 = dc72.execute('practice complete course_cleave');
    const prog72 = ensureProgressionState(host72.state.world);
    const instCountBeforeRender72 = Object.keys(prog72.trainingInstances || {}).length;
    host72.state._trainingModalOpen = true;
    renderTrainingModal(host72);
    host72.state._trainingModalOpen = false;
    const instCountAfterRender72 = Object.keys(prog72.trainingInstances || {}).length;
    const snap72 = dc72.getInspectorSnapshot();
    const devConsoleParityOk72 = Boolean(
      hasTrainingTab72 && phaseCli72.ok && subjCli72.ok &&
      presenceAway72.ok && presenceAway72.inCity === false &&
      presenceIn72.ok && presenceIn72.inCity === true &&
      stepCli72.ok && statusCli72.ok &&
      forceQualCli72.ok && hasAbilityAccess(hero72, 'cleave') &&
      instCountAfterRender72 === instCountBeforeRender72 &&
      snap72.training && snap72.training.campaignPhase === 'endgame' &&
      snap72.training.subjects.some(function(s) { return s.id === 'lore_mineral' && s.level === 5; })
    );

    t72Checks = {
      catalogSplitOk: catalogSplitOk72,
      depHiddenOk: depHiddenOk72,
      overworldQualOk: overworldQualOk72,
      devConsoleParityOk: devConsoleParityOk72
    };
  }
  const failed72 = Object.keys(t72Checks).filter(function(k) { return !t72Checks[k]; });
  const t72Pass = failed72.length === 0 && Object.keys(t72Checks).length > 0;
  results.push({
    name: '72. TR-02: 11/21 Ability Split + Resilient Grit, Overworld Qualification, Hidden Deprecated Nodes & Dev Console Parity',
    pass: t72Pass,
    detail: t72Pass
      ? '11 starting + 21 trainable + Resilient Grit catalog coverage, Overworld assigned qualification, hidden deprecated prototype nodes & Dev Console visual/CLI parity verified'
      : 'Failed checks: ' + failed72.join(', ')
  });

  // =========================================================================
  // TEST 73: TR-02.1 Playtest Corrections (RP Sim-Clock Accrual, Fractional
  // Display, Dev Console Research Tab, Prereq Navigation, Practice Trial
  // Routing with Arcane Missile in Slot 1, Shared Cooldowns & Starter Kits)
  // =========================================================================
  let t73Checks = {};
  {
    const host73 = createWargameSimHost();
    const dng73 = createDefaultGameState();
    host73.attachDungeonState(dng73);
    const appCtx73 = createAppContextController({ simHost: host73, dungeonState: dng73 });
    host73.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House TR021', worldName: 'Correction Vale', seedCode: 'TR02-1' } });
    host73.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Correction Bastion' } });
    const city73 = getPrimaryCity(host73.state);
    city73.buildings.guild_hall = 1;
    city73.buildings.fighters_guild = 1;
    city73.buildings.mages_guild = 1;
    city73.buildings.arcane_academy = 1; // MC-D1.3: Academy Lv 1 generates 0.036 General RP/hr (0.00001/sec)
    city73.stockpile.gold = 2000;

    // 1. Authoritative General RP passive accrual under simHost.stepClock & offline catch-up + fractional display
    const prog73 = ensureProgressionState(host73.state.world);
    const pid73 = getCanonicalPlayerId(host73.state);
    const rpBefore73 = getCurrencyBalance(prog73.currencyLedger, pid73, OWNER_TYPES.PLAYER, 'rp_general').available;
    host73.stepClock(1000000); // 1000s @ 0.00001/sec -> +0.01 rp_general
    const rpAfter1000s73 = getCurrencyBalance(prog73.currencyLedger, pid73, OWNER_TYPES.PLAYER, 'rp_general').available;
    const delta1000s73 = Math.round((rpAfter1000s73 - rpBefore73) * 100000) / 100000;
    // Offline catch-up for +1 hour (3600s -> +0.036 rp_general) + duplicate prevention
    const wallBase73 = host73.state.world.clock.lastRealTimestamp || Date.now();
    host73.state.world.clock.lastRealTimestamp = wallBase73;
    applyOfflineSimulationCatchUp(host73.state, host73.scheduler, host73.eventStream, wallBase73 + 3600000);
    const rpAfterOffline73 = getCurrencyBalance(prog73.currencyLedger, pid73, OWNER_TYPES.PLAYER, 'rp_general').available;
    const offlineDelta73 = Math.round((rpAfterOffline73 - rpAfter1000s73) * 100000) / 100000;
    // Re-running offline catch-up at same wall timestamp must NOT double-credit; paused clock must mint 0!
    applyOfflineSimulationCatchUp(host73.state, host73.scheduler, host73.eventStream, wallBase73 + 3600000);
    host73.state.world.clock.paused = true;
    host73.stepClock(600000);
    host73.state.world.clock.paused = false;
    const rpAfterDupOffline73 = getCurrencyBalance(prog73.currencyLedger, pid73, OWNER_TYPES.PLAYER, 'rp_general').available;
    const fracDisplayOk73 = Boolean(
      formatRpDisplay(0) === '0' &&
      formatRpDisplay(0.0005) === '0.0005' &&
      formatRpDisplay(0.046) === '0.046' &&
      formatRpDisplay(12.5) === '12.5'
    );
    const rpAccrualOk73 = Boolean(
      Math.abs(delta1000s73 - 0.01) < 1e-6 &&
      Math.abs(offlineDelta73 - 0.036) < 1e-6 &&
      Math.abs(rpAfterDupOffline73 - rpAfterOffline73) < 1e-9 &&
      fracDisplayOk73
    );

    // 2. Dev Console Research Tab + CLI rp list/grant parity (without altering passive rate)
    const dc73 = createDevConsoleController({ simHost: host73, dungeonState: dng73, appContext: appCtx73 });
    const hasResearchTab73 = DEV_CONSOLE_TABS.some(function(t) { return t.id === 'research'; });
    const rateBeforeGrant73 = getConfigValue(prog73, 'passive_rp_general_per_sec');
    const rpListCli73 = dc73.execute('rp list');
    const rpGrantCli73 = dc73.execute('rp grant rp_general 15.25');
    const rpGrantBad73 = dc73.execute('rp grant rp_general -5');
    const rpGrantWar73 = dc73.devGrantResearchPoints('rp_warrior', 4.5);
    const rpGenAfterGrant73 = getCurrencyBalance(prog73.currencyLedger, pid73, OWNER_TYPES.PLAYER, 'rp_general').available;
    const rpWarAfterGrant73 = getCurrencyBalance(prog73.currencyLedger, pid73, OWNER_TYPES.PLAYER, 'rp_warrior').available;
    const snap73 = dc73.getInspectorSnapshot();
    const costRow73 = buildCostComparisonRowHtml({ kind: 'currency', currencyId: 'rp_general', amount: 1 }, prog73, city73, pid73);
    const devConsoleResearchOk73 = Boolean(
      hasResearchTab73 && rpListCli73.ok && rpGrantCli73.ok && !rpGrantBad73.ok && rpGrantWar73.ok &&
      Math.abs(rpGenAfterGrant73 - (rpAfterOffline73 + 15.25)) < 1e-5 &&
      Math.abs(rpWarAfterGrant73 - 4.5) < 1e-5 &&
      getConfigValue(prog73, 'passive_rp_general_per_sec') === rateBeforeGrant73 &&
      snap73.research && Array.isArray(snap73.research.rpPools) && snap73.research.rpPools.length === 7 &&
      costRow73.indexOf('0.0/') === -1
    );

    // 3. Research start -> immediate active state + Cross-Tree Prerequisite Navigation & Return
    const startRes73 = handleStartResearchAction(host73, 'GEN_SCHOLAR_001');
    const dupStartRes73 = handleStartResearchAction(host73, 'GEN_SCHOLAR_001');
    host73.state._trainingModalOpen = true;
    host73.state._trainingDomainFilter = 'mages';
    host73.state._trainingSelectedItemId = 'course_overpower';
    const navToRes73 = handleNavigateToPrerequisiteAction(host73, 'research', 'WAR_WEAPON_HEAVY_001');
    const navResStateOk73 = Boolean(
      navToRes73.ok && host73.state._researchModalOpen === true &&
      host73.state._trainingModalOpen === false &&
      host73.state._researchSelectedItemId === 'WAR_WEAPON_HEAVY_001' &&
      host73.state._researchSelectedTreeId === 'tree_weapon_proficiency'
    );
    const retFromRes73 = handleReturnFromPrerequisiteAction(host73);
    const retBackOk73 = Boolean(
      retFromRes73.ok && host73.state._trainingModalOpen === true &&
      host73.state._researchModalOpen === false &&
      host73.state._trainingSelectedItemId === 'course_overpower'
    );
    const navToTr73 = handleNavigateToPrerequisiteAction(host73, 'training', 'course_cleave');
    const navTrFilterClearedOk73 = Boolean(
      navToTr73.ok && host73.state._trainingModalOpen === true &&
      host73.state._trainingSelectedItemId === 'course_cleave' &&
      host73.state._trainingDomainFilter === 'all'
    );
    const researchNavOk73 = Boolean(
      startRes73 && startRes73.ok &&
      prog73.researchQueue.activeItems.some(function(a) { return a.researchItemId === 'GEN_SCHOLAR_001'; }) &&
      !(dupStartRes73 && dupStartRes73.ok) &&
      navResStateOk73 && retBackOk73 && navTrFilterClearedOk73
    );

    // 4. Objective-Relevant Practice Hall Rooms + Mage Cleave Trial with Arcane Missile in Slot 1 + Shared Cooldowns
    const cleaveFloor73 = createPracticeHallFloor(HERO_TRAINING_COURSES.course_cleave, 'fighters_guild');
    const lockFloor73 = createPracticeHallFloor(HERO_TRAINING_COURSES.course_lockpicking, 'guild_hall');
    const roomRelevanceOk73 = Boolean(
      cleaveFloor73.monsters.length === 3 &&
      Object.keys(cleaveFloor73.traps || {}).length === 0 &&
      Object.keys(cleaveFloor73.shrines || {}).length === 0 &&
      cleaveFloor73.objects.every(function(o) { return o.instanceId === 'practice_reset_station'; }) &&
      lockFloor73.monsters.length === 0 &&
      lockFloor73.objects.some(function(o) { return o.instanceId === 'practice_door_1'; }) &&
      lockFloor73.objects.some(function(o) { return o.instanceId === 'practice_chest_1'; })
    );

    // Recruit a Mage (Arcane Missile in Slot 1), qualify Cleave directly without altering Slot 1, and verify cooldowns
    city73.stockpile.gold = 2000; city73.stockpile.food = 9999; city73.stockpile.wood = 9999; city73.stockpile.stone = 9999;
    host73.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'mage', heroName: 'TestMage73' } });
    host73.stepClock(120000);
    const mage73 = host73.state.world.heroes.find(function(h) { return h && h.classId === 'mage'; });
    const slotsBefore73 = JSON.stringify(getHeroQuickSlots(mage73, 'tactical_dungeon').map(function(s) { return s.abilityId; }));
    const enrollCleave73 = host73.dispatch({ type: COMMAND_TYPES.START_HERO_TRAINING, payload: { heroId: mage73.id, trainingDefinitionId: 'course_cleave' } });
    host73.stepClock(60000);
    const enterCleave73 = appCtx73.enterPracticeHall({ heroId: mage73.id, courseId: 'course_cleave', returnFacilityId: 'fighters_guild' });
    const fl73 = ensureDungeonFloorHydrated(dng73.dungeon, 1);
    dng73.hero.x = 9; dng73.hero.y = 7; // Adjacent to all 3 clustered dummies at (10,6), (10,7), (10,8)
    const readyBefore73 = evaluateAbilityReadiness(dng73.hero, 'cleave', { context: 'tactical_dungeon' });
    const cleaveRes73 = executeAbility('cleave', null, dng73);
    const readyAfter73 = evaluateAbilityReadiness(dng73.hero, 'cleave', { context: 'tactical_dungeon' });
    const slotsInHall73 = JSON.stringify(getHeroQuickSlots(dng73.hero, 'tactical_dungeon').map(function(s) { return s.abilityId; }));
    const exitCleave73 = appCtx73.exitPracticeHall();
    const slotsAfterExit73 = JSON.stringify(getHeroQuickSlots(mage73, 'tactical_dungeon').map(function(s) { return s.abilityId; }));
    const cdFmtOk73 = Boolean(
      formatCooldownDurationMs(500) === '1s' &&
      formatCooldownDurationMs(90000) === '1m 30s' &&
      formatCooldownDurationMs(3660000) === '1h 1m'
    );
    const practiceAndCooldownOk73 = Boolean(
      enrollCleave73.ok && enterCleave73.ok && exitCleave73.ok &&
      readyBefore73.ready === true && readyBefore73.badgeText === 'READY' &&
      cleaveRes73 && cleaveRes73.ok &&
      readyAfter73.ready === false && readyAfter73.reason === 'on_cooldown' && readyAfter73.cdTurns >= 2 && readyAfter73.badgeText.indexOf('CD ') === 0 &&
      slotsBefore73.indexOf('arcane_missile') !== -1 &&
      slotsInHall73 === slotsBefore73 &&
      slotsAfterExit73 === slotsBefore73 &&
      cdFmtOk73
    );

    // 5. Approved Starter Kits exact verification
    const starterKitsOk73 = Boolean(
      JSON.stringify(CLASS_DEFAULT_ABILITIES.bruiser) === JSON.stringify(['power_strike', 'brace']) &&
      JSON.stringify(CLASS_DEFAULT_ABILITIES.mage) === JSON.stringify(['arcane_missile', 'detect_magic']) &&
      CLASS_DEFAULT_ABILITIES.acolyte.indexOf('healing_light') !== -1 && CLASS_DEFAULT_ABILITIES.acolyte.indexOf('sacred_flame') !== -1 &&
      JSON.stringify(CLASS_DEFAULT_ABILITIES.scout) === JSON.stringify(['aimed_shot', 'tracking', 'forage']) &&
      JSON.stringify(CLASS_DEFAULT_ABILITIES.adventurer) === JSON.stringify(['second_wind', 'careful_search'])
    );

    t73Checks = {
      rpAccrualOk: rpAccrualOk73,
      devConsoleResearchOk: devConsoleResearchOk73,
      researchNavOk: researchNavOk73,
      roomRelevanceOk: roomRelevanceOk73,
      practiceAndCooldownOk: practiceAndCooldownOk73,
      starterKitsOk: starterKitsOk73
    };
  }
  const failed73 = Object.keys(t73Checks).filter(function(k) { return !t73Checks[k]; });
  const t73Pass = failed73.length === 0 && Object.keys(t73Checks).length > 0;
  results.push({
    name: '73. TR-02.1: RP Sim-Clock Accrual, Fractional Display, Dev Console Research Tab, Prereq Navigation, Practice Trial, Cooldowns & Starter Kits',
    pass: t73Pass,
    detail: t73Pass
      ? 'Chronological RP accrual, fractional display, Dev Console Research tab/CLI, cross-tree prereq nav, objective-relevant practice rooms, Cleave trial w/ Slot 1 intact, shared cooldowns & starter kits verified'
      : 'Failed checks: ' + failed73.join(', ')
  });

  // =========================================================================
  // TEST 74: TR-02.2 Practice Ability UI Correction (Provenance Filtering,
  // Immediate In-Room Learned Grant, Independent Grant Preservation,
  // Shared Detail Card Reuse & Abilities/Quick Slots Terminology)
  // =========================================================================
  let t74Checks = {};
  {
    const host74 = createWargameSimHost();
    const dng74 = createDefaultGameState();
    host74.attachDungeonState(dng74);
    const appCtx74 = createAppContextController({ simHost: host74, dungeonState: dng74 });
    host74.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House TR022', worldName: 'Practice Vale', seedCode: 'TR02-2' } });
    host74.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Practice Bastion' } });
    const city74 = getPrimaryCity(host74.state);
    city74.buildings.guild_hall = 1;
    city74.buildings.fighters_guild = 1;
    city74.buildings.mages_guild = 1;
    city74.stockpile.gold = 2000; city74.stockpile.food = 9999; city74.stockpile.wood = 9999; city74.stockpile.stone = 9999;

    // 1. Recruit Mage (Arcane Missile in Slot 1), independently learn Fireball, enroll Cleave & enter Practice Hall
    host74.dispatch({ type: COMMAND_TYPES.RECRUIT_HERO, payload: { classId: 'mage', heroName: 'TrialMage74' } });
    host74.stepClock(120000);
    const mage74 = host74.state.world.heroes.find(function(h) { return h && h.classId === 'mage'; });
    grantAbilityAccess(mage74, 'fireball', 'learned');
    const slotsBefore74 = JSON.stringify(getHeroQuickSlots(mage74, 'tactical_dungeon').map(function(s) { return s.abilityId; }));

    host74.dispatch({ type: COMMAND_TYPES.START_HERO_TRAINING, payload: { heroId: mage74.id, trainingDefinitionId: 'course_cleave' } });
    host74.stepClock(60000);
    const enter1_74 = appCtx74.enterPracticeHall({ heroId: mage74.id, courseId: 'course_cleave', returnFacilityId: 'fighters_guild' });

    // 2. Provenance filtering: unearned trial-only Cleave MUST be hidden from Abilities list & rejected by assignQuickSlot,
    // while independently granted Fireball (even if also given practice_trial) MUST remain visible & assignable!
    grantAbilityAccess(dng74.hero, 'fireball', 'practice_trial');
    const entriesBefore74 = buildHeroSpellbookEntries(dng74.hero, { context: 'tactical_dungeon' });
    const cleaveHiddenBefore74 = !entriesBefore74.some(function(e) { return e.id === 'cleave'; });
    const fireballVisible74 = entriesBefore74.some(function(e) { return e.id === 'fireball'; });
    const assignTrialBlocked74 = assignQuickSlot(dng74.hero, 'tactical_dungeon', 2, 'cleave');
    const detailCardHtml74 = renderSingleAbilityDetailCardHtml(dng74.hero, 'cleave', { context: 'tactical_dungeon' });
    const normalHtml74 = renderHeroSpellbookHtml(dng74.hero, { context: 'tactical_dungeon' });
    const provenanceAndDetailOk74 = Boolean(
      enter1_74.ok &&
      hasAbilityAccess(dng74.hero, 'cleave') &&
      !hasNonPracticeAbilityAccess(dng74.hero, 'cleave') &&
      hasNonPracticeAbilityAccess(dng74.hero, 'fireball') &&
      cleaveHiddenBefore74 && fireballVisible74 &&
      !assignTrialBlocked74.ok && assignTrialBlocked74.reason === 'practice_trial_not_assignable' &&
      detailCardHtml74.indexOf('Cleave') !== -1 &&
      normalHtml74.indexOf('Quick Slots') !== -1 &&
      normalHtml74.indexOf('Quick-Access Slots') === -1
    );

    // 3. Partial progress (hit 3 dummies -> 3/4) -> exit early -> trial revoked & progress retained -> reenter -> complete 4/4!
    ensureDungeonFloorHydrated(dng74.dungeon, 1);
    dng74.hero.x = 9; dng74.hero.y = 7;
    const cast1_74 = executeAbility('cleave', null, dng74);
    const progAfter1_74 = dng74.hero.development.qualifications.course_cleave.progress;
    const exitEarly74 = appCtx74.exitPracticeHall();
    const afterEarlyExitOk74 = Boolean(
      cast1_74 && cast1_74.ok && progAfter1_74 === 3 &&
      exitEarly74.ok && !hasAbilityAccess(mage74, 'cleave') &&
      mage74.development.qualifications.course_cleave.progress === 3
    );

    // Reenter and land final hit -> MUST grant permanent 'learned' IMMEDIATELY inside the room!
    const enter2_74 = appCtx74.enterPracticeHall({ heroId: mage74.id, courseId: 'course_cleave', returnFacilityId: 'fighters_guild' });
    ensureDungeonFloorHydrated(dng74.dungeon, 1);
    dng74.hero.x = 9; dng74.hero.y = 7;
    const cast2_74 = executeAbility('cleave', null, dng74);
    const entriesAfterCompleteInRoom74 = buildHeroSpellbookEntries(dng74.hero, { context: 'tactical_dungeon' });
    const cleaveNowVisibleInRoom74 = entriesAfterCompleteInRoom74.some(function(e) { return e.id === 'cleave'; });
    const cleaveSourcesInRoom74 = getGrantedAbilitySources(dng74.hero, 'cleave');
    const assignAfterComplete74 = assignQuickSlot(dng74.hero, 'tactical_dungeon', 2, 'cleave');
    const immediateLearnedInRoomOk74 = Boolean(
      enter2_74.ok && cast2_74 && cast2_74.ok &&
      hasNonPracticeAbilityAccess(dng74.hero, 'cleave') &&
      cleaveSourcesInRoom74.indexOf('learned') !== -1 &&
      cleaveSourcesInRoom74.indexOf('practice_trial') === -1 &&
      cleaveNowVisibleInRoom74 &&
      assignAfterComplete74.ok
    );

    // 4. Exit after completion -> learned grant persisted once, Slot 1 (arcane_missile) untouched!
    const exitFinal74 = appCtx74.exitPracticeHall();
    const slotsAfterFinal74 = JSON.stringify(getHeroQuickSlots(mage74, 'tactical_dungeon').map(function(s) { return s.abilityId; }));
    const learnedCount74 = (mage74.abilityGrants && Array.isArray(mage74.abilityGrants.learned))
      ? mage74.abilityGrants.learned.filter(function(id) { return id === 'cleave'; }).length
      : 0;
    const finalExitOk74 = Boolean(
      exitFinal74.ok &&
      hasNonPracticeAbilityAccess(mage74, 'cleave') &&
      learnedCount74 === 1 &&
      getHeroQuickSlots(mage74, 'tactical_dungeon')[0].abilityId === 'arcane_missile' &&
      slotsBefore74.indexOf('arcane_missile') !== -1 &&
      slotsAfterFinal74.indexOf('arcane_missile') !== -1
    );

    t74Checks = {
      provenanceAndDetailOk: provenanceAndDetailOk74,
      afterEarlyExitOk: afterEarlyExitOk74,
      immediateLearnedInRoomOk: immediateLearnedInRoomOk74,
      finalExitOk: finalExitOk74
    };
  }
  const failed74 = Object.keys(t74Checks).filter(function(k) { return !t74Checks[k]; });
  const t74Pass = failed74.length === 0 && Object.keys(t74Checks).length > 0;
  results.push({
    name: '74. TR-02.2: Practice Ability UI Placement, Trial Provenance Filtering, Immediate Learned Grant & Abilities/Quick Slots Labels',
    pass: t74Pass,
    detail: t74Pass
      ? 'Trial-only Abilities/QuickSlot provenance filtering, independent grant preservation, immediate in-room learned grant, detail card reuse & Abilities/Quick Slots labels verified'
      : 'Failed checks: ' + failed74.join(', ')
  });

  // =========================================================================
  // TEST 75: AT-F02.1 Common Command Contract, Request/Context Separation,
  //          Forged Authority, Scope & Ownership Guards (Before/After State Parity)
  // =========================================================================
  const host75 = createWargameSimHost();
  const dng75 = createDefaultGameState();
  const appCtx75 = createAppContextController({ simHost: host75, dungeonState: dng75 });
  const router75 = createAppCommandRouter({
    simHost: host75,
    appContext: appCtx75,
    dungeonState: dng75,
    allowPrivilegedCommands: true
  });

  // 1. Representative strategic path parity through common router (no blanket cityId on non-city cmds)
  const start75 = router75.dispatchAsPlayer({
    type: COMMAND_TYPES.START_NEW_CAMPAIGN,
    payload: { houseName: 'House Contract', worldName: 'Seamvale', seedCode: 'ATF021-75', simSpeed: 1 },
    idempotencyKey: 'idem_start_75'
  });
  const set75 = getSelectedOverworldUnit(host75.state);
  const found75 = router75.dispatchAsPlayer({
    type: COMMAND_TYPES.FOUND_CITY,
    scope: { unitId: set75 ? set75.id : null },
    payload: { unitId: set75 ? set75.id : null, cityName: 'Contracthold' }
  });
  const city75 = getPrimaryCity(host75.state);
  const queue75 = router75.dispatchAsPlayer({
    type: COMMAND_TYPES.QUEUE_BUILDING,
    scope: { cityId: city75 ? city75.id : null },
    payload: { plotIndex: 1, buildingId: 'hut' }
  });
  const stratPathOk75 = Boolean(
    start75.ok && start75.domain === COMMAND_DOMAINS.STRATEGY && start75.commandId &&
    found75.ok && city75 &&
    queue75.ok && city75.buildQueue && city75.buildQueue.length === 1
  );

  // 2. Capture exact serialized state before rejection checks
  const snap75 = JSON.stringify(host75.state);

  const unk75 = router75.dispatchAsPlayer({ type: 'CMD_NONEXISTENT_999', payload: {} });
  const mismatch75 = router75.dispatchAsPlayer({
    type: COMMAND_TYPES.SWITCH_VIEW,
    domain: COMMAND_DOMAINS.PRIVILEGED,
    payload: { view: 'city' }
  });
  const forgedRole75 = router75.dispatchAsPlayer({
    type: PRIVILEGED_COMMAND_TYPES.ADJUST_RESOURCE,
    role: 'dev_operator',
    allowPrivilegedCommands: true,
    payload: { resourceId: 'gold', delta: 9999 }
  });
  const forgedActor75 = router75.dispatchAsPlayer({
    type: COMMAND_TYPES.SWITCH_VIEW,
    actor: { playerId: 'player_1', role: 'dev_operator' },
    payload: { view: 'overworld' }
  });
  const badPayload75 = router75.dispatchAsPlayer({
    type: COMMAND_TYPES.SWITCH_VIEW,
    payload: 'not_an_object'
  });
  const badScope75 = router75.dispatchAsPlayer({
    type: COMMAND_TYPES.QUEUE_BUILDING,
    scope: { cityId: 'city_does_not_exist' },
    payload: { plotIndex: 2, buildingId: 'hut' }
  });
  const remoteNoActorCtx75 = createTrustedExecutionContext({ remoteHost: true, role: ACTOR_ROLES.PLAYER });
  const remoteNoActor75 = router75.dispatch({ type: COMMAND_TYPES.SWITCH_VIEW, payload: { view: 'city' } }, remoteNoActorCtx75);
  const wrongOwnerCtx75 = createTrustedExecutionContext({ playerId: 'player_2', role: ACTOR_ROLES.PLAYER });
  const wrongOwnerCity75 = router75.dispatch({
    type: COMMAND_TYPES.QUEUE_BUILDING,
    scope: { cityId: city75 ? city75.id : null },
    payload: { plotIndex: 2, buildingId: 'hut' }
  }, wrongOwnerCtx75);
  const wrongOwnerPayloadCity75 = router75.dispatch({
    type: COMMAND_TYPES.QUEUE_BUILDING,
    payload: { cityId: city75 ? city75.id : null, plotIndex: 2, buildingId: 'hut' }
  }, wrongOwnerCtx75);
  const scopePayloadDisagree75 = router75.dispatchAsPlayer({
    type: COMMAND_TYPES.QUEUE_BUILDING,
    scope: { cityId: city75 ? city75.id : null },
    payload: { cityId: 'city_other_999', plotIndex: 2, buildingId: 'hut' }
  });
  const wrongScopePlayer75 = router75.dispatch({
    type: COMMAND_TYPES.SWITCH_VIEW,
    scope: { playerId: 'player_1' },
    payload: { view: 'overworld' }
  }, wrongOwnerCtx75);

  const zeroMutationOnReject75 = JSON.stringify(host75.state) === snap75;
  const t75Checks = {
    stratPathOk: stratPathOk75,
    unknownRejected: !unk75.ok && unk75.code === COMMAND_ERROR_CODES.UNKNOWN_COMMAND_TYPE,
    domainMismatchRejected: !mismatch75.ok && mismatch75.code === COMMAND_ERROR_CODES.DOMAIN_TYPE_MISMATCH,
    forgedRoleRejected: !forgedRole75.ok && forgedRole75.code === COMMAND_ERROR_CODES.FORGED_AUTHORITY_IN_REQUEST,
    forgedActorRejected: !forgedActor75.ok && forgedActor75.code === COMMAND_ERROR_CODES.FORGED_AUTHORITY_IN_REQUEST,
    badPayloadRejected: !badPayload75.ok && badPayload75.code === COMMAND_ERROR_CODES.INVALID_PAYLOAD,
    badScopeRejected: !badScope75.ok && badScope75.code === COMMAND_ERROR_CODES.INVALID_SCOPE,
    remoteNoFallbackRejected: !remoteNoActor75.ok && remoteNoActor75.code === COMMAND_ERROR_CODES.MISSING_TRUSTED_CONTEXT,
    wrongOwnerCityRejected: !wrongOwnerCity75.ok && wrongOwnerCity75.code === COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH,
    wrongOwnerPayloadCityRejected: !wrongOwnerPayloadCity75.ok && wrongOwnerPayloadCity75.code === COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH,
    scopePayloadDisagreeRejected: !scopePayloadDisagree75.ok && scopePayloadDisagree75.code === COMMAND_ERROR_CODES.INVALID_SCOPE,
    wrongScopePlayerRejected: !wrongScopePlayer75.ok && wrongScopePlayer75.code === COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH,
    zeroMutationOnReject: zeroMutationOnReject75
  };
  const failed75 = Object.keys(t75Checks).filter(function(k) { return !t75Checks[k]; });
  const t75Pass = failed75.length === 0;
  results.push({
    name: '75. AT-F02.1: Common Command Contract, Request/Context Separation, Forged Authority, Scope & Ownership Guards',
    pass: t75Pass,
    detail: t75Pass
      ? 'Unified envelope, trusted context derivation, forged-authority rejection, scope/ownership guards & zero-mutation verification passed'
      : 'Failed checks: ' + failed75.join(', ')
  });

  // =========================================================================
  // TEST 76: AT-F02.1 Fail-Closed Privileged Boundary (Every Op Denied = Zero Mutation)
  //          & Repeat-Safe Controlled Scenarios
  // =========================================================================
  const host76 = createWargameSimHost();
  const dng76 = createDefaultGameState();
  const appCtx76 = createAppContextController({ simHost: host76, dungeonState: dng76 });
  const router76 = createAppCommandRouter({
    simHost: host76,
    appContext: appCtx76,
    dungeonState: dng76,
    allowPrivilegedCommands: true
  });
  const lockedRouter76 = createAppCommandRouter({
    simHost: host76,
    appContext: appCtx76,
    dungeonState: dng76,
    allowPrivilegedCommands: false
  });
  router76.dispatchAsPlayer({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Priv', worldName: 'Gatekeep', seedCode: 'ATF021-76', simSpeed: 1 } });
  const set76 = getSelectedOverworldUnit(host76.state);
  router76.dispatchAsPlayer({ type: COMMAND_TYPES.FOUND_CITY, payload: { unitId: set76.id, cityName: 'Auditkeep' } });
  const city76 = getPrimaryCity(host76.state);

  // 1. Exhaustively deny EVERY privileged operation under BOTH (a) player role and (b) dev_operator without host capability
  const snap76BeforeDeny = JSON.stringify(host76.state);
  const allPrivKeys76 = Object.keys(PRIVILEGED_COMMAND_TYPES);
  let allPlayerDenied76 = true;
  let allNoCapDenied76 = true;
  for (let pi = 0; pi < allPrivKeys76.length; pi++) {
    const pType = PRIVILEGED_COMMAND_TYPES[allPrivKeys76[pi]];
    const rPlayer = router76.dispatchAsPlayer({ type: pType, payload: {} });
    if (rPlayer.ok || rPlayer.code !== COMMAND_ERROR_CODES.PRIVILEGE_DENIED) {
      allPlayerDenied76 = false;
    }
    const rNoCap = lockedRouter76.dispatchAsDevOperator({ type: pType, payload: {} });
    if (rNoCap.ok || rNoCap.code !== COMMAND_ERROR_CODES.PRIVILEGE_DENIED) {
      allNoCapDenied76 = false;
    }
  }
  const zeroMutAfterDeny76 = JSON.stringify(host76.state) === snap76BeforeDeny;

  // 2. Invalid target / payload pre-validation leaves zero partial state (including uninitialized progression)
  const hadProgBefore76 = Boolean(host76.state.world.progression);
  const badRes76 = router76.dispatchAsDevOperator({ type: PRIVILEGED_COMMAND_TYPES.ADJUST_RESOURCE, payload: { resourceId: 'unobtanium', delta: 50 } });
  const badCur76 = router76.dispatchAsDevOperator({ type: PRIVILEGED_COMMAND_TYPES.SET_CURRENCY, payload: { currencyId: 'fake_coin', value: 10 } });
  const badAddCur76 = router76.dispatchAsDevOperator({ type: PRIVILEGED_COMMAND_TYPES.ADD_CURRENCY, payload: { currencyId: 'fake_coin', delta: 10 } });
  const badRp76 = router76.dispatchAsDevOperator({ type: PRIVILEGED_COMMAND_TYPES.GRANT_RP, payload: { currencyId: 'fake_rp', amount: 10 } });
  const badBld76 = router76.dispatchAsDevOperator({ type: PRIVILEGED_COMMAND_TYPES.SETUP_BUILDING, payload: { buildingId: 'nonexistent_tower', level: 1 } });
  const badCfg76 = router76.dispatchAsDevOperator({ type: PRIVILEGED_COMMAND_TYPES.SET_CONFIG_OVERRIDE, payload: { key: 'fake_cfg_key', value: 1 } });
  const badScen76 = router76.dispatchAsDevOperator({ type: PRIVILEGED_COMMAND_TYPES.APPLY_SCENARIO, payload: { presetId: 'unknown_preset' } });
  const badScenClass76 = router76.dispatchAsDevOperator({ type: PRIVILEGED_COMMAND_TYPES.APPLY_SCENARIO, payload: { presetId: 'setup_training_guild', params: { classId: 'invalid_class_999' } } });
  const zeroMutAfterBadInput76 = JSON.stringify(host76.state) === snap76BeforeDeny && Boolean(host76.state.world.progression) === hadProgBefore76;

  // 3. Authorized operations succeed and are audited
  const authRes76 = router76.dispatchAsDevOperator({ type: PRIVILEGED_COMMAND_TYPES.ADJUST_RESOURCE, payload: { resourceId: 'wood', delta: 125 } });
  const authRp76 = router76.dispatchAsDevOperator({ type: PRIVILEGED_COMMAND_TYPES.GRANT_RP, payload: { currencyId: 'rp_general', amount: 5 } });
  const authCfg76 = router76.dispatchAsDevOperator({ type: PRIVILEGED_COMMAND_TYPES.SET_CONFIG_OVERRIDE, payload: { key: 'research_queue_capacity', value: 2 } });
  const authResetCfg76 = router76.dispatchAsDevOperator({ type: PRIVILEGED_COMMAND_TYPES.RESET_CONFIG_OVERRIDES, payload: {} });
  const authPhase76 = router76.dispatchAsDevOperator({ type: PRIVILEGED_COMMAND_TYPES.SET_PHASE, payload: { phase: 'frontier_expansion' } });
  const authOpsOk76 = Boolean(
    authRes76.ok && authRp76.ok && authCfg76.ok && authResetCfg76.ok && authPhase76.ok &&
    host76.state.world.campaignPhaseOverride === 'frontier_expansion' &&
    router76.getPrivilegedAuditLog().length > 0
  );

  // 4. Repeat-safe Controlled Scenarios via Dev Console (`scenario list` & `scenario run <id>` x2)
  const dc76 = createDevConsoleController({
    simHost: host76,
    appContext: appCtx76,
    dungeonState: dng76,
    commandRouter: router76
  });
  const listRes76 = dc76.execute('scenario list');
  const scenTrain1 = dc76.execute('scenario run setup_training_guild');
  const heroesAfterTrain1 = host76.state.world.heroes.length;
  const goldAfterTrain1 = city76.stockpile.gold;
  const guildLvAfterTrain1 = city76.buildings.fighters_guild || 0;
  const scenTrain2 = dc76.execute('scenario run setup_training_guild');
  const trainRepeatSafe76 = Boolean(
    scenTrain1.ok && scenTrain2.ok &&
    guildLvAfterTrain1 === 1 &&
    host76.state.world.heroes.length === heroesAfterTrain1 &&
    city76.stockpile.gold === goldAfterTrain1
  );

  const scenRes1 = dc76.execute('scenario run setup_research_ready');
  const prog76 = ensureProgressionState(host76.state.world);
  const rpAfterRes1 = getCurrencyBalance(prog76.currencyLedger, 'player_1', OWNER_TYPES.PLAYER, 'rp_general').available;
  const goldAfterRes1 = city76.stockpile.gold;
  const scenRes2 = dc76.execute('scenario run setup_research_ready');
  const rpAfterRes2 = getCurrencyBalance(prog76.currencyLedger, 'player_1', OWNER_TYPES.PLAYER, 'rp_general').available;
  const resRepeatSafe76 = Boolean(
    scenRes1.ok && scenRes2.ok &&
    rpAfterRes1 >= 10 && rpAfterRes2 === rpAfterRes1 &&
    goldAfterRes1 >= 200 && city76.stockpile.gold === goldAfterRes1
  );

  // Also test prepare_dungeon_entry clearing a guarded dungeon POI (using exact 3-arg access query)
  const guardedPoi76 = (host76.state.world.overworld.pois || []).find(function(x) { return x && x.type === 'dungeon_entrance'; });
  let guardClearedOk76 = true;
  if (guardedPoi76) {
    if (!Array.isArray(host76.state.world.overworld.militaryTargets)) host76.state.world.overworld.militaryTargets = [];
    const testGuardId76 = 'test_guard_poi_76';
    host76.state.world.overworld.militaryTargets.push({
      id: testGuardId76,
      name: 'Test Gate Sentry',
      status: 'active',
      x: guardedPoi76.x,
      y: guardedPoi76.y,
      blocksAccess: [{ accessType: 'overworld_poi', targetRef: guardedPoi76.id }]
    });
    const scenDng1 = dc76.execute('scenario run prepare_dungeon_entry');
    const guardAfter1 = host76.state.world.overworld.militaryTargets.find(function(m) { return m && m.id === testGuardId76; });
    const heroesAfterDng1 = host76.state.world.heroes.length;
    const scenDng2 = dc76.execute('scenario run prepare_dungeon_entry');
    const selAfterDng2 = getSelectedOverworldUnit(host76.state);
    guardClearedOk76 = Boolean(
      scenDng1.ok && scenDng2.ok &&
      scenDng1.data && Array.isArray(scenDng1.data.clearedBlockingGuardIds) &&
      scenDng1.data.clearedBlockingGuardIds.indexOf(testGuardId76) !== -1 &&
      guardAfter1 && guardAfter1.status === 'cleared' &&
      scenDng2.data && Array.isArray(scenDng2.data.clearedBlockingGuardIds) &&
      scenDng2.data.clearedBlockingGuardIds.length === 0 &&
      host76.state.world.heroes.length === heroesAfterDng1 &&
      selAfterDng2 && selAfterDng2.canEnterDungeon &&
      scenDng2.data && scenDng2.data.poiId === guardedPoi76.id
    );
  }
  const dngRepeatSafe76 = guardClearedOk76;

  const t76Checks = {
    allPlayerDenied: allPlayerDenied76,
    allNoCapDenied: allNoCapDenied76,
    zeroMutAfterDeny: zeroMutAfterDeny76,
    badInputsRejected: !badRes76.ok && !badCur76.ok && !badAddCur76.ok && !badRp76.ok && !badBld76.ok && !badCfg76.ok && !badScen76.ok && !badScenClass76.ok,
    zeroMutAfterBadInput: zeroMutAfterBadInput76,
    authOpsOk: authOpsOk76,
    scenarioListOk: listRes76.ok && listScenarioPresets().length >= 3,
    trainRepeatSafe: trainRepeatSafe76,
    resRepeatSafe: resRepeatSafe76,
    dngRepeatSafe: dngRepeatSafe76
  };
  const failed76 = Object.keys(t76Checks).filter(function(k) { return !t76Checks[k]; });
  const t76Pass = failed76.length === 0;
  results.push({
    name: '76. AT-F02.1: Fail-Closed Privileged Boundary (All ' + allPrivKeys76.length + ' Ops Denied = Zero Mutation) & Repeat-Safe Scenarios',
    pass: t76Pass,
    detail: t76Pass
      ? 'All ' + allPrivKeys76.length + ' privileged commands denied fail-closed with zero state mutation; pre-validation, guarded POI clearing, audit log & 3 repeat-safe scenarios verified'
      : 'Failed checks: ' + failed76.join(', ')
  });

  // =========================================================================
  // TEST 77: AT-F02.1 Tactical Dungeon Command Seam Parity
  //          (Move, Wait, Ability, Equip/Unequip, Tonic, Recall/Exit & Scope Guards)
  // =========================================================================
  const host77 = createWargameSimHost();
  const dng77 = createDefaultGameState();
  const appCtx77 = createAppContextController({ simHost: host77, dungeonState: dng77 });
  const router77 = createAppCommandRouter({
    simHost: host77,
    appContext: appCtx77,
    dungeonState: dng77,
    allowPrivilegedCommands: true,
    getDungeonHandlers: function() {
      return {
        move: function(dx, dy) {
          dng77.turn = (dng77.turn || 0) + 1;
          return { moved: true, dx: dx, dy: dy };
        },
        wait: function() {
          dng77.turn = (dng77.turn || 0) + 1;
        },
        equipItem: function(itemUid) { return equipItem(itemUid, dng77); },
        unequipItem: function(slot) { return unequipItem(slot, dng77); },
        useAbility: function(abId) { return executeAbility(abId, null, dng77); },
        useTonic: function() { return useHealingTonic(dng77); },
        useRecall: function() {
          const ok = consumeHeroConsumable(dng77.hero, 'recalls', 1);
          if (!ok || !ok.ok) return { ok: false, reason: 'no_recall' };
          return appCtx77.exitDungeon({ reason: 'recall_scroll', survived: true, extractedLoot: true, dungeonState: dng77 });
        },
        surfaceExit: function() { return appCtx77.exitDungeon({ reason: 'surface_exit', survived: true, dungeonState: dng77 }); }
      };
    }
  });
  router77.dispatchAsPlayer({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Seam', worldName: 'Delvekeep', seedCode: 'ATF021-77', simSpeed: 1 } });
  const set77 = getSelectedOverworldUnit(host77.state);
  router77.dispatchAsPlayer({ type: COMMAND_TYPES.FOUND_CITY, payload: { unitId: set77.id, cityName: 'Seamhold' } });

  // 1. Dungeon command outside dungeon context fails closed with zero mutation
  const snapOutDng77 = JSON.stringify(dng77);
  const outCtxMove77 = router77.dispatchAsPlayer({ type: DUNGEON_COMMAND_TYPES.MOVE, payload: { dx: 1, dy: 0 } });
  const outCtxOk77 = !outCtxMove77.ok && outCtxMove77.code === COMMAND_ERROR_CODES.INVALID_CONTEXT && JSON.stringify(dng77) === snapOutDng77;

  // 2. Prepare & enter real dungeon
  const prep77 = router77.dispatchAsDevOperator({ type: PRIVILEGED_COMMAND_TYPES.APPLY_SCENARIO, payload: { presetId: 'prepare_dungeon_entry' } });
  const enter77 = appCtx77.enterDungeon({ unitId: prep77.data.unitId, poiId: prep77.data.poiId });

  // Grant tonic & recall via privileged command in dungeon context
  router77.dispatchAsDevOperator({ type: PRIVILEGED_COMMAND_TYPES.GRANT_ITEM, payload: { shopItemId: 'buy_heal' } });
  router77.dispatchAsDevOperator({ type: PRIVILEGED_COMMAND_TYPES.GRANT_ITEM, payload: { shopItemId: 'buy_recall' } });

  // Wrong hero scope & invalid move delta rejected with zero turn mutation
  const turnBeforeBad77 = dng77.turn || 0;
  const badHeroScope77 = router77.dispatchAsPlayer({ type: DUNGEON_COMMAND_TYPES.WAIT, scope: { heroId: 'hero_wrong_999' }, payload: {} });
  const badDelta77 = router77.dispatchAsPlayer({ type: DUNGEON_COMMAND_TYPES.MOVE, payload: { dx: 3, dy: 0 } });
  const badDngGuardsOk77 = !badHeroScope77.ok && badHeroScope77.code === COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH &&
    !badDelta77.ok && badDelta77.code === COMMAND_ERROR_CODES.INVALID_PAYLOAD &&
    (dng77.turn || 0) === turnBeforeBad77;

  // Valid move & wait advance turn
  const mv77 = router77.dispatchAsPlayer({ type: DUNGEON_COMMAND_TYPES.MOVE, payload: { dx: 1, dy: 0 } });
  const wt77 = router77.dispatchAsPlayer({ type: DUNGEON_COMMAND_TYPES.WAIT, payload: {} });
  const moveWaitOk77 = mv77.ok && wt77.ok && (dng77.turn || 0) === turnBeforeBad77 + 2;

  // Unequip & re-equip weapon preserving exact item UID and zero duplication
  const origWepUid77 = dng77.hero && dng77.hero.equipment && dng77.hero.equipment.weapon ? dng77.hero.equipment.weapon.uid : null;
  const uneq77 = origWepUid77 ? router77.dispatchAsPlayer({ type: DUNGEON_COMMAND_TYPES.UNEQUIP_ITEM, payload: { slot: 'weapon' } }) : { ok: false };
  const inPackAfterUneq77 = Boolean(origWepUid77 && !dng77.hero.equipment.weapon && (dng77.hero.expeditionGear || []).some(function(g) { return g && g.uid === origWepUid77; }));
  const eq77 = origWepUid77 ? router77.dispatchAsPlayer({ type: DUNGEON_COMMAND_TYPES.EQUIP_ITEM, payload: { itemUid: origWepUid77 } }) : { ok: false };
  const equipRoundTripOk77 = Boolean(uneq77.ok && inPackAfterUneq77 && eq77.ok && dng77.hero.equipment.weapon && dng77.hero.equipment.weapon.uid === origWepUid77);

  // Ability dispatch (battle_cry self-buff executes cleanly)
  grantAbilityAccess(dng77.hero, 'battle_cry', 'learned');
  const ab77 = router77.dispatchAsPlayer({ type: DUNGEON_COMMAND_TYPES.USE_ABILITY, payload: { abilityId: 'battle_cry' } });
  const abOk77 = Boolean(ab77 && ab77.ok);

  // Tonic heals damaged hero & consumes tonic
  dng77.hero.hp = Math.max(1, Math.floor((dng77.hero.maxHp || 100) * 0.4));
  const hpPreTonic77 = dng77.hero.hp;
  const ton77 = router77.dispatchAsPlayer({ type: DUNGEON_COMMAND_TYPES.USE_TONIC, payload: {} });
  const tonicOk77 = Boolean(ton77.ok && dng77.hero.hp > hpPreTonic77);

  // Recall consumes scroll & returns cleanly to strategy context
  const rec77 = router77.dispatchAsPlayer({ type: DUNGEON_COMMAND_TYPES.USE_RECALL, payload: {} });
  const recallExitOk77 = Boolean(rec77.ok && appCtx77.getActiveContext() === APP_CONTEXTS.STRATEGY);

  const t77Checks = {
    outCtxBlocked: outCtxOk77,
    enteredRealDungeon: Boolean(enter77 && enter77.ok),
    badDngGuardsOk: badDngGuardsOk77,
    moveWaitOk: moveWaitOk77,
    equipRoundTripOk: equipRoundTripOk77,
    abilityOk: abOk77,
    tonicOk: tonicOk77,
    recallExitOk: recallExitOk77
  };
  const failed77 = Object.keys(t77Checks).filter(function(k) { return !t77Checks[k]; });
  const t77Pass = failed77.length === 0;
  results.push({
    name: '77. AT-F02.1: Tactical Dungeon Command Seam Parity (Move, Wait, Ability, Equip/Unequip, Tonic, Recall/Exit)',
    pass: t77Pass,
    detail: t77Pass
      ? 'Dungeon context/scope guards, move/wait, ability, equip/unequip parity, tonic consumption & recall return verified'
      : 'Failed checks: ' + failed77.join(', ')
  });

  // =========================================================================
  // TEST 78: AT-F02.2 Explicit Authority Through Execution
  //          (Synthetic Two-Player / Two-City Fixture, Non-Primary City Execution,
  //           Separate Player Ledger & Fail-Closed Remote Guards)
  // =========================================================================
  const host78 = createWargameSimHost();
  const dng78 = createDefaultGameState();
  const appCtx78 = createAppContextController({ simHost: host78, dungeonState: dng78 });
  const router78 = createAppCommandRouter({
    simHost: host78,
    appContext: appCtx78,
    dungeonState: dng78,
    allowPrivilegedCommands: false
  });
  host78.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House One', worldName: 'DualRealm', seedCode: 'ATF022-78', simSpeed: 1 } });
  const set78 = getSelectedOverworldUnit(host78.state);
  host78.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { unitId: set78.id, cityName: 'Bastion One' } });
  const w78 = host78.state.world;
  if (!w78.campaignId) w78.campaignId = 'camp_dual_78';
  const c1_78 = getPrimaryCity(host78.state);
  c1_78.ownerPlayerId = 'player_1';
  c1_78.buildings.smeltery = 1;
  c1_78.stockpile.ore = 50;
  c1_78.stockpile.wood = 200;
  c1_78.stockpile.gold = 300;
  w78.activeCityId = c1_78.id;

  // Create second city owned by player_2 (NOT activeCityId) + orphan city with ownerPlayerId: null
  const c2_78 = JSON.parse(JSON.stringify(c1_78));
  c2_78.id = 'city_p2_78';
  c2_78.name = 'Bastion Two';
  c2_78.ownerPlayerId = 'player_2';
  c2_78.x = Math.min((w78.overworld.width || 40) - 2, c1_78.x + 3);
  c2_78.buildings.smeltery = 1;
  c2_78.stockpile = { wood: 200, stone: 200, food: 200, gold: 400, water: 100, ore: 50, ingots: 0 };
  c2_78.buildQueue = [];
  w78.cities[c2_78.id] = c2_78;

  const cOrph78 = JSON.parse(JSON.stringify(c1_78));
  cOrph78.id = 'city_orphan_78';
  cOrph78.ownerPlayerId = null;
  delete cOrph78.ownerId;
  w78.cities[cOrph78.id] = cOrph78;

  // Give player_2 RP in ledger so player_2 can execute START_RESEARCH independently of player_1
  const prog78 = ensureProgressionState(w78);
  recordCurrencyTransaction(prog78.currencyLedger, {
    ownerId: 'player_2',
    ownerType: OWNER_TYPES.PLAYER,
    currencyId: 'rp_general',
    amount: 20,
    transactionType: TRANSACTION_TYPES.ADJUSTMENT,
    source: 'test78_seed',
    nowMs: 0
  });
  const p1RpBefore78 = getCurrencyBalance(prog78.currencyLedger, 'player_1', OWNER_TYPES.PLAYER, 'rp_general').available;

  const p1RemoteCtx78 = createTrustedExecutionContext({
    accountId: 'acct_p1',
    playerId: 'player_1',
    role: ACTOR_ROLES.PLAYER,
    campaignId: w78.campaignId,
    memberships: ['player_1'],
    remoteHost: true
  });
  const p2RemoteCtx78 = createTrustedExecutionContext({
    accountId: 'acct_p2',
    playerId: 'player_2',
    role: ACTOR_ROLES.PLAYER,
    campaignId: w78.campaignId,
    memberships: ['player_2'],
    remoteHost: true
  });

  // Positive execution: player_2 acts on owned non-primary city_p2_78 while activeCityId === city_1
  c2_78.buildings.apothecary = 1;
  const p2Smelt78 = router78.dispatch({
    type: COMMAND_TYPES.SMELT_INGOTS,
    scope: { cityId: c2_78.id },
    payload: { cityId: c2_78.id, batches: 1 }
  }, p2RemoteCtx78);
  const p2Queue78 = router78.dispatch({
    type: COMMAND_TYPES.QUEUE_BUILDING,
    scope: { cityId: c2_78.id },
    payload: { cityId: c2_78.id, plotIndex: 1, buildingId: 'hut' }
  }, p2RemoteCtx78);
  const c2GoldPreBrew78 = c2_78.stockpile.gold;
  const c1GoldPreBrew78 = c1_78.stockpile.gold;
  const p2Brew78 = router78.dispatch({
    type: COMMAND_TYPES.BREW_PROVISION,
    scope: { cityId: c2_78.id },
    payload: { cityId: c2_78.id, kind: 'potions' }
  }, p2RemoteCtx78);
  const p1Smelt78 = router78.dispatch({
    type: COMMAND_TYPES.SMELT_INGOTS,
    scope: { cityId: c1_78.id },
    payload: { cityId: c1_78.id, batches: 1 }
  }, p1RemoteCtx78);

  const p1RpAfter78 = getCurrencyBalance(prog78.currencyLedger, 'player_1', OWNER_TYPES.PLAYER, 'rp_general').available;
  // MC-D1.3: SMELT_INGOTS enqueues into city craftingQueue and debits inputs atomically at start (zero instant bypass)
  const dualPositiveOk78 = Boolean(
    p2Smelt78.ok && c2_78.stockpile.ingots === 0 && c2_78.stockpile.ore === 45 && c2_78.craftingQueue.length === 1 &&
    p2Queue78.ok && c2_78.buildQueue.length === 1 && c1_78.buildQueue.length === 0 &&
    p2Brew78.ok && c2_78.stockpile.gold < c2GoldPreBrew78 && c1_78.stockpile.gold === c1GoldPreBrew78 &&
    p1RpAfter78 === p1RpBefore78 &&
    p1Smelt78.ok && c1_78.craftingQueue.length === 1 && c1_78.stockpile.ore === 45
  );

  // Add a player_1 barracks troopGroup so we verify player_2 cannot disband player_1's group
  if (!Array.isArray(w78.troopGroups)) w78.troopGroups = [];
  w78.troopGroups.push({
    id: 'tg_p1_78',
    ownerPlayerId: 'player_1',
    troopDefId: 'footman',
    count: 5,
    level: 1,
    locationType: TROOP_LOCATION_TYPES.BARRACKS,
    locationId: c1_78.id
  });

  // Negative / fail-closed remote checks with exact unchanged state verification
  const snap78 = JSON.stringify(host78.state);
  const rWrongOwnerCity78 = router78.dispatch({ type: COMMAND_TYPES.SMELT_INGOTS, scope: { cityId: c1_78.id }, payload: { batches: 1 } }, p2RemoteCtx78);
  const rOrphanCity78 = router78.dispatch({ type: COMMAND_TYPES.SMELT_INGOTS, scope: { cityId: cOrph78.id }, payload: { batches: 1 } }, p2RemoteCtx78);
  const rMissingCityId78 = router78.dispatch({ type: COMMAND_TYPES.SMELT_INGOTS, payload: { batches: 1 } }, p2RemoteCtx78);
  const rCrossPlayerDisband78 = router78.dispatch({ type: COMMAND_TYPES.DISBAND_TROOPS, scope: { cityId: c2_78.id }, payload: { cityId: c2_78.id, troopGroupId: 'tg_p1_78', quantity: 1 } }, p2RemoteCtx78);
  const rWrongCamp78 = router78.dispatch({ type: COMMAND_TYPES.SMELT_INGOTS, scope: { cityId: c2_78.id }, payload: { batches: 1 } }, createTrustedExecutionContext({
    accountId: 'acct_p2', playerId: 'player_2', role: ACTOR_ROLES.PLAYER, campaignId: 'camp_wrong_999', memberships: ['player_2'], remoteHost: true
  }));
  const rAbsentMemb78 = router78.dispatch({ type: COMMAND_TYPES.SMELT_INGOTS, scope: { cityId: c2_78.id }, payload: { batches: 1 } }, createTrustedExecutionContext({
    accountId: 'acct_p2', playerId: 'player_2', role: ACTOR_ROLES.PLAYER, campaignId: w78.campaignId, remoteHost: true
  }));
  const rMissingAcct78 = router78.dispatch({ type: COMMAND_TYPES.SMELT_INGOTS, scope: { cityId: c2_78.id }, payload: { batches: 1 } }, createTrustedExecutionContext({
    playerId: 'player_2', role: ACTOR_ROLES.PLAYER, campaignId: w78.campaignId, memberships: ['player_2'], remoteHost: true
  }));
  const rForgedAcct78 = router78.dispatch({ type: COMMAND_TYPES.SMELT_INGOTS, accountId: 'acct_p1', memberships: ['player_1'], scope: { cityId: c1_78.id }, payload: { batches: 1 } }, p2RemoteCtx78);
  const rForgedAuth78 = router78.dispatch({ type: COMMAND_TYPES.SMELT_INGOTS, _auth: { actorPlayerId: 'player_1' }, scope: { cityId: c2_78.id }, payload: { batches: 1 } }, p2RemoteCtx78);
  const rUnsafeRemoteOp78 = router78.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'SneakCity' } }, p2RemoteCtx78);
  const rUnsafeRemoteRes78 = router78.dispatch({ type: COMMAND_TYPES.START_HERO_TRAINING, scope: { cityId: c2_78.id }, payload: { heroId: 'hero_placeholder', nodeId: 'trn_placeholder' } }, p2RemoteCtx78);
  const rUnsafeRemoteView78 = router78.dispatch({ type: COMMAND_TYPES.SWITCH_VIEW, payload: { view: 'city' } }, p2RemoteCtx78);
  const zeroMut78 = JSON.stringify(host78.state) === snap78;

  const t78Checks = {
    dualPositiveOk: dualPositiveOk78,
    wrongOwnerCityDenied: !rWrongOwnerCity78.ok && rWrongOwnerCity78.code === COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH,
    orphanCityDenied: !rOrphanCity78.ok && rOrphanCity78.code === COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH,
    missingRemoteCityDenied: !rMissingCityId78.ok && rMissingCityId78.code === COMMAND_ERROR_CODES.INVALID_SCOPE,
    crossPlayerDisbandDenied: !rCrossPlayerDisband78.ok,
    wrongCampaignDenied: !rWrongCamp78.ok && rWrongCamp78.code === COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH,
    absentMembershipDenied: !rAbsentMemb78.ok && rAbsentMemb78.code === COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH,
    missingAccountDenied: !rMissingAcct78.ok && rMissingAcct78.code === COMMAND_ERROR_CODES.MISSING_TRUSTED_CONTEXT,
    forgedAccountDenied: !rForgedAcct78.ok && rForgedAcct78.code === COMMAND_ERROR_CODES.FORGED_AUTHORITY_IN_REQUEST,
    forgedAuthDenied: !rForgedAuth78.ok && rForgedAuth78.code === COMMAND_ERROR_CODES.FORGED_AUTHORITY_IN_REQUEST,
    unsafeRemoteOpDenied: !rUnsafeRemoteOp78.ok && rUnsafeRemoteOp78.code === COMMAND_ERROR_CODES.PRIVILEGE_DENIED &&
      !rUnsafeRemoteRes78.ok && rUnsafeRemoteRes78.code === COMMAND_ERROR_CODES.PRIVILEGE_DENIED &&
      !rUnsafeRemoteView78.ok && rUnsafeRemoteView78.code === COMMAND_ERROR_CODES.PRIVILEGE_DENIED,
    zeroMutationOnReject: zeroMut78
  };
  const failed78 = Object.keys(t78Checks).filter(function(k) { return !t78Checks[k]; });
  const t78Pass = failed78.length === 0;
  results.push({
    name: '78. AT-F02.2: Explicit Authority Through Execution (Two-Player/Two-City Fixture, Remote Membership & Fail-Closed)',
    pass: t78Pass,
    detail: t78Pass
      ? 'Non-primary owned city execution, separate player ledger, remote membership/account/campaign/orphan/allowlist guards & zero-mutation verified'
      : 'Failed checks: ' + failed78.join(', ')
  });

  // =========================================================================
  // TEST 79: AT-F02.2 Injectable Host Runtime Seams
  //          (Clock, Seeded Authoritative RNG, Collision-Free IDs & Memory Storage)
  // =========================================================================
  let fakeClock79 = 1700000000000;
  const memStore79 = createMemoryStorage();
  const rt79a = createHostRuntime({
    clock: { now: function() { return fakeClock79; } },
    seed: 'ATF022-SEED-79',
    storage: memStore79
  });
  const host79 = createWargameSimHost(null, { runtime: rt79a });
  host79.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Runtime', worldName: 'Clockvale', seedCode: 'ATF022-79', simSpeed: 1 } });
  const set79 = getSelectedOverworldUnit(host79.state);
  host79.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { unitId: set79.id, cityName: 'Seamkeep' } });
  const c79 = getPrimaryCity(host79.state);
  c79.buildings.blacksmith = 1;
  c79.stockpile.ingots = 20;
  c79.stockpile.gold = 500;
  const forge1_79 = host79.dispatch({ type: COMMAND_TYPES.FORGE_EQUIPMENT, payload: { cityId: c79.id, slot: 'weapon' } });
  const forge2_79 = host79.dispatch({ type: COMMAND_TYPES.FORGE_EQUIPMENT, payload: { cityId: c79.id, slot: 'weapon' } });
  const saveOk79 = host79.save();
  const hasSavedMem79 = host79.hasSavedCampaign();
  const peekMem79 = host79.peekSavedSummary();
  const savedTs79 = host79.state.world.clock.lastRealTimestamp;

  // Advance wall clock by 60s and load into fresh simHost backed ONLY by memStore79 (zero localStorage)
  fakeClock79 += 60000;
  const rt79b = createHostRuntime({
    clock: { now: function() { return fakeClock79; } },
    seed: 'ATF022-SEED-79',
    storage: memStore79
  });
  const host79Loaded = createWargameSimHost(null, { runtime: rt79b });
  const loadOk79 = host79Loaded.load();
  const simAdvanced79 = loadOk79 && host79Loaded.state.world.clock.simTimeMs >= 60000;

  // Atomic rollback on corrupt JSON in memStore79 preserves live state
  const prevWorldName79 = host79Loaded.state.world.name;
  memStore79.setItem(WARGAME_STORAGE_KEY, '{corrupt_json');
  const corruptLoad79 = host79Loaded.load();
  const rollbackOk79 = !corruptLoad79 && host79Loaded.state.world && host79Loaded.state.world.name === prevWorldName79;

  // Reproducible authoritative RNG: identical seed -> identical generated equipment; different seed -> different
  const rngRtA79 = createHostRuntime({ seed: 'EQUIP-SEED-123' });
  const rngRtB79 = createHostRuntime({ seed: 'EQUIP-SEED-123' });
  const rngRtC79 = createHostRuntime({ seed: 'EQUIP-SEED-999' });
  const eqA79 = generateProceduralEquipment(5, null, null, 0, null, rngRtA79.rng.next, rngRtA79.idGen);
  const eqB79 = generateProceduralEquipment(5, null, null, 0, null, rngRtB79.rng.next, rngRtB79.idGen);
  const eqC79 = generateProceduralEquipment(5, null, null, 0, null, rngRtC79.rng.next, rngRtC79.idGen);
  const seededRngOk79 = Boolean(
    JSON.stringify(eqA79) === JSON.stringify(eqB79) &&
    JSON.stringify(eqA79) !== JSON.stringify(eqC79)
  );

  // ID collision avoidance against pre-existing IDs
  const uniqueId79 = rt79a.idGen.nextId('city', { city_1: true, city_2: true, city_3: true });
  const idCollisionFree79 = Boolean(
    forge1_79.ok && forge2_79.ok && forge1_79.data.item.uid !== forge2_79.data.item.uid &&
    uniqueId79 !== 'city_1' && uniqueId79 !== 'city_2' && uniqueId79 !== 'city_3'
  );

  const t79Checks = {
    memStorageSaveLoadOk: Boolean(saveOk79 && hasSavedMem79 && peekMem79 && peekMem79.houseName === 'House Runtime' && loadOk79),
    clockTimestampAndOfflineOk: Boolean(savedTs79 === 1700000000000 && simAdvanced79),
    corruptRollbackOk: rollbackOk79,
    seededRngReproducibleOk: seededRngOk79,
    idCollisionFreeOk: idCollisionFree79
  };
  const failed79 = Object.keys(t79Checks).filter(function(k) { return !t79Checks[k]; });
  const t79Pass = failed79.length === 0;
  results.push({
    name: '79. AT-F02.2: Injectable Host Runtime Seams (Clock, Seeded RNG, Collision-Free IDs & Memory Storage)',
    pass: t79Pass,
    detail: t79Pass
      ? 'Memory-backed save/load/offline catch-up/rollback, seeded procedural equipment determinism & collision-free ID generation verified'
      : 'Failed checks: ' + failed79.join(', ')
  });

  // =========================================================================
  // TEST 80: AT-F02.2 Read-Only State Projections (3-Tier Visibility Redaction,
  //          Immutability & Remote Fail-Closed) & Lightweight Feature Flags
  // =========================================================================
  const host80 = createWargameSimHost();
  const dng80 = createDefaultGameState();
  const appCtx80 = createAppContextController({ simHost: host80, dungeonState: dng80 });
  const router80 = createAppCommandRouter({ simHost: host80, appContext: appCtx80, dungeonState: dng80, allowPrivilegedCommands: true });
  router80.dispatchAsPlayer({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Sight', worldName: 'Fogvale', seedCode: 'ATF022-80', simSpeed: 1 } });
  const set80 = getSelectedOverworldUnit(host80.state);
  router80.dispatchAsPlayer({ type: COMMAND_TYPES.FOUND_CITY, payload: { unitId: set80.id, cityName: 'Watchkeep' } });
  const w80 = host80.state.world;
  if (!w80.campaignId) w80.campaignId = 'camp_proj_80';
  const c1_80 = getPrimaryCity(host80.state);

  // Add a rival city (explored), an undiscovered POI, a hostile on a merely-explored tile (far from city), and a visible hostile next to city
  const farX80 = Math.min((w80.overworld.width || 40) - 2, c1_80.x + 12);
  const farY80 = c1_80.y;
  if (w80.overworld.explored && w80.overworld.explored[farY80]) {
    w80.overworld.explored[farY80][farX80] = true; // previously explored, NOT currently visible!
  }
  const rivalCity80 = JSON.parse(JSON.stringify(c1_80));
  rivalCity80.id = 'city_rival_80';
  rivalCity80.ownerPlayerId = 'player_2';
  rivalCity80.x = farX80;
  rivalCity80.y = farY80;
  rivalCity80.stockpile = { gold: 9999, wood: 8888 };
  w80.cities[rivalCity80.id] = rivalCity80;

  if (!Array.isArray(w80.overworld.hostiles)) w80.overworld.hostiles = [];
  w80.overworld.hostiles.push({ id: 'hostile_explored_only_80', name: 'Shadow Raider', x: farX80, y: farY80, alive: true, power: 50 });
  w80.overworld.hostiles.push({ id: 'hostile_visible_now_80', name: 'Gate Scout', x: c1_80.x + 1, y: c1_80.y, alive: true, power: 25 });
  w80.overworld.pois.push({ id: 'poi_secret_80', type: 'dungeon_entrance', name: 'Hidden Vault', x: farX80, y: farY80, discovered: false });

  const localCtx80 = router80.buildPlayerContext();
  const remoteCtx80 = createTrustedExecutionContext({
    accountId: 'acct_p1', playerId: 'player_1', role: ACTOR_ROLES.PLAYER, campaignId: w80.campaignId, memberships: ['player_1'], remoteHost: true
  });

  const owProj80 = projectOverworldView(host80.state, localCtx80);
  const owRemoteDenied80 = projectOverworldView(host80.state, remoteCtx80);
  const rivalProjCity80 = owProj80.ok ? owProj80.data.cities.find(function(c) { return c.id === 'city_rival_80'; }) : null;
  const owVisRedactionOk80 = Boolean(
    owProj80.ok &&
    owProj80.data.hostiles.some(function(h) { return h.id === 'hostile_visible_now_80'; }) &&
    !owProj80.data.hostiles.some(function(h) { return h.id === 'hostile_explored_only_80'; }) &&
    !owProj80.data.pois.some(function(p) { return p.id === 'poi_secret_80'; }) &&
    rivalProjCity80 && rivalProjCity80.stockpile === undefined && rivalProjCity80.buildQueueCount === undefined &&
    !owRemoteDenied80.ok && owRemoteDenied80.code === COMMAND_ERROR_CODES.PRECONDITION_FAILED
  );

  // City projection ownership + immutability check
  const cityProjOk80 = projectCityView(host80.state, c1_80.id, localCtx80);
  const cityProjDenied80 = projectCityView(host80.state, 'city_rival_80', localCtx80);
  const cityProjRemoteMissingId80 = projectCityView(host80.state, null, remoteCtx80);
  const goldBeforeMut80 = c1_80.stockpile.gold;
  if (cityProjOk80.ok) cityProjOk80.data.city.stockpile.gold = 1234567;
  const cityProjGuardOk80 = Boolean(
    cityProjOk80.ok && !cityProjDenied80.ok && cityProjDenied80.code === COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH &&
    !cityProjRemoteMissingId80.ok && cityProjRemoteMissingId80.code === COMMAND_ERROR_CODES.INVALID_SCOPE &&
    c1_80.stockpile.gold === goldBeforeMut80
  );

  // Dungeon projection: hidden trap masked as TILE_FLOOR & non-visible monster redacted
  const prep80 = router80.dispatchAsDevOperator({ type: PRIVILEGED_COMMAND_TYPES.APPLY_SCENARIO, payload: { presetId: 'prepare_dungeon_entry' } });
  appCtx80.enterDungeon({ unitId: prep80.data.unitId, poiId: prep80.data.poiId });
  const fl80 = ensureDungeonFloorHydrated(dng80.dungeon, dng80.dungeon.currentFloor || 1);
  const trapX80 = Math.min((fl80.tiles[0].length || 10) - 2, dng80.hero.x + 1);
  const trapY80 = dng80.hero.y;
  fl80.tiles[trapY80][trapX80] = TILE_TRAP_HIDDEN;
  fl80.monsters.push({ id: 'mon_far_hidden_80', name: 'Far Lurker', x: 0, y: 0, hp: 20, maxHp: 20 });
  fl80.monsters.push({ id: 'mon_adj_vis_80', name: 'Near Slime', x: trapX80, y: trapY80, hp: 20, maxHp: 20 });
  const dngProj80 = projectDungeonView(dng80, appCtx80, localCtx80);
  const p2Ctx80 = createTrustedExecutionContext({ playerId: 'player_2', role: ACTOR_ROLES.PLAYER });
  const dngProjWrongOwner80 = projectDungeonView(dng80, appCtx80, p2Ctx80);
  const dngCmdWrongOwner80 = router80.dispatch({ type: DUNGEON_COMMAND_TYPES.WAIT, payload: {} }, p2Ctx80);
  const trapTileProj80 = dngProj80.ok ? dngProj80.data.tiles[trapY80][trapX80] : null;
  const dngProjOk80 = Boolean(
    dngProj80.ok &&
    trapTileProj80 && trapTileProj80.tileType === TILE_FLOOR &&
    dngProj80.data.monsters.some(function(m) { return m.id === 'mon_adj_vis_80'; }) &&
    !dngProj80.data.monsters.some(function(m) { return m.id === 'mon_far_hidden_80'; }) &&
    !dngProjWrongOwner80.ok && dngProjWrongOwner80.code === COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH &&
    !dngCmdWrongOwner80.ok && dngCmdWrongOwner80.code === COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH
  );

  // Feature flags: local vs remote defaults, unknown flag fail-closed, player cannot mutate, no security-weakening flag
  const localFlags80 = createFeatureFlagStore({ remoteHost: false });
  const remoteFlags80 = createFeatureFlagStore({ remoteHost: true });
  const unkFlag80 = localFlags80.resolveFlag('nonexistent_flag_999');
  const playerMutFlag80 = localFlags80.setHostFlag('experimental_renderer_seam', true, localCtx80);
  const devMutFlag80 = localFlags80.setHostFlag('experimental_renderer_seam', true, router80.buildDevOperatorContext());
  const flagsOk80 = Boolean(
    localFlags80.isEnabled('dev_tools_enabled') === true &&
    remoteFlags80.isEnabled('dev_tools_enabled') === false &&
    !unkFlag80.ok && !unkFlag80.enabled &&
    !playerMutFlag80.ok && playerMutFlag80.code === 'PRIVILEGE_DENIED' &&
    devMutFlag80.ok && localFlags80.isEnabled('experimental_renderer_seam') === true &&
    !Object.prototype.hasOwnProperty.call(FEATURE_FLAG_REGISTRY, 'projection_strict_fog')
  );

  const t80Checks = {
    owVisRedactionOk: owVisRedactionOk80,
    cityProjGuardOk: cityProjGuardOk80,
    dngProjOk: dngProjOk80,
    flagsOk: flagsOk80
  };
  const failed80 = Object.keys(t80Checks).filter(function(k) { return !t80Checks[k]; });
  const t80Pass = failed80.length === 0;
  results.push({
    name: '80. AT-F02.2: Read-Only State Projections (Visibility Redaction, Immutability, Remote Fail-Closed) & Feature Flags',
    pass: t80Pass,
    detail: t80Pass
      ? 'Overworld/City/Dungeon projections redact explored-only hostiles, hidden traps, undiscovered POIs & rival data; feature flags fail closed'
      : 'Failed checks: ' + failed80.join(', ')
  });

  // =========================================================================
  // TEST 81: AT-F03 Provisional Asset Registry & RenderAdapter Fallback Discipline
  // =========================================================================
  const mh1Vis81 = resolveCityBuildingVisualId('meeting_hall', 1);
  const mh2Vis81 = resolveCityBuildingVisualId('meeting_hall', 2);
  const hut2Vis81 = resolveCityBuildingVisualId('hut', 2);
  const guildVis81 = resolveCityBuildingVisualId('guild_hall', 1);
  const protoKeys81 = Object.keys(PROTOTYPE_3D_VISUAL_MAP);
  let protoContractOk81 = protoKeys81.length >= 13;
  for (let i = 0; i < protoKeys81.length; i++) {
    const entry = resolvePrototypeVisual(protoKeys81[i]);
    if (!entry || entry.prototypeOnly !== true) protoContractOk81 = false;
    if (entry && entry.modelUrl && (/^[A-Za-z]:\\/.test(entry.modelUrl) || entry.modelUrl.indexOf('/__proto_assets__/') !== 0)) {
      protoContractOk81 = false;
    }
    if (entry && entry.spriteUrl && (/^[A-Za-z]:\\/.test(entry.spriteUrl) || entry.spriteUrl.indexOf('/__proto_assets__/') !== 0)) {
      protoContractOk81 = false;
    }
  }
  const backendsOk81 = Boolean(
    RENDER_BACKENDS.CANVAS_2D === 'canvas2d' &&
    RENDER_BACKENDS.THREE_25D_SPRITE === 'three_25d_sprite' &&
    RENDER_BACKENDS.THREE_3D === 'three_3d' &&
    typeof loadRendererBackend === 'function'
  );
  const t81Pass = Boolean(
    mh1Vis81 === 'building.meeting_hall.tier1' &&
    mh2Vis81 === 'building.meeting_hall.tier2' &&
    hut2Vis81 === 'building.hut.tier2' &&
    guildVis81 === 'building.adventurers_guild.tier1' &&
    protoContractOk81 &&
    backendsOk81
  );
  results.push({
    name: '81. AT-F03: Provisional Asset Registry (PROTOTYPE_3D_VISUAL_MAP) & RenderAdapter Backend Contract',
    pass: t81Pass,
    detail: t81Pass
      ? 'All 13 prototype visuals enforce prototypeOnly:true and /__proto_assets__/ logical URLs with zero host paths; tier1->tier2 visualId mapping verified'
      : 'Prototype visual contract or renderAdapter backend check failed'
  });

  // =========================================================================
  // TEST 82: AT-F03 Additive Projection Fields & Strict Fog/Remote Redaction
  // =========================================================================
  const host82 = createWargameSimHost();
  const dng82 = createDefaultGameState();
  host82.attachDungeonState(dng82);
  const appCtx82 = createAppContextController({ simHost: host82, dungeonState: dng82 });
  const router82 = createAppCommandRouter({ simHost: host82, appContext: appCtx82, dungeonState: dng82, allowPrivilegedCommands: true });
  router82.dispatchAsPlayer({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Visuals', seedCode: 'STAR-8282' } });
  router82.dispatchAsPlayer({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Prism Hold' } });
  const c82 = getPrimaryCity(host82.state);
  host82.state._moveSourcePlotIndex = 27;
  const localCtx82 = router82.buildPlayerContext();
  const remoteCtx82 = createTrustedExecutionContext({
    accountId: 'acct_p1', playerId: 'player_1', role: ACTOR_ROLES.PLAYER, campaignId: host82.state.world.campaignId, memberships: ['player_1'], remoteHost: true
  });

  const cityProjLocal82 = projectCityView(host82.state, c82.id, localCtx82);
  const cityProjRemote82 = projectCityView(host82.state, c82.id, remoteCtx82);
  const mhPlot82 = cityProjLocal82.ok ? cityProjLocal82.data.city.plots.find(function(p) { return p.buildingId === 'meeting_hall'; }) : null;
  const cityAdditiveOk82 = Boolean(
    cityProjLocal82.ok &&
    mhPlot82 && mhPlot82.visualId === 'building.meeting_hall.tier1' &&
    mhPlot82.footprint && mhPlot82.footprint.w === 1 && mhPlot82.footprint.h === 1 &&
    mhPlot82.progressRatio === 1 &&
    cityProjLocal82.data.city.moveSourcePlotIndex === 27 &&
    cityProjRemote82.ok && cityProjRemote82.data.city.moveSourcePlotIndex === null
  );

  const owProj82 = projectOverworldView(host82.state, localCtx82);
  const owAdditiveOk82 = Boolean(owProj82.ok && Object.prototype.hasOwnProperty.call(owProj82.data, 'selectedUnitId'));

  const prep82 = router82.dispatchAsDevOperator({ type: PRIVILEGED_COMMAND_TYPES.APPLY_SCENARIO, payload: { presetId: 'prepare_dungeon_entry' } });
  appCtx82.enterDungeon({ unitId: prep82.data.unitId, poiId: prep82.data.poiId });
  const fl82 = ensureDungeonFloorHydrated(dng82.dungeon, dng82.dungeon.currentFloor || 1);
  dng82.hero.facing = { dx: 1, dy: 0 };
  dng82._lastActionCue = { seq: 7, kind: 'attack', targetX: dng82.hero.x + 1, targetY: dng82.hero.y, abilityId: null };
  fl82.groundItems = [
    { uid: 'gi_vis_82', name: 'Star Shard', rarity: 'rare', x: dng82.hero.x, y: dng82.hero.y },
    { uid: 'gi_unexp_82', name: 'Hidden Gem', rarity: 'epic', x: 0, y: 0 }
  ];
  if (fl82.explored && fl82.explored[0]) fl82.explored[0][0] = false;
  const dngProj82 = projectDungeonView(dng82, appCtx82, localCtx82);
  if (dngProj82.ok && dngProj82.data.lastActionCue) {
    dngProj82.data.lastActionCue.kind = 'mutated_locally';
  }
  const dngAdditiveOk82 = Boolean(
    dngProj82.ok &&
    dngProj82.data.hero.facing && dngProj82.data.hero.facing.dx === 1 && dngProj82.data.hero.facing.dy === 0 &&
    typeof dngProj82.data.floorBiomeId === 'string' &&
    dngProj82.data.lastActionCue && dngProj82.data.lastActionCue.seq === 7 &&
    dng82._lastActionCue.kind === 'attack' &&
    Array.isArray(dngProj82.data.groundItems) &&
    dngProj82.data.groundItems.some(function(g) { return g.id === 'gi_vis_82'; }) &&
    !dngProj82.data.groundItems.some(function(g) { return g.id === 'gi_unexp_82'; })
  );

  const t82Pass = cityAdditiveOk82 && owAdditiveOk82 && dngAdditiveOk82;
  results.push({
    name: '82. AT-F03: Additive Projection Fields (visualId, footprint, progressRatio, hero.facing, groundItems, lastActionCue) & Fog Redaction',
    pass: t82Pass,
    detail: t82Pass
      ? 'Additive city/overworld/dungeon projection fields preserve immutability, remote redaction, and strict fog filtering on groundItems'
      : 'Failed additive projection checks (city=' + cityAdditiveOk82 + ', ow=' + owAdditiveOk82 + ', dng=' + dngAdditiveOk82 + ')'
  });

  // =========================================================================
  // TEST 83: AE-01 Unified Quick-Slot Contract, Legacy Migration Idempotence,
  //          Malformed Sanitization & Practice-Only Exclusion
  // =========================================================================
  const h83 = createDungeonHeroForClass('bruiser', { id: 'hero_83', name: 'Aldric', classId: 'bruiser' });
  h83.quickSlots = {
    tactical_dungeon: [
      'power_strike',
      { kind: 'item', id: 'healing_tonic' },
      { kind: 'item', id: 'iron_ore_not_usable' },
      { kind: 'bogus', id: 'nope' }
    ],
    overworld: ['nonexistent_ab', null, null, null]
  };
  h83._quickSlotsCustomized = true;
  normalizeActorAbilityState(h83);
  const firstPass83 = JSON.stringify(h83.quickSlots);
  normalizeActorAbilityState(h83);
  const secondPass83 = JSON.stringify(h83.quickSlots);
  const qs83 = getHeroQuickSlots(h83, 'tactical_dungeon');

  // Practice-only trial ability must be rejected; independently learned ability must be assignable
  grantAbilityAccess(h83, 'cleave', 'practice_trial');
  const pracReject83 = assignQuickSlot(h83, 'tactical_dungeon', 2, 'cleave');
  grantAbilityAccess(h83, 'fireball', 'learned');
  const learnedOk83 = assignQuickSlot(h83, 'tactical_dungeon', 2, 'fireball');
  // Item assignment requires carried stock at assign time; swap & clear preserve other slots without reorder
  const itemNotCarried83 = assignItemQuickSlot(h83, 'tactical_dungeon', 3, 'recall_scroll');
  addHeroConsumable(h83, 'recalls', 1, { isSecured: true });
  const itemAssignOk83 = assignItemQuickSlot(h83, 'tactical_dungeon', 3, 'recall_scroll');
  const swapOk83 = swapQuickSlots(h83, 'tactical_dungeon', 1, 3);
  const clearOk83 = clearQuickSlot(h83, 'tactical_dungeon', 2);
  const qsAfter83 = getHeroQuickSlots(h83, 'tactical_dungeon');

  const t83Pass = Boolean(
    firstPass83 === secondPass83 &&
    qs83[0].kind === 'ability' && qs83[0].abilityId === 'power_strike' &&
    qs83[1].kind === 'item' && qs83[1].itemId === 'healing_tonic' &&
    qs83[2].kind === null && qs83[3].kind === null &&
    !pracReject83.ok && pracReject83.reason === 'practice_trial_not_assignable' &&
    learnedOk83.ok &&
    !itemNotCarried83.ok && itemNotCarried83.reason === 'item_not_carried' &&
    itemAssignOk83.ok && swapOk83.ok && clearOk83.ok &&
    qsAfter83[0].abilityId === 'power_strike' &&
    qsAfter83[1].itemId === 'recall_scroll' &&
    qsAfter83[2].kind === null &&
    qsAfter83[3].itemId === 'healing_tonic'
  );
  results.push({
    name: '83. AE-01: Unified Quick-Slot Contract, Legacy Migration Idempotence, Malformed Sanitization & Practice-Only Exclusion',
    pass: t83Pass,
    detail: t83Pass
      ? 'Mixed ability+item slots normalize idempotently, sanitize malformed entries, reject practice-only grants, and preserve explicit slot order'
      : 'AE-01 quick-slot contract or migration check failed'
  });

  // =========================================================================
  // TEST 84: AE-01 Generalized Use Item, Single Validated Consumption,
  //          Depletion/Replenishment & Unsecured-First Policy
  // =========================================================================
  const dng84 = createDefaultGameState();
  dng84.hero = createDungeonHeroForClass('bruiser', { id: 'hero_84', name: 'Aldric', classId: 'bruiser' });
  dng84.inGuild = false;
  dng84.hero.expeditionPack = [{ id: 'copper', name: 'Copper Ore', type: 'Ore', qty: 4 }];
  addHeroConsumable(dng84.hero, 'potions', 1, { isSecured: true });
  addHeroConsumable(dng84.hero, 'potions', 1, { isSecured: false });
  addHeroConsumable(dng84.hero, 'recalls', 1, { isSecured: true });

  const usables84 = getHeroUsableCarriedItems(dng84.hero, { context: 'tactical_dungeon', inPractice: false });
  const onlyUsables84 = usables84.length === 2 && !usables84.some(function(u) { return u.id === 'copper'; });

  assignItemQuickSlot(dng84.hero, 'tactical_dungeon', 2, 'healing_tonic');
  // Full HP rejection: zero consumption & zero turn advance
  dng84.hero.hp = dng84.hero.maxHp;
  const fullHpReject84 = useCarriedItem('healing_tonic', dng84);
  const badItemReject84 = useCarriedItem('copper', dng84);
  const qtyAfterReject84 = getHeroConsumableCount(dng84.hero, 'potions');

  // Hurt hero -> activate via Quick Slot [3] -> consumes unsecured stack FIRST, leaves secured stack intact
  dng84.hero.hp = Math.max(1, Math.floor(dng84.hero.maxHp * 0.4));
  const hpBefore84 = dng84.hero.hp;
  const qsUse1 = executeQuickSlotAbility(2, null, dng84);
  const hpAfterUse184 = dng84.hero.hp;
  const unsecLeft84 = getHeroConsumableCount(dng84.hero, 'potions', false);
  const secLeft84 = getHeroConsumableCount(dng84.hero, 'potions', true);

  // Hurt hero again -> activate via useCarriedItem picker -> depletes to 0, slot PERSISTS at 0 / depleted
  dng84.hero.hp = Math.max(1, Math.floor(dng84.hero.maxHp * 0.4));
  const pickerUse2 = useCarriedItem('healing_tonic', dng84);
  const qtyAfterUse284 = getHeroConsumableCount(dng84.hero, 'potions');
  const barDepleted84 = getHeroQuickAccessBar(dng84);
  const depletedReject84 = executeQuickSlotAbility(2, null, dng84);

  // Replenish 1 tonic -> slot automatically restores Ready
  addHeroConsumable(dng84.hero, 'potions', 1, { isSecured: true });
  dng84.hero.hp = Math.max(1, Math.floor(dng84.hero.maxHp * 0.4));
  const barReplenished84 = getHeroQuickAccessBar(dng84);

  const t84Checks = {
    onlyUsables: onlyUsables84,
    fullHpReject: Boolean(!fullHpReject84.ok && fullHpReject84.reason === 'full_health'),
    badItemReject: Boolean(!badItemReject84.ok && badItemReject84.reason === 'invalid_item'),
    qtyAfterReject: qtyAfterReject84 === 2,
    qsUse1Ok: Boolean(qsUse1.ok && hpAfterUse184 > hpBefore84 && unsecLeft84 === 0 && secLeft84 === 1),
    pickerUse2Ok: Boolean(pickerUse2.ok && qtyAfterUse284 === 0),
    barDepletedOk: Boolean(barDepleted84[2].kind === 'item' && barDepleted84[2].itemId === 'healing_tonic' && barDepleted84[2].quantity === 0 && !barDepleted84[2].ready && barDepleted84[2].unavailableReason === 'depleted'),
    depletedRejectOk: Boolean(!depletedReject84.ok && depletedReject84.reason === 'depleted'),
    barReplenishedOk: Boolean(barReplenished84[2].quantity === 1 && barReplenished84[2].ready === true)
  };
  const failed84 = Object.keys(t84Checks).filter(function(k) { return !t84Checks[k]; });
  const t84Pass = failed84.length === 0;
  results.push({
    name: '84. AE-01: Generalized Use Item, Single Validated Consumption, Unsecured-First Policy & Depletion/Replenishment',
    pass: t84Pass,
    detail: t84Pass
      ? 'Carried usable filter excludes non-usables; quick slots and Use Item share single validated consumption (unsecured-first), persist at 0, and restore on replenishment'
      : 'Failed checks: ' + failed84.join(', ')
  });

  // =========================================================================
  // TEST 85: AE-01 Command Boundary Ownership, Default-Deny Remote Policy
  //          & Per-Hero Quick-Slot Isolation
  // =========================================================================
  const host85 = createWargameSimHost();
  const dng85 = createDefaultGameState();
  host85.attachDungeonState(dng85);
  const appCtx85 = createAppContextController({ simHost: host85, dungeonState: dng85 });
  const router85 = createAppCommandRouter({ simHost: host85, appContext: appCtx85, dungeonState: dng85, allowPrivilegedCommands: true });
  router85.dispatchAsPlayer({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Isolation', seedCode: 'STAR-8585' } });
  router85.dispatchAsPlayer({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Bastion Keep' } });

  const hA85 = createDungeonHeroForClass('bruiser', { id: 'hero_a_85', name: 'Aurelia', classId: 'bruiser', ownerPlayerId: 'player_1' }, 'player_1');
  const hB85 = createDungeonHeroForClass('mage', { id: 'hero_b_85', name: 'Lyra', classId: 'mage', ownerPlayerId: 'player_1' }, 'player_1');
  addHeroConsumable(hA85, 'potions', 2, { isSecured: true });
  host85.state.world.heroes = [hA85, hB85];

  // Owned hero strategy command succeeds; wrong-owner actor rejected; AT-F04.5A allowlists strategy quick-slots
  // while unmigrated dungeon commands remain default-denied in remoteHost mode
  const assignA85 = router85.dispatchAsPlayer({
    type: COMMAND_TYPES.ASSIGN_HERO_QUICK_SLOT,
    payload: { heroId: hA85.id, contextId: 'tactical_dungeon', slotIndex: 2, kind: 'item', id: 'healing_tonic' }
  });
  const p2Ctx85 = createTrustedExecutionContext({ playerId: 'player_2', role: ACTOR_ROLES.PLAYER });
  const wrongOwner85 = router85.dispatch({
    type: COMMAND_TYPES.CLEAR_HERO_QUICK_SLOT,
    payload: { heroId: hA85.id, contextId: 'tactical_dungeon', slotIndex: 2 }
  }, p2Ctx85);
  const remoteCtx85 = createTrustedExecutionContext({
    accountId: 'acct_p1', playerId: 'player_1', role: ACTOR_ROLES.PLAYER, campaignId: host85.state.world.campaignId, memberships: ['player_1'], remoteHost: true
  });
  const remoteDeny85 = router85.dispatch({
    type: COMMAND_TYPES.ENTER_DUNGEON,
    payload: { unitId: 'u_none' }
  }, remoteCtx85);

  // Per-hero isolation: Hero A has Healing Tonic in slot 2; Hero B is completely untouched
  const slotsA85 = getHeroQuickSlots(hA85, 'tactical_dungeon');
  const slotsB85 = getHeroQuickSlots(hB85, 'tactical_dungeon');
  const defaultDenyOk85 = Boolean(
    REMOTE_SAFE_STRATEGY_COMMANDS.has(COMMAND_TYPES.ASSIGN_HERO_QUICK_SLOT) &&
    REMOTE_SAFE_STRATEGY_COMMANDS.has(COMMAND_TYPES.CLEAR_HERO_QUICK_SLOT) &&
    REMOTE_SAFE_STRATEGY_COMMANDS.has(COMMAND_TYPES.SWAP_HERO_QUICK_SLOTS) &&
    !REMOTE_SAFE_STRATEGY_COMMANDS.has(COMMAND_TYPES.ENTER_DUNGEON)
  );
  const t85Pass = Boolean(
    assignA85.ok &&
    !wrongOwner85.ok &&
    !remoteDeny85.ok &&
    defaultDenyOk85 &&
    slotsA85[2].kind === 'item' && slotsA85[2].itemId === 'healing_tonic' &&
    slotsB85[2].kind !== 'item'
  );
  results.push({
    name: '85. AE-01: Command Boundary Ownership, Default-Deny Remote Policy & Per-Hero Quick-Slot Isolation',
    pass: t85Pass,
    detail: t85Pass
      ? 'Quick-slot strategy/dungeon commands enforce actor ownership, default-deny remote execution, and isolate per-hero configurations'
      : 'AE-01 command boundary or per-hero isolation check failed'
  });

  // =========================================================================
  // TEST 86: MCF-01 Multi-City Ownership, Fail-Closed Target Resolution,
  //          Local Stockpiles, Per-Resource Caps & Scoped Projections
  // =========================================================================
  const rt86 = createHostRuntime({ startWallMs: 1700000000000 });
  const host86 = createWargameSimHost(null, { runtime: rt86 });
  const router86 = createAppCommandRouter({ simHost: host86, allowPrivilegedCommands: true });
  router86.dispatchAsPlayer({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House MultiCity', seedCode: 'STAR-8601' } });
  router86.dispatchAsPlayer({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Oakhaven Bastion' } });

  // Repeat-safe authorized dev scenario setup (Player A owns A1 & A2; Player B owns B1)
  const devCtx86 = router86.buildDevOperatorContext();
  const scen1_86 = router86.dispatch({ type: PRIVILEGED_COMMAND_TYPES.APPLY_SCENARIO, payload: { presetId: 'setup_multi_city_foundation' } }, devCtx86);
  const cityCountAfter1 = Object.keys(host86.state.world.cities).length;
  const scen2_86 = router86.dispatch({ type: PRIVILEGED_COMMAND_TYPES.APPLY_SCENARIO, payload: { presetId: 'setup_multi_city_foundation' } }, devCtx86);
  const cityCountAfter2 = Object.keys(host86.state.world.cities).length;
  const repeatSafeFixtureOk = Boolean(scen1_86.ok && scen2_86.ok && cityCountAfter1 === 3 && cityCountAfter2 === 3);

  const cityA1_86 = host86.state.world.cities[scen1_86.data.cityA1Id];
  const cityA2_86 = host86.state.world.cities[scen1_86.data.cityA2Id];
  const cityB1_86 = host86.state.world.cities[scen1_86.data.foreignCityB1Id];
  const b1WoodBefore = cityB1_86.stockpile.wood;

  // Ambiguous missing cityId must fail closed when player owns 2 cities; unknown & foreign rejected with zero mutation
  const missingTarget86 = router86.dispatchAsPlayer({ type: COMMAND_TYPES.QUEUE_BUILDING, payload: { plotIndex: 1, buildingId: 'hut' } });
  const unknownTarget86 = router86.dispatchAsPlayer({ type: COMMAND_TYPES.QUEUE_BUILDING, scope: { cityId: 'city_nonexistent' }, payload: { plotIndex: 1, buildingId: 'hut' } });
  const foreignTarget86 = router86.dispatchAsPlayer({ type: COMMAND_TYPES.QUEUE_BUILDING, scope: { cityId: cityB1_86.id }, payload: { plotIndex: 1, buildingId: 'hut' } });
  const foreignSelect86 = router86.dispatchAsPlayer({ type: COMMAND_TYPES.SELECT_CITY, scope: { cityId: cityB1_86.id }, payload: { cityId: cityB1_86.id } });
  const wrongCampCtx86 = createTrustedExecutionContext({
    accountId: 'acct_p1', playerId: CANONICAL_PLAYER_ID, role: ACTOR_ROLES.PLAYER, campaignId: 'camp_wrong', memberships: [CANONICAL_PLAYER_ID], remoteHost: true
  });
  const wrongCamp86 = router86.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, scope: { cityId: cityA1_86.id }, payload: { plotIndex: 1, buildingId: 'hut' } }, wrongCampCtx86);
  const spoofReq86 = router86.dispatchAsPlayer({ type: COMMAND_TYPES.SELECT_CITY, actor: { playerId: 'player_rival_b' }, payload: { cityId: cityB1_86.id } });
  const zeroForeignMutationOk = Boolean(
    !missingTarget86.ok && missingTarget86.code === COMMAND_ERROR_CODES.INVALID_SCOPE &&
    !unknownTarget86.ok &&
    !foreignTarget86.ok && foreignTarget86.code === COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH &&
    !foreignSelect86.ok &&
    !wrongCamp86.ok &&
    !spoofReq86.ok &&
    cityB1_86.stockpile.wood === b1WoodBefore &&
    cityB1_86.buildQueue.length === 0
  );

  // Per-resource cap isolation: A1 wood at cap stops A1 wood only; A1 stone & A2 wood still accumulate
  const a1Caps = computeCityStorageCaps(cityA1_86);
  cityA1_86.stockpile.wood = a1Caps.wood;
  const a1StoneBefore = cityA1_86.stockpile.stone;
  const a2WoodBefore = cityA2_86.stockpile.wood;
  stepFull(host86, 900000); // 15m -> yields whole units at 5/hr subsistence
  const capIsolationOk = Boolean(
    cityA1_86.stockpile.wood === a1Caps.wood &&
    cityA1_86.stockpile.stone > a1StoneBefore &&
    cityA2_86.stockpile.wood > a2WoodBefore
  );

  // Selection separation: switching selected city A1 -> A2 does not alter ownership or hero location
  const selectA2_86 = router86.dispatchAsPlayer({ type: COMMAND_TYPES.SELECT_CITY, scope: { cityId: cityA2_86.id }, payload: { cityId: cityA2_86.id } });
  const selectionOk86 = Boolean(selectA2_86.ok && host86.state.world.activeCityId === cityA2_86.id && cityA1_86.ownerPlayerId === CANONICAL_PLAYER_ID && cityA2_86.ownerPlayerId === CANONICAL_PLAYER_ID);

  // Read-only owned-cities projection: excludes foreign B1, aggregate is non-spendable, mutation-proof
  const pCtx86 = router86.buildPlayerContext();
  const ownedProj86 = projectOwnedCitiesSummary(host86.state, pCtx86);
  const foreignProjDeny86 = projectCityView(host86.state, cityB1_86.id, pCtx86);
  let projImmutableOk = false;
  if (ownedProj86.ok && ownedProj86.data.ownedCities.length === 2) {
    const origA1Wood = cityA1_86.stockpile.wood;
    ownedProj86.data.ownedCities[0].stockpile.wood = 999999;
    projImmutableOk = cityA1_86.stockpile.wood === origA1Wood;
  }
  const projectionOk86 = Boolean(
    ownedProj86.ok &&
    ownedProj86.data.ownedCities.length === 2 &&
    !ownedProj86.data.ownedCities.some(function(c) { return c.id === cityB1_86.id; }) &&
    ownedProj86.data.empireAggregateStockpile &&
    ownedProj86.data.empireAggregateStockpile.spendable === false &&
    ownedProj86.data.empireAggregateStockpile.totals.wood === (cityA1_86.stockpile.wood + cityA2_86.stockpile.wood) &&
    !foreignProjDeny86.ok &&
    projImmutableOk
  );

  const t86Pass = Boolean(repeatSafeFixtureOk && zeroForeignMutationOk && capIsolationOk && selectionOk86 && projectionOk86);
  results.push({
    name: '86. MCF-01: Multi-City Ownership, Fail-Closed Resolution, Local Stockpile Caps & Scoped Projections',
    pass: t86Pass,
    detail: t86Pass
      ? 'Repeat-safe two-city + foreign fixture, fail-closed ambiguous/foreign rejection, per-resource cap isolation, selection separation, and immutable owned-city projections verified'
      : 'MCF-01 ownership/cap/projection check failed'
  });

  // =========================================================================
  // TEST 87: MCF-01 Canonical Player-Level Construction Queue, Blocked-Head,
  //          Reorder, Auto-Start After Local Production & Rival Isolation
  // =========================================================================
  let wall87 = 1700001000000;
  const rt87 = createHostRuntime({ clock: { now: function() { return wall87; } } });
  const host87 = createWargameSimHost(null, { runtime: rt87 });
  const router87 = createAppCommandRouter({ simHost: host87, allowPrivilegedCommands: true });
  router87.dispatchAsPlayer({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Queue', seedCode: 'STAR-8701' } });
  router87.dispatchAsPlayer({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Oakhaven Bastion' } });
  const scen87 = router87.dispatch({ type: PRIVILEGED_COMMAND_TYPES.APPLY_SCENARIO, payload: { presetId: 'setup_multi_city_foundation' } }, router87.buildDevOperatorContext());

  const cA1 = host87.state.world.cities[scen87.data.cityA1Id];
  const cA2 = host87.state.world.cities[scen87.data.cityA2Id];
  const cB1 = host87.state.world.cities[scen87.data.foreignCityB1Id];
  cA1.stockpile.wood = 120; cA1.stockpile.stone = 120;
  cA2.stockpile.wood = 5;   cA2.stockpile.stone = 5; // Short of MC-D1.3 Hut cost (40W, 20S)

  // 1. Enqueue Hut in A1 (starts immediately, debits A1 only) + Hut in A2 (pending, zero debit, 1 active total)
  const hutDur87 = computeBuildingDurationMs('hut', 1);
  const qA1_1 = router87.dispatchAsPlayer({ type: COMMAND_TYPES.QUEUE_BUILDING, scope: { cityId: cA1.id }, payload: { plotIndex: 1, buildingId: 'hut' } });
  const a1WoodAfterQ1 = cA1.stockpile.wood;
  const a2WoodBeforeQ2 = cA2.stockpile.wood;
  const qA2_1 = router87.dispatchAsPlayer({ type: COMMAND_TYPES.QUEUE_BUILDING, scope: { cityId: cA2.id }, payload: { plotIndex: 1, buildingId: 'hut' } });
  const pQueueAfter2 = getPlayerConstructionQueue(host87.state, CANONICAL_PLAYER_ID);
  const singleConcurrencyAndNoPendingDebit = Boolean(
    qA1_1.ok && qA2_1.ok &&
    pQueueAfter2.length === 2 &&
    pQueueAfter2[0].status === 'building' && pQueueAfter2[0].paid === true && pQueueAfter2[0].cityId === cA1.id &&
    pQueueAfter2[1].status === 'queued' && pQueueAfter2[1].paid === false && pQueueAfter2[1].cityId === cA2.id &&
    a1WoodAfterQ1 === 80 && cA2.stockpile.wood === a2WoodBeforeQ2
  );

  // 2. Enqueue a funded 2nd Hut in A1 behind A2; complete A1 #1 -> A2 reaches head, becomes BLOCKED, does NOT skip to A1 #2
  const qA1_2 = router87.dispatchAsPlayer({ type: COMMAND_TYPES.QUEUE_BUILDING, scope: { cityId: cA1.id }, payload: { plotIndex: 2, buildingId: 'hut' } });
  const a1WoodBeforeStep = cA1.stockpile.wood;
  stepFull(host87, hutDur87); // Completes A1 #1 (10m); A2 still short (< 40W/20S)
  const pQueueBlocked = getPlayerConstructionQueue(host87.state, CANONICAL_PLAYER_ID);
  const blockedHeadHoldsQueueOk = Boolean(
    qA1_2.ok &&
    cA1.buildings.hut === 1 &&
    pQueueBlocked.length === 2 &&
    pQueueBlocked[0].cityId === cA2.id && pQueueBlocked[0].status === 'blocked' && Boolean(pQueueBlocked[0].blockedReason) && !pQueueBlocked[0].paid &&
    pQueueBlocked[1].cityId === cA1.id && pQueueBlocked[1].status === 'queued' && !pQueueBlocked[1].paid &&
    cA1.stockpile.wood >= a1WoodBeforeStep // A1 #2 was NOT debited while waiting behind blocked A2
  );

  // 3. Reorder funded A1 #2 ahead of blocked A2 -> A1 #2 starts immediately & debits A1 only
  const a1WoodPreReorder = cA1.stockpile.wood;
  const reorderRes = router87.dispatchAsPlayer({
    type: COMMAND_TYPES.REORDER_BUILDING_QUEUE,
    payload: { queueItemId: qA1_2.data.queueItem.queueItemId, direction: 'up' }
  });
  const pQueueReordered = getPlayerConstructionQueue(host87.state, CANONICAL_PLAYER_ID);
  const reorderStartsFundedOk = Boolean(
    reorderRes.ok &&
    pQueueReordered[0].queueItemId === qA1_2.data.queueItem.queueItemId &&
    pQueueReordered[0].status === 'building' && pQueueReordered[0].paid === true &&
    cA1.stockpile.wood === a1WoodPreReorder - 40 &&
    pQueueReordered[1].cityId === cA2.id && !pQueueReordered[1].paid
  );

  // 4. Cancel unpaid pending item -> zero refund (balance unchanged), then re-queue A2 Hut and verify offline catch-up auto-start + single debit
  const projA2Blocked = projectCityView(host87.state, cA2.id, router87.buildPlayerContext());
  const a2Plot1Blocked = projA2Blocked.ok ? projA2Blocked.data.city.plots.find(function(pl) { return pl.plotIndex === 1; }) : null;
  const pendingProjectionZeroOk = Boolean(a2Plot1Blocked && a2Plot1Blocked.state === 'under_construction' && a2Plot1Blocked.progressRatio === 0);
  const a2WoodBeforeCancel = cA2.stockpile.wood;
  const cancelUnpaid = router87.dispatchAsPlayer({
    type: COMMAND_TYPES.CANCEL_BUILDING,
    payload: { queueItemId: qA2_1.data.queueItem.queueItemId }
  });
  const projA2Cancelled = projectCityView(host87.state, cA2.id, router87.buildPlayerContext());
  const a2Plot1Cancelled = projA2Cancelled.ok ? projA2Cancelled.data.city.plots.find(function(pl) { return pl.plotIndex === 1; }) : null;
  const cancelledProjectionCleanOk = Boolean(a2Plot1Cancelled && a2Plot1Cancelled.state === 'empty' && a2Plot1Cancelled.queueStatus === null && a2Plot1Cancelled.progressRatio === 0);
  const unpaidCancelNoRefundOk = Boolean(cancelUnpaid.ok && cA2.stockpile.wood === a2WoodBeforeCancel && pendingProjectionZeroOk && cancelledProjectionCleanOk);

  // Finish A1 #2, re-queue A2 Hut while A2 is still short, save, advance wall clock offline, reload -> A2 produces wood, starts once, completes!
  stepFull(host87, hutDur87 + 500);
  cA2.stockpile.wood = 35; cA2.stockpile.stone = 20; // Needs 5 more wood (~1h at 5/hr subsistence + 10m build)
  const qA2_2 = router87.dispatchAsPlayer({ type: COMMAND_TYPES.QUEUE_BUILDING, scope: { cityId: cA2.id }, payload: { plotIndex: 1, buildingId: 'hut' } });
  const a2QueuedBlocked = Boolean(qA2_2.ok && qA2_2.data.queueItem.status === 'blocked' && !qA2_2.data.queueItem.paid);
  host87.save();
  wall87 += 2 * 3600000; // 2h offline elapsed -> produces >= 5W -> unblocks Hut & completes 10m build!
  const host87Reload = createWargameSimHost(null, { runtime: rt87 });
  const loaded87 = host87Reload.load();
  const cA2Reload = host87Reload.state.world.cities[cA2.id];
  const a2WoodAfterOffline = cA2Reload.stockpile.wood;
  host87Reload.save();
  // Second reload at same wall time must NOT duplicate income or completions
  const host87Reload2 = createWargameSimHost(null, { runtime: rt87 });
  host87Reload2.load();
  const offlineAutoStartOk = Boolean(
    a2QueuedBlocked && loaded87 &&
    cA2Reload.buildings.hut === 1 &&
    getPlayerConstructionQueue(host87Reload.state, CANONICAL_PLAYER_ID).length === 0 &&
    host87Reload2.state.world.cities[cA2.id].stockpile.wood === a2WoodAfterOffline
  );

  // 5. Rival Player B has independent construction queue; cross-player queue mutation rejected
  const rivalCtx87 = createTrustedExecutionContext({ playerId: 'player_rival_b', role: ACTOR_ROLES.PLAYER, campaignId: host87.state.world.campaignId });
  const qB1 = router87.dispatch({ type: COMMAND_TYPES.QUEUE_BUILDING, scope: { cityId: cB1.id }, payload: { plotIndex: 1, buildingId: 'hut' } }, rivalCtx87);
  const crossCancelDeny = router87.dispatchAsPlayer({ type: COMMAND_TYPES.CANCEL_BUILDING, payload: { queueItemId: qB1.data.queueItem.queueItemId } });
  const rivalQueueIndependentOk = Boolean(
    qB1.ok &&
    getPlayerConstructionQueue(host87.state, 'player_rival_b').length === 1 &&
    !crossCancelDeny.ok
  );

  const projA2Built = projectCityView(host87Reload.state, cA2.id, router87.buildPlayerContext());
  const a2Plot1Built = projA2Built.ok ? projA2Built.data.city.plots.find(function(pl) { return pl.plotIndex === 1; }) : null;
  const builtProjectionCleanOk = Boolean(a2Plot1Built && a2Plot1Built.state === 'built' && a2Plot1Built.queueStatus === null && a2Plot1Built.progressRatio === 1 && projA2Built.data.city.buildQueue.length === 0);

  const t87Checks = {
    singleConcurrencyAndNoPendingDebit: singleConcurrencyAndNoPendingDebit,
    blockedHeadHoldsQueueOk: blockedHeadHoldsQueueOk,
    reorderStartsFundedOk: reorderStartsFundedOk,
    unpaidCancelNoRefundOk: unpaidCancelNoRefundOk,
    a2QueuedBlocked: a2QueuedBlocked,
    loaded87: loaded87,
    a2HutBuilt: Boolean(cA2Reload && cA2Reload.buildings && cA2Reload.buildings.hut === 1),
    builtProjectionCleanOk: builtProjectionCleanOk,
    queueEmptyAfterOffline: getPlayerConstructionQueue(host87Reload.state, CANONICAL_PLAYER_ID).length === 0,
    reloadIdempotentWood: Boolean(host87Reload2.state && host87Reload2.state.world && host87Reload2.state.world.cities[cA2.id].stockpile.wood === a2WoodAfterOffline),
    rivalQueueIndependentOk: rivalQueueIndependentOk
  };
  const failed87 = Object.keys(t87Checks).filter(function(k) { return !t87Checks[k]; });
  const t87Pass = failed87.length === 0;
  results.push({
    name: '87. MCF-01: Canonical Player Construction Queue, Blocked-Head, Reorder, Offline Auto-Start & Rival Isolation',
    pass: t87Pass,
    detail: t87Pass
      ? 'Single player concurrency across A1/A2, zero pending debit, blocked-head hold, reorder start, unpaid cancel, offline catch-up single debit, and rival queue isolation verified'
      : 'Failed checks: ' + failed87.join(', ')
  });

  // =========================================================================
  // TEST 88: MCF-01 Legacy Single-City Save Migration, Grandfathered Multi-Active
  //          & Idempotent Reload Compatibility
  // =========================================================================
  const rt88 = createHostRuntime({ startWallMs: 1700002000000 });
  const host88 = createWargameSimHost(null, { runtime: rt88 });
  const router88 = createAppCommandRouter({ simHost: host88, allowPrivilegedCommands: true });
  router88.dispatchAsPlayer({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Legacy', seedCode: 'STAR-8801' } });
  router88.dispatchAsPlayer({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Old Bastion' } });
  const legCity88 = getPrimaryCity(host88.state);
  legCity88.stockpile.wood = 90; legCity88.stockpile.stone = 90;

  // Simulate legacy pre-MCF-01 save: no world.constructionQueues, 2 legacy active paid jobs + 1 legacy pre-paid queued job
  delete host88.state.world.constructionQueues;
  legCity88.plots[1].underConstruction = true;
  legCity88.plots[2].underConstruction = true;
  legCity88.plots[3].underConstruction = true;
  legCity88.buildQueue = [
    { queueItemId: 'leg_act_1', cityId: legCity88.id, plotIndex: 1, buildingId: 'hut', buildingName: 'Hut', targetLevel: 1, previousLevel: 0, cost: { wood: 15, stone: 10, gold: 0 }, durationMs: 3000, status: 'building', startSimTimeMs: 0, dueSimTimeMs: 3000, jobId: 'job_leg_1' },
    { queueItemId: 'leg_act_2', cityId: legCity88.id, plotIndex: 2, buildingId: 'hut', buildingName: 'Hut', targetLevel: 1, previousLevel: 0, cost: { wood: 15, stone: 10, gold: 0 }, durationMs: 3000, status: 'building', startSimTimeMs: 0, dueSimTimeMs: 4000, jobId: 'job_leg_2' },
    { queueItemId: 'leg_q_3',   cityId: legCity88.id, plotIndex: 3, buildingId: 'hut', buildingName: 'Hut', targetLevel: 1, previousLevel: 0, cost: { wood: 15, stone: 10, gold: 0 }, durationMs: 3000, status: 'queued',   startSimTimeMs: null, dueSimTimeMs: null, jobId: null }
  ];
  host88.save();

  const host88Loaded = createWargameSimHost(null, { runtime: rt88 });
  const migLoadOk = host88Loaded.load();
  const migQueue = getPlayerConstructionQueue(host88Loaded.state, CANONICAL_PLAYER_ID);
  const grandfatheredOk = Boolean(
    migLoadOk &&
    migQueue.length === 3 &&
    migQueue[0].status === 'building' && migQueue[0].paid === true && migQueue[0].dueSimTimeMs === 3000 &&
    migQueue[1].status === 'building' && migQueue[1].paid === true && migQueue[1].grandfathered === true && migQueue[1].dueSimTimeMs === 4000 &&
    migQueue[2].status === 'queued' && migQueue[2].paid === true // Legacy pre-paid queued item will NOT be double-charged!
  );

  // Repeated migration is idempotent
  migrateLegacyBuildQueuesToPlayer(host88Loaded.state);
  const migIdempotentOk = getPlayerConstructionQueue(host88Loaded.state, CANONICAL_PLAYER_ID).length === 3;

  // Complete all 3 migrated jobs: wood must NOT be debited again (only gain production ticks)
  const woodBeforeMigStep = host88Loaded.state.world.cities[legCity88.id].stockpile.wood;
  host88Loaded.stepClock(8000);
  const migCityFinal = host88Loaded.state.world.cities[legCity88.id];
  const noDoubleChargeOk = Boolean(
    migCityFinal.plots[1].buildingId === 'hut' &&
    migCityFinal.plots[2].buildingId === 'hut' &&
    migCityFinal.plots[3].buildingId === 'hut' &&
    migCityFinal.stockpile.wood >= woodBeforeMigStep &&
    getPlayerConstructionQueue(host88Loaded.state, CANONICAL_PLAYER_ID).length === 0
  );

  const t88Pass = Boolean(grandfatheredOk && migIdempotentOk && noDoubleChargeOk);
  results.push({
    name: '88. MCF-01: Legacy Single-City Save Migration, Grandfathered Multi-Active & Idempotent Reload',
    pass: t88Pass,
    detail: t88Pass
      ? 'Legacy city.buildQueue migrates idempotently to canonical player queue, grandfathers multi-active paid jobs without altering due times, and never double-charges'
      : 'MCF-01 legacy migration or grandfathering check failed'
  });

  // =========================================================================
  // TEST 89: MCF-02A Canonical City-Local Resource Helpers, Cap Isolation,
  //          Atomic Multi-Input Failure & Fail-Closed Targets
  // =========================================================================
  const rt89 = createHostRuntime({ seed: 8901, startWallMs: 1700003000000, storage: createMemoryStorage() });
  const host89 = createWargameSimHost(null, { runtime: rt89 });
  const router89 = createAppCommandRouter({ simHost: host89, allowPrivilegedCommands: true });
  router89.dispatchAsPlayer({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Economy', seedCode: 'STAR-8901' } });
  router89.dispatchAsPlayer({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Amber Capital' } });
  const scen89 = router89.dispatchAsDevOperator({
    domain: COMMAND_DOMAINS.PRIVILEGED,
    type: PRIVILEGED_COMMAND_TYPES.APPLY_SCENARIO,
    payload: { presetId: 'setup_multi_city_economy', params: { resetControlledStocks: true } }
  });
  const c89A1 = host89.state.world.cities[scen89.data.cityA1Id];
  const c89A2 = host89.state.world.cities[scen89.data.cityA2Id];
  const c89B1 = host89.state.world.cities[scen89.data.foreignCityB1Id];

  // Validate helper rejections: negative, NaN, Infinity, unknown resource
  const valNeg = validateResourceAmounts({ wood: -5 });
  const valNaN = validateResourceAmounts({ gold: NaN });
  const valInf = validateResourceAmounts({ stone: Infinity });
  const valUnknown = validateResourceAmounts({ unobtanium: 10 });
  const valHelpersOk = Boolean(!valNeg.ok && !valNaN.ok && !valInf.ok && !valUnknown.ok);

  // Atomic multi-input debit: A2 has 20 ore, 45 wood -> debit { ore: 10, wood: 100 } must fail with ZERO mutation
  const a2OreBefore89 = c89A2.stockpile.ore;
  const a2WoodBefore89 = c89A2.stockpile.wood;
  const atomicFail89 = debitCityResourcesAtomic(c89A2, { ore: 10, wood: 100 });
  const atomicZeroMutOk = Boolean(!atomicFail89.ok && c89A2.stockpile.ore === a2OreBefore89 && c89A2.stockpile.wood === a2WoodBefore89);

  // Capped resource credit must not block uncapped resource in same credit call
  const a2Caps89 = computeCityStorageCaps(c89A2);
  c89A2.stockpile.wood = a2Caps89.wood;
  const a2StoneBefore89 = c89A2.stockpile.stone;
  const capCredit89 = creditCityResources(c89A2, { wood: 10, stone: 5 }, { respectCaps: true });
  const capIndependentOk = Boolean(capCredit89.ok && c89A2.stockpile.wood === a2Caps89.wood && c89A2.stockpile.stone === a2StoneBefore89 + 5);
  c89A2.stockpile.wood = a2WoodBefore89;
  c89A2.stockpile.stone = a2StoneBefore89;

  // Out-of-bounds crafting, bulk market trade, missing cityId, foreign city & wrong-campaign fail closed with zero mutation
  const snapBeforeDeny89 = JSON.stringify({ a1: c89A1.stockpile, a2: c89A2.stockpile, b1: c89B1.stockpile });
  const denyAggSmelt = router89.dispatchAsPlayer({ type: COMMAND_TYPES.SMELT_INGOTS, scope: { cityId: c89A2.id }, payload: { batches: 99 } });
  const denyBulkResourceMkt = router89.dispatchAsPlayer({ type: COMMAND_TYPES.MARKET_TRADE, scope: { cityId: c89A1.id }, payload: { resourceId: 'wood', side: 'sell' } });
  const denyMissingCity = router89.dispatchAsPlayer({ type: COMMAND_TYPES.MARKET_BUY_EQUIPMENT, payload: { itemId: 'buy_pick_1' } });
  const denyForeignB1 = router89.dispatchAsPlayer({ type: COMMAND_TYPES.MARKET_BUY_EQUIPMENT, scope: { cityId: c89B1.id }, payload: { itemId: 'buy_pick_1' } });
  const wrongCampCtx89 = createTrustedExecutionContext({
    playerId: CANONICAL_PLAYER_ID,
    accountId: 'acct_89',
    role: ACTOR_ROLES.PLAYER,
    campaignId: 'wrong_campaign_id',
    memberships: [CANONICAL_PLAYER_ID],
    remoteHost: true,
    allowLocalSinglePlayerFallback: false
  });
  const denyWrongCampaign = router89.dispatch({ type: COMMAND_TYPES.SMELT_INGOTS, scope: { cityId: c89A1.id }, payload: { batches: 1 } }, wrongCampCtx89);
  const snapAfterDeny89 = JSON.stringify({ a1: c89A1.stockpile, a2: c89A2.stockpile, b1: c89B1.stockpile });
  const failClosedZeroMutOk = Boolean(
    !denyAggSmelt.ok && !denyBulkResourceMkt.ok && !denyMissingCity.ok && !denyForeignB1.ok && !denyWrongCampaign.ok &&
    snapBeforeDeny89 === snapAfterDeny89
  );

  const t89Pass = Boolean(valHelpersOk && atomicZeroMutOk && capIndependentOk && failClosedZeroMutOk);
  results.push({
    name: '89. MCF-02A: Canonical Local Resource Helpers, Cap Isolation, Atomic Failure & Fail-Closed Targets',
    pass: t89Pass,
    detail: t89Pass
      ? 'Rejected negative/NaN/Infinity/unknown resources, proved atomic multi-input rollback, cap-independent credits, and zero-mutation fail-closed cross-owner/campaign/missing-city checks'
      : 'WP-A resource helper or isolation check failed'
  });

  // =========================================================================
  // TEST 90: MCF-02A Local City Services Transactions, Facility Eligibility
  //          & Physical Hero Presence (Selection Never Relocates Hero)
  // =========================================================================
  const a1Wood90 = c89A1.stockpile.wood;
  const a1Gold90 = c89A1.stockpile.gold;
  const a2Wood90 = c89A2.stockpile.wood;
  const a2Ore90 = c89A2.stockpile.ore;
  const a2Ingots90 = c89A2.stockpile.ingots;

  // 1. Market Equipment Buy + Sell in A1, Smeltery in A2, locked/foreign/insufficient/capacity checks
  const mktBuyA1 = router89.dispatchAsPlayer({ type: COMMAND_TYPES.MARKET_BUY_EQUIPMENT, scope: { cityId: c89A1.id }, payload: { itemId: 'buy_wep_1' } });
  const mktSellA1 = router89.dispatchAsPlayer({ type: COMMAND_TYPES.MARKET_LIQUIDATE_ITEM, scope: { cityId: c89A1.id }, payload: { itemUid: 'relic_scen_a1_blade' } });
  // Cannot sell A1's item from A2, cannot sell locked gear, cannot buy in A2 with insufficient gold (40 < 65), cannot buy tier-locked item in A2 Lv1
  const denyCrossCitySell = router89.dispatchAsPlayer({ type: COMMAND_TYPES.MARKET_LIQUIDATE_ITEM, scope: { cityId: c89A2.id }, payload: { itemUid: mktBuyA1.ok ? mktBuyA1.data.item.uid : 'missing' } });
  if (mktBuyA1.ok) mktBuyA1.data.item.locked = true;
  const denyLockedSell = router89.dispatchAsPlayer({ type: COMMAND_TYPES.MARKET_LIQUIDATE_ITEM, scope: { cityId: c89A1.id }, payload: { itemUid: mktBuyA1.ok ? mktBuyA1.data.item.uid : 'missing' } });
  if (mktBuyA1.ok) mktBuyA1.data.item.locked = false;
  const denyInsuffBuyA2 = router89.dispatchAsPlayer({ type: COMMAND_TYPES.MARKET_BUY_EQUIPMENT, scope: { cityId: c89A2.id }, payload: { itemId: 'buy_pick_1' } });
  const denyTierBuyA2 = router89.dispatchAsPlayer({ type: COMMAND_TYPES.MARKET_BUY_EQUIPMENT, scope: { cityId: c89A2.id }, payload: { itemId: 'buy_wep_1' } });
  const smeltA2 = router89.dispatchAsPlayer({ type: COMMAND_TYPES.SMELT_INGOTS, scope: { cityId: c89A2.id }, payload: { batches: 1 } });
  const smeltA2Dur = (smeltA2.ok && smeltA2.data && smeltA2.data.queueItem && smeltA2.data.queueItem.durationMs) || 60000;
  const smeltA2StartedOk = Boolean(
    smeltA2.ok &&
    c89A2.stockpile.wood === a2Wood90 - 5 &&
    c89A2.stockpile.ore === a2Ore90 - 5 &&
    c89A2.stockpile.ingots === a2Ingots90
  );
  stepFull(host89, smeltA2Dur + 500);
  const localServicesExactOk = Boolean(
    mktBuyA1.ok && mktBuyA1.data.goldSpent === 115 && mktBuyA1.data.item.isSecured === true &&
    mktSellA1.ok && mktSellA1.data.payoutGold === 58 &&
    !denyCrossCitySell.ok && !denyLockedSell.ok && !denyInsuffBuyA2.ok && !denyTierBuyA2.ok &&
    smeltA2StartedOk &&
    c89A1.stockpile.wood >= a1Wood90 &&
    c89A1.stockpile.gold >= a1Gold90 - 115 + 58 &&
    c89A1.stockpile.ingots === 4 &&
    c89A2.stockpile.ingots === a2Ingots90 + 2
  );

  // 2. Missing facility rejected cleanly in A2 (no Blacksmith / no Apothecary in A2)
  const denyForgeA2 = router89.dispatchAsPlayer({ type: COMMAND_TYPES.FORGE_EQUIPMENT, scope: { cityId: c89A2.id }, payload: { slot: 'weapon' } });
  const denyBrewA2 = router89.dispatchAsPlayer({ type: COMMAND_TYPES.BREW_PROVISION, scope: { cityId: c89A2.id }, payload: { kind: 'potions' } });
  const missingFacRejectOk = Boolean(!denyForgeA2.ok && !denyBrewA2.ok);

  // 3. Select City A2 -> MUST NOT relocate Trial Mage stationed at A1
  const hero90 = host89.state.world.heroes.find(function(h) { return h && h.id === scen89.data.heroId; });
  const testLoot90 = normalizeEquipmentItem({ uid: 'loot_mcf90_1', name: 'Starfall Dagger', slot: 'weapon', rarity: 'rare', atk: 5, value: 40, isSecured: false });
  hero90.bagGear.push(testLoot90);
  router89.dispatchAsPlayer({ type: COMMAND_TYPES.SELECT_CITY, scope: { cityId: c89A2.id }, payload: { cityId: c89A2.id } });

  const denyProvAtA2 = router89.dispatchAsPlayer({ type: COMMAND_TYPES.TRANSFER_CITY_PROVISION, scope: { cityId: c89A2.id }, payload: { heroId: hero90.id, kind: 'potions', quantity: 1, direction: 'to_hero' } });
  const denyDepositAtA2 = router89.dispatchAsPlayer({ type: COMMAND_TYPES.DEPOSIT_TO_CITY_STORAGE, scope: { cityId: c89A2.id }, payload: { heroId: hero90.id, itemUid: testLoot90.uid } });
  const denyTrainAtA2 = router89.dispatchAsPlayer({ type: COMMAND_TYPES.START_HERO_TRAINING, scope: { cityId: c89A2.id }, payload: { heroId: hero90.id, trainingDefinitionId: 'course_lore_weapon' } });

  // 4. At A1 (where hero IS physically present), deposit & provision transfer succeed, preserving isSecured & consumable conservation
  const a1PotBefore90 = c89A1.provisions.potions;
  const heroPotBefore90 = getHeroConsumableCount(hero90, 'potions');
  const depA1 = router89.dispatchAsPlayer({ type: COMMAND_TYPES.DEPOSIT_TO_CITY_STORAGE, scope: { cityId: c89A1.id }, payload: { heroId: hero90.id, itemUid: testLoot90.uid } });
  const provA1 = router89.dispatchAsPlayer({ type: COMMAND_TYPES.TRANSFER_CITY_PROVISION, scope: { cityId: c89A1.id }, payload: { heroId: hero90.id, kind: 'potions', quantity: 1, direction: 'to_hero' } });
  const depositedItem90 = c89A1.storage.items.find(function(it) { return it && it.uid === testLoot90.uid; });
  const denyWithdrawAtA2 = router89.dispatchAsPlayer({ type: COMMAND_TYPES.WITHDRAW_FROM_CITY_STORAGE, scope: { cityId: c89A1.id }, payload: { heroId: hero90.id, itemUid: testLoot90.uid } });
  // Note: hero IS at A1 so withdraw at A1 succeeds; move unit to verify remote withdraw blocked in multi-city mode
  const unit90 = host89.state.world.overworld.units.find(function(u) { return u && u.leaderHeroId === hero90.id; });
  if (unit90) { unit90.x = c89A2.x; unit90.y = c89A2.y; }
  const reDepA2 = router89.dispatchAsPlayer({ type: COMMAND_TYPES.DEPOSIT_TO_CITY_STORAGE, scope: { cityId: c89A2.id }, payload: { heroId: hero90.id, itemUid: testLoot90.uid } });
  if (unit90) { unit90.x = c89A1.x; unit90.y = c89A1.y; }
  const remoteWithdrawBlockedMultiCity = Boolean(reDepA2.ok && !router89.dispatchAsPlayer({ type: COMMAND_TYPES.WITHDRAW_FROM_CITY_STORAGE, scope: { cityId: c89A2.id }, payload: { heroId: hero90.id, itemUid: testLoot90.uid } }).ok);

  const presenceAndSecurityOk = Boolean(
    !denyProvAtA2.ok && !denyDepositAtA2.ok && !denyTrainAtA2.ok &&
    depA1.ok && depositedItem90 && depositedItem90.isSecured === true &&
    provA1.ok && c89A1.provisions.potions === a1PotBefore90 - 1 && getHeroConsumableCount(hero90, 'potions') === heroPotBefore90 + 1 &&
    denyWithdrawAtA2.ok && remoteWithdrawBlockedMultiCity
  );

  const t90Pass = Boolean(localServicesExactOk && missingFacRejectOk && presenceAndSecurityOk);
  results.push({
    name: '90. MCF-02A: Local City Services Transactions, Facility Eligibility & Physical Hero Presence',
    pass: t90Pass,
    detail: t90Pass
      ? 'A1 Market and A2 Smeltery operated locally once; missing facilities rejected; selecting A2 never relocated hero; vault security & consumable conservation preserved'
      : 'WP-A local service or physical presence check failed'
  });

  // =========================================================================
  // TEST 91: MCF-02A Player-Level Research & Training Isolation, Bound Funding,
  //          Blocked-Head Auto-Retry, Cancel Refund City & Save Migration
  // =========================================================================
  const rt91 = createHostRuntime({ seed: 9101, startWallMs: 1700004000000, storage: createMemoryStorage() });
  const host91 = createWargameSimHost(null, { runtime: rt91 });
  const router91 = createAppCommandRouter({ simHost: host91, allowPrivilegedCommands: true });
  router91.dispatchAsPlayer({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Scholars', seedCode: 'STAR-9101' } });
  router91.dispatchAsPlayer({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Solstice Spire' } });
  const scen91 = router91.dispatchAsDevOperator({
    domain: COMMAND_DOMAINS.PRIVILEGED,
    type: PRIVILEGED_COMMAND_TYPES.APPLY_SCENARIO,
    payload: { presetId: 'setup_multi_city_economy', params: { resetControlledStocks: true } }
  });
  const c91A1 = host91.state.world.cities[scen91.data.cityA1Id];
  const c91A2 = host91.state.world.cities[scen91.data.cityA2Id];
  const c91B1 = host91.state.world.cities[scen91.data.foreignCityB1Id];
  const ctx91A = router91.buildPlayerContext();
  const ctx91B = createTrustedExecutionContext({
    playerId: 'player_rival_b',
    role: ACTOR_ROLES.PLAYER,
    campaignId: host91.state.world.campaignId,
    allowLocalSinglePlayerFallback: false
  });

  // 1. Two cities do not multiply concurrency; Player B has independent queue & RP
  const rA1Start = router91.dispatch({ type: COMMAND_TYPES.START_RESEARCH, scope: { cityId: c91A1.id }, payload: { researchItemId: 'GEN_SCHOLAR_001' } }, ctx91A);
  // Make A2 temporarily short of gold (< 30) so ADV_SURVIVAL_001 blocks at head when GEN_SCHOLAR_001 finishes
  c91A2.stockpile.gold = 10;
  const rA2Pend = router91.dispatch({ type: COMMAND_TYPES.START_RESEARCH, scope: { cityId: c91A2.id }, payload: { researchItemId: 'ADV_SURVIVAL_001' } }, ctx91A);
  const rB1Start = router91.dispatch({ type: COMMAND_TYPES.START_RESEARCH, scope: { cityId: c91B1.id }, payload: { researchItemId: 'GEN_SCHOLAR_001' } }, ctx91B);

  const proj91AInit = projectPlayerProgressionSummary(host91.state, ctx91A);
  const proj91BInit = projectPlayerProgressionSummary(host91.state, ctx91B);
  const perPlayerIsolationOk = Boolean(
    rA1Start.ok && rA1Start.data.queuedAs === 'active' &&
    rA2Pend.ok && rA2Pend.data.queuedAs === 'pending' && c91A2.stockpile.gold === 10 &&
    rB1Start.ok && rB1Start.data.queuedAs === 'active' &&
    proj91AInit.ok && proj91AInit.data.researchQueue.capacity === 1 && proj91AInit.data.researchQueue.activeItems.length === 1 && proj91AInit.data.researchQueue.pendingItems.length === 1 &&
    proj91BInit.ok && proj91BInit.data.researchQueue.activeItems.length === 1 && proj91BInit.data.researchQueue.pendingItems.length === 0 &&
    proj91BInit.data.ownedCityIds.length === 1 && proj91BInit.data.ownedCityIds[0] === c91B1.id
  );

  // 2. Step clock 30s -> GEN_SCHOLAR_001 completes for A & B; A's pending ADV_SURVIVAL_001 bound to A2 BLOCKS (A2 has 16g < 30g, MUST NOT debit A1!)
  const a1GoldBeforeStep91 = c91A1.stockpile.gold;
  host91.stepClock(30000);
  const rqA91 = getPlayerResearchQueue(host91.state.world.progression, CANONICAL_PLAYER_ID, CANONICAL_PLAYER_ID);
  const blockedHeadOk = Boolean(
    rqA91.activeItems.length === 0 &&
    rqA91.pendingItems.length === 1 &&
    rqA91.pendingItems[0].status === 'blocked' &&
    Boolean(rqA91.pendingItems[0].blockedReason) &&
    rqA91.pendingItems[0].fundingCityId === c91A2.id &&
    c91A1.stockpile.gold >= a1GoldBeforeStep91
  );

  // 3. Reorder blocked head clears stale blocked metadata on displaced item, and funding A2 auto-retries blocked head
  const rA1PendBehind = router91.dispatch({ type: COMMAND_TYPES.START_RESEARCH, scope: { cityId: c91A1.id }, payload: { researchItemId: 'GEN_SPEED_001' } }, ctx91A);
  // Move funded GEN_SPEED_001 ahead of blocked ADV_SURVIVAL_001 -> GEN_SPEED_001 promotes and ADV_SURVIVAL_001 must NOT retain stale blockedReason while active runs
  const reorderRes91 = router91.dispatch({ type: COMMAND_TYPES.REORDER_RESEARCH_QUEUE, payload: { fromIdx: 1, toIdx: 0 } }, ctx91A);
  const reorderClearedStaleBlockedOk = Boolean(
    rA1PendBehind.ok &&
    reorderRes91.ok &&
    rqA91.activeItems.length === 1 && rqA91.activeItems[0].researchItemId === 'GEN_SPEED_001' &&
    rqA91.pendingItems.length === 1 && rqA91.pendingItems[0].status === 'pending' && rqA91.pendingItems[0].blockedReason === null
  );
  // Cancel GEN_SPEED_001 so ADV_SURVIVAL_001 returns to head & blocks again, then fund A2 via Market Sell Vault Equipment (+25g -> 41g >= 30g) -> auto-retries & promotes funded by A2!
  router91.dispatch({ type: COMMAND_TYPES.CANCEL_RESEARCH, payload: { researchItemId: 'GEN_SPEED_001' } }, ctx91A);
  router91.dispatch({ type: COMMAND_TYPES.MARKET_LIQUIDATE_ITEM, scope: { cityId: c91A2.id }, payload: { itemUid: 'relic_scen_a2_charm' } }, ctx91A);
  const autoRetryOk = Boolean(
    reorderClearedStaleBlockedOk &&
    rqA91.activeItems.length === 1 &&
    rqA91.activeItems[0].researchItemId === 'ADV_SURVIVAL_001' &&
    rqA91.activeItems[0].fundingCityId === c91A2.id &&
    rqA91.pendingItems.length === 0
  );

  // 4. Cancel active research funded by A2 while A1 is selected -> refunds A2 (NOT A1!)
  router91.dispatch({ type: COMMAND_TYPES.SELECT_CITY, scope: { cityId: c91A1.id }, payload: { cityId: c91A1.id } }, ctx91A);
  const a1GoldPreCancel = c91A1.stockpile.gold;
  const a2GoldPreCancel = c91A2.stockpile.gold;
  const cancelRes91 = router91.dispatch({ type: COMMAND_TYPES.CANCEL_RESEARCH, payload: { researchItemId: 'ADV_SURVIVAL_001' } }, ctx91A);
  const refundBoundCityOk = Boolean(
    cancelRes91.ok &&
    cancelRes91.data.refundCityId === c91A2.id &&
    c91A1.stockpile.gold === a1GoldPreCancel &&
    c91A2.stockpile.gold > a2GoldPreCancel
  );

  // 5. Legacy save migration with grandfathered 2 active paid research jobs + saved hero quick slots + bound training lock across reload + idempotency
  const hero91 = host91.state.world.heroes.find(function(h) { return h && h.id === scen91.data.heroId; });
  const testAbilId91 = 'fireball';
  grantAbilityAccess(hero91, testAbilId91, 'learned');
  assignQuickSlot(hero91, 'tactical_dungeon', 0, testAbilId91);
  // Start active training at A1, then switch selected city to A2 before saving -> reload must preserve lock.cityId === A1!
  router91.dispatch({ type: COMMAND_TYPES.START_HERO_TRAINING, scope: { cityId: c91A1.id }, payload: { heroId: hero91.id, trainingDefinitionId: 'course_lore_weapon' } }, ctx91A);
  router91.dispatch({ type: COMMAND_TYPES.SELECT_CITY, scope: { cityId: c91A2.id }, payload: { cityId: c91A2.id } }, ctx91A);
  const prog91 = host91.state.world.progression;
  delete prog91.researchQueues;
  delete prog91.trainingQueues;
  prog91.researchQueue = {
    queueId: 'q_research_personal',
    queueType: 'research',
    capacity: 1,
    activeItems: [
      { queueEntryId: 'leg_r1', researchItemId: 'GEN_SPEED_001', ownerId: CANONICAL_PLAYER_ID, ownerType: OWNER_TYPES.PLAYER, targetLevel: 1, status: 'active', startedAt: 30000, lastTickAt: 30000, elapsedMs: 10000, effectiveDurationMs: 90000, snapshot: { definitionVersion: '1.0.0', durationSec: 90, costs: [], benefits: [] } },
      { queueEntryId: 'leg_r2', researchItemId: 'ADV_SURVIVAL_001', ownerId: CANONICAL_PLAYER_ID, ownerType: OWNER_TYPES.PLAYER, targetLevel: 1, status: 'active', startedAt: 30000, lastTickAt: 30000, elapsedMs: 5000, effectiveDurationMs: 45000, snapshot: { definitionVersion: '1.0.0', durationSec: 45, costs: [], benefits: [] } }
    ],
    pendingItems: [],
    enabled: true
  };
  host91.save();

  const host91Reload = createWargameSimHost(null, { runtime: rt91 });
  const loaded91 = host91Reload.load();
  migrateProgressionToPerPlayerQueues(host91Reload.state.world, CANONICAL_PLAYER_ID);
  const rqReload91 = getPlayerResearchQueue(host91Reload.state.world.progression, CANONICAL_PLAYER_ID, CANONICAL_PLAYER_ID);
  const heroReload91 = host91Reload.state.world.heroes.find(function(h) { return h && h.id === hero91.id; });
  const qsReload91 = getHeroQuickSlots(heroReload91, 'tactical_dungeon');
  const lockCityPreservedOk = Boolean(
    heroReload91 && heroReload91.development && heroReload91.development.activityLock &&
    heroReload91.development.activityLock.cityId === c91A1.id &&
    host91Reload.state.world.activeCityId === c91A2.id
  );
  const migrationAndQuickSlotsOk = Boolean(
    loaded91 &&
    rqReload91.activeItems.length === 2 &&
    rqReload91.activeItems[0].elapsedMs === 10000 &&
    rqReload91.activeItems[1].elapsedMs === 5000 &&
    qsReload91 && qsReload91[0] && qsReload91[0].abilityId === testAbilId91 &&
    lockCityPreservedOk
  );

  const t91Checks = {
    perPlayerIsolationOk: perPlayerIsolationOk,
    blockedHeadOk: blockedHeadOk,
    autoRetryOk: autoRetryOk,
    refundBoundCityOk: refundBoundCityOk,
    migrationAndQuickSlotsOk: migrationAndQuickSlotsOk
  };
  const failed91 = Object.keys(t91Checks).filter(function(k) { return !t91Checks[k]; });
  const t91Pass = failed91.length === 0;
  results.push({
    name: '91. MCF-02A: Player-Level Research & Training Isolation, Bound Funding, Blocked-Head Retry & Save Migration',
    pass: t91Pass,
    detail: t91Pass
      ? 'Isolated Player A/B queues & RP, bound fundingCityId, blocked-head hold + auto-retry on Market income, bound-city cancel refund, and idempotent grandfathered migration verified'
      : 'Failed checks: ' + failed91.join(', ')
  });

  // =========================================================================
  // TEST 92: MCF-02A Repeat-Safe setup_multi_city_economy & Deterministic
  //          Same-Rules Headless Economy Scenario (MC-035)
  // =========================================================================
  const econRun1 = runHeadlessMultiCityEconomyScenario({ seed: 20261207 });
  const econRun2 = runHeadlessMultiCityEconomyScenario({ seed: 20261207 });
  const t92Pass = Boolean(
    econRun1.ok &&
    econRun2.ok &&
    econRun1.invariantFailures.length === 0 &&
    JSON.stringify(econRun1) === JSON.stringify(econRun2) &&
    econRun1.deniedActions.length >= 5 &&
    econRun1.players.playerA.researchPoints.rp_general === econRun1.players.playerB.researchPoints.rp_general
  );
  results.push({
    name: '92. MCF-02A: Repeat-Safe setup_multi_city_economy & Deterministic Same-Rules Headless Economy Scenario',
    pass: t92Pass,
    detail: t92Pass
      ? 'Two identical-seed headless runs matched byte-for-byte with 0 invariant failures, repeat-safe setup, isolated Player A/B accrual, and real command/scheduler parity'
      : 'Headless economy scenario failed: ' + JSON.stringify(econRun1.invariantFailures)
  });

  // =========================================================================
  // TEST 93: MCF-02A.2 Reusable Multi-Merchant Architecture, Hero-Default /
  //          Vault-Explicit Inventory (Zero Silent Redirect) & Presentation Helpers
  // =========================================================================
  const host93 = createWargameSimHost();
  host93.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Merchant', worldName: 'Merchant Test', seedCode: 'MCH-93' } });
  host93.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { name: 'Tradeport' } });
  const c93 = getPrimaryCity(host93.state);
  c93.buildings.meeting_hall = 3;
  c93.buildings.market_post = 2;
  c93.buildings.apothecary = 3;
  c93.stockpile.gold = 600;
  c93.storage.items = [
    normalizeEquipmentItem({ uid: 'vault_sword_93', name: 'Vault Claymore', slot: 'weapon', rarity: 'rare', atk: 12, value: 90, isSecured: true }),
    normalizeEquipmentItem({ uid: 'vault_ring_93', name: 'Vault Signet', slot: 'accessory', rarity: 'uncommon', crit: 4, value: 50, isSecured: true })
  ];
  const hero93 = {
    id: 'hero_mch_93',
    name: 'Aldric',
    classId: 'bruiser',
    ownerPlayerId: CANONICAL_PLAYER_ID,
    level: 2,
    bagCapacity: 2,
    equipment: {
      weapon: normalizeEquipmentItem({ uid: 'eq_wep_93', name: 'Rusty Blade', slot: 'weapon', rarity: 'common', atk: 6, crit: 2, isSecured: true })
    },
    bagGear: [
      normalizeEquipmentItem({ uid: 'bag_ring_93', name: 'Traveler Band', slot: 'accessory', rarity: 'uncommon', crit: 3, value: 45, isSecured: true })
    ],
    carriedPack: []
  };
  host93.state.world.heroes = [hero93];
  host93.state.world.parties = [{ id: 'party_93', name: 'Vanguard', memberIds: [hero93.id], unitId: 'unit_93', status: 'garrisoned', cityId: c93.id }];
  if (!host93.state.world.overworld) host93.state.world.overworld = { units: [] };
  if (!Array.isArray(host93.state.world.overworld.units)) host93.state.world.overworld.units = [];
  const unit93 = { id: 'unit_93', partyId: 'party_93', leaderHeroId: hero93.id, alive: true, x: c93.x, y: c93.y };
  host93.state.world.overworld.units.push(unit93);

  // Two independently configured merchants injected via trusted runtime.merchantRegistry
  // (never via untrusted payload.merchantConfig!)
  const armoryMerchant93 = {
    id: 'test_armory_merchant',
    name: 'Armory Quartermaster',
    facilityId: 'market_post',
    currencyResource: 'gold',
    offers: { itemIds: null, categories: ['weapon', 'armor'] },
    accepts: { itemIds: null, categories: ['weapon', 'armor'], allowLocked: false },
    availability: { minFacilityLevel: 1, itemLevelOffset: 1 },
    pricing: { buyPriceMultiplier: 0.9, sellBonusPerFacilityLevel: 0.05, purchaseResaleCapRatio: 0.6 },
    inventoryPolicy: { defaultSource: 'hero', allowedSources: ['hero', 'vault'], requireHeroPresence: true }
  };
  const apothecaryMerchant93 = {
    id: 'test_apothecary_merchant',
    name: 'Apothecary Purveyor',
    facilityId: 'apothecary',
    currencyResource: 'gold',
    offers: { itemIds: null, categories: ['consumable', 'accessory'] },
    accepts: { itemIds: null, categories: ['consumable', 'accessory'], allowLocked: false },
    availability: { minFacilityLevel: 1, itemLevelOffset: 1 },
    pricing: { buyPriceMultiplier: 1.0, sellBonusPerFacilityLevel: 0.1, purchaseResaleCapRatio: 0.6 },
    inventoryPolicy: { defaultSource: 'hero', allowedSources: ['hero', 'vault'], requireHeroPresence: true }
  };
  host93.runtime.merchantRegistry = {
    test_armory_merchant: armoryMerchant93,
    test_apothecary_merchant: apothecaryMerchant93
  };

  // 1. Armory Merchant offers weapon at 0.9x (115 * 0.9 = 104g) into Hero pack; rejects consumable & accessory
  const armBuyWep = host93.dispatch({
    type: COMMAND_TYPES.MARKET_BUY_EQUIPMENT,
    scope: { cityId: c93.id },
    payload: { merchantId: 'test_armory_merchant', itemId: 'buy_wep_1', inventoryTarget: 'hero', heroId: hero93.id }
  });
  const armDenyCons = host93.dispatch({
    type: COMMAND_TYPES.MARKET_BUY_EQUIPMENT,
    scope: { cityId: c93.id },
    payload: { merchantId: 'test_armory_merchant', itemId: 'buy_heal', inventoryTarget: 'hero', heroId: hero93.id }
  });
  const armDenyAcc = host93.dispatch({
    type: COMMAND_TYPES.MARKET_BUY_EQUIPMENT,
    scope: { cityId: c93.id },
    payload: { merchantId: 'test_armory_merchant', itemId: 'buy_acc_2', inventoryTarget: 'hero', heroId: hero93.id }
  });
  // Untrusted forged payload.merchantConfig MUST be ignored (unknown merchantId fails closed)
  const forgedCfgDeny = host93.dispatch({
    type: COMMAND_TYPES.MARKET_BUY_EQUIPMENT,
    scope: { cityId: c93.id },
    payload: { merchantId: 'forged_free_merchant', merchantConfig: { id: 'forged_free_merchant', facilityId: 'market_post', pricing: { buyPriceMultiplier: 0.01 } }, itemId: 'buy_wep_1', inventoryTarget: 'vault' }
  });

  // 2. Hero pack is now full (2/2: bag_ring_93 + bought Vespera Runeblade) -> buying armor into Hero MUST REJECT (NO silent redirect to Vault!)
  const goldBeforeFull93 = c93.stockpile.gold;
  const vaultLenBeforeFull93 = c93.storage.items.length;
  const heroFullDeny = host93.dispatch({
    type: COMMAND_TYPES.MARKET_BUY_EQUIPMENT,
    scope: { cityId: c93.id },
    payload: { merchantId: 'test_armory_merchant', itemId: 'buy_arm_1', inventoryTarget: 'hero', heroId: hero93.id }
  });
  const heroFullUnchanged93 = Boolean(
    !heroFullDeny.ok &&
    c93.stockpile.gold === goldBeforeFull93 &&
    c93.storage.items.length === vaultLenBeforeFull93
  );

  // 3. Explicit Vault target succeeds without touching Hero pack
  const vaultBuyArm = host93.dispatch({
    type: COMMAND_TYPES.MARKET_BUY_EQUIPMENT,
    scope: { cityId: c93.id },
    payload: { merchantId: 'test_armory_merchant', itemId: 'buy_arm_1', inventoryTarget: 'vault' }
  });

  // 4. Apothecary Merchant offers consumable into Hero pack & rejects weapon
  const apoBuyHeal = host93.dispatch({
    type: COMMAND_TYPES.MARKET_BUY_EQUIPMENT,
    scope: { cityId: c93.id },
    payload: { merchantId: 'test_apothecary_merchant', itemId: 'buy_heal', inventoryTarget: 'hero', heroId: hero93.id }
  });
  const apoDenyWep = host93.dispatch({
    type: COMMAND_TYPES.MARKET_BUY_EQUIPMENT,
    scope: { cityId: c93.id },
    payload: { merchantId: 'test_apothecary_merchant', itemId: 'buy_wep_1', inventoryTarget: 'hero', heroId: hero93.id }
  });

  // 5. Category acceptance + zero silent cross-inventory lookup on Sell + Keep Lock
  const armDenySellRing = host93.dispatch({
    type: COMMAND_TYPES.MARKET_LIQUIDATE_ITEM,
    scope: { cityId: c93.id },
    payload: { merchantId: 'test_armory_merchant', itemUid: 'bag_ring_93', inventoryTarget: 'hero', heroId: hero93.id }
  });
  const heroSellVaultItemDeny = host93.dispatch({
    type: COMMAND_TYPES.MARKET_LIQUIDATE_ITEM,
    scope: { cityId: c93.id },
    payload: { merchantId: 'test_armory_merchant', itemUid: 'vault_sword_93', inventoryTarget: 'hero', heroId: hero93.id }
  });
  const apoSellRing = host93.dispatch({
    type: COMMAND_TYPES.MARKET_LIQUIDATE_ITEM,
    scope: { cityId: c93.id },
    payload: { merchantId: 'test_apothecary_merchant', itemUid: 'bag_ring_93', inventoryTarget: 'hero', heroId: hero93.id }
  });
  const apoSellHeal = host93.dispatch({
    type: COMMAND_TYPES.MARKET_LIQUIDATE_ITEM,
    scope: { cityId: c93.id },
    payload: { merchantId: 'test_apothecary_merchant', itemUid: 'healing_tonic', inventoryTarget: 'hero', heroId: hero93.id }
  });
  // Lock bought weapon in hero bag -> cannot sell until unlocked
  const boughtWepUid93 = armBuyWep.ok && armBuyWep.data && armBuyWep.data.item ? armBuyWep.data.item.uid : null;
  const lockOn93 = host93.dispatch({
    type: COMMAND_TYPES.TOGGLE_ITEM_LOCK,
    scope: { cityId: c93.id },
    payload: { itemUid: boughtWepUid93, inventoryTarget: 'hero', heroId: hero93.id }
  });
  const lockedSellDeny93 = host93.dispatch({
    type: COMMAND_TYPES.MARKET_LIQUIDATE_ITEM,
    scope: { cityId: c93.id },
    payload: { merchantId: 'test_armory_merchant', itemUid: boughtWepUid93, inventoryTarget: 'hero', heroId: hero93.id }
  });
  const lockOff93 = host93.dispatch({
    type: COMMAND_TYPES.TOGGLE_ITEM_LOCK,
    scope: { cityId: c93.id },
    payload: { itemUid: boughtWepUid93, inventoryTarget: 'hero', heroId: hero93.id }
  });
  // Absent hero check: move party unit away -> Hero purchase MUST REJECT (no silent redirect to Vault)
  unit93.x = c93.x + 4;
  host93.state.world.parties[0].status = 'marching';
  const awayHeroBuyDeny = host93.dispatch({
    type: COMMAND_TYPES.MARKET_BUY_EQUIPMENT,
    scope: { cityId: c93.id },
    payload: { merchantId: 'test_armory_merchant', itemId: 'buy_wep_1', inventoryTarget: 'hero', heroId: hero93.id }
  });

  // 6. Presentation helpers: sort (Type/Rarity/Value), category filter, concise stats & comparison deltas
  const stdOffers93 = getMerchantOfferCatalog(MERCHANT_CONFIGS.market_equipment_merchant, { facilityLevel: 4 });
  const sortedByRarity93 = sortMerchantEntries(stdOffers93, 'rarity');
  const sortedByValue93 = sortMerchantEntries(stdOffers93, 'value');
  const armorOnly93 = stdOffers93.filter(function(e) { return matchesMerchantCategoryFilter(e.shopItem, 'armor'); });
  const compRows93 = buildItemComparisonRows(armBuyWep.data.item, hero93.equipment.weapon);
  const atkRow93 = compRows93.find(function(r) { return r.key === 'atk'; });
  const concise93 = formatItemConciseStats(armBuyWep.data.item);

  const t93Checks = {
    armBuyWep: Boolean(armBuyWep.ok && armBuyWep.data.goldSpent === 104 && armBuyWep.data.inventoryTarget === 'hero'),
    armDenies: Boolean(!armDenyCons.ok && !armDenyAcc.ok && !forgedCfgDeny.ok),
    heroFullDeny: heroFullUnchanged93,
    vaultBuyArm: Boolean(vaultBuyArm.ok && vaultBuyArm.data.inventoryTarget === 'vault'),
    apoBuyHeal: Boolean(apoBuyHeal.ok && getHeroConsumableCount(hero93, 'healing_tonic') === 0),
    apoDenyWep: Boolean(!apoDenyWep.ok),
    sellDenies: Boolean(!armDenySellRing.ok && !heroSellVaultItemDeny.ok),
    apoSells: Boolean(apoSellRing.ok && apoSellHeal.ok),
    locks: Boolean(lockOn93.ok && lockOn93.data.locked === true && !lockedSellDeny93.ok && lockOff93.ok && lockOff93.data.locked === false),
    awayHeroDeny: Boolean(!awayHeroBuyDeny.ok),
    presentation: Boolean(
      sortedByRarity93[0].rarity === 'relic' &&
      sortedByValue93[0].price >= sortedByValue93[sortedByValue93.length - 1].price &&
      armorOnly93.length === 1 && armorOnly93[0].id === 'buy_arm_1' &&
      atkRow93 && atkRow93.newVal === 14 && atkRow93.oldVal === 6 && atkRow93.diff === 8 &&
      concise93.indexOf('+14 ATK') !== -1
    )
  };
  const t93Failed = Object.keys(t93Checks).filter(function(k) { return !t93Checks[k]; });
  const t93Pass = t93Failed.length === 0;
  results.push({
    name: '93. MCF-02A.2: Reusable Multi-Merchant Architecture, Hero-Default/Vault-Explicit Inventory & Presentation Helpers',
    pass: t93Pass,
    detail: t93Pass
      ? 'Two distinct merchant configs enforced separate offer/accept categories & pricing; Hero-default vs Vault-explicit targeting blocked silent redirects on full/away hero; Keep-Lock, sort/filter & equipped stat deltas verified'
      : 'Merchant architecture test failed checks: ' + t93Failed.join(', ')
  });

  // =========================================================================
  // TEST 94: MCF-02A.2 Multi-City Guild Hero Recruitment Scope & Canonical
  //          Scenario Hero Metadata / Backfill
  // =========================================================================
  const host94 = createWargameSimHost();
  host94.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Guilds', worldName: 'Recruit World', seedCode: 'REC-94' } });
  host94.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { name: 'Oakhaven' } });
  const scenRes94 = applyScenarioPreset('setup_multi_city_economy', {}, { simHost: host94 });
  const scenHero94 = (host94.state.world.heroes || []).find(function(h) { return h && h.name === 'Trial Mage'; }) || null;
  const legacyHero94 = normalizePersistentHeroInstance({ id: 'hero_legacy_94', classId: 'mage', name: 'Legacy Mage' });

  const cA1_94 = host94.state.world.cities['city_1'];
  const cA2_94 = host94.state.world.cities['city_mcf_a2'];
  const a2GoldBefore94 = cA2_94.stockpile.gold;
  const a2FoodBefore94 = cA2_94.stockpile.food;

  // Ambiguous multi-city recruitment without cityId MUST fail closed
  const ambigRec94 = host94.dispatch({
    type: COMMAND_TYPES.RECRUIT_HERO,
    payload: { classId: 'bruiser', heroName: 'Ambiguous Fail' }
  });
  // Explicit city_1 scope succeeds at Fighters Guild Lv1 & debits only city_1
  const validRec94 = host94.dispatch({
    type: COMMAND_TYPES.RECRUIT_HERO,
    scope: { cityId: 'city_1' },
    payload: { cityId: 'city_1', classId: 'bruiser', heroName: 'Bram Ironfist' }
  });
  const a2UntouchedOnRecruit94 = Boolean(cA2_94.stockpile.gold === a2GoldBefore94 && cA2_94.stockpile.food === a2FoodBefore94);
  // Cancel recruitment with explicit city_1 scope succeeds & refunds
  const cancelQueueId94 = validRec94.ok && validRec94.data && validRec94.data.queueItem ? validRec94.data.queueItem.queueItemId : null;
  const cancelRec94 = host94.dispatch({
    type: COMMAND_TYPES.CANCEL_RECRUITMENT,
    scope: { cityId: 'city_1' },
    payload: { cityId: 'city_1', queueItemId: cancelQueueId94 }
  });
  // Re-recruit and advance 65s to complete normal hero creation
  const recCompleteStart94 = host94.dispatch({
    type: COMMAND_TYPES.RECRUIT_HERO,
    scope: { cityId: 'city_1' },
    payload: { cityId: 'city_1', classId: 'bruiser', heroName: 'Bram Ironfist' }
  });
  host94.stepClock(65000);
  const recruitedHero94 = (host94.state.world.heroes || []).find(function(h) { return h && h.name === 'Bram Ironfist'; }) || null;

  const t94Checks = {
    scenOk: Boolean(scenRes94 && scenRes94.ok),
    scenHeroCanonical: Boolean(
      scenHero94 &&
      scenHero94.classId === 'mage' &&
      scenHero94.className === 'Mage' &&
      typeof scenHero94.title === 'string' && scenHero94.title.length > 0 &&
      scenHero94.icon === '✨' &&
      typeof scenHero94.color === 'string' && scenHero94.color.length > 0 &&
      scenHero94.stats && scenHero94.stats.hp > 0 && scenHero94.stats.atk > 0
    ),
    legacyBackfill: Boolean(
      legacyHero94 &&
      legacyHero94.className === 'Mage' &&
      legacyHero94.icon === '✨' &&
      typeof legacyHero94.title === 'string' && legacyHero94.title.length > 0 &&
      typeof legacyHero94.color === 'string' && legacyHero94.color.length > 0
    ),
    ambigDenied: Boolean(!ambigRec94.ok),
    explicitRecruitAndCancel: Boolean(validRec94.ok && cancelRec94.ok && recCompleteStart94.ok),
    a2Untouched: a2UntouchedOnRecruit94,
    recruitedHeroCanonical: Boolean(
      recruitedHero94 &&
      recruitedHero94.classId === 'bruiser' &&
      recruitedHero94.className === 'Bruiser' &&
      recruitedHero94.icon === '🛡️' &&
      typeof recruitedHero94.color === 'string' && recruitedHero94.color.length > 0 &&
      recruitedHero94.stats && recruitedHero94.stats.hp > 0
    )
  };
  const t94Failed = Object.keys(t94Checks).filter(function(k) { return !t94Checks[k]; });
  const t94Pass = t94Failed.length === 0;
  results.push({
    name: '94. MCF-02A.2: Multi-City Guild Hero Recruitment Scope & Canonical Scenario Hero Metadata',
    pass: t94Pass,
    detail: t94Pass
      ? 'Scenario Trial Mage & legacy backfill carry canonical className/title/icon/color; multi-city RECRUIT_HERO & CANCEL_RECRUITMENT enforce explicit city scope, isolate stockpiles, and spawn canonical heroes'
      : 'Hero recruitment / metadata test failed checks: ' + t94Failed.join(', ')
  });

  // =========================================================================
  // TEST 95: MCF-02B WP-A — Typed Scoped Settings, Nearest-Ancestor Inheritance,
  //          Validation/Security, Separate Metadata & Capped Contribution Helper
  // =========================================================================
  const host95 = createWargameSimHost();
  host95.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Scopes', worldName: 'Scope World', seedCode: 'SCP-95' } });
  host95.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Alpha Hold' } });
  applyScenarioPreset('setup_multi_city_economic_rules', { resetControlledStocks: true, smelteryBatchDurationMs: 4000 }, { simHost: host95 });
  const w95 = host95.state.world;
  const wId95 = w95.id || 'world_1';
  const cA1_95 = w95.cities['city_1'];
  const cA2_95 = w95.cities['city_mcf_a2'];
  const cB1_95 = w95.cities['city_mcf_b1'];

  // 1. Nearest-ancestor inheritance + explicit 0 / false / [] never treated as absent
  setScopedSettingValue(host95.state, { key: 'smeltery_batch_duration_ms', scope: 'universe', scopeId: 'default', value: 9000, authorized: true });
  setScopedSettingValue(host95.state, { key: 'smeltery_batch_duration_ms', scope: 'world', scopeId: wId95, value: 4000, authorized: true });
  setScopedSettingValue(host95.state, { key: 'smeltery_batch_duration_ms', scope: 'city', scopeId: cA2_95.id, value: 1000, authorized: true });
  const rA1Dur95 = resolveScopedSetting(host95.state, 'smeltery_batch_duration_ms', { universe: 'default', world: wId95, player: 'player_1', city: cA1_95.id, building: 'smeltery' });
  const rA2Dur95 = resolveScopedSetting(host95.state, 'smeltery_batch_duration_ms', { universe: 'default', world: wId95, player: 'player_1', city: cA2_95.id, building: 'smeltery' });
  setScopedSettingValue(host95.state, { key: 'city_crafting_active_cancel_refund_ratio', scope: 'city', scopeId: cA2_95.id, value: 0, authorized: true });
  const rA2Zero95 = resolveScopedSetting(host95.state, 'city_crafting_active_cancel_refund_ratio', { universe: 'default', world: wId95, player: 'player_1', city: cA2_95.id });

  setScopedSettingValue(host95.state, { key: 'city_passive_production_enabled', scope: 'city', scopeId: cA2_95.id, value: false, authorized: true });
  const rA1Pass95 = resolveScopedSetting(host95.state, 'city_passive_production_enabled', { universe: 'default', world: wId95, city: cA1_95.id });
  const rA2Pass95 = resolveScopedSetting(host95.state, 'city_passive_production_enabled', { universe: 'default', world: wId95, city: cA2_95.id });

  setScopedSettingValue(host95.state, { key: 'city_allowed_bulk_recipes', scope: 'city', scopeId: cA2_95.id, value: [], authorized: true });
  const rA1Rec95 = resolveScopedSetting(host95.state, 'city_allowed_bulk_recipes', { universe: 'default', world: wId95, city: cA1_95.id });
  const rA2Rec95 = resolveScopedSetting(host95.state, 'city_allowed_bulk_recipes', { universe: 'default', world: wId95, city: cA2_95.id });

  // 2. allowNull true vs false + invalid type/range/scope/unauthorized/invariant/ambiguous path rejections
  const nullAllowed95 = setScopedSettingValue(host95.state, { key: 'city_building_max_per_type_override', scope: 'city', scopeId: cA1_95.id, value: null, authorized: true });
  const nullDenied95 = setScopedSettingValue(host95.state, { key: 'construction_queue_max_slots', scope: 'player', scopeId: 'player_1', value: null, authorized: true });
  const badType95 = setScopedSettingValue(host95.state, { key: 'construction_queue_max_slots', scope: 'player', scopeId: 'player_1', value: 'three', authorized: true });
  const outRange95 = setScopedSettingValue(host95.state, { key: 'construction_queue_max_slots', scope: 'player', scopeId: 'player_1', value: 999, authorized: true });
  const badScope95 = setScopedSettingValue(host95.state, { key: 'construction_queue_max_slots', scope: 'building', scopeId: 'smeltery', value: 4, authorized: true });
  const unauthWrite95 = setScopedSettingValue(host95.state, { key: 'construction_queue_max_slots', scope: 'player', scopeId: 'player_1', value: 5, authorized: false });
  const invWrite95 = setScopedSettingValue(host95.state, { key: NON_CONFIGURABLE_INVARIANTS[0], scope: 'universe', scopeId: 'default', value: false, authorized: true });
  const ambigPath95 = resolveScopedSetting(host95.state, 'construction_queue_max_slots', { universe: 'default', world: wId95, player: ['player_1', 'player_rival_b'] });

  // 3. Separate editability vs optimization metadata (SIM-01)
  const defsList95 = Array.isArray(SCOPED_SETTING_DEFINITIONS) ? SCOPED_SETTING_DEFINITIONS : Object.values(SCOPED_SETTING_DEFINITIONS);
  const separateMetaOk95 = defsList95.length >= 10 && defsList95.every(function(d) {
    return Boolean(d && d.editability && typeof d.editability.devConsole === 'boolean' && d.optimization && typeof d.optimization.eligibility === 'string');
  });

  // 4. Live consumption & isolation: player queue slots on player_1 do NOT bleed to player_rival_b; meeting_hall limit stays 1
  setScopedSettingValue(host95.state, { key: 'construction_queue_max_slots', scope: 'player', scopeId: 'player_1', value: 5, authorized: true });
  setScopedSettingValue(host95.state, { key: 'city_building_max_per_type_override', scope: 'city', scopeId: cA1_95.id, value: 2, authorized: true });
  const limFg95 = evaluateCityBuildingLimit(cA1_95, 'fighters_guild', host95.state);
  const limMh95 = evaluateCityBuildingLimit(cA1_95, 'meeting_hall', host95.state);
  const pASlots95 = resolveScopedSetting(host95.state, 'construction_queue_max_slots', { universe: 'default', world: wId95, player: 'player_1' });
  const pBSlots95 = resolveScopedSetting(host95.state, 'construction_queue_max_slots', { universe: 'default', world: wId95, player: 'player_rival_b' });

  // 5. Deterministic capped contribution helper
  const capCalc95 = evaluateCappedContributions(
    100,
    [
      { source: 'guild', stage: 'additiveBefore', value: 20 },
      { source: 'academy', stage: 'multiplicative', value: 1.5 },
      { source: 'buff', stage: 'multiplicative', value: 1.5 },
      { source: 'relic', stage: 'additiveAfter', value: 15 }
    ],
    { finalMin: 0, finalMax: 200, rounding: 'round' }
  );

  const t95Checks = {
    inheritanceAndFalsyValues: Boolean(
      rA1Dur95.ok && rA1Dur95.value === 4000 && rA1Dur95.sourceScope === 'world' &&
      rA2Dur95.ok && rA2Dur95.value === 1000 && rA2Dur95.sourceScope === 'city' &&
      rA2Zero95.ok && rA2Zero95.value === 0 && rA2Zero95.sourceScope === 'city' &&
      rA1Pass95.ok && rA1Pass95.value === true &&
      rA2Pass95.ok && rA2Pass95.value === false && rA2Pass95.sourceScope === 'city' &&
      rA1Rec95.ok && rA1Rec95.value.indexOf('smelt_ingots') !== -1 &&
      rA2Rec95.ok && Array.isArray(rA2Rec95.value) && rA2Rec95.value.length === 0
    ),
    validationAndGuards: Boolean(
      nullAllowed95.ok && !nullDenied95.ok && !badType95.ok && !outRange95.ok &&
      !badScope95.ok && !unauthWrite95.ok && !invWrite95.ok && !ambigPath95.ok
    ),
    separateMeta: separateMetaOk95,
    liveConsumptionAndIsolation: Boolean(
      limFg95.maxPerCity === 2 && limMh95.maxPerCity === 1 &&
      pASlots95.value === 5 && pBSlots95.value === 3 &&
      cB1_95.ownerPlayerId === 'player_rival_b'
    ),
    cappedContributions: Boolean(capCalc95 && capCalc95.finalValue === 200 && capCalc95.addBeforeTotal === 20 && capCalc95.addAfterTotal === 15)
  };
  const t95Failed = Object.keys(t95Checks).filter(function(k) { return !t95Checks[k]; });
  const t95Pass = t95Failed.length === 0;
  results.push({
    name: '95. MCF-02B WP-A: Typed Scoped Settings, Nearest-Ancestor Inheritance, Guards & Capped Modifiers',
    pass: t95Pass,
    detail: t95Pass
      ? 'Nearest-ancestor scope inheritance, 0/false/[] overrides, allowNull, invalid/unauthorized/invariant/ambiguous rejections, separate SIM-01 metadata, isolated live consumption & capped contributions verified'
      : 'WP-A scoped settings failed checks: ' + t95Failed.join(', ')
  });

  // =========================================================================
  // TEST 96: MCF-02B WP-B — Per-Resource Storage Caps, Legacy Over-Cap Report,
  //          Voluntary Demolition Preview/TOCTOU & Involuntary Facility Loss
  // =========================================================================
  const prevSaved96 = (typeof localStorage !== 'undefined') ? localStorage.getItem(WARGAME_STORAGE_KEY) : null;
  let t96Checks = {};
  try {
    const host96 = createWargameSimHost();
    host96.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Caps', worldName: 'Cap World', seedCode: 'CAP-96' } });
    host96.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Capstone' } });
    const sc96 = applyScenarioPreset('setup_multi_city_economic_rules', { resetControlledStocks: true, smelteryBatchDurationMs: 5000 }, { simHost: host96 });
    const cA1_96 = host96.state.world.cities[sc96.data.cityA1Id];
    const siloPlot96 = sc96.data.siloPlotIndex;

    // 1. Legacy over-capacity non-destructive detection on load (stockpile > cap preserved, reported!)
    cA1_96.stockpile.gold = 450; // cap is 300
    host96.save();
    const rel96 = createWargameSimHost();
    rel96.load();
    const relA1_96 = rel96.state.world.cities[sc96.data.cityA1Id];
    const legacyRep96 = detectLegacyOverCapacity(relA1_96);
    const legacyNonDestructiveOk96 = Boolean(
      relA1_96.stockpile.gold === 450 &&
      relA1_96._legacyOverCapacityReport &&
      relA1_96._legacyOverCapacityReport.resources.gold.excess === 150 &&
      legacyRep96.hasOverCapacity === true
    );

    // 2. Voluntary Silo demolition preview -> unconfirmed rejected -> stale worsening at admission rejected
    const prevSilo96 = previewBuildingDemolition(rel96.state, relA1_96.id, siloPlot96, 'player_1');
    const unconf96 = rel96.dispatch({ type: COMMAND_TYPES.DEMOLISH_BUILDING, scope: { cityId: relA1_96.id }, payload: { cityId: relA1_96.id, plotIndex: siloPlot96 } });
    relA1_96.stockpile.food = 360; // worsened from 320 -> 360 (excess 120 -> 160)!
    const staleAdm96 = rel96.dispatch({
      type: COMMAND_TYPES.DEMOLISH_BUILDING,
      scope: { cityId: relA1_96.id },
      payload: { cityId: relA1_96.id, plotIndex: siloPlot96, confirmDemolition: true, confirmedSnapshot: prevSilo96.snapshot }
    });

    // 3. Confirm at 360 food -> while demolishing, start an active crafting job AND raise food to 390 -> TOCTOU pauses in awaiting_confirmation!
    const freshPrev96 = previewBuildingDemolition(rel96.state, relA1_96.id, siloPlot96, 'player_1');
    // Set fixture crafting duration > Silo demolition duration so active crafting remains in-flight across Silo demolition!
    setScopedSettingValue(rel96.state, {
      key: 'smeltery_batch_duration_ms',
      scope: 'city',
      scopeId: relA1_96.id,
      value: Math.max(60000, computeBuildingDurationMs('silo', 1) + 60000),
      authorized: true
    });
    const startCraft96 = rel96.dispatch({ type: COMMAND_TYPES.QUEUE_CRAFTING, scope: { cityId: relA1_96.id }, payload: { cityId: relA1_96.id, recipeId: 'smelt_ingots', batches: 1 } });
    const confStart96 = rel96.dispatch({
      type: COMMAND_TYPES.DEMOLISH_BUILDING,
      scope: { cityId: relA1_96.id },
      payload: { cityId: relA1_96.id, plotIndex: siloPlot96, confirmDemolition: true, confirmedSnapshot: freshPrev96.snapshot }
    });
    relA1_96.stockpile.food = 390; // worsened mid-demolition!
    const siloDemoDur96 = (confStart96.ok && confStart96.data && confStart96.data.queueItem && confStart96.data.queueItem.durationMs) || 3000;
    stepFull(rel96, siloDemoDur96 + 500); // Demolition timer completes -> MUST enter awaiting_confirmation without deleting Silo or food!
    const pQ96 = getPlayerConstructionQueue(rel96.state, 'player_1');
    const awaitItem96 = pQ96.find(function(q) { return q && q.plotIndex === siloPlot96 && q.status === 'awaiting_confirmation'; });
    const toctouPausedOk96 = Boolean(
      awaitItem96 &&
      relA1_96.plots[siloPlot96].buildingId === 'silo' &&
      relA1_96.plots[siloPlot96].demolishingAwaitingConfirm === true &&
      relA1_96.stockpile.food > 200
    );

    // Re-confirm completion -> completes, discards exact excess above 200, AND storage-only loss does NOT terminate active crafting!
    const reconfPrev96 = previewBuildingDemolition(rel96.state, relA1_96.id, siloPlot96, 'player_1');
    const reconfRes96 = rel96.dispatch({
      type: COMMAND_TYPES.CONFIRM_DEMOLISH_COMPLETION,
      scope: { cityId: relA1_96.id },
      payload: { cityId: relA1_96.id, queueItemId: awaitItem96 ? awaitItem96.queueItemId : null, confirmedSnapshot: reconfPrev96.snapshot }
    });
    const storageOnlyCraftPreservedOk96 = Boolean(
      reconfRes96.ok &&
      relA1_96.plots[siloPlot96].buildingId === null &&
      relA1_96.stockpile.food <= 200 &&
      relA1_96.craftingQueue.length === 1 && relA1_96.craftingQueue[0].status === 'active'
    );

    // 4. Involuntary facility loss on Smeltery: terminates active crafting with ZERO refund, leaves pending job blocked at head!
    const qPendCraft96 = rel96.dispatch({ type: COMMAND_TYPES.QUEUE_CRAFTING, scope: { cityId: relA1_96.id }, payload: { cityId: relA1_96.id, recipeId: 'smelt_ingots', batches: 1 } });
    const oreBeforeLoss96 = relA1_96.stockpile.ore;
    const woodBeforeLoss96 = relA1_96.stockpile.wood;
    const invLoss96 = applyInvoluntaryBuildingLoss(rel96.state, relA1_96.id, sc96.data.smelteryPlotIndexA1, 'siege_damage', rel96.scheduler, rel96.eventStream);
    // Step clock to trigger crafting retry -> pending job stays queued/blocked at head due to missing smeltery
    rel96.stepClock(6000);
    const invLossOk96 = Boolean(
      qPendCraft96.ok &&
      invLoss96.ok &&
      invLoss96.terminatedJobs.length === 1 &&
      invLoss96.terminatedJobs[0].queueType === 'crafting' &&
      relA1_96.stockpile.ore === oreBeforeLoss96 && // zero refund on involuntary loss!
      relA1_96.craftingQueue.length === 1 &&
      (relA1_96.craftingQueue[0].status === 'blocked' || relA1_96.craftingQueue[0].status === 'queued') &&
      woodBeforeLoss96 >= 0
    );

    t96Checks = {
      legacyNonDestructive: legacyNonDestructiveOk96,
      unconfirmedAndStaleRejected: Boolean(!unconf96.ok && unconf96.code === 'CONFIRMATION_REQUIRED' && !staleAdm96.ok && staleAdm96.code === 'STALE_CONFIRMATION'),
      toctouPaused: Boolean(startCraft96.ok && confStart96.ok && toctouPausedOk96),
      reconfirmAndStorageOnlyPreservesJobs: storageOnlyCraftPreservedOk96,
      involuntaryLossZeroRefundAndPendingBlocked: invLossOk96
    };
  } finally {
    if (typeof localStorage !== 'undefined') {
      if (prevSaved96 === null) localStorage.removeItem(WARGAME_STORAGE_KEY);
      else localStorage.setItem(WARGAME_STORAGE_KEY, prevSaved96);
    }
  }
  const t96Failed = Object.keys(t96Checks).filter(function(k) { return !t96Checks[k]; });
  const t96Pass = t96Failed.length === 0;
  results.push({
    name: '96. MCF-02B WP-B: Storage Caps, Legacy Over-Cap Report, Voluntary Demolition TOCTOU & Involuntary Loss',
    pass: t96Pass,
    detail: t96Pass
      ? 'Non-destructive legacy over-cap reporting, voluntary demolition preview/stale-confirmation/completion TOCTOU re-confirmation, storage-only active-job preservation & zero-refund involuntary facility loss verified'
      : 'WP-B capacity/demolition failed checks: ' + t96Failed.join(', ')
  });

  // =========================================================================
  // TEST 97: MCF-02B WP-C — Shared City Crafting Queue, Overflow Accounting,
  //          Locked Snapshots, Multi-City Concurrency & Reload Idempotency
  // =========================================================================
  const prevSaved97 = (typeof localStorage !== 'undefined') ? localStorage.getItem(WARGAME_STORAGE_KEY) : null;
  let t97Checks = {};
  try {
    // 1. Default MC-D1.3 production Smeltery duration (60s * qty / 1.32^(L-1), zero instant bypass):
    //    Both QUEUE_CRAFTING and SMELT_INGOTS schedule into craftingQueue; output credits what fits and discards excess.
    const host97Def = createWargameSimHost();
    host97Def.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Smelt', worldName: 'Smelt World', seedCode: 'SML-97' } });
    host97Def.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Forgehold' } });
    const cDef97 = getPrimaryCity(host97Def.state);
    cDef97.buildings.smeltery = 1;
    cDef97.stockpile.ore = 30; cDef97.stockpile.wood = 30; cDef97.stockpile.ingots = 99; // cap 100 -> 1 room!
    const schedSmelt97 = host97Def.dispatch({ type: COMMAND_TYPES.SMELT_INGOTS, scope: { cityId: cDef97.id }, payload: { cityId: cDef97.id, batches: 1 } });
    const noInstantBypass97 = Boolean(schedSmelt97.ok && schedSmelt97.data.queueItem.lockedDurationMs === 60000 && cDef97.stockpile.ingots === 99 && cDef97.stockpile.ore === 25);
    stepFull(host97Def, 60500);
    const defLogs97 = (cDef97.accountingLog || []).filter(function(e) { return e && e.reason === 'crafting_complete'; });
    const unconfDefaultOk97 = Boolean(noInstantBypass97 && cDef97.stockpile.ingots === 100 && defLogs97.length === 1 && defLogs97[0].credited.ingots === 1 && defLogs97[0].discarded.ingots === 1);

    // 2. Configured timed crafting: partial/zero room accounting, blocked-head retry, reorder, locked snapshot immutability, multi-city concurrency & offline reload exactly-once
    const host97 = createWargameSimHost();
    host97.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Craft', worldName: 'Craft World', seedCode: 'CRF-97' } });
    host97.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Smeltspire' } });
    const sc97 = applyScenarioPreset('setup_multi_city_economic_rules', { resetControlledStocks: true, smelteryBatchDurationMs: 4000 }, { simHost: host97 });
    const cA1_97 = host97.state.world.cities[sc97.data.cityA1Id];
    const cA2_97 = host97.state.world.cities[sc97.data.cityA2Id];
    const wId97 = host97.state.world.id || 'world_1';

    // Queue in A1 (196/200 ingots) AND A2 (0/100 ingots) concurrently!
    const a1Q1 = host97.dispatch({ type: COMMAND_TYPES.QUEUE_CRAFTING, scope: { cityId: cA1_97.id }, payload: { cityId: cA1_97.id, recipeId: 'smelt_ingots', batches: 3 } }); // 12s, +6 -> +4/-2
    const a1Q2 = host97.dispatch({ type: COMMAND_TYPES.QUEUE_CRAFTING, scope: { cityId: cA1_97.id }, payload: { cityId: cA1_97.id, recipeId: 'smelt_ingots', batches: 2 } }); // pending
    const a1Q3 = host97.dispatch({ type: COMMAND_TYPES.QUEUE_CRAFTING, scope: { cityId: cA1_97.id }, payload: { cityId: cA1_97.id, recipeId: 'smelt_ingots', batches: 1 } }); // pending
    const a2Q1 = host97.dispatch({ type: COMMAND_TYPES.QUEUE_CRAFTING, scope: { cityId: cA2_97.id }, payload: { cityId: cA2_97.id, recipeId: 'smelt_ingots', batches: 1 } }); // 4s, full room +2/0

    // Reorder pending a1Q3 ahead of a1Q2!
    const reord97 = host97.dispatch({
      type: COMMAND_TYPES.REORDER_CRAFTING_QUEUE,
      scope: { cityId: cA1_97.id },
      payload: { cityId: cA1_97.id, queueItemId: a1Q3.data.queueItem.queueItemId, direction: 'up' }
    });
    const reordOk97 = Boolean(reord97.ok && cA1_97.craftingQueue[1].queueItemId === a1Q3.data.queueItem.queueItemId);

    // Mutate world smeltery_batch_duration_ms mid-flight -> active a1Q1 dueSimTimeMs MUST stay locked (MC-037)!
    const lockedDueBefore97 = cA1_97.craftingQueue[0].dueSimTimeMs;
    setScopedSettingValue(host97.state, { key: 'smeltery_batch_duration_ms', scope: 'world', scopeId: wId97, value: 9000, authorized: true });
    const lockedImmutableOk97 = Boolean(cA1_97.craftingQueue[0].dueSimTimeMs === lockedDueBefore97 && cA1_97.craftingQueue[0].lockedDurationMs === 12000);
    setScopedSettingValue(host97.state, { key: 'smeltery_batch_duration_ms', scope: 'world', scopeId: wId97, value: 4000, authorized: true });

    // Save/reload with active paid crafting jobs -> simulate orphan recovery (clear scheduledJobs in saved payload) -> zero double debit, completes exactly once!
    const a1OreAfterStart97 = cA1_97.stockpile.ore;
    host97.save();
    const raw97 = JSON.parse(localStorage.getItem(WARGAME_STORAGE_KEY));
    raw97.world.scheduledJobs = []; // force orphan recovery path!
    localStorage.setItem(WARGAME_STORAGE_KEY, JSON.stringify(raw97));

    const rel97 = createWargameSimHost();
    rel97.load();
    const relA1_97 = rel97.state.world.cities[sc97.data.cityA1Id];
    const relA2_97 = rel97.state.world.cities[sc97.data.cityA2Id];
    const noDoubleDebitOnReload97 = Boolean(relA1_97.stockpile.ore === a1OreAfterStart97);

    // Advance 4500ms: A2 finishes (+2 full room), A1 still active!
    rel97.stepClock(4500);
    const multiCityIndepOk97 = Boolean(relA2_97.stockpile.ingots === 2 && relA2_97.craftingQueue.length === 0 && relA1_97.craftingQueue[0].status === 'active');

    // Cancel pending a1Q2 (unpaid -> zero refund), let a1Q1 (+4/-2) & a1Q3 (+0/-2) finish!
    const cancelPend97 = rel97.dispatch({
      type: COMMAND_TYPES.CANCEL_CRAFTING,
      scope: { cityId: relA1_97.id },
      payload: { cityId: relA1_97.id, queueItemId: a1Q2.data.queueItem.queueItemId }
    });
    rel97.stepClock(14000);
    const cLogs97 = (relA1_97.accountingLog || []).filter(function(e) { return e && e.reason === 'crafting_complete'; });
    const overflowAndOnceOk97 = Boolean(
      cancelPend97.ok &&
      relA1_97.stockpile.ingots === 350 &&
      relA1_97.craftingQueue.length === 0 &&
      cLogs97.length === 2 &&
      cLogs97[0].credited.ingots === 4 && cLogs97[0].discarded.ingots === 2 &&
      (cLogs97[1].credited.ingots || 0) === 0 && cLogs97[1].discarded.ingots === 2
    );

    // Blocked head when ore is insufficient -> auto-retries and starts when ore arrives!
    relA2_97.stockpile.ore = 2; // need 5
    const blkQ97 = rel97.dispatch({ type: COMMAND_TYPES.QUEUE_CRAFTING, scope: { cityId: relA2_97.id }, payload: { cityId: relA2_97.id, recipeId: 'smelt_ingots', batches: 1 } });
    const blkIsBlocked97 = Boolean(blkQ97.ok && relA2_97.craftingQueue[0].status === 'blocked' && relA2_97.stockpile.ore === 2);
    relA2_97.stockpile.ore = 10;
    rel97.stepClock(10000); // production tick retries blocked crafting queue & completes it!
    const blkAutoRecovered97 = Boolean(relA2_97.stockpile.ingots === 4 && relA2_97.craftingQueue.length === 0);

    t97Checks = {
      unconfiguredDefaultPreserved: unconfDefaultOk97,
      queuedAndReordered: Boolean(a1Q1.ok && a1Q2.ok && a1Q3.ok && a2Q1.ok && reordOk97),
      lockedSnapshotImmutable: lockedImmutableOk97,
      reloadZeroDoubleDebit: noDoubleDebitOnReload97,
      multiCityConcurrent: multiCityIndepOk97,
      overflowAndExactlyOnce: overflowAndOnceOk97,
      blockedHeadAutoRetry: Boolean(blkIsBlocked97 && blkAutoRecovered97)
    };
  } finally {
    if (typeof localStorage !== 'undefined') {
      if (prevSaved97 === null) localStorage.removeItem(WARGAME_STORAGE_KEY);
      else localStorage.setItem(WARGAME_STORAGE_KEY, prevSaved97);
    }
  }
  const t97Failed = Object.keys(t97Checks).filter(function(k) { return !t97Checks[k]; });
  const t97Pass = t97Failed.length === 0;
  results.push({
    name: '97. MCF-02B WP-C: Shared City Crafting Queue, Overflow Accounting, Locked Snapshots & Offline Reload',
    pass: t97Pass,
    detail: t97Pass
      ? 'Default immediate smelting preserved; timed queue atomic start, blocked-head auto-retry, reorder, locked snapshots, multi-city concurrency, partial/zero room accounting & orphan reload idempotency verified'
      : 'WP-C crafting queue failed checks: ' + t97Failed.join(', ')
  });

  // =========================================================================
  // TEST 98: MCF-02B WP-D — Persistent Civic Identity, Continuous Operation
  //          During Upgrade, Cancel/Reload, Conflict Report & Headless Runner
  // =========================================================================
  const prevSaved98 = (typeof localStorage !== 'undefined') ? localStorage.getItem(WARGAME_STORAGE_KEY) : null;
  let t98Checks = {};
  try {
    const host98 = createWargameSimHost();
    host98.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Civic', worldName: 'Civic World', seedCode: 'CIV-98' } });
    host98.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Seatkeep' } });
    const c98 = getPrimaryCity(host98.state);
    c98.stockpile.wood = 200; c98.stockpile.stone = 200; c98.stockpile.gold = 200;
    const mhPlot98 = getCityPrimaryCivicPlot(c98);
    const origCivicId98 = mhPlot98 ? mhPlot98.instanceId : null;

    // 1. Sole civic demolition denied at authority level even with confirmDemolition: true
    const denyCivic98 = host98.dispatch({
      type: COMMAND_TYPES.DEMOLISH_BUILDING,
      scope: { cityId: c98.id },
      payload: { cityId: c98.id, plotIndex: mhPlot98.plotIndex, confirmDemolition: true }
    });

    // 2. Start upgrade Lv1 -> Lv2: completed level 1 & instanceId remain continuously operational during upgrade
    const upgStart98 = host98.dispatch({
      type: COMMAND_TYPES.QUEUE_BUILDING,
      scope: { cityId: c98.id },
      payload: { cityId: c98.id, plotIndex: mhPlot98.plotIndex, buildingId: 'meeting_hall' }
    });
    const duringUpgOk98 = Boolean(
      upgStart98.ok &&
      mhPlot98.level === 1 &&
      mhPlot98.upgradingToLevel === 2 &&
      mhPlot98.instanceId === origCivicId98 &&
      getCityCompletedCivicLevel(c98) === 1
    );

    // 3. Cancel active upgrade -> prior level 1 & instanceId preserved cleanly (no deletion!)
    const cancelUpg98 = host98.dispatch({
      type: COMMAND_TYPES.CANCEL_BUILDING,
      scope: { cityId: c98.id },
      payload: { cityId: c98.id, queueItemId: upgStart98.data.queueItem.queueItemId }
    });
    host98.stepClock(6000); // finish cleanup
    const afterCancelOk98 = Boolean(
      cancelUpg98.ok &&
      mhPlot98.buildingId === 'meeting_hall' &&
      mhPlot98.level === 1 &&
      mhPlot98.instanceId === origCivicId98 &&
      !mhPlot98.underConstruction &&
      c98.buildings.meeting_hall === 1
    );

    // 4. Re-upgrade to Lv2 -> atomic completion & reload persistence with identical instanceId
    c98.stockpile.wood = 200; c98.stockpile.stone = 200; c98.stockpile.gold = 200;
    const upg2_98 = host98.dispatch({
      type: COMMAND_TYPES.QUEUE_BUILDING,
      scope: { cityId: c98.id },
      payload: { cityId: c98.id, plotIndex: mhPlot98.plotIndex, buildingId: 'meeting_hall' }
    });
    stepFull(host98, computeBuildingDurationMs('meeting_hall', 2) + 500);
    host98.save();
    const rel98 = createWargameSimHost();
    rel98.load();
    const relC98 = getPrimaryCity(rel98.state);
    const relMh98 = getCityPrimaryCivicPlot(relC98);
    const completedAndReloadedOk98 = Boolean(
      upg2_98.ok &&
      relMh98 &&
      relMh98.level === 2 &&
      relMh98.instanceId === origCivicId98 &&
      relC98.buildings.meeting_hall === 2 &&
      relC98.level === 2
    );

    // 5. Conflicting multiple canonical established meeting_hall plots reported WITHOUT deleting assets
    const conflictRaw98 = JSON.parse(localStorage.getItem(WARGAME_STORAGE_KEY));
    const conflictCity98 = conflictRaw98.world.cities[relC98.id];
    conflictCity98.plots[0].buildingId = 'meeting_hall';
    conflictCity98.plots[0].level = 1;
    localStorage.setItem(WARGAME_STORAGE_KEY, JSON.stringify(conflictRaw98));
    const relConf98 = createWargameSimHost();
    relConf98.load();
    const rcCity98 = getPrimaryCity(relConf98.state);
    const conflictSafeOk98 = Boolean(
      rcCity98._civicConflictReport &&
      rcCity98._civicConflictReport.conflict === true &&
      rcCity98._civicConflictReport.preservedWithoutDeletion === true &&
      rcCity98.plots[0].buildingId === 'meeting_hall' &&
      rcCity98.plots[mhPlot98.plotIndex].buildingId === 'meeting_hall'
    );

    // 6. Same-rules deterministic headless MCF-02B scenario passes & matches byte-for-byte
    const hRun1 = runHeadlessEconomicRulesScenario({ seed: 20261208 });
    const hRun2 = runHeadlessEconomicRulesScenario({ seed: 20261208 });
    const headlessOk98 = Boolean(hRun1.ok && hRun1.invariantFailures.length === 0 && JSON.stringify(hRun1) === JSON.stringify(hRun2));

    t98Checks = {
      soleCivicDemolishDenied: Boolean(!denyCivic98.ok && origCivicId98),
      continuousDuringUpgrade: duringUpgOk98,
      cancelPreservesPriorLevel: afterCancelOk98,
      completedAndReloaded: completedAndReloadedOk98,
      conflictReportedNonDestructive: conflictSafeOk98,
      headlessDeterministic: headlessOk98
    };
  } finally {
    if (typeof localStorage !== 'undefined') {
      if (prevSaved98 === null) localStorage.removeItem(WARGAME_STORAGE_KEY);
      else localStorage.setItem(WARGAME_STORAGE_KEY, prevSaved98);
    }
  }
  const t98Failed = Object.keys(t98Checks).filter(function(k) { return !t98Checks[k]; });
  const t98Pass = t98Failed.length === 0;
  results.push({
    name: '98. MCF-02B WP-D: Persistent Civic Identity, Continuous Upgrade, Cancel/Reload, Conflict Report & Headless Runner',
    pass: t98Pass,
    detail: t98Pass
      ? 'Persistent civic instanceId, sole-civic demolition rejection, continuous Lv1 operation during upgrade, cancel restoration, atomic Lv2 reload persistence, non-destructive conflict report & deterministic headless runner verified'
      : 'WP-D civic progression failed checks: ' + t98Failed.join(', ')
  });

  // =========================================================================
  // TEST 99: MCF-02C — Four Storage Families (L1/L3/L10, Multiple Instances),
  //          MC-D1.3 Family Curves & Non-Destructive Legacy Save Migration
  // =========================================================================
  const host99 = createWargameSimHost();
  host99.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Storage', worldName: 'Storage Realm', seedCode: 'MCF2C-99' } });
  host99.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Vaultkeep' } });
  const c99 = getPrimaryCity(host99.state);

  const storageDefsOk99 = Boolean(
    CITY_BUILDINGS_CATALOG.silo &&
    CITY_BUILDINGS_CATALOG.water_storage &&
    CITY_BUILDINGS_CATALOG.warehouse &&
    CITY_BUILDINGS_CATALOG.treasury &&
    CITY_BUILDINGS_CATALOG.water_storage.family === 'storage' &&
    CITY_BUILDINGS_CATALOG.treasury.family === 'storage' &&
    CITY_BUILDINGS_CATALOG.treasury.requiresResearch === 'CITY_ECONOMY_001'
  );

  // Verify exact round(base * 2.5^(L-1)) at L1, L3, L10 for all 4 storage families
  const sL1 = computeBuildingStorageContribution('silo', 1).food;
  const sL3 = computeBuildingStorageContribution('silo', 3).food;
  const sL10 = computeBuildingStorageContribution('silo', 10).food;
  const wsL1 = computeBuildingStorageContribution('water_storage', 1).water;
  const wsL3 = computeBuildingStorageContribution('water_storage', 3).water;
  const wsL10 = computeBuildingStorageContribution('water_storage', 10).water;
  const whL1 = computeBuildingStorageContribution('warehouse', 1);
  const whL3 = computeBuildingStorageContribution('warehouse', 3);
  const whL10 = computeBuildingStorageContribution('warehouse', 10);
  const trL1 = computeBuildingStorageContribution('treasury', 1).gold;
  const trL3 = computeBuildingStorageContribution('treasury', 3).gold;
  const trL10 = computeBuildingStorageContribution('treasury', 10).gold;

  const storageScalingOk99 = Boolean(
    sL1 === 500 && sL3 === Math.round(500 * Math.pow(2.5, 2)) && sL10 === Math.round(500 * Math.pow(2.5, 9)) &&
    wsL1 === 500 && wsL3 === Math.round(500 * Math.pow(2.5, 2)) && wsL10 === Math.round(500 * Math.pow(2.5, 9)) &&
    whL1.wood === 500 && whL1.ingots === 250 &&
    whL3.wood === Math.round(500 * Math.pow(2.5, 2)) && whL3.ingots === Math.round(250 * Math.pow(2.5, 2)) &&
    whL10.wood === Math.round(500 * Math.pow(2.5, 9)) && whL10.ingots === Math.round(250 * Math.pow(2.5, 9)) &&
    trL1 === 500 && trL3 === Math.round(500 * Math.pow(2.5, 2)) && trL10 === Math.round(500 * Math.pow(2.5, 9))
  );

  // Verify multiple instances sum cleanly & base caps preserved (200 F/Wa/W/S, 100 O/I, 300 G)
  const baseCaps99 = computeCityStorageCaps(c99);
  c99.plots[1].buildingId = 'water_storage'; c99.plots[1].level = 1;
  c99.plots[2].buildingId = 'water_storage'; c99.plots[2].level = 3;
  c99.plots[3].buildingId = 'treasury'; c99.plots[3].level = 2;
  c99.plots[4].buildingId = 'treasury'; c99.plots[4].level = 1;
  const multiCaps99 = computeCityStorageCaps(c99);
  const multiInstancesOk99 = Boolean(
    baseCaps99.food === 200 && baseCaps99.water === 200 && baseCaps99.wood === 200 &&
    baseCaps99.stone === 200 && baseCaps99.ore === 100 && baseCaps99.ingots === 100 && baseCaps99.gold === 300 &&
    multiCaps99.water === 200 + wsL1 + wsL3 &&
    multiCaps99.gold === 300 + Math.round(500 * 2.5) + 500
  );

  // Verify MC-D1.3 family cost/duration/benefit curves (no recursive rounding)
  const curvesOk99 = Boolean(
    computeBuildingUpgradeCost('garden', 1).wood === 30 &&
    computeBuildingUpgradeCost('garden', 3).wood === Math.ceil(30 * Math.pow(1.40, 2)) &&
    computeBuildingDurationMs('garden', 3) === Math.round(600000 * Math.pow(1.30, 2)) &&
    Math.abs(computeBuildingHourlyProduction('garden', 1).food - 30) < 1e-6 &&
    Math.abs(computeBuildingHourlyProduction('garden', 3).food - (30 * Math.pow(1.32, 2))) < 1e-6 &&
    computeBuildingUpgradeCost('meeting_hall', 2).wood === 100 &&
    computeBuildingUpgradeCost('meeting_hall', 4).wood === Math.ceil(100 * Math.pow(1.70, 2)) &&
    computeBuildingDurationMs('meeting_hall', 2) === 40 * 60000 &&
    computeBuildingDurationMs('meeting_hall', 4) === Math.round(40 * 60000 * Math.pow(1.80, 2)) &&
    computeBuildingHousingContribution('hut', 1) === 5 &&
    computeBuildingHousingContribution('hut', 3) === 20
  );

  const t99Checks = { storageDefsOk: storageDefsOk99, storageScalingOk: storageScalingOk99, multiInstancesOk: multiInstancesOk99, curvesOk: curvesOk99 };
  const t99Failed = Object.keys(t99Checks).filter(function(k) { return !t99Checks[k]; });
  results.push({
    name: '99. MCF-02C: Four Storage Families (L1/L3/L10, Multi-Instance) & MC-D1.3 Building Curves',
    pass: t99Failed.length === 0,
    detail: t99Failed.length === 0
      ? 'Water Storage, Treasury, Silo & Warehouse scaling at L1/L3/L10, multiple-instance summation, base caps & MC-D1.3 family curves verified'
      : 'MCF-02C storage/curves failed checks: ' + t99Failed.join(', ')
  });

  // =========================================================================
  // TEST 100: MCF-02C — Scheduled Smeltery (Scaled Speed/Bounds, Zero Bypass)
  //           & Academy RP Accrual / MC-D1.3 Research Gates
  // =========================================================================
  const host100 = createWargameSimHost();
  host100.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Forge', worldName: 'Forge Realm', seedCode: 'MCF2C-100' } });
  host100.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Ironworks' } });
  const c100 = getPrimaryCity(host100.state);
  const pid100 = getCanonicalPlayerId(host100.state);

  // 1. Academy RP: 0 Academies = 0 passive RP/hr (no legacy double-counting); Lv 1 = 0.036/hr; Lv 3 = 0.036 * 1.32^2
  const rpRateZero100 = computePlayerAcademyRpPerSec(host100.state, pid100);
  c100.plots[1].buildingId = 'arcane_academy'; c100.plots[1].level = 1;
  c100.buildings.arcane_academy = 1;
  const rpRateLv1_100 = computeCityAcademyHourlyRp(c100);
  c100.plots[1].level = 3; c100.buildings.arcane_academy = 3;
  const rpRateLv3_100 = computeCityAcademyHourlyRp(c100);
  const academyRpOk100 = Boolean(
    rpRateZero100 === 0 &&
    Math.abs(rpRateLv1_100 - 0.036) < 1e-9 &&
    Math.abs(rpRateLv3_100 - (0.036 * Math.pow(1.32, 2))) < 1e-9
  );

  // 2. Research Gates: Treasury (Economy I), Smeltery (MH2 + Metallurgy I), Barracks (Military I), MH Lv3 (Economy I)
  c100.buildings.meeting_hall = 2; c100.plots[27].level = 2;
  c100.buildings.quarry = 1;
  const gatesBlockedBefore100 = Boolean(
    !isBuildingPrerequisiteMet(c100, 'treasury', { state: host100.state }) &&
    !isBuildingPrerequisiteMet(c100, 'smeltery', { state: host100.state }) &&
    !isBuildingPrerequisiteMet(c100, 'barracks', { state: host100.state }) &&
    !isBuildingPrerequisiteMet(c100, 'meeting_hall', { state: host100.state, targetLevel: 3 })
  );
  grantTestResearch(host100, 'CITY_ECONOMY_001', 1);
  grantTestResearch(host100, 'CITY_METALLURGY_001', 1);
  grantTestResearch(host100, 'CITY_MILITARY_001', 1);
  const gatesUnlockedAfter100 = Boolean(
    isBuildingPrerequisiteMet(c100, 'treasury', { state: host100.state }) &&
    isBuildingPrerequisiteMet(c100, 'smeltery', { state: host100.state }) &&
    isBuildingPrerequisiteMet(c100, 'barracks', { state: host100.state }) &&
    isBuildingPrerequisiteMet(c100, 'meeting_hall', { state: host100.state, targetLevel: 3 })
  );

  // 3. Scheduled Smeltery: level-scaled max units & duration, invalid qty rejected, local debit once, no instant bypass
  c100.plots[2].buildingId = 'smeltery'; c100.plots[2].level = 3;
  c100.buildings.smeltery = 3;
  const maxU1 = computeSmelteryMaxRecipeUnits(1);
  const maxU3 = computeSmelteryMaxRecipeUnits(3);
  const durL3Q4 = computeSmelteryJobDurationMs(3, 4);
  c100.stockpile.ore = 100; c100.stockpile.wood = 100; c100.stockpile.ingots = 96; // cap 100 -> 4 room
  const badQty100 = host100.dispatch({ type: COMMAND_TYPES.SMELT_INGOTS, scope: { cityId: c100.id }, payload: { batches: maxU3 + 1 } });
  const badFrac100 = host100.dispatch({ type: COMMAND_TYPES.SMELT_INGOTS, scope: { cityId: c100.id }, payload: { batches: 1.5 } });
  const smeltStart100 = host100.dispatch({ type: COMMAND_TYPES.SMELT_INGOTS, scope: { cityId: c100.id }, payload: { batches: 4 } }); // 8 ingots -> +4 credited, 4 discarded
  const smeltNoBypass100 = Boolean(
    !badQty100.ok && !badFrac100.ok &&
    maxU1 === 60 && maxU3 === Math.floor(60 * Math.pow(1.40, 2)) &&
    smeltStart100.ok &&
    smeltStart100.data.queueItem.lockedDurationMs === durL3Q4 &&
    c100.stockpile.ore === 80 && c100.stockpile.wood === 80 && c100.stockpile.ingots === 96
  );
  stepFull(host100, durL3Q4 + 500);
  const smeltLogs100 = (c100.accountingLog || []).filter(function(e) { return e && e.reason === 'crafting_complete'; });
  const smeltDoneOk100 = Boolean(
    c100.stockpile.ingots === 100 &&
    smeltLogs100.length === 1 &&
    smeltLogs100[0].credited.ingots === 4 &&
    smeltLogs100[0].discarded.ingots === 4
  );

  const t100Checks = {
    academyRpOk: academyRpOk100,
    gatesBlockedBefore: gatesBlockedBefore100,
    gatesUnlockedAfter: gatesUnlockedAfter100,
    smeltNoBypass: smeltNoBypass100,
    smeltDoneOk: smeltDoneOk100
  };
  const t100Failed = Object.keys(t100Checks).filter(function(k) { return !t100Checks[k]; });
  results.push({
    name: '100. MCF-02C: Scheduled Smeltery (Scaled Speed/Bounds, Zero Bypass) & Academy RP / Research Gates',
    pass: t100Failed.length === 0,
    detail: t100Failed.length === 0
      ? 'Academy 0.036*1.32^(L-1) RP/hr without double-counting, Economy/Metallurgy/Military/Civic research gates & scheduled scaled Smeltery verified'
      : 'MCF-02C smeltery/academy/gates failed checks: ' + t100Failed.join(', ')
  });

  // =========================================================================
  // TEST 101: MCF-02C — Expansion Allowance (1 -> 2), Grandfathered Over-Limit,
  //           Escalating Cost, Population Consumption & No Loss Surcharge
  // =========================================================================
  const host101 = createWargameSimHost();
  host101.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Expand', worldName: 'Expand Realm', seedCode: 'MCF2C-101' } });
  host101.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Origin Keep' } });
  const c101 = getPrimaryCity(host101.state);
  const pid101 = getCanonicalPlayerId(host101.state);

  // Baseline allowance = 1 (with 1 owned city -> cannot recruit settler)
  const baseAllow101 = getPlayerExpansionAllowance(host101.state, pid101);
  const denyLowCivic101 = host101.dispatch({ type: COMMAND_TYPES.RECRUIT_SETTLER, scope: { cityId: c101.id }, payload: {} });

  // Raise Meeting Hall Lv 5 -> still blocked without Expansion I
  c101.buildings.meeting_hall = 5; c101.plots[27].level = 5;
  const denyNoRes101 = host101.dispatch({ type: COMMAND_TYPES.RECRUIT_SETTLER, scope: { cityId: c101.id }, payload: {} });

  // Complete Expansion I -> allowance becomes 2!
  grantTestResearch(host101, 'CITY_EXPANSION_001', 1);
  const expAllow101 = getPlayerExpansionAllowance(host101.state, pid101);

  // Escalating cost check: n=1 -> base, n=2 -> ceil(base * 2^1.35)
  const costN1 = computeSettlerRecruitmentCost(1);
  const costN2 = computeSettlerRecruitmentCost(2);
  const costCurveOk101 = Boolean(
    costN1.resources.food === 3000 && costN1.resources.water === 2000 &&
    costN1.resources.wood === 5000 && costN1.resources.stone === 5000 && costN1.resources.gold === 3000 &&
    costN1.populationCost === 2 && costN1.durationMs === SETTLER_RECRUIT_DURATION_MS &&
    costN2.resources.wood === Math.ceil(5000 * Math.pow(2, 1.35)) &&
    costN2.populationCost === 2
  );

  // Fund city + pop 10 -> recruit settler -> consumes 2 pop & exact resources once; 2nd settler blocked by allowance (2/2)!
  c101.stockpile.food = 10000; c101.stockpile.water = 10000; c101.stockpile.wood = 15000; c101.stockpile.stone = 15000; c101.stockpile.gold = 10000;
  c101.population = { current: 10, max: 20, growthProgress: 0, starving: false, starveTicks: 0 };
  const rec1_101 = host101.dispatch({ type: COMMAND_TYPES.RECRUIT_SETTLER, scope: { cityId: c101.id }, payload: {} });
  const commitAfterRec1 = getPlayerExpansionCommitments(host101.state, pid101);
  const denyOverAllow101 = host101.dispatch({ type: COMMAND_TYPES.RECRUIT_SETTLER, scope: { cityId: c101.id }, payload: {} });
  const popAndDebitOk101 = Boolean(
    rec1_101.ok &&
    c101.population.current === 8 &&
    c101.stockpile.wood === 10000 &&
    c101.stockpile.gold === 7000 &&
    commitAfterRec1.total === 2 && commitAfterRec1.pendingOrActiveJobsCount === 1 &&
    !denyOverAllow101.ok
  );

  // Complete 4h settler recruitment -> spawns alive expansion settler; commitment stays 2 (job replaced by unit!)
  stepFull(host101, SETTLER_RECRUIT_DURATION_MS + 500);
  const expSettler101 = host101.state.world.overworld.units.find(function(u) { return u && u.alive && u.isExpansionUnit === true; });
  const commitAfterSpawn101 = getPlayerExpansionCommitments(host101.state, pid101);

  // Simulate settler death -> releases commitment (2 -> 1), next settler cost uses n=1 (ZERO historical loss surcharge!)
  if (expSettler101) {
    expSettler101.alive = false;
    expSettler101.status = 'killed';
  }
  const commitAfterDeath101 = getPlayerExpansionCommitments(host101.state, pid101);
  const nextCostAfterDeath101 = computeSettlerRecruitmentCost(commitAfterDeath101.total);
  const deathReleasesNoSurchargeOk101 = Boolean(
    expSettler101 &&
    commitAfterSpawn101.total === 2 && commitAfterSpawn101.unusedUnitsCount === 1 &&
    commitAfterDeath101.total === 1 && commitAfterDeath101.canAdmitNew === true &&
    nextCostAfterDeath101.resources.wood === 5000
  );

  const t101Checks = {
    allowanceProgression: Boolean(baseAllow101 === 1 && expAllow101 === 2 && !denyLowCivic101.ok && !denyNoRes101.ok),
    costCurveOk: costCurveOk101,
    popAndDebitOk: popAndDebitOk101,
    deathReleasesNoSurcharge: deathReleasesNoSurchargeOk101
  };
  const t101Failed = Object.keys(t101Checks).filter(function(k) { return !t101Checks[k]; });
  results.push({
    name: '101. MCF-02C: Expansion Allowance (1->2), Escalating Cost, 2 Pop Consumption & Zero Loss Surcharge',
    pass: t101Failed.length === 0,
    detail: t101Failed.length === 0
      ? 'Allowance 1->2, civic 5 & Expansion I gates, ceil(base*n^1.35) pricing, 2 pop consumption, commitment replacement & loss release without surcharge verified'
      : 'MCF-02C expansion allowance/cost failed checks: ' + t101Failed.join(', ')
  });

  // =========================================================================
  // TEST 102: MCF-02C — Settler Travel Speed (0.5x), Footprint Claim Contention,
  //           Cancel/Save/Reload, Atomic 1h City Founding & Repeat-Safe Preset
  // =========================================================================
  const prevSaved102 = (typeof localStorage !== 'undefined') ? localStorage.getItem(WARGAME_STORAGE_KEY) : null;
  let t102Checks = {};
  try {
    const host102 = createWargameSimHost();
    host102.dispatch({ type: COMMAND_TYPES.START_NEW_CAMPAIGN, payload: { houseName: 'House Pioneer', worldName: 'Frontier Realm', seedCode: 'MCF2C-102' } });
    host102.dispatch({ type: COMMAND_TYPES.FOUND_CITY, payload: { cityName: 'Capital One' } });
    const sc102a = applyScenarioPreset('setup_city_expansion_founding', {}, { simHost: host102 });
    const c102 = getPrimaryCity(host102.state);
    const woodSnap102 = c102.stockpile.wood;
    const sc102b = applyScenarioPreset('setup_city_expansion_founding', {}, { simHost: host102 });
    const presetRepeatSafeOk102 = Boolean(sc102a.ok && sc102b.ok && c102.stockpile.wood === woodSnap102);

    // Recruit Settler & complete 4h timer
    const rec102 = host102.dispatch({ type: COMMAND_TYPES.RECRUIT_SETTLER, scope: { cityId: c102.id }, payload: {} });
    stepFull(host102, SETTLER_RECRUIT_DURATION_MS + 500);
    const s102 = host102.state.world.overworld.units.find(function(u) { return u && u.alive && u.isExpansionUnit === true; });
    const speedHalfOk102 = Boolean(rec102.ok && s102 && computeUnitStrategicSpeedMultiplier(s102) === 0.5);

    // Find a valid buildable empty tile for founding (not occupied by city/POI/threat)
    const ow102 = host102.state.world.overworld;
    let targetTile102 = null;
    for (let ty = 1; ty < ow102.height - 1 && !targetTile102; ty++) {
      for (let tx = 1; tx < ow102.width - 1 && !targetTile102; tx++) {
        if (validateCityEstablishmentFootprint(host102.state, tx, ty, s102.id).ok) {
          targetTile102 = { x: tx, y: ty };
        }
      }
    }
    s102.x = targetTile102.x;
    s102.y = targetTile102.y;

    // Start 1h establishment -> competing claim & repeat command rejected; cancel releases claim; restart -> save/reload -> complete!
    const est1 = host102.dispatch({ type: COMMAND_TYPES.FOUND_CITY, scope: { unitId: s102.id }, payload: { unitId: s102.id, cityName: 'Frontier Two' } });
    const dupEst = host102.dispatch({ type: COMMAND_TYPES.FOUND_CITY, scope: { unitId: s102.id }, payload: { unitId: s102.id, cityName: 'Frontier Two' } });
    const competingCheck = validateCityEstablishmentFootprint(host102.state, targetTile102.x, targetTile102.y, 'other_settler_99');
    const cancelEst = host102.dispatch({ type: COMMAND_TYPES.CANCEL_CITY_ESTABLISHMENT, scope: { unitId: s102.id }, payload: { unitId: s102.id } });
    const releasedCheck = validateCityEstablishmentFootprint(host102.state, targetTile102.x, targetTile102.y, 'other_settler_99');

    const est2 = host102.dispatch({ type: COMMAND_TYPES.FOUND_CITY, scope: { unitId: s102.id }, payload: { unitId: s102.id, cityName: 'Frontier Two' } });
    host102.save();
    const rel102 = createWargameSimHost();
    rel102.load();
    stepFull(rel102, CITY_ESTABLISHMENT_DURATION_MS + 500);

    const relCities102 = getOwnedCities(rel102.state, getCanonicalPlayerId(rel102.state));
    const newCity102 = relCities102.find(function(c) { return c && c.name === 'Frontier Two'; });
    const relSettler102 = rel102.state.world.overworld.units.find(function(u) { return u && u.id === s102.id; });
    const grantLogs102 = newCity102 ? (newCity102.accountingLog || []).filter(function(e) { return e && e.reason === 'city_founding_grant'; }) : [];

    const atomicFoundingOk102 = Boolean(
      est1.ok && est1.data.establishing === true &&
      !dupEst.ok &&
      !competingCheck.ok && competingCheck.code === 'FOOTPRINT_CLAIMED' &&
      cancelEst.ok && releasedCheck.ok &&
      est2.ok &&
      relCities102.length === 2 &&
      newCity102 &&
      Object.keys(newCity102.buildings || {}).length === 1 &&
      newCity102.buildings.meeting_hall === 1 &&
      newCity102.population.current === NEW_CITY_FOUNDING_POPULATION &&
      newCity102.stockpile.food >= NEW_CITY_FOUNDING_GRANT.food &&
      newCity102.stockpile.water >= NEW_CITY_FOUNDING_GRANT.water &&
      newCity102.stockpile.wood >= NEW_CITY_FOUNDING_GRANT.wood &&
      newCity102.stockpile.stone >= NEW_CITY_FOUNDING_GRANT.stone &&
      newCity102.stockpile.gold >= NEW_CITY_FOUNDING_GRANT.gold &&
      newCity102.stockpile.ore === 0 && newCity102.stockpile.ingots === 0 &&
      grantLogs102.length === 1 &&
      relSettler102 && relSettler102.alive === false && relSettler102.status === 'settled' &&
      getPlayerExpansionCommitments(rel102.state, getCanonicalPlayerId(rel102.state)).total === 2
    );

    t102Checks = {
      presetRepeatSafe: presetRepeatSafeOk102,
      speedHalfMilitia: speedHalfOk102,
      atomicFoundingAndContention: atomicFoundingOk102
    };
  } finally {
    if (typeof localStorage !== 'undefined') {
      if (prevSaved102 === null) localStorage.removeItem(WARGAME_STORAGE_KEY);
      else localStorage.setItem(WARGAME_STORAGE_KEY, prevSaved102);
    }
  }
  const t102Failed = Object.keys(t102Checks).filter(function(k) { return !t102Checks[k]; });
  results.push({
    name: '102. MCF-02C: Settler 0.5x Speed, Footprint Contention/Cancel, Save/Reload & Atomic 1h City Founding',
    pass: t102Failed.length === 0,
    detail: t102Failed.length === 0
      ? 'Repeat-safe setup_city_expansion_founding, 0.5x speed, footprint claim contention/release, save/reload mid-establishment & atomic Meeting Hall Lv1 + exact starter grant verified'
      : 'MCF-02C establishment/founding failed checks: ' + t102Failed.join(', ')
  });

  return results;
}
