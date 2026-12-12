// Controlled Scenario Setup Service (AT-F02.1)
// Bounded, repeat-safe scenario presets executed exclusively through the privileged command boundary.
// Replaces ad-hoc browser test state writes with deterministic, audited precondition setup.

import {
  getPrimaryCity,
  createDefaultCityPlots,
  createInventoryContainer,
  syncAllCityBuildQueueMirrors
} from '../wargame/engine/state.js';
import { ensureProgressionState } from '../progression/progressionState.js';
import { OWNER_TYPES, TRANSACTION_TYPES, getCurrencyBalance, recordCurrencyTransaction } from '../progression/currencyService.js';
import { getCanonicalPlayerId } from './canonicalIdentity.js';
import { revealOverworldVision } from '../wargame/engine/pathfinding.js';
import { normalizePersistentHeroInstance } from '../wargame/engine/state.js';
import { CLASSES, isClassDungeonEligible, isHeroDungeonEligible } from '../data/classes.js';
import { getRecruitableHeroEntry } from '../wargame/data/heroRecruitment.js';
import { normalizeEquipmentItem } from '../data/items.js';
import { normalizeActorAbilityState } from './abilityEngine.js';
import { normalizeHeroBonusStats } from './heroStats.js';
import { normalizeHeroKnowledge } from './knowledge.js';
import { getBlockingMilitaryTargetForAccess } from '../wargame/data/troops.js';
import { setScopedSettingValue, resolveScopedSetting } from './scopedSettings.js';

export const SCENARIO_PRESETS = {
  setup_training_guild: {
    id: 'setup_training_guild',
    title: 'Training & Practice Hall Ready',
    description: 'Ensures founded city has Fighters Guild Lv1, minimum playtest resources (200g / 150w / 150s), and an eligible hero (Trial Mage) stationed at the city. Repeat-safe (floor semantics).'
  },
  prepare_dungeon_entry: {
    id: 'prepare_dungeon_entry',
    title: 'Dungeon Entry Ready',
    description: 'Ensures an eligible dungeon hero party (Aldric, Bruiser) is positioned at a valid discovered dungeon entrance, clears blocking guard only if that entrance is blocked, and selects the party. Repeat-safe.'
  },
  setup_research_ready: {
    id: 'setup_research_ready',
    title: 'Research Hub Ready',
    description: 'Ensures founded city has minimum 10 General RP and 200 Gold for Tier 1 research flows. Repeat-safe (floor semantics).'
  },
  setup_multi_city_foundation: {
    id: 'setup_multi_city_foundation',
    title: 'Multi-City Foundation Fixture (Dev Only)',
    description: 'Repeat-safe MCF-01 fixture: ensures Player A owns City A1 (funded) and City A2 (Ironhold Outpost, low wood/stone for blocked-head tests), plus Rival Player B City B1 (Valkyr Rival Keep). Dev-only setup; does not enable unapproved player second-city founding.'
  },
  setup_multi_city_economy: {
    id: 'setup_multi_city_economy',
    title: 'Multi-City Economy & Queues Fixture (Dev Only)',
    description: 'Repeat-safe MCF-02A fixture: ensures A1 (Market, Smeltery, Apothecary, Fighters Guild, Academy + Trial Mage at A1), A2 (Market, Smeltery, distinct local stocks, no hero), foreign B1 (Rival Player B Market, Smeltery, Academy), and independent RP floors.'
  },
  setup_multi_city_economic_rules: {
    id: 'setup_multi_city_economic_rules',
    title: 'Multi-City Economic Rules & Scheduling Fixture (Dev Only)',
    description: 'Repeat-safe MCF-02B fixture: builds on setup_multi_city_economy; adds Silo (320/700 Food for demolition excess preview) & Warehouse (346/350 Ingots for crafting overflow accounting) in A1, preserves civic instanceId, and sets fixture-only smeltery_batch_duration_ms=5000 on world.'
  },
  setup_city_expansion_founding: {
    id: 'setup_city_expansion_founding',
    title: 'City Expansion & Founding Ready (MCF-02C)',
    description: 'Repeat-safe MCF-02C playtest fixture: ensures primary city has Meeting Hall Lv 5, four storage families (Silo, Water Storage, Warehouse, Treasury), Academy Lv 1, Smeltery Lv 1, Economy I / Metallurgy I / Military I / Expansion I completed, population >= 10, and stockpiles ready to recruit an Expansion Settler.'
  }
};

export function listScenarioPresets() {
  return Object.keys(SCENARIO_PRESETS).map(function(k) {
    return Object.assign({}, SCENARIO_PRESETS[k]);
  });
}

function _scenResolveCity(simHost, params) {
  if (!simHost || !simHost.state || !simHost.state.world) return null;
  const w = simHost.state.world;
  if (params && params.cityId) {
    return (w.cities && w.cities[params.cityId]) || null;
  }
  return getPrimaryCity(simHost.state);
}

