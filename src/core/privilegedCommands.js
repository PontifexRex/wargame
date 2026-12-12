// Audited Privileged Developer & Scenario Command Handler (AT-F02.1)
// Narrowly scoped operations only (no arbitrary patch/setter).
// Pre-validates all target IDs and preconditions before mutating state to prevent partial writes.
// Local prototype developer seam only — MUST be gated by real server roles/environment in AT-F04.

import {
  COMMAND_DOMAINS,
  ACTOR_ROLES,
  COMMAND_ERROR_CODES,
  PRIVILEGED_COMMAND_TYPES,
  createCommandOutcome
} from './commandContract.js';
import { getPrimaryCity, normalizePersistentHeroInstance, refreshHeroDerivedStats } from '../wargame/engine/state.js';
import { CITY_BUILDINGS_CATALOG } from '../wargame/data/buildings.js';
import { COMMAND_TYPES } from '../wargame/constants.js';
import { CLASSES, normalizeHeroClassId, isClassDungeonEligible } from '../data/classes.js';
import { SHOP_ITEMS, normalizeEquipmentItem, addHeroConsumable } from '../data/items.js';
import { getAbilityDefinition } from '../data/abilities.js';
import { MONSTER_ARCHETYPES, BOSS_ARCHETYPES } from '../data/monsters.js';
import { ensureDungeonFloorHydrated, recomputeHeroDerivedStats } from '../engine/state.js';
import { ensureProgressionState } from '../progression/progressionState.js';
import {
  OWNER_TYPES,
  TRANSACTION_TYPES,
  DEFAULT_CURRENCY_DEFINITIONS,
  getCurrencyBalance,
  getCurrencyDefinition,
  recordCurrencyTransaction,
  formatRpDisplay
} from '../progression/currencyService.js';
import {
  HERO_DEVELOPMENT_SUBJECTS,
  normalizeHeroDevelopment,
  grantHeroSubjectCredit,
  setHeroSubjectLevel,
  ensureQualificationRecord,
  completeQualification
} from '../progression/heroDevelopment.js';
import { DEV_CONFIG_REGISTRY, setConfigValue, resetAllConfigValues } from '../progression/configRegistry.js';
import { getCanonicalPlayerId } from './canonicalIdentity.js';
import {
  normalizeActorAbilityState,
  grantAbilityAccess,
  revokeAbilityAccess,
  resetActorAbilityCooldowns
} from './abilityEngine.js';
import { normalizeHeroBonusStats } from './heroStats.js';
import { normalizeHeroKnowledge } from './knowledge.js';
import { revealOverworldVision, spawnMilitaryCombatSite } from '../wargame/engine/pathfinding.js';
import { getBlockingMilitaryTargetForAccess } from '../wargame/data/troops.js';
import { applyScenarioPreset } from './scenarioService.js';
import { setScopedSettingValue } from './scopedSettings.js';
import { applyInvoluntaryBuildingLoss, retryAllCityCraftingQueues } from '../wargame/engine/economicRules.js';
import { activateNextCityRecruitQueueItem, activateNextCityTroopQueueItem } from '../wargame/engine/queues.js';

const _privAllowedResourceKeys = ['gold', 'wood', 'stone', 'food', 'water', 'ore', 'ingots'];
const _privAllowedPhases = ['settler_pioneer', 'city_founded', 'frontier_expansion', 'endgame', 'auto'];
const _privAuditMaxEntries = 100;
const _privAuditEntries = [];

let _privGrantItemSeq = 1;

function _privReject(cmd, code, reason) {
  return createCommandOutcome({
    ok: false,
    code: code,
    reason: reason,
    commandId: cmd.commandId,
    domain: COMMAND_DOMAINS.PRIVILEGED
  });
}

function _privAccept(cmd, data, events) {
  return createCommandOutcome({
    ok: true,
    code: COMMAND_ERROR_CODES.OK,
    data: data !== undefined ? data : null,
    commandId: cmd.commandId,
    domain: COMMAND_DOMAINS.PRIVILEGED,
    events: events || []
  });
}

export function recordPrivilegedAuditEntry(entry) {
  if (!entry) return;
  _privAuditEntries.push(entry);
  if (_privAuditEntries.length > _privAuditMaxEntries) {
    _privAuditEntries.shift();
  }
}

export function getPrivilegedAuditLog() {
  return _privAuditEntries.slice();
}

function _privResolveCity(simHost, scope, payload) {
  if (!simHost || !simHost.state || !simHost.state.world) return null;
  const w = simHost.state.world;
  const targetCityId = (scope && scope.cityId) || (payload && payload.cityId) || null;
  if (targetCityId) {
    return (w.cities && w.cities[targetCityId]) || null;
  }
  return getPrimaryCity(simHost.state);
}

function _privLookupCurrencyDefReadOnly(world, cid) {
  if (!cid) return null;
  if (world && world.progression && world.progression.currencyLedger) {
    const existingDef = getCurrencyDefinition(world.progression.currencyLedger, cid);
    if (existingDef) return existingDef;
  }
  return DEFAULT_CURRENCY_DEFINITIONS[cid] || null;
}

