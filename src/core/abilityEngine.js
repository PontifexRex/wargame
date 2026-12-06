// Context-Independent Shared Spell, Prayer & Skill Runtime Service (MG-01A)
// Manages actor ability access grants (multi-source), cooldowns, cost/silence validation,
// damage/shield/healing scaling, and damage absorption independent of Dungeon/Strategy UI.

import {
  ABILITIES,
  ABILITY_ACCESS_SOURCES,
  getAbilityDefinition,
  getDefaultAbilityIdsForClass
} from '../data/abilities.js';
import {
  isRangedWeaponItem,
  resolveConsumableDefinition,
  getHeroConsumableCount
} from '../data/items.js';

export const QUICK_SLOT_COUNT = 4;
export const QUICK_SLOT_KINDS = {
  ABILITY: 'ability',
  ITEM: 'item'
};
const QUICK_SLOT_CONTEXTS = ['tactical_dungeon', 'overworld'];

export function normalizeQuickSlotEntry(raw) {
  if (!raw) return null;
  // Legacy string ability ID migration -> discriminated assignment object
  if (typeof raw === 'string') {
    return ABILITIES[raw] ? { kind: QUICK_SLOT_KINDS.ABILITY, id: raw } : null;
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const kind = raw.kind === QUICK_SLOT_KINDS.ITEM
      ? QUICK_SLOT_KINDS.ITEM
      : (raw.kind === QUICK_SLOT_KINDS.ABILITY ? QUICK_SLOT_KINDS.ABILITY : null);
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!kind || !id) return null;
    if (kind === QUICK_SLOT_KINDS.ABILITY) {
      return ABILITIES[id] ? { kind: QUICK_SLOT_KINDS.ABILITY, id: id } : null;
    }
    if (kind === QUICK_SLOT_KINDS.ITEM) {
      const itemDef = resolveConsumableDefinition(id);
      return (itemDef && itemDef.usable) ? { kind: QUICK_SLOT_KINDS.ITEM, id: itemDef.id } : null;
    }
  }
  return null;
}

function quickSlotEntriesEqual(a, b) {
  const na = normalizeQuickSlotEntry(a);
  const nb = normalizeQuickSlotEntry(b);
  if (!na && !nb) return true;
  if (!na || !nb) return false;
  return na.kind === nb.kind && na.id === nb.id;
}

function toStoredQuickSlotEntry(norm) {
  if (!norm) return null;
  if (norm.kind === QUICK_SLOT_KINDS.ITEM) {
    return { kind: QUICK_SLOT_KINDS.ITEM, id: norm.id };
  }
  // Store ability assignments as canonical ability ID string for 100% legacy save & test parity;
  // normalizeQuickSlotEntry() and getHeroQuickSlots() always expose discriminated { kind, id }.
  return norm.id;
}

function cloneQuickSlotArray(arr) {
  const out = [];
  for (let i = 0; i < QUICK_SLOT_COUNT; i++) {
    const norm = normalizeQuickSlotEntry(arr ? arr[i] : null);
    out.push(toStoredQuickSlotEntry(norm));
  }
  return out;
}

function normalizeQuickSlotArray(rawArr, defaultIds, allowDefaultSeed) {
  const out = [];
  if (Array.isArray(rawArr)) {
    for (let i = 0; i < QUICK_SLOT_COUNT; i++) {
      out.push(toStoredQuickSlotEntry(normalizeQuickSlotEntry(rawArr[i])));
    }
    return out;
  }
  if (!allowDefaultSeed) {
    for (let i = 0; i < QUICK_SLOT_COUNT; i++) out.push(null);
    return out;
  }
  for (let i = 0; i < QUICK_SLOT_COUNT; i++) {
    const defId = defaultIds && defaultIds[i] ? defaultIds[i] : null;
    out.push(toStoredQuickSlotEntry(normalizeQuickSlotEntry(defId)));
  }
  return out;
}