function _scenEnsureHeroPresentAtCity(simHost, city, classId, heroName, targetHeroId) {
  const w = simHost.state.world;
  if (!Array.isArray(w.heroes)) w.heroes = [];
  if (!w.overworld) w.overworld = { units: [], pois: [], fog: {} };
  if (!Array.isArray(w.overworld.units)) w.overworld.units = [];

  let hero = null;
  if (targetHeroId) {
    hero = w.heroes.find(function(h) { return h && h.id === targetHeroId; }) || null;
  } else {
    hero = w.heroes.find(function(h) { return h && h.classId === classId; }) || null;
  }
  let createdHero = false;

  if (!hero) {
    const pid = getCanonicalPlayerId(simHost.state);
    const recDef = getRecruitableHeroEntry(classId);
    const sCls = CLASSES[classId] || CLASSES.bruiser;
    const heroId = 'hero_scen_' + classId + '_' + (w.heroes.length + 1);
    const startEq = {};
    const eqKeys = ['weapon', 'armor', 'helm', 'boots', 'accessory', 'pickaxe'];
    for (let ei = 0; ei < eqKeys.length; ei++) {
      const ek = eqKeys[ei];
      startEq[ek] = (sCls.starterGear && sCls.starterGear[ek])
        ? normalizeEquipmentItem(Object.assign(JSON.parse(JSON.stringify(sCls.starterGear[ek])), { isSecured: true }))
        : null;
    }
    hero = normalizePersistentHeroInstance({
      id: heroId,
      ownerId: pid,
      ownerPlayerId: pid,
      homeCityId: city.id,
      classId: sCls.id || classId,
      className: (recDef && recDef.name) || sCls.name,
      title: (recDef && recDef.title) || sCls.title || sCls.name,
      icon: (recDef && recDef.icon) || '✨',
      color: (recDef && recDef.color) || sCls.color || '#c084fc',
      name: heroName || sCls.name,
      level: 1,
      xp: 0,
      maxXp: 60,
      statPoints: 0,
      talentPoints: 0,
      talentsAllocated: {},
      bonusStats: normalizeHeroBonusStats(null),
      knowledge: normalizeHeroKnowledge(null),
      stats: recDef && recDef.baseStats ? Object.assign({}, recDef.baseStats) : undefined,
      cosmetics: { cloak: null, aura: null, banner_crest: null, weapon_glow: null },
      equipment: startEq,
      bagGear: [],
      carriedPack: [],
      _consumablesMigrated: true,
      canEnterDungeon: isClassDungeonEligible(sCls.id || classId),
      location: 'overworld',
      x: city.x,
      y: city.y,
      statuses: []
    });
    normalizeActorAbilityState(hero);
    w.heroes.push(hero);
    createdHero = true;
  } else {
    // Re-normalize existing scenario hero so repeat runs repair any legacy missing metadata
    normalizePersistentHeroInstance(hero);
  }

  let unit = w.overworld.units.find(function(u) { return u && u.alive && u.leaderHeroId === hero.id; }) || null;
  if (!unit) {
    const sCls = CLASSES[hero.classId] || { name: hero.classId, hpBase: 100, vision: 5 };
    const maxHp = (hero.stats && hero.stats.maxHp) || hero.maxHp || sCls.hpBase || 100;
    unit = {
      id: 'unit_scen_' + hero.id,
      type: 'hero_party',
      unitType: 'hero_party',
      name: hero.name + ' (' + sCls.name + ')',
      shortName: hero.name,
      ownerId: getCanonicalPlayerId(simHost.state),
      ownerPlayerId: getCanonicalPlayerId(simHost.state),
      x: city.x,
      y: city.y,
      hp: hero.hp || maxHp,
      maxHp: maxHp,
      vision: sCls.vision || 5,
      visionRadius: sCls.vision || 5,
      alive: true,
      status: 'idle',
      canEnterDungeon: isHeroDungeonEligible(hero),
      leaderHeroId: hero.id,
      heroId: hero.id,
      heroClassId: hero.classId,
      heroIds: [hero.id],
      cargo: { ores: {}, gems: [], gear: [] },
      marchPlan: null
    };
    w.overworld.units.push(unit);
  }

  return { hero: hero, unit: unit, createdHero: createdHero };
}

