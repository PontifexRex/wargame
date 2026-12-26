// Common Application Command Contract (AT-F02.1)
// Separates untrusted client requests from trusted host-derived execution context.
// Shared across Strategic, Tactical Dungeon/Practice Hall, and Privileged Dev/Scenario domains.
// Local architecture seam (not actual server security until AT-F04 backend authority).

import { COMMAND_TYPES } from '../wargame/constants.js';
import { CANONICAL_PLAYER_ID } from './canonicalIdentity.js';

export const COMMAND_DOMAINS = {
  STRATEGY: 'strategy',
  DUNGEON: 'dungeon',
  PRIVILEGED: 'privileged'
};

export const ACTOR_ROLES = {
  PLAYER: 'player',
  DEV_OPERATOR: 'dev_operator'
};

export const COMMAND_ERROR_CODES = {
  OK: 'OK',
  MALFORMED_REQUEST: 'MALFORMED_REQUEST',
  UNKNOWN_COMMAND_TYPE: 'UNKNOWN_COMMAND_TYPE',
  DOMAIN_TYPE_MISMATCH: 'DOMAIN_TYPE_MISMATCH',
  FORGED_AUTHORITY_IN_REQUEST: 'FORGED_AUTHORITY_IN_REQUEST',
  MISSING_TRUSTED_CONTEXT: 'MISSING_TRUSTED_CONTEXT',
  PRIVILEGE_DENIED: 'PRIVILEGE_DENIED',
  INVALID_CONTEXT: 'INVALID_CONTEXT',
  INVALID_SCOPE: 'INVALID_SCOPE',
  INVALID_PAYLOAD: 'INVALID_PAYLOAD',
  OWNERSHIP_MISMATCH: 'OWNERSHIP_MISMATCH',
  PRECONDITION_FAILED: 'PRECONDITION_FAILED',
  HANDLER_UNAVAILABLE: 'HANDLER_UNAVAILABLE',
  EXECUTION_REJECTED: 'EXECUTION_REJECTED'
};

export const DUNGEON_COMMAND_TYPES = {
  MOVE: 'DNG_MOVE',
  WAIT: 'DNG_WAIT',
  USE_STAIRS: 'DNG_USE_STAIRS',
  SPEND_STAT: 'DNG_SPEND_STAT',
  EQUIP_ITEM: 'DNG_EQUIP_ITEM',
  UNEQUIP_ITEM: 'DNG_UNEQUIP_ITEM',
  AUTO_EQUIP: 'DNG_AUTO_EQUIP',
  DROP_ITEM: 'DNG_DROP_ITEM',
  USE_PRACTICE_TRIAL_ABILITY: 'DNG_USE_PRACTICE_TRIAL_ABILITY',
  USE_QUICK_SLOT: 'DNG_USE_QUICK_SLOT',
  ASSIGN_QUICK_SLOT: 'DNG_ASSIGN_QUICK_SLOT',
  CLEAR_QUICK_SLOT: 'DNG_CLEAR_QUICK_SLOT',
  SWAP_QUICK_SLOTS: 'DNG_SWAP_QUICK_SLOTS',
  USE_ABILITY: 'DNG_USE_ABILITY',
  RANGED_ATTACK: 'DNG_RANGED_ATTACK',
  RUN_CORRIDOR: 'DNG_RUN_CORRIDOR',
  USE_ITEM: 'DNG_USE_ITEM',
  USE_TONIC: 'DNG_USE_TONIC',
  USE_RECALL: 'DNG_USE_RECALL',
  SURFACE_EXIT: 'DNG_SURFACE_EXIT'
};