export function normalizeActorAbilityState(actor) {
  if (!actor || typeof actor !== 'object') return null;

  if (!actor.abilityGrants || typeof actor.abilityGrants !== 'object') {
    actor.abilityGrants = {};
  }
  for (let i = 0; i < ABILITY_ACCESS_SOURCES.length; i++) {
    const src = ABILITY_ACCESS_SOURCES[i];
    if (!Array.isArray(actor.abilityGrants[src])) {
      actor.abilityGrants[src] = [];
    } else {
      // Deduplicate & keep valid ability IDs only
      const seen = {};
      const clean = [];
      for (let j = 0; j < actor.abilityGrants[src].length; j++) {
        const id = actor.abilityGrants[src][j];
        if (typeof id === 'string' && ABILITIES[id] && !seen[id]) {
          seen[id] = true;
          clean.push(id);
        }
      }
      actor.abilityGrants[src] = clean;
    }
  }

  // Ensure class default abilities stay synced if classId is initialized or switched
  if (actor.classId && (actor.abilityGrants.class.length === 0 || (actor._abilityClassId && actor._abilityClassId !== actor.classId))) {
    const defaults = getDefaultAbilityIdsForClass(actor.classId);
    actor.abilityGrants.class = defaults.slice();
    actor._abilityClassId = actor.classId;
    if (defaults.length > 0) {
      actor.activeAbilityId = defaults[0];
    }
  } else if (actor.classId && !actor._abilityClassId) {
    actor._abilityClassId = actor.classId;
  }

  if (!actor.abilityCooldowns || typeof actor.abilityCooldowns !== 'object') {
    actor.abilityCooldowns = {};
  }
  if (!actor.abilityCooldownUntilSimMs || typeof actor.abilityCooldownUntilSimMs !== 'object') {
    actor.abilityCooldownUntilSimMs = {};
  }
  if (typeof actor.absorbShield !== 'number' || isNaN(actor.absorbShield) || actor.absorbShield < 0) {
    actor.absorbShield = 0;
  }
  if (actor.pendingCast !== null && actor.pendingCast !== undefined && typeof actor.pendingCast !== 'object') {
    actor.pendingCast = null;
  }
  if (actor.pendingCast === undefined) {
    actor.pendingCast = null;
  }

  const activeIds = getGrantedAbilityIds(actor, { activation: 'active' });
  if (!actor.activeAbilityId || activeIds.indexOf(actor.activeAbilityId) === -1) {
    actor.activeAbilityId = activeIds.length > 0 ? activeIds[0] : null;
  }

  // Initialize (one-time per context) or strictly preserve per-context configurable quick-access slots.
  // After initial setup, player assignments/order (including intentionally cleared null slots and
  // temporarily unavailable/ungranted abilities) are never auto-repopulated, reordered, or replaced.
  if (!actor.quickSlots || typeof actor.quickSlots !== 'object' || Array.isArray(actor.quickSlots)) {
    actor.quickSlots = {};
  }
  if (!actor._quickSlotsInitialized || typeof actor._quickSlotsInitialized !== 'object' || Array.isArray(actor._quickSlotsInitialized)) {
    actor._quickSlotsInitialized = {};
  }
  for (let cIdx = 0; cIdx < QUICK_SLOT_CONTEXTS.length; cIdx++) {
    const ctxKey = QUICK_SLOT_CONTEXTS[cIdx];
    const existing = actor.quickSlots[ctxKey];
    const alreadyInit = Boolean(actor._quickSlotsInitialized[ctxKey] || actor._quickSlotsCustomized || Array.isArray(existing));
    if (!alreadyInit) {
      const ctxDefaults = getGrantedAbilityIds(actor, { activation: 'active', context: ctxKey, excludePracticeOnly: true });
      actor.quickSlots[ctxKey] = normalizeQuickSlotArray(null, ctxDefaults, true);
      actor._quickSlotsInitialized[ctxKey] = true;
    } else {
      actor.quickSlots[ctxKey] = normalizeQuickSlotArray(Array.isArray(existing) ? existing : [], null, false);
      actor._quickSlotsInitialized[ctxKey] = true;
    }
  }

  return actor;
}

export function getHeroQuickSlots(actor, contextId) {
  if (!actor) return [];
  normalizeActorAbilityState(actor);
  const ctxKey = QUICK_SLOT_CONTEXTS.indexOf(contextId) !== -1 ? contextId : 'tactical_dungeon';
  const arr = actor.quickSlots[ctxKey] || [];
  const out = [];
  for (let i = 0; i < QUICK_SLOT_COUNT; i++) {
    const entry = normalizeQuickSlotEntry(arr[i]);
    if (!entry) {
      out.push({
        slotIndex: i,
        hotkey: String(i + 1),
        kind: null,
        id: null,
        abilityId: null,
        itemId: null,
        granted: false,
        availableInContext: false,
        quantity: 0
      });
      continue;
    }
    if (entry.kind === QUICK_SLOT_KINDS.ITEM) {
      const itemDef = resolveConsumableDefinition(entry.id);
      const ctxOk = Boolean(itemDef && Array.isArray(itemDef.contexts) && itemDef.contexts.indexOf(ctxKey) !== -1);
      const qty = itemDef ? getHeroConsumableCount(actor, itemDef.id) : 0;
      out.push({
        slotIndex: i,
        hotkey: String(i + 1),
        kind: QUICK_SLOT_KINDS.ITEM,
        id: itemDef ? itemDef.id : entry.id,
        abilityId: null,
        itemId: itemDef ? itemDef.id : entry.id,
        granted: Boolean(itemDef && itemDef.usable),
        availableInContext: ctxOk,
        quantity: qty
      });
      continue;
    }
    const id = entry.id;
    const def = id ? getAbilityDefinition(id) : null;
    const granted = Boolean(id && hasNonPracticeAbilityAccess(actor, id));
    const ctxOk = Boolean(def && Array.isArray(def.contexts) && def.contexts.indexOf(ctxKey) !== -1);
    out.push({
      slotIndex: i,
      hotkey: String(i + 1),
      kind: QUICK_SLOT_KINDS.ABILITY,
      id: id,
      abilityId: id,
      itemId: null,
      granted: granted,
      availableInContext: ctxOk,
      quantity: null
    });
  }
  return out;
}

