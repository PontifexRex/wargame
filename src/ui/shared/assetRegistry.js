// =============================================================================
// SHARED SEMANTIC ASSET REGISTRY (Stage E.5 â€” Golden Slice / ADR-0013)
// Resolves all Tier 1-3 visual assets strictly by semantic ID via assets/manifest.json,
// with graceful procedural fallback and zero-CORS file:// support.
// =============================================================================

export const ASSET_ID_REGEX = /^[a-z]+_[a-z]+_[a-z0-9_]+_[a-z0-9_]+_[a-z0-9_]+$/;

// Facility buildingId -> Canonical Tier 1 Interior Asset ID mapping
export const FACILITY_INTERIOR_ASSET_MAP = {
  guild_hall: 'city_interior_adventurers_guild_default_static',
  adventurers_guild: 'city_interior_adventurers_guild_default_static',
  fighters_guild: 'city_interior_fighters_guild_default_static',
  thieves_guild: 'city_interior_thieves_guild_default_static',
  mages_guild: 'city_interior_mages_guild_default_static',
  rangers_lodge: 'city_interior_rangers_lodge_default_static',
  temple_chapterhouse: 'city_interior_temple_chapterhouse_default_static',
  garrison: 'city_interior_garrison_default_static',
  smeltery: 'city_interior_smeltery_default_static',
  apothecary: 'city_interior_apothecary_default_static',
  blacksmith: 'city_interior_blacksmith_default_static',
  lapidary: 'city_interior_lapidary_default_static',
  warehouse: 'city_interior_warehouse_default_static',
  treasury: 'city_interior_warehouse_default_static',
  water_storage: 'city_interior_warehouse_default_static'
};

