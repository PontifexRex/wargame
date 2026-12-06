// Thin Tactical Dungeon & Practice Hall Command Bus Adapter (AT-F02.1)
// Routes dungeon state-mutating actions through canonical command envelopes while
// delegating directly to existing combat.js, actions.js, practiceHall.js, and appContext.js rules.

import {
  COMMAND_DOMAINS,
  COMMAND_ERROR_CODES,
  DUNGEON_COMMAND_TYPES,
  createCommandOutcome
} from '../core/commandContract.js';
import { APP_CONTEXTS } from '../core/appContext.js';
import { isPracticeSession } from './practiceHall.js';

function _dcbReject(cmd, code, reason) {
  return createCommandOutcome({
    ok: false,
    code: code,
    reason: reason,
    commandId: cmd.commandId,
    domain: COMMAND_DOMAINS.DUNGEON
  });
}

function _dcbAccept(cmd, data) {
  return createCommandOutcome({
    ok: true,
    code: COMMAND_ERROR_CODES.OK,
    data: data !== undefined ? data : null,
    commandId: cmd.commandId,
    domain: COMMAND_DOMAINS.DUNGEON
  });
}

export function dispatchDungeonCommand(normalizedCmd, deps) {
  const d = deps || {};
  const appContext = d.appContext;
  const dungeonState = d.dungeonState;
  const handlers = d.handlers || {};
  const payload = normalizedCmd.payload || {};
  const scope = normalizedCmd.scope || {};

  if (!appContext || appContext.getActiveContext() !== APP_CONTEXTS.DUNGEON) {
    return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_CONTEXT, 'Dungeon commands require active dungeon context.');
  }

  if (!dungeonState || !dungeonState.hero) {
    return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'No active dungeon hero state available.');
  }

  // Enforce active dungeon hero ownership (Critical Finding #3)
  const ctx = normalizedCmd.trustedContext || {};
  const isRemote = Boolean(ctx.remoteHost);
  const actorId = normalizedCmd.actor && normalizedCmd.actor.playerId;
  const explicitHeroOwner = dungeonState.hero.ownerPlayerId !== undefined
    ? dungeonState.hero.ownerPlayerId
    : dungeonState.hero.ownerId;
  if (explicitHeroOwner === null || (isRemote && !explicitHeroOwner)) {
    return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH, 'Active dungeon hero lacks valid player ownership.');
  }
  if (explicitHeroOwner && actorId && explicitHeroOwner !== actorId) {
    return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH, 'Actor "' + actorId + '" does not own active dungeon hero.');
  }
  if (isRemote && dungeonState.wargameSession && dungeonState.wargameSession.campaignId && ctx.campaignId !== dungeonState.wargameSession.campaignId) {
    return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH, 'Trusted campaignId does not match active dungeon session.');
  }

  // Validate explicit scope targets if provided
  if (scope.heroId && dungeonState.hero.id && scope.heroId !== dungeonState.hero.id) {
    return _dcbReject(
      normalizedCmd,
      COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH,
      'Dungeon command scoped to hero "' + scope.heroId + '" does not match active dungeon hero "' + dungeonState.hero.id + '".'
    );
  }
  if (scope.dungeonId && dungeonState.activeDungeonId && scope.dungeonId !== dungeonState.activeDungeonId) {
    return _dcbReject(
      normalizedCmd,
      COMMAND_ERROR_CODES.INVALID_SCOPE,
      'Dungeon command scoped to dungeon "' + scope.dungeonId + '" does not match active dungeon "' + dungeonState.activeDungeonId + '".'
    );
  }

  const t = normalizedCmd.type;

  if (t === DUNGEON_COMMAND_TYPES.MOVE) {
    const dx = Number(payload.dx);
    const dy = Number(payload.dy);
    if (!Number.isInteger(dx) || !Number.isInteger(dy) || Math.abs(dx) > 1 || Math.abs(dy) > 1 || (dx === 0 && dy === 0)) {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'DNG_MOVE requires integer step delta dx/dy in {-1, 0, 1} with non-zero movement.');
    }
    if (typeof handlers.move !== 'function') {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.HANDLER_UNAVAILABLE, 'Dungeon move handler unavailable.');
    }
    const res = handlers.move(dx, dy);
    return _dcbAccept(normalizedCmd, { dx: dx, dy: dy, turn: dungeonState.turn, result: res !== undefined ? res : true });
  }

  if (t === DUNGEON_COMMAND_TYPES.WAIT) {
    if (typeof handlers.wait !== 'function') {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.HANDLER_UNAVAILABLE, 'Dungeon wait handler unavailable.');
    }
    handlers.wait();
    return _dcbAccept(normalizedCmd, { turn: dungeonState.turn });
  }

  if (t === DUNGEON_COMMAND_TYPES.USE_STAIRS) {
    if (typeof handlers.useStairs !== 'function') {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.HANDLER_UNAVAILABLE, 'Dungeon stairs handler unavailable.');
    }
    handlers.useStairs();
    return _dcbAccept(normalizedCmd, { depth: dungeonState.depth, turn: dungeonState.turn });
  }

  if (t === DUNGEON_COMMAND_TYPES.SPEND_STAT) {
    const statKey = payload.statKey;
    if (statKey !== 'str' && statKey !== 'dex' && statKey !== 'int' && statKey !== 'vit' && statKey !== 'spi') {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'DNG_SPEND_STAT requires valid statKey (str|dex|int|vit|spi).');
    }
    if ((dungeonState.hero.statPoints || 0) <= 0) {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'No unspent stat points available.');
    }
    if (typeof handlers.spendStat !== 'function') {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.HANDLER_UNAVAILABLE, 'Dungeon spendStat handler unavailable.');
    }
    const ok = handlers.spendStat(statKey);
    if (!ok) {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.EXECUTION_REJECTED, 'Stat allocation rejected.');
    }
    return _dcbAccept(normalizedCmd, { statKey: statKey, remainingStatPoints: dungeonState.hero.statPoints });
  }

  if (t === DUNGEON_COMMAND_TYPES.EQUIP_ITEM) {
    if (typeof payload.itemUid !== 'string' || !payload.itemUid.trim()) {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'DNG_EQUIP_ITEM requires non-empty itemUid.');
    }
    if (typeof handlers.equipItem !== 'function') {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.HANDLER_UNAVAILABLE, 'Dungeon equipItem handler unavailable.');
    }
    const res = handlers.equipItem(payload.itemUid);
    if (res === false || (res && res.ok === false)) {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.EXECUTION_REJECTED, (res && res.reason) || 'Equip item rejected.');
    }
    return _dcbAccept(normalizedCmd, { itemUid: payload.itemUid, result: res });
  }

  if (t === DUNGEON_COMMAND_TYPES.UNEQUIP_ITEM) {
    if (typeof payload.slot !== 'string' || !payload.slot.trim()) {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'DNG_UNEQUIP_ITEM requires non-empty equipment slot.');
    }
    if (typeof handlers.unequipItem !== 'function') {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.HANDLER_UNAVAILABLE, 'Dungeon unequipItem handler unavailable.');
    }
    const res = handlers.unequipItem(payload.slot);
    if (res === false || (res && res.ok === false)) {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.EXECUTION_REJECTED, (res && res.reason) || 'Unequip item rejected.');
    }
    return _dcbAccept(normalizedCmd, { slot: payload.slot, result: res });
  }

  if (t === DUNGEON_COMMAND_TYPES.AUTO_EQUIP) {
    if (typeof handlers.autoEquip !== 'function') {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.HANDLER_UNAVAILABLE, 'Dungeon autoEquip handler unavailable.');
    }
    const res = handlers.autoEquip();
    return _dcbAccept(normalizedCmd, { result: res });
  }

  if (t === DUNGEON_COMMAND_TYPES.DROP_ITEM) {
    if (typeof payload.itemUid !== 'string' || !payload.itemUid.trim()) {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'DNG_DROP_ITEM requires non-empty itemUid.');
    }
    if (typeof handlers.dropItem !== 'function') {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.HANDLER_UNAVAILABLE, 'Dungeon dropItem handler unavailable.');
    }
    const res = handlers.dropItem(payload.itemUid);
    if (res === false || (res && res.ok === false)) {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.EXECUTION_REJECTED, (res && res.reason) || 'Drop item rejected.');
    }
    return _dcbAccept(normalizedCmd, { itemUid: payload.itemUid, result: res });
  }

  if (t === DUNGEON_COMMAND_TYPES.USE_PRACTICE_TRIAL_ABILITY) {
    if (!isPracticeSession(dungeonState) || !dungeonState.practiceSession) {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_CONTEXT, 'DNG_USE_PRACTICE_TRIAL_ABILITY requires active Practice Hall session.');
    }
    if (typeof handlers.usePracticeTrialAbility !== 'function') {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.HANDLER_UNAVAILABLE, 'Practice trial ability handler unavailable.');
    }
    const res = handlers.usePracticeTrialAbility();
    if (res && res.ok === false) {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.EXECUTION_REJECTED, res.reason || 'Practice trial ability failed.');
    }
    return _dcbAccept(normalizedCmd, res);
  }

  if (t === DUNGEON_COMMAND_TYPES.USE_QUICK_SLOT) {
    const slotIndex = payload.slotIndex;
    if (typeof slotIndex !== 'number' || !Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex > 3) {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'DNG_USE_QUICK_SLOT requires integer slotIndex in 0..3.');
    }
    if (typeof handlers.useQuickSlot !== 'function') {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.HANDLER_UNAVAILABLE, 'Quick slot handler unavailable.');
    }
    const res = handlers.useQuickSlot(slotIndex);
    if (res && res.ok === false) {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.EXECUTION_REJECTED, res.reason || 'Quick slot use rejected.');
    }
    return _dcbAccept(normalizedCmd, res);
  }

  if (t === DUNGEON_COMMAND_TYPES.ASSIGN_QUICK_SLOT) {
    const slotIndex = payload.slotIndex;
    if (payload.kind !== undefined && payload.kind !== null && payload.kind !== 'ability' && payload.kind !== 'item') {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'DNG_ASSIGN_QUICK_SLOT received invalid kind "' + String(payload.kind) + '".');
    }
    const kind = payload.kind === 'item' ? 'item' : 'ability';
    const targetId = typeof payload.id === 'string' && payload.id.trim()
      ? payload.id.trim()
      : (typeof payload.abilityId === 'string' && payload.abilityId.trim() ? payload.abilityId.trim() : '');
    if (typeof slotIndex !== 'number' || !Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex > 3 || !targetId) {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'DNG_ASSIGN_QUICK_SLOT requires integer slotIndex (0..3) and non-empty id.');
    }
    if (typeof handlers.assignQuickSlot !== 'function') {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.HANDLER_UNAVAILABLE, 'Dungeon assignQuickSlot handler unavailable.');
    }
    const res = handlers.assignQuickSlot(payload.contextId || 'tactical_dungeon', slotIndex, { kind: kind, id: targetId });
    if (!res || res.ok === false) {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.EXECUTION_REJECTED, (res && res.reason) || 'Quick slot assignment rejected.');
    }
    return _dcbAccept(normalizedCmd, res);
  }

  if (t === DUNGEON_COMMAND_TYPES.CLEAR_QUICK_SLOT) {
    const slotIndex = payload.slotIndex;
    if (typeof slotIndex !== 'number' || !Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex > 3) {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'DNG_CLEAR_QUICK_SLOT requires integer slotIndex in 0..3.');
    }
    if (typeof handlers.clearQuickSlot !== 'function') {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.HANDLER_UNAVAILABLE, 'Dungeon clearQuickSlot handler unavailable.');
    }
    const res = handlers.clearQuickSlot(payload.contextId || 'tactical_dungeon', slotIndex);
    if (!res || res.ok === false) {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.EXECUTION_REJECTED, (res && res.reason) || 'Quick slot clear rejected.');
    }
    return _dcbAccept(normalizedCmd, res);
  }

  if (t === DUNGEON_COMMAND_TYPES.SWAP_QUICK_SLOTS) {
    const idxA = payload.idxA;
    const idxB = payload.idxB;
    if (typeof idxA !== 'number' || typeof idxB !== 'number' || !Number.isInteger(idxA) || !Number.isInteger(idxB) || idxA < 0 || idxA > 3 || idxB < 0 || idxB > 3) {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'DNG_SWAP_QUICK_SLOTS requires integer idxA and idxB in 0..3.');
    }
    if (typeof handlers.swapQuickSlots !== 'function') {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.HANDLER_UNAVAILABLE, 'Dungeon swapQuickSlots handler unavailable.');
    }
    const res = handlers.swapQuickSlots(payload.contextId || 'tactical_dungeon', idxA, idxB);
    if (!res || res.ok === false) {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.EXECUTION_REJECTED, (res && res.reason) || 'Quick slot swap rejected.');
    }
    return _dcbAccept(normalizedCmd, res);
  }

  if (t === DUNGEON_COMMAND_TYPES.USE_ITEM) {
    const itemId = typeof payload.itemId === 'string' ? payload.itemId.trim() : '';
    if (!itemId) {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'DNG_USE_ITEM requires non-empty itemId.');
    }
    if (typeof handlers.useItem !== 'function') {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.HANDLER_UNAVAILABLE, 'Dungeon useItem handler unavailable.');
    }
    const res = handlers.useItem(itemId);
    if (res === false || (res && res.ok === false)) {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.EXECUTION_REJECTED, (res && res.reason) || 'Use item rejected.');
    }
    return _dcbAccept(normalizedCmd, res);
  }

  if (t === DUNGEON_COMMAND_TYPES.USE_ABILITY) {
    if (typeof payload.abilityId !== 'string' || !payload.abilityId.trim()) {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'DNG_USE_ABILITY requires non-empty abilityId.');
    }
    if (payload.targetX !== undefined || payload.targetY !== undefined) {
      if (!Number.isInteger(payload.targetX) || !Number.isInteger(payload.targetY)) {
        return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'DNG_USE_ABILITY targetX and targetY must be integers when provided.');
      }
    }
    if (typeof handlers.useAbility !== 'function') {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.HANDLER_UNAVAILABLE, 'Dungeon ability handler unavailable.');
    }
    const targetOpts = (payload.targetX !== undefined && payload.targetY !== undefined)
      ? { targetX: payload.targetX, targetY: payload.targetY }
      : null;
    const res = handlers.useAbility(payload.abilityId, targetOpts);
    if (res && res.ok === false) {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.EXECUTION_REJECTED, res.reason || 'Ability execution rejected.');
    }
    return _dcbAccept(normalizedCmd, res);
  }

  if (t === DUNGEON_COMMAND_TYPES.RANGED_ATTACK) {
    const tx = Number(payload.targetX);
    const ty = Number(payload.targetY);
    if (!Number.isInteger(tx) || !Number.isInteger(ty)) {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'DNG_RANGED_ATTACK requires integer targetX and targetY.');
    }
    if (typeof handlers.rangedAttack !== 'function') {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.HANDLER_UNAVAILABLE, 'Dungeon ranged attack handler unavailable.');
    }
    const res = handlers.rangedAttack(tx, ty);
    if (res === false || (res && res.ok === false)) {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.EXECUTION_REJECTED, (res && res.reason) || 'Ranged attack rejected.');
    }
    return _dcbAccept(normalizedCmd, res);
  }

  if (t === DUNGEON_COMMAND_TYPES.RUN_CORRIDOR) {
    const dx = Number(payload.dx);
    const dy = Number(payload.dy);
    if (!Number.isInteger(dx) || !Number.isInteger(dy) || Math.abs(dx) + Math.abs(dy) !== 1) {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.INVALID_PAYLOAD, 'DNG_RUN_CORRIDOR requires cardinal step delta (|dx|+|dy|===1).');
    }
    if (typeof handlers.runCorridor !== 'function') {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.HANDLER_UNAVAILABLE, 'Dungeon corridor run handler unavailable.');
    }
    const res = handlers.runCorridor(dx, dy);
    return _dcbAccept(normalizedCmd, { dx: dx, dy: dy, result: res !== undefined ? res : null });
  }

  if (t === DUNGEON_COMMAND_TYPES.USE_TONIC) {
    if (typeof handlers.useTonic !== 'function') {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.HANDLER_UNAVAILABLE, 'Dungeon tonic handler unavailable.');
    }
    const res = handlers.useTonic();
    if (res === false || (res && res.ok === false)) {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.EXECUTION_REJECTED, (res && res.reason) || 'Tonic use rejected.');
    }
    return _dcbAccept(normalizedCmd, { result: res });
  }

  if (t === DUNGEON_COMMAND_TYPES.USE_RECALL) {
    if (typeof handlers.useRecall !== 'function') {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.HANDLER_UNAVAILABLE, 'Dungeon recall handler unavailable.');
    }
    const res = handlers.useRecall();
    if (res === false || (res && res.ok === false)) {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.EXECUTION_REJECTED, (res && res.reason) || 'Recall scroll rejected.');
    }
    return _dcbAccept(normalizedCmd, { result: res });
  }

  if (t === DUNGEON_COMMAND_TYPES.SURFACE_EXIT) {
    if (typeof handlers.surfaceExit !== 'function') {
      return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.HANDLER_UNAVAILABLE, 'Dungeon surface exit handler unavailable.');
    }
    const res = handlers.surfaceExit();
    return _dcbAccept(normalizedCmd, { exited: true, result: res !== undefined ? res : null });
  }

  return _dcbReject(normalizedCmd, COMMAND_ERROR_CODES.UNKNOWN_COMMAND_TYPE, 'Unhandled dungeon command: ' + t);
}