export function assignQuickSlot(actor, contextId, slotIndex, targetOrAbilityId) {
  if (!actor) return { ok: false, reason: 'invalid_actor' };
  normalizeActorAbilityState(actor);
  const ctxKey = (contextId === undefined || contextId === null) ? 'tactical_dungeon' : contextId;
  if (QUICK_SLOT_CONTEXTS.indexOf(ctxKey) === -1) return { ok: false, reason: 'invalid_context' };
  if (typeof slotIndex !== 'number' || !isFinite(slotIndex) || Math.floor(slotIndex) !== slotIndex) {
    return { ok: false, reason: 'invalid_slot' };
  }
  const idx = slotIndex;
  if (idx < 0 || idx >= QUICK_SLOT_COUNT) return { ok: false, reason: 'invalid_slot' };

  let kind = QUICK_SLOT_KINDS.ABILITY;
  let targetId = null;
  if (typeof targetOrAbilityId === 'string') {
    kind = QUICK_SLOT_KINDS.ABILITY;
    targetId = targetOrAbilityId;
  } else if (targetOrAbilityId && typeof targetOrAbilityId === 'object' && !Array.isArray(targetOrAbilityId)) {
    kind = targetOrAbilityId.kind === QUICK_SLOT_KINDS.ITEM ? QUICK_SLOT_KINDS.ITEM : (targetOrAbilityId.kind === QUICK_SLOT_KINDS.ABILITY ? QUICK_SLOT_KINDS.ABILITY : null);
    targetId = typeof targetOrAbilityId.id === 'string' ? targetOrAbilityId.id.trim() : null;
  } else {
    return { ok: false, reason: 'invalid_assignment' };
  }
  if (!kind || !targetId) return { ok: false, reason: 'invalid_assignment' };

  let canonicalEntry = null;
  if (kind === QUICK_SLOT_KINDS.ITEM) {
    const itemDef = resolveConsumableDefinition(targetId);
    if (!itemDef || !itemDef.usable) return { ok: false, reason: 'invalid_item' };
    if (!Array.isArray(itemDef.contexts) || itemDef.contexts.indexOf(ctxKey) === -1) {
      return { ok: false, reason: 'invalid_context' };
    }
    // Must currently carry at least 1 to assign; existing assignments persist if later depleted to 0
    const carriedQty = getHeroConsumableCount(actor, itemDef.id);
    if (carriedQty <= 0) {
      return { ok: false, reason: 'item_not_carried' };
    }
    canonicalEntry = { kind: QUICK_SLOT_KINDS.ITEM, id: itemDef.id };
  } else {
    const def = getAbilityDefinition(targetId);
    if (!def || def.activation !== 'active') return { ok: false, reason: 'invalid_ability' };
    if (!hasAbilityAccess(actor, targetId)) return { ok: false, reason: 'not_granted' };
    if (!hasNonPracticeAbilityAccess(actor, targetId)) return { ok: false, reason: 'practice_trial_not_assignable' };
    if (!Array.isArray(def.contexts) || def.contexts.indexOf(ctxKey) === -1) {
      return { ok: false, reason: 'invalid_context' };
    }
    canonicalEntry = { kind: QUICK_SLOT_KINDS.ABILITY, id: def.id };
  }

  const storedEntry = toStoredQuickSlotEntry(canonicalEntry);
  const slots = actor.quickSlots[ctxKey];
  let prevIdx = -1;
  for (let i = 0; i < QUICK_SLOT_COUNT; i++) {
    if (quickSlotEntriesEqual(slots[i], canonicalEntry)) {
      prevIdx = i;
      break;
    }
  }
  let swappedWith = -1;
  if (prevIdx !== -1 && prevIdx !== idx) {
    const displaced = slots[idx] || null;
    slots[idx] = storedEntry;
    slots[prevIdx] = displaced;
    swappedWith = prevIdx;
  } else {
    slots[idx] = storedEntry;
  }
  actor._quickSlotsCustomized = true;
  if (!actor._quickSlotsInitialized || typeof actor._quickSlotsInitialized !== 'object') {
    actor._quickSlotsInitialized = {};
  }
  actor._quickSlotsInitialized[ctxKey] = true;
  return {
    ok: true,
    slotIndex: idx,
    kind: canonicalEntry.kind,
    id: canonicalEntry.id,
    abilityId: canonicalEntry.kind === QUICK_SLOT_KINDS.ABILITY ? canonicalEntry.id : null,
    itemId: canonicalEntry.kind === QUICK_SLOT_KINDS.ITEM ? canonicalEntry.id : null,
    swappedWith: swappedWith,
    slots: cloneQuickSlotArray(slots)
  };
}

export function assignItemQuickSlot(actor, contextId, slotIndex, itemId) {
  return assignQuickSlot(actor, contextId, slotIndex, { kind: QUICK_SLOT_KINDS.ITEM, id: itemId });
}

