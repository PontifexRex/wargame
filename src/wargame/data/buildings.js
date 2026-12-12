// City Building Definitions, MC-D1.3 Family Curves, Storage Scaling & Research Gates
import { resolveScopedSetting } from '../../core/scopedSettings.js';
import { PROTOTYPE_RESEARCH_ITEMS } from '../../progression/researchCatalog.js';
import { getCanonicalPlayerId } from '../../core/canonicalIdentity.js';

// MC-D1.3 Approved Building Family Growth Curves (Domain 25 — Economy Lab v0.5)
// Target level L uses original base * multiplier^(L - exponentOffset), never recursive rounding.
export const BUILDING_FAMILY_CURVES = Object.freeze({
  resource_production: Object.freeze({
    id: 'resource_production',
    costGrowth: 1.40,
    durationGrowth: 1.30,
    benefitGrowth: 1.32,
    exponentOffset: 1,
    maxLevel: 30
  }),
  storage: Object.freeze({
    id: 'storage',
    costGrowth: 2.65,
    durationGrowth: 2.50,
    benefitGrowth: 2.50,
    exponentOffset: 1,
    maxLevel: 10,
    allowMultipleInstances: true
  }),
  general_facility: Object.freeze({
    id: 'general_facility',
    costGrowth: 1.40,
    durationGrowth: 1.40,
    benefitGrowth: null,
    exponentOffset: 1,
    maxLevel: 30
  }),
  civic: Object.freeze({
    id: 'civic',
    costGrowth: 1.70,
    durationGrowth: 1.80,
    benefitGrowth: null,
    exponentOffset: 2
  }),
  housing: Object.freeze({
    id: 'housing',
    costGrowth: 1.40,
    durationGrowth: 1.40,
    benefitGrowth: 2.00,
    exponentOffset: 1,
    maxLevel: 10
  })
});

export const ACADEMY_BASE_RP_GENERAL_PER_HOUR = 0.036;
export const ACADEMY_RP_GROWTH_MULTIPLIER = 1.32;
export const SMELTERY_BASE_UNIT_DURATION_MS = 60000;
export const SMELTERY_BASE_MAX_UNITS_PER_JOB = 60;
export const SMELTERY_SPEED_GROWTH_MULTIPLIER = 1.32;
export const SMELTERY_BATCH_GROWTH_MULTIPLIER = 1.40;
// Reconciled hourly conversion for legacy non-MC-D1.3 productionPerTick entries (1 legacy unit = 5 units/hour, matching 6 * 5 = 30/hr)
export const LEGACY_TICK_TO_HOURLY_FACTOR = 5;

// Canonical normalization map for legacy & removed building IDs (HR-02)
export const LEGACY_BUILDING_ID_MAP = {
  town_hall: 'meeting_hall',
  farmstead: 'garden',
  lumber_hut: 'lumber_camp',
  sawmill: 'lumber_camp',
  shrine: 'temple_chapterhouse',
  mage_guild: 'mages_guild',
  star_forge: 'blacksmith',
  temple_of_war: null
};

export function normalizeBuildingId(buildingId) {
  if (!buildingId || typeof buildingId !== 'string') return null;
  if (Object.prototype.hasOwnProperty.call(LEGACY_BUILDING_ID_MAP, buildingId)) {
    return LEGACY_BUILDING_ID_MAP[buildingId];
  }
  return buildingId;
}

export const BUILDING_MENU_CATEGORIES = Object.freeze([
  { id: 'administration',        label: 'Administration & Housing',  icon: '🏛️' },
  { id: 'resource_gathering',    label: 'Resource Gathering',        icon: '⛏️' },
  { id: 'processing_production', label: 'Processing & Production',   icon: '🔥' },
  { id: 'crafting',              label: 'Crafting',                  icon: '🔨' },
  { id: 'commerce_logistics',    label: 'Commerce & Logistics',      icon: '📦' },
  { id: 'hero_guilds',           label: 'Hero Recruitment & Guilds', icon: '⚔️' },
  { id: 'religion',              label: 'Religion',                  icon: '⛪' },
  { id: 'military',              label: 'Military & Defense',        icon: '🛡️' },
  { id: 'research_learning',     label: 'Research & Learning',       icon: '🎓' }
]);

const BUILDING_MENU_CATEGORY_MAP = Object.freeze({
  meeting_hall:        'administration',
  hut:                 'administration',
  well:                'administration',
  garden:              'resource_gathering',
  lumber_camp:         'resource_gathering',
  quarry:              'resource_gathering',
  mine:                'resource_gathering',
  smeltery:            'processing_production',
  apothecary:          'processing_production',
  windmill:            'processing_production',
  blacksmith:          'crafting',
  lapidary:            'crafting',
  silo:                'commerce_logistics',
  water_storage:       'commerce_logistics',
  warehouse:           'commerce_logistics',
  treasury:            'commerce_logistics',
  market_post:         'commerce_logistics',
  guild_hall:          'hero_guilds',
  fighters_guild:      'hero_guilds',
  mages_guild:         'hero_guilds',
  rangers_lodge:       'hero_guilds',
  thieves_guild:       'hero_guilds',
  temple_chapterhouse: 'religion',
  barracks:            'military',
  fighter_camp:        'military',
  archer_camp:         'military',
  garrison:            'military',
  arcane_academy:      'research_learning'
});

