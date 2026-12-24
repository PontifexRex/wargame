// Wargame Macro Simulation Constants, Campaign Phases, Topic Namespaces & Default Rulesets

export const WARGAME_SCHEMA_VERSION = 'v1.0.0-wargame-sim';
export const WARGAME_STORAGE_KEY = 'aethelgard_wargame_campaign_v1';

// Campaign Lifecycle Phases (Strict Settler-First Onboarding State Machine)
export const CAMPAIGN_PHASES = {
  TITLE:             'title',             // Start screen: New Campaign / Continue / Seed & Ruleset
  SETTLER_PIONEER:   'settler_pioneer',   // Controlling Pioneer Settler on Overworld; no City or Hero yet
  CITY_ESTABLISHED:  'city_established',  // First City founded; real-time build queue & resource production active
  GUILD_UNLOCKED:    'guild_unlocked'     // Adventurers Guild Hall built; Hero recruitment & Dungeon parties active
};

// Active Workspace Viewport Modes inside an active campaign
export const WARGAME_VIEWS = {
  OVERWORLD: 'overworld',
  CITY:      'city',
  GUILD:     'guild'
};

// Default Overworld Dimensions
export const OVERWORLD_MAP_W = 56;
export const OVERWORLD_MAP_H = 40;
export const OVERWORLD_VIEWPORT_W = 21;
export const OVERWORLD_VIEWPORT_H = 15;
export const OVERWORLD_TILE_SIZE = 32;
export const CITY_VISION_RADIUS = 5; // Canonical city vision radius (AT-F04.3A D-02)

// Real-Time Simulation Tick Configuration
export const BASE_TICK_INTERVAL_MS = 100; // 10 simulation ticks per second (100ms resolution)
export const RESOURCE_PRODUCTION_INTERVAL_MS = 5000; // Resource buildings yield every 5s base time
export const BASE_HERO_RECRUIT_DURATION_MS = 60000; // 60 seconds real-time hero oath / induction duration
export const SETTLER_RECRUIT_DURATION_MS = 4 * 60 * 60 * 1000; // 4 hours scheduled expansion settler recruitment (MC-D1.3)
export const CITY_ESTABLISHMENT_DURATION_MS = 60 * 60 * 1000; // 1 hour scheduled city establishment after arrival (MC-D1.3)
export const SETTLER_STRATEGIC_SPEED_MULT = 0.5; // 0.5x baseline Militia strategic travel speed (MC-D1.3)
export const BASE_BUILD_QUEUE_LIMIT = 3; // Maximum construction projects in queue (1 active + 2 pending)
export const BASE_RECRUIT_QUEUE_LIMIT = 3; // Maximum heroes in recruitment queue (1 active + 2 pending)
export const BASE_TROOP_QUEUE_LIMIT = 3; // Maximum troop training batches in city queue (1 active + 2 pending)
export const MAX_TROOP_BATCH_SIZE = 10; // Maximum soldiers queued in a single training batch
export const ARMY_PATROL_DURATION_MS = 3000; // Tunable frontier patrol sweep duration after arriving at target hex
export const ARMY_COMBAT_ROUND_DURATION_MS = 3000; // Tunable per-round combat duration (CB-01: default 3s)
export const ARMY_COMBAT_DURATION_MS = ARMY_COMBAT_ROUND_DURATION_MS; // Backward-compatible alias for single-round duration
export const MAX_MILITARY_COMBAT_ROUNDS = 10; // Hard stalemate safety cap (CB-01)
export const BATTLE_OUTCOME_BANNER_DURATION_MS = 2000; // Victory/Defeat banner duration before results popup (CB-03)
export const DEMOLISH_SALVAGE_RATIO = 0.35; // 35% salvage returned upon demolishing a building
export const CANCEL_CLEANUP_TIME_RATIO = 0.50; // Cancelling active construction requires 50% of elapsed time for site cleanup

// Spatial 8x8 City Grid Layout
export const CITY_GRID_COLS = 8;
export const CITY_GRID_ROWS = 8;
export const CITY_TOTAL_PLOTS = 64;
export const CITY_CENTER_PLOT_INDEX = 27; // Center plot at (3, 3) where starter Bastion Keep / Hut is founded
export const BASE_MOVE_BUILDING_DURATION_MS = 2500; // 2.5s base duration to relocate a structure to an empty plot

