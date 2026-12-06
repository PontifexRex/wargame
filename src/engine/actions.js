// Interactive Mining, Multi-Dungeon Atlas Management, Astral Gems & Lapidary, Guild Bounties, Shrines, Traps & Extraction

import {
  DEFAULT_MAP_W,
  DEFAULT_MAP_H,
  DEFAULT_MAX_CHARTERED_DUNGEONS,
  TILE_WALL,
  TILE_FLOOR,
  TILE_ORE_MITHRIL,
  TILE_ORE_GEODE,
  TILE_ORE_STAR,
  TILE_ORE_ASTRAL,
  TILE_SHRINE,
  TILE_SHRINE_USED,
  TILE_TRAP_HIDDEN,
  TILE_TRAP_VISIBLE,
  TILE_TRAP_DISARMED,
  LAPIDARY_UNSOCKET_COST,
  BOUNTY_REROLL_COST
} from '../constants.js';
import { ORE_CATALOG, MINERAL_IDS } from '../data/ores.js';
import { isClassDungeonEligible, isHeroDungeonEligible } from '../data/classes.js';
import { computeAutoLevelGrowthDelta } from '../core/heroStats.js';
import { GEM_IDS, GEM_CATALOG, SHRINE_CATALOG, TRAP_CATALOG } from '../data/gems.js';
import { buildProceduralBountySet } from '../data/bounties.js';
import { SHOP_ITEMS, computeItemPowerScore, computeClassItemPreferenceScore, isItemUpgrade, isItemSecured, isConsumablePackItem, resolveConsumableDefinition, getHeroConsumableCount, addHeroConsumable, consumeHeroConsumable, syncHeroConsumablesMirror, consolidateHeroConsumableStacks } from '../data/items.js';
import { RESEARCH_PROJECTS } from '../data/research.js';
import { buildCharteredDungeonInstance, createDungeonInstance, CURATED_DUNGEON_PROFILES } from '../data/dungeons.js';
import { hashSeedString, randomSeedCode } from './rng.js';
import {
  gameState,
  createDefaultGameState,
  saveGame,
  nextItemUid,
  normalizeEquipmentSockets,
  ensureDungeonFloorHydrated,
  syncActiveDungeonAlias,
  recomputeHeroDerivedStats,
  getPickaxeMaxDurability,
  ensureCodexState
} from './state.js';
import { generateFloor, generateProceduralEquipment, rollSocketCountForRarity } from './procedural.js';
import { writeDungeonReturnHandoff } from './wargameBridge.js';
import { playSound } from './audio.js';
import { ENGINE_EVENTS, onEngineEvent, offEngineEvent, emitEngineEvent } from './events.js';
import { isPracticeSession } from './practiceHall.js';
import { FIELD_ACTIVITY_TYPES, processHeroFieldActivity } from '../progression/fieldExperienceService.js';
import {
  createWorldItemPickupInstance,
  addWorldObject,
  removeWorldObject,
  getObjectsAt,
  canItemsStack,
  mergeItemStacks,
  createPortalInstance,
  registerDiscoveredWaypoint
} from './objects.js';

const actionCallbacks = {
  log: (msg, tone) => emitEngineEvent(ENGINE_EVENTS.LOG, { msg, tone }, gameState),
  updateUI: () => emitEngineEvent(ENGINE_EVENTS.UI_SYNC, {}, gameState),
  floatingText: (x, y, text, color) => emitEngineEvent(ENGINE_EVENTS.FLOATING_TEXT, { x, y, text, color }, gameState),
  outcomeModal: (title, desc, details, isConfirm) => emitEngineEvent(ENGINE_EVENTS.OUTCOME_MODAL, { title, desc, details, isConfirm }, gameState),
  updateFOV: () => emitEngineEvent(ENGINE_EVENTS.FOV_SYNC, {}, gameState),
  onTurnEnd: () => emitEngineEvent(ENGINE_EVENTS.TURN_END, {}, gameState),
  combatAnim: (x, y, type, color) => {},
  heroLunge: (dx, dy) => {},
  onDungeonReturn: null,
  onExitPracticeHall: null,
  onLevelUp: null
};

const registeredBridgeHandlers = {};

function bindBridgeHandler(slot, eventName, handlerFn) {
  if (registeredBridgeHandlers[slot]) {
    offEngineEvent(eventName, registeredBridgeHandlers[slot]);
  }
  registeredBridgeHandlers[slot] = handlerFn;
  onEngineEvent(eventName, handlerFn);
}

export function registerActionCallbacks(cbs) {
  if (!cbs) return;
  if (typeof cbs.log === 'function') {
    bindBridgeHandler('log', ENGINE_EVENTS.LOG, p => cbs.log(p.msg, p.tone));
  }
  if (typeof cbs.updateUI === 'function') {
    bindBridgeHandler('updateUI', ENGINE_EVENTS.UI_SYNC, () => cbs.updateUI());
  }
  if (typeof cbs.floatingText === 'function') {
    bindBridgeHandler('floatingText', ENGINE_EVENTS.FLOATING_TEXT, p => cbs.floatingText(p.x, p.y, p.text, p.color));
  }
  if (typeof cbs.outcomeModal === 'function') {
    bindBridgeHandler('outcomeModal', ENGINE_EVENTS.OUTCOME_MODAL, p => cbs.outcomeModal(p.title, p.desc, p.details, p.isConfirm));
  }
  if (typeof cbs.updateFOV === 'function') {
    bindBridgeHandler('updateFOV', ENGINE_EVENTS.FOV_SYNC, () => cbs.updateFOV());
  }
  if (typeof cbs.onTurnEnd === 'function') {
    bindBridgeHandler('onTurnEnd', ENGINE_EVENTS.TURN_END, () => cbs.onTurnEnd());
  }
  if (typeof cbs.combatAnim === 'function') {
    actionCallbacks.combatAnim = cbs.combatAnim;
  }
  if (typeof cbs.heroLunge === 'function') {
    actionCallbacks.heroLunge = cbs.heroLunge;
  }
  if (cbs.onDungeonReturn === null || typeof cbs.onDungeonReturn === 'function') {
    actionCallbacks.onDungeonReturn = cbs.onDungeonReturn;
  }
  if (cbs.onExitPracticeHall === null || typeof cbs.onExitPracticeHall === 'function') {
    actionCallbacks.onExitPracticeHall = cbs.onExitPracticeHall;
  }
  if (cbs.onLevelUp === null || typeof cbs.onLevelUp === 'function') {
    actionCallbacks.onLevelUp = cbs.onLevelUp;
  }
}

export function getActionCallbacks() {
  return actionCallbacks;
}

export function applyStatusEffect(target, id, duration, opts) {
  if (!target.statuses) target.statuses = [];
  const metaMap = {
    burn:            { id: 'burn',            name: 'Burn',              color: '#fb923c', duration, isBuff: false, stackPolicy: 'refresh' },
    bleed:           { id: 'bleed',           name: 'Bleed',             color: '#f87171', duration, isBuff: false, stackPolicy: 'refresh' },
    poison:          { id: 'poison',          name: 'Poison',            color: '#4ade80', duration, isBuff: false, stackPolicy: 'refresh' },
    stun:            { id: 'stun',            name: 'Stunned',           color: '#fbbf24', duration, isBuff: false, stackPolicy: 'max' },
    weakened:        { id: 'weakened',        name: 'Weakened',          color: '#c084fc', duration, isBuff: false, stackPolicy: 'refresh' },
    chilled:         { id: 'chilled',         name: 'Chilled',           color: '#38bdf8', duration, isBuff: false, stackPolicy: 'refresh' },
    slow:            { id: 'slow',            name: 'Slowed',            color: '#38bdf8', duration, isBuff: false, stackPolicy: 'refresh' },
    silence:         { id: 'silence',         name: 'Silenced',          color: '#e879f9', duration, isBuff: false, stackPolicy: 'max' },
    guarding:            { id: 'guarding',            name: 'Guarding',            color: '#60a5fa', duration, isBuff: true,  stackPolicy: 'refresh' },
    physical_mitigation: { id: 'physical_mitigation', name: 'Braced (-25% Phys)',  color: '#38bdf8', duration, isBuff: true,  stackPolicy: 'refresh' },
    battle_cry:          { id: 'battle_cry',          name: 'Battle Cry',          color: '#f59e0b', duration, isBuff: true,  stackPolicy: 'refresh' },
    blessed:             { id: 'blessed',             name: 'Blessed',             color: '#fef08a', duration, isBuff: true,  stackPolicy: 'refresh' },
    sanctuary_ward:      { id: 'sanctuary_ward',      name: 'Sanctuary Ward',      color: '#fbbf24', duration, isBuff: true,  stackPolicy: 'refresh' },
    disengaged:          { id: 'disengaged',          name: 'Disengaged',          color: '#38bdf8', duration, isBuff: true,  stackPolicy: 'refresh' },
    camouflaged:         { id: 'camouflaged',         name: 'Camouflaged',         color: '#10b981', duration, isBuff: true,  stackPolicy: 'refresh' },
    disrupted:           { id: 'disrupted',           name: 'Disrupted',           color: '#fb923c', duration, isBuff: false, stackPolicy: 'refresh' },
    rooted:              { id: 'rooted',              name: 'Rooted',              color: '#84cc16', duration, isBuff: false, stackPolicy: 'max' },
    regen:               { id: 'regen',               name: 'Regeneration',        color: '#4ade80', duration, isBuff: true,  stackPolicy: 'refresh' },
    ward_buff:           { id: 'ward_buff',           name: 'Arcane Ward',         color: '#818cf8', duration, isBuff: true,  stackPolicy: 'refresh' },
    shrine_starfire: { id: 'shrine_starfire', name: 'Starfire Blessing', color: '#fbbf24', duration, isBuff: true,  stackPolicy: 'max' },
    shrine_aegis:    { id: 'shrine_aegis',    name: 'Astral Aegis',      color: '#60a5fa', duration, isBuff: true,  stackPolicy: 'max' }
  };
  const meta = metaMap[id];
  if (!meta) return null;
  const sourceId = (opts && opts.sourceId) ? opts.sourceId : null;
  const sourceAbilityId = (opts && opts.sourceAbilityId) ? opts.sourceAbilityId : null;
  const policy = (opts && opts.stackPolicy) ? opts.stackPolicy : (meta.stackPolicy || 'max');
  const existing = target.statuses.find(function(s) { return s && s.id === id; });
  if (existing) {
    if (policy === 'stack') {
      existing.duration = (existing.duration || 0) + duration;
      existing.stacks = (existing.stacks || 1) + 1;
    } else if (policy === 'refresh') {
      existing.duration = Math.max(existing.duration || 0, duration);
    } else {
      existing.duration = Math.max(existing.duration || 0, duration);
    }
    if (sourceId) existing.sourceId = sourceId;
    if (sourceAbilityId) existing.sourceAbilityId = sourceAbilityId;
    return existing;
  }
  const entry = Object.assign({}, meta, {
    duration: duration,
    stacks: 1,
    sourceId: sourceId,
    sourceAbilityId: sourceAbilityId
  });
  target.statuses.push(entry);
  return entry;
}

export function addExpeditionTradeItem(id, name, val, qty = 1, type = 'Ore', state = gameState) {
  const pack = state.hero.expeditionPack;
  const existing = pack.find(function(i) { return i && i.id === id && i.isSecured !== true; });
  if (existing) { existing.qty += qty; if (typeof existing.quantity === 'number') existing.quantity += qty; existing.isSecured = false; }
  else pack.push({ id, name, val, qty, type, isSecured: false });
}

export function gainExperience(amount, state = gameState) {
  const h = state.hero;
  if (!h) return { leveledUp: false, levelsGained: 0, levelUpPayload: null };
  const fromLevel = h.level || 1;
  let levelsGained = 0;
  let statPointsGained = 0;
  let talentPointsGained = 0;

  h.xp += amount;
  while (h.xp >= h.maxXp) {
    h.xp -= h.maxXp;
    h.level += 1;
    levelsGained += 1;
    h.maxXp = Math.round(h.maxXp * 1.4);
    h.statPoints = (h.statPoints || 0) + 2;
    h.talentPoints = (h.talentPoints || 0) + 1;
    statPointsGained += 2;
    talentPointsGained += 1;
  }

  if (levelsGained <= 0) {
    return { leveledUp: false, levelsGained: 0, levelUpPayload: null };
  }

  recomputeHeroDerivedStats(true, state);
  const autoGrowth = computeAutoLevelGrowthDelta(h.classId, levelsGained);
  const levelUpPayload = {
    heroId: h.id || null,
    heroName: h.name || 'Hero',
    classId: h.classId || null,
    fromLevel: fromLevel,
    newLevel: h.level,
    levelsGained: levelsGained,
    autoGrowth: autoGrowth,
    statPointsGained: statPointsGained,
    statPointsAvailable: h.statPoints || 0,
    talentPointsGained: talentPointsGained,
    talentPointsAvailable: h.talentPoints || 0
  };

  if (state === gameState) {
    playSound('lvl');
    const growthParts = ['str', 'dex', 'int', 'vit', 'spi']
      .filter(function(k) { return (autoGrowth[k] || 0) > 0; })
      .map(function(k) { return '+' + autoGrowth[k] + ' ' + k.toUpperCase(); });
    actionCallbacks.floatingText(h.x, h.y, 'LEVEL UP! Lv ' + h.level, '#fbbf24');
    actionCallbacks.log(
      'LEVEL UP! ' + (h.name || 'Hero') + ' reached Level ' + h.level +
      ' (Auto: ' + growthParts.join(', ') + ' • +' + statPointsGained + ' Stat Pts, +' + talentPointsGained + ' Talent Pt).',
      'good'
    );
    if (typeof actionCallbacks.onLevelUp === 'function') {
      actionCallbacks.onLevelUp(levelUpPayload);
    }
  }

  return { leveledUp: true, levelsGained: levelsGained, levelUpPayload: levelUpPayload };
}