export const CITY_BUILDINGS_CATALOG = {
  // ---------------------------------------------------------------------------
  // 1. CIVIC STRUCTURES
  // ---------------------------------------------------------------------------
  meeting_hall: {
    id: 'meeting_hall',
    name: 'Meeting Hall',
    icon: '🏛️',
    category: 'civic',
    family: 'civic',
    color: '#fbbf24',
    maxLevel: 5,
    baseBuildTimeMs: 40 * 60000,
    baseCost: { wood: 100, stone: 100, gold: 0 },
    productionPerTick: { food: 1, wood: 1, stone: 1, gold: 1, water: 1 },
    levelResearchGates: {
      3: 'CITY_ECONOMY_001',
      4: 'CITY_ECONOMY_001',
      5: 'CITY_ECONOMY_001'
    },
    desc: 'The central administration hall of your settlement. Governs town decisions, Expansion Settler recruitment (Lv 5), and sets the maximum level cap for all structures.'
  },
  hut: {
    id: 'hut',
    name: 'Hut',
    icon: '🛖',
    category: 'civic',
    family: 'housing',
    color: '#e2e8f0',
    maxLevel: 10,
    baseBuildTimeMs: 10 * 60000,
    baseCost: { wood: 40, stone: 20, gold: 0 },
    providesPopulation: 5,
    requires: { meeting_hall: 1 },
    desc: 'Provides shelter for citizens. Expands maximum population by 5 × 2^(L−1) per completed Hut.'
  },
  well: {
    id: 'well',
    name: 'Well',
    icon: '🪣',
    category: 'civic',
    family: 'resource_production',
    color: '#38bdf8',
    maxLevel: 30,
    baseBuildTimeMs: 10 * 60000,
    baseCost: { wood: 25, stone: 25, gold: 0 },
    baseHourlyProduction: { water: 30 },
    productionPerTick: { water: 5 },
    requires: { meeting_hall: 1, garden: 1 },
    desc: 'Draws fresh drinking water (30 × 1.32^(L−1) Water/hr) to sustain your citizens and prevent dehydration.'
  },

  // ---------------------------------------------------------------------------
  // 2. RESOURCE & INDUSTRY STRUCTURES
  // ---------------------------------------------------------------------------
  garden: {
    id: 'garden',
    name: 'Garden',
    icon: '🌱',
    category: 'economy',
    family: 'resource_production',
    color: '#f97316',
    maxLevel: 30,
    baseBuildTimeMs: 10 * 60000,
    baseCost: { wood: 30, stone: 10, gold: 0 },
    baseHourlyProduction: { food: 30 },
    productionPerTick: { food: 6 },
    requires: { meeting_hall: 1, hut: 1 },
    desc: 'Grows vegetables and staple crops (30 × 1.32^(L−1) Food/hr) to feed your population and support growth.'
  },
  lumber_camp: {
    id: 'lumber_camp',
    name: 'Lumber Camp',
    icon: '🪓',
    category: 'economy',
    family: 'resource_production',
    color: '#4ade80',
    maxLevel: 30,
    baseBuildTimeMs: 10 * 60000,
    baseCost: { wood: 30, stone: 10, gold: 0 },
    baseHourlyProduction: { wood: 30 },
    productionPerTick: { wood: 6 },
    requires: { meeting_hall: 1, well: 1 },
    requiredPopulation: 12,
    desc: 'Fells and cuts seasoned timber (30 × 1.32^(L−1) Wood/hr) to supply construction materials for the town.'
  },
  quarry: {
    id: 'quarry',
    name: 'Quarry',
    icon: '⛏️',
    category: 'economy',
    family: 'resource_production',
    color: '#cbd5e1',
    maxLevel: 30,
    baseBuildTimeMs: 10 * 60000,
    baseCost: { wood: 30, stone: 10, gold: 0 },
    baseHourlyProduction: { stone: 30 },
    productionPerTick: { stone: 6 },
    requires: { meeting_hall: 1, lumber_camp: 1 },
    requiredPopulation: 15,
    desc: 'Extracts granite and stone blocks (30 × 1.32^(L−1) Stone/hr) for sturdy construction and guild halls.'
  },
  mine: {
    id: 'mine',
    name: 'Mine',
    icon: '🪨',
    category: 'economy',
    color: '#a78bfa',
    maxLevel: 5,
    baseBuildTimeMs: 4500,
    baseCost: { wood: 25, stone: 20, gold: 5 },
    productionPerTick: { ore: 4 },
    requires: { meeting_hall: 1, quarry: 1 },
    desc: 'Extracts iron and veins of star-metal for tool crafting and forging.'
  },

  // ---------------------------------------------------------------------------
  // 3. STORAGE DEPOTS (MC-D1.3: 10 levels, multiple instances, 2.5^(L-1) capacity)
  // ---------------------------------------------------------------------------
  silo: {
    id: 'silo',
    name: 'Silo',
    icon: '🏺',
    category: 'storage',
    family: 'storage',
    color: '#fdba74',
    maxLevel: 10,
    baseBuildTimeMs: 20 * 60000,
    baseCost: { wood: 40, stone: 30, gold: 0 },
    storageBonus: { food: 500 },
    requires: { meeting_hall: 1, garden: 1 },
    desc: 'Dedicated food storage tower that expands local Food capacity by round(500 × 2.5^(L−1)) per completed Silo.'
  },
  water_storage: {
    id: 'water_storage',
    name: 'Water Storage',
    icon: '💧',
    category: 'storage',
    family: 'storage',
    color: '#38bdf8',
    maxLevel: 10,
    baseBuildTimeMs: 20 * 60000,
    baseCost: { wood: 40, stone: 30, gold: 0 },
    storageBonus: { water: 500 },
    interiorAssetId: 'city_interior_warehouse_default_static',
    requires: { meeting_hall: 1, well: 1 },
    desc: 'Sealed cistern reservoir that expands local Water capacity by round(500 × 2.5^(L−1)) per completed Water Storage.'
  },
  warehouse: {
    id: 'warehouse',
    name: 'Warehouse',
    icon: '📦',
    category: 'storage',
    family: 'storage',
    color: '#94a3b8',
    maxLevel: 10,
    baseBuildTimeMs: 20 * 60000,
    baseCost: { wood: 60, stone: 40, gold: 0 },
    storageBonus: { wood: 500, stone: 500, ore: 500, ingots: 250 },
    inventorySlotBonus: 50,
    interiorAssetId: 'city_interior_warehouse_default_static',
    facilities: {
      storage: { slotBonusPerLevel: 50 }
    },
    requires: { meeting_hall: 1, lumber_camp: 1, quarry: 1 },
    desc: 'General dry depot expanding Wood/Stone/Ore caps by round(500 × 2.5^(L−1)), Ingots by round(250 × 2.5^(L−1)), and City Vault Storage by +50 item slots/lv.'
  },
  treasury: {
    id: 'treasury',
    name: 'Treasury',
    icon: '🪙',
    category: 'storage',
    family: 'storage',
    color: '#fbbf24',
    maxLevel: 10,
    baseBuildTimeMs: 20 * 60000,
    baseCost: { wood: 80, stone: 100, gold: 0 },
    storageBonus: { gold: 500 },
    interiorAssetId: 'city_interior_warehouse_default_static',
    requires: { meeting_hall: 1 },
    requiresResearch: 'CITY_ECONOMY_001',
    desc: 'Vaulted civic coin depository expanding local Gold storage capacity by round(500 × 2.5^(L−1)) per completed Treasury. Requires Economy I.'
  },
  smeltery: {
    id: 'smeltery',
    name: 'Dwarven Smeltery',
    icon: '🔥',
    category: 'resource',
    family: 'general_facility',
    color: '#f97316',
    maxLevel: 30,
    baseBuildTimeMs: 60 * 60000,
    baseCost: { wood: 100, stone: 100, gold: 50 },
    requires: { meeting_hall: 2, quarry: 1 },
    requiresResearch: 'CITY_METALLURGY_001',
    interiorAssetId: 'city_interior_smeltery_default_static',
    facilities: {
      smelting: { oreCost: 5, woodCost: 5, ingotYield: 2 }
    },
    desc: 'Scheduled high-heat furnace refining 5 Ore + 5 Wood into 2 Forged Ingots (60s × units / 1.32^(L−1), max floor(60 × 1.40^(L−1)) units/job). Requires Meeting Hall Lv 2 & Metallurgy I.'
  },
  apothecary: {
    id: 'apothecary',
    name: 'Alchemist Apothecary',
    icon: '🧪',
    category: 'civic',
    color: '#34d399',
    maxLevel: 5,
    baseBuildTimeMs: 5000,
    baseCost: { wood: 35, stone: 30, gold: 25 },
    requires: { meeting_hall: 1, garden: 1, well: 1 },
    interiorAssetId: 'city_interior_apothecary_default_static',
    facilities: {
      brewing: true
    },
    desc: 'Alchemical workshop brewing Healing Tonics and scribing Astral Recall Scrolls to provision Hero Parties.'
  },
  blacksmith: {
    id: 'blacksmith',
    name: 'Blacksmith & Star-Forge',
    icon: '🔨',
    category: 'military',
    color: '#fb923c',
    maxLevel: 5,
    baseBuildTimeMs: 6000,
    baseCost: { wood: 40, stone: 50, gold: 30 },
    requires: { meeting_hall: 1, smeltery: 1 },
    interiorAssetId: 'city_interior_blacksmith_default_static',
    facilities: {
      blacksmithing: true
    },
    desc: 'Master forge crafting weapons, armor, and pickaxes from Forged Ingots and tempering gear affixes. Higher levels forge rarer socketed gear.'
  },
  lapidary: {
    id: 'lapidary',
    name: 'Lapidary Workshop',
    icon: '💎',
    category: 'arcane',
    color: '#a78bfa',
    maxLevel: 5,
    baseBuildTimeMs: 6000,
    baseCost: { wood: 35, stone: 45, gold: 35 },
    requires: { meeting_hall: 1, quarry: 1 },
    interiorAssetId: 'city_interior_lapidary_default_static',
    facilities: {
      lapidary: true
    },
    desc: 'Jewelcrafter bench for punching Gem Sockets into equipment and socketing or extracting Astral Gems.'
  },
  arcane_academy: {
    id: 'arcane_academy',
    name: 'Arcane Academy & Library',
    icon: '🎓',
    category: 'arcane',
    family: 'general_facility',
    color: '#c084fc',
    maxLevel: 30,
    baseBuildTimeMs: 60 * 60000,
    baseCost: { wood: 120, stone: 100, gold: 0 },
    requires: { meeting_hall: 2, quarry: 1 },
    interiorAssetId: 'city_interior_mages_guild_default_static',
    facilities: {
      academy: true
    },
    desc: 'Scholarly archive generating 0.036 × 1.32^(L−1) General RP/hr into the player research pool and +10%/lv Personal Research speed. Requires Meeting Hall Lv 2.'
  },
  market_post: {
    id: 'market_post',
    name: 'Market & Trade Post',
    icon: '⚖️',
    category: 'civic',
    color: '#fbbf24',
    maxLevel: 5,
    baseBuildTimeMs: 5500,
    baseCost: { wood: 45, stone: 35, gold: 25 },
    requires: { meeting_hall: 1, lumber_camp: 1 },
    interiorAssetId: 'city_interior_warehouse_default_static',
    facilities: {
      market: true
    },
    desc: 'Equipment merchant post for purchasing canonical gear into local City Vault Storage and appraising/selling vaulted equipment for local City Gold (+5% appraisal yield per level).'
  },

  // ---------------------------------------------------------------------------
  // 4. SYNERGY STRUCTURES
  // ---------------------------------------------------------------------------
  windmill: {
    id: 'windmill',
    name: 'Windmill',
    icon: '💨',
    category: 'synergy',
    color: '#e879f9',
    maxLevel: 3,
    baseBuildTimeMs: 5000,
    baseCost: { wood: 35, stone: 25, gold: 10 },
    adjacencyBonus: { ratio: 0.20, targets: ['garden', 'mine', 'lumber_camp', 'quarry'] },
    requires: { meeting_hall: 1, garden: 1, lumber_camp: 1 },
    desc: 'Harnesses wind energy to boost productivity of adjacent Gardens, Mines, and Lumber Camps by +20%.'
  },

  // ---------------------------------------------------------------------------
  // 5. MILITARY & TRAINING
  // ---------------------------------------------------------------------------
  barracks: {
    id: 'barracks',
    name: 'Barracks',
    icon: '🛡️',
    category: 'military',
    family: 'general_facility',
    color: '#f87171',
    maxLevel: 30,
    baseBuildTimeMs: 60 * 60000,
    baseCost: { wood: 100, stone: 80, gold: 50 },
    troopCapacityBonus: 10,
    requires: { meeting_hall: 1, quarry: 1 },
    requiresResearch: 'CITY_MILITARY_001',
    facilities: {
      troopRecruitment: true
    },
    desc: 'Central military recruitment, upgrade, and troop management facility. Expands Barracks troop capacity by +10 per level. Requires Military I.'
  },
  fighter_camp: {
    id: 'fighter_camp',
    name: 'Fighter Camp',
    icon: '🎯',
    category: 'military',
    color: '#f43f5e',
    maxLevel: 5,
    baseBuildTimeMs: 4500,
    baseCost: { wood: 25, stone: 20, gold: 10 },
    trainingSpeedBonus: 0.25,
    requires: { meeting_hall: 1, barracks: 1 },
    desc: 'Unlocks Basic Infantry (Lv 1–5 matching camp level) at the Barracks and accelerates troop training speed (+25% per level).'
  },
  archer_camp: {
    id: 'archer_camp',
    name: 'Archer Camp',
    icon: '🏹',
    category: 'military',
    color: '#34d399',
    maxLevel: 5,
    baseBuildTimeMs: 4500,
    baseCost: { wood: 30, stone: 20, gold: 15 },
    requires: { meeting_hall: 1, barracks: 1 },
    desc: 'Unlocks Archers (Lv 1–5 matching camp level) for recruitment and upgrading at the Barracks.'
  },

  // ---------------------------------------------------------------------------
  // 6. GUILDS & SANCTUARIES
  // ---------------------------------------------------------------------------
  guild_hall: {
    id: 'guild_hall',
    name: 'Adventurers Guild',
    icon: '⚔️',
    category: 'military',
    family: 'general_facility',
    maxPerCity: 1,
    color: '#60a5fa',
    maxLevel: 30,
    baseBuildTimeMs: 30 * 60000,
    baseCost: { wood: 80, stone: 50, gold: 0 },
    productionPerTick: { gold: 2 },
    requires: { meeting_hall: 1, quarry: 1 },
    requiredPopulation: 20,
    interiorAssetId: 'city_interior_adventurers_guild_default_static',
    facilities: {
      recruitment: { classes: [{ classId: 'adventurer', minLevel: 1 }] },
      questBoard: { domain: 'adventurers' },
      training: { domain: 'adventurers' },
      research: { domain: 'adventurers' },
      shop: { catalogId: 'shop_adventurers' }
    },
    desc: 'Guild dedicated to the Adventurer class & dungeon delving: recruits Adventurers, hosts dungeon quests, training, research, and delve-gear shop.'
  },
  garrison: {
    id: 'garrison',
    name: 'City Garrison',
    icon: '🏰',
    category: 'military',
    color: '#fb923c',
    maxLevel: 5,
    baseBuildTimeMs: 5500,
    baseCost: { wood: 45, stone: 45, gold: 30 },
    requires: { meeting_hall: 1, guild_hall: 1 },
    interiorAssetId: 'city_interior_garrison_default_static',
    facilities: {
      partyManagement: { baseBonus: 1 }
    },
    desc: 'Command headquarters for forming multi-hero Parties. Each Garrison level increases maximum Heroes per Party by +1.'
  },
  temple_chapterhouse: {
    id: 'temple_chapterhouse',
    name: 'Temple Chapterhouse',
    icon: '⛪',
    category: 'arcane',
    maxPerCity: 1,
    color: '#fef08a',
    maxLevel: 5,
    baseBuildTimeMs: 6500,
    baseCost: { wood: 40, stone: 55, gold: 35 },
    requires: { meeting_hall: 1, guild_hall: 1 },
    interiorAssetId: 'city_interior_temple_chapterhouse_default_static',
    facilities: {
      recruitment: {
        classes: [
          { classId: 'acolyte', minLevel: 1 },
          { classId: 'paladin', minLevel: 2 }
        ]
      },
      questBoard: { domain: 'temple' },
      training:   { domain: 'temple' },
      research:   { domain: 'temple' },
      shop:       { catalogId: 'shop_temple_exclusive' }
    },
    desc: 'Sacred sanctuary recruiting Acolytes (Lv 1) and Paladins (Lv 2+), with holy quests, training, research, and exclusive temple relics.'
  },
  fighters_guild: {
    id: 'fighters_guild',
    name: 'Fighters Guild',
    icon: '🛡️',
    category: 'military',
    maxPerCity: 1,
    color: '#f87171',
    maxLevel: 5,
    baseBuildTimeMs: 5500,
    baseCost: { wood: 40, stone: 45, gold: 30 },
    requires: { meeting_hall: 1, quarry: 1 },
    interiorAssetId: 'city_interior_fighters_guild_default_static',
    facilities: {
      recruitment: { classes: [{ classId: 'bruiser', minLevel: 1 }] },
      questBoard: { domain: 'fighters' },
      training:   { domain: 'fighters' },
      research:   { domain: 'fighters' },
      shop:       { catalogId: 'shop_fighters_exclusive' }
    },
    desc: 'Martial brotherhood recruiting Bruisers, offering martial quests, training, research, and exclusive arms.'
  },
  thieves_guild: {
    id: 'thieves_guild',
    name: 'Thieves Guild',
    icon: '🗡️',
    category: 'military',
    color: '#c084fc',
    maxLevel: 5,
    baseBuildTimeMs: 5500,
    baseCost: { wood: 40, stone: 35, gold: 35 },
    requires: { meeting_hall: 1, lumber_camp: 1 },
    interiorAssetId: 'city_interior_thieves_guild_default_static',
    facilities: {
      recruitment: { classes: [{ classId: 'thief', minLevel: 1 }] },
      questBoard: { domain: 'thieves' },
      training:   { domain: 'thieves' },
      research:   { domain: 'thieves' },
      shop:       { catalogId: 'shop_thieves_exclusive' }
    },
    desc: 'Shadow network recruiting Thieves, offering heist contracts, stealth training, research, and black-market gear.'
  },
  mages_guild: {
    id: 'mages_guild',
    name: 'Mages Guild',
    icon: '✨',
    category: 'arcane',
    maxPerCity: 1,
    color: '#60a5fa',
    maxLevel: 5,
    baseBuildTimeMs: 6500,
    baseCost: { wood: 35, stone: 50, gold: 40 },
    requires: { meeting_hall: 1, quarry: 1 },
    interiorAssetId: 'city_interior_mages_guild_default_static',
    facilities: {
      recruitment: { classes: [{ classId: 'mage', minLevel: 1 }] },
      questBoard: { domain: 'mages' },
      training:   { domain: 'mages' },
      research:   { domain: 'mages' },
      shop:       { catalogId: 'shop_mages_exclusive' }
    },
    desc: 'Arcane spire recruiting Mages, offering spellcraft quests, arcane training, research, and staff/tome relics.'
  },
  rangers_lodge: {
    id: 'rangers_lodge',
    name: 'Rangers Lodge',
    icon: '🏹',
    category: 'military',
    maxPerCity: 1,
    color: '#34d399',
    maxLevel: 5,
    baseBuildTimeMs: 5500,
    baseCost: { wood: 50, stone: 30, gold: 25 },
    requires: { meeting_hall: 1, lumber_camp: 1 },
    interiorAssetId: 'city_interior_rangers_lodge_default_static',
    facilities: {
      recruitment: {
        classes: [
          { classId: 'scout',  minLevel: 1 },
          { classId: 'ranger', minLevel: 1 }
        ]
      },
      questBoard: { domain: 'rangers' },
      training:   { domain: 'rangers' },
      research:   { domain: 'rangers' },
      shop:       { catalogId: 'shop_rangers_exclusive' }
    },
    desc: 'Frontier pathfinder lodge recruiting Rangers, offering scouting quests, archery training, research, and bows.'
  }
};