// Embedded manifest mirror for instant file:// & headless execution (synced with assets/manifest.json)
export const DEFAULT_ASSET_MANIFEST = {
  schemaVersion: '1.0.0',
  project: 'Aethelgard: The Starfall Vaults',
  artBibleRef: 'docs/art_bible.md',
  pipelineRef: 'docs/asset_pipeline.md',
  cdnBaseUrl: '',
  assets: {
    char_portrait_adventurer_default_idle: {
      id: 'char_portrait_adventurer_default_idle',
      tier: 1,
      domain: 'char',
      category: 'portrait',
      status: 'procedural_fallback',
      src: 'assets/runtime/tier1/portraits/char_portrait_adventurer_default_idle.jpg',
      atlasFrame: null,
      width: 512,
      height: 512,
      anchor: [0.5, 0.5],
      fallback: 'procedural_class_badge'
    },
    char_portrait_fighter_default_idle: {
      id: 'char_portrait_fighter_default_idle',
      tier: 1,
      domain: 'char',
      category: 'portrait',
      status: 'production',
      src: 'assets/runtime/tier1/portraits/char_portrait_fighter_default_idle.jpg',
      atlasFrame: null,
      width: 512,
      height: 512,
      anchor: [0.5, 0.5],
      fallback: 'procedural_class_badge'
    },
    char_portrait_thief_default_idle: {
      id: 'char_portrait_thief_default_idle',
      tier: 1,
      domain: 'char',
      category: 'portrait',
      status: 'production',
      src: 'assets/runtime/tier1/portraits/char_portrait_thief_default_idle.jpg',
      atlasFrame: null,
      width: 512,
      height: 512,
      anchor: [0.5, 0.5],
      fallback: 'procedural_class_badge'
    },
    char_portrait_mage_default_idle: {
      id: 'char_portrait_mage_default_idle',
      tier: 1,
      domain: 'char',
      category: 'portrait',
      status: 'procedural_fallback',
      src: 'assets/runtime/tier1/portraits/char_portrait_mage_default_idle.jpg',
      atlasFrame: null,
      width: 512,
      height: 512,
      anchor: [0.5, 0.5],
      fallback: 'procedural_class_badge'
    },
    char_portrait_ranger_default_idle: {
      id: 'char_portrait_ranger_default_idle',
      tier: 1,
      domain: 'char',
      category: 'portrait',
      status: 'production',
      src: 'assets/runtime/tier1/portraits/char_portrait_ranger_default_idle.jpg',
      atlasFrame: null,
      width: 512,
      height: 512,
      anchor: [0.5, 0.5],
      fallback: 'procedural_class_badge'
    },
    char_portrait_cleric_default_idle: {
      id: 'char_portrait_cleric_default_idle',
      tier: 1,
      domain: 'char',
      category: 'portrait',
      status: 'procedural_fallback',
      src: 'assets/runtime/tier1/portraits/char_portrait_cleric_default_idle.jpg',
      atlasFrame: null,
      width: 512,
      height: 512,
      anchor: [0.5, 0.5],
      fallback: 'procedural_class_badge'
    },
    char_portrait_paladin_default_idle: {
      id: 'char_portrait_paladin_default_idle',
      tier: 1,
      domain: 'char',
      category: 'portrait',
      status: 'production',
      src: 'assets/runtime/tier1/portraits/char_portrait_paladin_default_idle.jpg',
      atlasFrame: null,
      width: 512,
      height: 512,
      anchor: [0.5, 0.5],
      fallback: 'procedural_class_badge'
    },
    city_interior_adventurers_guild_default_static: {
      id: 'city_interior_adventurers_guild_default_static',
      tier: 1,
      domain: 'city',
      category: 'interior',
      status: 'production',
      src: 'assets/runtime/tier1/interiors/city_interior_adventurers_guild_default_static.jpg',
      atlasFrame: null,
      width: 1280,
      height: 400,
      anchor: [0.5, 0.5],
      fallback: 'css_gradient_banner'
    },
    city_interior_fighters_guild_default_static: {
      id: 'city_interior_fighters_guild_default_static',
      tier: 1,
      domain: 'city',
      category: 'interior',
      status: 'production',
      src: 'assets/runtime/tier1/interiors/city_interior_fighters_guild_default_static.jpg',
      atlasFrame: null,
      width: 1280,
      height: 400,
      anchor: [0.5, 0.5],
      fallback: 'css_gradient_banner'
    },
    city_interior_thieves_guild_default_static: {
      id: 'city_interior_thieves_guild_default_static',
      tier: 1,
      domain: 'city',
      category: 'interior',
      status: 'production',
      src: 'assets/runtime/tier1/interiors/city_interior_thieves_guild_default_static.jpg',
      atlasFrame: null,
      width: 1280,
      height: 400,
      anchor: [0.5, 0.5],
      fallback: 'css_gradient_banner'
    },
    city_interior_mages_guild_default_static: {
      id: 'city_interior_mages_guild_default_static',
      tier: 1,
      domain: 'city',
      category: 'interior',
      status: 'production',
      src: 'assets/runtime/tier1/interiors/city_interior_mages_guild_default_static.jpg',
      atlasFrame: null,
      width: 1280,
      height: 400,
      anchor: [0.5, 0.5],
      fallback: 'css_gradient_banner'
    },
    city_interior_rangers_lodge_default_static: {
      id: 'city_interior_rangers_lodge_default_static',
      tier: 1,
      domain: 'city',
      category: 'interior',
      status: 'production',
      src: 'assets/runtime/tier1/interiors/city_interior_rangers_lodge_default_static.jpg',
      atlasFrame: null,
      width: 1280,
      height: 400,
      anchor: [0.5, 0.5],
      fallback: 'css_gradient_banner'
    },
    city_interior_temple_chapterhouse_default_static: {
      id: 'city_interior_temple_chapterhouse_default_static',
      tier: 1,
      domain: 'city',
      category: 'interior',
      status: 'production',
      src: 'assets/runtime/tier1/interiors/city_interior_temple_chapterhouse_default_static.jpg',
      atlasFrame: null,
      width: 1280,
      height: 400,
      anchor: [0.5, 0.5],
      fallback: 'css_gradient_banner'
    },
    city_interior_garrison_default_static: {
      id: 'city_interior_garrison_default_static',
      tier: 1,
      domain: 'city',
      category: 'interior',
      status: 'production',
      src: 'assets/runtime/tier1/interiors/city_interior_garrison_default_static.jpg',
      atlasFrame: null,
      width: 1280,
      height: 400,
      anchor: [0.5, 0.5],
      fallback: 'css_gradient_banner'
    },
    city_interior_smeltery_default_static: {
      id: 'city_interior_smeltery_default_static',
      tier: 1,
      domain: 'city',
      category: 'interior',
      status: 'production',
      src: 'assets/runtime/tier1/interiors/city_interior_smeltery_default_static.jpg',
      atlasFrame: null,
      width: 1280,
      height: 400,
      anchor: [0.5, 0.5],
      fallback: 'css_gradient_banner'
    },
    city_interior_apothecary_default_static: {
      id: 'city_interior_apothecary_default_static',
      tier: 1,
      domain: 'city',
      category: 'interior',
      status: 'production',
      src: 'assets/runtime/tier1/interiors/city_interior_apothecary_default_static.jpg',
      atlasFrame: null,
      width: 1280,
      height: 400,
      anchor: [0.5, 0.5],
      fallback: 'css_gradient_banner'
    },
    city_interior_blacksmith_default_static: {
      id: 'city_interior_blacksmith_default_static',
      tier: 1,
      domain: 'city',
      category: 'interior',
      status: 'production',
      src: 'assets/runtime/tier1/interiors/city_interior_blacksmith_default_static.jpg',
      atlasFrame: null,
      width: 1280,
      height: 400,
      anchor: [0.5, 0.5],
      fallback: 'css_gradient_banner'
    },
    city_interior_lapidary_default_static: {
      id: 'city_interior_lapidary_default_static',
      tier: 1,
      domain: 'city',
      category: 'interior',
      status: 'production',
      src: 'assets/runtime/tier1/interiors/city_interior_lapidary_default_static.jpg',
      atlasFrame: null,
      width: 1280,
      height: 400,
      anchor: [0.5, 0.5],
      fallback: 'css_gradient_banner'
    },
    city_interior_warehouse_default_static: {
      id: 'city_interior_warehouse_default_static',
      tier: 1,
      domain: 'city',
      category: 'interior',
      status: 'production',
      src: 'assets/runtime/tier1/interiors/city_interior_warehouse_default_static.jpg',
      atlasFrame: null,
      width: 1280,
      height: 400,
      anchor: [0.5, 0.5],
      fallback: 'css_gradient_banner'
    },
    dng_container_chest_gilded_closed: {
      id: 'dng_container_chest_gilded_closed',
      tier: 2,
      domain: 'dng',
      category: 'container',
      status: 'procedural_fallback',
      src: 'assets/runtime/atlases/dungeon_props_hazards.webp',
      atlasFrame: 'dng_container_chest_gilded_closed',
      width: 128,
      height: 128,
      anchor: [0.5, 0.85],
      fallback: 'drawGildedChestProp'
    },
    dng_container_chest_gilded_open: {
      id: 'dng_container_chest_gilded_open',
      tier: 2,
      domain: 'dng',
      category: 'container',
      status: 'procedural_fallback',
      src: 'assets/runtime/atlases/dungeon_props_hazards.webp',
      atlasFrame: 'dng_container_chest_gilded_open',
      width: 128,
      height: 128,
      anchor: [0.5, 0.85],
      fallback: 'drawGildedChestProp'
    },
    dng_prop_oil_barrel_default_intact: {
      id: 'dng_prop_oil_barrel_default_intact',
      tier: 2,
      domain: 'dng',
      category: 'prop',
      status: 'procedural_fallback',
      src: 'assets/runtime/atlases/dungeon_props_hazards.webp',
      atlasFrame: 'dng_prop_oil_barrel_default_intact',
      width: 128,
      height: 128,
      anchor: [0.5, 0.85],
      fallback: 'drawWorldObject'
    },
    dng_tile_wall_catacombs_ashlar_static: {
      id: 'dng_tile_wall_catacombs_ashlar_static',
      tier: 2,
      domain: 'dng',
      category: 'tile',
      status: 'procedural_fallback',
      src: 'assets/runtime/atlases/dungeon_catacombs_kit.webp',
      atlasFrame: 'dng_tile_wall_catacombs_ashlar_static',
      width: 128,
      height: 128,
      anchor: [0.5, 0.5],
      fallback: 'drawAshlarWall'
    },
    ow_poi_dungeon_starfall_idle: {
      id: 'ow_poi_dungeon_starfall_idle',
      tier: 3,
      domain: 'ow',
      category: 'poi',
      status: 'procedural_fallback',
      src: 'assets/runtime/atlases/overworld_cartography.webp',
      atlasFrame: 'ow_poi_dungeon_starfall_idle',
      width: 128,
      height: 128,
      anchor: [0.5, 0.85],
      fallback: 'drawOverworldPoi'
    }
  }
};