// ============================================================================
// MULTI-DUNGEON EXPEDITION ATLAS & CUSTOM CHARTER MANAGEMENT
// ============================================================================

export function selectActiveDungeon(dungeonId, state = gameState) {
  if (!state || !state.inGuild) {
    return { ok: false, reason: 'in_dungeon' };
  }
  if (!state.dungeons || !state.dungeons[dungeonId]) {
    return { ok: false, reason: 'not_found' };
  }
  const dng = state.dungeons[dungeonId];
  const reqCart = (dng.config && dng.config.reqCartography) || 0;
  const curCart = (state.guildResearch && state.guildResearch.cartography) || 0;
  if (curCart < reqCart) {
    if (state === gameState) {
      actionCallbacks.log(`Requires Vault Cartography Rank ${reqCart} to chart routes to ${dng.name}.`, 'bad');
    }
    return { ok: false, reason: 'cartography_locked', reqCart };
  }

  state.activeDungeonId = dungeonId;
  syncActiveDungeonAlias(state);

  if (state === gameState) {
    playSound('gold');
    actionCallbacks.log(`🗺️ Expedition destination set to ${dng.name} (${dng.config.width}x${dng.config.height}, Seed ${dng.seedCode}).`, 'gold');
    saveGame();
    actionCallbacks.updateUI();
  }
  return { ok: true, dungeonId, dungeon: state.dungeon };
}

export function chartCustomExpedition(opts = {}, state = gameState) {
  if (!state || !state.inGuild) {
    return { ok: false, reason: 'in_dungeon' };
  }
  const allDungeons = state.dungeons || {};
  const charteredCount = Object.keys(allDungeons).filter(
    k => allDungeons[k] && allDungeons[k].originType === 'chartered'
  ).length;
  const cap = state.maxCharteredDungeons || DEFAULT_MAX_CHARTERED_DUNGEONS;
  if (charteredCount >= cap) {
    if (state === gameState) {
      actionCallbacks.log(`Charter limit reached (${charteredCount}/${cap}). Abandon an old charter first.`, 'bad');
    }
    return { ok: false, reason: 'charter_cap_reached', cap };
  }

  const newDng = buildCharteredDungeonInstance(opts);
  state.dungeons[newDng.id] = newDng;
  state.activeDungeonId = newDng.id;
  syncActiveDungeonAlias(state);

  if (state === gameState) {
    playSound('lvl');
    actionCallbacks.log(
      `🧭 Chartered "${newDng.name}" (${newDng.config.width}x${newDng.config.height} • Max Fl ${newDng.config.maxDepth} • ${newDng.seedCode})!`,
      'gold'
    );
    saveGame();
    actionCallbacks.updateUI();
  }
  return { ok: true, dungeon: newDng };
}

export function resetOrAbandonDungeon(dungeonId, state = gameState) {
  if (!state || !state.inGuild) {
    return { ok: false, reason: 'in_dungeon' };
  }
  const dng = state.dungeons && state.dungeons[dungeonId];
  if (!dng) {
    return { ok: false, reason: 'not_found' };
  }

  if (dng.originType === 'chartered') {
    const oldName = dng.name;
    delete state.dungeons[dungeonId];
    if (state.activeDungeonId === dungeonId) {
      state.activeDungeonId = state.dungeons.dng_starfall
        ? 'dng_starfall'
        : Object.keys(state.dungeons)[0];
    }
    syncActiveDungeonAlias(state);
    if (state === gameState) {
      playSound('hit');
      actionCallbacks.log(`Sealed and retired expedition charter "${oldName}".`, 'info');
      saveGame();
      actionCallbacks.updateUI();
    }
    return { ok: true, action: 'abandoned', activeDungeonId: state.activeDungeonId };
  }

  const prefix = (dng.config && dng.config.seedPrefix) || 'STAR';
  dng.seedCode = randomSeedCode(prefix);
  dng.numericSeed = hashSeedString(dng.seedCode, 0);
  dng.currentFloor = 1;
  dng.deepestFloor = 1;
  dng.isCleared = false;
  dng.floors = {};
  syncActiveDungeonAlias(state);

  if (state === gameState) {
    playSound('lvl');
    actionCallbacks.log(`Re-charted ${dng.name} with fresh subterranean seed ${dng.seedCode}!`, 'gold');
    saveGame();
    actionCallbacks.updateUI();
  }
  return { ok: true, action: 'reset', seedCode: dng.seedCode };
}

// ============================================================================
// GUILD NOTICE BOARD (PROCEDURAL BOUNTY CONTRACTS)
// ============================================================================

export function ensureGuildBounties(forceRefresh = false, state = gameState) {
  const geo = (state.guildResearch && state.guildResearch.geology) || 0;
  const cart = (state.guildResearch && state.guildResearch.cartography) || 0;
  if (forceRefresh || !Array.isArray(state.guildBounties) || state.guildBounties.length === 0) {
    state.guildBounties = buildProceduralBountySet(geo, cart);
  }
  return state.guildBounties;
}

export function rerollGuildBounties(state = gameState) {
  if (state.guildVault.gold < BOUNTY_REROLL_COST) {
    if (state === gameState) {
      actionCallbacks.log(`Need ${BOUNTY_REROLL_COST} Vault Gold to post fresh Notice Board contracts.`, 'bad');
    }
    return { ok: false, reason: 'no_gold' };
  }
  state.guildVault.gold -= BOUNTY_REROLL_COST;
  ensureGuildBounties(true, state);
  if (state === gameState) {
    playSound('gold');
    actionCallbacks.log(`Posted 3 fresh Guild Bounty contracts (-${BOUNTY_REROLL_COST}g).`, 'gold');
    saveGame();
    actionCallbacks.updateUI();
  }
  return { ok: true, bounties: state.guildBounties };
}

export function recordBountyProgress(kind, targetTags, amount = 1, state = gameState) {
  if (!Array.isArray(state.guildBounties)) return 0;
  const tags = Array.isArray(targetTags) ? targetTags : [targetTags];
  let newlyCompleted = 0;

  for (let i = 0; i < state.guildBounties.length; i++) {
    const b = state.guildBounties[i];
    if (!b || b.completed || b.kind !== kind) continue;
    if (tags.indexOf(b.targetId) !== -1) {
      b.curQty = Math.min(b.reqQty, (b.curQty || 0) + amount);
      if (b.curQty >= b.reqQty) {
        b.completed = true;
        newlyCompleted += 1;
        if (state === gameState) {
          playSound('lvl');
          actionCallbacks.log(`📜 Bounty Complete: ${b.title}! Extract to the Guild to claim ${b.rewardLabel}.`, 'gold');
        }
      }
    }
  }
  return newlyCompleted;
}

function applySingleBountyReward(bounty, state) {
  if (!state.guildVault.gems) {
    state.guildVault.gems = { ruby: 0, emerald: 0, sapphire: 0, topaz: 0, void_diamond: 0 };
  }
  if (bounty.rewardType === 'gold') {
    state.guildVault.gold += bounty.rewardQty;
  } else if (bounty.rewardType === 'talent_tome' && state.hero) {
    state.hero.talentPoints = (state.hero.talentPoints || 0) + bounty.rewardQty;
  } else if (bounty.rewardType === 'gem') {
    state.guildVault.gems[bounty.rewardId] = (state.guildVault.gems[bounty.rewardId] || 0) + bounty.rewardQty;
  } else if (bounty.rewardType === 'ore') {
    state.guildVault[bounty.rewardId] = (state.guildVault[bounty.rewardId] || 0) + bounty.rewardQty;
  }
}

export function payoutCompletedBounties(state = gameState) {
  ensureGuildBounties(false, state);
  const geo = (state.guildResearch && state.guildResearch.geology) || 0;
  const cart = (state.guildResearch && state.guildResearch.cartography) || 0;
  const replacementPool = buildProceduralBountySet(geo, cart);
  const claimedLabels = [];

  for (let i = 0; i < state.guildBounties.length; i++) {
    const b = state.guildBounties[i];
    if (b && b.completed) {
      applySingleBountyReward(b, state);
      claimedLabels.push(`${b.title} (${b.rewardLabel})`);
      state.guildBounties[i] = replacementPool[i % replacementPool.length];
    }
  }

  return claimedLabels;
}

export function claimBountyAtGuild(bountyId, state = gameState) {
  ensureGuildBounties(false, state);
  const idx = state.guildBounties.findIndex(b => b.id === bountyId);
  if (idx === -1 || !state.guildBounties[idx].completed) {
    return { ok: false, reason: 'not_completed' };
  }
  const b = state.guildBounties[idx];
  applySingleBountyReward(b, state);
  const geo = (state.guildResearch && state.guildResearch.geology) || 0;
  const cart = (state.guildResearch && state.guildResearch.cartography) || 0;
  const freshSet = buildProceduralBountySet(geo, cart);
  state.guildBounties[idx] = freshSet[idx % freshSet.length];

  if (state === gameState) {
    playSound('gold');
    actionCallbacks.log(`Claimed Notice Board Bounty "${b.title}": ${b.rewardLabel}!`, 'gold');
    saveGame();
    actionCallbacks.updateUI();
  }
  return { ok: true, rewardLabel: b.rewardLabel };
}

// ============================================================================
// MINING, ASTRAL GEM DROPS & LAPIDARY BENCH
// ============================================================================

function rollUncutGemForOreTile(tile) {
  const coreGems = ['ruby', 'emerald', 'sapphire', 'topaz'];
  let chance = 0;
  let voidWeight = 0;

  if (tile === TILE_ORE_MITHRIL) {
    chance = 0.22;
  } else if (tile === TILE_ORE_GEODE) {
    chance = 0.35;
  } else if (tile === TILE_ORE_STAR) {
    chance = 0.40;
    voidWeight = 0.20;
  } else if (tile === TILE_ORE_ASTRAL) {
    chance = 0.55;
    voidWeight = 0.40;
  }

  if (chance <= 0 || Math.random() >= chance) return null;
  if (voidWeight > 0 && Math.random() < voidWeight) {
    return 'void_diamond';
  }
  return coreGems[Math.floor(Math.random() * coreGems.length)];
}