export function clearQuickSlot(actor, contextId, slotIndex) {
  if (!actor) return { ok: false, reason: 'invalid_actor' };
  normalizeActorAbilityState(actor);
  const ctxKey = (contextId === undefined || contextId === null) ? 'tactical_dungeon' : contextId;
  if (QUICK_SLOT_CONTEXTS.indexOf(ctxKey) === -1) return { ok: false, reason: 'invalid_context' };
  if (typeof slotIndex !== 'number' || !isFinite(slotIndex) || Math.floor(slotIndex) !== slotIndex) {
    return { ok: false, reason: 'invalid_slot' };
  }
  const idx = slotIndex;
  if (idx < 0 || idx >= QUICK_SLOT_COUNT) return { ok: false, reason: 'invalid_slot' };
  actor.quickSlots[ctxKey][idx] = null;
  actor._quickSlotsCustomized = true;
  if (!actor._quickSlotsInitialized || typeof actor._quickSlotsInitialized !== 'object' || Array.isArray(actor._quickSlotsInitialized)) {
    actor._quickSlotsInitialized = {};
  }
  actor._quickSlotsInitialized[ctxKey] = true;
  return { ok: true, slotIndex: idx, slots: cloneQuickSlotArray(actor.quickSlots[ctxKey]) };
}

export function swapQuickSlots(actor, contextId, idxA, idxB) {
  if (!actor) return { ok: false, reason: 'invalid_actor' };
  normalizeActorAbilityState(actor);
  const ctxKey = (contextId === undefined || contextId === null) ? 'tactical_dungeon' : contextId;
  if (QUICK_SLOT_CONTEXTS.indexOf(ctxKey) === -1) return { ok: false, reason: 'invalid_context' };
  if (typeof idxA !== 'number' || typeof idxB !== 'number' || !isFinite(idxA) || !isFinite(idxB) || Math.floor(idxA) !== idxA || Math.floor(idxB) !== idxB) {
    return { ok: false, reason: 'invalid_slot' };
  }
  const a = idxA;
  const b = idxB;
  if (a < 0 || a >= QUICK_SLOT_COUNT || b < 0 || b >= QUICK_SLOT_COUNT) {
    return { ok: false, reason: 'invalid_slot' };
  }
  const slots = actor.quickSlots[ctxKey];
  const tmp = slots[a];
  slots[a] = slots[b];
  slots[b] = tmp;
  actor._quickSlotsCustomized = true;
  if (!actor._quickSlotsInitialized || typeof actor._quickSlotsInitialized !== 'object') {
    actor._quickSlotsInitialized = {};
  }
  actor._quickSlotsInitialized[ctxKey] = true;
  return { ok: true, slots: cloneQuickSlotArray(slots) };
}

export function getGrantedAbilityIds(actor, opts) {
  if (!actor || typeof actor !== 'object') return [];
  if (!actor.abilityGrants || typeof actor.abilityGrants !== 'object') {
    normalizeActorAbilityState(actor);
  }
  const seen = {};
  const list = [];
  const activationFilter = (opts && opts.activation) ? opts.activation : null;
  const contextFilter = (opts && opts.context) ? opts.context : null;
  const excludePracticeOnly = Boolean(opts && opts.excludePracticeOnly === true);

  for (let i = 0; i < ABILITY_ACCESS_SOURCES.length; i++) {
    const src = ABILITY_ACCESS_SOURCES[i];
    if (excludePracticeOnly && src === 'practice_trial') continue;
    const bucket = actor.abilityGrants[src];
    if (!Array.isArray(bucket)) continue;
    for (let j = 0; j < bucket.length; j++) {
      const id = bucket[j];
      if (seen[id]) continue;
      const def = getAbilityDefinition(id);
      if (!def) continue;
      if (activationFilter && def.activation !== activationFilter) continue;
      if (contextFilter && Array.isArray(def.contexts) && def.contexts.indexOf(contextFilter) === -1) continue;
      seen[id] = true;
      list.push(id);
    }
  }
  return list;
}

export function getGrantedAbilitySources(actor, abilityId) {
  if (!actor || !actor.abilityGrants || !abilityId) return [];
  const sources = [];
  for (let i = 0; i < ABILITY_ACCESS_SOURCES.length; i++) {
    const src = ABILITY_ACCESS_SOURCES[i];
    const bucket = actor.abilityGrants[src];
    if (Array.isArray(bucket) && bucket.indexOf(abilityId) !== -1) {
      sources.push(src);
    }
  }
  return sources;
}

export function hasNonPracticeAbilityAccess(actor, abilityId) {
  const sources = getGrantedAbilitySources(actor, abilityId);
  for (let i = 0; i < sources.length; i++) {
    if (sources[i] !== 'practice_trial') return true;
  }
  return false;
}

export function hasAbilityAccess(actor, abilityId) {
  return getGrantedAbilitySources(actor, abilityId).length > 0;
}

export function grantAbilityAccess(actor, abilityId, sourceType) {
  if (!actor || typeof actor !== 'object') return { ok: false, reason: 'invalid_actor' };
  const def = getAbilityDefinition(abilityId);
  if (!def) return { ok: false, reason: 'unknown_ability' };
  const src = ABILITY_ACCESS_SOURCES.indexOf(sourceType) !== -1 ? sourceType : 'learned';
  normalizeActorAbilityState(actor);
  const bucket = actor.abilityGrants[src];
  if (bucket.indexOf(abilityId) === -1) {
    bucket.push(abilityId);
  }
  if (!actor.activeAbilityId && def.activation === 'active') {
    actor.activeAbilityId = abilityId;
  }
  return { ok: true, abilityId: abilityId, source: src };
}