// Populate data-driven menuCategory metadata onto every catalog entry
(function attachBuildingMenuCategories() {
  const keys = Object.keys(CITY_BUILDINGS_CATALOG);
  for (let i = 0; i < keys.length; i++) {
    const id = keys[i];
    if (!CITY_BUILDINGS_CATALOG[id].menuCategory) {
      CITY_BUILDINGS_CATALOG[id].menuCategory = BUILDING_MENU_CATEGORY_MAP[id] || 'administration';
    }
  }
})();

export function getBuildingMaxPerCity(buildingId) {
  const def = CITY_BUILDINGS_CATALOG[buildingId];
  if (!def || typeof def.maxPerCity !== 'number' || !isFinite(def.maxPerCity) || def.maxPerCity <= 0) {
    return null;
  }
  return Math.floor(def.maxPerCity);
}

export function evaluateCityBuildingLimit(city, buildingId, state) {
  let maxPerCity = getBuildingMaxPerCity(buildingId);
  const def = CITY_BUILDINGS_CATALOG[buildingId];
  // Architectural invariant (MC-044): sole primary civic building (meeting_hall) is always capped at 1 per city.
  if (buildingId === 'meeting_hall') {
    maxPerCity = 1;
  } else if (state && city) {
    const worldId = (state.world && state.world.id) || 'world_1';
    const ownerId = city.ownerPlayerId || city.ownerId || (state.world && state.world.player && state.world.player.id) || 'player_1';
    const scopedRes = resolveScopedSetting(state, 'city_building_max_per_type_override', {
      universe: 'default',
      world: worldId,
      player: ownerId,
      city: city.id,
      building: buildingId
    });
    if (scopedRes && scopedRes.ok && typeof scopedRes.value === 'number' && scopedRes.value >= 1) {
      maxPerCity = Math.floor(scopedRes.value);
    }
  }
  if (!maxPerCity) {
    return {
      limited: false,
      maxPerCity: null,
      builtCount: 0,
      queuedNewCount: 0,
      totalCount: 0,
      atLimit: false,
      duplicateDetected: false,
      reason: null
    };
  }
  let builtCount = 0;
  let queuedNewCount = 0;
  if (city) {
    if (Array.isArray(city.plots) && city.plots.length > 0) {
      for (let i = 0; i < city.plots.length; i++) {
        const p = city.plots[i];
        if (p && p.buildingId === buildingId && (p.level || 0) > 0) {
          builtCount++;
        }
      }
    }
    // Fallback for legacy/synthetic city snapshots where city.buildings was seeded directly without plot entries
    if (builtCount === 0 && city.buildings && (city.buildings[buildingId] || 0) > 0) {
      builtCount = 1;
    }
    if (Array.isArray(city.buildQueue)) {
      for (let q = 0; q < city.buildQueue.length; q++) {
        const item = city.buildQueue[q];
        if (!item || item.buildingId !== buildingId) continue;
        const itemType = item.type || 'build';
        // Count only queued/in-progress NEW builds (previousLevel === 0), not upgrades/moves/demolitions
        if (itemType === 'build' && (item.previousLevel || 0) === 0) {
          queuedNewCount++;
        }
      }
    }
  }
  const totalCount = builtCount + queuedNewCount;
  const atLimit = totalCount >= maxPerCity;
  const duplicateDetected = builtCount > maxPerCity;
  let reason = null;
  if (atLimit) {
    const label = (def && def.name) ? def.name : buildingId;
    if (builtCount >= maxPerCity) {
      reason = 'Limit ' + maxPerCity + '/city — ' + label + ' already built' + (duplicateDetected ? ' (duplicate detected)' : '');
    } else {
      reason = 'Limit ' + maxPerCity + '/city — ' + label + ' construction already queued';
    }
  }
  return {
    limited: true,
    maxPerCity: maxPerCity,
    builtCount: builtCount,
    queuedNewCount: queuedNewCount,
    totalCount: totalCount,
    atLimit: atLimit,
    duplicateDetected: duplicateDetected,
    reason: reason
  };
}