export function mineTile(x, y, state = gameState) {
  const floor = ensureDungeonFloorHydrated(state.dungeon, state.dungeon.currentFloor);
  if (!floor) return { ok: false, reason: 'no_floor' };
  if (y < 0 || y >= floor.tiles.length || x < 0 || x >= floor.tiles[0].length) {
    return { ok: false, reason: 'out_of_bounds' };
  }

  const tile = floor.tiles[y][x];
  const ore = ORE_CATALOG[tile];
  if (!ore) return { ok: false, reason: 'not_ore' };

  const pick = state.hero.equipment.pickaxe;
  if (!pick || pick.curDur <= 0) {
    if (state === gameState) {
      actionCallbacks.floatingText(x, y, 'Pickaxe Broken!', '#f87171');
      actionCallbacks.log('Your pickaxe is broken! Repair or replace it at the Guild.', 'bad');
      playSound('hit');
    }
    return { ok: false, reason: 'broken_pickaxe' };
  }

  const geoRank = state.guildResearch.geology || 0;
  if (geoRank < ore.minGeology) {
    if (state === gameState) {
      actionCallbacks.floatingText(x, y, `Req Geology R${ore.minGeology}!`, '#fbbf24');
      actionCallbacks.log(`This ${ore.name} vein is too dense! Research Subterranean Geology Rank ${ore.minGeology} at the Guild Lab.`, 'bad');
      playSound('hit');
    }
    return { ok: false, reason: 'geology_locked' };
  }

  // Thief Mineral Vein Sense (t_b2 * 0.25) & Dwarven Toolsmithing (toolRank * 0.20)
  const t_b2 = (state.hero.talentsAllocated && state.hero.talentsAllocated.t_b2) || 0;
  const toolRank = state.guildResearch.toolsmithing || 0;
  const freeMine = (t_b2 > 0 && Math.random() < (t_b2 * 0.25)) || (toolRank > 0 && Math.random() < (toolRank * 0.20));

  if (!freeMine) {
    pick.curDur = Math.max(0, pick.curDur - 1);
  }

  floor.tiles[y][x] = TILE_FLOOR;
  floor.oresMined = (floor.oresMined || 0) + 1;

  const codex = ensureCodexState(state);
  codex.totalOresMined = (codex.totalOresMined || 0) + 1;
  codex.oreMinedById[ore.id] = (codex.oreMinedById[ore.id] || 0) + 1;

  addExpeditionTradeItem(ore.id, ore.name, ore.baseValue, 1, 'Ore', state);
  recordBountyProgress('mine', [ore.id], 1, state);

  // High-tier vein uncut Astral Gem drop check
  const droppedGemId = rollUncutGemForOreTile(tile);
  if (droppedGemId && GEM_CATALOG[droppedGemId]) {
    codex.totalGemsUnearthed = (codex.totalGemsUnearthed || 0) + 1;
    const gemDef = GEM_CATALOG[droppedGemId];
    addExpeditionTradeItem(gemDef.id, gemDef.name, gemDef.baseValue, 1, 'Gem', state);
    if (state === gameState) {
      actionCallbacks.log(`💎 Unearthed uncut ${gemDef.name} (${gemDef.desc}) from the vein!`, 'good');
    }
  }

  if (!isPracticeSession(state) && state.hero) {
    processHeroFieldActivity(state.hero, {
      actionType: FIELD_ACTIVITY_TYPES.MINE,
      oreId: ore.id,
      targetDifficulty: Math.max(1, floor.depth || 1)
    });
  }
  emitEngineEvent(ENGINE_EVENTS.ORE_MINED, {
    oreId: ore.id,
    tile,
    freeMine,
    gemDropped: droppedGemId,
    floorDepth: floor.depth,
    dungeonId: state.activeDungeonId
  }, state);

  if (state === gameState) {
    playSound('mine');
    actionCallbacks.floatingText(x, y, `+1 ${ore.name}${freeMine ? ' (FREE!)' : ''}`, ore.sparkle);
    actionCallbacks.log(`Mined ${ore.name} (+1 to Pack). Pickaxe: ${pick.curDur}/${getPickaxeMaxDurability(state)}.`, 'gold');

    // Geode bonus equipment roll
    if (tile === TILE_ORE_GEODE && Math.random() < 0.45) {
      const rarityBonus = (state.dungeon && state.dungeon.config && state.dungeon.config.lootRarityBonus) || 0;
      const dropGear = generateProceduralEquipment(floor.depth, 'rare', null, rarityBonus);
      state.hero.expeditionGear.push(dropGear);
      actionCallbacks.log(`Cracked Relic Geode contained ${dropGear.name}!`, 'good');
    }

    gainExperience(ore.xp, state);
    actionCallbacks.updateFOV();
    actionCallbacks.updateUI();
  }

  return { ok: true, oreId: ore.id, freeMine, gemDropped: droppedGemId };
}

function resolveLapidaryTargetItem(targetRef, isEquipped, state) {
  if (!state || !state.hero) return null;
  if (isEquipped) {
    if (state.hero.equipment[targetRef]) {
      return state.hero.equipment[targetRef];
    }
    const slots = ['weapon', 'armor', 'helm', 'boots', 'accessory'];
    for (let i = 0; i < slots.length; i++) {
      const eq = state.hero.equipment[slots[i]];
      if (eq && eq.uid === targetRef) return eq;
    }
    return null;
  }
  return state.guildVault.armory.find(g => g.uid === targetRef) || null;
}

export function socketGemIntoItem(targetRef, gemId, isEquipped = true, state = gameState) {
  const gemDef = GEM_CATALOG[gemId];
  if (!gemDef) return { ok: false, reason: 'invalid_gem' };

  const item = resolveLapidaryTargetItem(targetRef, isEquipped, state);
  if (!item) return { ok: false, reason: 'item_not_found' };
  normalizeEquipmentSockets(item);

  if (item.slot === 'pickaxe' || (item.maxSockets || 0) <= 0) {
    if (state === gameState) actionCallbacks.log(`${item.name} has no Astral Gem sockets.`, 'bad');
    return { ok: false, reason: 'no_sockets' };
  }
  if (item.sockets.length >= item.maxSockets) {
    if (state === gameState) actionCallbacks.log(`All gem sockets on ${item.name} are already filled.`, 'bad');
    return { ok: false, reason: 'sockets_full' };
  }
  if (!state.guildVault.gems || (state.guildVault.gems[gemId] || 0) <= 0) {
    if (state === gameState) actionCallbacks.log(`No banked ${gemDef.name} in your Guild Vault.`, 'bad');
    return { ok: false, reason: 'no_gem_in_vault' };
  }

  state.guildVault.gems[gemId] -= 1;
  item.sockets.push(gemId);
  recomputeHeroDerivedStats(false, state);

  if (state === gameState) {
    playSound('lvl');
    actionCallbacks.log(`💎 Socketed ${gemDef.name} (${gemDef.desc}) into ${item.name}!`, 'good');
    saveGame();
    actionCallbacks.updateUI();
  }
  return { ok: true, gemId, sockets: item.sockets.slice() };
}

export function unsocketGemFromItem(targetRef, socketIndex = 0, isEquipped = true, state = gameState) {
  const item = resolveLapidaryTargetItem(targetRef, isEquipped, state);
  if (!item) return { ok: false, reason: 'item_not_found' };
  normalizeEquipmentSockets(item);

  if (socketIndex < 0 || socketIndex >= item.sockets.length) {
    return { ok: false, reason: 'empty_socket' };
  }
  if (state.guildVault.gold < LAPIDARY_UNSOCKET_COST) {
    if (state === gameState) {
      actionCallbacks.log(`Need ${LAPIDARY_UNSOCKET_COST} Vault Gold for the Lapidary to extract a socketed gem.`, 'bad');
    }
    return { ok: false, reason: 'no_gold' };
  }

  state.guildVault.gold -= LAPIDARY_UNSOCKET_COST;
  const removedGemId = item.sockets.splice(socketIndex, 1)[0];
  if (!state.guildVault.gems) {
    state.guildVault.gems = { ruby: 0, emerald: 0, sapphire: 0, topaz: 0, void_diamond: 0 };
  }
  state.guildVault.gems[removedGemId] = (state.guildVault.gems[removedGemId] || 0) + 1;
  recomputeHeroDerivedStats(false, state);

  if (state === gameState) {
    const gemDef = GEM_CATALOG[removedGemId];
    playSound('gold');
    actionCallbacks.log(`Extracted ${gemDef ? gemDef.name : removedGemId} from ${item.name} back to Guild Vault (-${LAPIDARY_UNSOCKET_COST}g).`, 'gold');
    saveGame();
    actionCallbacks.updateUI();
  }
  return { ok: true, gemId: removedGemId };
}

export function sellGemUnit(gemId, sellAll = false, state = gameState) {
  if (!state || !state.guildVault || !state.guildVault.gems) return 0;
  if (!state.inGuild) {
    if (state === gameState) actionCallbacks.log('Gem trading is only permitted in the Oakhaven Guild Bastion.', 'bad');
    return 0;
  }
  const count = state.guildVault.gems[gemId] || 0;
  if (count <= 0) return 0;

  const gemDef = GEM_CATALOG[gemId];
  const baseVal = gemDef ? gemDef.baseValue : 65;
  const assayRank = state.guildResearch.assay || 0;
  const mult = 1 + assayRank * 0.35;

  const qtyToSell = sellAll ? count : 1;
  const payout = Math.round(baseVal * qtyToSell * mult);

  state.guildVault.gems[gemId] -= qtyToSell;
  state.guildVault.gold += payout;

  if (state === gameState) {
    playSound('gold');
    actionCallbacks.log(`Sold ${qtyToSell}x ${gemDef ? gemDef.name : gemId} at Assay Counter for +${payout}g.`, 'gold');
    saveGame();
    actionCallbacks.updateUI();
  }
  return payout;
}

// ============================================================================
// SUBTERRANEAN ASTRAL SHRINES & TACTICAL RUNIC TRAPS
// ============================================================================

export function detectNearbyTraps(floor, state = gameState) {
  if (!floor || !floor.tiles || !state || !state.hero) return 0;
  const h = state.hero;
  const fw = floor.width || (floor.tiles[0] ? floor.tiles[0].length : DEFAULT_MAP_W);
  const fh = floor.height || floor.tiles.length || DEFAULT_MAP_H;
  const vision = h.visionRadius || 5;
  const spotScore = (h.computedDex || 10) * 2 + vision * 6;
  const threshold = 26 + (floor.depth || 1) * 3;
  const isScoutClass = h.classId === 'thief' || h.classId === 'ranger' || h.classId === 'scout';
  let spottedCount = 0;

  const minY = Math.max(0, Math.floor(h.y - vision - 1));
  const maxY = Math.min(fh - 1, Math.ceil(h.y + vision + 1));
  const minX = Math.max(0, Math.floor(h.x - vision - 1));
  const maxX = Math.min(fw - 1, Math.ceil(h.x + vision + 1));

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      if (floor.tiles[y][x] !== TILE_TRAP_HIDDEN) continue;
      const dist = Math.hypot(x - h.x, y - h.y);
      if (dist > vision + 0.35) continue;

      if ((isScoutClass && dist <= 2.5) || spotScore >= threshold) {
        floor.tiles[y][x] = TILE_TRAP_VISIBLE;
        spottedCount += 1;
        if (state === gameState) {
          const tMeta = (floor.traps && floor.traps[`${x},${y}`]) || { type: 'spike' };
          const tDef = TRAP_CATALOG[tMeta.type] || TRAP_CATALOG.spike;
          actionCallbacks.floatingText(x, y, '⚠ TRAP SPOTTED!', '#fbbf24');
          actionCallbacks.log(`Keen senses revealed a ${tDef.name} at (${x}, ${y})!`, 'gold');
        }
      }
    }
  }

  // Detect and reveal hidden secret doors within perception radius
  if (Array.isArray(floor.objects)) {
    for (let oi = 0; oi < floor.objects.length; oi++) {
      const obj = floor.objects[oi];
      if (
        obj &&
        obj.objectType === 'door' &&
        obj.runtimeState &&
        obj.runtimeState.discovery === 'unknown'
      ) {
        const dist = Math.hypot(obj.x - h.x, obj.y - h.y);
        if (dist <= vision + 0.35 && ((isScoutClass && dist <= 2.5) || spotScore >= threshold)) {
          obj.runtimeState.discovery = 'revealed';
          obj.revision = (obj.revision || 1) + 1;
          spottedCount += 1;
          if (state === gameState) {
            playSound('gold');
            actionCallbacks.floatingText(obj.x, obj.y, 'Secret Passage!', '#38bdf8');
            actionCallbacks.log(`Keen senses revealed a secret stone passage at (${obj.x}, ${obj.y})!`, 'gold');
          }
        }
      }
    }
  }
  return spottedCount;
}

export function activateAstralShrine(x, y, state = gameState) {
  const floor = ensureDungeonFloorHydrated(state.dungeon, state.dungeon.currentFloor);
  if (!floor || floor.tiles[y][x] !== TILE_SHRINE) {
    return { ok: false, reason: 'not_shrine' };
  }

  const h = state.hero;
  const sMeta = (floor.shrines && floor.shrines[`${x},${y}`]) || { type: 'sanctuary' };
  const sDef = SHRINE_CATALOG[sMeta.type] || SHRINE_CATALOG.sanctuary;

  floor.tiles[y][x] = TILE_SHRINE_USED;
  h.x = x;
  h.y = y;

  if (sDef.id === 'sanctuary') {
    const hpGain = Math.round(h.maxHp * 0.50);
    const mpGain = Math.round(h.maxMp * 0.50);
    h.hp = Math.min(h.maxHp, h.hp + hpGain);
    h.mp = Math.min(h.maxMp, h.mp + mpGain);
    h.statuses = (h.statuses || []).filter(s => !!s.isBuff);
    if (state === gameState) {
      playSound('lvl');
      actionCallbacks.floatingText(x, y, `+${hpGain} HP / +${mpGain} MP`, sDef.color);
      actionCallbacks.log(`✨ Touched ${sDef.name}: Restored +${hpGain} HP, +${mpGain} MP & cleansed afflictions!`, 'good');
    }
  } else {
    applyStatusEffect(h, sDef.statusId, sDef.duration);
    recomputeHeroDerivedStats(false, state);
    if (state === gameState) {
      playSound('lvl');
      actionCallbacks.floatingText(x, y, `${sDef.statusName.toUpperCase()}!`, sDef.color);
      actionCallbacks.log(`✨ Touched ${sDef.name}: ${sDef.desc}`, 'good');
    }
  }

  const codex = ensureCodexState(state);
  if (!isPracticeSession(state)) codex.totalShrinesActivated = (codex.totalShrinesActivated || 0) + 1;

  detectNearbyTraps(floor, state);
  if (!isPracticeSession(state)) emitEngineEvent(ENGINE_EVENTS.SHRINE_ACTIVATED, {
    shrineType: sDef.id,
    floorDepth: floor.depth,
    dungeonId: state.activeDungeonId
  }, state);
  return { ok: true, shrineType: sDef.id };
}

