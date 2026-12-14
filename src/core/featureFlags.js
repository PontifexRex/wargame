// Lightweight Feature Flag Seam (AT-F02.2)
// Separates host-controlled capability flags from user presentation preferences and DEV_CONFIG_REGISTRY tuning.
// INVARIANT: No feature flag may weaken authorization, ownership, or fog/visibility invariants.
// Dev-tools visibility is NEVER a privilege grant (privileged ops always require dev_operator + allowPrivilegedCommands).

import { ACTOR_ROLES } from './commandContract.js';

export const FEATURE_FLAG_SCOPES = {
  HOST_CAPABILITY: 'host_capability',
  USER_PREFERENCE: 'user_preference',
  DEV_OVERRIDE: 'dev_override'
};

export const FEATURE_FLAG_REGISTRY = {
  dev_tools_enabled: {
    id: 'dev_tools_enabled',
    scope: FEATURE_FLAG_SCOPES.HOST_CAPABILITY,
    defaultLocal: true,
    defaultRemote: false,
    mutableByPlayer: false,
    affectsRules: false,
    description: 'Controls visibility of local developer UI panels. Never grants privileged command authorization.'
  },
  experimental_renderer_seam: {
    id: 'experimental_renderer_seam',
    scope: FEATURE_FLAG_SCOPES.HOST_CAPABILITY,
    defaultLocal: false,
    defaultRemote: false,
    mutableByPlayer: false,
    affectsRules: false,
    description: 'Host-controlled opt-in for AT-F03 projection-driven renderer feasibility prototypes.'
  },
  remote_backend_authority: {
    id: 'remote_backend_authority',
    scope: FEATURE_FLAG_SCOPES.HOST_CAPABILITY,
    defaultLocal: false,
    defaultRemote: true,
    mutableByPlayer: false,
    affectsRules: false,
    description: 'Explicit opt-in for AT-F04.1 remote authoritative backend mode (default local; zero silent local fallback).'
  }
};

export function isKnownFeatureFlag(flagId) {
  return typeof flagId === 'string' && Object.prototype.hasOwnProperty.call(FEATURE_FLAG_REGISTRY, flagId);
}

export function createFeatureFlagStore(options) {
  const opts = options || {};
  const remoteHost = Boolean(opts.remoteHost);
  const hostOverrides = {};
  const campaignPins = (opts.campaignPins && typeof opts.campaignPins === 'object') ? Object.assign({}, opts.campaignPins) : {};

  if (opts.initialFlags && typeof opts.initialFlags === 'object') {
    const keys = Object.keys(opts.initialFlags);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (isKnownFeatureFlag(k) && typeof opts.initialFlags[k] === 'boolean') {
        hostOverrides[k] = opts.initialFlags[k];
      }
    }
  }

  function resolveFlag(flagId, campaignVersion) {
    if (!isKnownFeatureFlag(flagId)) {
      return { ok: false, known: false, enabled: false, reason: 'Unknown feature flag "' + String(flagId || '') + '".' };
    }
    const def = FEATURE_FLAG_REGISTRY[flagId];
    if (Object.prototype.hasOwnProperty.call(hostOverrides, flagId)) {
      return { ok: true, known: true, enabled: Boolean(hostOverrides[flagId]), source: 'host_override' };
    }
    if (campaignVersion && campaignPins[campaignVersion] && Object.prototype.hasOwnProperty.call(campaignPins[campaignVersion], flagId)) {
      return { ok: true, known: true, enabled: Boolean(campaignPins[campaignVersion][flagId]), source: 'campaign_pin' };
    }
    const defVal = remoteHost ? def.defaultRemote : def.defaultLocal;
    return { ok: true, known: true, enabled: Boolean(defVal), source: remoteHost ? 'default_remote' : 'default_local' };
  }

  function isEnabled(flagId, campaignVersion) {
    const res = resolveFlag(flagId, campaignVersion);
    return Boolean(res.ok && res.enabled);
  }

  function setHostFlag(flagId, value, trustedContext) {
    if (!trustedContext || !trustedContext.actor || trustedContext.actor.role !== ACTOR_ROLES.DEV_OPERATOR || trustedContext.allowPrivilegedCommands !== true) {
      return { ok: false, code: 'PRIVILEGE_DENIED', reason: 'Feature flags are host-controlled; player mutation is denied.' };
    }
    if (!isKnownFeatureFlag(flagId)) {
      return { ok: false, code: 'INVALID_PAYLOAD', reason: 'Unknown feature flag "' + String(flagId || '') + '".' };
    }
    if (typeof value !== 'boolean') {
      return { ok: false, code: 'INVALID_PAYLOAD', reason: 'Feature flag value must be a boolean.' };
    }
    hostOverrides[flagId] = value;
    return { ok: true, code: 'OK', flagId: flagId, enabled: value };
  }

  function getSnapshot(campaignVersion) {
    const out = {};
    const keys = Object.keys(FEATURE_FLAG_REGISTRY);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      out[k] = isEnabled(k, campaignVersion);
    }
    return out;
  }

  return {
    isEnabled: isEnabled,
    resolveFlag: resolveFlag,
    setHostFlag: setHostFlag,
    getSnapshot: getSnapshot
  };
}
