// =============================================================================
// ACC-01: PROGRESSION ACCELERATOR ITEMS & SHARED DURATION FORMATTER
// Extensible, player-scoped consumable stacks keyed by (category, durationSec).
// Strictly ES2017-compatible so both Node/Vite and legacy Chakra bundles share
// identical rules and save/load parity.
// =============================================================================

export const ACCELERATOR_CATEGORIES = {
  CONSTRUCTION: 'construction',
  RESEARCH: 'research',
  MILITARY_TRAINING: 'military_training',
  UNIVERSAL: 'universal'
};

export const VALID_ACCELERATOR_CATEGORIES = [
  ACCELERATOR_CATEGORIES.CONSTRUCTION,
  ACCELERATOR_CATEGORIES.RESEARCH,
  ACCELERATOR_CATEGORIES.MILITARY_TRAINING,
  ACCELERATOR_CATEGORIES.UNIVERSAL
];

// Increment A enabled active construction build/upgrade jobs only.
// Increment B enables construction, civilization research, and atomic military_training targets on this exact same model.
export const ACCELERATOR_SUPPORTED_TARGETS_INC_A = [
  ACCELERATOR_CATEGORIES.CONSTRUCTION
];

export const ACCELERATOR_SUPPORTED_TARGETS_INC_B = [
  ACCELERATOR_CATEGORIES.CONSTRUCTION,
  ACCELERATOR_CATEGORIES.RESEARCH,
  ACCELERATOR_CATEGORIES.MILITARY_TRAINING
];

// Stable lifetime entitlement key (independent of package configVersion and stack balances)
export const ACCELERATOR_ENTITLEMENT_KEY = 'acc_initial_grant_v1';

export const MAX_ACCELERATOR_DURATION_SEC = 2592000; // 30 days
export const MAX_ACCELERATOR_GRANT_QTY = 10000;
export const MAX_ACCELERATOR_USE_QTY = 1000;

// Provisional starting package configuration (ACC-01 §3: 88 items, 1,000 nominal minutes)
// Editable configuration: changing this affects future new-player entitlements only.
export const DEFAULT_ACCELERATOR_STARTING_PACKAGE = {
  configVersion: 'acc-pkg-v0.1',
  items: [
    { category: ACCELERATOR_CATEGORIES.CONSTRUCTION, durationSec: 60, quantity: 20 },
    { category: ACCELERATOR_CATEGORIES.CONSTRUCTION, durationSec: 300, quantity: 20 },
    { category: ACCELERATOR_CATEGORIES.CONSTRUCTION, durationSec: 900, quantity: 10 },
    { category: ACCELERATOR_CATEGORIES.CONSTRUCTION, durationSec: 3600, quantity: 5 },
    { category: ACCELERATOR_CATEGORIES.RESEARCH, durationSec: 300, quantity: 10 },
    { category: ACCELERATOR_CATEGORIES.RESEARCH, durationSec: 900, quantity: 5 },
    { category: ACCELERATOR_CATEGORIES.MILITARY_TRAINING, durationSec: 300, quantity: 10 },
    { category: ACCELERATOR_CATEGORIES.MILITARY_TRAINING, durationSec: 900, quantity: 5 },
    { category: ACCELERATOR_CATEGORIES.UNIVERSAL, durationSec: 3600, quantity: 3 }
  ]
};

export function isValidAcceleratorCategory(category) {
  return typeof category === 'string' && VALID_ACCELERATOR_CATEGORIES.indexOf(category) !== -1;
}

export function makeAcceleratorItemKey(category, durationSec) {
  return 'acc:' + String(category) + ':' + String(Math.floor(Number(durationSec)));
}

export function formatDurationDHMS(ms) {
  const totalSec = Math.max(0, Math.ceil(Number(ms || 0) / 1000));
  const days = Math.floor(totalSec / 86400);
  const remAfterDays = totalSec % 86400;
  const hours = Math.floor(remAfterDays / 3600);
  const remAfterHours = remAfterDays % 3600;
  const mins = Math.floor(remAfterHours / 60);
  const secs = remAfterHours % 60;
  const pad2 = function(n) { return n < 10 ? ('0' + n) : String(n); };
  if (days > 0) {
    return days + 'd:' + pad2(hours) + 'h:' + pad2(mins) + 'm:' + pad2(secs) + 's';
  }
  if (hours > 0) {
    return hours + 'h:' + pad2(mins) + 'm:' + pad2(secs) + 's';
  }
  if (mins > 0) {
    return mins + 'm:' + pad2(secs) + 's';
  }
  return secs + 's';
}