export function getBuildingsGroupedByMenuCategory(city, opts) {
  const includeMeetingHall = Boolean(opts && opts.includeMeetingHall);
  const buckets = {};
  for (let i = 0; i < BUILDING_MENU_CATEGORIES.length; i++) {
    buckets[BUILDING_MENU_CATEGORIES[i].id] = [];
  }
  const allKeys = Object.keys(CITY_BUILDINGS_CATALOG);
  for (let i = 0; i < allKeys.length; i++) {
    const bId = allKeys[i];
    if (!includeMeetingHall && bId === 'meeting_hall') continue;
    const bDef = CITY_BUILDINGS_CATALOG[bId];
    const catId = (bDef && bDef.menuCategory && buckets[bDef.menuCategory]) ? bDef.menuCategory : 'administration';
    buckets[catId].push(bId);
  }
  const groups = [];
  for (let i = 0; i < BUILDING_MENU_CATEGORIES.length; i++) {
    const cat = BUILDING_MENU_CATEGORIES[i];
    const items = buckets[cat.id];
    if (items && items.length > 0) {
      groups.push({
        id: cat.id,
        label: cat.label,
        icon: cat.icon,
        buildingIds: items
      });
    }
  }
  return groups;
}

export const CITY_PLOT_SLOTS = [
  { plotIndex: 0, label: 'Meeting Hall Plot', defaultBuilding: 'meeting_hall', lockedTo: 'meeting_hall' },
  { plotIndex: 1, label: 'Plot 1', recommended: 'hut' },
  { plotIndex: 2, label: 'Plot 2', recommended: 'garden' },
  { plotIndex: 3, label: 'Plot 3', recommended: 'well' },
  { plotIndex: 4, label: 'Plot 4', recommended: 'lumber_camp' },
  { plotIndex: 5, label: 'Plot 5', recommended: 'quarry' },
  { plotIndex: 6, label: 'Plot 6', recommended: 'guild_hall' },
  { plotIndex: 7, label: 'Plot 7', recommended: 'barracks' }
];