export function applyScenarioPreset(presetId, params, runtime) {
  const p = params || {};
  const simHost = runtime && runtime.simHost;
  const appContext = runtime && runtime.appContext;

  if (!presetId || !SCENARIO_PRESETS[presetId]) {
    return {
      ok: false,
      code: 'INVALID_PAYLOAD',
      reason: 'Unknown scenario preset "' + String(presetId || '') + '". Valid: ' + Object.keys(SCENARIO_PRESETS).join(', ')
    };
  }
  if (!simHost || !simHost.state || !simHost.state.world) {
    return { ok: false, code: 'PRECONDITION_FAILED', reason: 'No active campaign world. Start a campaign first.' };
  }
  if (appContext && typeof appContext.getActiveContext === 'function' && appContext.getActiveContext() === 'dungeon') {
    return { ok: false, code: 'INVALID_CONTEXT', reason: 'Scenario presets require strategy context; exit dungeon or Practice Hall first.' };
  }

  const city = _scenResolveCity(simHost, p);
  if (!city) {
    return { ok: false, code: 'PRECONDITION_FAILED', reason: 'No founded city available. Found a city before running scenario "' + presetId + '".' };
  }

  const w = simHost.state.world;
  const pid = getCanonicalPlayerId(simHost.state);

  // ---------------------------------------------------------------------------
  // 1. setup_training_guild
  // ---------------------------------------------------------------------------
  if (presetId === 'setup_training_guild') {
    const desiredClass = (typeof p.classId === 'string' && p.classId.trim()) ? p.classId.trim() : 'mage';
    const desiredName = (typeof p.heroName === 'string' && p.heroName.trim()) ? p.heroName.trim() : 'Trial Mage';
    if (!CLASSES[desiredClass]) {
      return { ok: false, code: 'INVALID_PAYLOAD', reason: 'Unknown classId "' + desiredClass + '" for setup_training_guild.' };
    }

    const existingHero = (w.heroes || []).find(function(h) { return h && h.classId === desiredClass; }) || null;
    if (existingHero) {
      const existingUnit = (w.overworld && Array.isArray(w.overworld.units))
        ? w.overworld.units.find(function(u) { return u && u.alive && u.leaderHeroId === existingHero.id; })
        : null;
      if (existingHero.location === 'dungeon' || (existingUnit && existingUnit.status === 'in_dungeon')) {
        return { ok: false, code: 'PRECONDITION_FAILED', reason: 'Hero "' + existingHero.name + '" is currently in a dungeon.' };
      }
    }

    const plots = Array.isArray(city.plots) ? city.plots : [];
    const hasGuildPlot = plots.some(function(pl) { return pl && pl.buildingId === 'fighters_guild'; });
    const emptyPlot = hasGuildPlot ? null : plots.find(function(pl) { return pl && !pl.buildingId && !pl.underConstruction; });

    // Pre-validate plot availability before mutating anything
    if (!hasGuildPlot && !emptyPlot && plots.length > 0) {
      return { ok: false, code: 'PRECONDITION_FAILED', reason: 'No empty city plot available to place Fighters Guild.' };
    }

    if (!city.buildings) city.buildings = {};
    let builtGuild = false;
    if ((city.buildings.fighters_guild || 0) < 1) {
      city.buildings.fighters_guild = 1;
      builtGuild = true;
    }
    if (!hasGuildPlot && emptyPlot) {
      emptyPlot.buildingId = 'fighters_guild';
      emptyPlot.level = Math.max(1, city.buildings.fighters_guild || 1);
      builtGuild = true;
    }

    // Floor semantics: guarantee minimums without stacking infinite grants on rerun
    if (!city.stockpile) city.stockpile = {};
    const floors = { gold: 200, wood: 150, stone: 150 };
    const toppedResources = {};
    const floorKeys = Object.keys(floors);
    for (let i = 0; i < floorKeys.length; i++) {
      const rk = floorKeys[i];
      const cur = Number(city.stockpile[rk] || 0);
      if (cur < floors[rk]) {
        toppedResources[rk] = floors[rk] - cur;
        city.stockpile[rk] = floors[rk];
      }
    }

    const ensured = _scenEnsureHeroPresentAtCity(simHost, city, desiredClass, desiredName, existingHero ? existingHero.id : null);
    ensured.unit.x = city.x;
    ensured.unit.y = city.y;
    ensured.unit.status = 'idle';
    ensured.unit.marchPlan = null;
    ensured.hero.location = 'overworld';

    return {
      ok: true,
      data: {
        presetId: presetId,
        cityId: city.id,
        heroId: ensured.hero.id,
        heroName: ensured.hero.name,
        builtGuild: builtGuild,
        createdHero: ensured.createdHero,
        toppedResources: toppedResources
      },
      summary: 'Scenario setup_training_guild ready (city=' + city.name + ', Fighters Guild Lv' + city.buildings.fighters_guild + ', hero=' + ensured.hero.name + ').'
    };
  }

  // ---------------------------------------------------------------------------
  // 2. prepare_dungeon_entry
  // ---------------------------------------------------------------------------
  if (presetId === 'prepare_dungeon_entry') {
    const ow = w.overworld;
    if (!ow || !Array.isArray(ow.pois) || ow.pois.length === 0) {
      return { ok: false, code: 'PRECONDITION_FAILED', reason: 'Overworld POIs are unavailable.' };
    }

    let poi = null;
    if (p.poiId) {
      poi = ow.pois.find(function(x) { return x && x.id === p.poiId && x.type === 'dungeon_entrance'; }) || null;
      if (!poi) {
        return { ok: false, code: 'INVALID_SCOPE', reason: 'Dungeon entrance POI "' + p.poiId + '" not found.' };
      }
    } else {
      poi = ow.pois.find(function(x) { return x && x.type === 'dungeon_entrance'; }) || null;
      if (!poi) {
        return { ok: false, code: 'PRECONDITION_FAILED', reason: 'No dungeon_entrance POI exists on overworld.' };
      }
    }

    // Pre-validate existing eligible hero & unit state BEFORE mutating world
    let existingEligibleHero = (w.heroes || []).find(function(h) { return h && isHeroDungeonEligible(h); }) || null;
    if (existingEligibleHero) {
      const existingUnit = (ow.units || []).find(function(u) { return u && u.alive && u.leaderHeroId === existingEligibleHero.id; }) || null;
      if (existingEligibleHero.location === 'dungeon' || (existingUnit && existingUnit.status === 'in_dungeon')) {
        return { ok: false, code: 'PRECONDITION_FAILED', reason: 'Hero "' + existingEligibleHero.name + '" is currently in a dungeon.' };
      }
      if (existingUnit && !existingUnit.canEnterDungeon) {
        return { ok: false, code: 'PRECONDITION_FAILED', reason: 'Existing party unit for hero "' + existingEligibleHero.name + '" cannot enter dungeons.' };
      }
    }

    // Reuse an existing eligible hero (by exact hero.id) or recruit default Aldric (Bruiser)
    let hero = existingEligibleHero;
    let unit = null;
    let createdHero = false;
    if (!hero) {
      const ensured = _scenEnsureHeroPresentAtCity(simHost, city, 'bruiser', 'Aldric', null);
      hero = ensured.hero;
      unit = ensured.unit;
      createdHero = ensured.createdHero;
    } else {
      const ensuredExisting = _scenEnsureHeroPresentAtCity(simHost, city, hero.classId, hero.name, hero.id);
      unit = ensuredExisting.unit;
    }

    if (!unit || !unit.canEnterDungeon) {
      return { ok: false, code: 'PRECONDITION_FAILED', reason: 'No dungeon-capable party unit available for hero "' + hero.name + '".' };
    }

    // Clear blocking military guard ONLY when that specific POI is currently blocked
    const clearedBlockingGuardIds = [];
    const blocker = getBlockingMilitaryTargetForAccess(ow, 'overworld_poi', poi.id);
    if (blocker && blocker.status !== 'cleared') {
      blocker.status = 'cleared';
      clearedBlockingGuardIds.push(blocker.id);
    }

    // Reveal vision around POI, position party at POI, and select party
    unit.x = poi.x;
    unit.y = poi.y;
    unit.status = 'idle';
    unit.marchPlan = null;
    unit.movePlan = null;
    ow.selectedUnitId = unit.id;
    poi.discovered = true;
    if (typeof revealOverworldVision === 'function') {
      revealOverworldVision(ow, poi.x, poi.y, 2);
    }

    return {
      ok: true,
      data: {
        presetId: presetId,
        heroId: hero.id,
        heroName: hero.name,
        unitId: unit.id,
        poiId: poi.id,
        poiName: poi.name || poi.id,
        x: poi.x,
        y: poi.y,
        createdHero: createdHero,
        clearedBlockingGuardIds: clearedBlockingGuardIds
      },
      summary: 'Scenario prepare_dungeon_entry ready (hero=' + hero.name + ' at ' + (poi.name || poi.id) + ', clearedGuards=' + clearedBlockingGuardIds.length + ').'
    };
  }

  // ---------------------------------------------------------------------------
  // 3. setup_research_ready
  // ---------------------------------------------------------------------------
  if (presetId === 'setup_research_ready') {
    if (p.minRp !== undefined && (typeof p.minRp !== 'number' || !isFinite(p.minRp) || p.minRp < 0 || p.minRp > 10000)) {
      return { ok: false, code: 'INVALID_PAYLOAD', reason: 'setup_research_ready minRp must be a finite number in [0, 10000].' };
    }
    if (p.minGold !== undefined && (typeof p.minGold !== 'number' || !isFinite(p.minGold) || p.minGold < 0 || p.minGold > 100000)) {
      return { ok: false, code: 'INVALID_PAYLOAD', reason: 'setup_research_ready minGold must be a finite number in [0, 100000].' };
    }

    const prog = ensureProgressionState(w);
    const minRp = (typeof p.minRp === 'number') ? p.minRp : 10;
    const minGold = (typeof p.minGold === 'number') ? Math.floor(p.minGold) : 200;

    const currentRp = getCurrencyBalance(prog.currencyLedger, pid, OWNER_TYPES.PLAYER, 'rp_general').available;
    const rpDelta = Math.max(0, Math.round((minRp - currentRp) * 100000) / 100000);
    if (rpDelta > 0) {
      const txRes = recordCurrencyTransaction(prog.currencyLedger, {
        ownerId: pid,
        ownerType: OWNER_TYPES.PLAYER,
        currencyId: 'rp_general',
        amount: rpDelta,
        transactionType: TRANSACTION_TYPES.ADJUSTMENT,
        source: 'scenario_setup_research_ready',
        nowMs: (w.clock && w.clock.simTimeMs) || 0
      });
      if (!txRes || !txRes.ok) {
        return { ok: false, code: 'EXECUTION_REJECTED', reason: (txRes && txRes.reason) || 'Failed to record scenario RP transaction.' };
      }
    }

    if (!city.stockpile) city.stockpile = {};
    const currentGold = Number(city.stockpile.gold || 0);
    const goldDelta = Math.max(0, minGold - currentGold);
    if (goldDelta > 0) {
      city.stockpile.gold = minGold;
    }

    const finalRp = getCurrencyBalance(prog.currencyLedger, pid, OWNER_TYPES.PLAYER, 'rp_general').available;
    return {
      ok: true,
      data: {
        presetId: presetId,
        cityId: city.id,
        rpGeneralBalance: finalRp,
        rpDeltaAdded: rpDelta,
        goldBalance: city.stockpile.gold,
        goldDeltaAdded: goldDelta
      },
      summary: 'Scenario setup_research_ready ready (rp_general=' + finalRp + ', gold=' + city.stockpile.gold + ').'
    };
  }

  // ---------------------------------------------------------------------------
  // 4. setup_multi_city_foundation (MCF-01 Authorized Repeat-Safe Dev Fixture)
  // ---------------------------------------------------------------------------
  if (presetId === 'setup_multi_city_foundation') {
    const ow = w.overworld || { width: 20, height: 15, tiles: [] };
    const mapW = ow.width || (Array.isArray(ow.tiles) && ow.tiles[0] ? ow.tiles[0].length : 20);
    const mapH = ow.height || (Array.isArray(ow.tiles) ? ow.tiles.length : 15);
    const simNow = (w.clock && w.clock.simTimeMs) || 0;

    function findFreeTileNear(baseX, baseY, usedSet) {
      const bx = ((baseX % mapW) + mapW) % mapW;
      const by = ((baseY % mapH) + mapH) % mapH;
      const candidates = [
        { x: (bx + 3) % mapW, y: by },
        { x: (bx + mapW - 3) % mapW, y: by },
        { x: bx, y: (by + 3) % mapH },
        { x: (bx + 4) % mapW, y: (by + 2) % mapH }
      ];
      for (let i = 0; i < candidates.length; i++) {
        const key = candidates[i].x + ',' + candidates[i].y;
        if (!usedSet[key]) {
          usedSet[key] = true;
          return candidates[i];
        }
      }
      for (let y = 0; y < mapH; y++) {
        for (let x = 0; x < mapW; x++) {
          const key = x + ',' + y;
          if (!usedSet[key]) {
            usedSet[key] = true;
            return { x: x, y: y };
          }
        }
      }
      return { x: Math.min(mapW - 1, baseX + 1), y: baseY };
    }

    const usedTiles = {};
    const existingIds = Object.keys(w.cities || {});
    for (let i = 0; i < existingIds.length; i++) {
      const ec = w.cities[existingIds[i]];
      if (ec) usedTiles[ec.x + ',' + ec.y] = true;
    }

    // Ensure City A1 (primary owned city excluding fixture IDs unless explicitly requested)
    let cityA1 = city;
    if (!p.cityId && (cityA1.id === 'city_mcf_a2' || cityA1.id === 'city_mcf_b1')) {
      const nonFixtureOwned = Object.keys(w.cities || {}).map(function(id) { return w.cities[id]; }).find(function(c) {
        return c && c.id !== 'city_mcf_a2' && c.id !== 'city_mcf_b1' && (c.ownerPlayerId === pid || (!c.ownerPlayerId && !c.ownerId));
      });
      if (nonFixtureOwned) cityA1 = nonFixtureOwned;
    }
    cityA1.ownerPlayerId = pid;
    if (!cityA1.stockpile) cityA1.stockpile = {};
    const a1Floor = { wood: 120, stone: 120, food: 120, gold: 100, water: 100, ore: 40, ingots: 0 };
    const a1Keys = Object.keys(a1Floor);
    for (let i = 0; i < a1Keys.length; i++) {
      const rk = a1Keys[i];
      if (Number(cityA1.stockpile[rk] || 0) < a1Floor[rk]) {
        cityA1.stockpile[rk] = a1Floor[rk];
      }
    }

    // Ensure City A2 (owned by Player A, distinct low wood/stone balance for blocked-head testing)
    const cityA2Id = 'city_mcf_a2';
    let createdA2 = false;
    if (!w.cities[cityA2Id]) {
      const posA2 = findFreeTileNear(cityA1.x || 5, cityA1.y || 5, usedTiles);
      w.cities[cityA2Id] = {
        id: cityA2Id,
        ownerPlayerId: pid,
        name: 'Ironhold Outpost',
        x: posA2.x,
        y: posA2.y,
        level: 1,
        foundedAtSimMs: simNow,
        stockpile: { wood: 5, stone: 5, food: 80, gold: 20, water: 80, ore: 10, ingots: 0 },
        provisions: { potions: 1, recalls: 0 },
        gems: { ruby: 0, emerald: 0, sapphire: 0, topaz: 0, void_diamond: 0 },
        population: { current: 5, max: 10, growthProgress: 0, starving: false, starveTicks: 0 },
        buildings: { meeting_hall: 1 },
        plots: createDefaultCityPlots(),
        selectedPlotIndex: 27,
        buildQueue: [],
        maxBuildQueueSlots: 3,
        recruitmentQueue: [],
        troopTrainingQueue: [],
        maxTroopQueueSlots: 3,
        storage: createInventoryContainer('city_storage_' + cityA2Id, 'Ironhold Outpost Vault', 200)
      };
      revealOverworldVision(ow, posA2.x, posA2.y, 4);
      createdA2 = true;
    } else {
      w.cities[cityA2Id].ownerPlayerId = pid;
      if (p.resetA2LowBalance === true) {
        w.cities[cityA2Id].stockpile.wood = 5;
        w.cities[cityA2Id].stockpile.stone = 5;
      }
    }

    // Ensure Foreign City B1 (owned by Rival Player B — must never be mutable or inspectable as owned)
    const rivalPlayerId = 'player_rival_b';
    const cityB1Id = 'city_mcf_b1';
    let createdB1 = false;
    if (!w.cities[cityB1Id]) {
      const posB1 = findFreeTileNear((cityA1.x || 5) + 5, (cityA1.y || 5) + 3, usedTiles);
      w.cities[cityB1Id] = {
        id: cityB1Id,
        ownerPlayerId: rivalPlayerId,
        name: 'Valkyr Rival Keep',
        x: posB1.x,
        y: posB1.y,
        level: 1,
        foundedAtSimMs: simNow,
        stockpile: { wood: 150, stone: 150, food: 150, gold: 200, water: 150, ore: 50, ingots: 0 },
        provisions: { potions: 2, recalls: 1 },
        gems: { ruby: 0, emerald: 0, sapphire: 0, topaz: 0, void_diamond: 0 },
        population: { current: 5, max: 10, growthProgress: 0, starving: false, starveTicks: 0 },
        buildings: { meeting_hall: 1 },
        plots: createDefaultCityPlots(),
        selectedPlotIndex: 27,
        buildQueue: [],
        maxBuildQueueSlots: 3,
        recruitmentQueue: [],
        troopTrainingQueue: [],
        maxTroopQueueSlots: 3,
        storage: createInventoryContainer('city_storage_' + cityB1Id, 'Valkyr Rival Keep Vault', 200)
      };
      createdB1 = true;
    } else {
      w.cities[cityB1Id].ownerPlayerId = rivalPlayerId;
    }

    w.activeCityId = cityA1.id;
    syncAllCityBuildQueueMirrors(simHost.state);
    simHost.state._dirty = true;

    return {
      ok: true,
      data: {
        presetId: presetId,
        playerId: pid,
        cityA1Id: cityA1.id,
        cityA2Id: cityA2Id,
        foreignCityB1Id: cityB1Id,
        rivalPlayerId: rivalPlayerId,
        createdA2: createdA2,
        createdB1: createdB1
      },
      summary: 'Scenario setup_multi_city_foundation ready (owned: ' + cityA1.id + ' & ' + cityA2Id + '; foreign: ' + cityB1Id + ').'
    };
  }

  // ---------------------------------------------------------------------------
  // 5. setup_multi_city_economy (MCF-02A Repeat-Safe Local Economy & Player Queues Fixture)
  // ---------------------------------------------------------------------------
  if (presetId === 'setup_multi_city_economy') {
    const baseRes = applyScenarioPreset('setup_multi_city_foundation', p, runtime);
    if (!baseRes || !baseRes.ok) return baseRes;

    const cityA1 = w.cities[baseRes.data.cityA1Id];
    const cityA2 = w.cities[baseRes.data.cityA2Id];
    const cityB1 = w.cities[baseRes.data.foreignCityB1Id];
    const rivalPlayerId = baseRes.data.rivalPlayerId;
    const simNow = (w.clock && typeof w.clock.simTimeMs === 'number') ? w.clock.simTimeMs : 0;

    function ensureBuilding(targetCity, buildingId, minLevel) {
      if (!targetCity) return false;
      if (!targetCity.buildings) targetCity.buildings = {};
      let changed = false;
      const lvl = Math.max(1, Number(minLevel || 1));
      if ((targetCity.buildings[buildingId] || 0) < lvl) {
        targetCity.buildings[buildingId] = lvl;
        changed = true;
      }
      if (Array.isArray(targetCity.plots)) {
        const existingPlot = targetCity.plots.find(function(pl) { return pl && pl.buildingId === buildingId; });
        if (existingPlot) {
          if ((existingPlot.level || 0) < lvl) {
            existingPlot.level = lvl;
            changed = true;
          }
        } else {
          const emptyPlot = targetCity.plots.find(function(pl) { return pl && !pl.buildingId && !pl.underConstruction; });
          if (emptyPlot) {
            emptyPlot.buildingId = buildingId;
            emptyPlot.level = lvl;
            emptyPlot.underConstruction = false;
            changed = true;
          }
        }
      }
      return changed;
    }

    function applyStockValues(targetCity, targets, forceExact) {
      if (!targetCity) return;
      if (!targetCity.stockpile) targetCity.stockpile = {};
      const keys = Object.keys(targets);
      for (let i = 0; i < keys.length; i++) {
        const rk = keys[i];
        if (forceExact) {
          targetCity.stockpile[rk] = targets[rk];
        } else if (Number(targetCity.stockpile[rk] || 0) < targets[rk]) {
          targetCity.stockpile[rk] = targets[rk];
        }
      }
    }

    const forceExact = p.resetControlledStocks === true;
    // City A1: Full local service hub (Market Lv2 for Tier 1+2 gear commerce) + Trial Mage physically present at A1
    ensureBuilding(cityA1, 'market_post', 2);
    ensureBuilding(cityA1, 'smeltery', 1);
    ensureBuilding(cityA1, 'apothecary', 1);
    ensureBuilding(cityA1, 'fighters_guild', 1);
    ensureBuilding(cityA1, 'arcane_academy', 1);
    applyStockValues(cityA1, { wood: 140, stone: 120, food: 120, gold: 220, water: 100, ore: 40, ingots: 4 }, forceExact);
    if (!cityA1.provisions) cityA1.provisions = { potions: 0, recalls: 0 };
    if (forceExact || (cityA1.provisions.potions || 0) < 2) cityA1.provisions.potions = 2;
    if (forceExact || (cityA1.provisions.recalls || 0) < 1) cityA1.provisions.recalls = 1;

    function ensureSeededVaultItem(targetCity, itemSpec) {
      if (!targetCity) return;
      if (!targetCity.storage || !Array.isArray(targetCity.storage.items)) {
        targetCity.storage = createInventoryContainer('city_storage_' + targetCity.id, targetCity.name + ' Vault Storage', 200);
      }
      if (forceExact) {
        targetCity.storage.items = targetCity.storage.items.filter(function(it) {
          return it && it.uid !== itemSpec.uid;
        });
      }
      const hasSeedFlag = Boolean(targetCity._mcfEconVaultSeeded && targetCity._mcfEconVaultSeeded[itemSpec.uid]);
      const alreadyPresent = targetCity.storage.items.some(function(it) { return it && it.uid === itemSpec.uid; });
      if (!alreadyPresent && (forceExact || !hasSeedFlag)) {
        targetCity.storage.items.push(normalizeEquipmentItem(Object.assign({}, itemSpec)));
        if (!targetCity._mcfEconVaultSeeded) targetCity._mcfEconVaultSeeded = {};
        targetCity._mcfEconVaultSeeded[itemSpec.uid] = true;
      }
    }

    ensureSeededVaultItem(cityA1, {
      uid: 'relic_scen_a1_blade',
      name: 'Tarnished Vault Blade',
      slot: 'weapon',
      rarity: 'uncommon',
      atk: 6,
      value: 55,
      isSecured: true
    });

    // Ensure Trial Mage is stationed strictly at A1 (never relocated to A2)
    const heroEns = _scenEnsureHeroPresentAtCity(simHost, cityA1, 'mage', 'Trial Mage', null);
    if (heroEns && heroEns.hero) {
      heroEns.hero.ownerPlayerId = pid;
      heroEns.hero.ownerId = pid;
      heroEns.hero.homeCityId = cityA1.id;
    }
    if (heroEns && heroEns.unit) {
      heroEns.unit.x = cityA1.x;
      heroEns.unit.y = cityA1.y;
      heroEns.unit.ownerPlayerId = pid;
      heroEns.unit.ownerId = pid;
    }

    // City A2: Market Lv1 + Smeltery Lv1 (distinct controlled local stocks, Gold 40 < 65g gear cost, NO hero stationed at A2)
    ensureBuilding(cityA2, 'market_post', 1);
    ensureBuilding(cityA2, 'smeltery', 1);
    applyStockValues(cityA2, { wood: 45, stone: 25, food: 60, gold: 40, water: 60, ore: 20, ingots: 0 }, forceExact);
    ensureSeededVaultItem(cityA2, {
      uid: 'relic_scen_a2_charm',
      name: 'Ironhold Assay Charm',
      slot: 'accessory',
      rarity: 'common',
      value: 25,
      isSecured: true
    });

    // Foreign City B1: Rival Player B facilities & stocks
    ensureBuilding(cityB1, 'market_post', 2);
    ensureBuilding(cityB1, 'smeltery', 1);
    ensureBuilding(cityB1, 'arcane_academy', 1);
    applyStockValues(cityB1, { wood: 160, stone: 140, food: 150, gold: 260, water: 150, ore: 50, ingots: 0 }, forceExact);

    // Repeat-safe independent RP floors for Player A and Rival Player B (never double-grants!)
    const prog = ensureProgressionState(w);
    function ensureRpFloor(ownerId, currencyId, minBal) {
      const cur = getCurrencyBalance(prog.currencyLedger, ownerId, OWNER_TYPES.PLAYER, currencyId).available;
      if (cur < minBal) {
        const delta = Math.round((minBal - cur) * 100000) / 100000;
        recordCurrencyTransaction(prog.currencyLedger, {
          ownerId: ownerId,
          ownerType: OWNER_TYPES.PLAYER,
          currencyId: currencyId,
          amount: delta,
          transactionType: TRANSACTION_TYPES.AWARD,
          source: 'scenario_setup_multi_city_economy',
          referenceId: 'floor:' + ownerId + ':' + currencyId,
          nowMs: simNow
        });
      }
    }
    ensureRpFloor(pid, 'rp_general', 10);
    ensureRpFloor(pid, 'rp_adventurer', 5);
    ensureRpFloor(rivalPlayerId, 'rp_general', 10);
    ensureRpFloor(rivalPlayerId, 'rp_adventurer', 5);
    if (!prog.lastAccrualAtMsByPlayer || typeof prog.lastAccrualAtMsByPlayer !== 'object') {
      prog.lastAccrualAtMsByPlayer = {};
    }
    if (typeof prog.lastAccrualAtMsByPlayer[pid] !== 'number') prog.lastAccrualAtMsByPlayer[pid] = simNow;
    if (typeof prog.lastAccrualAtMsByPlayer[rivalPlayerId] !== 'number') prog.lastAccrualAtMsByPlayer[rivalPlayerId] = simNow;

    w.activeCityId = cityA1.id;
    syncAllCityBuildQueueMirrors(simHost.state);
    simHost.state._dirty = true;

    return {
      ok: true,
      data: {
        presetId: presetId,
        playerId: pid,
        rivalPlayerId: rivalPlayerId,
        cityA1Id: cityA1.id,
        cityA2Id: cityA2.id,
        foreignCityB1Id: cityB1.id,
        heroId: heroEns && heroEns.hero ? heroEns.hero.id : null
      },
      summary: 'Scenario setup_multi_city_economy ready (A1=' + cityA1.id + ' [Market/Smeltery/Apothecary/Guild/Academy + Trial Mage], A2=' + cityA2.id + ' [Market/Smeltery, no hero], B1=' + cityB1.id + ' [Rival]).'
    };
  }

  // ---------------------------------------------------------------------------
  // 6. setup_multi_city_economic_rules (MCF-02B Repeat-Safe Economic Rules & Scheduling Fixture)
  // ---------------------------------------------------------------------------
  if (presetId === 'setup_multi_city_economic_rules') {
    const econRes = applyScenarioPreset('setup_multi_city_economy', p, runtime);
    if (!econRes || !econRes.ok) return econRes;

    const cityA1 = w.cities[econRes.data.cityA1Id];
    const cityA2 = w.cities[econRes.data.cityA2Id];
    const cityB1 = w.cities[econRes.data.foreignCityB1Id];

    function ensureFixtureBuilding(targetCity, buildingId, minLevel) {
      if (!targetCity) return null;
      if (!targetCity.buildings) targetCity.buildings = {};
      const lvl = Math.max(1, Number(minLevel || 1));
      targetCity.buildings[buildingId] = Math.max(targetCity.buildings[buildingId] || 0, lvl);
      let plot = null;
      if (Array.isArray(targetCity.plots)) {
        plot = targetCity.plots.find(function(pl) { return pl && pl.buildingId === buildingId; }) || null;
        if (plot) {
          plot.level = Math.max(plot.level || 1, lvl);
          plot.underConstruction = false;
          plot.demolishing = false;
          plot.demolishingAwaitingConfirm = false;
        } else {
          plot = targetCity.plots.find(function(pl) { return pl && !pl.buildingId && !pl.underConstruction; }) || null;
          if (plot) {
            plot.buildingId = buildingId;
            plot.level = lvl;
            plot.underConstruction = false;
            plot.demolishing = false;
            plot.demolishingAwaitingConfirm = false;
          }
        }
      }
      return plot;
    }

    // Ensure stable civic instanceId on A1 & A2
    const ensureCivicId = function(c) {
      if (!c || !Array.isArray(c.plots)) return;
      const mhPlot = c.plots.find(function(pl) { return pl && pl.buildingId === 'meeting_hall'; });
      if (mhPlot && !mhPlot.instanceId) mhPlot.instanceId = 'civic_' + c.id;
      if (mhPlot) c.civicInstanceId = mhPlot.instanceId;
    };
    ensureCivicId(cityA1);
    ensureCivicId(cityA2);

    // City A1: Add Silo Lv1 (+500 Food -> 700 cap) and Warehouse Lv1 (+250 Ingots -> 350 cap, +500 Wood/Stone/Ore)
    const siloPlot = ensureFixtureBuilding(cityA1, 'silo', 1);
    const warehousePlot = ensureFixtureBuilding(cityA1, 'warehouse', 1);
    const smelteryPlotA1 = ensureFixtureBuilding(cityA1, 'smeltery', 1);
    if (!cityA1.stockpile) cityA1.stockpile = {};
    // Repeat-safe deterministic floors (or exact on reset):
    // Food 320 (> post-Silo cap 200 -> 120 excess loss on Silo demolition preview!)
    // Ingots 346 (4 room under Warehouse Lv1 cap 350 -> 3-batch smelt of 6 yields +4 credited / 2 discarded!)
    const resetExact = p.resetControlledStocks === true;
    const a1Targets = { food: 320, wood: 180, stone: 160, gold: 240, water: 120, ore: 50, ingots: 346 };
    const a1Keys = Object.keys(a1Targets);
    for (let i = 0; i < a1Keys.length; i++) {
      const k = a1Keys[i];
      if (resetExact || (cityA1.stockpile[k] || 0) < a1Targets[k]) {
        cityA1.stockpile[k] = a1Targets[k];
      }
    }
    if (!Array.isArray(cityA1.craftingQueue)) cityA1.craftingQueue = [];
    if (!Array.isArray(cityA1.accountingLog)) cityA1.accountingLog = [];

    // City A2: Independent Smeltery queue fixture
    ensureFixtureBuilding(cityA2, 'smeltery', 1);
    if (!cityA2.stockpile) cityA2.stockpile = {};
    const a2Targets = { food: 90, wood: 80, stone: 60, gold: 120, water: 80, ore: 30, ingots: 0 };
    const a2Keys = Object.keys(a2Targets);
    for (let i = 0; i < a2Keys.length; i++) {
      const k = a2Keys[i];
      if (resetExact || (cityA2.stockpile[k] || 0) < a2Targets[k]) {
        cityA2.stockpile[k] = a2Targets[k];
      }
    }
    if (!Array.isArray(cityA2.craftingQueue)) cityA2.craftingQueue = [];
    if (!Array.isArray(cityA2.accountingLog)) cityA2.accountingLog = [];

    // Explicit fixture-only scoped setting enabling timed Smeltery batches (never invents production default!)
    const worldId = (w && w.id) || 'world_1';
    const existingDur = resolveScopedSetting(simHost.state, 'smeltery_batch_duration_ms', { universe: 'default', world: worldId });
    const hasExistingPositive = Boolean(existingDur && existingDur.ok && !existingDur.isDefault && typeof existingDur.value === 'number' && existingDur.value > 0);
    const batchDurMs = (typeof p.smelteryBatchDurationMs === 'number' && p.smelteryBatchDurationMs >= 0)
      ? Math.floor(p.smelteryBatchDurationMs)
      : (hasExistingPositive ? existingDur.value : 5000);
    setScopedSettingValue(simHost.state, {
      key: 'smeltery_batch_duration_ms',
      scope: 'world',
      scopeId: worldId,
      value: batchDurMs,
      authorized: true,
      sourceInterface: 'devConsole'
    });

    w.activeCityId = cityA1.id;
    syncAllCityBuildQueueMirrors(simHost.state);
    simHost.state._dirty = true;

    return {
      ok: true,
      data: {
        presetId: presetId,
        playerId: pid,
        rivalPlayerId: econRes.data.rivalPlayerId,
        cityA1Id: cityA1.id,
        cityA2Id: cityA2.id,
        foreignCityB1Id: cityB1.id,
        siloPlotIndex: siloPlot ? siloPlot.plotIndex : null,
        warehousePlotIndex: warehousePlot ? warehousePlot.plotIndex : null,
        smelteryPlotIndexA1: smelteryPlotA1 ? smelteryPlotA1.plotIndex : null,
        smelteryBatchDurationMs: batchDurMs,
        worldScopeId: worldId
      },
      summary: 'Scenario setup_multi_city_economic_rules ready (A1=' + cityA1.id + ' [Silo Food 320/700, Warehouse Ingots 346/350, Smeltery batch=' + batchDurMs + 'ms], A2=' + cityA2.id + ', B1=' + cityB1.id + ').'
    };
  }

  // ---------------------------------------------------------------------------
  // 7. setup_city_expansion_founding (MCF-02C Repeat-Safe Expansion & Founding Fixture)
  // ---------------------------------------------------------------------------
  if (presetId === 'setup_city_expansion_founding') {
    const city = _scenResolveCity(simHost, p);
    if (!city) {
      return { ok: false, code: 'INVALID_STATE', reason: 'Found a Bastion City first before running setup_city_expansion_founding.' };
    }
    const pid = getCanonicalPlayerId(simHost.state);
    if (!city.ownerPlayerId) city.ownerPlayerId = pid;

    function ensureExpBuilding(targetCity, buildingId, minLevel) {
      if (!targetCity.buildings) targetCity.buildings = {};
      const lvl = Math.max(1, Number(minLevel || 1));
      targetCity.buildings[buildingId] = Math.max(targetCity.buildings[buildingId] || 0, lvl);
      let plot = null;
      if (Array.isArray(targetCity.plots)) {
        plot = targetCity.plots.find(function(pl) { return pl && pl.buildingId === buildingId; }) || null;
        if (plot) {
          plot.level = Math.max(plot.level || 1, lvl);
          plot.underConstruction = false;
          plot.demolishing = false;
        } else {
          plot = targetCity.plots.find(function(pl) { return pl && !pl.buildingId && !pl.underConstruction; }) || null;
          if (plot) {
            plot.buildingId = buildingId;
            plot.level = lvl;
            plot.underConstruction = false;
            plot.demolishing = false;
          }
        }
      }
      return plot;
    }

    ensureExpBuilding(city, 'meeting_hall', 5);
    city.level = Math.max(city.level || 1, 5);
    ensureExpBuilding(city, 'hut', 2);
    ensureExpBuilding(city, 'well', 1);
    ensureExpBuilding(city, 'quarry', 1);
    ensureExpBuilding(city, 'silo', 4);
    ensureExpBuilding(city, 'water_storage', 4);
    ensureExpBuilding(city, 'warehouse', 4);
    ensureExpBuilding(city, 'treasury', 4);
    ensureExpBuilding(city, 'arcane_academy', 1);
    ensureExpBuilding(city, 'smeltery', 1);

    if (!city.population) city.population = { current: 12, max: 20, growthProgress: 0, starving: false, starveTicks: 0 };
    if (city.population.max < 20) city.population.max = 20;
    if (city.population.current < 12) city.population.current = 12;

    const prog = ensureProgressionState(w);
    const reqResearch = ['CITY_ECONOMY_001', 'CITY_METALLURGY_001', 'CITY_MILITARY_001', 'CITY_EXPANSION_001'];
    for (let ri = 0; ri < reqResearch.length; ri++) {
      const rId = reqResearch[ri];
      const key = 'player:' + pid + ':' + rId;
      if (!prog.researchProgress[key] || (prog.researchProgress[key].currentLevel || 0) < 1) {
        prog.researchProgress[key] = {
          researchItemId: rId,
          ownerId: pid,
          ownerType: OWNER_TYPES.PLAYER,
          currentLevel: 1,
          status: 'completed'
        };
      }
    }

    if (!city.stockpile) city.stockpile = {};
    const expFloors = { food: 3500, water: 2500, wood: 5500, stone: 5500, gold: 3500, ore: 100 };
    const eKeys = Object.keys(expFloors);
    for (let i = 0; i < eKeys.length; i++) {
      const k = eKeys[i];
      if (p.resetControlledStocks === true || (city.stockpile[k] || 0) < expFloors[k]) {
        city.stockpile[k] = expFloors[k];
      }
    }

    w.activeCityId = city.id;
    syncAllCityBuildQueueMirrors(simHost.state);
    simHost.state._dirty = true;

    return {
      ok: true,
      data: {
        presetId: presetId,
        playerId: pid,
        cityId: city.id,
        meetingHallLevel: city.buildings.meeting_hall,
        completedResearch: reqResearch
      },
      summary: 'Scenario setup_city_expansion_founding ready (' + city.name + ': Meeting Hall Lv 5, 4 storage families Lv 4, Academy/Smeltery Lv 1, Expansion I complete, stocks ready for Settler recruitment).'
    };
  }

  return { ok: false, code: 'INVALID_PAYLOAD', reason: 'Unhandled scenario preset: ' + presetId };
}
