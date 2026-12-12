// Scoped Settings Registry, Nearest-Ancestor Resolver & Deterministic Contribution Helper (MCF-02B WP-A)
// Implements MC-002 / MC-036 / SIM-01:
// - Typed setting definitions with separate editability vs optimization-eligibility metadata.
// - Nearest applicable explicit override along universe -> world -> realm -> alliance -> player -> city -> building -> entity.
// - Strict distinction between absent (undefined) and explicit 0 / false / empty valid set [].
// - Explicit null permitted only when allowNull === true; ambiguous parent paths rejected fail-closed.
// - Architectural invariants are non-configurable and explicitly rejected on write.
// - No universal rules engine, no general-purpose editor, no client-supplied rule overrides.

export const SCOPE_HIERARCHY = [
  'universe',
  'world',
  'realm',
  'alliance',
  'player',
  'city',
  'building',
  'entity'
];

export const SETTING_TYPES = {
  NUMBER: 'number',
  INTEGER: 'integer',
  BOOLEAN: 'boolean',
  ENUM: 'enum',
  SET: 'set'
};

export const OPTIMIZATION_CLASSES = {
  LOCKED: 'locked',
  FIXED: 'fixed',
  TUNABLE: 'tunable',
  EXPERIMENTAL: 'experimental',
  DERIVED: 'derived'
};

// Architectural invariants enforced in code; never editable via configuration.
export const NON_CONFIGURABLE_INVARIANTS = [
  'ownership_enforcement',
  'resource_conservation',
  'single_civic_identity',
  'fail_closed_scope_authority',
  'loot_security_persistence',
  'no_silent_inventory_redirect'
];