export function resolveTrapInteraction(x, y, state = gameState) {
  const floor = ensureDungeonFloorHydrated(state.dungeon, state.dungeon.currentFloor);
  if (!floor) return { ok: false, reason: 'no_floor' };
  const tile = floor.tiles[y][x];
  if (tile !== TILE_TRAP_HIDDEN && tile !== TILE_TRAP_VISIBLE) {
    return { ok: false, reason: 'not_trap' };
  }

  const h = state.hero;
  const tMeta = (floor.traps && floor.traps[`${x},${y}`]) || { type: 'spike' };
  const tDef = TRAP_CATALOG[tMeta.type] || TRAP_CATALOG.spike;

  floor.tiles[y][x] = TILE_TRAP_DISARMED;
  h.x = x;
  h.y = y;

  const canDisarm = tile === TILE_TRAP_VISIBLE && (h.classId === 'thief' || h.classId === 'ranger' || h.classId === 'scout');
  if (canDisarm) {
    const inPracticeD = isPracticeSession(state) || Boolean(tMeta && tMeta.isPractice);
    const xpGain = inPracticeD ? 0 : (15 + (floor.depth || 1) * 5);
    if (!inPracticeD && xpGain > 0) {
      processHeroFieldActivity(h, { actionType: FIELD_ACTIVITY_TYPES.TRAP_DISARM, targetDifficulty: Math.max(1, floor.depth || 1) });
      emitEngineEvent(ENGINE_EVENTS.TRAP_RESOLVED, { disarmed: true, triggered: false, trapType: tDef.id, x: x, y: y, floorDepth: floor.depth, dungeonId: state.activeDungeonId }, state);
    }
    if (inPracticeD) {
      if (state === gameState) { actionCallbacks.floatingText(x, y, 'PRACTICE DISARMED', '#34d399'); actionCallbacks.log('Disarmed practice trap (0 XP).', 'good'); }
      return { ok: true, disarmed: true, triggered: false, dmg: 0, trapType: tDef.id, fatal: false };
    }
    gainExperience(xpGain, state);
    if (state === gameState) {
      playSound('gold');
      actionCallbacks.floatingText(x, y, `DISARMED (+${xpGain} XP)`, '#34d399');
      actionCallbacks.log(`Disarmed ${tDef.name} safely (+${xpGain} XP)!`, 'good');
    }
    detectNearbyTraps(floor, state);
    return { ok: true, disarmed: true, triggered: false, dmg: 0, trapType: tDef.id, fatal: false };
  }

  if (isPracticeSession(state) || Boolean(tMeta && tMeta.isPractice)) {
    if (state === gameState) { actionCallbacks.floatingText(x, y, 'PRACTICE TRAP (0 DMG)', tDef.color); actionCallbacks.log('Triggered practice trap (0 damage).', 'info'); }
    return { ok: true, disarmed: false, triggered: true, dmg: 0, statusId: null, trapType: tDef.id, fatal: false };
  }
  const rawDmg = tDef.baseDmg + (floor.depth || 1) * tDef.depthScale;
  emitEngineEvent(ENGINE_EVENTS.TRAP_RESOLVED, { disarmed: false, triggered: true, trapType: tDef.id, x: x, y: y, floorDepth: floor.depth, dungeonId: state.activeDungeonId }, state);
  const dmg = Math.max(3, rawDmg - Math.floor((h.def || 0) * 0.4));
  h.hp -= dmg;
  applyStatusEffect(h, tDef.statusId, tDef.statusDuration);

  if (state === gameState) {
    playSound('hit');
    actionCallbacks.floatingText(x, y, `TRAP! -${dmg}`, tDef.color);
    actionCallbacks.log(`Triggered ${tDef.name} for ${dmg} damage and ${tDef.statusId.toUpperCase()}!`, 'bad');
  }

  detectNearbyTraps(floor, state);
  return {
    ok: true,
    disarmed: false,
    triggered: true,
    dmg,
    statusId: tDef.statusId,
    trapType: tDef.id,
    fatal: h.hp <= 0,
    killerName: tDef.name
  };
}

// ============================================================================
// CONSUMABLES, EXTRACTION, DEFEAT SALVAGE, SHOP & RESEARCH
// ============================================================================

export function useHealingTonic(state = gameState) {
  if (isPracticeSession(state)) {
    const ph = state.hero;
    if (ph) { ph.hp = ph.maxHp; ph.mp = ph.maxMp; ph.statuses = []; }
    if (state === gameState && ph) { actionCallbacks.floatingText(ph.x, ph.y, 'PRACTICE RESTORE', '#34d399'); actionCallbacks.log('Practice Hall: Restored HP/MP without spending a Healing Tonic.', 'info'); }
    return true;
  }
  if (state.inGuild) {
    if (state === gameState) actionCallbacks.log('Use the Sanctuary Hearth to rest for free while in the Guild.', 'info');
    return false;
  }
  const h = state.hero;
  if (getHeroConsumableCount(h, 'potions') <= 0) {
    if (state === gameState) actionCallbacks.log('No Healing Tonics remaining!', 'bad');
    return false;
  }
  const hasNegativeAffliction = (h.statuses || []).some(s => !s.isBuff);
  if (h.hp >= h.maxHp && !hasNegativeAffliction) {
    if (state === gameState) actionCallbacks.log('You are already at full health.', 'info');
    return false;
  }

  const spendTonic = consumeHeroConsumable(h, 'potions', 1); if (!spendTonic.ok) return false;
  const heal = Math.round(h.maxHp * 0.45);
  h.hp = Math.min(h.maxHp, h.hp + heal);
  h.statuses = (h.statuses || []).filter(s => s.id !== 'bleed' && s.id !== 'poison');

  if (state === gameState) {
    playSound('lvl');
    actionCallbacks.floatingText(h.x, h.y, `+${heal} HP`, '#34d399');
    actionCallbacks.log(`Quaffed Healing Tonic (+${heal} HP, toxins purged).`, 'good');
    actionCallbacks.onTurnEnd();
  }
  return true;
}

function recordDungeonDepthInCodex(state) {
  if (!state || !state.dungeon) return;
  const codex = ensureCodexState(state);
  const dId = state.activeDungeonId || state.dungeon.id;
  const curFl = state.dungeon.currentFloor || 1;
  const cfg = state.dungeon.config || {};
  if (!codex.deepestFloorByDungeon[dId]) {
    codex.deepestFloorByDungeon[dId] = {
      name: state.dungeon.name,
      deepestFloor: curFl,
      maxDepth: cfg.maxDepth || 999
    };
  } else {
    const entry = codex.deepestFloorByDungeon[dId];
    entry.name = state.dungeon.name;
    entry.deepestFloor = Math.max(entry.deepestFloor || 1, curFl);
    entry.maxDepth = cfg.maxDepth || 999;
  }
}

function isPersistentCarriedPackItem(item) {
  if (!item || typeof item !== 'object') return false;
  if (isConsumablePackItem(item)) return true;
  if (item.preserveOnExtract === true || item.isKey === true || item.itemType === 'key') return true;
  if (item.id && String(item.id).toLowerCase().indexOf('key') !== -1) return true;
  return false;
}

export function extractToGuild(method = 'Floor 1 Ascending Stairs (<)', state = gameState) {
  const isUnifiedInProcess = Boolean(state.wargameSession && state.wargameSession.active && state.wargameSession.inProcess);
  const h = state.hero;
  const assayRank = state.guildResearch.assay || 0;
  const mult = 1 + assayRank * 0.35;

  const codex = ensureCodexState(state);
  codex.totalExtractions = (codex.totalExtractions || 0) + 1;
  recordDungeonDepthInCodex(state);

  if (!state.guildVault.gems) {
    state.guildVault.gems = { ruby: 0, emerald: 0, sapphire: 0, topaz: 0, void_diamond: 0 };
  }

  let goldEarned = 0;
  let oresBanked = 0;
  let gemsBanked = 0;
  const allBagGearSnapshot = (h.expeditionGear || []).map(function(gear) { return normalizeEquipmentSockets(JSON.parse(JSON.stringify(gear))); });
  const unsecuredGearSnapshot = allBagGearSnapshot.filter(function(gear) { return !isItemSecured(gear); });
  const gearBanked = isUnifiedInProcess ? unsecuredGearSnapshot.length : allBagGearSnapshot.length;
  const carriedPackSnapshot = [];

  for (const item of h.expeditionPack) {
    if (MINERAL_IDS.includes(item.id)) {
      if (!isUnifiedInProcess) state.guildVault[item.id] = (state.guildVault[item.id] || 0) + item.qty;
      oresBanked += item.qty;
    } else if (GEM_IDS.includes(item.id)) {
      if (!isUnifiedInProcess) state.guildVault.gems[item.id] = (state.guildVault.gems[item.id] || 0) + item.qty;
      gemsBanked += item.qty;
    } else {
      if (isPersistentCarriedPackItem(item)) { const clonedCarry = JSON.parse(JSON.stringify(item)); if (!isUnifiedInProcess) clonedCarry.isSecured = true; carriedPackSnapshot.push(clonedCarry); } else { goldEarned += Math.round((item.val || 0) * (item.qty || item.quantity || 1) * mult); }
    }
  }

  const extractedGearSnapshot = unsecuredGearSnapshot;
  for (const gear of h.expeditionGear) {
    if (!isUnifiedInProcess) { const bankedG = normalizeEquipmentSockets(gear); if (bankedG) bankedG.isSecured = true; state.guildVault.armory.push(bankedG); }
  }

  if (!isUnifiedInProcess) {
    state.guildVault.gold += goldEarned;
    if (h.equipment && typeof h.equipment === 'object') {
      const sEqKeys = ['weapon', 'armor', 'helm', 'boots', 'accessory', 'pickaxe'];
      for (let sei = 0; sei < sEqKeys.length; sei++) {
        if (h.equipment[sEqKeys[sei]] && h.equipment[sEqKeys[sei]].isSecured === false) h.equipment[sEqKeys[sei]].isSecured = true;
      }
    }
  }
  const claimedBounties = isUnifiedInProcess ? [] : payoutCompletedBounties(state);

  h.expeditionPack = isUnifiedInProcess ? [] : carriedPackSnapshot; if (!isUnifiedInProcess) consolidateHeroConsumableStacks(h); else syncHeroConsumablesMirror(h);
  h.expeditionGear = [];
  h.statuses = [];
  h.usedDivineIntervention = false;
  recomputeHeroDerivedStats(true, state);
  state.inGuild = true;

  if (state === gameState && !isUnifiedInProcess) {
    saveGame();
    actionCallbacks.updateUI();
    const details = [
      `Extraction Method: ${method}`,
      `Minerals Banked to Vault: ${oresBanked} ores`,
      `Astral Gems Banked to Vault: ${gemsBanked} gems`,
      `Equipment Secured to Armory: ${gearBanked} items`,
      `Relics Appraised to Gold: +${goldEarned}g`
    ];
    if (claimedBounties.length > 0) {
      details.push(`Bounties Claimed: ${claimedBounties.join(' • ')}`);
    }
    details.push(`Total Vault Gold: ${state.guildVault.gold}g`);

    actionCallbacks.outcomeModal(
      (state.wargameSession && state.wargameSession.active) ? 'Returned to the Surface!' : 'Safe Extraction Complete!',
      (state.wargameSession && state.wargameSession.active) ? `You surfaced at the dungeon entrance via ${method}. Your gathered minerals, Astral Gems, and equipment are packed with your party—return to the Overworld to march to your chosen city.` : `You returned to the Grand Guild via ${method}. All gathered minerals, uncut Astral Gems, equipment, and completed Notice Board rewards have been secured.`,
      details
    );
  }

  emitEngineEvent(ENGINE_EVENTS.EXTRACTED, {
    method,
    oresBanked,
    gemsBanked,
    gearBanked,
    goldEarned,
    claimedBounties
  }, state);

  let returnEnvelope = null;
  if (state.wargameSession && state.wargameSession.active) {
    const returnData = {
      outcome: 'extracted',
      method: method,
      sessionId: state.wargameSession.sessionId || null,
      playerId: state.wargameSession.playerId || state.playerId || null,
      partyUnitId: state.wargameSession.partyUnitId,
      heroId: state.wargameSession.heroId,
      heroLevel: h.level || 1,
      heroXp: h.xp || 0,
      heroMaxXp: h.maxXp || 60,
      heroBonusStats: h.bonusStats ? Object.assign({ str: 0, dex: 0, int: 0, vit: 0, spi: 0 }, h.bonusStats) : { str: 0, dex: 0, int: 0, vit: 0, spi: 0 },
      heroKnowledge: h.knowledge ? Object.assign({}, h.knowledge) : null,
      heroDevelopment: h.development ? JSON.parse(JSON.stringify(h.development)) : null,
      heroStatPoints: h.statPoints || 0,
      heroTalentPoints: h.talentPoints || 0,
      heroTalentsAllocated: h.talentsAllocated ? Object.assign({}, h.talentsAllocated) : {},
      dungeonId: state.activeDungeonId,
      dungeonPoiId: state.wargameSession.dungeonPoiId,
      lootSummary: {
        gold: goldEarned,
        ore: oresBanked,
        gems: gemsBanked,
        gearCount: gearBanked,
        salvagedGold: 0
      },
      extractedGear: extractedGearSnapshot,
      heroBagGear: isUnifiedInProcess ? allBagGearSnapshot : null,
      heroCarriedPack: isUnifiedInProcess ? carriedPackSnapshot : null,
      heroEquipment: h.equipment ? JSON.parse(JSON.stringify(h.equipment)) : null,
      heroAbilityGrants: h.abilityGrants ? JSON.parse(JSON.stringify(h.abilityGrants)) : null,
      heroQuickSlots: h.quickSlots ? JSON.parse(JSON.stringify(h.quickSlots)) : null,
      heroQuickSlotsCustomized: Boolean(h._quickSlotsCustomized),
      heroQuickSlotsInitialized: h._quickSlotsInitialized ? Object.assign({}, h._quickSlotsInitialized) : null,
      heroAbilityCooldowns: h.abilityCooldowns ? Object.assign({}, h.abilityCooldowns) : {},
      heroAbilityCooldownUntilSimMs: h.abilityCooldownUntilSimMs ? Object.assign({}, h.abilityCooldownUntilSimMs) : {}
    };
    if (state.wargameSession.inProcess) {
      returnEnvelope = returnData;
      if (state === gameState && typeof actionCallbacks.onDungeonReturn === 'function') {
        actionCallbacks.onDungeonReturn(returnData);
      }
    } else {
      returnEnvelope = writeDungeonReturnHandoff(returnData);
    }
  }

  return { oresBanked, gemsBanked, gearBanked, goldEarned, claimedBounties, returnEnvelope };
}