// Base Resource Storage Limits & Population Capacities
export const DEFAULT_STORAGE_CAPS = {
  food:   200,
  wood:   200,
  stone:  200,
  ore:    100,
  ingots: 100,
  water:  200,
  gold:   300
};
export const BASE_POPULATION_CAP = 10;
export const HUT_POPULATION_PER_LEVEL = 5;
export const WINDMILL_ADJACENCY_BONUS = 0.20;
export const BASE_MAX_HERO_ROSTER = 3;
export const CITY_STORAGE_BASE_CAPACITY = 200;

// Structured Streaming Event Topics
export const STREAM_TOPICS = {
  CAMPAIGN_STARTED:     'campaign.started',
  CAMPAIGN_LOADED:      'campaign.loaded',
  CLOCK_SPEED_CHANGED:  'clock.speedChanged',
  CLOCK_PAUSED:         'clock.paused',
  COMMAND_ACCEPTED:     'command.accepted',
  COMMAND_REJECTED:     'command.rejected',
  UNIT_SPAWNED:         'unit.spawned',
  UNIT_MARCH_STARTED:   'unit.marchStarted',
  UNIT_MARCH_STEP:      'unit.marchStep',
  UNIT_MARCH_COMPLETED: 'unit.marchCompleted',
  UNIT_MARCH_CANCELLED: 'unit.marchCancelled',
  SETTLER_RESPAWNED:    'unit.settlerRespawned',
  SETTLER_RECRUIT_STARTED:   'city.settlerRecruitStarted',
  SETTLER_RECRUIT_CANCELLED: 'city.settlerRecruitCancelled',
  SETTLER_RECRUITED:         'city.settlerRecruited',
  SETTLER_KILLED:            'unit.settlerKilled',
  CITY_ESTABLISHMENT_STARTED:   'city.establishmentStarted',
  CITY_ESTABLISHMENT_CANCELLED: 'city.establishmentCancelled',
  CITY_ESTABLISHMENT_FAILED:    'city.establishmentFailed',
  CITY_FOUNDED:         'city.founded',
  BUILDING_QUEUED:      'city.buildingQueued',
  BUILDING_CANCELLED:   'city.buildingCancelled',
  BUILDING_DEMOLISHED:  'city.buildingDemolished',
  BUILDING_MOVED:       'city.buildingMoved',
  BUILDING_COMPLETED:   'city.buildingCompleted',
  RESOURCE_TICK:        'city.resourceTick',
  RESOURCE_HARVESTED:   'overworld.resourceHarvested',
  HERO_RECRUIT_STARTED: 'guild.heroRecruitStarted',
  HERO_RECRUIT_CANCEL:  'guild.heroRecruitCancelled',
  HERO_RECRUITED:       'guild.heroRecruited',
  TROOP_TRAINING_STARTED:   'military.troopTrainingStarted',
  TROOP_TRAINING_CANCELLED: 'military.troopTrainingCancelled',
  TROOP_TRAINED:            'military.troopTrained',
  TROOP_UPGRADE_STARTED:    'military.troopUpgradeStarted',
  TROOP_UPGRADE_CANCELLED:  'military.troopUpgradeCancelled',
  TROOP_UPGRADE_COMPLETED:  'military.troopUpgradeCompleted',
  TROOPS_DISBANDED:         'military.troopsDisbanded',
  ARMY_DEPLOYED:            'military.armyDeployed',
  ARMY_REDIRECTED:          'military.armyRedirected',
  ARMY_OBJECTIVE_STARTED:   'military.armyObjectiveStarted',
  ARMY_OBJECTIVE_COMPLETED: 'military.armyObjectiveCompleted',
  ARMY_OBJECTIVE_FAILED:    'military.armyObjectiveFailed',
  ARMY_RETURNING:           'military.armyReturning',
  ARMY_REINTEGRATED:        'military.armyReintegrated',
  MILITARY_TARGET_DISCOVERED: 'military.targetDiscovered',
  ARMY_COMBAT_STARTED:        'military.armyCombatStarted',
  ARMY_COMBAT_ROUND_RESOLVED: 'military.armyCombatRoundResolved',
  ARMY_COMBAT_RESOLVED:       'military.armyCombatResolved',
  MILITARY_TARGET_CLEARED:    'military.targetCleared',
  HERO_DISMISSED:       'guild.heroDismissed',
  LEADER_CHANGED:       'guild.leaderChanged',
  STORAGE_UPDATED:      'city.storageUpdated',
  RESOURCE_ACCOUNTING:  'city.resourceAccounting',
  CRAFTING_QUEUED:      'city.craftingQueued',
  CRAFTING_STARTED:     'city.craftingStarted',
  CRAFTING_CANCELLED:   'city.craftingCancelled',
  CRAFTING_COMPLETED:   'city.craftingCompleted',
  MARKET_TRADE:         'city.marketTrade',
  ACADEMY_STUDY:        'city.academyStudy',
  PARTY_FORMED:         'guild.partyFormed',
  DUNGEON_DISCOVERED:   'dungeon.discovered',
  DUNGEON_ENTERED:      'dungeon.entered',
  DUNGEON_RETURNED:     'dungeon.returned',
  EXPEDITION_BANKED:    'expedition.banked',
  OVERWORLD_SKIRMISH:   'overworld.skirmish',
  TASK_UNLOCKED:        'task.unlocked',
  TASK_PROGRESS:        'task.progress',
  TASK_COMPLETED:       'task.completed',
  TASK_CLAIMED:         'task.claimed',
  TRAINING_STARTED:     'training.started',
  TRAINING_COMPLETED:   'training.completed',
  TRAINING_CANCELLED:   'training.cancelled',
  TRAINING_MILESTONE:   'training.milestone',
  ABILITY_LEARNED:      'training.abilityLearned',
  PRACTICE_QUALIFICATION_PASSED: 'training.qualificationPassed',
  STRATEGIC_ABILITY_EXECUTED: 'ability.strategicExecuted',
  HERO_FIELD_PROGRESS:  'hero.fieldProgress',
  ACCELERATOR_APPLIED:  'accelerator.applied',
  ACCELERATOR_GRANTED:  'accelerator.granted'
};