export const PRIVILEGED_COMMAND_TYPES = {
  ADJUST_RESOURCE: 'PRIV_ADJUST_RESOURCE',
  SET_CURRENCY: 'PRIV_SET_CURRENCY',
  ADD_CURRENCY: 'PRIV_ADD_CURRENCY',
  GRANT_RP: 'PRIV_GRANT_RP',
  SETUP_BUILDING: 'PRIV_SETUP_BUILDING',
  SETUP_FORGE_WORKFLOW: 'PRIV_SETUP_FORGE_WORKFLOW',
  RECRUIT_HERO: 'PRIV_RECRUIT_HERO',
  POSITION_PARTY_AT_POI: 'PRIV_POSITION_PARTY_AT_POI',
  CLEAR_BLOCKING_GUARDS: 'PRIV_CLEAR_BLOCKING_GUARDS',
  SPAWN_COMBAT_SITE: 'PRIV_SPAWN_COMBAT_SITE',
  STEP_CLOCK: 'PRIV_STEP_CLOCK',
  TIME_JUMP: 'PRIV_TIME_JUMP',
  COMPLETE_QUEUES: 'PRIV_COMPLETE_QUEUES',
  GRANT_ITEM: 'PRIV_GRANT_ITEM',
  SET_CONFIG_OVERRIDE: 'PRIV_SET_CONFIG_OVERRIDE',
  RESET_CONFIG_OVERRIDES: 'PRIV_RESET_CONFIG_OVERRIDES',
  SET_SCOPED_SETTING: 'PRIV_SET_SCOPED_SETTING',
  SIMULATE_INVOLUNTARY_BUILDING_LOSS: 'PRIV_SIMULATE_INVOLUNTARY_BUILDING_LOSS',
  SET_PHASE: 'PRIV_SET_PHASE',
  APPLY_SCENARIO: 'PRIV_APPLY_SCENARIO',
  ADJUST_HERO_PROGRESSION: 'PRIV_ADJUST_HERO_PROGRESSION',
  ADJUST_HERO_VITALS: 'PRIV_ADJUST_HERO_VITALS',
  SET_HERO_TRAINING_STATE: 'PRIV_SET_HERO_TRAINING_STATE',
  MANAGE_HERO_ABILITY: 'PRIV_MANAGE_HERO_ABILITY',
  DUNGEON_DEV_ACTION: 'PRIV_DUNGEON_DEV_ACTION'
};

// City-scoped strategic commands requiring authoritative owned city resolution
export const CITY_SCOPED_STRATEGY_COMMANDS = new Set([
  COMMAND_TYPES.SELECT_CITY,
  COMMAND_TYPES.SELECT_CITY_PLOT,
  COMMAND_TYPES.QUEUE_BUILDING,
  COMMAND_TYPES.CANCEL_BUILDING,
  COMMAND_TYPES.DEMOLISH_BUILDING,
  COMMAND_TYPES.CONFIRM_DEMOLISH_COMPLETION,
  COMMAND_TYPES.MOVE_BUILDING,
  COMMAND_TYPES.RECRUIT_HERO,
  COMMAND_TYPES.RECRUIT_SETTLER,
  COMMAND_TYPES.CANCEL_RECRUITMENT,
  COMMAND_TYPES.TRAIN_TROOPS,
  COMMAND_TYPES.CANCEL_TROOP_TRAINING,
  COMMAND_TYPES.UPGRADE_TROOPS,
  COMMAND_TYPES.CANCEL_TROOP_UPGRADE,
  COMMAND_TYPES.DISBAND_TROOPS,
  COMMAND_TYPES.DEPLOY_ARMY,
  COMMAND_TYPES.SMELT_INGOTS,
  COMMAND_TYPES.QUEUE_CRAFTING,
  COMMAND_TYPES.CANCEL_CRAFTING,
  COMMAND_TYPES.REORDER_CRAFTING_QUEUE,
  COMMAND_TYPES.BREW_PROVISION,
  COMMAND_TYPES.TRANSFER_CITY_PROVISION,
  COMMAND_TYPES.FORGE_EQUIPMENT,
  COMMAND_TYPES.TEMPER_EQUIPMENT,
  COMMAND_TYPES.PUNCH_SOCKET,
  COMMAND_TYPES.SOCKET_CITY_GEM,
  COMMAND_TYPES.UNSOCKET_CITY_GEM,
  COMMAND_TYPES.MARKET_TRADE,
  COMMAND_TYPES.MARKET_BUY_EQUIPMENT,
  COMMAND_TYPES.MARKET_LIQUIDATE_ITEM,
  COMMAND_TYPES.TOGGLE_ITEM_LOCK,
  COMMAND_TYPES.ACADEMY_STUDY_SESSION,
  COMMAND_TYPES.DEPOSIT_TO_CITY_STORAGE,
  COMMAND_TYPES.WITHDRAW_FROM_CITY_STORAGE,
  COMMAND_TYPES.DUMP_HERO_BAG_TO_CITY,
  COMMAND_TYPES.START_RESEARCH,
  COMMAND_TYPES.START_HERO_TRAINING,
  COMMAND_TYPES.ENTER_PRACTICE_HALL
]);