export const SCOPED_SETTING_DEFINITIONS = [
  {
    key: 'construction_queue_max_slots',
    type: SETTING_TYPES.INTEGER,
    min: 1,
    max: 12,
    units: 'slots',
    defaultValue: 3,
    allowNull: false,
    applicableScopes: ['universe', 'world', 'player'],
    description: 'Maximum total construction jobs (active + pending) in a player construction queue.',
    editability: { authoritativeOnly: true, devConsole: true, devPortal: true, playerOptions: false },
    optimization: { eligibility: OPTIMIZATION_CLASSES.TUNABLE, min: 1, max: 8 }
  },
  {
    key: 'construction_queue_max_concurrency',
    type: SETTING_TYPES.INTEGER,
    min: 1,
    max: 4,
    units: 'jobs',
    defaultValue: 1,
    allowNull: false,
    applicableScopes: ['universe', 'world', 'player'],
    description: 'Maximum simultaneously active construction jobs in a player construction queue.',
    editability: { authoritativeOnly: true, devConsole: true, devPortal: true, playerOptions: false },
    optimization: { eligibility: OPTIMIZATION_CLASSES.TUNABLE, min: 1, max: 3 }
  },
  {
    key: 'city_crafting_queue_max_active',
    type: SETTING_TYPES.INTEGER,
    min: 1,
    max: 4,
    units: 'jobs',
    defaultValue: 1,
    allowNull: false,
    applicableScopes: ['universe', 'world', 'player', 'city'],
    description: 'Maximum simultaneously active bulk crafting/processing jobs in a city shared crafting queue.',
    editability: { authoritativeOnly: true, devConsole: true, devPortal: false, playerOptions: false },
    optimization: { eligibility: OPTIMIZATION_CLASSES.TUNABLE, min: 1, max: 2 }
  },
  {
    key: 'city_crafting_queue_max_pending',
    type: SETTING_TYPES.INTEGER,
    min: 0,
    max: 20,
    units: 'jobs',
    defaultValue: 5,
    allowNull: false,
    applicableScopes: ['universe', 'world', 'player', 'city'],
    description: 'Maximum pending bulk crafting/processing jobs in a city shared crafting queue.',
    editability: { authoritativeOnly: true, devConsole: true, devPortal: false, playerOptions: false },
    optimization: { eligibility: OPTIMIZATION_CLASSES.TUNABLE, min: 0, max: 10 }
  },
  {
    key: 'smeltery_batch_duration_ms',
    type: SETTING_TYPES.INTEGER,
    min: 1,
    max: 3600000,
    units: 'ms',
    defaultValue: null,
    allowNull: true,
    applicableScopes: ['universe', 'world', 'player', 'city', 'building'],
    description: 'Optional test/fixture scoped override for Smeltery per-unit duration in ms. Production default null uses MC-D1.3 level-scaled formula 60s * quantity / 1.32^(L-1).',
    editability: { authoritativeOnly: true, devConsole: true, devPortal: false, playerOptions: false },
    optimization: { eligibility: OPTIMIZATION_CLASSES.EXPERIMENTAL, min: 1000, max: 300000 }
  },
  {
    key: 'player_expansion_allowance_override',
    type: SETTING_TYPES.INTEGER,
    min: 1,
    max: 20,
    units: 'cities',
    defaultValue: null,
    allowNull: true,
    applicableScopes: ['universe', 'world', 'player'],
    description: 'Optional test/fixture scoped override for player expansion allowance (null uses production default 1 + Expansion I research bonus).',
    editability: { authoritativeOnly: true, devConsole: true, devPortal: false, playerOptions: false },
    optimization: { eligibility: OPTIMIZATION_CLASSES.EXPERIMENTAL, min: 1, max: 10 }
  },
  {
    key: 'city_crafting_active_cancel_refund_ratio',
    type: SETTING_TYPES.NUMBER,
    min: 0,
    max: 1,
    units: 'ratio',
    defaultValue: 0.5,
    allowNull: false,
    applicableScopes: ['universe', 'world', 'player', 'city'],
    description: 'Fraction of locked material inputs refunded when voluntarily cancelling an active city crafting job.',
    editability: { authoritativeOnly: true, devConsole: true, devPortal: false, playerOptions: false },
    optimization: { eligibility: OPTIMIZATION_CLASSES.TUNABLE, min: 0, max: 1 }
  },
  {
    key: 'demolish_salvage_ratio',
    type: SETTING_TYPES.NUMBER,
    min: 0,
    max: 1,
    units: 'ratio',
    defaultValue: 0.35,
    allowNull: false,
    applicableScopes: ['universe', 'world', 'player', 'city'],
    description: 'Fraction of building upgrade cost salvaged upon voluntary demolition.',
    editability: { authoritativeOnly: true, devConsole: true, devPortal: false, playerOptions: false },
    optimization: { eligibility: OPTIMIZATION_CLASSES.TUNABLE, min: 0, max: 0.75 }
  },
  {
    key: 'city_building_max_per_type_override',
    type: SETTING_TYPES.INTEGER,
    min: 1,
    max: 20,
    units: 'buildings',
    defaultValue: null,
    allowNull: true,
    applicableScopes: ['universe', 'world', 'player', 'city', 'building'],
    description: 'Optional scoped override for per-city building count limit (null falls back to catalog definition).',
    editability: { authoritativeOnly: true, devConsole: true, devPortal: false, playerOptions: false },
    optimization: { eligibility: OPTIMIZATION_CLASSES.TUNABLE, min: 1, max: 10 }
  },
  {
    key: 'city_passive_production_enabled',
    type: SETTING_TYPES.BOOLEAN,
    defaultValue: true,
    allowNull: false,
    applicableScopes: ['universe', 'world', 'player', 'city'],
    description: 'Enables or pauses passive resource tick production for the scoped context.',
    editability: { authoritativeOnly: true, devConsole: true, devPortal: false, playerOptions: false },
    optimization: { eligibility: OPTIMIZATION_CLASSES.FIXED }
  },
  {
    key: 'city_crafting_scheduling_mode',
    type: SETTING_TYPES.ENUM,
    allowedValues: ['sequential'],
    defaultValue: 'sequential',
    allowNull: false,
    applicableScopes: ['universe', 'world', 'city'],
    description: 'Pending scheduling discipline for the shared city crafting queue (strict sequential default per MC-004).',
    editability: { authoritativeOnly: true, devConsole: false, devPortal: false, playerOptions: false },
    optimization: { eligibility: OPTIMIZATION_CLASSES.LOCKED }
  },
  {
    key: 'city_allowed_bulk_recipes',
    type: SETTING_TYPES.SET,
    allowedValues: ['smelt_ingots'],
    defaultValue: ['smelt_ingots'],
    allowNull: false,
    applicableScopes: ['universe', 'world', 'player', 'city'],
    description: 'Set of bulk crafting recipe IDs enabled for scheduled city crafting (empty set [] disables all).',
    editability: { authoritativeOnly: true, devConsole: true, devPortal: false, playerOptions: false },
    optimization: { eligibility: OPTIMIZATION_CLASSES.TUNABLE }
  },
  {
    key: 'research_queue_capacity',
    type: SETTING_TYPES.INTEGER,
    min: 1,
    max: 5,
    units: 'slots',
    defaultValue: 1,
    allowNull: false,
    applicableScopes: ['universe', 'world', 'player'],
    legacyConfigKey: 'research_queue_capacity',
    description: 'Concurrent active Personal Research slots per player.',
    editability: { authoritativeOnly: true, devConsole: true, devPortal: true, playerOptions: false },
    optimization: { eligibility: OPTIMIZATION_CLASSES.TUNABLE, min: 1, max: 3 }
  },
  {
    key: 'training_queue_capacity',
    type: SETTING_TYPES.INTEGER,
    min: 1,
    max: 5,
    units: 'slots',
    defaultValue: 1,
    allowNull: false,
    applicableScopes: ['universe', 'world', 'player'],
    legacyConfigKey: 'training_queue_capacity',
    description: 'Concurrent active Hero Training slots per player.',
    editability: { authoritativeOnly: true, devConsole: true, devPortal: true, playerOptions: false },
    optimization: { eligibility: OPTIMIZATION_CLASSES.TUNABLE, min: 1, max: 3 }
  },
  {
    key: 'cancel_refund_ratio',
    type: SETTING_TYPES.NUMBER,
    min: 0,
    max: 1,
    units: 'ratio',
    defaultValue: 0.5,
    allowNull: false,
    applicableScopes: ['universe', 'world', 'player'],
    legacyConfigKey: 'cancel_refund_ratio',
    description: 'Fraction of locked costs refunded when cancelling an active Research item.',
    editability: { authoritativeOnly: true, devConsole: true, devPortal: true, playerOptions: false },
    optimization: { eligibility: OPTIMIZATION_CLASSES.TUNABLE, min: 0, max: 1 }
  }
];