export function formatAcceleratorDurationShort(durationSec) {
  const sec = Math.max(1, Math.floor(Number(durationSec || 0)));
  if (sec % 86400 === 0) return (sec / 86400) + 'd';
  if (sec % 3600 === 0) return (sec / 3600) + 'h';
  if (sec % 60 === 0) return (sec / 60) + 'm';
  return sec + 's';
}

export function formatAcceleratorLabel(category, durationSec) {
  const catNames = {
    construction: 'Construction',
    research: 'Research',
    military_training: 'Military Training',
    universal: 'Universal'
  };
  const label = catNames[category] || String(category || 'Accelerator');
  return label + ' Speedup (' + formatAcceleratorDurationShort(durationSec) + ')';
}

export function validateAcceleratorItemSpec(spec, maxQty) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    return { ok: false, code: 'INVALID_PAYLOAD', reason: 'Accelerator item entry must be an object.' };
  }
  const category = typeof spec.category === 'string' ? spec.category.trim() : '';
  if (!isValidAcceleratorCategory(category)) {
    return { ok: false, code: 'INVALID_PAYLOAD', reason: 'Invalid accelerator category: "' + String(spec.category) + '".' };
  }
  const durationSec = Number(spec.durationSec);
  if (!Number.isInteger(durationSec) || durationSec < 1 || durationSec > MAX_ACCELERATOR_DURATION_SEC) {
    return {
      ok: false,
      code: 'INVALID_PAYLOAD',
      reason: 'durationSec must be an integer between 1 and ' + MAX_ACCELERATOR_DURATION_SEC + '.'
    };
  }
  const qtyLimit = typeof maxQty === 'number' && maxQty > 0 ? maxQty : MAX_ACCELERATOR_USE_QTY;
  const quantity = Number(spec.quantity);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > qtyLimit) {
    return {
      ok: false,
      code: 'INVALID_PAYLOAD',
      reason: 'quantity must be an integer between 1 and ' + qtyLimit + '.'
    };
  }
  return {
    ok: true,
    category: category,
    durationSec: durationSec,
    quantity: quantity,
    itemKey: makeAcceleratorItemKey(category, durationSec)
  };
}

export function isAcceleratorCompatibleWithTarget(itemCategory, targetCategory) {
  if (!isValidAcceleratorCategory(itemCategory)) return false;
  if (targetCategory !== ACCELERATOR_CATEGORIES.CONSTRUCTION &&
      targetCategory !== ACCELERATOR_CATEGORIES.RESEARCH &&
      targetCategory !== ACCELERATOR_CATEGORIES.MILITARY_TRAINING) {
    return false;
  }
  return itemCategory === targetCategory || itemCategory === ACCELERATOR_CATEGORIES.UNIVERSAL;
}

export function ensurePlayerInventoryState(world) {
  if (!world || typeof world !== 'object') return null;
  if (!world.player || typeof world.player !== 'object') {
    world.player = { id: 'player_1', houseName: 'House Vanguard' };
  }
  if (!world.player.inventoryStacks || typeof world.player.inventoryStacks !== 'object' || Array.isArray(world.player.inventoryStacks)) {
    world.player.inventoryStacks = {};
  }
  if (!world.player.entitlements || typeof world.player.entitlements !== 'object' || Array.isArray(world.player.entitlements)) {
    world.player.entitlements = {};
  }
  return world.player;
}