// Exact server-authoritative HTTP allowlist (AT-F04.2A / AT-F04.2B / AT-F04.2D)
// Single source of truth imported by both server/services/commandExecutor.js and client remoteDisplayBridge.js.
export const REMOTE_HTTP_AUTHORITATIVE_COMMANDS = new Set([
  COMMAND_TYPES.QUEUE_BUILDING,
  COMMAND_TYPES.CANCEL_BUILDING,
  COMMAND_TYPES.REORDER_BUILDING_QUEUE,
  COMMAND_TYPES.DEMOLISH_BUILDING,
  COMMAND_TYPES.CONFIRM_DEMOLISH_COMPLETION,
  COMMAND_TYPES.MOVE_BUILDING,
  COMMAND_TYPES.USE_ACCELERATOR,
  COMMAND_TYPES.ACADEMY_STUDY_SESSION,
  COMMAND_TYPES.START_RESEARCH,
  COMMAND_TYPES.PAUSE_RESEARCH,
  COMMAND_TYPES.RESUME_RESEARCH,
  COMMAND_TYPES.CANCEL_RESEARCH,
  COMMAND_TYPES.REORDER_RESEARCH_QUEUE,
  COMMAND_TYPES.QUEUE_CRAFTING,
  COMMAND_TYPES.CANCEL_CRAFTING,
  COMMAND_TYPES.REORDER_CRAFTING_QUEUE,
  COMMAND_TYPES.TRAIN_TROOPS,
  COMMAND_TYPES.CANCEL_TROOP_TRAINING,
  COMMAND_TYPES.UPGRADE_TROOPS,
  COMMAND_TYPES.CANCEL_TROOP_UPGRADE,
  COMMAND_TYPES.DISBAND_TROOPS,
  COMMAND_TYPES.ORDER_UNIT_MARCH,
  COMMAND_TYPES.STEP_UNIT_ADJACENT,
  COMMAND_TYPES.CANCEL_UNIT_MARCH,
  COMMAND_TYPES.RECRUIT_SETTLER,
  COMMAND_TYPES.CANCEL_RECRUITMENT,
  COMMAND_TYPES.FOUND_CITY,
  COMMAND_TYPES.CANCEL_CITY_ESTABLISHMENT,
  COMMAND_TYPES.RESPAWN_SETTLER,
  COMMAND_TYPES.DEPLOY_ARMY,
  COMMAND_TYPES.REDIRECT_ARMY,
  COMMAND_TYPES.RETURN_ARMY_HOME,
  COMMAND_TYPES.SET_ARMY_RETURN_POLICY,
  // AT-F04.5A: Heroes, Parties, Equipment, Quick Slots, Vault, Blacksmith, Apothecary & Merchant
  COMMAND_TYPES.RECRUIT_HERO,
  COMMAND_TYPES.DISMISS_HERO,
  COMMAND_TYPES.SET_OVERALL_LEADER,
  COMMAND_TYPES.ASSIGN_HERO_TO_PARTY,
  COMMAND_TYPES.EQUIP_HERO_ITEM,
  COMMAND_TYPES.UNEQUIP_HERO_ITEM,
  COMMAND_TYPES.AUTO_EQUIP_HERO,
  COMMAND_TYPES.ASSIGN_HERO_QUICK_SLOT,
  COMMAND_TYPES.CLEAR_HERO_QUICK_SLOT,
  COMMAND_TYPES.SWAP_HERO_QUICK_SLOTS,
  COMMAND_TYPES.DEPOSIT_TO_CITY_STORAGE,
  COMMAND_TYPES.WITHDRAW_FROM_CITY_STORAGE,
  COMMAND_TYPES.DUMP_HERO_BAG_TO_CITY,
  COMMAND_TYPES.BREW_PROVISION,
  COMMAND_TYPES.TRANSFER_CITY_PROVISION,
  COMMAND_TYPES.FORGE_EQUIPMENT,
  COMMAND_TYPES.TEMPER_EQUIPMENT,
  COMMAND_TYPES.PUNCH_SOCKET,
  COMMAND_TYPES.SOCKET_CITY_GEM,
  COMMAND_TYPES.UNSOCKET_CITY_GEM,
  COMMAND_TYPES.MARKET_BUY_EQUIPMENT,
  COMMAND_TYPES.MARKET_LIQUIDATE_ITEM,
  COMMAND_TYPES.TOGGLE_ITEM_LOCK,
  // AT-F04.5B: Guided Tasks & Overworld Strategic Abilities
  COMMAND_TYPES.CLAIM_TASK_REWARD,
  COMMAND_TYPES.USE_STRATEGIC_ABILITY,
  // AT-F04.6A: Authoritative Hero Training, Lore & Practice Hall
  COMMAND_TYPES.START_HERO_TRAINING,
  COMMAND_TYPES.CANCEL_HERO_TRAINING,
  COMMAND_TYPES.REMOVE_QUEUED_HERO_TRAINING,
  COMMAND_TYPES.REORDER_HERO_TRAINING_QUEUE,
  COMMAND_TYPES.ENTER_PRACTICE_HALL,
  COMMAND_TYPES.EXIT_PRACTICE_HALL,
  COMMAND_TYPES.RESET_PRACTICE_HALL
]);