export function dispatchPrivilegedCommand(normalizedCmd, runtime) {
  const rt = runtime || {};
  const simHost = rt.simHost;
  const dungeonState = rt.dungeonState || null;
  const appContext = rt.appContext || null;
  const payload = normalizedCmd.payload || {};
  const scope = normalizedCmd.scope || {};
  const ctx = normalizedCmd.trustedContext || {};
  const w = (simHost && simHost.state) ? simHost.state.world : null;
  const simTimeMs = (w && w.clock && w.clock.simTimeMs) || 0;
  const t = normalizedCmd.type;

  function finish(outcome) {
    recordPrivilegedAuditEntry({
      commandId: normalizedCmd.commandId,
      type: t,
      actorPlayerId: (ctx.actor && ctx.actor.playerId) || 'unknown',
      role: (ctx.actor && ctx.actor.role) || 'unknown',
      ok: outcome.ok,
      code: outcome.code,
      simTimeMs: simTimeMs
    });
    return outcome;
  }

  // Defense-in-depth second privilege check inside handler (fail closed)
  if (
    !ctx.actor ||
    ctx.actor.role !== ACTOR_ROLES.DEV_OPERATOR ||
    ctx.allowPrivilegedCommands !== true
  ) {
    return finish(_privReject(
      normalizedCmd,
      COMMAND_ERROR_CODES.PRIVILEGE_DENIED,
      'Privileged handler denied execution: dev_operator role and host capability required.'
    ));
  }

  const dungeonOnlyCapable = (
    t === PRIVILEGED_COMMAND_TYPES.ADJUST_HERO_PROGRESSION ||
    t === PRIVILEGED_COMMAND_TYPES.ADJUST_HERO_VITALS ||
    t === PRIVILEGED_COMMAND_TYPES.MANAGE_HERO_ABILITY ||
    t === PRIVILEGED_COMMAND_TYPES.DUNGEON_DEV_ACTION
  );
  if ((!simHost || !simHost.state || !w) && !(dungeonOnlyCapable && dungeonState && dungeonState.hero)) {
    return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'No active campaign world.'));
  }

  const pid = (simHost && simHost.state) ? getCanonicalPlayerId(simHost.state) : 'player_1';

  // ---------------------------------------------------------------------------
  // 1. PRIV_ADJUST_RESOURCE
  // ---------------------------------------------------------------------------
  if (t === PRIVILEGED_COMMAND_TYPES.ADJUST_RESOURCE) {
    const resKey = typeof payload.resourceId === 'string' ? payload.resourceId.toLowerCase().trim() : '';
    const delta = Number(payload.delta);
    if (_privAllowedResourceKeys.indexOf(resKey) === -1) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'Invalid resourceId "' + resKey + '". Valid: ' + _privAllowedResourceKeys.join(', ')));
    }
    if (!isFinite(delta) || Math.abs(delta) > 1000000) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'Resource delta must be a finite number within [-1000000, 1000000].'));
    }
    const city = _privResolveCity(simHost, scope, payload);
    if (!city || !city.stockpile) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_SCOPE, 'Target city not found for resource adjustment.'));
    }
    const prev = Number(city.stockpile[resKey] || 0);
    const next = Math.max(0, Math.floor(prev + delta));
    city.stockpile[resKey] = next;
    simHost.state._dirty = true;
    return finish(_privAccept(normalizedCmd, { cityId: city.id, resourceId: resKey, previous: prev, value: next, delta: delta }));
  }

  // ---------------------------------------------------------------------------
  // 2. PRIV_SET_CURRENCY & PRIV_ADD_CURRENCY
  // ---------------------------------------------------------------------------
  if (t === PRIVILEGED_COMMAND_TYPES.SET_CURRENCY) {
    const cid = typeof payload.currencyId === 'string' ? payload.currencyId.trim() : '';
    const targetVal = Number(payload.value);
    if (!cid || !isFinite(targetVal) || targetVal < 0 || targetVal > 10000000) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'PRIV_SET_CURRENCY requires valid currencyId and finite value in [0, 10000000].'));
    }
    if (cid === 'gold') {
      const city = _privResolveCity(simHost, scope, payload);
      if (!city || !city.stockpile) {
        return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_SCOPE, 'Target city not found for gold treasury update.'));
      }
      city.stockpile.gold = Math.floor(targetVal);
      simHost.state._dirty = true;
      return finish(_privAccept(normalizedCmd, { currencyId: 'gold', cityId: city.id, balance: city.stockpile.gold }));
    }
    // Validate currency definition read-only BEFORE calling ensureProgressionState(w)
    const defPreview = _privLookupCurrencyDefReadOnly(w, cid);
    if (!defPreview) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'Unknown currencyId "' + cid + '".'));
    }
    const prog = ensureProgressionState(w);
    const current = getCurrencyBalance(prog.currencyLedger, pid, OWNER_TYPES.PLAYER, cid).available;
    const delta = Math.round((targetVal - current) * 100000) / 100000;
    if (Math.abs(delta) > 0) {
      const txRes = recordCurrencyTransaction(prog.currencyLedger, {
        ownerId: pid,
        ownerType: OWNER_TYPES.PLAYER,
        currencyId: cid,
        amount: delta,
        transactionType: TRANSACTION_TYPES.ADJUSTMENT,
        source: payload.source || 'priv_set_currency',
        nowMs: simTimeMs
      });
      if (!txRes || !txRes.ok) {
        return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.EXECUTION_REJECTED, (txRes && txRes.reason) || 'Currency set transaction rejected.'));
      }
    }
    simHost.state._dirty = true;
    return finish(_privAccept(normalizedCmd, { currencyId: cid, balance: targetVal, delta: delta }));
  }

  if (t === PRIVILEGED_COMMAND_TYPES.ADD_CURRENCY) {
    const cid = typeof payload.currencyId === 'string' ? payload.currencyId.trim() : '';
    const deltaIn = Number(payload.delta);
    if (!cid || !isFinite(deltaIn) || Math.abs(deltaIn) > 10000000) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'PRIV_ADD_CURRENCY requires valid currencyId and finite delta in [-10000000, 10000000].'));
    }
    if (cid === 'gold') {
      const city = _privResolveCity(simHost, scope, payload);
      if (!city || !city.stockpile) {
        return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_SCOPE, 'Target city not found for gold treasury update.'));
      }
      const nextGold = Math.max(0, Math.floor(Number(city.stockpile.gold || 0) + deltaIn));
      city.stockpile.gold = nextGold;
      simHost.state._dirty = true;
      return finish(_privAccept(normalizedCmd, { currencyId: 'gold', cityId: city.id, balance: nextGold, delta: deltaIn }));
    }
    const defPreview = _privLookupCurrencyDefReadOnly(w, cid);
    if (!defPreview) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'Unknown currencyId "' + cid + '".'));
    }
    const prog = ensureProgressionState(w);
    const current = getCurrencyBalance(prog.currencyLedger, pid, OWNER_TYPES.PLAYER, cid).available;
    const targetVal = Math.max(0, current + deltaIn);
    const actualDelta = Math.round((targetVal - current) * 100000) / 100000;
    if (Math.abs(actualDelta) > 0) {
      const txRes = recordCurrencyTransaction(prog.currencyLedger, {
        ownerId: pid,
        ownerType: OWNER_TYPES.PLAYER,
        currencyId: cid,
        amount: actualDelta,
        transactionType: TRANSACTION_TYPES.ADJUSTMENT,
        source: payload.source || 'priv_add_currency',
        nowMs: simTimeMs
      });
      if (!txRes || !txRes.ok) {
        return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.EXECUTION_REJECTED, (txRes && txRes.reason) || 'Currency add transaction rejected.'));
      }
    }
    const finalBal = getCurrencyBalance(prog.currencyLedger, pid, OWNER_TYPES.PLAYER, cid).available;
    simHost.state._dirty = true;
    return finish(_privAccept(normalizedCmd, { currencyId: cid, balance: finalBal, delta: actualDelta }));
  }

  // ---------------------------------------------------------------------------
  // 3. PRIV_GRANT_RP
  // ---------------------------------------------------------------------------
  if (t === PRIVILEGED_COMMAND_TYPES.GRANT_RP) {
    const cid = typeof payload.currencyId === 'string' ? payload.currencyId.toLowerCase().trim() : '';
    const amt = Number(payload.amount);
    // Validate currency pool and amount read-only BEFORE calling ensureProgressionState(w)
    const defPreview = _privLookupCurrencyDefReadOnly(w, cid);
    if (!defPreview || defPreview.enabled === false || (defPreview.category !== 'personal_research' && defPreview.category !== 'guild_research' && defPreview.category !== 'alliance_research')) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'Unknown RP pool "' + cid + '". Valid: rp_general, rp_adventurer, rp_warrior, rp_guild_adventurer, rp_guild_war, rp_guild_artisan, rp_alliance.'));
    }
    if (!isFinite(amt) || amt <= 0 || amt > 1000000) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'RP grant amount must be a finite number > 0 and <= 1000000.'));
    }
    const rounded = Math.round(amt * 100000) / 100000;
    if (rounded <= 0) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'RP grant amount is below minimum currency precision.'));
    }
    const prog = ensureProgressionState(w);
    const def = getCurrencyDefinition(prog.currencyLedger, cid) || defPreview;
    const txRes = recordCurrencyTransaction(prog.currencyLedger, {
      ownerId: pid,
      ownerType: OWNER_TYPES.PLAYER,
      currencyId: cid,
      amount: rounded,
      transactionType: TRANSACTION_TYPES.ADJUSTMENT,
      source: 'dev_console_rp_grant',
      referenceId: 'priv_rp_' + normalizedCmd.commandId + '_' + cid + '_' + simTimeMs,
      nowMs: simTimeMs
    });
    if (!txRes || !txRes.ok) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.EXECUTION_REJECTED, (txRes && txRes.reason) || 'RP grant transaction rejected.'));
    }
    const bal = getCurrencyBalance(prog.currencyLedger, pid, OWNER_TYPES.PLAYER, cid);
    simHost.state._dirty = true;
    return finish(_privAccept(normalizedCmd, {
      currencyId: cid,
      currencyName: def.name,
      amount: rounded,
      balance: bal.available,
      formattedAmount: formatRpDisplay(rounded),
      formattedBalance: formatRpDisplay(bal.available)
    }));
  }

  // ---------------------------------------------------------------------------
  // 4. PRIV_SETUP_BUILDING
  // ---------------------------------------------------------------------------
  if (t === PRIVILEGED_COMMAND_TYPES.SETUP_BUILDING) {
    const bId = typeof payload.buildingId === 'string' ? payload.buildingId.trim() : '';
    const level = payload.level !== undefined ? Math.floor(Number(payload.level)) : 1;
    if (!bId || !CITY_BUILDINGS_CATALOG[bId]) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'Unknown buildingId "' + bId + '".'));
    }
    if (!Number.isInteger(level) || level < 1 || level > (CITY_BUILDINGS_CATALOG[bId].maxLevel || 10)) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'Invalid building level ' + level + ' for "' + bId + '".'));
    }
    const city = _privResolveCity(simHost, scope, payload);
    if (!city) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_SCOPE, 'Target city not found for building setup.'));
    }
    const plots = Array.isArray(city.plots) ? city.plots : [];
    const existingPlot = plots.find(function(pl) { return pl && pl.buildingId === bId; }) || null;
    const emptyPlot = existingPlot ? null : (plots.find(function(pl) { return pl && !pl.buildingId && !pl.underConstruction; }) || null);
    if (!existingPlot && !emptyPlot && plots.length > 0) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'No empty plot available in city "' + city.id + '" for "' + bId + '".'));
    }
    if (!city.buildings) city.buildings = {};
    city.buildings[bId] = Math.max(city.buildings[bId] || 0, level);
    if (existingPlot) {
      existingPlot.level = Math.max(existingPlot.level || 1, city.buildings[bId]);
    } else if (emptyPlot) {
      emptyPlot.buildingId = bId;
      emptyPlot.level = city.buildings[bId];
    }
    simHost.state._dirty = true;
    return finish(_privAccept(normalizedCmd, { cityId: city.id, buildingId: bId, level: city.buildings[bId] }));
  }

  // ---------------------------------------------------------------------------
  // 5. PRIV_SETUP_FORGE_WORKFLOW
  // ---------------------------------------------------------------------------
  if (t === PRIVILEGED_COMMAND_TYPES.SETUP_FORGE_WORKFLOW) {
    const city = _privResolveCity(simHost, scope, payload);
    if (!city) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'Found a city first before setting up Blacksmith & Star-Forge.'));
    }
    const reqBuildings = ['quarry', 'smeltery', 'blacksmith', 'lapidary'];
    const plots = Array.isArray(city.plots) ? city.plots : [];
    const neededPlots = reqBuildings.filter(function(bId) {
      return !plots.some(function(pl) { return pl && pl.buildingId === bId; });
    }).length;
    const availablePlots = plots.filter(function(pl) { return pl && !pl.buildingId && !pl.underConstruction; }).length;
    if (plots.length > 0 && neededPlots > availablePlots) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'Insufficient empty city plots to set up Quarry, Smeltery, Blacksmith, and Lapidary.'));
    }
    if (!city.buildings) city.buildings = {};
    const placed = [];
    for (let i = 0; i < reqBuildings.length; i++) {
      const bId = reqBuildings[i];
      if ((city.buildings[bId] || 0) >= 1) continue;
      city.buildings[bId] = 1;
      if (!plots.some(function(pl) { return pl && pl.buildingId === bId; })) {
        const ep = plots.find(function(pl) { return pl && !pl.buildingId && !pl.underConstruction; });
        if (ep) {
          ep.buildingId = bId;
          ep.level = 1;
          ep.underConstruction = false;
        }
      }
      placed.push(bId);
    }
    if (!city.stockpile) city.stockpile = {};
    city.stockpile.ingots = Math.max(20, Number(city.stockpile.ingots || 0));
    city.stockpile.gold = Math.max(200, Number(city.stockpile.gold || 0));
    simHost.state._dirty = true;
    return finish(_privAccept(normalizedCmd, {
      cityId: city.id,
      cityName: city.name,
      placed: placed,
      buildings: { quarry: city.buildings.quarry, smeltery: city.buildings.smeltery, blacksmith: city.buildings.blacksmith, lapidary: city.buildings.lapidary },
      ingots: city.stockpile.ingots,
      gold: city.stockpile.gold
    }));
  }

  // ---------------------------------------------------------------------------
  // 6. PRIV_RECRUIT_HERO
  // ---------------------------------------------------------------------------
  if (t === PRIVILEGED_COMMAND_TYPES.RECRUIT_HERO) {
    const rawCls = typeof payload.classId === 'string' ? payload.classId.trim() : '';
    const classId = normalizeHeroClassId(rawCls);
    if (!rawCls || !CLASSES[classId]) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'Unknown hero classId "' + rawCls + '".'));
    }
    const city = _privResolveCity(simHost, scope, payload);
    if (!city) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'Found a city first before recruiting heroes.'));
    }
    const heroName = (typeof payload.heroName === 'string' && payload.heroName.trim()) ? payload.heroName.trim() : null;
    const res = simHost.dispatch({
      type: COMMAND_TYPES.RECRUIT_HERO,
      payload: { classId: classId, heroName: heroName }
    });
    if (res && res.ok) {
      return finish(_privAccept(normalizedCmd, { queued: true, classId: classId, heroName: heroName, result: res.data }));
    }
    if (['bruiser', 'mage', 'acolyte', 'scout', 'adventurer'].indexOf(classId) !== -1) {
      if (!Array.isArray(w.heroes)) w.heroes = [];
      const sCls = CLASSES[classId];
      const heroId = 'hero_' + classId + '_' + simTimeMs + '_' + w.heroes.length;
      const startEq = {};
      const eqKeys = ['weapon', 'armor', 'helm', 'boots', 'accessory', 'pickaxe'];
      for (let ei = 0; ei < eqKeys.length; ei++) {
        const ek = eqKeys[ei];
        startEq[ek] = (sCls.starterGear && sCls.starterGear[ek])
          ? normalizeEquipmentItem(Object.assign(JSON.parse(JSON.stringify(sCls.starterGear[ek])), { isSecured: true }))
          : null;
      }
      const norm = normalizePersistentHeroInstance({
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
      normalizeActorAbilityState(norm);
      w.heroes.push(norm);
      if (w.overworld && Array.isArray(w.overworld.units)) {
        const unitId = 'unit_' + heroId;
        const maxHp = (norm.stats && norm.stats.maxHp) || norm.maxHp || sCls.hpBase || 100;
        w.overworld.units.push({
          id: unitId,
          type: 'hero_party',
          unitType: 'hero_party',
          name: norm.name + ' (' + sCls.name + ')',
          shortName: norm.name,
          ownerId: pid,
          x: city.x,
          y: city.y,
          hp: norm.hp || maxHp,
          maxHp: maxHp,
          vision: sCls.vision || 5,
          visionRadius: sCls.vision || 5,
          alive: true,
          status: 'idle',
          canEnterDungeon: isClassDungeonEligible(classId),
          leaderHeroId: norm.id,
          heroId: norm.id,
          heroClassId: classId,
          heroIds: [norm.id],
          cargo: { ores: {}, gems: [], gear: [] },
          marchPlan: null
        });
        w.overworld.selectedUnitId = unitId;
      }
      simHost.state._dirty = true;
      return finish(_privAccept(normalizedCmd, { queued: false, instantDevRecruit: true, heroId: norm.id, heroName: norm.name, classId: classId, className: sCls.name }));
    }
    return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.EXECUTION_REJECTED, (res && res.reason) || 'Hero recruitment rejected.'));
  }

  // ---------------------------------------------------------------------------
  // 7. PRIV_POSITION_PARTY_AT_POI
  // ---------------------------------------------------------------------------
  if (t === PRIVILEGED_COMMAND_TYPES.POSITION_PARTY_AT_POI) {
    const ow = w.overworld;
    if (!ow || !Array.isArray(ow.pois) || !Array.isArray(ow.units)) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'Overworld state unavailable.'));
    }
    const poiId = (scope && scope.poiId) || payload.poiId || null;
    const poi = poiId
      ? (ow.pois.find(function(x) { return x && x.id === poiId; }) || null)
      : (ow.pois.find(function(x) { return x && x.type === 'dungeon_entrance'; }) || null);
    if (!poi) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_SCOPE, 'Target POI not found.'));
    }
    const heroId = (scope && scope.heroId) || payload.heroId || null;
    const unit = heroId
      ? (ow.units.find(function(u) { return u && u.alive && u.leaderHeroId === heroId; }) || null)
      : (ow.units.find(function(u) { return u && u.alive && u.canEnterDungeon; }) || null);
    if (!unit) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_SCOPE, 'Target dungeon-capable party unit not found.'));
    }
    unit.x = poi.x;
    unit.y = poi.y;
    unit.status = 'idle';
    unit.marchPlan = null;
    ow.selectedUnitId = unit.id;
    poi.discovered = true;
    revealOverworldVision(ow, poi.x, poi.y, 2);
    simHost.state._dirty = true;
    return finish(_privAccept(normalizedCmd, { unitId: unit.id, poiId: poi.id, x: poi.x, y: poi.y }));
  }

  // ---------------------------------------------------------------------------
  // 8. PRIV_CLEAR_BLOCKING_GUARDS
  // ---------------------------------------------------------------------------
  if (t === PRIVILEGED_COMMAND_TYPES.CLEAR_BLOCKING_GUARDS) {
    const ow = w.overworld;
    if (!ow || !Array.isArray(ow.pois)) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'Overworld state unavailable.'));
    }
    const poiId = (scope && scope.poiId) || payload.poiId || null;
    if (!poiId) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_SCOPE, 'PRIV_CLEAR_BLOCKING_GUARDS requires explicit poiId.'));
    }
    const poi = ow.pois.find(function(x) { return x && x.id === poiId; }) || null;
    if (!poi) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_SCOPE, 'Unknown poiId "' + poiId + '".'));
    }
    const cleared = [];
    const blocker = getBlockingMilitaryTargetForAccess(ow, 'overworld_poi', poiId);
    if (blocker && blocker.status !== 'cleared') {
      blocker.status = 'cleared';
      cleared.push(blocker.id);
    }
    simHost.state._dirty = true;
    return finish(_privAccept(normalizedCmd, { poiId: poiId, clearedGuardIds: cleared }));
  }

  // ---------------------------------------------------------------------------
  // 8b. PRIV_SPAWN_COMBAT_SITE
  // ---------------------------------------------------------------------------
  if (t === PRIVILEGED_COMMAND_TYPES.SPAWN_COMBAT_SITE) {
    const spawnRes = spawnMilitaryCombatSite(w, payload || {});
    if (!spawnRes || !spawnRes.ok) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.EXECUTION_REJECTED, (spawnRes && spawnRes.reason) || 'Could not spawn combat site.'));
    }
    simHost.state._dirty = true;
    return finish(_privAccept(normalizedCmd, spawnRes));
  }

  // ---------------------------------------------------------------------------
  // 9. PRIV_STEP_CLOCK
  // ---------------------------------------------------------------------------
  if (t === PRIVILEGED_COMMAND_TYPES.STEP_CLOCK) {
    const sec = Number(payload.seconds);
    if (!isFinite(sec) || sec <= 0 || sec > 86400) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'PRIV_STEP_CLOCK requires seconds in (0, 86400].'));
    }
    const clock = w.clock;
    const wasPaused = Boolean(clock && clock.paused);
    if (wasPaused && clock) clock.paused = false;
    const mult = Math.max(0.1, (clock && clock.speedMultiplier) || 1);
    const realMs = Math.max(1, Math.ceil((sec * 1000) / mult));
    const neededSteps = Math.max(500, Math.ceil((sec * 1000) / 5000) + 200);
    simHost.stepClock(realMs, { maxSteps: neededSteps });
    if (wasPaused && clock) clock.paused = true;
    simHost.state._dirty = true;
    return finish(_privAccept(normalizedCmd, { seconds: sec, simTimeMs: clock ? clock.simTimeMs : 0 }));
  }

  // ---------------------------------------------------------------------------
  // 10. PRIV_TIME_JUMP (Dev Portal offline-style time jump)
  // ---------------------------------------------------------------------------
  if (t === PRIVILEGED_COMMAND_TYPES.TIME_JUMP) {
    const sec = Number(payload.seconds);
    if (!isFinite(sec) || sec <= 0 || sec > 604800) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'PRIV_TIME_JUMP requires seconds in (0, 604800].'));
    }
    const prog = ensureProgressionState(w);
    const clock = w.clock;
    const deltaMs = Math.max(1000, Math.round(sec * 1000));
    const wallNow = (simHost.runtime && simHost.runtime.clock && typeof simHost.runtime.clock.now === 'function')
      ? simHost.runtime.clock.now()
      : Date.now();
    const newWallMs = (prog.lastWallClockAtMs || wallNow) + deltaMs;
    const wasPaused = Boolean(clock && clock.paused);
    if (wasPaused && clock) clock.paused = false;
    const mult = Math.max(0.1, (clock && clock.speedMultiplier) || 1);
    // simHost.stepClock advances simTimeMs and triggers advanceSimClockProgression (including passive RP accrual) once
    const neededJumpSteps = Math.max(500, Math.ceil(deltaMs / 5000) + 200);
    simHost.stepClock(Math.max(1, Math.ceil(deltaMs / mult)), { maxSteps: neededJumpSteps });
    if (wasPaused && clock) clock.paused = true;
    prog.lastWallClockAtMs = newWallMs;
    simHost.state._dirty = true;
    return finish(_privAccept(normalizedCmd, { jumpedSec: sec, simTimeMs: clock ? clock.simTimeMs : 0 }));
  }

  // ---------------------------------------------------------------------------
  // 11. PRIV_COMPLETE_QUEUES
  // ---------------------------------------------------------------------------
  if (t === PRIVILEGED_COMMAND_TYPES.COMPLETE_QUEUES) {
    const prog = ensureProgressionState(w);
    const clock = w.clock;
    let maxRemMs = 0;
    const scanQueueMap = function(qMap, fallbackQ) {
      const seen = [];
      if (qMap && typeof qMap === 'object') {
        const keys = Object.keys(qMap);
        for (let qi = 0; qi < keys.length; qi++) {
          if (qMap[keys[qi]]) seen.push(qMap[keys[qi]]);
        }
      }
      if (fallbackQ && seen.indexOf(fallbackQ) === -1) seen.push(fallbackQ);
      for (let qi = 0; qi < seen.length; qi++) {
        const act = Array.isArray(seen[qi].activeItems) ? seen[qi].activeItems : [];
        for (let i = 0; i < act.length; i++) {
          maxRemMs = Math.max(maxRemMs, Math.max(0, (act[i].effectiveDurationMs || 0) - (act[i].elapsedMs || 0)));
        }
      }
    };
    scanQueueMap(prog.researchQueues, prog.researchQueue);
    scanQueueMap(prog.trainingQueues, prog.trainingQueue);
    const stepTargetMs = Math.max(1000, maxRemMs + 1000);
    const wasPaused = Boolean(clock && clock.paused);
    if (wasPaused && clock) clock.paused = false;
    const mult = Math.max(0.1, (clock && clock.speedMultiplier) || 1);
    simHost.stepClock(Math.max(1, Math.ceil(stepTargetMs / mult)));
    if (wasPaused && clock) clock.paused = true;
    simHost.state._dirty = true;
    return finish(_privAccept(normalizedCmd, { advancedMs: stepTargetMs, simTimeMs: clock ? clock.simTimeMs : 0 }));
  }

  // ---------------------------------------------------------------------------
  // 12. PRIV_GRANT_ITEM
  // ---------------------------------------------------------------------------
  if (t === PRIVILEGED_COMMAND_TYPES.GRANT_ITEM) {
    const shopItemId = typeof payload.shopItemId === 'string' ? payload.shopItemId.trim() : '';
    const tpl = SHOP_ITEMS.find(function(it) { return it.id === shopItemId; }) || null;
    if (!tpl) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'Unknown shopItemId "' + shopItemId + '".'));
    }
    const isSecuredFlag = payload.isSecured !== false;
    const inDungeon = Boolean(appContext && appContext.getActiveContext() === 'dungeon' && dungeonState && dungeonState.hero);
    const targetHero = inDungeon
      ? dungeonState.hero
      : ((scope && scope.heroId && (w.heroes || []).find(function(h) { return h && h.id === scope.heroId; })) || (w.heroes && w.heroes[0]) || null);
    if (!targetHero) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'No target hero available to receive granted item.'));
    }
    if (tpl.type === 'consumable') {
      const cKind = tpl.id === 'buy_recall' ? 'recalls' : 'potions';
      const addRes = addHeroConsumable(targetHero, cKind, 1, { isSecured: isSecuredFlag });
      if (!addRes || !addRes.ok) {
        return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.EXECUTION_REJECTED, (addRes && addRes.reason) || 'Could not grant consumable.'));
      }
      simHost.state._dirty = true;
      return finish(_privAccept(normalizedCmd, { shopItemId: tpl.id, kind: cKind, heroId: targetHero.id, isSecured: isSecuredFlag }));
    }
    const uid = 'priv_item_' + (_privGrantItemSeq++);
    const item = normalizeEquipmentItem(Object.assign({}, tpl, {
      uid: uid,
      affixes: [],
      sockets: [],
      maxSockets: tpl.slot === 'pickaxe' ? 0 : 1,
      isSecured: isSecuredFlag
    }));
    if (item.slot === 'pickaxe') {
      item.curDur = item.maxDur || 50;
    }
    if (inDungeon) {
      if (!Array.isArray(targetHero.expeditionGear)) targetHero.expeditionGear = [];
      targetHero.expeditionGear.push(item);
    } else {
      if (!Array.isArray(targetHero.bagGear)) targetHero.bagGear = [];
      targetHero.bagGear.push(item);
    }
    simHost.state._dirty = true;
    return finish(_privAccept(normalizedCmd, { item: item, heroId: targetHero.id, isSecured: isSecuredFlag }));
  }

  // ---------------------------------------------------------------------------
  // 13. PRIV_SET_CONFIG_OVERRIDE & PRIV_RESET_CONFIG_OVERRIDES
  // ---------------------------------------------------------------------------
  if (t === PRIVILEGED_COMMAND_TYPES.SET_CONFIG_OVERRIDE) {
    const key = typeof payload.key === 'string' ? payload.key.trim() : '';
    const val = Number(payload.value);
    const keyExists = Array.isArray(DEV_CONFIG_REGISTRY)
      ? DEV_CONFIG_REGISTRY.some(function(c) { return c && c.key === key; })
      : Boolean(DEV_CONFIG_REGISTRY && DEV_CONFIG_REGISTRY[key]);
    if (!key || !keyExists) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'Unknown config override key "' + key + '".'));
    }
    if (!isFinite(val)) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'Config override value must be finite.'));
    }
    const prog = ensureProgressionState(w);
    const res = setConfigValue(prog, key, val);
    if (!res || !res.ok) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.EXECUTION_REJECTED, (res && res.reason) || 'Config override rejected.'));
    }
    simHost.state._dirty = true;
    return finish(_privAccept(normalizedCmd, res));
  }

  if (t === PRIVILEGED_COMMAND_TYPES.RESET_CONFIG_OVERRIDES) {
    const prog = ensureProgressionState(w);
    resetAllConfigValues(prog);
    simHost.state._dirty = true;
    return finish(_privAccept(normalizedCmd, { reset: true }));
  }

  // ---------------------------------------------------------------------------
  // 14. PRIV_SET_PHASE
  // ---------------------------------------------------------------------------
  if (t === PRIVILEGED_COMMAND_TYPES.SET_PHASE) {
    const phase = typeof payload.phase === 'string' ? payload.phase.toLowerCase().trim() : '';
    if (_privAllowedPhases.indexOf(phase) === -1) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'Invalid campaign phase "' + phase + '". Valid: ' + _privAllowedPhases.join(', ')));
    }
    if (phase === 'auto') {
      delete w.campaignPhaseOverride;
    } else {
      w.campaignPhaseOverride = phase;
    }
    simHost.state._dirty = true;
    return finish(_privAccept(normalizedCmd, { phase: phase }));
  }

  // ---------------------------------------------------------------------------
  // 15. PRIV_APPLY_SCENARIO
  // ---------------------------------------------------------------------------
  if (t === PRIVILEGED_COMMAND_TYPES.APPLY_SCENARIO) {
    const presetId = typeof payload.presetId === 'string' ? payload.presetId.trim() : '';
    const scenRes = applyScenarioPreset(presetId, payload.params || scope, rt);
    if (!scenRes || !scenRes.ok) {
      return finish(_privReject(normalizedCmd, (scenRes && scenRes.code) || COMMAND_ERROR_CODES.EXECUTION_REJECTED, (scenRes && scenRes.reason) || 'Scenario failed.'));
    }
    simHost.state._dirty = true;
    return finish(_privAccept(normalizedCmd, Object.assign({}, scenRes.data, { summary: scenRes.summary })));
  }

  // ---------------------------------------------------------------------------
  // 16. PRIV_ADJUST_HERO_PROGRESSION (attribute | xp | level | stat_points)
  // ---------------------------------------------------------------------------
  if (t === PRIVILEGED_COMMAND_TYPES.ADJUST_HERO_PROGRESSION) {
    const op = typeof payload.op === 'string' ? payload.op.trim() : '';
    const allowedOps = ['attribute', 'xp', 'level', 'stat_points'];
    if (allowedOps.indexOf(op) === -1) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'PRIV_ADJUST_HERO_PROGRESSION requires op in ' + allowedOps.join(', ')));
    }
    const inDungeon = Boolean(appContext && appContext.getActiveContext() === 'dungeon' && dungeonState && dungeonState.hero);
    const targetHeroId = (scope && scope.heroId) || payload.heroId || null;
    const hero = inDungeon
      ? dungeonState.hero
      : (targetHeroId
          ? ((w.heroes || []).find(function(h) { return h && h.id === targetHeroId; }) || null)
          : ((w.heroes && w.heroes[0]) || null));
    if (!hero) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_SCOPE, 'Target hero not found for progression adjustment.'));
    }

    if (op === 'attribute') {
      const attr = typeof payload.attr === 'string' ? payload.attr.toLowerCase().trim() : '';
      const validAttrs = ['str', 'dex', 'int', 'vit', 'spi'];
      const val = Number(payload.value);
      if (validAttrs.indexOf(attr) === -1 || !isFinite(val)) {
        return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'Invalid attribute or non-finite value.'));
      }
      hero.bonusStats = normalizeHeroBonusStats(hero.bonusStats);
      const mode = payload.mode === 'set' ? 'set' : 'add';
      const nextVal = mode === 'set' ? Math.max(-50, Math.min(500, val)) : Math.max(-50, Math.min(500, (hero.bonusStats[attr] || 0) + val));
      hero.bonusStats[attr] = Math.round(nextVal * 100) / 100;
      if (inDungeon) recomputeHeroDerivedStats(false, dungeonState);
      else refreshHeroDerivedStats(hero, w.progression);
      simHost.state._dirty = true;
      return finish(_privAccept(normalizedCmd, { op: op, heroId: hero.id, attr: attr, value: hero.bonusStats[attr] }));
    }

    if (op === 'stat_points') {
      const val = Number(payload.value);
      if (!isFinite(val) || Math.abs(val) > 500) {
        return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'stat_points value must be finite in [-500, 500].'));
      }
      const mode = payload.mode === 'set' ? 'set' : 'add';
      hero.statPoints = mode === 'set' ? Math.max(0, Math.floor(val)) : Math.max(0, Math.floor((hero.statPoints || 0) + val));
      if (simHost && simHost.state) simHost.state._dirty = true;
      return finish(_privAccept(normalizedCmd, { op: op, heroId: hero.id, statPoints: hero.statPoints }));
    }

    if (op === 'xp') {
      const delta = Number(payload.amount);
      if (!isFinite(delta) || Math.abs(delta) > 1000000) {
        return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'XP amount must be finite in [-1000000, 1000000].'));
      }
      hero.xp = Math.max(0, Math.floor((hero.xp || 0) + delta));
      const maxXp = hero.maxXp || (60 * Math.max(1, hero.level || 1));
      let leveled = 0;
      while (hero.xp >= maxXp && (hero.level || 1) < 50 && leveled < 50) {
        hero.xp -= maxXp;
        hero.level = (hero.level || 1) + 1;
        hero.statPoints = (hero.statPoints || 0) + 2;
        hero.maxXp = Math.round(60 * Math.pow(1.35, hero.level - 1));
        leveled += 1;
      }
      if (inDungeon) recomputeHeroDerivedStats(leveled > 0, dungeonState);
      else refreshHeroDerivedStats(hero, w.progression);
      simHost.state._dirty = true;
      return finish(_privAccept(normalizedCmd, { op: op, heroId: hero.id, level: hero.level, xp: hero.xp, leveled: leveled }));
    }

    if (op === 'level') {
      const targetLvl = Math.floor(Number(payload.level));
      if (!isFinite(targetLvl) || targetLvl < 1 || targetLvl > 50) {
        return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'Target hero level must be an integer in [1, 50].'));
      }
      hero.level = targetLvl;
      hero.maxXp = Math.round(60 * Math.pow(1.35, targetLvl - 1));
      hero.xp = Math.min(hero.xp || 0, Math.max(0, hero.maxXp - 1));
      if (inDungeon) recomputeHeroDerivedStats(true, dungeonState);
      else refreshHeroDerivedStats(hero, w.progression);
      simHost.state._dirty = true;
      return finish(_privAccept(normalizedCmd, { op: op, heroId: hero.id, level: hero.level }));
    }
  }

  // ---------------------------------------------------------------------------
  // 17. PRIV_ADJUST_HERO_VITALS (vitals | heal | god)
  // ---------------------------------------------------------------------------
  if (t === PRIVILEGED_COMMAND_TYPES.ADJUST_HERO_VITALS) {
    const op = typeof payload.op === 'string' ? payload.op.trim() : '';
    const allowedOps = ['vitals', 'heal', 'god'];
    if (allowedOps.indexOf(op) === -1) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'PRIV_ADJUST_HERO_VITALS requires op in ' + allowedOps.join(', ')));
    }
    const inDungeon = Boolean(appContext && appContext.getActiveContext() === 'dungeon' && dungeonState && dungeonState.hero);
    const targetHeroId = (scope && scope.heroId) || payload.heroId || null;
    const hero = inDungeon
      ? dungeonState.hero
      : (targetHeroId
          ? ((w.heroes || []).find(function(h) { return h && h.id === targetHeroId; }) || null)
          : ((w.heroes && w.heroes[0]) || null));
    if (!hero) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_SCOPE, 'Target hero not found for vitals adjustment.'));
    }

    if (op === 'heal') {
      const maxHp = (hero.stats && hero.stats.maxHp) || hero.maxHp || 100;
      const maxMp = (hero.stats && hero.stats.maxMp) || hero.maxMp || 40;
      hero.hp = maxHp;
      hero.mp = maxMp;
      hero.statuses = [];
      if (simHost && simHost.state) simHost.state._dirty = true;
      return finish(_privAccept(normalizedCmd, { op: op, heroId: hero.id, hp: hero.hp, mp: hero.mp }));
    }

    if (op === 'god') {
      const curGod = inDungeon ? Boolean(dungeonState.godMode) : Boolean(hero.godMode);
      const nextGod = payload.enabled !== undefined ? Boolean(payload.enabled) : !curGod;
      if (inDungeon) dungeonState.godMode = nextGod;
      hero.godMode = nextGod;
      if (simHost && simHost.state) simHost.state._dirty = true;
      return finish(_privAccept(normalizedCmd, { op: op, heroId: hero.id, godMode: nextGod }));
    }

    if (op === 'vitals') {
      const hpVal = payload.hp !== undefined ? Number(payload.hp) : null;
      const mpVal = payload.mp !== undefined ? Number(payload.mp) : null;
      if ((hpVal !== null && (!isFinite(hpVal) || hpVal < 0)) || (mpVal !== null && (!isFinite(mpVal) || mpVal < 0))) {
        return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'Vitals hp/mp must be non-negative finite numbers.'));
      }
      const maxHp = (hero.stats && hero.stats.maxHp) || hero.maxHp || 100;
      const maxMp = (hero.stats && hero.stats.maxMp) || hero.maxMp || 40;
      if (hpVal !== null) hero.hp = Math.min(maxHp, Math.max(0, Math.floor(hpVal)));
      if (mpVal !== null) hero.mp = Math.min(maxMp, Math.max(0, Math.floor(mpVal)));
      simHost.state._dirty = true;
      return finish(_privAccept(normalizedCmd, { op: op, heroId: hero.id, hp: hero.hp, mp: hero.mp }));
    }
  }

  // ---------------------------------------------------------------------------
  // 18. PRIV_SET_HERO_TRAINING_STATE (presence | subject_level | subject_credit | complete_qualification)
  // ---------------------------------------------------------------------------
  if (t === PRIVILEGED_COMMAND_TYPES.SET_HERO_TRAINING_STATE) {
    const op = typeof payload.op === 'string' ? payload.op.trim() : '';
    const allowedOps = ['presence', 'subject_level', 'subject_credit', 'complete_qualification'];
    if (allowedOps.indexOf(op) === -1) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'PRIV_SET_HERO_TRAINING_STATE requires op in ' + allowedOps.join(', ')));
    }
    const targetHeroId = (scope && scope.heroId) || payload.heroId || null;
    const hero = targetHeroId
      ? ((w.heroes || []).find(function(h) { return h && h.id === targetHeroId; }) || null)
      : ((w.heroes && w.heroes[0]) || null);
    if (!hero) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_SCOPE, 'Target hero not found for training state update.'));
    }

    if (op === 'presence') {
      const city = _privResolveCity(simHost, scope, payload);
      if (!city) return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'No city available to set hero presence.'));
      const ow = w.overworld;
      const unit = (ow && Array.isArray(ow.units)) ? ow.units.find(function(u) { return u && u.alive && u.leaderHeroId === hero.id; }) : null;
      if (!unit) return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'No active overworld party unit for hero.'));
      if (payload.atCity) {
        unit.x = city.x;
        unit.y = city.y;
        unit.status = 'idle';
        unit.marchPlan = null;
      } else {
        unit.x = Math.min((ow.width || 40) - 2, city.x + 2);
        unit.y = city.y;
        unit.status = 'idle';
        unit.marchPlan = null;
      }
      simHost.state._dirty = true;
      return finish(_privAccept(normalizedCmd, { op: op, heroId: hero.id, atCity: Boolean(payload.atCity), x: unit.x, y: unit.y }));
    }

    if (op === 'subject_level') {
      const subId = typeof payload.subjectId === 'string' ? payload.subjectId.trim() : '';
      const lv = Number(payload.level);
      if (!subId || !HERO_DEVELOPMENT_SUBJECTS[subId] || !isFinite(lv) || lv < 0 || lv > 20) {
        return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'Invalid subjectId or level in [0, 20].'));
      }
      normalizeHeroDevelopment(hero);
      const res = setHeroSubjectLevel(hero, subId, Math.floor(lv));
      if (res && res.ok === false) {
        return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.EXECUTION_REJECTED, res.reason || 'Subject level update rejected.'));
      }
      refreshHeroDerivedStats(hero, w.progression);
      simHost.state._dirty = true;
      return finish(_privAccept(normalizedCmd, { op: op, heroId: hero.id, subjectId: subId, level: Math.floor(lv) }));
    }

    if (op === 'subject_credit') {
      const subId = typeof payload.subjectId === 'string' ? payload.subjectId.trim() : '';
      const amt = Number(payload.amount);
      if (!subId || !HERO_DEVELOPMENT_SUBJECTS[subId] || !isFinite(amt) || amt <= 0 || amt > 10000) {
        return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'Invalid subjectId or credit amount in (0, 10000].'));
      }
      normalizeHeroDevelopment(hero);
      const res = grantHeroSubjectCredit(hero, subId, amt, 'dev_console');
      refreshHeroDerivedStats(hero, w.progression);
      simHost.state._dirty = true;
      return finish(_privAccept(normalizedCmd, { op: op, heroId: hero.id, subjectId: subId, amount: amt, result: res }));
    }

    if (op === 'complete_qualification') {
      const courseId = typeof payload.courseId === 'string' ? payload.courseId.trim() : '';
      if (!courseId) {
        return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'complete_qualification requires non-empty courseId.'));
      }
      normalizeHeroDevelopment(hero);
      ensureQualificationRecord(hero, courseId);
      const res = completeQualification(hero, courseId, simTimeMs);
      simHost.state._dirty = true;
      return finish(_privAccept(normalizedCmd, { op: op, heroId: hero.id, courseId: courseId, result: res }));
    }
  }

  // ---------------------------------------------------------------------------
  // 19. PRIV_MANAGE_HERO_ABILITY (grant | revoke | reset_cooldowns)
  // ---------------------------------------------------------------------------
  if (t === PRIVILEGED_COMMAND_TYPES.MANAGE_HERO_ABILITY) {
    const op = typeof payload.op === 'string' ? payload.op.trim() : '';
    const allowedOps = ['grant', 'revoke', 'reset_cooldowns'];
    if (allowedOps.indexOf(op) === -1) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'PRIV_MANAGE_HERO_ABILITY requires op in ' + allowedOps.join(', ')));
    }
    const inDungeon = Boolean(appContext && appContext.getActiveContext() === 'dungeon' && dungeonState && dungeonState.hero);
    const targetHeroId = (scope && scope.heroId) || payload.heroId || null;
    const hero = inDungeon
      ? dungeonState.hero
      : (targetHeroId
          ? ((w.heroes || []).find(function(h) { return h && h.id === targetHeroId; }) || null)
          : ((w.heroes && w.heroes[0]) || null));
    if (!hero) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_SCOPE, 'Target hero not found for ability management.'));
    }

    if (op === 'reset_cooldowns') {
      resetActorAbilityCooldowns(hero);
      simHost.state._dirty = true;
      return finish(_privAccept(normalizedCmd, { op: op, heroId: hero.id }));
    }

    const abId = typeof payload.abilityId === 'string' ? payload.abilityId.trim() : '';
    if (!abId || !getAbilityDefinition(abId)) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'Unknown abilityId "' + abId + '".'));
    }
    normalizeActorAbilityState(hero);
    const source = typeof payload.source === 'string' && payload.source.trim() ? payload.source.trim() : 'dev_grant';
    if (op === 'grant') {
      grantAbilityAccess(hero, abId, source);
    } else {
      revokeAbilityAccess(hero, abId, source);
    }
    simHost.state._dirty = true;
    return finish(_privAccept(normalizedCmd, { op: op, heroId: hero.id, abilityId: abId, source: source }));
  }

  // ---------------------------------------------------------------------------
  // 20. PRIV_DUNGEON_DEV_ACTION (reveal | floor | spawn_monster)
  // ---------------------------------------------------------------------------
  if (t === PRIVILEGED_COMMAND_TYPES.DUNGEON_DEV_ACTION) {
    const op = typeof payload.op === 'string' ? payload.op.trim() : '';
    const allowedOps = ['reveal', 'floor', 'spawn_monster'];
    if (allowedOps.indexOf(op) === -1) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'PRIV_DUNGEON_DEV_ACTION requires op in ' + allowedOps.join(', ')));
    }
    const inDungeon = Boolean(appContext && appContext.getActiveContext() === 'dungeon' && dungeonState && dungeonState.hero && dungeonState.dungeon);
    if (!inDungeon) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_CONTEXT, 'PRIV_DUNGEON_DEV_ACTION requires active dungeon context.'));
    }
    const floor = ensureDungeonFloorHydrated(dungeonState.dungeon, dungeonState.dungeon.currentFloor || 1);
    if (!floor || !Array.isArray(floor.tiles)) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'Active dungeon floor unavailable.'));
    }

    if (op === 'reveal') {
      if (!Array.isArray(floor.explored)) {
        floor.explored = floor.tiles.map(function(r) { return r.map(function() { return true; }); });
      } else {
        for (let ry = 0; ry < floor.explored.length; ry++) {
          for (let rx = 0; rx < floor.explored[ry].length; rx++) {
            floor.explored[ry][rx] = true;
          }
        }
      }
      simHost.state._dirty = true;
      return finish(_privAccept(normalizedCmd, { op: op, floor: dungeonState.dungeon.currentFloor }));
    }

    if (op === 'floor') {
      const targetFloor = Math.floor(Number(payload.floor));
      if (!isFinite(targetFloor) || targetFloor < 1 || targetFloor > 50) {
        return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'Target floor must be an integer in [1, 50].'));
      }
      dungeonState.dungeon.currentFloor = targetFloor;
      ensureDungeonFloorHydrated(dungeonState.dungeon, targetFloor);
      simHost.state._dirty = true;
      return finish(_privAccept(normalizedCmd, { op: op, floor: targetFloor }));
    }

    if (op === 'spawn_monster') {
      const archId = typeof payload.archetypeId === 'string' ? payload.archetypeId.trim() : '';
      const arch = (MONSTER_ARCHETYPES && MONSTER_ARCHETYPES[archId]) || (BOSS_ARCHETYPES && BOSS_ARCHETYPES[archId]) || null;
      if (!arch) {
        return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'Unknown monster archetypeId "' + archId + '".'));
      }
      const hx = dungeonState.hero.x;
      const hy = dungeonState.hero.y;
      const offsets = [[1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [-2, 0]];
      let spot = null;
      for (let oi = 0; oi < offsets.length; oi++) {
        const tx = hx + offsets[oi][0];
        const ty = hy + offsets[oi][1];
        if (floor.tiles[ty] && floor.tiles[ty][tx] === 1) {
          const occupied = (floor.monsters || []).some(function(m) { return m && !m._dead && m.x === tx && m.y === ty; });
          if (!occupied) { spot = { x: tx, y: ty }; break; }
        }
      }
      if (!spot) {
        return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'No adjacent open floor tile near hero to spawn monster.'));
      }
      if (!Array.isArray(floor.monsters)) floor.monsters = [];
      const spawned = {
        id: 'priv_mon_' + (_privGrantItemSeq++),
        archetypeId: archId,
        name: arch.name || archId,
        x: spot.x,
        y: spot.y,
        hp: arch.hp || 30,
        maxHp: arch.hp || 30,
        atk: arch.atk || 6,
        def: arch.def || 2,
        xp: arch.xp || 15,
        isBoss: Boolean(BOSS_ARCHETYPES && BOSS_ARCHETYPES[archId])
      };
      floor.monsters.push(spawned);
      simHost.state._dirty = true;
      return finish(_privAccept(normalizedCmd, { op: op, monster: spawned }));
    }
  }

  // ---------------------------------------------------------------------------
  // 21. PRIV_SET_SCOPED_SETTING (WP-A Scoped Settings Registry Write)
  // ---------------------------------------------------------------------------
  if (t === PRIVILEGED_COMMAND_TYPES.SET_SCOPED_SETTING) {
    const key = typeof payload.key === 'string' ? payload.key.trim() : '';
    const scopeType = typeof payload.scopeType === 'string' ? payload.scopeType.trim() : '';
    const scopeId = payload.scopeId !== undefined && payload.scopeId !== null ? String(payload.scopeId).trim() : '';
    if (!key || !scopeType || !scopeId) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'PRIV_SET_SCOPED_SETTING requires key, scopeType, and scopeId.'));
    }
    const res = setScopedSettingValue(simHost.state, {
      key: key,
      scope: scopeType,
      scopeId: scopeId,
      value: payload.value,
      clear: Boolean(payload.unset || payload.clear),
      authorized: true,
      sourceInterface: payload.sourceInterface || 'devConsole'
    });
    if (!res || !res.ok) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.EXECUTION_REJECTED, (res && res.reason) || 'Scoped setting update rejected.'));
    }
    simHost.state._dirty = true;
    return finish(_privAccept(normalizedCmd, res));
  }

  // ---------------------------------------------------------------------------
  // 22. PRIV_SIMULATE_INVOLUNTARY_BUILDING_LOSS (WP-B Trusted Fixture)
  // ---------------------------------------------------------------------------
  if (t === PRIVILEGED_COMMAND_TYPES.SIMULATE_INVOLUNTARY_BUILDING_LOSS) {
    const city = _privResolveCity(simHost, scope, payload);
    if (!city) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_SCOPE, 'Target city not found for involuntary building loss simulation.'));
    }
    const plotIndex = Number(payload.plotIndex);
    if (!Number.isInteger(plotIndex) || plotIndex < 0) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'PRIV_SIMULATE_INVOLUNTARY_BUILDING_LOSS requires non-negative integer plotIndex.'));
    }
    const lossRes = applyInvoluntaryBuildingLoss(
      simHost.state,
      city.id,
      plotIndex,
      payload.reason || 'involuntary_destruction',
      simHost.scheduler || null,
      simHost.eventStream || null
    );
    if (!lossRes || !lossRes.ok) {
      return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.EXECUTION_REJECTED, (lossRes && lossRes.reason) || 'Involuntary building loss failed.'));
    }
    if (simHost.scheduler) {
      retryAllCityCraftingQueues(simHost.state, simHost.scheduler, simHost.eventStream || null);
      activateNextCityRecruitQueueItem(city, simHost.state, simHost.scheduler);
      activateNextCityTroopQueueItem(city, simHost.state, simHost.scheduler);
    }
    simHost.state._dirty = true;
    return finish(_privAccept(normalizedCmd, lossRes));
  }

  return finish(_privReject(normalizedCmd, COMMAND_ERROR_CODES.UNKNOWN_COMMAND_TYPE, 'Unhandled privileged command: ' + t));
}