export function listPlayerAcceleratorStacks(world, filterTargetCategory) {
  const player = ensurePlayerInventoryState(world);
  if (!player) return [];
  const stacks = player.inventoryStacks;
  const keys = Object.keys(stacks);
  const out = [];
  for (let i = 0; i < keys.length; i++) {
    const s = stacks[keys[i]];
    if (!s || s.itemType !== 'accelerator' || !Number.isInteger(s.quantity) || s.quantity <= 0) continue;
    if (filterTargetCategory && !isAcceleratorCompatibleWithTarget(s.category, filterTargetCategory)) continue;
    out.push({
      itemKey: s.itemKey || keys[i],
      itemType: 'accelerator',
      category: s.category,
      durationSec: s.durationSec,
      quantity: s.quantity,
      label: formatAcceleratorLabel(s.category, s.durationSec)
    });
  }
  const catOrder = { construction: 1, research: 2, military_training: 3, universal: 4 };
  out.sort(function(a, b) {
    const ca = catOrder[a.category] || 99;
    const cb = catOrder[b.category] || 99;
    if (ca !== cb) return ca - cb;
    return a.durationSec - b.durationSec;
  });
  return out;
}

export function addAcceleratorStacksToPlayer(world, items) {
  const player = ensurePlayerInventoryState(world);
  if (!player) return { ok: false, code: 'PRECONDITION_FAILED', reason: 'Missing world player.' };
  if (!Array.isArray(items) || items.length === 0) {
    return { ok: false, code: 'INVALID_PAYLOAD', reason: 'At least one accelerator item is required.' };
  }
  const validated = [];
  for (let i = 0; i < items.length; i++) {
    const v = validateAcceleratorItemSpec(items[i], MAX_ACCELERATOR_GRANT_QTY);
    if (!v.ok) return v;
    validated.push(v);
  }
  const granted = [];
  for (let i = 0; i < validated.length; i++) {
    const v = validated[i];
    const existing = player.inventoryStacks[v.itemKey];
    const prevQty = (existing && Number.isInteger(existing.quantity) && existing.quantity > 0) ? existing.quantity : 0;
    const nextQty = prevQty + v.quantity;
    if (!Number.isSafeInteger(nextQty) || nextQty > 1000000000) {
      return { ok: false, code: 'INVALID_PAYLOAD', reason: 'Inventory stack quantity overflow.' };
    }
    player.inventoryStacks[v.itemKey] = {
      itemKey: v.itemKey,
      itemType: 'accelerator',
      category: v.category,
      durationSec: v.durationSec,
      quantity: nextQty
    };
    granted.push({
      itemKey: v.itemKey,
      category: v.category,
      durationSec: v.durationSec,
      added: v.quantity,
      newQuantity: nextQty
    });
  }
  return { ok: true, granted: granted };
}

export function grantInitialAcceleratorPackageIfEligible(world, options) {
  const player = ensurePlayerInventoryState(world);
  if (!player) return { ok: false, granted: false, reason: 'missing_player' };
  const opts = options || {};
  const entKey = opts.entitlementKey || ACCELERATOR_ENTITLEMENT_KEY;
  if (player.entitlements[entKey]) {
    return { ok: true, granted: false, reason: 'already_entitled', entitlement: player.entitlements[entKey] };
  }
  const pkg = opts.packageConfig || DEFAULT_ACCELERATOR_STARTING_PACKAGE;
  const addRes = addAcceleratorStacksToPlayer(world, pkg.items || []);
  if (!addRes.ok) return { ok: false, granted: false, reason: addRes.reason };

  const ent = {
    entitlementKey: entKey,
    configVersion: String(pkg.configVersion || 'acc-pkg-v0.1'),
    grantedAtSimMs: typeof opts.simTimeMs === 'number' ? opts.simTimeMs : 0,
    grantedAtWallMs: typeof opts.wallNowMs === 'number' ? opts.wallNowMs : Date.now(),
    totalItems: (pkg.items || []).reduce(function(sum, it) { return sum + (Number(it.quantity) || 0); }, 0)
  };
  player.entitlements[entKey] = ent;
  return { ok: true, granted: true, entitlement: ent, grantedStacks: addRes.granted };
}