export function revokeAbilityAccess(actor, abilityId, sourceType) {
  if (!actor || typeof actor !== 'object') return { ok: false, reason: 'invalid_actor' };
  normalizeActorAbilityState(actor);
  const src = ABILITY_ACCESS_SOURCES.indexOf(sourceType) !== -1 ? sourceType : 'learned';
  const bucket = actor.abilityGrants[src];
  const idx = bucket.indexOf(abilityId);
  if (idx !== -1) {
    bucket.splice(idx, 1);
  }
  const stillHas = hasAbilityAccess(actor, abilityId);
  if (!stillHas && actor.activeAbilityId === abilityId) {
    const remaining = getGrantedAbilityIds(actor, { activation: 'active' });
    actor.activeAbilityId = remaining.length > 0 ? remaining[0] : null;
  }
  return { ok: true, abilityId: abilityId, source: src, stillGranted: stillHas };
}

export function getAbilityCooldownRemaining(actor, abilityId) {
  if (!actor || !actor.abilityCooldowns || !abilityId) return 0;
  const cd = actor.abilityCooldowns[abilityId];
  return (typeof cd === 'number' && cd > 0) ? Math.ceil(cd) : 0;
}

export function setAbilityCooldown(actor, abilityId, turns) {
  if (!actor || !abilityId) return;
  if (!actor.abilityCooldowns || typeof actor.abilityCooldowns !== 'object') {
    actor.abilityCooldowns = {};
  }
  if (!actor.abilityCooldownUntilSimMs || typeof actor.abilityCooldownUntilSimMs !== 'object') {
    actor.abilityCooldownUntilSimMs = {};
  }
  if (turns > 0) {
    actor.abilityCooldowns[abilityId] = Math.ceil(turns);
  } else {
    delete actor.abilityCooldowns[abilityId];
  }
}

export function tickActorAbilityCooldowns(actor) {
  if (!actor || !actor.abilityCooldowns || typeof actor.abilityCooldowns !== 'object') return;
  const keys = Object.keys(actor.abilityCooldowns);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const cur = actor.abilityCooldowns[k];
    if (typeof cur === 'number' && cur > 1) {
      actor.abilityCooldowns[k] = cur - 1;
    } else {
      delete actor.abilityCooldowns[k];
    }
  }
}

export function resetActorAbilityCooldowns(actor) {
  if (!actor) return;
  actor.abilityCooldowns = {};
  actor.abilityCooldownUntilSimMs = {};
  actor.skillCooldown = 0;
}

export function getStrategicAbilityCooldownRemainingMs(actor, abilityId, nowSimTimeMs) {
  if (!actor || !actor.abilityCooldownUntilSimMs || !abilityId) return 0;
  const due = actor.abilityCooldownUntilSimMs[abilityId];
  if (typeof due !== 'number' || !isFinite(due)) return 0;
  const now = typeof nowSimTimeMs === 'number' ? nowSimTimeMs : 0;
  return Math.max(0, due - now);
}

export function setStrategicAbilityCooldownMs(actor, abilityId, nowSimTimeMs, durationMs) {
  if (!actor || !abilityId) return;
  if (!actor.abilityCooldownUntilSimMs || typeof actor.abilityCooldownUntilSimMs !== 'object') {
    actor.abilityCooldownUntilSimMs = {};
  }
  const dur = Math.max(0, Number(durationMs) || 0);
  if (dur > 0) {
    actor.abilityCooldownUntilSimMs[abilityId] = (Number(nowSimTimeMs) || 0) + dur;
  } else {
    delete actor.abilityCooldownUntilSimMs[abilityId];
  }
}

export function isAbilitySilenced(actor, abilityDef) {
  if (!actor || !abilityDef) return false;
  const silenced = (actor.statuses || []).some(function(s) { return s && s.id === 'silence'; });
  if (!silenced) return false;
  // Silence blocks arcane, divine, and nature magic while allowing martial techniques and adventuring skills
  return (
    abilityDef.domain === 'arcane' ||
    abilityDef.domain === 'divine' ||
    abilityDef.domain === 'nature'
  );
}

export function getEffectiveAbilityCost(actor, abilityDef) {
  if (!abilityDef) return { mp: 0, baseMp: 0, cooldown: 0, chilledPenalty: 0, disciplineDiscount: 0 };
  const baseMp = (abilityDef.costs && typeof abilityDef.costs.mp === 'number') ? abilityDef.costs.mp : 0;
  const cooldown = (abilityDef.costs && typeof abilityDef.costs.cooldown === 'number') ? abilityDef.costs.cooldown : 0;
  const isChilled = Boolean(actor && (actor.statuses || []).some(function(s) { return s && s.id === 'chilled'; }));
  // Chilled adds +2 MP to mana-using abilities (cooldown-only 0-MP martial techniques stay 0 MP)
  const chilledPenalty = (baseMp > 0 && isChilled) ? 2 : 0;
  // Contextual discipline MP reduction (Arcane Spellcraft / Divine Devotion milestones)
  let disciplineDiscount = 0;
  const devMods = actor && actor._devModifiers ? actor._devModifiers : null;
  if (baseMp > 0 && devMods) {
    if (abilityDef.domain === 'arcane' && devMods.arcaneMpDiscount > 0) {
      disciplineDiscount = devMods.arcaneMpDiscount;
    } else if (abilityDef.domain === 'divine' && devMods.divineMpDiscount > 0) {
      disciplineDiscount = devMods.divineMpDiscount;
    }
  }
  const finalMp = baseMp > 0 ? Math.max(1, baseMp + chilledPenalty - disciplineDiscount) : 0;
  return {
    mp: finalMp,
    baseMp: baseMp,
    cooldown: cooldown,
    chilledPenalty: chilledPenalty,
    disciplineDiscount: disciplineDiscount
  };
}