// Allowlist of strategic commands verified safe for remote multi-player/multi-city execution (AT-F02.2).
// Shared-queue research/training commands & global SWITCH_VIEW remain local-only until per-player progression queues land in AT-F04.
export const REMOTE_SAFE_STRATEGY_COMMANDS = new Set([
  COMMAND_TYPES.SELECT_CITY_PLOT,
  COMMAND_TYPES.QUEUE_BUILDING,
  COMMAND_TYPES.CANCEL_BUILDING,
  COMMAND_TYPES.REORDER_BUILDING_QUEUE,
  COMMAND_TYPES.DEMOLISH_BUILDING,
  COMMAND_TYPES.CONFIRM_DEMOLISH_COMPLETION,
  COMMAND_TYPES.MOVE_BUILDING,
  COMMAND_TYPES.USE_ACCELERATOR,
  COMMAND_TYPES.SMELT_INGOTS,
  COMMAND_TYPES.QUEUE_CRAFTING,
  COMMAND_TYPES.CANCEL_CRAFTING,
  COMMAND_TYPES.REORDER_CRAFTING_QUEUE,
  COMMAND_TYPES.ACADEMY_STUDY_SESSION,
  COMMAND_TYPES.START_RESEARCH,
  COMMAND_TYPES.PAUSE_RESEARCH,
  COMMAND_TYPES.RESUME_RESEARCH,
  COMMAND_TYPES.CANCEL_RESEARCH,
  COMMAND_TYPES.REORDER_RESEARCH_QUEUE,
  COMMAND_TYPES.BREW_PROVISION,
  COMMAND_TYPES.TRANSFER_CITY_PROVISION,
  COMMAND_TYPES.FORGE_EQUIPMENT,
  COMMAND_TYPES.TEMPER_EQUIPMENT,
  COMMAND_TYPES.TRAIN_TROOPS,
  COMMAND_TYPES.CANCEL_TROOP_TRAINING,
  COMMAND_TYPES.UPGRADE_TROOPS,
  COMMAND_TYPES.CANCEL_TROOP_UPGRADE,
  COMMAND_TYPES.DISBAND_TROOPS,
  COMMAND_TYPES.EQUIP_HERO_ITEM,
  COMMAND_TYPES.UNEQUIP_HERO_ITEM,
  COMMAND_TYPES.AUTO_EQUIP_HERO,
  COMMAND_TYPES.ASSIGN_HERO_QUICK_SLOT,
  COMMAND_TYPES.CLEAR_HERO_QUICK_SLOT,
  COMMAND_TYPES.SWAP_HERO_QUICK_SLOTS,
  COMMAND_TYPES.DEPOSIT_TO_CITY_STORAGE,
  COMMAND_TYPES.WITHDRAW_FROM_CITY_STORAGE,
  COMMAND_TYPES.DUMP_HERO_BAG_TO_CITY,
  COMMAND_TYPES.PUNCH_SOCKET,
  COMMAND_TYPES.SOCKET_CITY_GEM,
  COMMAND_TYPES.UNSOCKET_CITY_GEM,
  COMMAND_TYPES.MARKET_BUY_EQUIPMENT,
  COMMAND_TYPES.MARKET_LIQUIDATE_ITEM,
  COMMAND_TYPES.TOGGLE_ITEM_LOCK,
  COMMAND_TYPES.CLAIM_TASK_REWARD,
  COMMAND_TYPES.USE_STRATEGIC_ABILITY,
  COMMAND_TYPES.START_HERO_TRAINING,
  COMMAND_TYPES.CANCEL_HERO_TRAINING,
  COMMAND_TYPES.REMOVE_QUEUED_HERO_TRAINING,
  COMMAND_TYPES.REORDER_HERO_TRAINING_QUEUE,
  COMMAND_TYPES.ENTER_PRACTICE_HALL,
  COMMAND_TYPES.EXIT_PRACTICE_HALL,
  COMMAND_TYPES.RESET_PRACTICE_HALL
]);