export function aggregateAndValidateAcceleratorUse(world, targetCategory, rawItems, options) {
  const opts = options || {};
  const supportedTargets = Array.isArray(opts.supportedTargets) ? opts.supportedTargets : ACCELERATOR_SUPPORTED_TARGETS_INC_B;
  if (supportedTargets.indexOf(targetCategory) === -1) {
    return {
      ok: false,
      code: 'UNSUPPORTED_TARGET',
      reason: 'Accelerator target "' + String(targetCategory || '') + '" is not enabled in this increment.'
    };
  }
  if (!Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > 32) {
    return { ok: false, code: 'INVALID_PAYLOAD', reason: 'items must be a non-empty array (max 32 entries).' };
  }
  const player = ensurePlayerInventoryState(world);
  if (!player) return { ok: false, code: 'PRECONDITION_FAILED', reason: 'Missing world player.' };

  // Aggregate duplicate stack entries so split requests cannot bypass inventory checks!
  const byKey = {};
  const orderedKeys = [];
  for (let i = 0; i < rawItems.length; i++) {
    const v = validateAcceleratorItemSpec(rawItems[i], MAX_ACCELERATOR_USE_QTY);
    if (!v.ok) return v;
    if (!isAcceleratorCompatibleWithTarget(v.category, targetCategory)) {
      return {
        ok: false,
        code: 'INCOMPATIBLE_ACCELERATOR',
        reason: 'Accelerator category "' + v.category + '" cannot be applied to "' + targetCategory + '".'
      };
    }
    if (!byKey[v.itemKey]) {
      byKey[v.itemKey] = {
        itemKey: v.itemKey,
        category: v.category,
        durationSec: v.durationSec,
        quantity: 0
      };
      orderedKeys.push(v.itemKey);
    }
    byKey[v.itemKey].quantity += v.quantity;
    if (byKey[v.itemKey].quantity > MAX_ACCELERATOR_USE_QTY) {
      return { ok: false, code: 'INVALID_PAYLOAD', reason: 'Aggregated quantity exceeds maximum per request.' };
    }
  }

  let totalReductionMs = 0;
  const aggregatedItems = [];
  for (let i = 0; i < orderedKeys.length; i++) {
    const req = byKey[orderedKeys[i]];
    const stack = player.inventoryStacks[req.itemKey];
    const available = (stack && Number.isInteger(stack.quantity) && stack.quantity > 0) ? stack.quantity : 0;
    if (available < req.quantity) {
      return {
        ok: false,
        code: 'INSUFFICIENT_INVENTORY',
        reason: 'Insufficient ' + formatAcceleratorLabel(req.category, req.durationSec) + ' (have ' + available + ', need ' + req.quantity + ').'
      };
    }
    const addMs = req.durationSec * 1000 * req.quantity;
    if (!Number.isSafeInteger(totalReductionMs + addMs)) {
      return { ok: false, code: 'INVALID_PAYLOAD', reason: 'Total acceleration duration overflow.' };
    }
    totalReductionMs += addMs;
    aggregatedItems.push(req);
  }

  return {
    ok: true,
    aggregatedItems: aggregatedItems,
    totalReductionMs: totalReductionMs
  };
}

export function decrementPlayerAcceleratorStacks(world, aggregatedItems) {
  const player = ensurePlayerInventoryState(world);
  if (!player) return { ok: false, code: 'PRECONDITION_FAILED', reason: 'Missing world player.' };
  // Pre-verify all stacks before mutating any (all-or-nothing)
  for (let i = 0; i < aggregatedItems.length; i++) {
    const req = aggregatedItems[i];
    const stack = player.inventoryStacks[req.itemKey];
    const avail = (stack && Number.isInteger(stack.quantity)) ? stack.quantity : 0;
    if (avail < req.quantity) {
      return { ok: false, code: 'INSUFFICIENT_INVENTORY', reason: 'Insufficient stack for ' + req.itemKey };
    }
  }
  const consumed = [];
  for (let i = 0; i < aggregatedItems.length; i++) {
    const req = aggregatedItems[i];
    const stack = player.inventoryStacks[req.itemKey];
    stack.quantity -= req.quantity;
    consumed.push({
      itemKey: req.itemKey,
      category: req.category,
      durationSec: req.durationSec,
      quantity: req.quantity,
      remainingQuantity: stack.quantity
    });
  }
  return { ok: true, consumed: consumed };
}