export function validateAbilityActivation(actor, abilityDef, ctx) {
  if (!actor || !abilityDef) {
    return { ok: false, reason: 'invalid_ability' };
  }
  normalizeActorAbilityState(actor);

  const contextId = (ctx && ctx.context) ? ctx.context : 'tactical_dungeon';
  if (Array.isArray(abilityDef.contexts) && abilityDef.contexts.indexOf(contextId) === -1) {
    return { ok: false, reason: 'invalid_context' };
  }
  if (abilityDef.activation !== 'active' && !(ctx && ctx.allowTriggered)) {
    return { ok: false, reason: 'not_active_ability' };
  }
  if (!hasAbilityAccess(actor, abilityDef.id) && !(ctx && ctx.bypassAccessCheck)) {
    return { ok: false, reason: 'not_granted' };
  }
  if (abilityDef.requiresRangedWeapon) {
    const wep = actor.equipment ? actor.equipment.weapon : null;
    if (!isRangedWeaponItem(wep)) {
      return { ok: false, reason: 'requires_ranged_weapon' };
    }
  }
  if (actor.pendingCast && !(ctx && ctx.allowWhileCasting)) {
    return { ok: false, reason: 'already_casting' };
  }
  if (isAbilitySilenced(actor, abilityDef)) {
    return { ok: false, reason: 'silenced' };
  }
  const cdRem = getAbilityCooldownRemaining(actor, abilityDef.id);
  if (cdRem > 0) {
    return { ok: false, reason: 'on_cooldown', cooldownRemaining: cdRem };
  }
  const costInfo = getEffectiveAbilityCost(actor, abilityDef);
  if ((actor.mp || 0) < costInfo.mp) {
    return { ok: false, reason: 'no_mp', effectiveCost: costInfo.mp, chilledPenalty: costInfo.chilledPenalty };
  }
  return {
    ok: true,
    effectiveCost: costInfo.mp,
    baseMp: costInfo.baseMp,
    cooldown: costInfo.cooldown,
    chilledPenalty: costInfo.chilledPenalty
  };
}

export function getActorMagicPower(actor) {
  if (!actor) return 0;
  if (typeof actor.magicPower === 'number' && !isNaN(actor.magicPower)) {
    return actor.magicPower;
  }
  const effInt = (actor.effectiveStats && actor.effectiveStats.int) || (actor.baseStats && actor.baseStats.int) || 10;
  const effSpi = (actor.effectiveStats && actor.effectiveStats.spi) || (actor.baseStats && actor.baseStats.spi) || 8;
  return Math.max(4, Math.round(effInt * 1.1 + effSpi * 0.6));
}

function getActorDomainMagicPower(actor, domain) {
  const base = getActorMagicPower(actor);
  const devMods = actor && actor._devModifiers ? actor._devModifiers : null;
  if (!devMods) return base;
  if (domain === 'arcane' && devMods.arcaneMagicPower > 0) {
    return base + devMods.arcaneMagicPower;
  }
  if (domain === 'divine' && devMods.divineMagicPower > 0) {
    return base + devMods.divineMagicPower;
  }
  return base;
}