export function hasPlayerCompletedResearch(state, playerId, researchItemId, minLevel) {
  if (!researchItemId) return true;
  if (!state || !state.world || !state.world.progression || !state.world.progression.researchProgress) {
    return false;
  }
  const pid = playerId || getCanonicalPlayerId(state);
  const reqLvl = (typeof minLevel === 'number' && minLevel >= 1) ? Math.floor(minLevel) : 1;
  const progMap = state.world.progression.researchProgress;
  const rec = progMap['player:' + pid + ':' + researchItemId] || progMap[researchItemId] || null;
  return Boolean(rec && Number(rec.currentLevel || 0) >= reqLvl);
}

export function getResearchDisplayName(researchItemId) {
  if (!researchItemId) return '';
  const def = PROTOTYPE_RESEARCH_ITEMS && PROTOTYPE_RESEARCH_ITEMS[researchItemId];
  return (def && def.name) ? def.name : researchItemId;
}

export function getRequiredResearchForBuildingLevel(buildingId, targetLevel) {
  const bDef = CITY_BUILDINGS_CATALOG[buildingId];
  if (!bDef) return null;
  const lvl = (typeof targetLevel === 'number' && isFinite(targetLevel) && targetLevel >= 1) ? Math.floor(targetLevel) : 1;
  if (bDef.levelResearchGates && bDef.levelResearchGates[lvl]) {
    return bDef.levelResearchGates[lvl];
  }
  if (bDef.requiresResearch) {
    return bDef.requiresResearch;
  }
  return null;
}

export function isBuildingPrerequisiteMet(city, buildingId, options) {
  if (!city) return false;
  const bDef = CITY_BUILDINGS_CATALOG[buildingId];
  if (!bDef) return false;
  const opts = (options && typeof options === 'object') ? options : null;
  const state = opts && opts.state ? opts.state : null;
  const pid = (opts && opts.playerId) || city.ownerPlayerId || city.ownerId || (state ? getCanonicalPlayerId(state) : null);
  const targetLevel = (opts && typeof opts.targetLevel === 'number' && opts.targetLevel >= 1)
    ? Math.floor(opts.targetLevel)
    : ((buildingId === 'meeting_hall' ? ((city.buildings && city.buildings.meeting_hall) || 1) + 1 : 1));

  // 1. Check required population
  if (bDef.requiredPopulation) {
    const curPop = (city.population && typeof city.population.current === 'number')
      ? city.population.current
      : 5;
    if (curPop < bDef.requiredPopulation) {
      return false;
    }
  }

  // 2. Check required building prerequisites (using completed city building levels)
  if (bDef.requires) {
    const bldgs = city.buildings || {};
    const reqKeys = Object.keys(bDef.requires);
    for (let i = 0; i < reqKeys.length; i++) {
      const reqB = normalizeBuildingId(reqKeys[i]);
      const reqLvl = bDef.requires[reqKeys[i]];
      const curLvl = (reqB && bldgs[reqB]) ? bldgs[reqB] : 0;
      if (curLvl < reqLvl) {
        return false;
      }
    }
  }

  // 3. Check player research prerequisites (MC-D1.3 Domain 25)
  const reqResearchId = getRequiredResearchForBuildingLevel(buildingId, targetLevel);
  if (reqResearchId) {
    if (!state || !hasPlayerCompletedResearch(state, pid, reqResearchId, 1)) {
      return false;
    }
  }

  return true;
}

export function getBuildingPrerequisiteMissingReason(city, buildingId, options) {
  if (!city) return 'No city established';
  const bDef = CITY_BUILDINGS_CATALOG[buildingId];
  if (!bDef) return 'Unknown building';
  const opts = (options && typeof options === 'object') ? options : null;
  const state = opts && opts.state ? opts.state : null;
  const pid = (opts && opts.playerId) || city.ownerPlayerId || city.ownerId || (state ? getCanonicalPlayerId(state) : null);
  const targetLevel = (opts && typeof opts.targetLevel === 'number' && opts.targetLevel >= 1)
    ? Math.floor(opts.targetLevel)
    : ((buildingId === 'meeting_hall' ? ((city.buildings && city.buildings.meeting_hall) || 1) + 1 : 1));

  if (bDef.requiredPopulation) {
    const curPop = (city.population && typeof city.population.current === 'number')
      ? city.population.current
      : 5;
    if (curPop < bDef.requiredPopulation) {
      return 'Requires Population ' + bDef.requiredPopulation + ' (Current: ' + curPop + ')';
    }
  }

  if (bDef.requires) {
    const bldgs = city.buildings || {};
    const reqKeys = Object.keys(bDef.requires);
    for (let i = 0; i < reqKeys.length; i++) {
      const reqB = normalizeBuildingId(reqKeys[i]);
      const reqLvl = bDef.requires[reqKeys[i]];
      const curLvl = (reqB && bldgs[reqB]) ? bldgs[reqB] : 0;
      if (curLvl < reqLvl) {
        const reqDef = CITY_BUILDINGS_CATALOG[reqB];
        return 'Requires ' + (reqDef ? reqDef.name : reqB) + ' Level ' + reqLvl;
      }
    }
  }

  const reqResearchId = getRequiredResearchForBuildingLevel(buildingId, targetLevel);
  if (reqResearchId && (!state || !hasPlayerCompletedResearch(state, pid, reqResearchId, 1))) {
    return 'Requires Research: ' + getResearchDisplayName(reqResearchId);
  }

  return '';
}

export function computeBuildingUpgradeCost(buildingId, targetLevel) {
  const def = CITY_BUILDINGS_CATALOG[buildingId];
  if (!def) return { wood: 50, stone: 50, gold: 0, water: 0, ore: 0 };
  const lvl = Math.max(1, Math.floor(Number(targetLevel) || 1));
  const familyCurve = def.family && BUILDING_FAMILY_CURVES[def.family] ? BUILDING_FAMILY_CURVES[def.family] : null;
  const base = def.baseCost || {};
  const cost = {};

  if (familyCurve) {
    if (def.family === 'civic' && lvl <= 1) {
      return { wood: 0, stone: 0, gold: 0, water: 0, ore: 0 };
    }
    const exp = Math.max(0, lvl - (familyCurve.exponentOffset || 1));
    const mult = Math.pow(familyCurve.costGrowth, exp);
    const keys = Object.keys(base);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const baseAmt = Number(base[k] || 0);
      cost[k] = baseAmt > 0 ? Math.ceil(baseAmt * mult) : 0;
    }
  } else {
    // Preserve untouched non-MC-D1.3 legacy catalog curve
    const mult = Math.pow(1.45, Math.max(0, lvl - 1));
    const keys = Object.keys(base);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      cost[k] = Math.round((base[k] || 0) * mult);
    }
  }

  if (cost.wood === undefined) cost.wood = 0;
  if (cost.stone === undefined) cost.stone = 0;
  if (cost.gold === undefined) cost.gold = 0;
  if (cost.water === undefined) cost.water = 0;
  if (cost.ore === undefined) cost.ore = 0;
  return cost;
}

export function computeBuildingDurationMs(buildingId, targetLevel) {
  const def = CITY_BUILDINGS_CATALOG[buildingId];
  if (!def) return 5000;
  const lvl = Math.max(1, Math.floor(Number(targetLevel) || 1));
  const familyCurve = def.family && BUILDING_FAMILY_CURVES[def.family] ? BUILDING_FAMILY_CURVES[def.family] : null;
  if (familyCurve) {
    if (def.family === 'civic' && lvl <= 1) {
      return 0;
    }
    const exp = Math.max(0, lvl - (familyCurve.exponentOffset || 1));
    const mult = Math.pow(familyCurve.durationGrowth, exp);
    return Math.max(1, Math.round(def.baseBuildTimeMs * mult));
  }
  const mult = Math.pow(2.0, Math.max(0, lvl - 1));
  return Math.round(def.baseBuildTimeMs * mult);
}