const _defsByKey = {};
for (let i = 0; i < SCOPED_SETTING_DEFINITIONS.length; i++) {
  _defsByKey[SCOPED_SETTING_DEFINITIONS[i].key] = SCOPED_SETTING_DEFINITIONS[i];
}

export function getScopedSettingDefinition(key) {
  if (typeof key !== 'string') return null;
  return _defsByKey[key] || null;
}

export function listScopedSettingDefinitions() {
  return SCOPED_SETTING_DEFINITIONS.map(function(d) {
    return Object.assign({}, d, {
      applicableScopes: d.applicableScopes.slice(),
      allowedValues: Array.isArray(d.allowedValues) ? d.allowedValues.slice() : undefined,
      defaultValue: Array.isArray(d.defaultValue) ? d.defaultValue.slice() : d.defaultValue,
      editability: Object.assign({}, d.editability),
      optimization: Object.assign({}, d.optimization)
    });
  });
}

export function isNonConfigurableInvariant(key) {
  return typeof key === 'string' && NON_CONFIGURABLE_INVARIANTS.indexOf(key) !== -1;
}

export function validateSettingValue(def, value) {
  if (!def) {
    return { ok: false, code: 'UNKNOWN_SETTING', reason: 'Unknown setting definition.' };
  }
  if (value === undefined) {
    return { ok: false, code: 'INVALID_VALUE', reason: 'Setting value cannot be undefined; use clear:true to remove an override.' };
  }
  if (value === null) {
    if (def.allowNull === true) {
      return { ok: true, value: null };
    }
    return { ok: false, code: 'NULL_NOT_PERMITTED', reason: 'Setting "' + def.key + '" does not allow null.' };
  }

  if (def.type === SETTING_TYPES.BOOLEAN) {
    if (typeof value !== 'boolean') {
      return { ok: false, code: 'INVALID_TYPE', reason: 'Setting "' + def.key + '" requires a boolean value.' };
    }
    return { ok: true, value: value };
  }

  if (def.type === SETTING_TYPES.INTEGER) {
    if (typeof value !== 'number' || !isFinite(value) || Math.floor(value) !== value) {
      return { ok: false, code: 'INVALID_TYPE', reason: 'Setting "' + def.key + '" requires an integer value.' };
    }
    if (typeof def.min === 'number' && value < def.min) {
      return { ok: false, code: 'OUT_OF_RANGE', reason: 'Setting "' + def.key + '" must be >= ' + def.min + '.' };
    }
    if (typeof def.max === 'number' && value > def.max) {
      return { ok: false, code: 'OUT_OF_RANGE', reason: 'Setting "' + def.key + '" must be <= ' + def.max + '.' };
    }
    return { ok: true, value: value };
  }

  if (def.type === SETTING_TYPES.NUMBER) {
    if (typeof value !== 'number' || !isFinite(value)) {
      return { ok: false, code: 'INVALID_TYPE', reason: 'Setting "' + def.key + '" requires a finite numeric value.' };
    }
    if (typeof def.min === 'number' && value < def.min) {
      return { ok: false, code: 'OUT_OF_RANGE', reason: 'Setting "' + def.key + '" must be >= ' + def.min + '.' };
    }
    if (typeof def.max === 'number' && value > def.max) {
      return { ok: false, code: 'OUT_OF_RANGE', reason: 'Setting "' + def.key + '" must be <= ' + def.max + '.' };
    }
    return { ok: true, value: value };
  }

  if (def.type === SETTING_TYPES.ENUM) {
    if (typeof value !== 'string' || !Array.isArray(def.allowedValues) || def.allowedValues.indexOf(value) === -1) {
      return { ok: false, code: 'INVALID_ENUM', reason: 'Setting "' + def.key + '" must be one of: ' + (def.allowedValues || []).join(', ') };
    }
    return { ok: true, value: value };
  }

  if (def.type === SETTING_TYPES.SET) {
    if (!Array.isArray(value)) {
      return { ok: false, code: 'INVALID_TYPE', reason: 'Setting "' + def.key + '" requires an array/set value.' };
    }
    const seen = {};
    const dedup = [];
    for (let i = 0; i < value.length; i++) {
      const entry = value[i];
      if (typeof entry !== 'string') {
        return { ok: false, code: 'INVALID_SET_MEMBER', reason: 'Setting "' + def.key + '" set members must be strings.' };
      }
      if (Array.isArray(def.allowedValues) && def.allowedValues.indexOf(entry) === -1) {
        return { ok: false, code: 'INVALID_SET_MEMBER', reason: 'Member "' + entry + '" is not permitted for "' + def.key + '".' };
      }
      if (!seen[entry]) {
        seen[entry] = true;
        dedup.push(entry);
      }
    }
    return { ok: true, value: dedup };
  }

  return { ok: false, code: 'UNSUPPORTED_TYPE', reason: 'Unsupported setting type: ' + String(def.type) };
}