const _ccStrategyTypeSet = new Set(Object.keys(COMMAND_TYPES).map(function(k) { return COMMAND_TYPES[k]; }));
const _ccDungeonTypeSet = new Set(Object.keys(DUNGEON_COMMAND_TYPES).map(function(k) { return DUNGEON_COMMAND_TYPES[k]; }));
const _ccPrivilegedTypeSet = new Set(Object.keys(PRIVILEGED_COMMAND_TYPES).map(function(k) { return PRIVILEGED_COMMAND_TYPES[k]; }));

const _ccForbiddenRequestAuthorityKeys = [
  'actor',
  'accountId',
  'memberships',
  '_auth',
  'role',
  'actorRole',
  'trustedContext',
  'allowPrivilegedCommands',
  'permissions',
  'capabilities',
  'isDevOperator',
  'isAdmin'
];

let _ccNextCommandSeq = 1;

function _ccIsPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

export function generateCommandId(prefix) {
  const p = prefix || 'cmd';
  const seq = _ccNextCommandSeq;
  _ccNextCommandSeq += 1;
  return p + '_' + seq;
}

export function resolveCommandDomain(commandType) {
  if (typeof commandType !== 'string' || !commandType) return null;
  if (_ccStrategyTypeSet.has(commandType)) return COMMAND_DOMAINS.STRATEGY;
  if (_ccDungeonTypeSet.has(commandType)) return COMMAND_DOMAINS.DUNGEON;
  if (_ccPrivilegedTypeSet.has(commandType)) return COMMAND_DOMAINS.PRIVILEGED;
  return null;
}

export function createCommandOutcome(opts) {
  const o = opts || {};
  return {
    ok: Boolean(o.ok),
    code: o.code || (o.ok ? COMMAND_ERROR_CODES.OK : COMMAND_ERROR_CODES.EXECUTION_REJECTED),
    reason: o.reason || (o.ok ? null : 'Command rejected'),
    data: o.data !== undefined ? o.data : null,
    commandId: o.commandId || null,
    domain: o.domain || null,
    events: Array.isArray(o.events) ? o.events : []
  };
}