// Authoritative Command Types (Serializable Intent Envelopes)
export const COMMAND_TYPES = {
  START_NEW_CAMPAIGN: 'CMD_START_NEW_CAMPAIGN',
  ORDER_UNIT_MARCH:   'CMD_ORDER_UNIT_MARCH',
  STEP_UNIT_ADJACENT: 'CMD_STEP_UNIT_ADJACENT',
  CANCEL_UNIT_MARCH:  'CMD_CANCEL_UNIT_MARCH',
  HARVEST_NODE:       'CMD_HARVEST_NODE',
  FOUND_CITY:             'CMD_FOUND_CITY',
  CANCEL_CITY_ESTABLISHMENT: 'CMD_CANCEL_CITY_ESTABLISHMENT',
  RESPAWN_SETTLER:        'CMD_RESPAWN_SETTLER',
  SELECT_CITY:            'CMD_SELECT_CITY',
  SELECT_CITY_PLOT:       'CMD_SELECT_CITY_PLOT',
  QUEUE_BUILDING:         'CMD_QUEUE_BUILDING',
  MOVE_BUILDING:          'CMD_MOVE_BUILDING',
  CANCEL_BUILDING:        'CMD_CANCEL_BUILDING',
  DEMOLISH_BUILDING:      'CMD_DEMOLISH_BUILDING',
  CONFIRM_DEMOLISH_COMPLETION: 'CMD_CONFIRM_DEMOLISH_COMPLETION',
  REORDER_BUILDING_QUEUE: 'CMD_REORDER_BUILDING_QUEUE',
  RECRUIT_HERO:          'CMD_RECRUIT_HERO',
  RECRUIT_SETTLER:       'CMD_RECRUIT_SETTLER',
  CANCEL_RECRUITMENT:    'CMD_CANCEL_RECRUITMENT',
  TRAIN_TROOPS:          'CMD_TRAIN_TROOPS',
  CANCEL_TROOP_TRAINING: 'CMD_CANCEL_TROOP_TRAINING',
  UPGRADE_TROOPS:        'CMD_UPGRADE_TROOPS',
  CANCEL_TROOP_UPGRADE:  'CMD_CANCEL_TROOP_UPGRADE',
  DISBAND_TROOPS:        'CMD_DISBAND_TROOPS',
  DEPLOY_ARMY:           'CMD_DEPLOY_ARMY',
  REDIRECT_ARMY:         'CMD_REDIRECT_ARMY',
  RETURN_ARMY_HOME:      'CMD_RETURN_ARMY_HOME',
  SET_ARMY_RETURN_POLICY:'CMD_SET_ARMY_RETURN_POLICY',
  DISMISS_HERO:          'CMD_DISMISS_HERO',
  SET_OVERALL_LEADER:    'CMD_SET_OVERALL_LEADER',
  ASSIGN_HERO_TO_PARTY:  'CMD_ASSIGN_HERO_TO_PARTY',
  EQUIP_HERO_ITEM:       'CMD_EQUIP_HERO_ITEM',
  UNEQUIP_HERO_ITEM:     'CMD_UNEQUIP_HERO_ITEM',
  AUTO_EQUIP_HERO:       'CMD_AUTO_EQUIP_HERO',
  ASSIGN_HERO_QUICK_SLOT:'CMD_ASSIGN_HERO_QUICK_SLOT',
  CLEAR_HERO_QUICK_SLOT: 'CMD_CLEAR_HERO_QUICK_SLOT',
  SWAP_HERO_QUICK_SLOTS: 'CMD_SWAP_HERO_QUICK_SLOTS',
  DEPOSIT_TO_CITY_STORAGE:    'CMD_DEPOSIT_TO_CITY_STORAGE',
  WITHDRAW_FROM_CITY_STORAGE: 'CMD_WITHDRAW_FROM_CITY_STORAGE',
  DUMP_HERO_BAG_TO_CITY:      'CMD_DUMP_HERO_BAG_TO_CITY',
  SMELT_INGOTS:               'CMD_SMELT_INGOTS',
  QUEUE_CRAFTING:             'CMD_QUEUE_CRAFTING',
  CANCEL_CRAFTING:            'CMD_CANCEL_CRAFTING',
  REORDER_CRAFTING_QUEUE:     'CMD_REORDER_CRAFTING_QUEUE',
  BREW_PROVISION:             'CMD_BREW_PROVISION',
  TRANSFER_CITY_PROVISION:    'CMD_TRANSFER_CITY_PROVISION',
  FORGE_EQUIPMENT:            'CMD_FORGE_EQUIPMENT',
  TEMPER_EQUIPMENT:           'CMD_TEMPER_EQUIPMENT',
  PUNCH_SOCKET:               'CMD_PUNCH_SOCKET',
  SOCKET_CITY_GEM:            'CMD_SOCKET_CITY_GEM',
  UNSOCKET_CITY_GEM:          'CMD_UNSOCKET_CITY_GEM',
  MARKET_TRADE:               'CMD_MARKET_TRADE',
  MARKET_BUY_EQUIPMENT:       'CMD_MARKET_BUY_EQUIPMENT',
  MARKET_LIQUIDATE_ITEM:      'CMD_MARKET_LIQUIDATE_ITEM',
  TOGGLE_ITEM_LOCK:           'CMD_TOGGLE_ITEM_LOCK',
  ACADEMY_STUDY_SESSION:      'CMD_ACADEMY_STUDY_SESSION',
  START_RESEARCH:             'CMD_START_RESEARCH',
  PAUSE_RESEARCH:             'CMD_PAUSE_RESEARCH',
  RESUME_RESEARCH:            'CMD_RESUME_RESEARCH',
  CANCEL_RESEARCH:            'CMD_CANCEL_RESEARCH',
  REORDER_RESEARCH_QUEUE:     'CMD_REORDER_RESEARCH_QUEUE',
  START_HERO_TRAINING:        'CMD_START_HERO_TRAINING',
  CANCEL_HERO_TRAINING:       'CMD_CANCEL_HERO_TRAINING',
  REORDER_HERO_TRAINING_QUEUE:'CMD_REORDER_HERO_TRAINING_QUEUE',
  REMOVE_QUEUED_HERO_TRAINING:'CMD_REMOVE_QUEUED_HERO_TRAINING',
  ENTER_PRACTICE_HALL:        'CMD_ENTER_PRACTICE_HALL',
  EXIT_PRACTICE_HALL:         'CMD_EXIT_PRACTICE_HALL',
  RESET_PRACTICE_HALL:        'CMD_RESET_PRACTICE_HALL',
  MARCH_TO_DUNGEON:           'CMD_MARCH_TO_DUNGEON',
  ENTER_DUNGEON:              'CMD_ENTER_DUNGEON',
  EXIT_DUNGEON_TO_SURFACE:    'CMD_EXIT_DUNGEON_TO_SURFACE',
  RESOLVE_DUNGEON_RETURN:     'CMD_RESOLVE_DUNGEON_RETURN',
  CLAIM_TASK_REWARD:     'CMD_CLAIM_TASK_REWARD',
  USE_STRATEGIC_ABILITY: 'CMD_USE_STRATEGIC_ABILITY',
  USE_ACCELERATOR:       'CMD_USE_ACCELERATOR',
  SET_SIM_SPEED:      'CMD_SET_SIM_SPEED',
  SWITCH_VIEW:        'CMD_SWITCH_VIEW'
};