export function computeAbilityDamage(actor, effectDef, target, extraMult) {
  const mult = (effectDef && typeof effectDef.mult === 'number') ? effectDef.mult : 1.0;
  const bonusFlat = (effectDef && typeof effectDef.bonusFlat === 'number') ? effectDef.bonusFlat : 0;
  const scaling = (effectDef && effectDef.scaling) || 'physical';
  const damageType = (effectDef && effectDef.damageType) || (scaling === 'physical' ? 'physical' : 'magical');
  const mod = (typeof extraMult === 'number' && extraMult > 0) ? extraMult : 1.0;

  const atk = (actor && typeof actor.atk === 'number') ? actor.atk : 10;
  const arcaneMagicPower = getActorDomainMagicPower(actor, 'arcane');
  const divineMagicPower = getActorDomainMagicPower(actor, 'divine');

  // Explicit single-path domain-scoped scaling with zero cross-domain leakage:
  // Arcane Spellcraft boosts ONLY arcane spells; Divine Devotion boosts ONLY divine prayers.
  let raw = 0;
  if (scaling === 'arcane') {
    raw = Math.round(arcaneMagicPower * 1.25 * mult + bonusFlat);
  } else if (scaling === 'divine') {
    raw = Math.round(divineMagicPower * 1.20 * mult + bonusFlat);
  } else if (scaling === 'hybrid_divine') {
    const mRatio = (effectDef && typeof effectDef.magicRatio === 'number') ? effectDef.magicRatio : 0.75;
    raw = Math.round((atk * 0.85 + divineMagicPower * mRatio) * mult + bonusFlat);
  } else {
    raw = Math.round(atk * mult + bonusFlat);
  }

  // Trait-specific bonus (e.g. Sacred Flame +35% vs Undead/Corrupted)
  let traitBonusApplied = false;
  if (
    target &&
    Array.isArray(target.traits) &&
    effectDef &&
    Array.isArray(effectDef.bonusVsTraits) &&
    effectDef.bonusVsTraits.length > 0
  ) {
    const matched = effectDef.bonusVsTraits.some(function(tr) {
      return target.traits.indexOf(tr) !== -1;
    });
    if (matched) {
      raw = Math.round(raw * (effectDef.bonusTraitMult || 1.35));
      traitBonusApplied = true;
    }
  }

  // Optional guaranteed crit (e.g. Shadowstep Strike) or focused crit bonus (e.g. Scout Aimed Shot)
  let isCrit = false;
  if (effectDef && effectDef.guaranteedCrit === true) {
    raw = Math.round(raw * 1.5);
    isCrit = true;
  } else if (effectDef && typeof effectDef.bonusCritChance === 'number' && effectDef.bonusCritChance > 0) {
    const critRoll = ((actor && actor.crit) || 5) + effectDef.bonusCritChance;
    if (Math.random() * 100 < critRoll) {
      raw = Math.round(raw * 1.5);
      isCrit = true;
    }
  }

  raw = Math.round(raw * mod);

  // Explicit physical vs. magical defense mitigation (guarding applied exactly once to physical)
  let mitigated = raw;
  let guarded = false;
  if (target) {
    const isTargetGuarding = Boolean((target.statuses || []).some(function(s) { return s && s.id === 'guarding'; }));
    if (damageType === 'physical') {
      let effDef = target.def || 0;
      if (isTargetGuarding && (!effectDef || effectDef.respectGuarding !== false)) {
        effDef = Math.round(effDef * 1.6);
        guarded = true;
      }
      mitigated = Math.max(1, raw - Math.floor(effDef * 0.5));
    } else {
      // Explicit baseline magical defense (independent of physical armor and Guarding)
      const mDef = (typeof target.magicDef === 'number') ? target.magicDef : 2;
      mitigated = Math.max(1, raw - mDef);
    }
  }

  return {
    damage: Math.max(1, mitigated),
    raw: raw,
    damageType: damageType,
    guarded: guarded,
    traitBonusApplied: traitBonusApplied,
    isCrit: isCrit
  };
}

export function computeAbilityHealAmount(actor, effectDef) {
  if (!actor || !effectDef) return 0;
  const base = effectDef.baseAmount || 0;
  const magicMult = effectDef.magicMult || 0;
  const maxHpPct = effectDef.maxHpPct || 0;
  const vitMult = effectDef.vitMult || 0;
  const mp = magicMult > 0 ? getActorDomainMagicPower(actor, (effectDef.domain || 'divine')) : getActorMagicPower(actor);
  const effVit = (actor.computedVit || (actor.baseStats && actor.baseStats.vit) || 10);
  const pctHeal = Math.round((actor.maxHp || 100) * maxHpPct);
  let total = base + mp * magicMult + effVit * vitMult + pctHeal;
  // Contextual Divine Devotion prayer healing bonus applies only to magic-scaled prayers
  const devMods = actor && actor._devModifiers ? actor._devModifiers : null;
  if (magicMult > 0 && devMods && devMods.prayerHealPct > 0) {
    total = total * (1 + devMods.prayerHealPct);
  }
  return Math.max(1, Math.round(total));
}

export function computeAbilityShieldAmount(actor, effectDef, abilityDomain) {
  if (!actor || !effectDef) return 0;
  const base = effectDef.baseAmount || 10;
  const defMult = effectDef.defMult || 0;
  const magicMult = effectDef.magicMult || 0;
  const cap = effectDef.maxShieldCap || 100;
  const dom = abilityDomain || effectDef.domain || null;
  const mpVal = dom ? getActorDomainMagicPower(actor, dom) : getActorMagicPower(actor);
  const raw = Math.round(base + (actor.def || 0) * defMult + mpVal * magicMult);
  return Math.max(1, Math.min(cap, raw));
}

export function applyDamageWithShield(actor, rawDamage) {
  const dmg = Math.max(0, Math.round(rawDamage || 0));
  if (!actor || dmg <= 0) {
    return { absorbed: 0, hpLoss: 0, remainingShield: (actor && actor.absorbShield) || 0 };
  }
  const curShield = (typeof actor.absorbShield === 'number' && actor.absorbShield > 0) ? actor.absorbShield : 0;
  const absorbed = Math.min(curShield, dmg);
  const hpLoss = dmg - absorbed;
  actor.absorbShield = Math.max(0, curShield - absorbed);
  if (hpLoss > 0) {
    actor.hp = (actor.hp || 0) - hpLoss;
  }
  return {
    absorbed: absorbed,
    hpLoss: hpLoss,
    remainingShield: actor.absorbShield
  };
}