/**
 * Constructs a host-owned trusted execution context.
 * Explicit local-only single-player fallback is permitted ONLY when remoteHost !== true.
 * Never silently falls back to a default actor on a remote host.
 */
export function createTrustedExecutionContext(options) {
  const opts = options || {};
  const isRemote = Boolean(opts.remoteHost);
  const rawRole = opts.role || ACTOR_ROLES.PLAYER;
  const validRole = (rawRole === ACTOR_ROLES.PLAYER || rawRole === ACTOR_ROLES.DEV_OPERATOR) ? rawRole : null;

  let playerId = typeof opts.playerId === 'string' && opts.playerId.trim() ? opts.playerId.trim() : null;
  let usedLocalFallback = false;

  if (!playerId && !isRemote && opts.allowLocalSinglePlayerFallback !== false) {
    playerId = CANONICAL_PLAYER_ID;
    usedLocalFallback = true;
  }

  const accountId = (typeof opts.accountId === 'string' && opts.accountId.trim())
    ? opts.accountId.trim()
    : (!isRemote && opts.allowLocalSinglePlayerFallback !== false ? 'acct_local' : null);

  const memberships = Array.isArray(opts.memberships)
    ? opts.memberships.filter(function(m) { return typeof m === 'string' && m.trim().length > 0; })
    : (!isRemote && playerId ? [playerId] : null);

  return {
    accountId: accountId,
    actor: {
      playerId: playerId,
      role: validRole
    },
    campaignId: typeof opts.campaignId === 'string' && opts.campaignId.trim() ? opts.campaignId.trim() : null,
    memberships: memberships,
    allowPrivilegedCommands: Boolean(opts.allowPrivilegedCommands),
    remoteHost: isRemote,
    localSinglePlayerFallback: usedLocalFallback
  };
}

/**
 * Validates and normalizes an untrusted request against a host-derived trusted context.
 * Request fields NEVER establish actor identity, role, or privileged capability.
 */