export function computeBuildingStorageContribution(buildingId, completedLevel) {
  const def = CITY_BUILDINGS_CATALOG[buildingId];
  const lvl = Math.floor(Number(completedLevel) || 0);
  if (!def || !def.storageBonus || lvl <= 0) return {};
  const familyCurve = def.family && BUILDING_FAMILY_CURVES[def.family] ? BUILDING_FAMILY_CURVES[def.family] : null;
  const mult = (familyCurve && typeof familyCurve.benefitGrowth === 'number')
    ? Math.pow(familyCurve.benefitGrowth, Math.max(0, lvl - 1))
    : lvl;
  const out = {};
  const keys = Object.keys(def.storageBonus);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const baseCap = Number(def.storageBonus[k] || 0);
    if (baseCap > 0) {
      out[k] = Math.round(baseCap * mult);
    }
  }
  return out;
}

export function computeBuildingHousingContribution(buildingId, completedLevel) {
  const def = CITY_BUILDINGS_CATALOG[buildingId];
  const lvl = Math.floor(Number(completedLevel) || 0);
  if (!def || !def.providesPopulation || lvl <= 0) return 0;
  const familyCurve = def.family && BUILDING_FAMILY_CURVES[def.family] ? BUILDING_FAMILY_CURVES[def.family] : null;
  if (familyCurve && typeof familyCurve.benefitGrowth === 'number') {
    return Math.round(def.providesPopulation * Math.pow(familyCurve.benefitGrowth, Math.max(0, lvl - 1)));
  }
  return Math.round(def.providesPopulation * lvl);
}

export function computeBuildingHourlyProduction(buildingId, completedLevel) {
  const def = CITY_BUILDINGS_CATALOG[buildingId];
  const lvl = Math.floor(Number(completedLevel) || 0);
  if (!def || lvl <= 0) return {};
  const out = {};
  if (def.baseHourlyProduction) {
    const familyCurve = def.family && BUILDING_FAMILY_CURVES[def.family] ? BUILDING_FAMILY_CURVES[def.family] : null;
    const growth = (familyCurve && typeof familyCurve.benefitGrowth === 'number') ? familyCurve.benefitGrowth : 1.32;
    const mult = Math.pow(growth, Math.max(0, lvl - 1));
    const keys = Object.keys(def.baseHourlyProduction);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const baseRate = Number(def.baseHourlyProduction[k] || 0);
      if (baseRate > 0) {
        out[k] = baseRate * mult;
      }
    }
    return out;
  }
  if (def.productionPerTick) {
    const keys = Object.keys(def.productionPerTick);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const tickVal = Number(def.productionPerTick[k] || 0);
      if (tickVal > 0) {
        out[k] = tickVal * LEGACY_TICK_TO_HOURLY_FACTOR * lvl;
      }
    }
  }
  return out;
}

export function computeSmelteryMaxRecipeUnits(completedLevel) {
  const lvl = Math.floor(Number(completedLevel) || 0);
  if (lvl <= 0) return 0;
  return Math.max(1, Math.floor(SMELTERY_BASE_MAX_UNITS_PER_JOB * Math.pow(SMELTERY_BATCH_GROWTH_MULTIPLIER, Math.max(0, lvl - 1))));
}

export function computeSmelteryJobDurationMs(completedLevel, quantity) {
  const lvl = Math.max(1, Math.floor(Number(completedLevel) || 1));
  const qty = Math.max(1, Math.floor(Number(quantity) || 1));
  const speedDiv = Math.pow(SMELTERY_SPEED_GROWTH_MULTIPLIER, Math.max(0, lvl - 1));
  return Math.max(1, Math.round((SMELTERY_BASE_UNIT_DURATION_MS * qty) / speedDiv));
}

export function computeCityAcademyHourlyRp(city) {
  if (!city) return 0;
  let totalPerHour = 0;
  let foundPlot = false;
  if (Array.isArray(city.plots) && city.plots.length > 0) {
    for (let i = 0; i < city.plots.length; i++) {
      const pl = city.plots[i];
      if (!pl || pl.buildingId !== 'arcane_academy' || (pl.level || 0) <= 0) continue;
      foundPlot = true;
      totalPerHour += ACADEMY_BASE_RP_GENERAL_PER_HOUR * Math.pow(ACADEMY_RP_GROWTH_MULTIPLIER, Math.max(0, pl.level - 1));
    }
  }
  if (!foundPlot && city.buildings && (city.buildings.arcane_academy || 0) > 0) {
    const fbLvl = Math.floor(Number(city.buildings.arcane_academy) || 0);
    if (fbLvl > 0) {
      totalPerHour += ACADEMY_BASE_RP_GENERAL_PER_HOUR * Math.pow(ACADEMY_RP_GROWTH_MULTIPLIER, Math.max(0, fbLvl - 1));
    }
  }
  return totalPerHour;
}

export function computePlayerAcademyRpPerSec(state, playerId) {
  if (!state || !state.world || !state.world.cities) return 0;
  const pid = playerId || getCanonicalPlayerId(state);
  const cities = state.world.cities;
  const cIds = Object.keys(cities);
  let totalHourly = 0;
  for (let i = 0; i < cIds.length; i++) {
    const c = cities[cIds[i]];
    if (!c) continue;
    const owner = c.ownerPlayerId !== undefined ? c.ownerPlayerId : (c.ownerId || getCanonicalPlayerId(state));
    if (owner !== pid) continue;
    totalHourly += computeCityAcademyHourlyRp(c);
  }
  return Math.round((totalHourly / 3600) * 1e12) / 1e12;
}

// Garrison Party Size Scaling (ADR-0012): 1 hero solo pre-Garrison; +1 per Garrison level
export function computeMaxPartySize(city) {
  if (!city || !city.buildings) return 1;
  const garLvl = city.buildings.garrison || 0;
  return 1 + garLvl;
}

// Compute all Hero classIds recruitable in this city based on declarative building facilities
export function getCityRecruitableClasses(city) {
  const unlocked = {};
  if (!city || !city.buildings) return [];
  const bKeys = Object.keys(city.buildings);
  for (let i = 0; i < bKeys.length; i++) {
    const bId = bKeys[i];
    const lvl = city.buildings[bId] || 0;
    if (lvl <= 0) continue;
    const def = CITY_BUILDINGS_CATALOG[bId];
    if (def && def.facilities && def.facilities.recruitment && Array.isArray(def.facilities.recruitment.classes)) {
      const list = def.facilities.recruitment.classes;
      for (let j = 0; j < list.length; j++) {
        if (lvl >= (list[j].minLevel || 1)) {
          unlocked[list[j].classId] = true;
        }
      }
    }
  }
  return Object.keys(unlocked);
}