let activeManifest = DEFAULT_ASSET_MANIFEST;
const imageCache = {};

export function validateAssetManifest(manifestObj) {
  const errors = [];
  if (!manifestObj || typeof manifestObj !== 'object') {
    return { valid: false, errors: ['Manifest must be an object'], total: 0, productionCount: 0 };
  }
  if (!manifestObj.schemaVersion) {
    errors.push('Missing schemaVersion');
  }
  const assets = manifestObj.assets;
  if (!assets || typeof assets !== 'object') {
    return { valid: false, errors: ['Missing assets map'], total: 0, productionCount: 0 };
  }

  const keys = Object.keys(assets);
  let productionCount = 0;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const entry = assets[key];
    if (!ASSET_ID_REGEX.test(key)) {
      errors.push('Invalid canonical asset ID: ' + key);
    }
    if (!entry || entry.id !== key) {
      errors.push('Entry id mismatch for key: ' + key);
      continue;
    }
    if (entry.tier !== 1 && entry.tier !== 2 && entry.tier !== 3) {
      errors.push('Invalid tier for ' + key);
    }
    if (!entry.src || typeof entry.src !== 'string') {
      errors.push('Missing src for ' + key);
    }
    if (entry.status === 'production') {
      productionCount++;
    }
  }

  return {
    valid: errors.length === 0,
    errors: errors,
    total: keys.length,
    productionCount: productionCount
  };
}