export function useRecallScroll(state = gameState) {
  if (isPracticeSession(state)) {
    if (state === gameState) actionCallbacks.log('Recall Scrolls are disabled in the Guild Practice Hall (no scroll consumed). Use the Exit Gate (<) or Exit Practice Hall.', 'info');
    return false;
  }
  if (state.inGuild) return false;
  const h = state.hero;
  if (getHeroConsumableCount(h, 'recalls') <= 0) {
    if (state === gameState) {
      actionCallbacks.floatingText(h.x, h.y, 'No Recall Scrolls!', '#f87171');
      actionCallbacks.log('No Recall Scrolls remaining! Retreat to Floor 1 Ascending Stairs (<) to extract.', 'bad');
    }
    return false;
  }

  const spendRecall = consumeHeroConsumable(h, 'recalls', 1); if (!spendRecall.ok) return false;
  if (state === gameState) playSound('spell');
  extractToGuild('Astral Recall Scroll', state);
  return true;
}

// Unified validated carried-item consumption path (AE-01).
// Invoked by BOTH the Use Item picker and Quick Slots [1-4]; zero duplicate inventory manipulation.
export function useCarriedItem(itemId, state = gameState) {
  if (!state || !state.hero) {
    return { ok: false, reason: 'invalid_state', itemId: itemId || null, consumed: 0 };
  }
  if (state.inGuild) {
    if (state === gameState) actionCallbacks.log('Usable expedition items can only be activated inside a dungeon.', 'info');
    return { ok: false, reason: 'invalid_context', itemId: itemId || null, consumed: 0 };
  }
  const def = resolveConsumableDefinition(itemId);
  if (!def || !def.usable) {
    return { ok: false, reason: 'invalid_item', itemId: itemId || null, consumed: 0 };
  }
  const h = state.hero;
  const inPractice = Boolean(isPracticeSession(state));
  const beforeQty = getHeroConsumableCount(h, def.id);

  if (def.id === 'healing_tonic') {
    if (!inPractice && beforeQty <= 0) {
      if (state === gameState) actionCallbacks.log('No Healing Tonics remaining!', 'bad');
      return { ok: false, reason: 'depleted', itemId: def.id, consumed: 0, remaining: 0 };
    }
    if (!inPractice) {
      const hasNeg = (h.statuses || []).some(function(s) { return s && !s.isBuff; });
      if (h.hp >= h.maxHp && !hasNeg) {
        if (state === gameState) actionCallbacks.log('You are already at full health.', 'info');
        return { ok: false, reason: 'full_health', itemId: def.id, consumed: 0, remaining: beforeQty };
      }
    }
    const ok = useHealingTonic(state);
    const afterQty = getHeroConsumableCount(h, def.id);
    return {
      ok: Boolean(ok),
      reason: ok ? null : 'rejected',
      itemId: def.id,
      consumed: ok ? Math.max(0, beforeQty - afterQty) : 0,
      remaining: afterQty
    };
  }

  if (def.id === 'recall_scroll') {
    if (inPractice) {
      if (state === gameState) actionCallbacks.log('Recall Scrolls are disabled in the Guild Practice Hall (no scroll consumed). Use the Exit Gate (<) or Exit Practice Hall.', 'info');
      return { ok: false, reason: 'disabled_in_practice', itemId: def.id, consumed: 0, remaining: beforeQty };
    }
    if (beforeQty <= 0) {
      if (state === gameState) {
        actionCallbacks.floatingText(h.x, h.y, 'No Recall Scrolls!', '#f87171');
        actionCallbacks.log('No Recall Scrolls remaining! Retreat to Floor 1 Ascending Stairs (<) to extract.', 'bad');
      }
      return { ok: false, reason: 'depleted', itemId: def.id, consumed: 0, remaining: 0 };
    }
    const ok = useRecallScroll(state);
    const afterQty = getHeroConsumableCount(h, def.id);
    return {
      ok: Boolean(ok),
      reason: ok ? null : 'rejected',
      itemId: def.id,
      consumed: ok ? Math.max(0, beforeQty - afterQty) : 0,
      remaining: afterQty
    };
  }

  return { ok: false, reason: 'unsupported_item', itemId: def.id, consumed: 0, remaining: beforeQty };
}

export function handleHeroDefeat(killerName = 'Abyssal Guardian', state = gameState) {
  if (isPracticeSession(state)) {
    const ph = state.hero;
    if (ph) {
      ph.hp = ph.maxHp;
      ph.mp = ph.maxMp;
      ph.statuses = [];
      if (state === gameState) {
        actionCallbacks.floatingText(ph.x, ph.y, 'PRACTICE RESET', '#34d399');
        actionCallbacks.log('Practice Hall safety ward prevented defeat and restored full HP/MP.', 'info');
      }
    }
    return;
  }
  const h = state.hero;
  const vRank = state.guildResearch.vanguard || 0;
  const isUnifiedInProcess = Boolean(state.wargameSession && state.wargameSession.active && state.wargameSession.inProcess);
  const recoveryPct = vRank * 0.20;

  const codex = ensureCodexState(state);
  codex.totalDefeats = (codex.totalDefeats || 0) + 1;
  recordDungeonDepthInCodex(state);

  // AR-02.2: Security-based defeat handling applies to BOTH carried and equipped gear.
  // Unsecured items (isSecured === false) are forfeited & tallied ONCE for Vanguard salvage;
  // secured items (including unequipped secured helmets) survive defeat untouched.
  const retainedSecuredGear = [];
  const lostDungeonGear = [];
  (h.expeditionGear || []).forEach(function(g) {
    if (g && isItemSecured(g)) {
      retainedSecuredGear.push(normalizeEquipmentSockets(JSON.parse(JSON.stringify(g))));
    } else if (g) {
      lostDungeonGear.push(g);
    }
  });
  if (h.equipment && typeof h.equipment === 'object') {
    const defeatEqSlots = ['weapon', 'armor', 'helm', 'boots', 'accessory', 'pickaxe'];
    for (let ei = 0; ei < defeatEqSlots.length; ei++) {
      const sl = defeatEqSlots[ei];
      const eqIt = h.equipment[sl];
      if (eqIt && !isItemSecured(eqIt)) {
        lostDungeonGear.push(eqIt);
        h.equipment[sl] = null;
      }
    }
  }
  const retainedCarriedPack = [];
  const lostPackItems = [];
  (h.expeditionPack || []).forEach(function(i) {
    if (i && i.isSecured === true) {
      retainedCarriedPack.push(JSON.parse(JSON.stringify(i)));
    } else if (i) {
      lostPackItems.push(i);
    }
  });
  let packValue = 0;
  lostPackItems.forEach(function(i) { packValue += (i.val || 0) * (i.qty || i.quantity || 1); });
  lostDungeonGear.forEach(function(g) { packValue += (g.value || 20); });
  // (packValue tallied above separating surface-owned gear from unbanked dungeon loot)
  // (lostDungeonGear tallied above)

  const salvagedGold = Math.round(packValue * recoveryPct);
  const lostGearCount = lostDungeonGear.length;
  const lostOreCount = lostPackItems.reduce(function(s, i) { return s + (i.qty || i.quantity || 1); }, 0);

  if (!isUnifiedInProcess) {
    state.guildVault.gold += salvagedGold;
    if (retainedSecuredGear.length > 0 && state.guildVault && Array.isArray(state.guildVault.armory)) {
      retainedSecuredGear.forEach(function(sg) { state.guildVault.armory.push(sg); });
    }
  }
  h.expeditionPack = isUnifiedInProcess ? [] : retainedCarriedPack; syncHeroConsumablesMirror(h);
  h.expeditionGear = [];
  h.statuses = [];
  h.usedDivineIntervention = false;
  recomputeHeroDerivedStats(true, state);
  state.inGuild = true;

  if (state === gameState && !isUnifiedInProcess) {
    playSound('hit');
    actionCallbacks.log(`Defeated by ${killerName}! Rescued by Guild Scouts. Vanguard Pact salvaged +${salvagedGold}g.`, 'bad');
    saveGame();
    actionCallbacks.updateUI();
    actionCallbacks.outcomeModal(
      'Expedition Defeat — Rescued by Guild Scouts',
      `You fell to ${killerName} on Floor ${state.dungeon.currentFloor} of ${state.dungeon.name}. Oakhaven scouts recovered you to the surface. Your character level, equipped loadout, and Guild Vault remain intact!`,
      [
        `Defeated By: ${killerName} (Floor ${state.dungeon.currentFloor})`,
        `Unbanked Pack Items Lost: ${lostOreCount}`,
        `Unbanked Equipment Lost: ${lostGearCount}`,
        `Vanguard Pact Salvage (${vRank * 20}%): +${salvagedGold}g`,
        `Persistent Dungeon: ${state.dungeon.name} (${state.dungeon.seedCode})`
      ]
    );
  }

  emitEngineEvent(ENGINE_EVENTS.HERO_DEFEATED, {
    killerName,
    floorDepth: state.dungeon.currentFloor,
    dungeonId: state.activeDungeonId,
    salvagedGold,
    lostOreCount,
    lostGearCount
  }, state);

  let returnEnvelope = null;
  if (state.wargameSession && state.wargameSession.active) {
    const returnData = {
      outcome: 'defeated',
      method: 'Guild Scout Rescue',
      sessionId: state.wargameSession.sessionId || null,
      playerId: state.wargameSession.playerId || state.playerId || null,
      partyUnitId: state.wargameSession.partyUnitId,
      heroId: state.wargameSession.heroId,
      heroLevel: h.level || 1,
      heroXp: h.xp || 0,
      heroMaxXp: h.maxXp || 60,
      heroBonusStats: h.bonusStats ? Object.assign({ str: 0, dex: 0, int: 0, vit: 0, spi: 0 }, h.bonusStats) : { str: 0, dex: 0, int: 0, vit: 0, spi: 0 },
      heroKnowledge: h.knowledge ? Object.assign({}, h.knowledge) : null,
      heroDevelopment: h.development ? JSON.parse(JSON.stringify(h.development)) : null,
      heroStatPoints: h.statPoints || 0,
      heroTalentPoints: h.talentPoints || 0,
      heroTalentsAllocated: h.talentsAllocated ? Object.assign({}, h.talentsAllocated) : {},
      dungeonId: state.activeDungeonId,
      dungeonPoiId: state.wargameSession.dungeonPoiId,
      killerName: killerName,
      floorDepth: state.dungeon ? state.dungeon.currentFloor : 1,
      lootSummary: {
        gold: 0,
        ore: 0,
        gems: 0,
        gearCount: 0,
        salvagedGold: salvagedGold
      },
      extractedGear: [],
      heroBagGear: isUnifiedInProcess ? retainedSecuredGear : null,
      heroCarriedPack: isUnifiedInProcess ? retainedCarriedPack : null,
      heroEquipment: h.equipment ? JSON.parse(JSON.stringify(h.equipment)) : null,
      heroAbilityGrants: h.abilityGrants ? JSON.parse(JSON.stringify(h.abilityGrants)) : null,
      heroQuickSlots: h.quickSlots ? JSON.parse(JSON.stringify(h.quickSlots)) : null,
      heroQuickSlotsCustomized: Boolean(h._quickSlotsCustomized),
      heroQuickSlotsInitialized: h._quickSlotsInitialized ? Object.assign({}, h._quickSlotsInitialized) : null,
      heroAbilityCooldowns: h.abilityCooldowns ? Object.assign({}, h.abilityCooldowns) : {},
      heroAbilityCooldownUntilSimMs: h.abilityCooldownUntilSimMs ? Object.assign({}, h.abilityCooldownUntilSimMs) : {}
    };
    if (state.wargameSession.inProcess) {
      returnEnvelope = returnData;
      if (state === gameState && typeof actionCallbacks.onDungeonReturn === 'function') {
        actionCallbacks.onDungeonReturn(returnData);
      }
    } else {
      returnEnvelope = writeDungeonReturnHandoff(returnData);
    }
  }

  return { salvagedGold, lostOreCount, lostGearCount, returnEnvelope };
}