export function validateScopePath(scopePath) {
  if (scopePath === undefined || scopePath === null) {
    return { ok: true, normalized: {} };
  }
  if (typeof scopePath !== 'object' || Array.isArray(scopePath)) {
    return { ok: false, code: 'INVALID_SCOPE_PATH', reason: 'Scope path must be a plain object mapping scope names to single IDs.' };
  }
  const normalized = {};
  const keys = Object.keys(scopePath);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (SCOPE_HIERARCHY.indexOf(k) === -1) {
      return { ok: false, code: 'UNKNOWN_SCOPE', reason: 'Unknown scope level "' + k + '".' };
    }
    const raw = scopePath[k];
    if (raw === undefined || raw === null || raw === '') continue;
    if (Array.isArray(raw)) {
      return { ok: false, code: 'AMBIGUOUS_SCOPE_PATH', reason: 'Ambiguous scope path: multiple candidate IDs supplied for scope "' + k + '".' };
    }
    if (typeof raw !== 'string') {
      return { ok: false, code: 'INVALID_SCOPE_ID', reason: 'Scope "' + k + '" ID must be a non-empty string.' };
    }
    const trimmed = raw.trim();
    if (!trimmed) continue;
    normalized[k] = trimmed;
  }
  return { ok: true, normalized: normalized };
}