export function getAssetRegistry() {
  return activeManifest;
}

export function resolveAsset(assetId) {
  if (!assetId || !activeManifest || !activeManifest.assets) return null;
  const entry = activeManifest.assets[assetId];
  if (!entry) return null;
  const base = activeManifest.cdnBaseUrl || '';
  return {
    id: entry.id,
    tier: entry.tier,
    domain: entry.domain,
    category: entry.category,
    status: entry.status,
    src: base ? (base + entry.src) : entry.src,
    atlasFrame: entry.atlasFrame || null,
    width: entry.width || 0,
    height: entry.height || 0,
    anchor: entry.anchor || [0.5, 0.5],
    fallback: entry.fallback || null,
    isProduction: entry.status === 'production'
  };
}

export function getProductionImageSrc(assetId) {
  const resolved = resolveAsset(assetId);
  if (!resolved || !resolved.isProduction) return null;
  return resolved.src;
}

export function getFacilityInteriorAssetId(buildingId) {
  if (!buildingId) return null;
  return FACILITY_INTERIOR_ASSET_MAP[buildingId] || null;
}

export function getHeroPortraitAssetId(classId) {
  if (!classId) return null;
  const key = String(classId).toLowerCase();
  const assetKey = key === 'bruiser' ? 'fighter' : (key === 'acolyte' ? 'cleric' : (key === 'scout' ? 'ranger' : key));
  return 'char_portrait_' + assetKey + '_default_idle';
}

export function getCachedImage(assetId, onLoad) {
  const src = getProductionImageSrc(assetId);
  if (!src) return null;
  if (typeof Image === 'undefined') return null;

  if (imageCache[assetId]) {
    const existing = imageCache[assetId];
    return existing.loaded ? existing.img : null;
  }

  const img = new Image();
  const rec = { img: img, loaded: false, failed: false };
  imageCache[assetId] = rec;

  img.onload = function() {
    rec.loaded = true;
    if (typeof onLoad === 'function') onLoad(img, assetId);
  };
  img.onerror = function() {
    rec.failed = true;
  };
  img.src = src;
  return null;
}

export function getAssetRegistryStats() {
  const check = validateAssetManifest(activeManifest);
  return {
    schemaVersion: activeManifest.schemaVersion,
    totalAssets: check.total,
    productionAssets: check.productionCount,
    fallbackAssets: check.total - check.productionCount,
    valid: check.valid
  };
}

// =============================================================================
// AT-F03 / AG-01.4 PROVISIONAL PROTOTYPE 3D & 2.5D VISUAL CONTRACT
// Separates logical visual IDs from dev-only /__proto_assets__/* URLs.
// All entries are strictly marked prototypeOnly: true and NEVER shipped in dist-web/.
// =============================================================================