export function applyWargameEntryHandoff(handoff, state = gameState) {
  if (!handoff || !state) return false;
  // HR-12: Fail-closed dungeon eligibility check before mutating dungeon state
  if (handoff.hero && !isHeroDungeonEligible(handoff.hero)) {
    return false;
  }
  if (!handoff.hero && state.hero && !isClassDungeonEligible(state.hero.classId)) {
    return false;
  }
  const dng = handoff.dungeon || {};
  const targetDungeonId = dng.dungeonId || 'dng_starfall';
  const targetProfileId = dng.profileId || 'starfall_vaults';
  const incomingCampaignId = handoff.campaignId || 'world_prime';

  // If entering from a brand-new Wargame campaign, reset persistent dungeons/vault/codex so previous playthrough exploration never bleeds over!
  const isNewCampaign = !state.wargameSession || state.wargameSession.campaignId !== incomingCampaignId;
  if (isNewCampaign) {
    const fresh = createDefaultGameState();
    state.turn = 0;
    state.dungeons = fresh.dungeons;
    state.activeDungeonId = fresh.activeDungeonId;
    state.dungeon = fresh.dungeon;
    state.guildVault = fresh.guildVault;
    state.guildResearch = fresh.guildResearch;
    state.guildBounties = fresh.guildBounties;
    state.codex = fresh.codex;
  }

  if (state.dungeons && state.dungeons[targetDungeonId]) {
    if (isNewCampaign && handoff.seedCode) {
      const targetInst = state.dungeons[targetDungeonId];
      const freshSeed = String(handoff.seedCode) + '-' + targetProfileId.slice(0, 4).toUpperCase();
      targetInst.seedCode = freshSeed;
      targetInst.numericSeed = hashSeedString(freshSeed, 0);
      targetInst.floors = {};
      targetInst.waypoints = {};
      targetInst.currentFloor = 1;
    }
    state.inGuild = true;
    selectActiveDungeon(targetDungeonId, state);
  } else if (CURATED_DUNGEON_PROFILES[targetProfileId]) {
    const freshSeed = handoff.seedCode ? (String(handoff.seedCode) + '-' + targetProfileId.slice(0, 4).toUpperCase()) : null;
    const inst = createDungeonInstance(targetProfileId, {
      id: targetDungeonId,
      originType: 'curated',
      seedCode: freshSeed || undefined,
      worldCoords: dng.coords || { x: 0, y: 0 }
    });
    state.dungeons[targetDungeonId] = inst;
    state.inGuild = true;
    selectActiveDungeon(targetDungeonId, state);
  } else {
    syncActiveDungeonAlias(state);
  }

  state.wargameSession = {
    active: true,
    inProcess: Boolean(handoff.inProcess),
    sessionId: handoff.sessionId || null,
    playerId: handoff.playerId || state.playerId || null,
    campaignId: incomingCampaignId,
    seedCode: handoff.seedCode || 'STAR-7777',
    houseName: handoff.houseName || 'House Vanguard',
    cityId: handoff.cityId || null,
    cityName: handoff.cityName || 'Oakhaven Bastion',
    cityCoords: handoff.cityCoords || null,
    partyUnitId: handoff.partyUnitId || null,
    heroId: (handoff.hero && handoff.hero.id) || null,
    heroClassId: (handoff.hero && handoff.hero.classId) || (state.hero && state.hero.classId) || null,
    dungeonPoiId: dng.poiId || null,
    dungeonId: state.activeDungeonId,
    dungeonName: dng.name || (state.dungeon && state.dungeon.name) || 'The Starfall Vaults',
    dungeonCoords: dng.coords || null
  };

  if (state.hero) {
    if (handoff.hero && handoff.hero.id) {
      state.hero.id = handoff.hero.id;
    }
    if (handoff.hero && handoff.hero.ownerPlayerId) {
      state.hero.ownerPlayerId = handoff.hero.ownerPlayerId;
    }
    if (handoff.hero && handoff.hero.name) {
      state.hero.name = handoff.hero.name;
    }
    if (handoff.hero && typeof handoff.hero.level === 'number' && handoff.hero.level >= 1) {
      state.hero.level = handoff.hero.level;
    }
    if (handoff.hero && typeof handoff.hero.xp === 'number' && handoff.hero.xp >= 0) {
      state.hero.xp = handoff.hero.xp;
    }
    if (handoff.hero && handoff.hero.equipment && typeof handoff.hero.equipment === 'object') {
      const eqSlots = ['weapon', 'armor', 'helm', 'boots', 'accessory', 'pickaxe'];
      for (let i = 0; i < eqSlots.length; i++) {
        const sl = eqSlots[i];
        if (Object.prototype.hasOwnProperty.call(handoff.hero.equipment, sl)) {
          state.hero.equipment[sl] = handoff.hero.equipment[sl] ? normalizeEquipmentSockets(Object.assign({}, handoff.hero.equipment[sl])) : null;
        }
      }
      recomputeHeroDerivedStats(true, state);
    }
    state.inGuild = false;
    state.dungeon.currentFloor = 1;
    if (!state.dungeon.floors[1]) {
      state.dungeon.floors[1] = generateFloor(
        1,
        state.dungeon.config,
        state.dungeon.numericSeed
      );
    }
    const f1 = ensureDungeonFloorHydrated(state.dungeon, 1);
    state.hero.x = f1.upPos.x;
    state.hero.y = f1.upPos.y;
  }

  return true;
}

function __wargameBridgeSentinel() {
}

export function buyShopItem(itemId, state = gameState) {
  const shopItem = SHOP_ITEMS.find(s => s.id === itemId);
  if (!shopItem) return { ok: false, reason: 'invalid_item' };

  const qmRank = state.guildResearch.quartermaster || 0;
  if (qmRank < shopItem.reqQM) {
    if (state === gameState) actionCallbacks.log(`Requires Quartermaster Requisitions Rank ${shopItem.reqQM}.`, 'bad');
    return { ok: false, reason: 'locked_tier' };
  }

  if (state.guildVault.gold < shopItem.cost) {
    if (state === gameState) actionCallbacks.log(`Insufficient Vault Gold! Need ${shopItem.cost}g.`, 'bad');
    return { ok: false, reason: 'no_gold' };
  }

  state.guildVault.gold -= shopItem.cost;

  if (shopItem.id === 'buy_heal') {
    addHeroConsumable(state.hero, 'potions', 1, { isSecured: true });
  } else if (shopItem.id === 'buy_recall') {
    addHeroConsumable(state.hero, 'recalls', 1, { isSecured: true });
  } else if (shopItem.slot === 'pickaxe') {
    state.hero.equipment.pickaxe = {
      uid: nextItemUid('pick'),
      name: shopItem.name,
      slot: 'pickaxe',
      rarity: shopItem.rarity,
      maxDur: shopItem.maxDur,
      curDur: Math.round(shopItem.maxDur * (1 + (state.guildResearch.toolsmithing || 0) * 0.5)),
      value: Math.round(shopItem.cost * 0.6),
      affixes: [],
      maxSockets: 0,
      sockets: [],
      isSecured: true
    };
  } else if (shopItem.type === 'gear') {
    const boughtGear = {
      uid: nextItemUid('shop'),
      name: shopItem.name,
      slot: shopItem.slot,
      rarity: shopItem.rarity,
      atk: shopItem.atk || 0,
      def: shopItem.def || 0,
      str: shopItem.str || 0,
      crit: shopItem.crit || 0,
      maxHp: shopItem.maxHp || 0,
      value: Math.round(shopItem.cost * 0.6),
      affixes: [],
      maxSockets: rollSocketCountForRarity(shopItem.rarity, shopItem.slot),
      sockets: [],
      isSecured: true
    };
    state.guildVault.armory.push(boughtGear);
  }

  if (state === gameState) {
    playSound('gold');
    recomputeHeroDerivedStats(false, state);
    actionCallbacks.log(`Purchased ${shopItem.name} for ${shopItem.cost}g.`, 'good');
    saveGame();
    actionCallbacks.updateUI();
  }
  return { ok: true };
}

export function sellMineralUnit(mineralId, sellAll = false, state = gameState) {
  if (!state || !state.guildVault) return 0;
  if (!state.inGuild) {
    if (state === gameState) actionCallbacks.log('Mineral smelting and sales are only permitted in the Oakhaven Guild Bastion.', 'bad');
    return 0;
  }
  const count = state.guildVault[mineralId] || 0;
  if (count <= 0) return 0;

  const oreDef = Object.values(ORE_CATALOG).find(o => o.id === mineralId);
  const baseVal = oreDef ? oreDef.baseValue : 10;
  const assayRank = state.guildResearch.assay || 0;
  const mult = 1 + assayRank * 0.35;

  const qtyToSell = sellAll ? count : 1;
  const payout = Math.round(baseVal * qtyToSell * mult);

  state.guildVault[mineralId] -= qtyToSell;
  state.guildVault.gold += payout;

  if (state === gameState) {
    playSound('gold');
    actionCallbacks.log(`Sold ${qtyToSell}x ${oreDef ? oreDef.name : mineralId} at Assay Counter for +${payout}g.`, 'gold');
    saveGame();
    actionCallbacks.updateUI();
  }
  return payout;
}

export function sellAllOresAtAssay(state = gameState) {
  if (!state || !state.inGuild) {
    if (state === gameState) actionCallbacks.log('Assay smelting is only permitted in the Oakhaven Guild Bastion.', 'bad');
    return 0;
  }
  let totalPayout = 0;
  for (const mId of MINERAL_IDS) {
    if ((state.guildVault[mId] || 0) > 0) {
      totalPayout += sellMineralUnit(mId, true, state);
    }
  }
  if (state === gameState && totalPayout === 0) {
    actionCallbacks.log('No banked minerals in Vault to smelt/sell.', 'info');
  }
  return totalPayout;
}

export function sellArmoryItem(uid, state = gameState) {
  if (!state || !state.guildVault || !state.guildVault.armory) return 0;
  if (!state.inGuild) {
    if (state === gameState) actionCallbacks.log('Equipment liquidation is only permitted in the Oakhaven Guild Bastion.', 'bad');
    return 0;
  }
  const idx = state.guildVault.armory.findIndex(g => g.uid === uid);
  if (idx === -1) return 0;
  if (state.guildVault.armory[idx].locked) {
    if (state === gameState) actionCallbacks.log(`${state.guildVault.armory[idx].name} is locked/kept. Unlock it before selling.`, 'bad');
    return 0;
  }
  const item = state.guildVault.armory.splice(idx, 1)[0];

  // Return any socketed gems safely to Guild Vault before selling the frame
  if (Array.isArray(item.sockets) && item.sockets.length > 0) {
    if (!state.guildVault.gems) {
      state.guildVault.gems = { ruby: 0, emerald: 0, sapphire: 0, topaz: 0, void_diamond: 0 };
    }
    item.sockets.forEach(gId => {
      state.guildVault.gems[gId] = (state.guildVault.gems[gId] || 0) + 1;
    });
  }

  const assayRank = state.guildResearch.assay || 0;
  const payout = Math.round((item.value || 15) * (1 + assayRank * 0.35));
  state.guildVault.gold += payout;

  if (state === gameState) {
    playSound('gold');
    actionCallbacks.log(`Appraised & sold ${item.name} for +${payout}g.`, 'gold');
    saveGame();
    actionCallbacks.updateUI();
  }
  return payout;
}