// Shared cooldown duration formatter for sim-time abilities (never shows "0s" while ms > 0)
export function formatCooldownDurationMs(ms) {
  const remMs = Number(ms || 0);
  if (!isFinite(remMs) || remMs <= 0) return '0s';
  const totalSec = Math.max(1, Math.ceil(remMs / 1000));
  if (totalSec < 60) return totalSec + 's';
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return secs > 0 ? (mins + 'm ' + secs + 's') : (mins + 'm');
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? (hrs + 'h ' + remMins + 'm') : (hrs + 'h');
}

// Shared canonical ability readiness evaluator for Dungeon hotlist, Spellbook, Practice Hall & Overworld
export function evaluateAbilityReadiness(actor, abilityIdOrDef, ctx) {
  const def = typeof abilityIdOrDef === 'string' ? getAbilityDefinition(abilityIdOrDef) : abilityIdOrDef;
  if (!actor || !def) {
    return { ready: false, reason: 'unknown_ability', badgeText: 'UNAVAILABLE', detailText: 'Unknown ability', cdTurns: 0, cdMs: 0, costText: '' };
  }
  const c = ctx || {};
  const context = c.context || 'tactical_dungeon';
  const nowSimTimeMs = typeof c.nowSimTimeMs === 'number' ? c.nowSimTimeMs : 0;
  const costInfo = getEffectiveAbilityCost(actor, def);
  const cdTurns = getAbilityCooldownRemaining(actor, def.id);
  const cdMs = getStrategicAbilityCooldownRemainingMs(actor, def.id, nowSimTimeMs);
  const costText = context === 'overworld'
    ? (def.strategicCooldownMs ? (formatCooldownDurationMs(def.strategicCooldownMs) + ' CD') : 'Free')
    : (costInfo.mp > 0
      ? (costInfo.mp + ' MP' + (costInfo.chilledPenalty > 0 ? '❄' : '') + (costInfo.cooldown > 0 ? (' · ' + costInfo.cooldown + 't CD') : ''))
      : (costInfo.cooldown > 0 ? (costInfo.cooldown + 't CD') : 'Free'));

  if (!hasAbilityAccess(actor, def.id)) {
    return { ready: false, reason: 'not_granted', badgeText: 'NO ACCESS', detailText: 'Ability not granted', cdTurns: cdTurns, cdMs: cdMs, costText: costText };
  }
  if (def.activation !== 'active') {
    return { ready: false, reason: 'not_active_ability', badgeText: 'REACTIVE', detailText: 'Triggers automatically', cdTurns: cdTurns, cdMs: cdMs, costText: costText };
  }
  const contexts = Array.isArray(def.contexts) ? def.contexts : ['tactical_dungeon'];
  if (contexts.indexOf(context) === -1) {
    return { ready: false, reason: 'invalid_context', badgeText: 'WRONG CTX', detailText: 'Not usable in ' + context, cdTurns: cdTurns, cdMs: cdMs, costText: costText };
  }
  if (context === 'overworld') {
    if (cdMs > 0) {
      const durStr = formatCooldownDurationMs(cdMs);
      return { ready: false, reason: 'on_cooldown', badgeText: 'CD ' + durStr, detailText: 'Cooldown: ' + durStr + ' remaining', cdTurns: 0, cdMs: cdMs, costText: costText };
    }
    return { ready: true, reason: null, badgeText: 'READY', detailText: 'Ready to use', cdTurns: 0, cdMs: 0, costText: costText };
  }
  const val = validateAbilityActivation(actor, def, { context: context });
  if (val.ok) {
    return { ready: true, reason: null, badgeText: 'READY', detailText: 'Ready to use', cdTurns: 0, cdMs: 0, costText: costText };
  }
  if (val.reason === 'on_cooldown') {
    const tRem = Math.max(1, cdTurns);
    return { ready: false, reason: 'on_cooldown', badgeText: 'CD ' + tRem + 't', detailText: 'On cooldown (' + tRem + ' turn' + (tRem === 1 ? '' : 's') + ' remaining)', cdTurns: tRem, cdMs: 0, costText: costText };
  }
  if (val.reason === 'silenced') {
    return { ready: false, reason: 'silenced', badgeText: 'SILENCED', detailText: 'Cannot cast while Silenced', cdTurns: cdTurns, cdMs: 0, costText: costText };
  }
  if (val.reason === 'no_mp') {
    return { ready: false, reason: 'no_mp', badgeText: 'LOW MP', detailText: 'Requires ' + costInfo.mp + ' MP (have ' + Math.floor(actor.mp || 0) + ')', cdTurns: cdTurns, cdMs: 0, costText: costText };
  }
  if (val.reason === 'requires_ranged_weapon') {
    return { ready: false, reason: 'requires_ranged_weapon', badgeText: 'NEED BOW', detailText: 'Requires a ranged weapon equipped', cdTurns: cdTurns, cdMs: 0, costText: costText };
  }
  if (val.reason === 'already_casting') {
    return { ready: false, reason: 'already_casting', badgeText: 'CHANNELING', detailText: 'Already channeling another spell', cdTurns: cdTurns, cdMs: 0, costText: costText };
  }
  return { ready: false, reason: val.reason || 'unavailable', badgeText: 'UNAVAILABLE', detailText: String(val.reason || 'Unavailable').replace(/_/g, ' '), cdTurns: cdTurns, cdMs: 0, costText: costText };
}