export const PROTOTYPE_3D_VISUAL_MAP = {
  'building.meeting_hall.tier1': {
    visualId: 'building.meeting_hall.tier1',
    prototypeOnly: true,
    modelUrl: '/__proto_assets__/ag013/building.meeting_hall.tier1/model.glb',
    spriteUrl: '/__proto_assets__/ag013/building.meeting_hall.tier1/sprite.png',
    footprint: { w: 1, h: 1 },
    dimensions: [3.65, 4.0, 3.93],
    anchorUv: [0.5, 0.719],
    orthoScale: 7.70,
    fallbackColor: '#fbbf24',
    fallbackHeight: 1.55
  },
  'building.meeting_hall.tier2': {
    visualId: 'building.meeting_hall.tier2',
    prototypeOnly: true,
    modelUrl: '/__proto_assets__/ag013/building.meeting_hall.tier2/model.glb',
    spriteUrl: '/__proto_assets__/ag013/building.meeting_hall.tier2/sprite.png',
    footprint: { w: 1, h: 1 },
    dimensions: [2.60, 4.0, 3.80],
    anchorUv: [0.5, 0.732],
    orthoScale: 7.01,
    fallbackColor: '#f59e0b',
    fallbackHeight: 1.85
  },
  'building.hut.tier1': {
    visualId: 'building.hut.tier1',
    prototypeOnly: true,
    modelUrl: '/__proto_assets__/ag013/building.hut.tier1/model.glb',
    spriteUrl: '/__proto_assets__/ag013/building.hut.tier1/sprite.png',
    footprint: { w: 1, h: 1 },
    dimensions: [2.0, 1.75, 1.76],
    anchorUv: [0.5, 0.706],
    orthoScale: 3.67,
    fallbackColor: '#e2e8f0',
    fallbackHeight: 0.9
  },
  'building.hut.tier2': {
    visualId: 'building.hut.tier2',
    prototypeOnly: true,
    modelUrl: '/__proto_assets__/ag013/building.hut.tier2/model.glb',
    spriteUrl: '/__proto_assets__/ag013/building.hut.tier2/sprite.png',
    footprint: { w: 1, h: 1 },
    dimensions: [2.08, 2.80, 1.83],
    anchorUv: [0.5, 0.673],
    orthoScale: 4.53,
    fallbackColor: '#cbd5e1',
    fallbackHeight: 1.25
  },
  'building.garden.tier1': {
    visualId: 'building.garden.tier1',
    prototypeOnly: true,
    modelUrl: '/__proto_assets__/ag013/building.garden.tier1/model.glb',
    spriteUrl: '/__proto_assets__/ag013/building.garden.tier1/sprite.png',
    footprint: { w: 1, h: 1 },
    dimensions: [2.1, 0.85, 2.1],
    anchorUv: [0.5, 0.68],
    orthoScale: 3.8,
    fallbackColor: '#4ade80',
    fallbackHeight: 0.45
  },
  'building.well.tier1': {
    visualId: 'building.well.tier1',
    prototypeOnly: true,
    modelUrl: '/__proto_assets__/ag013/building.well.tier1/model.glb',
    spriteUrl: '/__proto_assets__/ag013/building.well.tier1/sprite.png',
    footprint: { w: 1, h: 1 },
    dimensions: [1.5, 1.8, 1.5],
    anchorUv: [0.5, 0.72],
    orthoScale: 3.4,
    fallbackColor: '#38bdf8',
    fallbackHeight: 0.85
  },
  'building.lumber_camp.tier1': {
    visualId: 'building.lumber_camp.tier1',
    prototypeOnly: true,
    modelUrl: '/__proto_assets__/ag013/building.lumber_camp.tier1/model.glb',
    spriteUrl: '/__proto_assets__/ag013/building.lumber_camp.tier1/sprite.png',
    footprint: { w: 1, h: 1 },
    dimensions: [2.4, 2.0, 2.2],
    anchorUv: [0.5, 0.71],
    orthoScale: 4.2,
    fallbackColor: '#86efac',
    fallbackHeight: 0.95
  },
  'building.adventurers_guild.tier1': {
    visualId: 'building.adventurers_guild.tier1',
    prototypeOnly: true,
    modelUrl: '/__proto_assets__/ag013/building.adventurers_guild.tier1/model.glb',
    spriteUrl: '/__proto_assets__/ag013/building.adventurers_guild.tier1/sprite.png',
    footprint: { w: 1, h: 1 },
    dimensions: [3.2, 3.4, 3.0],
    anchorUv: [0.5, 0.72],
    orthoScale: 6.4,
    fallbackColor: '#60a5fa',
    fallbackHeight: 1.4
  },
  'building.barracks.tier1': {
    visualId: 'building.barracks.tier1',
    prototypeOnly: true,
    modelUrl: '/__proto_assets__/ag013/building.barracks.tier1/model.glb',
    spriteUrl: '/__proto_assets__/ag013/building.barracks.tier1/sprite.png',
    footprint: { w: 1, h: 1 },
    dimensions: [3.0, 3.0, 2.8],
    anchorUv: [0.5, 0.71],
    orthoScale: 5.8,
    fallbackColor: '#f87171',
    fallbackHeight: 1.3
  },
  'building.watchtower.tier1': {
    visualId: 'building.watchtower.tier1',
    prototypeOnly: true,
    modelUrl: '/__proto_assets__/ag013/building.watchtower.tier1/model.glb',
    spriteUrl: '/__proto_assets__/ag013/building.watchtower.tier1/sprite.png',
    footprint: { w: 1, h: 1 },
    dimensions: [1.8, 4.2, 1.8],
    anchorUv: [0.5, 0.74],
    orthoScale: 6.2,
    fallbackColor: '#94a3b8',
    fallbackHeight: 1.75
  },
  'environment.tree': {
    visualId: 'environment.tree',
    prototypeOnly: true,
    modelUrl: '/__proto_assets__/ag013/environment.tree/model.glb',
    spriteUrl: '/__proto_assets__/ag013/environment.tree/sprite.png',
    footprint: { w: 1, h: 1 },
    dimensions: [1.8, 3.2, 1.8],
    anchorUv: [0.5, 0.78],
    orthoScale: 5.0,
    fallbackColor: '#22c55e',
    fallbackHeight: 1.35
  },
  'environment.rock': {
    visualId: 'environment.rock',
    prototypeOnly: true,
    modelUrl: '/__proto_assets__/ag013/environment.rock/model.glb',
    spriteUrl: '/__proto_assets__/ag013/environment.rock/sprite.png',
    footprint: { w: 1, h: 1 },
    dimensions: [1.4, 1.0, 1.4],
    anchorUv: [0.5, 0.72],
    orthoScale: 2.8,
    fallbackColor: '#64748b',
    fallbackHeight: 0.55
  },
  'character.hero.ual1': {
    visualId: 'character.hero.ual1',
    prototypeOnly: true,
    modelUrl: '/__proto_assets__/ual1/character.glb',
    spriteUrl: null,
    footprint: { w: 1, h: 1 },
    dimensions: [0.8, 1.8, 0.8],
    anchorUv: [0.5, 0.85],
    orthoScale: 2.6,
    fallbackColor: '#fbbf24',
    fallbackHeight: 1.15
  }
};