// Declarative Guild Service Catalogs (Config-driven single Guild Screen per ADR-0012)
export const GUILD_SERVICE_CATALOGS = {
  adventurers: {
    quests: [
      { id: 'q_adv_delve1', name: 'Chart Starfall Floor 1', desc: 'Map the outer masonry vaults and extract safely.', reward: '60g • 25 XP' },
      { id: 'q_adv_ore',    name: 'Subterranean Ore Assay', desc: 'Mine 10 raw ore seams and return them to the surface.', reward: '80g • 5 Ingots' }
    ],
    training: [
      { id: 'tr_adv_stride', name: 'Delver Conditioning', desc: '+10% Torchlight duration & reduced fatigue on deep floors.', cost: '40g' },
      { id: 'tr_adv_mine',   name: 'Reinforced Pickcraft', desc: '+4 Pickaxe durability for Adventurer delves.', cost: '35g • 4 Ingots' }
    ],
    research: [
      { id: 'rs_adv_geo',    name: 'Subterranean Geology', desc: 'Unlocks mining of dense Iron, Mithril, and Astral ore seams.', cost: '75g • 15 Ore' },
      { id: 'rs_adv_pact',   name: 'Vanguard Recovery Pact', desc: 'Increases gold salvaged by Guild Scouts upon expedition defeat.', cost: '90g • 10 Ore' }
    ],
    shop: [
      { id: 'sh_adv_compass', name: 'Brass Delver Compass', desc: 'Accessory • +1 Vision, +3% Crit', cost: '45g' },
      { id: 'sh_adv_pick',    name: 'Tempered Star-Pick', desc: 'Pickaxe • 45 Durability', cost: '60g' }
    ]
  },
  fighters: {
    quests: [
      { id: 'q_fgt_clear', name: 'Break the Vanguard Line', desc: 'Defeat 12 subterranean monsters in melee combat.', reward: '75g • 35 XP' }
    ],
    training: [
      { id: 'tr_fgt_cleave', name: 'Heavy Shield Drills', desc: '+2 Base DEF for sworn Fighters.', cost: '50g' }
    ],
    research: [
      { id: 'rs_fgt_plate', name: 'Riveted Plate Forging', desc: 'Improves heavy armor mitigation across the roster.', cost: '85g • 8 Ingots' }
    ],
    shop: [
      { id: 'sh_fgt_blade', name: 'Guildmaster Greatsword', desc: 'Weapon • +12 ATK, +2 STR', cost: '80g' }
    ]
  },
  thieves: {
    quests: [
      { id: 'q_thf_chest', name: 'Silent Vault Recovery', desc: 'Open 3 gilded dungeon chests without triggering traps.', reward: '90g • 30 XP' }
    ],
    training: [
      { id: 'tr_thf_lock', name: 'Master Lockpicking', desc: '+10% Crit & improved chest disarming.', cost: '50g' }
    ],
    research: [
      { id: 'rs_thf_map', name: 'Hidden Passage Cipher', desc: 'Increases chance to detect secret doors and levers.', cost: '80g' }
    ],
    shop: [
      { id: 'sh_thf_dagger', name: 'Nightshade Stiletto', desc: 'Weapon • +10 ATK, +12% Crit', cost: '75g' }
    ]
  },
  mages: {
    quests: [
      { id: 'q_mag_rune', name: 'Astral Leyline Resonance', desc: 'Harvest 5 Astral Gems from deep crystalline chambers.', reward: '110g • 40 XP' }
    ],
    training: [
      { id: 'tr_mag_focus', name: 'Mana Conduit Meditation', desc: '+15 Max MP & faster arcane regeneration.', cost: '55g' }
    ],
    research: [
      { id: 'rs_mag_star', name: 'Starlight Amplification', desc: 'Boosts spell damage and elemental hazard mastery.', cost: '100g • 12 Ore' }
    ],
    shop: [
      { id: 'sh_mag_staff', name: 'Vespera Runestaff', desc: 'Weapon • +8 ATK, +5 INT, +20 MP', cost: '90g' }
    ]
  },
  rangers: {
    quests: [
      { id: 'q_rng_scout', name: 'Frontier Patrol Sweep', desc: 'Defeat 2 wandering Overworld hostile bands.', reward: '85g • 30 XP' }
    ],
    training: [
      { id: 'tr_rng_eye', name: 'Hawkeye Marksmanship', desc: '+1 Overworld Vision & +8% Dodge.', cost: '50g' }
    ],
    research: [
      { id: 'rs_rng_trail', name: 'Pathfinder Logistics', desc: 'Reduces Overworld march times across forests and hills.', cost: '85g • 20 Wood' }
    ],
    shop: [
      { id: 'sh_rng_bow', name: 'Heartwood Longbow', desc: 'Weapon • +11 ATK, +3 DEX', cost: '80g' }
    ]
  },
  temple: {
    quests: [
      { id: 'q_tmp_ward', name: 'Sanctify the Deep Crypts', desc: 'Vanquish undead guardians beneath the Starfall Vaults.', reward: '95g • 40 XP' }
    ],
    training: [
      { id: 'tr_tmp_vow', name: 'Vow of Radiance', desc: '+15 Max HP & stronger healing blessings.', cost: '55g' }
    ],
    research: [
      { id: 'rs_tmp_sanct', name: 'Chapterhouse Reliquary', desc: 'Enhances divine wards and Paladin aura potency.', cost: '95g • 10 Ingots' }
    ],
    shop: [
      { id: 'sh_tmp_mace', name: 'Sunburst Morningstar', desc: 'Weapon • +11 ATK, +3 VIT', cost: '85g' }
    ]
  }
};

// Market Trade Post exchange rates (Inc 9.8 — Unified Atomic Payment Interface)
export const MARKET_EXCHANGE_RATES = {
  wood:   { label: 'Timber',        icon: '♠',  lotSize: 20, sellGold: 12, buyGold: 22 },
  stone:  { label: 'Granite',       icon: '■',  lotSize: 20, sellGold: 14, buyGold: 25 },
  food:   { label: 'Food',          icon: '🌾', lotSize: 20, sellGold: 10, buyGold: 20 },
  water:  { label: 'Water',         icon: '💧', lotSize: 20, sellGold: 10, buyGold: 20 },
  ore:    { label: 'Dungeon Ore',   icon: '⛏️', lotSize: 10, sellGold: 25, buyGold: 45 },
  ingots: { label: 'Forged Ingots', icon: '🔥', lotSize: 5,  sellGold: 40, buyGold: 70 }
};

export const MARKET_RARITY_BASE_VALUES = {
  common: 25,
  uncommon: 55,
  rare: 110,
  epic: 220,
  legendary: 450
};

// Returns BenefitService-compatible modifier descriptors contributed by a City's Arcane Academy.
// MC-D1.3: Base General RP passive accrual (0.036 * 1.32^(L-1) RP/hr) is computed directly from operational
// Academy levels without double-crediting a linear accrual_modifier on top of base accrual.
export function getCityAcademyBenefitEffects(city) {
  const lvl = (city && city.buildings && city.buildings.arcane_academy) ? Number(city.buildings.arcane_academy) : 0;
  if (lvl <= 0) return [];
  return [
    {
      sourceType: 'city_building',
      sourceId: 'arcane_academy',
      sourceLevel: lvl,
      effectType: 'research_speed_modifier',
      target: 'personal',
      op: 'additive',
      value: 0.10 * lvl
    }
  ];
}

// Check per-button prerequisite (e.g. facilities.shop.minLevel)
export function isFacilityButtonUnlocked(facConfig, buildingLevel) {
  if (!facConfig) return { unlocked: false, minLevel: 1 };
  const minLvl = (typeof facConfig === 'object' && typeof facConfig.minLevel === 'number') ? facConfig.minLevel : 1;
  return { unlocked: Number(buildingLevel || 1) >= minLvl, minLevel: minLvl };
}