export function buildScopeStorageKey(scope, scopeId) {
  return String(scope) + ':' + String(scopeId);
}

export function ensureScopedSettingsStore(state) {
  if (!state || !state.world) return { overrides: {} };
  if (!state.world.scopedSettings || typeof state.world.scopedSettings !== 'object') {
    state.world.scopedSettings = { overrides: {} };
  }
  if (!state.world.scopedSettings.overrides || typeof state.world.scopedSettings.overrides !== 'object') {
    state.world.scopedSettings.overrides = {};
  }
  return state.world.scopedSettings;
}

export function setScopedSettingValue(state, params) {
  const p = params || {};
  const key = typeof p.key === 'string' ? p.key.trim() : '';
  if (!p.authorized) {
    return { ok: false, code: 'UNAUTHORIZED_WRITE', reason: 'Authoritative privilege is required to modify scoped settings.' };
  }
  if (isNonConfigurableInvariant(key)) {
    return { ok: false, code: 'INVARIANT_NOT_CONFIGURABLE', reason: 'Architectural invariant "' + key + '" is enforced in code and cannot be configured.' };
  }
  const def = getScopedSettingDefinition(key);
  if (!def) {
    return { ok: false, code: 'UNKNOWN_SETTING', reason: 'Unknown scoped setting "' + key + '".' };
  }
  if (p.sourceInterface !== undefined && p.sourceInterface !== null) {
    const allowedIfaces = ['playerOptions', 'devPortal', 'devConsole', 'system'];
    if (typeof p.sourceInterface !== 'string' || allowedIfaces.indexOf(p.sourceInterface) === -1) {
      return { ok: false, code: 'INVALID_SOURCE_INTERFACE', reason: 'Unknown sourceInterface "' + String(p.sourceInterface) + '".' };
    }
  }
  if (p.sourceInterface === 'playerOptions' && (!def.editability || !def.editability.playerOptions)) {
    return { ok: false, code: 'INTERFACE_NOT_EDITABLE', reason: 'Setting "' + key + '" is not editable from player options.' };
  }
  if (p.sourceInterface === 'devPortal' && (!def.editability || !def.editability.devPortal)) {
    return { ok: false, code: 'INTERFACE_NOT_EDITABLE', reason: 'Setting "' + key + '" is not editable from Dev Portal.' };
  }
  if (p.sourceInterface === 'devConsole' && (!def.editability || !def.editability.devConsole)) {
    return { ok: false, code: 'INTERFACE_NOT_EDITABLE', reason: 'Setting "' + key + '" is locked and cannot be edited from Dev Console.' };
  }

  const scope = typeof p.scope === 'string' ? p.scope.trim() : '';
  if (SCOPE_HIERARCHY.indexOf(scope) === -1) {
    return { ok: false, code: 'UNKNOWN_SCOPE', reason: 'Unknown scope "' + scope + '".' };
  }
  if (def.applicableScopes.indexOf(scope) === -1) {
    return { ok: false, code: 'SCOPE_NOT_APPLICABLE', reason: 'Scope "' + scope + '" is not applicable to setting "' + key + '" (allowed: ' + def.applicableScopes.join(', ') + ').' };
  }
  if (typeof p.scopeId !== 'string' || !p.scopeId.trim()) {
    return { ok: false, code: 'INVALID_SCOPE_ID', reason: 'A non-empty scopeId is required for scope "' + scope + '".' };
  }

  const store = ensureScopedSettingsStore(state);
  const bucketKey = buildScopeStorageKey(scope, p.scopeId.trim());

  if (p.clear === true) {
    if (store.overrides[bucketKey] && Object.prototype.hasOwnProperty.call(store.overrides[bucketKey], key)) {
      delete store.overrides[bucketKey][key];
      if (Object.keys(store.overrides[bucketKey]).length === 0) {
        delete store.overrides[bucketKey];
      }
    }
    return { ok: true, cleared: true, key: key, scope: scope, scopeId: p.scopeId.trim() };
  }

  const valCheck = validateSettingValue(def, p.value);
  if (!valCheck.ok) return valCheck;

  if (!store.overrides[bucketKey]) {
    store.overrides[bucketKey] = {};
  }
  store.overrides[bucketKey][key] = Array.isArray(valCheck.value) ? valCheck.value.slice() : valCheck.value;
  return {
    ok: true,
    key: key,
    scope: scope,
    scopeId: p.scopeId.trim(),
    value: Array.isArray(valCheck.value) ? valCheck.value.slice() : valCheck.value
  };
}