export function resolveCityBuildingVisualId(buildingId, level) {
  if (!buildingId || typeof buildingId !== 'string') return null;
  const lvl = Math.max(1, Number(level) || 1);
  if (buildingId === 'meeting_hall' || buildingId === 'town_hall') {
    return lvl >= 2 ? 'building.meeting_hall.tier2' : 'building.meeting_hall.tier1';
  }
  if (buildingId === 'hut') {
    return lvl >= 2 ? 'building.hut.tier2' : 'building.hut.tier1';
  }
  if (buildingId === 'garden' || buildingId === 'farmstead') return 'building.garden.tier1';
  if (buildingId === 'well' || buildingId === 'water_storage') return 'building.well.tier1';
  if (buildingId === 'silo') return 'building.hut.tier1';
  if (buildingId === 'warehouse' || buildingId === 'treasury') return 'building.hut.tier2';
  if (buildingId === 'lumber_camp' || buildingId === 'lumber_hut' || buildingId === 'sawmill') return 'building.lumber_camp.tier1';
  if (buildingId === 'guild_hall' || buildingId === 'adventurers_guild' || buildingId === 'fighters_guild' || buildingId === 'mages_guild' || buildingId === 'thieves_guild' || buildingId === 'rangers_lodge') {
    return 'building.adventurers_guild.tier1';
  }
  if (buildingId === 'barracks' || buildingId === 'fighter_camp' || buildingId === 'archer_camp') return 'building.barracks.tier1';
  if (buildingId === 'garrison' || buildingId === 'watchtower') return 'building.watchtower.tier1';
  return 'building.' + buildingId + '.tier' + (lvl >= 2 ? '2' : '1');
}

export function resolvePrototypeVisual(visualId) {
  if (!visualId || typeof visualId !== 'string') return null;
  const entry = PROTOTYPE_3D_VISUAL_MAP[visualId];
  if (!entry) return null;
  return {
    visualId: entry.visualId,
    prototypeOnly: Boolean(entry.prototypeOnly),
    modelUrl: entry.modelUrl || null,
    spriteUrl: entry.spriteUrl || null,
    footprint: { w: entry.footprint.w, h: entry.footprint.h },
    dimensions: entry.dimensions.slice(),
    anchorUv: entry.anchorUv.slice(),
    orthoScale: entry.orthoScale,
    fallbackColor: entry.fallbackColor,
    fallbackHeight: entry.fallbackHeight
  };
}