export function normalizeAndValidateCommand(untrustedRequest, trustedContext) {
  if (!_ccIsPlainObject(untrustedRequest) || typeof untrustedRequest.type !== 'string' || !untrustedRequest.type.trim()) {
    return {
      ok: false,
      outcome: createCommandOutcome({
        ok: false,
        code: COMMAND_ERROR_CODES.MALFORMED_REQUEST,
        reason: 'Command request must be an object with a non-empty string type.'
      })
    };
  }

  const commandId = (typeof untrustedRequest.commandId === 'string' && untrustedRequest.commandId.trim())
    ? untrustedRequest.commandId.trim()
    : generateCommandId('cmd');
  const cmdType = untrustedRequest.type.trim();
  const resolvedDomain = resolveCommandDomain(cmdType);

  // Reject any attempt to supply authority/role/context fields inside the untrusted request
  for (let i = 0; i < _ccForbiddenRequestAuthorityKeys.length; i++) {
    const forbiddenKey = _ccForbiddenRequestAuthorityKeys[i];
    if (Object.prototype.hasOwnProperty.call(untrustedRequest, forbiddenKey) && untrustedRequest[forbiddenKey] !== undefined) {
      return {
        ok: false,
        outcome: createCommandOutcome({
          ok: false,
          code: COMMAND_ERROR_CODES.FORGED_AUTHORITY_IN_REQUEST,
          reason: 'Untrusted request may not specify authority field "' + forbiddenKey + '".',
          commandId: commandId,
          domain: resolvedDomain
        })
      };
    }
  }

  if (!resolvedDomain) {
    return {
      ok: false,
      outcome: createCommandOutcome({
        ok: false,
        code: COMMAND_ERROR_CODES.UNKNOWN_COMMAND_TYPE,
        reason: 'Unsupported command type: ' + cmdType,
        commandId: commandId,
        domain: null
      })
    };
  }

  if (untrustedRequest.domain !== undefined && untrustedRequest.domain !== null && untrustedRequest.domain !== resolvedDomain) {
    return {
      ok: false,
      outcome: createCommandOutcome({
        ok: false,
        code: COMMAND_ERROR_CODES.DOMAIN_TYPE_MISMATCH,
        reason: 'Requested domain "' + untrustedRequest.domain + '" does not match command type "' + cmdType + '" (expected "' + resolvedDomain + '").',
        commandId: commandId,
        domain: resolvedDomain
      })
    };
  }

  // Validate trusted execution context
  if (
    !_ccIsPlainObject(trustedContext) ||
    !_ccIsPlainObject(trustedContext.actor) ||
    typeof trustedContext.actor.playerId !== 'string' ||
    !trustedContext.actor.playerId.trim() ||
    (trustedContext.actor.role !== ACTOR_ROLES.PLAYER && trustedContext.actor.role !== ACTOR_ROLES.DEV_OPERATOR)
  ) {
    return {
      ok: false,
      outcome: createCommandOutcome({
        ok: false,
        code: COMMAND_ERROR_CODES.MISSING_TRUSTED_CONTEXT,
        reason: 'Valid host-derived trusted execution context with authenticated actor is required.',
        commandId: commandId,
        domain: resolvedDomain
      })
    };
  }

  if (trustedContext.remoteHost && trustedContext.localSinglePlayerFallback) {
    return {
      ok: false,
      outcome: createCommandOutcome({
        ok: false,
        code: COMMAND_ERROR_CODES.MISSING_TRUSTED_CONTEXT,
        reason: 'Local single-player actor fallback is forbidden on a remote host.',
        commandId: commandId,
        domain: resolvedDomain
      })
    };
  }

  // Validate payload & scope structure
  if (untrustedRequest.payload !== undefined && !_ccIsPlainObject(untrustedRequest.payload)) {
    return {
      ok: false,
      outcome: createCommandOutcome({
        ok: false,
        code: COMMAND_ERROR_CODES.INVALID_PAYLOAD,
        reason: 'Command payload must be a plain object when provided.',
        commandId: commandId,
        domain: resolvedDomain
      })
    };
  }

  if (untrustedRequest.scope !== undefined && !_ccIsPlainObject(untrustedRequest.scope)) {
    return {
      ok: false,
      outcome: createCommandOutcome({
        ok: false,
        code: COMMAND_ERROR_CODES.INVALID_SCOPE,
        reason: 'Command scope must be a plain object when provided.',
        commandId: commandId,
        domain: resolvedDomain
      })
    };
  }

  const scope = untrustedRequest.scope ? Object.assign({}, untrustedRequest.scope) : {};
  const payload = untrustedRequest.payload ? Object.assign({}, untrustedRequest.payload) : {};
  const actor = {
    playerId: trustedContext.actor.playerId.trim(),
    role: trustedContext.actor.role
  };

  // Validate campaign scope if both are provided
  if (scope.campaignId !== undefined && scope.campaignId !== null) {
    if (typeof scope.campaignId !== 'string' || !scope.campaignId.trim()) {
      return {
        ok: false,
        outcome: createCommandOutcome({
          ok: false,
          code: COMMAND_ERROR_CODES.INVALID_SCOPE,
          reason: 'scope.campaignId must be a non-empty string when provided.',
          commandId: commandId,
          domain: resolvedDomain
        })
      };
    }
    if (trustedContext.campaignId && scope.campaignId !== trustedContext.campaignId) {
      return {
        ok: false,
        outcome: createCommandOutcome({
          ok: false,
          code: COMMAND_ERROR_CODES.INVALID_SCOPE,
          reason: 'Campaign scope mismatch: expected "' + trustedContext.campaignId + '", got "' + scope.campaignId + '".',
          commandId: commandId,
          domain: resolvedDomain
        })
      };
    }
  }

  // Binding Correction A: Remote host requires distinct non-empty accountId, campaignId,
  // and positive verified campaign membership (never optional when absent).
  if (trustedContext.remoteHost === true) {
    if (typeof trustedContext.accountId !== 'string' || !trustedContext.accountId.trim()) {
      return {
        ok: false,
        outcome: createCommandOutcome({
          ok: false,
          code: COMMAND_ERROR_CODES.MISSING_TRUSTED_CONTEXT,
          reason: 'Remote execution requires trusted host-resolved accountId.',
          commandId: commandId,
          domain: resolvedDomain
        })
      };
    }
    if (typeof trustedContext.campaignId !== 'string' || !trustedContext.campaignId.trim()) {
      return {
        ok: false,
        outcome: createCommandOutcome({
          ok: false,
          code: COMMAND_ERROR_CODES.MISSING_TRUSTED_CONTEXT,
          reason: 'Remote execution requires trusted host-resolved campaignId.',
          commandId: commandId,
          domain: resolvedDomain
        })
      };
    }
    if (!Array.isArray(trustedContext.memberships) || trustedContext.memberships.indexOf(actor.playerId) === -1) {
      return {
        ok: false,
        outcome: createCommandOutcome({
          ok: false,
          code: COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH,
          reason: 'Remote actor "' + actor.playerId + '" lacks verified membership in campaign "' + trustedContext.campaignId + '".',
          commandId: commandId,
          domain: resolvedDomain
        })
      };
    }
  }

  // Dual-gate check for privileged commands (fail closed)
  if (resolvedDomain === COMMAND_DOMAINS.PRIVILEGED) {
    if (actor.role !== ACTOR_ROLES.DEV_OPERATOR || trustedContext.allowPrivilegedCommands !== true) {
      return {
        ok: false,
        outcome: createCommandOutcome({
          ok: false,
          code: COMMAND_ERROR_CODES.PRIVILEGE_DENIED,
          reason: 'Privileged command "' + cmdType + '" requires trusted dev_operator role and host allowPrivilegedCommands capability.',
          commandId: commandId,
          domain: resolvedDomain
        })
      };
    }
  }

  // Reject explicit cross-player scope spoofing for non-privileged calls
  if (scope.playerId !== undefined && scope.playerId !== null) {
    if (typeof scope.playerId !== 'string' || !scope.playerId.trim()) {
      return {
        ok: false,
        outcome: createCommandOutcome({
          ok: false,
          code: COMMAND_ERROR_CODES.INVALID_SCOPE,
          reason: 'scope.playerId must be a non-empty string when provided.',
          commandId: commandId,
          domain: resolvedDomain
        })
      };
    }
    if (scope.playerId !== actor.playerId && resolvedDomain !== COMMAND_DOMAINS.PRIVILEGED) {
      return {
        ok: false,
        outcome: createCommandOutcome({
          ok: false,
          code: COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH,
          reason: 'Actor "' + actor.playerId + '" cannot execute command scoped to player "' + scope.playerId + '".',
          commandId: commandId,
          domain: resolvedDomain
        })
      };
    }
  }

  const idempotencyKey = (typeof untrustedRequest.idempotencyKey === 'string' && untrustedRequest.idempotencyKey.trim())
    ? untrustedRequest.idempotencyKey.trim()
    : null;

  return {
    ok: true,
    normalized: {
      commandId: commandId,
      type: cmdType,
      domain: resolvedDomain,
      actor: actor,
      scope: scope,
      payload: payload,
      idempotencyKey: idempotencyKey,
      trustedContext: {
        accountId: trustedContext.accountId || null,
        actor: actor,
        campaignId: trustedContext.campaignId || null,
        memberships: Array.isArray(trustedContext.memberships) ? trustedContext.memberships.slice() : null,
        allowPrivilegedCommands: Boolean(trustedContext.allowPrivilegedCommands),
        remoteHost: Boolean(trustedContext.remoteHost),
        localSinglePlayerFallback: Boolean(trustedContext.localSinglePlayerFallback)
      }
    }
  };
}
