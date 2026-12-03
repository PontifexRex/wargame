// Controlled Scenario Setup Service (AT-F02.1)
// Bounded, repeat-safe scenario presets executed exclusively through the privileged command boundary.
// Replaces ad-hoc browser test state writes with deterministic, audited precondition setup.

import { getPrimaryCity } from '../wargame/engine/state.js';
import { ensureProgressionState } from '../progression/progressionState.js';
import { OWNER_TYPES, TRANSACTION_TYPES, getCurrencyBalance, recordCurrencyTransaction } from '../progression/currencyService.js';
import { getCanonicalPlayerId } from './canonicalIdentity.js';
import { revealOverworldVision } from '../wargame/engine/pathfinding.js';
import { normalizePersistentHeroInstance } from '../wargame/engine/state.js';
import { CLASSES, isClassDungeonEligible, isHeroDungeonEligible } from '../data/classes.js';
import { normalizeEquipmentItem } from '../data/items.js';
import { normalizeActorAbilityState } from './abilityEngine.js';
import { normalizeHeroBonusStats } from './heroStats.js';
import { normalizeHeroKnowledge } from './knowledge.js';
import { getBlockingMilitaryTargetForAccess } from '../wargame/data/troops.js';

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
      classId: classId,
      name: heroName || sCls.name,
      level: 1,
      xp: 0,
      maxXp: 60,
      statPoints: 0,
      talentPoints: 0,
      talentsAllocated: {},
      bonusStats: normalizeHeroBonusStats(null),
      knowledge: normalizeHeroKnowledge(null),
      equipment: startEq,
      bagGear: [],
      canEnterDungeon: isClassDungeonEligible(classId),
      location: 'overworld',
      x: city.x,
      y: city.y,
      statuses: []
    });
    normalizeActorAbilityState(hero);
    w.heroes.push(hero);
    createdHero = true;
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

  return { ok: false, code: 'INVALID_PAYLOAD', reason: 'Unhandled scenario preset: ' + presetId };
}
