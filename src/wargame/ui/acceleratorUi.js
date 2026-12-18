// Player-Facing ACC-01 Accelerator Inventory & Contextual Acceleration Picker UI (AT-F04.2D)
// Shared across BOTH Local Prototype Mode and Remote Authoritative Server Mode.
// Strictly supports only active unpaused construction, research, and military_training targets.
// Never renders on crafting, hero, travel, combat, move, or demolish operations.

import {
  ACCELERATOR_CATEGORIES,
  isAcceleratorCompatibleWithTarget,
  listPlayerAcceleratorStacks
} from '../data/accelerators.js';

function _accEsc(str) {
  return String(str === undefined || str === null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function _fmtDurMs(ms) {
  const sec = Math.max(0, Math.ceil(Number(ms || 0) / 1000));
  if (sec < 60) return sec + 's';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return h + 'h ' + String(m).padStart(2, '0') + 'm ' + String(s).padStart(2, '0') + 's';
  return m + 'm ' + String(s).padStart(2, '0') + 's';
}

const _CATEGORY_META = {
  construction: { label: 'Construction', color: '#38bdf8', icon: '🏗️' },
  research: { label: 'Research', color: '#c084fc', icon: '📚' },
  military_training: { label: 'Military Training', color: '#f87171', icon: '⚔️' },
  universal: { label: 'Universal', color: '#fbbf24', icon: '✨' }
};

export function getPlayerAcceleratorStacks(state) {
  if (!state || !state.world) return [];
  const canonical = listPlayerAcceleratorStacks(state.world);
  if (canonical && canonical.length > 0) return canonical;
  const pid = state.world.canonicalPlayerId || 'player_1';
  const map = state.world.acceleratorsByPlayer;
  if (map && Array.isArray(map[pid])) {
    return map[pid].filter(function(s) { return s && Number(s.quantity || 0) > 0; });
  }
  return [];
}

export function getPlayerAcceleratorTotalCount(state) {
  const stacks = getPlayerAcceleratorStacks(state);
  let total = 0;
  for (let i = 0; i < stacks.length; i++) {
    total += Math.max(0, Number(stacks[i].quantity || 0));
  }
  return total;
}

export function renderAcceleratorInventoryModalHtml(state, isRemote) {
  const stacks = getPlayerAcceleratorStacks(state);
  const grouped = { construction: [], research: [], military_training: [], universal: [] };
  for (let i = 0; i < stacks.length; i++) {
    const st = stacks[i];
    if (grouped[st.category]) grouped[st.category].push(st);
  }

  const cats = ['construction', 'research', 'military_training', 'universal'];
  let totalItems = 0;
  let totalMinutes = 0;
  for (let i = 0; i < stacks.length; i++) {
    totalItems += Number(stacks[i].quantity || 0);
    totalMinutes += (Number(stacks[i].quantity || 0) * Number(stacks[i].durationSec || 0)) / 60;
  }

  const sectionsHtml = cats.map(function(cat) {
    const meta = _CATEGORY_META[cat];
    const list = grouped[cat];
    const itemsHtml = list.length === 0
      ? '<div class="text-[11px] text-[#64748b] italic">No stacks in this category.</div>'
      : list.map(function(s) {
          return `
            <div data-testid="acc-inv-stack-${_accEsc(s.itemKey)}" class="flex items-center justify-between px-3 py-2 rounded bg-[#080b11] border border-[#283347] text-xs font-mono">
              <span class="text-[#e2e8f0]">${_accEsc(s.label || (meta.label + ' ' + _fmtDurMs((s.durationSec || 0) * 1000)))}</span>
              <span class="px-2 py-0.5 rounded bg-[#1e293b] font-bold" style="color:${meta.color}">x${Number(s.quantity || 0)}</span>
            </div>
          `;
        }).join('');
    return `
      <div class="space-y-1.5">
        <div class="text-[11px] font-mono uppercase font-bold tracking-wider" style="color:${meta.color}">${meta.icon} ${meta.label} Accelerators</div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5">${itemsHtml}</div>
      </div>
    `;
  }).join('');

  return `
    <div class="space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-2 p-3 rounded-lg bg-[#080b11] border border-[#283347] text-xs font-mono">
        <span class="text-[#cbd5e1]">Authority: <strong class="${isRemote ? 'text-[#34d399]' : 'text-[#fbbf24]'}">${isRemote ? 'AUTHORITATIVE SERVER' : 'LOCAL PROTOTYPE'}</strong></span>
        <span class="text-[#cbd5e1]">Total Stacks: <strong data-testid="acc-inv-total-items" class="text-[#38bdf8]">${totalItems}</strong> items (${Math.round(totalMinutes)} min)</span>
      </div>
      <div class="text-[11px] text-[#94a3b8]">
        Player-scoped inventory shared across all owned cities. Use the <strong>⚡ Accelerate</strong> button on any active construction build/upgrade, active unpaused research project, or active ordinary military batch. Crafting (Smeltery) and hero training cannot be accelerated.
      </div>
      <div class="space-y-3" data-testid="acc-inv-sections">${sectionsHtml}</div>
    </div>
  `;
}

export function renderAcceleratePickerModalHtml(state, pickerCtx) {
  const ctx = pickerCtx || {};
  const targetType = ctx.targetType || ACCELERATOR_CATEGORIES.CONSTRUCTION;
  const targetJobId = ctx.targetJobId || '';
  const targetLabel = ctx.targetLabel || targetJobId;
  const remainingMs = Math.max(0, Number(ctx.remainingMs || 0));
  const selectedQty = ctx.selectedQty || {};
  const allowExcess = Boolean(ctx.allowExcess);
  const errorMsg = ctx.errorMsg || '';
  const isPaused = Boolean(state && state.world && state.world.clock && state.world.clock.paused);

  const stacks = getPlayerAcceleratorStacks(state);
  const compat = stacks.filter(function(s) {
    return isAcceleratorCompatibleWithTarget(s.category, targetType);
  });

  let totalRedMs = 0;
  const rowsHtml = compat.length === 0
    ? '<div data-testid="acc-picker-empty" class="p-3 rounded bg-[#080b11] border border-[#283347] text-xs text-[#94a3b8]">No compatible accelerators available for this target.</div>'
    : compat.map(function(s) {
        const qVal = Math.max(0, Math.min(Number(s.quantity || 0), Math.floor(Number(selectedQty[s.itemKey] || 0))));
        totalRedMs += qVal * Number(s.durationSec || 0) * 1000;
        const meta = _CATEGORY_META[s.category] || { color: '#38bdf8', icon: '⚡' };
        return `
          <div class="flex items-center justify-between gap-2 px-3 py-2 rounded bg-[#080b11] border border-[#283347] text-xs font-mono">
            <div>
              <span style="color:${meta.color}">${meta.icon}</span>
              <span class="text-[#e2e8f0] font-semibold">${_accEsc(s.label || s.itemKey)}</span>
              <span class="text-[#64748b] ml-1">(avail: ${Number(s.quantity || 0)})</span>
            </div>
            <div class="flex items-center gap-1.5">
              <button type="button" onclick="window.WargameApp.handleAdjustAccelQty('${_accEsc(s.itemKey)}', -1)" class="px-2 py-0.5 rounded bg-[#1a2232] hover:bg-[#283347] text-[#cbd5e1] cursor-pointer">-</button>
              <input data-testid="acc-qty-${_accEsc(s.itemKey)}" type="number" min="0" max="${Number(s.quantity || 0)}" value="${qVal}"
                oninput="window.WargameApp.handleSetAccelQty('${_accEsc(s.itemKey)}', this.value)"
                class="w-16 px-2 py-0.5 rounded bg-[#111722] border border-[#334155] text-center text-[#f8fafc]" />
              <button type="button" onclick="window.WargameApp.handleAdjustAccelQty('${_accEsc(s.itemKey)}', 1)" class="px-2 py-0.5 rounded bg-[#1a2232] hover:bg-[#283347] text-[#cbd5e1] cursor-pointer">+</button>
            </div>
          </div>
        `;
      }).join('');

  const resultingRemMs = Math.max(0, remainingMs - totalRedMs);
  const excessMs = Math.max(0, totalRedMs - remainingMs);
  const isExcess = excessMs > 0;
  const applyDisabled = totalRedMs <= 0 || isPaused || (isExcess && !allowExcess);

  return `
    <div data-testid="acc-picker-body" class="space-y-3">
      <div class="p-3 rounded-lg bg-[#080b11] border border-[#38bdf8]/40 text-xs font-mono space-y-1">
        <div class="text-[#7dd3fc] font-bold">Target (${_accEsc(targetType)}): ${_accEsc(targetLabel)}</div>
        <div data-testid="acc-picker-preview" class="text-[#cbd5e1]">
          Remaining: <strong>${_fmtDurMs(remainingMs)}</strong> •
          Selected Reduction: <strong class="text-[#38bdf8]">${_fmtDurMs(totalRedMs)}</strong> •
          Resulting Remaining: <strong class="text-[#34d399]">${_fmtDurMs(resultingRemMs)}</strong>
        </div>
        ${targetType === ACCELERATOR_CATEGORIES.MILITARY_TRAINING ? '<div class="text-[11px] text-[#fca5a5]">GD09-11 Atomic Batch: partial acceleration releases 0 troops; completing to 0s delivers the full batch once with zero spillover.</div>' : ''}
      </div>

      ${errorMsg ? `<div data-testid="acc-picker-error" class="p-2.5 rounded bg-[#450a0a] border border-[#ef4444] text-xs text-[#fecaca] font-mono">${_accEsc(errorMsg)}</div>` : ''}
      ${isPaused ? '<div class="p-2.5 rounded bg-[#451a03] border border-[#f59e0b] text-xs text-[#fde68a] font-mono">Campaign clock is PAUSED. Accelerators cannot be applied while paused.</div>' : ''}

      <div class="space-y-1.5 max-h-60 overflow-y-auto">${rowsHtml}</div>

      ${isExcess ? `
        <div data-testid="acc-excess-warning" class="p-3 rounded bg-[#451a03] border border-[#f59e0b] text-xs text-[#fde68a] space-y-2">
          <div><strong>Excess Time Warning:</strong> ${_fmtDurMs(excessMs)} exceeds remaining time and will be discarded (no spillover to next queued item).</div>
          <label class="flex items-center gap-2 cursor-pointer font-mono">
            <input data-testid="acc-allow-excess" type="checkbox" ${allowExcess ? 'checked' : ''} onchange="window.WargameApp.handleToggleAccelAllowExcess(this.checked)" />
            <span>I confirm discarding excess time to complete this item immediately</span>
          </label>
        </div>
      ` : ''}

      <div class="flex items-center justify-end gap-2 pt-2 border-t border-[#283347]">
        <button type="button" data-testid="acc-cancel-btn" onclick="window.WargameApp.handleCloseAccelPicker()" class="px-3 py-1.5 rounded bg-[#1a2232] hover:bg-[#283347] text-xs text-[#cbd5e1] cursor-pointer">Cancel</button>
        <button type="button" data-testid="acc-apply-btn" onclick="window.WargameApp.handleApplyAccelerators()" ${applyDisabled ? 'disabled' : ''}
          class="px-4 py-1.5 rounded text-xs font-bold ${applyDisabled ? 'bg-[#1e293b] text-[#64748b] cursor-not-allowed' : 'bg-[#0284c7] hover:bg-[#0369a1] text-white cursor-pointer'}">
          ⚡ Apply Accelerators
        </button>
      </div>
    </div>
  `;
}