export function toggleItemLock(uid, state = gameState) {
  if (!uid || !state) return { ok: false, reason: 'invalid_args' };

  let targetItem = null;

  // Check Armory
  if (state.guildVault && Array.isArray(state.guildVault.armory)) {
    targetItem = state.guildVault.armory.find(g => g.uid === uid);
  }

  // Check Expedition Gear
  if (!targetItem && state.hero && Array.isArray(state.hero.expeditionGear)) {
    targetItem = state.hero.expeditionGear.find(g => g.uid === uid);
  }

  // Check Equipped Slots
  if (!targetItem && state.hero && state.hero.equipment) {
    const slots = ['weapon', 'armor', 'helm', 'boots', 'accessory', 'pickaxe'];
    for (let i = 0; i < slots.length; i++) {
      const eq = state.hero.equipment[slots[i]];
      if (eq && eq.uid === uid) {
        targetItem = eq;
        break;
      }
    }
  }

  if (!targetItem) {
    return { ok: false, reason: 'item_not_found' };
  }

  targetItem.locked = !targetItem.locked;

  if (state === gameState) {
    playSound('click');
    const msg = targetItem.locked
      ? `🔒 Marked ${targetItem.name} as Kept/Locked (protected from bulk sale).`
      : `🔓 Unlocked ${targetItem.name} (eligible for bulk sale).`;
    actionCallbacks.log(msg, 'info');
    saveGame();
    actionCallbacks.updateUI();
  }

  return { ok: true, locked: targetItem.locked, item: targetItem };
}

export function autoEquipBestGear(state = gameState) {
  if (!state || !state.hero || !state.guildVault) {
    return { ok: false, reason: 'invalid_state', equippedCount: 0 };
  }

  const h = state.hero;
  if (!h.equipment) {
    h.equipment = { weapon: null, armor: null, helm: null, boots: null, accessory: null, pickaxe: null };
  }

  const armory = state.inGuild ? (state.guildVault.armory || []) : (h.expeditionGear || []);
  const slots = ['weapon', 'armor', 'helm', 'boots', 'accessory', 'pickaxe'];
  let equippedCount = 0;
  const equippedNames = [];

  for (let sIdx = 0; sIdx < slots.length; sIdx++) {
    const slot = slots[sIdx];
    const candidates = armory.filter(g => g && g.slot === slot);
    if (candidates.length === 0) continue;

    candidates.sort((a, b) => computeClassItemPreferenceScore(b, h.classId) - computeClassItemPreferenceScore(a, h.classId));
    const bestCandidate = candidates[0];
    const bestScore = computeClassItemPreferenceScore(bestCandidate, h.classId);

    const curEq = h.equipment[slot];
    const curScore = curEq ? computeClassItemPreferenceScore(curEq, h.classId) : -1;

    if (bestScore > curScore) {
      const armoryIdx = armory.indexOf(bestCandidate);
      if (armoryIdx !== -1) {
        armory.splice(armoryIdx, 1);
      }
      h.equipment[slot] = bestCandidate;
      if (curEq) {
        armory.push(curEq);
      }
      equippedCount++;
      equippedNames.push(bestCandidate.name);
    }
  }

  if (equippedCount > 0) {
    recomputeHeroDerivedStats(false, state);
    if (state === gameState) {
      playSound('lvl');
      actionCallbacks.log(`⚡ Auto-equipped ${equippedCount} upgrade(s): ${equippedNames.join(', ')}!`, 'gold');
      saveGame();
      actionCallbacks.updateUI();
    }
  } else {
    if (state === gameState) {
      actionCallbacks.log('⚡ You already have your highest-power gear equipped in all slots.', 'info');
    }
  }

  return { ok: true, equippedCount, equippedNames };
}

export function sellAllSpareGear(rarityFilter = null, state = gameState) {
  let rFilter = rarityFilter;
  let targetState = state;
  if (rarityFilter && typeof rarityFilter === 'object' && rarityFilter.guildVault) {
    targetState = rarityFilter;
    rFilter = null;
  }
  if (!targetState || !targetState.guildVault) return 0;
  if (!targetState.inGuild) {
    if (targetState === gameState) actionCallbacks.log('Equipment liquidation is only permitted in the Oakhaven Guild Bastion.', 'bad');
    return 0;
  }

  const armory = targetState.guildVault.armory || [];
  if (armory.length === 0) {
    if (targetState === gameState) actionCallbacks.log('No spare equipment in Vault Armory to sell.', 'info');
    return 0;
  }

  const itemsToSell = [];
  const itemsToKeep = [];

  for (let i = 0; i < armory.length; i++) {
    const g = armory[i];
    const matchesRarity = !rFilter || rFilter === 'all' || g.rarity === rFilter;
    if (matchesRarity && !g.locked) {
      itemsToSell.push(g);
    } else {
      itemsToKeep.push(g);
    }
  }

  if (itemsToSell.length === 0) {
    if (targetState === gameState) {
      const lockNote = armory.some(g => g.locked) ? ' (all matching items are locked)' : '';
      actionCallbacks.log(`No eligible ${rFilter ? rFilter + ' ' : ''}spare gear to sell${lockNote}.`, 'info');
    }
    return 0;
  }

  const assayRank = targetState.guildResearch.assay || 0;
  const mult = 1 + assayRank * 0.35;
  let total = 0;
  if (!targetState.guildVault.gems) {
    targetState.guildVault.gems = { ruby: 0, emerald: 0, sapphire: 0, topaz: 0, void_diamond: 0 };
  }

  itemsToSell.forEach(g => {
    if (Array.isArray(g.sockets)) {
      g.sockets.forEach(gId => {
        targetState.guildVault.gems[gId] = (targetState.guildVault.gems[gId] || 0) + 1;
      });
    }
    total += Math.round((g.value || 15) * mult);
  });

  targetState.guildVault.armory = itemsToKeep;
  targetState.guildVault.gold += total;

  if (targetState === gameState) {
    playSound('gold');
    const label = rFilter ? `${rFilter.toUpperCase()}` : 'spare';
    actionCallbacks.log(`Sold ${itemsToSell.length} ${label} armory items with Assay bonus for +${total}g!`, 'gold');
    saveGame();
    actionCallbacks.updateUI();
  }
  return total;
}

export function purchaseResearchRank(projId, state = gameState) {
  const proj = RESEARCH_PROJECTS[projId];
  if (!proj) return { ok: false, reason: 'invalid_project' };

  const curRank = state.guildResearch[projId] || 0;
  if (curRank >= proj.levels.length - 1) return { ok: false, reason: 'max_rank' };

  const nextSpec = proj.levels[curRank + 1];
  if (state.guildVault.gold < nextSpec.costGold) {
    if (state === gameState) actionCallbacks.log(`Need ${nextSpec.costGold} Banked Gold for ${proj.name}.`, 'bad');
    return { ok: false, reason: 'insufficient_gold' };
  }

  for (const [oreId, reqQty] of Object.entries(nextSpec.costOre)) {
    if ((state.guildVault[oreId] || 0) < reqQty) {
      if (state === gameState) actionCallbacks.log(`Need ${reqQty} ${oreId.toUpperCase()} in Vault for ${proj.name}.`, 'bad');
      return { ok: false, reason: 'insufficient_ore' };
    }
  }

  state.guildVault.gold -= nextSpec.costGold;
  for (const [oreId, reqQty] of Object.entries(nextSpec.costOre)) {
    state.guildVault[oreId] -= reqQty;
  }
  state.guildResearch[projId] = curRank + 1;

  if (state === gameState) {
    playSound('lvl');
    recomputeHeroDerivedStats(false, state);
    if (projId === 'toolsmithing' && state.hero.equipment.pickaxe) {
      state.hero.equipment.pickaxe.curDur = getPickaxeMaxDurability(state);
    }
    actionCallbacks.log(`Researched ${proj.name} Rank ${curRank + 1}! (${nextSpec.desc})`, 'good');
    saveGame();
    actionCallbacks.updateUI();
  }
  return { ok: true, newRank: curRank + 1 };
}

export function equipItem(itemUid, state = gameState) {
  if (!itemUid || !state || !state.hero) {
    return { ok: false, reason: 'invalid_args' };
  }
  const h = state.hero;
  if (!h.equipment) {
    h.equipment = { weapon: null, armor: null, helm: null, boots: null, accessory: null, pickaxe: null };
  }

  let sourceArray = null;
  let sourceIndex = -1;
  let item = null;

  if (Array.isArray(h.expeditionGear)) {
    sourceIndex = h.expeditionGear.findIndex(g => g && g.uid === itemUid);
    if (sourceIndex !== -1) {
      sourceArray = h.expeditionGear;
      item = h.expeditionGear[sourceIndex];
    }
  }

  if (!item && state.guildVault && Array.isArray(state.guildVault.armory)) {
    sourceIndex = state.guildVault.armory.findIndex(g => g && g.uid === itemUid);
    if (sourceIndex !== -1) {
      sourceArray = state.guildVault.armory;
      item = state.guildVault.armory[sourceIndex];
    }
  }

  if (!item || !item.slot) {
    return { ok: false, reason: 'item_not_found' };
  }

  const slot = item.slot;
  const prev = h.equipment[slot] || null;

  sourceArray.splice(sourceIndex, 1);
  h.equipment[slot] = item;
  if (prev) {
    sourceArray.push(prev);
  }

  recomputeHeroDerivedStats(false, state);

  if (state === gameState) {
    playSound('lvl');
    actionCallbacks.log(`Equipped ${item.name} to ${slot.toUpperCase()}${prev ? ` (swapped with ${prev.name})` : ''}.`, 'gold');
    saveGame();
    actionCallbacks.updateUI();
  }

  return { ok: true, slot, equipped: item, unequipped: prev };
}

export function unequipItem(slot, state = gameState) {
  if (!slot || !state || !state.hero || !state.hero.equipment) {
    return { ok: false, reason: 'invalid_args' };
  }

  if (slot === 'pickaxe') {
    if (state === gameState) {
      actionCallbacks.log('Pickaxe cannot be unequipped directly; equip an alternate pickaxe to replace it.', 'bad');
    }
    return { ok: false, reason: 'cannot_unequip_pickaxe' };
  }

  const item = state.hero.equipment[slot];
  if (!item) {
    return { ok: false, reason: 'slot_empty' };
  }

  if (!state.inGuild) {
    if (!state.hero.expeditionGear) state.hero.expeditionGear = [];
    if (typeof state.hero.bagCapacity === 'number' && state.hero.bagCapacity > 0 && state.hero.expeditionGear.length >= state.hero.bagCapacity) {
      if (state === gameState) {
        actionCallbacks.log('Inventory is full; cannot unequip ' + item.name + '.', 'bad');
      }
      return { ok: false, reason: 'inventory_full' };
    }
  }
  state.hero.equipment[slot] = null;

  if (!state.inGuild) {
    if (!state.hero.expeditionGear) state.hero.expeditionGear = [];
    if (!item.uid || !state.hero.expeditionGear.some(function(g) { return g && g.uid === item.uid; })) {
      state.hero.expeditionGear.push(item);
    }
  } else {
    if (!state.guildVault) state.guildVault = {};
    if (!state.guildVault.armory) state.guildVault.armory = [];
    state.guildVault.armory.push(item);
  }

  recomputeHeroDerivedStats(false, state);

  if (state === gameState) {
    playSound('click');
    actionCallbacks.log(`Unequipped ${item.name} from ${slot.toUpperCase()}.`, 'info');
    saveGame();
    actionCallbacks.updateUI();
  }

  return { ok: true, slot, unequipped: item };
}