export function resolveScopedSetting(state, key, scopePath) {
  if (isNonConfigurableInvariant(key)) {
    return { ok: false, code: 'INVARIANT_NOT_CONFIGURABLE', reason: 'Architectural invariant "' + key + '" is not a configurable setting.' };
  }
  const def = getScopedSettingDefinition(key);
  if (!def) {
    return { ok: false, code: 'UNKNOWN_SETTING', reason: 'Unknown scoped setting "' + String(key || '') + '".' };
  }
  const pathCheck = validateScopePath(scopePath);
  if (!pathCheck.ok) {
    return pathCheck;
  }
  const normPath = pathCheck.normalized;

  // Reject any scope level explicitly supplied in scopePath that is NOT applicable ONLY when caller tries to
  // force an unsupported context? No: unused/broader scopes in a shared context object (e.g. passing { world, player, city }
  // when resolving a player-scoped setting) are safely skipped along def.applicableScopes!
  // Walk applicableScopes from most-specific to least-specific (nearest applicable explicit override wins).
  const overrides = (state && state.world && state.world.scopedSettings && state.world.scopedSettings.overrides)
    ? state.world.scopedSettings.overrides
    : {};

  for (let i = def.applicableScopes.length - 1; i >= 0; i--) {
    const sc = def.applicableScopes[i];
    const scId = normPath[sc];
    if (!scId) continue;
    const bucketKey = buildScopeStorageKey(sc, scId);
    const bucket = overrides[bucketKey];
    if (bucket && Object.prototype.hasOwnProperty.call(bucket, key)) {
      const candidate = bucket[key];
      const vCheck = validateSettingValue(def, candidate);
      if (vCheck.ok) {
        return {
          ok: true,
          key: key,
          value: Array.isArray(vCheck.value) ? vCheck.value.slice() : vCheck.value,
          sourceScope: sc,
          sourceId: scId,
          isDefault: false,
          definition: def
        };
      }
    }
  }

  // Bridge legacy flat progression.configOverrides at world scope if applicable
  if (def.legacyConfigKey && state && state.world && state.world.progression && state.world.progression.configOverrides) {
    const legOverrides = state.world.progression.configOverrides;
    if (Object.prototype.hasOwnProperty.call(legOverrides, def.legacyConfigKey)) {
      const legVal = legOverrides[def.legacyConfigKey];
      const legCheck = validateSettingValue(def, legVal);
      if (legCheck.ok) {
        return {
          ok: true,
          key: key,
          value: Array.isArray(legCheck.value) ? legCheck.value.slice() : legCheck.value,
          sourceScope: 'world',
          sourceId: normPath.world || 'default',
          isDefault: false,
          bridgedLegacy: true,
          definition: def
        };
      }
    }
  }

  return {
    ok: true,
    key: key,
    value: Array.isArray(def.defaultValue) ? def.defaultValue.slice() : def.defaultValue,
    sourceScope: 'default',
    sourceId: null,
    isDefault: true,
    definition: def
  };
}

