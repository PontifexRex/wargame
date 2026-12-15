// Unified Application Command Router (AT-F02.1)
// Single thin application entry point routing Strategic, Tactical Dungeon/Practice Hall,
// and Privileged Dev/Scenario commands with explicit request/context separation.

import {
  COMMAND_DOMAINS,
  ACTOR_ROLES,
  COMMAND_ERROR_CODES,
  CITY_SCOPED_STRATEGY_COMMANDS,
  REMOTE_SAFE_STRATEGY_COMMANDS,
  createCommandOutcome,
  createTrustedExecutionContext,
  normalizeAndValidateCommand
} from './commandContract.js';
import { dispatchDungeonCommand } from '../engine/dungeonCommandBus.js';
import { dispatchPrivilegedCommand, recordPrivilegedAuditEntry, getPrivilegedAuditLog } from './privilegedCommands.js';
import { getCanonicalPlayerId } from './canonicalIdentity.js';
import { resolveAuthoritativeCity } from '../wargame/engine/state.js';

function _acrResolveTargetRef(scopeVal, payloadVal, fieldName) {
  const hasScope = scopeVal !== undefined && scopeVal !== null;
  const hasPayload = payloadVal !== undefined && payloadVal !== null;
  if (hasScope && (typeof scopeVal !== 'string' || !scopeVal.trim())) {
    return { ok: false, code: COMMAND_ERROR_CODES.INVALID_SCOPE, reason: 'scope.' + fieldName + ' must be a non-empty string when provided.' };
  }
  if (hasPayload && (typeof payloadVal !== 'string' || !payloadVal.trim())) {
    return { ok: false, code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'payload.' + fieldName + ' must be a non-empty string when provided.' };
  }
  if (hasScope && hasPayload && scopeVal !== payloadVal) {
    return { ok: false, code: COMMAND_ERROR_CODES.INVALID_SCOPE, reason: 'scope.' + fieldName + ' ("' + scopeVal + '") does not match payload.' + fieldName + ' ("' + payloadVal + '").' };
  }
  return { ok: true, id: hasScope ? scopeVal : (hasPayload ? payloadVal : null) };
}