// Generate full level-by-level configuration table (cost, build time, benefits) for any building
export function getBuildingLevelsTable(buildingId) {
  const bDef = CITY_BUILDINGS_CATALOG[buildingId];
  if (!bDef) return [];
  const maxLvl = bDef.maxLevel || 5;
  const rows = [];
  for (let lv = 1; lv <= maxLvl; lv++) {
    const cost = computeBuildingUpgradeCost(buildingId, lv);
    const durationMs = computeBuildingDurationMs(buildingId, lv);
    const benefits = [];
    if (buildingId !== 'meeting_hall') {
      const hourlyProd = computeBuildingHourlyProduction(buildingId, lv);
      const hpKeys = Object.keys(hourlyProd);
      for (let hk = 0; hk < hpKeys.length; hk++) {
        const rate = Math.round(hourlyProd[hpKeys[hk]] * 100) / 100;
        if (rate > 0) benefits.push('+' + rate + ' ' + hpKeys[hk] + '/hr');
      }
    }
    if (bDef.providesPopulation) {
      benefits.push('+' + computeBuildingHousingContribution(buildingId, lv) + ' Max Pop');
    }
    if (bDef.storageBonus) {
      const capContrib = computeBuildingStorageContribution(buildingId, lv);
      Object.entries(capContrib).forEach(function(e) {
        benefits.push('+' + e[1] + ' ' + e[0] + ' Cap');
      });
    }
    if (bDef.troopCapacityBonus) benefits.push('+' + (bDef.troopCapacityBonus * lv) + ' Troops');
    if (buildingId === 'garrison') benefits.push('Party Size: ' + (1 + lv));
    if (buildingId === 'warehouse') benefits.push('+' + (50 * lv) + ' Vault Slots');
    if (buildingId === 'arcane_academy') {
      const rpHr = Math.round(ACADEMY_BASE_RP_GENERAL_PER_HOUR * Math.pow(ACADEMY_RP_GROWTH_MULTIPLIER, lv - 1) * 10000) / 10000;
      benefits.push('+' + rpHr + ' Gen RP/hr, +' + (10 * lv) + '% Res Speed');
    }
    if (buildingId === 'smeltery') {
      const maxU = computeSmelteryMaxRecipeUnits(lv);
      const secPerU = Math.round((computeSmelteryJobDurationMs(lv, 1) / 1000) * 10) / 10;
      benefits.push('Max ' + maxU + ' units/job (' + secPerU + 's/unit)');
    }
    if (buildingId === 'market_post' && lv > 1) benefits.push('+' + ((lv - 1) * 5) + '% Sell Yield');
    if (bDef.facilities && bDef.facilities.recruitment && Array.isArray(bDef.facilities.recruitment.classes)) {
      const unlockedHere = bDef.facilities.recruitment.classes
        .filter(function(c) { return (c.minLevel || 1) === lv; })
        .map(function(c) { return 'Recruit ' + c.classId; });
      if (unlockedHere.length > 0) benefits.push(unlockedHere.join(', '));
    }
    if (bDef.facilities) {
      Object.keys(bDef.facilities).forEach(function(fk) {
        const fc = bDef.facilities[fk];
        if (fc && typeof fc === 'object' && fc.minLevel === lv && lv > 1) {
          benefits.push('Unlocks ' + fk);
        }
      });
    }
    rows.push({
      level: lv,
      cost: cost,
      durationMs: durationMs,
      benefits: benefits.length > 0 ? benefits.join(' • ') : 'Tier ' + lv + ' Operations'
    });
  }
  return rows;
}

// ============================================================================
// SHARED BLACKSMITH FORGE RECIPE & TEMPERING PREVIEW RULES (IS-01)
// Single source of truth consumed by BOTH commandBus.js and wargameUiSync.js.
// ============================================================================
export const BLACKSMITH_FORGE_SLOTS = ['weapon', 'armor', 'helm', 'boots', 'accessory', 'pickaxe'];

export function getBlacksmithForgeRecipePreview(slot, blacksmithLevel) {
  const sl = BLACKSMITH_FORGE_SLOTS.indexOf(slot) !== -1 ? slot : 'weapon';
  const bsLvl = Math.max(1, Math.round(Number(blacksmithLevel) || 1));
  const ingotCost = 3 + bsLvl;
  const goldCost = 20 + bsLvl * 10;
  const rarity = bsLvl >= 3 ? 'epic' : (bsLvl >= 2 ? 'rare' : 'uncommon');
  const maxSockets = sl === 'pickaxe' ? 0 : (bsLvl >= 3 ? 2 : (bsLvl >= 2 ? 1 : 0));
  const tierName = bsLvl >= 3 ? 'Star-Forged' : (bsLvl >= 2 ? 'Tempered' : 'Forged');
  const slotNames = {
    weapon: 'Greatsword',
    armor: 'Plate Cuirass',
    helm: 'Greathelm',
    boots: 'War Greaves',
    accessory: 'Runic Signet',
    pickaxe: 'Mithril Pickaxe'
  };

  const atk = sl === 'weapon' ? (10 + bsLvl * 4) : (sl === 'accessory' ? (3 + bsLvl * 2) : 0);
  const def = (sl === 'armor' || sl === 'helm' || sl === 'boots') ? (5 + bsLvl * 3) : (sl === 'accessory' ? (2 + bsLvl) : 0);
  const maxHp = sl === 'armor' ? (10 + bsLvl * 6) : 0;
  const tier = sl === 'pickaxe' ? Math.min(4, 1 + bsLvl) : undefined;
  const maxDur = sl === 'pickaxe' ? (30 + bsLvl * 10) : undefined;
  const value = 45 + bsLvl * 30;

  return {
    slot: sl,
    blacksmithLevel: bsLvl,
    name: tierName + ' ' + slotNames[sl],
    rarity: rarity,
    deterministic: true,
    ingotCost: ingotCost,
    goldCost: goldCost,
    destination: 'City Vault Storage',
    atk: atk,
    def: def,
    maxHp: maxHp,
    tier: tier,
    maxDur: maxDur,
    curDur: maxDur,
    maxSockets: maxSockets,
    value: value
  };
}

export function getBlacksmithTemperPreview(item) {
  if (!item || typeof item !== 'object') {
    return { eligible: false, reason: 'No item selected.' };
  }
  const curRank = item.temperRank || 0;
  const maxRank = 3;
  const ingotCost = 2;
  const goldCost = 20;

  if (item.slot === 'pickaxe') {
    return {
      eligible: false,
      reason: 'Pickaxes are non-combat tools and cannot be tempered.',
      curRank: curRank,
      maxRank: maxRank,
      ingotCost: ingotCost,
      goldCost: goldCost
    };
  }
  if (curRank >= maxRank) {
    return {
      eligible: false,
      reason: 'Maximum Temper Rank (+3) reached.',
      curRank: curRank,
      maxRank: maxRank,
      ingotCost: ingotCost,
      goldCost: goldCost
    };
  }

  const statKey = (item.slot === 'weapon' || item.slot === 'accessory') ? 'atk' : 'def';
  const statLabel = statKey === 'atk' ? 'ATK' : 'DEF';
  const delta = 2;
  const currentStat = item[statKey] || 0;
  const nextStat = currentStat + delta;
  const valueDelta = 25;

  return {
    eligible: true,
    reason: null,
    curRank: curRank,
    nextRank: curRank + 1,
    maxRank: maxRank,
    ingotCost: ingotCost,
    goldCost: goldCost,
    statKey: statKey,
    statLabel: statLabel,
    delta: delta,
    currentStat: currentStat,
    nextStat: nextStat,
    valueDelta: valueDelta
  };
}

// Conservative authoritative city-presence check for hero-owned city/guild/workshop actions (TR-02).
// Rejects heroes whose party/unit is in_dungeon, marching, or standing away from (city.x, city.y).
// Also checks world.parties[].memberIds and unassigned hero.stationedCityId.
export function isHeroPresentAtCity(world, city, hero) {
  if (!world || !city || !hero) return false;
  const ow = world.overworld;
  const units = (ow && Array.isArray(ow.units)) ? ow.units : [];
  const parties = Array.isArray(world.parties) ? world.parties : [];

  // Check if hero belongs to any party referencing an Overworld unit
  const memberParty = parties.find(function(p) {
    return p && Array.isArray(p.memberIds) && p.memberIds.indexOf(hero.id) !== -1;
  }) || null;

  const partyUnit = units.find(function(u) {
    if (!u || !u.alive) return false;
    if (memberParty && (u.partyId === memberParty.id || (memberParty.unitId && u.id === memberParty.unitId))) return true;
    if (u.leaderHeroId === hero.id) return true;
    return Array.isArray(u.heroIds) && u.heroIds.indexOf(hero.id) !== -1;
  }) || null;

  if (!partyUnit) {
    // Garrisoned / unassigned hero: respect explicit stationedCityId if set
    if (hero.stationedCityId && hero.stationedCityId !== city.id) {
      return false;
    }
    return true;
  }
  if (partyUnit.status === 'in_dungeon' || partyUnit.status === 'marching') {
    return false;
  }
  return partyUnit.x === city.x && partyUnit.y === city.y;
}