export function getEffectiveScopedValue(state, key, scopePath, fallbackValue) {
  const res = resolveScopedSetting(state, key, scopePath);
  if (res && res.ok) return res.value;
  return fallbackValue;
}

// Deterministic mechanic-specific contribution & cap evaluator (MC-036).
// Supports explicit stage ordering: additiveBefore -> multiplicative -> additiveAfter -> final cap -> rounding.
// Individual contributions may declare min/max caps; each stage may declare a group cap; final output may declare min/max.
export function evaluateCappedContributions(baseValue, contributions, options) {
  const base = (typeof baseValue === 'number' && isFinite(baseValue)) ? baseValue : 0;
  const list = Array.isArray(contributions) ? contributions : [];
  const opts = options || {};

  let addBeforeTotal = 0;
  let multTotal = 1.0;
  let addAfterTotal = 0;
  const applied = [];

  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (!c || typeof c.value !== 'number' || !isFinite(c.value)) continue;
    let clamped = c.value;
    if (typeof c.min === 'number' && clamped < c.min) clamped = c.min;
    if (typeof c.max === 'number' && clamped > c.max) clamped = c.max;
    const stage = c.stage || 'additiveBefore';
    if (stage === 'additiveBefore') {
      addBeforeTotal += clamped;
    } else if (stage === 'multiplicative') {
      multTotal *= clamped;
    } else if (stage === 'additiveAfter') {
      addAfterTotal += clamped;
    }
    applied.push({
      id: c.id || ('contrib_' + i),
      source: c.source || 'mechanic',
      stage: stage,
      raw: c.value,
      clamped: clamped
    });
  }

  if (typeof opts.addBeforeMin === 'number' && addBeforeTotal < opts.addBeforeMin) addBeforeTotal = opts.addBeforeMin;
  if (typeof opts.addBeforeMax === 'number' && addBeforeTotal > opts.addBeforeMax) addBeforeTotal = opts.addBeforeMax;
  if (typeof opts.multMin === 'number' && multTotal < opts.multMin) multTotal = opts.multMin;
  if (typeof opts.multMax === 'number' && multTotal > opts.multMax) multTotal = opts.multMax;
  if (typeof opts.addAfterMin === 'number' && addAfterTotal < opts.addAfterMin) addAfterTotal = opts.addAfterMin;
  if (typeof opts.addAfterMax === 'number' && addAfterTotal > opts.addAfterMax) addAfterTotal = opts.addAfterMax;

  const afterAddBefore = base + addBeforeTotal;
  const afterMult = afterAddBefore * multTotal;
  let rawFinal = afterMult + addAfterTotal;

  if (typeof opts.finalMin === 'number' && rawFinal < opts.finalMin) rawFinal = opts.finalMin;
  if (typeof opts.finalMax === 'number' && rawFinal > opts.finalMax) rawFinal = opts.finalMax;

  let finalValue = rawFinal;
  if (opts.rounding === 'floor') finalValue = Math.floor(rawFinal);
  else if (opts.rounding === 'ceil') finalValue = Math.ceil(rawFinal);
  else if (opts.rounding === 'round') finalValue = Math.round(rawFinal);
  else if (opts.rounding === 'fixed5') finalValue = Math.round(rawFinal * 100000) / 100000;

  return {
    baseValue: base,
    addBeforeTotal: addBeforeTotal,
    multTotal: multTotal,
    addAfterTotal: addAfterTotal,
    rawFinal: rawFinal,
    finalValue: finalValue,
    applied: applied
  };
}