function _acrValidateStrategyOwnershipAndScope(normalizedCmd, simHost) {
  const scope = normalizedCmd.scope || {};
  const payload = normalizedCmd.payload || {};
  const ctx = normalizedCmd.trustedContext || {};
  const actorId = normalizedCmd.actor.playerId;
  const isRemote = Boolean(ctx.remoteHost);
  const w = simHost && simHost.state ? simHost.state.world : null;

  // Remote campaign verification (fail closed if world campaign mismatches trusted context)
  if (isRemote && w) {
    if (!w.campaignId || !ctx.campaignId || ctx.campaignId !== w.campaignId) {
      return {
        ok: false,
        code: COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH,
        reason: 'Trusted campaignId "' + String(ctx.campaignId || '') + '" does not match active world campaign "' + String(w.campaignId || '') + '".'
      };
    }
  }

  // Remote safe-command allowlist (fail closed for unverified multi-player paths until AT-F04)
  if (isRemote && !REMOTE_SAFE_STRATEGY_COMMANDS.has(normalizedCmd.type)) {
    return {
      ok: false,
      code: COMMAND_ERROR_CODES.PRIVILEGE_DENIED,
      reason: 'Command "' + normalizedCmd.type + '" is not enabled for remote multi-player execution yet (AT-F04).'
    };
  }

  const cityRef = _acrResolveTargetRef(scope.cityId, payload.cityId, 'cityId');
  if (!cityRef.ok) return cityRef;
  let resolvedCityId = null;
  let effectiveCityRefId = cityRef.id;
  // Player-level CANCEL_BUILDING by queueItemId may omit cityId; infer target city from actor's own queue item
  if (!effectiveCityRefId && normalizedCmd.type === 'CMD_CANCEL_BUILDING' && payload.queueItemId && w && w.constructionQueues && Array.isArray(w.constructionQueues[actorId])) {
    const qMatch = w.constructionQueues[actorId].find(function(q) { return q && q.queueItemId === payload.queueItemId; });
    if (qMatch && qMatch.cityId) {
      effectiveCityRefId = qMatch.cityId;
    }
  }
  // DEPLOY_ARMY may pass payload.homeCityId as explicit origin city target
  if (!effectiveCityRefId && normalizedCmd.type === 'CMD_DEPLOY_ARMY' && typeof payload.homeCityId === 'string' && payload.homeCityId.trim()) {
    effectiveCityRefId = payload.homeCityId.trim();
  }
  const requiresCity = CITY_SCOPED_STRATEGY_COMMANDS.has(normalizedCmd.type);
  if (effectiveCityRefId || (requiresCity && w)) {
    const cityRes = resolveAuthoritativeCity(simHost.state, effectiveCityRefId, actorId, {
      remoteHost: isRemote,
      allowLocalPrimaryFallback: !isRemote
    });
    if (!cityRes.ok) {
      return { ok: false, code: cityRes.code, reason: cityRes.reason };
    }
    resolvedCityId = cityRes.city.id;
  }

  const heroRef = _acrResolveTargetRef(scope.heroId, payload.heroId, 'heroId');
  if (!heroRef.ok) return heroRef;
  if (heroRef.id) {
    const heroes = (w && Array.isArray(w.heroes)) ? w.heroes : [];
    const hero = heroes.find(function(h) { return h && h.id === heroRef.id; }) || null;
    if (!hero) {
      return { ok: false, code: COMMAND_ERROR_CODES.INVALID_SCOPE, reason: 'Scoped hero "' + heroRef.id + '" does not exist.' };
    }
    const explicitHeroOwner = hero.ownerPlayerId !== undefined ? hero.ownerPlayerId : hero.ownerId;
    if (explicitHeroOwner === null || (isRemote && !explicitHeroOwner)) {
      return { ok: false, code: COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH, reason: 'Hero "' + heroRef.id + '" lacks valid player ownership.' };
    }
    const heroOwner = explicitHeroOwner || (w && w.player && w.player.id) || getCanonicalPlayerId(simHost.state);
    if (heroOwner !== actorId) {
      return { ok: false, code: COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH, reason: 'Actor "' + actorId + '" does not own hero "' + heroRef.id + '".' };
    }
  }

  const unitRef = _acrResolveTargetRef(scope.unitId, payload.unitId, 'unitId');
  if (!unitRef.ok) return unitRef;
  if (unitRef.id) {
    const units = (w && w.overworld && Array.isArray(w.overworld.units)) ? w.overworld.units : [];
    const unit = units.find(function(u) { return u && u.id === unitRef.id; }) || null;
    if (!unit) {
      return { ok: false, code: COMMAND_ERROR_CODES.INVALID_SCOPE, reason: 'Scoped unit "' + unitRef.id + '" does not exist.' };
    }
    const explicitUnitOwner = unit.ownerPlayerId !== undefined ? unit.ownerPlayerId : unit.ownerId;
    if (explicitUnitOwner === null || (isRemote && !explicitUnitOwner)) {
      return { ok: false, code: COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH, reason: 'Unit "' + unitRef.id + '" lacks valid player ownership.' };
    }
    const unitOwner = explicitUnitOwner || (w && w.player && w.player.id) || getCanonicalPlayerId(simHost.state);
    if (unitOwner !== actorId) {
      return { ok: false, code: COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH, reason: 'Actor "' + actorId + '" does not own unit "' + unitRef.id + '".' };
    }
  }

  return { ok: true, resolvedCityId: resolvedCityId };
}