export function dropItem(uidOrId, isGear = true, state = gameState) {
  if (!uidOrId || !state || !state.hero) {
    return { ok: false, reason: 'invalid_args' };
  }

  const h = state.hero;
  let droppedItem = null;

  if (isGear) {
    if (Array.isArray(h.expeditionGear)) {
      const idx = h.expeditionGear.findIndex(g => g && (g.uid === uidOrId || g.instanceId === uidOrId));
      if (idx !== -1) {
        droppedItem = h.expeditionGear.splice(idx, 1)[0];
      }
    }
    if (!droppedItem && state.guildVault && Array.isArray(state.guildVault.armory)) {
      const aIdx = state.guildVault.armory.findIndex(g => g && (g.uid === uidOrId || g.instanceId === uidOrId));
      if (aIdx !== -1) {
        droppedItem = state.guildVault.armory.splice(aIdx, 1)[0];
      }
    }
    if (!droppedItem) return { ok: false, reason: 'item_not_found' };
  } else {
    if (!Array.isArray(h.expeditionPack)) return { ok: false, reason: 'no_expedition_pack' };
    const idx = h.expeditionPack.findIndex(p => p && (p.id === uidOrId || p.instanceId === uidOrId || p.uid === uidOrId));
    if (idx === -1) return { ok: false, reason: 'item_not_found' };
    const orig = h.expeditionPack[idx];
    const origQty = typeof orig.quantity === 'number' ? orig.quantity : (typeof orig.qty === 'number' ? orig.qty : 1);
    if (origQty > 1) {
      droppedItem = Object.assign({}, orig, { quantity: 1, qty: 1 });
      if (typeof orig.quantity === 'number') orig.quantity -= 1;
      if (typeof orig.qty === 'number') orig.qty -= 1;
    } else {
      droppedItem = h.expeditionPack.splice(idx, 1)[0];
    }
  }

  // If inside dungeon, create a physical WorldItemPickupInstance on the floor
  if (!state.inGuild && state.dungeon) {
    const floor = ensureDungeonFloorHydrated(state.dungeon, state.dungeon.currentFloor);
    if (floor) {
      const pickup = createWorldItemPickupInstance(droppedItem, h.x, h.y);
      addWorldObject(floor, pickup);
    }
  }

  syncHeroConsumablesMirror(h); emitEngineEvent(ENGINE_EVENTS.ITEM_DROPPED, {
    item: droppedItem,
    x: h.x,
    y: h.y
  }, state);

  if (state === gameState) {
    playSound('click');
    actionCallbacks.log(`Dropped ${droppedItem.name} from inventory.`, 'info');
    saveGame();
    actionCallbacks.updateUI();
  }

  return { ok: true, dropped: droppedItem.name, item: droppedItem };
}

export function pickupGroundObjectsAt(x, y, state = gameState) {
  if (!state || state.inGuild || !state.hero) return 0;
  const floor = ensureDungeonFloorHydrated(state.dungeon, state.dungeon.currentFloor);
  if (!floor) return 0;

  const pickups = getObjectsAt(floor, x, y, o => o.objectType === 'pickup' && o.components && o.components.pickup);
  if (pickups.length === 0) return 0;

  const h = state.hero;
  if (!Array.isArray(h.expeditionPack)) h.expeditionPack = [];
  if (!Array.isArray(h.expeditionGear)) h.expeditionGear = [];

  let count = 0;
  for (let i = 0; i < pickups.length; i++) {
    const p = pickups[i];
    const it = p.components.pickup.item;
    if (!it) continue;

    // Check if item can stack with existing item in expeditionPack
    let stacked = false;
    if (it.isStackable) {
      for (let j = 0; j < h.expeditionPack.length; j++) {
        const existing = h.expeditionPack[j];
        if (canItemsStack(existing, it)) {
          mergeItemStacks(existing, it);
          if ((it.quantity || 0) <= 0) {
            stacked = true;
            break;
          }
        }
      }
    }

    if (!stacked && (it.quantity || 1) > 0) {
      if (it.slot && it.slot !== 'pickaxe') {
        h.expeditionGear.push(it);
      } else {
        h.expeditionPack.push(it);
      }
    }

    removeWorldObject(floor, p.instanceId);
    count++;

    emitEngineEvent(ENGINE_EVENTS.ITEM_PICKED_UP, {
      item: it,
      x: x,
      y: y
    }, state);

    if (state === gameState) {
      playSound('gold');
      actionCallbacks.floatingText(x, y, `+${it.name}`, '#fbbf24');
      actionCallbacks.log(`Picked up ${it.name} from the ground.`, 'gold');
    }
  }

  if (count > 0) syncHeroConsumablesMirror(h);
  if (count > 0 && state === gameState) {
    saveGame();
    actionCallbacks.updateUI();
  }

  return count;
}

// ============================================================================
// PORTAL & TRAVERSAL ENGINE (One-Way Teleportation, Waypoints & Pocket Devices)
// ============================================================================

export function traversePortal(portal, state = gameState) {
  if (!state || state.inGuild || !state.hero) return { ok: false, reason: 'not_in_dungeon' };
  const currentFloorNum = (state.dungeon && state.dungeon.currentFloor) || 1;
  const floor = ensureDungeonFloorHydrated(state.dungeon, currentFloorNum);
  if (!floor) return { ok: false, reason: 'no_floor' };

  if (!portal) return { ok: false, reason: 'no_portal' };
  const rState = portal.runtimeState || {};
  if (rState.mechanical === 'collapsed') {
    if (state === gameState) {
      actionCallbacks.floatingText(state.hero.x, state.hero.y, 'Portal Collapsed', '#8b949e');
      actionCallbacks.log('The dimensional fissure has collapsed and is inert.', 'bad');
    }
    return { ok: false, reason: 'portal_collapsed' };
  }

  const trav = (portal.components && portal.components.traversal) || {};
  const defId = portal.definitionId || '';

  // 1. Boss Extraction Gateway -> Safe surface extraction
  if (trav.portalType === 'extraction' || defId === 'portal_boss_extraction' || trav.transitionType === 'extraction') {
    extractToGuild('Astral Sanctum Gateway', state);
    return { ok: true, type: 'extraction' };
  }

  // 2. Waypoint Network Fast-Travel
  if (trav.portalType === 'waypoint' || defId === 'portal_ancient_waypoint') {
    registerDiscoveredWaypoint(currentFloorNum, portal.x, portal.y, portal, state);
    if (portal.runtimeState) {
      portal.runtimeState.discovery = 'revealed';
    }
    const wps = (state.dungeon && state.dungeon.waypoints) ? state.dungeon.waypoints : {};
    const discovered = Object.keys(wps).map(function(k) { return wps[k]; }).filter(function(w) { return w.attuned; });
    if (discovered.length > 1) {
      discovered.sort(function(a, b) { return a.depth - b.depth; });
      let curIdx = discovered.findIndex(function(w) { return w.depth === currentFloorNum; });
      let nextWp = discovered[(curIdx + 1) % discovered.length];
      if (nextWp) {
        state.dungeon.currentFloor = nextWp.depth;
        const destFloor = ensureDungeonFloorHydrated(state.dungeon, nextWp.depth);
        state.hero.x = nextWp.x;
        state.hero.y = nextWp.y;
        detectNearbyTraps(destFloor, state);
        pickupGroundObjectsAt(nextWp.x, nextWp.y, state);
        if (state === gameState) {
          playSound('spell');
          actionCallbacks.updateFOV();
          saveGame();
          actionCallbacks.updateUI();
          actionCallbacks.floatingText(state.hero.x, state.hero.y, `Waypoint: Floor ${nextWp.depth}!`, '#38bdf8');
          actionCallbacks.log(`Traversed Celestial Waypoint Network to Floor ${nextWp.depth} (${nextWp.name}).`, 'gold');
        }
        return { ok: true, destFloor: nextWp.depth, x: nextWp.x, y: nextWp.y };
      }
    }
  }

  // 3. Resolve destination coordinates for Rifts, One-Way Doors & Custom Portals
  let destFloorNum = currentFloorNum;
  let destX = null;
  let destY = null;

  if (trav.destination && typeof trav.destination === 'object') {
    if (typeof trav.destination.depth === 'number') destFloorNum = trav.destination.depth;
    if (typeof trav.destination.x === 'number') destX = trav.destination.x;
    if (typeof trav.destination.y === 'number') destY = trav.destination.y;
  }

  const destFloor = ensureDungeonFloorHydrated(state.dungeon, destFloorNum);
  if (!destFloor) return { ok: false, reason: 'dest_floor_not_found' };

  // If no explicit valid coordinate was specified or same as portal position:
  // Find a distant room or chamber on the floor to teleport to (One-Way Teleportation)
  const isInvalidCoord = destX === null || destY === null ||
    destFloor.tiles[destY][destX] === TILE_WALL ||
    (destX === portal.x && destY === portal.y && destFloorNum === currentFloorNum);

  if (isInvalidCoord) {
    const candidatePoints = [];
    if (destFloor.rooms && destFloor.rooms.length > 0) {
      for (let ri = 0; ri < destFloor.rooms.length; ri++) {
        const r = destFloor.rooms[ri];
        const rcx = r.cx !== undefined ? r.cx : (r.rx + Math.floor(r.rw / 2));
        const rcy = r.cy !== undefined ? r.cy : (r.ry + Math.floor(r.rh / 2));
        if (destFloor.tiles[rcy] && destFloor.tiles[rcy][rcx] === TILE_FLOOR) {
          if (rcx !== portal.x || rcy !== portal.y || destFloorNum !== currentFloorNum) {
            candidatePoints.push({ x: rcx, y: rcy });
          }
        }
      }
    }
    if (candidatePoints.length === 0) {
      for (let ty = 2; ty < destFloor.height - 2; ty++) {
        for (let tx = 2; tx < destFloor.width - 2; tx++) {
          if (destFloor.tiles[ty][tx] === TILE_FLOOR && (tx !== portal.x || ty !== portal.y || destFloorNum !== currentFloorNum)) {
            candidatePoints.push({ x: tx, y: ty });
          }
        }
      }
    }

    if (candidatePoints.length > 0) {
      const originX = portal.x;
      const originY = portal.y;
      candidatePoints.sort(function(a, b) {
        const distA = Math.hypot(a.x - originX, a.y - originY);
        const distB = Math.hypot(b.x - originX, b.y - originY);
        return distB - distA;
      });
      destX = candidatePoints[0].x;
      destY = candidatePoints[0].y;
    } else {
      destX = destFloor.upPos.x;
      destY = destFloor.upPos.y;
    }
  }

  // 4. Consume charge if limited charges
  if (typeof trav.charges === 'number') {
    trav.charges -= 1;
    if (trav.charges <= 0) {
      if (portal.runtimeState) {
        portal.runtimeState.mechanical = 'collapsed';
      }
      if (trav.collapseOnDeplete) {
        removeWorldObject(floor, portal.instanceId);
      }
    }
  }

  // 5. Teleport the Hero!
  state.dungeon.currentFloor = destFloorNum;
  state.hero.x = destX;
  state.hero.y = destY;

  detectNearbyTraps(destFloor, state);
  pickupGroundObjectsAt(destX, destY, state);

  emitEngineEvent(ENGINE_EVENTS.PORTAL_TRAVERSED, {
    portalType: trav.portalType || 'portal',
    fromDepth: currentFloorNum,
    targetDepth: destFloorNum,
    targetX: destX,
    targetY: destY,
    instanceId: portal.instanceId,
    remainingCharges: typeof trav.charges === 'number' ? trav.charges : null
  }, state);

  if (state === gameState) {
    playSound('spell');
    actionCallbacks.updateFOV();
    saveGame();
    actionCallbacks.updateUI();
    actionCallbacks.floatingText(destX, destY, '✨ Warped through Portal!', '#c084fc');
    actionCallbacks.log(`Stepped through ${portal.name || 'Portal'} -> Arrived at (${destX}, ${destY}) on Floor ${destFloorNum}!`, 'gold');
  }

  return { ok: true, destFloor: destFloorNum, x: destX, y: destY };
}

export function usePocketPortal(state = gameState, autoStepThrough = true) {
  if (!state || !state.hero || state.inGuild) {
    if (state === gameState) {
      actionCallbacks.floatingText(0, 0, 'Cannot use here', '#f87171');
      actionCallbacks.log('Pocket Portal can only be activated while exploring a dungeon.', 'bad');
    }
    return { ok: false, reason: 'not_in_dungeon' };
  }

  const floor = ensureDungeonFloorHydrated(state.dungeon, state.dungeon.currentFloor);
  if (!floor) return { ok: false, reason: 'no_floor' };

  // Create an active one-way Astral Rift at current position
  const rift = createPortalInstance('portal_astral_rift', state.hero.x, state.hero.y, {
    name: 'Summoned Astral Rift',
    traversal: {
      portalType: 'rift',
      transitionType: 'rift_jump',
      charges: 2,
      collapseOnDeplete: true
    }
  });
  addWorldObject(floor, rift);

  if (state === gameState) {
    playSound('spell');
    actionCallbacks.floatingText(state.hero.x, state.hero.y, '🌌 Astral Rift Opened!', '#c084fc');
    actionCallbacks.log('You activated a Pocket Astral Rift! Dimensional fold opened.', 'gold');
    actionCallbacks.updateFOV();
    actionCallbacks.updateUI();
  }

  if (autoStepThrough) {
    return traversePortal(rift, state);
  }

  return { ok: true, portal: rift };
}