export function createAppCommandRouter(options) {
  const opts = options || {};
  const simHost = opts.simHost || null;
  const appContext = opts.appContext || null;
  const dungeonState = opts.dungeonState || null;
  const getDungeonHandlers = typeof opts.getDungeonHandlers === 'function' ? opts.getDungeonHandlers : function() { return opts.dungeonHandlers || {}; };
  const hostAllowPrivileged = opts.allowPrivilegedCommands === true;
  const isRemoteHost = Boolean(opts.remoteHost);

  function buildPlayerContext(overrides) {
    const ov = overrides || {};
    const campaignId = (simHost && simHost.state && simHost.state.world && simHost.state.world.campaignId) || ov.campaignId || null;
    const playerId = ov.playerId || (simHost && simHost.state ? getCanonicalPlayerId(simHost.state) : null);
    return createTrustedExecutionContext({
      playerId: playerId,
      role: ACTOR_ROLES.PLAYER,
      campaignId: campaignId,
      allowPrivilegedCommands: false,
      remoteHost: isRemoteHost,
      allowLocalSinglePlayerFallback: !isRemoteHost
    });
  }

  function buildDevOperatorContext(overrides) {
    const ov = overrides || {};
    const campaignId = (simHost && simHost.state && simHost.state.world && simHost.state.world.campaignId) || ov.campaignId || null;
    const playerId = ov.playerId || (simHost && simHost.state ? getCanonicalPlayerId(simHost.state) : null);
    return createTrustedExecutionContext({
      playerId: playerId,
      role: ACTOR_ROLES.DEV_OPERATOR,
      campaignId: campaignId,
      allowPrivilegedCommands: hostAllowPrivileged && ov.allowPrivilegedCommands !== false,
      remoteHost: isRemoteHost,
      allowLocalSinglePlayerFallback: !isRemoteHost
    });
  }

  function dispatch(untrustedRequest, explicitTrustedContext) {
    const trustedCtx = explicitTrustedContext !== undefined
      ? explicitTrustedContext
      : buildPlayerContext();

    const validation = normalizeAndValidateCommand(untrustedRequest, trustedCtx);
    if (!validation.ok) {
      if (validation.outcome && validation.outcome.domain === COMMAND_DOMAINS.PRIVILEGED) {
        recordPrivilegedAuditEntry({
          commandId: validation.outcome.commandId,
          type: untrustedRequest && untrustedRequest.type ? String(untrustedRequest.type) : 'unknown',
          actorPlayerId: (trustedCtx && trustedCtx.actor && trustedCtx.actor.playerId) || 'unknown',
          role: (trustedCtx && trustedCtx.actor && trustedCtx.actor.role) || 'unknown',
          ok: false,
          code: validation.outcome.code,
          simTimeMs: (simHost && simHost.state && simHost.state.world && simHost.state.world.clock) ? simHost.state.world.clock.simTimeMs : 0
        });
      }
      return validation.outcome;
    }

    const cmd = validation.normalized;

    // 1. Strategic Domain -> simHost.dispatch
    if (cmd.domain === COMMAND_DOMAINS.STRATEGY) {
      if (!simHost || typeof simHost.dispatch !== 'function') {
        return createCommandOutcome({
          ok: false,
          code: COMMAND_ERROR_CODES.HANDLER_UNAVAILABLE,
          reason: 'Strategic simHost is unavailable.',
          commandId: cmd.commandId,
          domain: COMMAND_DOMAINS.STRATEGY
        });
      }
      const scopeCheck = _acrValidateStrategyOwnershipAndScope(cmd, simHost);
      if (!scopeCheck.ok) {
        return createCommandOutcome({
          ok: false,
          code: scopeCheck.code,
          reason: scopeCheck.reason,
          commandId: cmd.commandId,
          domain: COMMAND_DOMAINS.STRATEGY
        });
      }
      const execPayload = (scopeCheck.resolvedCityId && !cmd.payload.cityId)
        ? Object.assign({}, cmd.payload, { cityId: scopeCheck.resolvedCityId })
        : cmd.payload;
      const res = simHost.dispatch({
        type: cmd.type,
        payload: execPayload,
        commandId: cmd.commandId,
        scope: cmd.scope,
        idempotencyKey: cmd.idempotencyKey,
        _auth: {
          actorPlayerId: cmd.actor.playerId,
          accountId: cmd.trustedContext ? cmd.trustedContext.accountId : null,
          resolvedCityId: scopeCheck.resolvedCityId || null,
          remoteHost: Boolean(cmd.trustedContext && cmd.trustedContext.remoteHost)
        }
      });
      if (!res || !res.ok) {
        return createCommandOutcome({
          ok: false,
          code: (res && res.code) || COMMAND_ERROR_CODES.EXECUTION_REJECTED,
          reason: (res && res.reason) || 'Strategic command rejected.',
          data: res && res.data !== undefined ? res.data : null,
          commandId: cmd.commandId,
          domain: COMMAND_DOMAINS.STRATEGY
        });
      }
      return createCommandOutcome({
        ok: true,
        code: COMMAND_ERROR_CODES.OK,
        data: res.data !== undefined ? res.data : null,
        commandId: cmd.commandId,
        domain: COMMAND_DOMAINS.STRATEGY
      });
    }

    // 2. Tactical Dungeon & Practice Hall Domain -> dungeonCommandBus
    if (cmd.domain === COMMAND_DOMAINS.DUNGEON) {
      return dispatchDungeonCommand(cmd, {
        appContext: appContext,
        dungeonState: dungeonState,
        handlers: getDungeonHandlers()
      });
    }

    // 3. Privileged Dev/Scenario Domain -> privilegedCommands
    if (cmd.domain === COMMAND_DOMAINS.PRIVILEGED) {
      return dispatchPrivilegedCommand(cmd, {
        simHost: simHost,
        appContext: appContext,
        dungeonState: dungeonState
      });
    }

    return createCommandOutcome({
      ok: false,
      code: COMMAND_ERROR_CODES.UNKNOWN_COMMAND_TYPE,
      reason: 'Unhandled command domain: ' + cmd.domain,
      commandId: cmd.commandId,
      domain: cmd.domain
    });
  }

  function dispatchAsPlayer(untrustedRequest) {
    return dispatch(untrustedRequest, buildPlayerContext());
  }

  function dispatchAsDevOperator(untrustedRequest) {
    return dispatch(untrustedRequest, buildDevOperatorContext());
  }

  return {
    dispatch: dispatch,
    dispatchAsPlayer: dispatchAsPlayer,
    dispatchAsDevOperator: dispatchAsDevOperator,
    buildPlayerContext: buildPlayerContext,
    buildDevOperatorContext: buildDevOperatorContext,
    getPrivilegedAuditLog: getPrivilegedAuditLog,
    isPrivilegedEnabled: function() { return hostAllowPrivileged; }
  };
}
