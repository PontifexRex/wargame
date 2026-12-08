// =============================================================================
// WARGAME DEVELOPER PORTAL (Live Currency Editor & Auto-Surfaced Key Configs)
// Automatically renders every entry registered in src/progression/configRegistry.js
// plus live currency/stockpile editors and offline time-jump testing tools.
// =============================================================================

import { ensureProgressionState } from '../../progression/progressionState.js';
import {
  OWNER_TYPES,
  TRANSACTION_TYPES,
  DEFAULT_CURRENCY_DEFINITIONS,
  getCurrencyBalance,
  recordCurrencyTransaction
} from '../../progression/currencyService.js';
import {
  DEV_CONFIG_REGISTRY,
  getConfigValue,
  setConfigValue,
  resetAllConfigValues
} from '../../progression/configRegistry.js';
import { advanceResearchProgress } from '../../progression/queueService.js';
import { advanceTrainingProgress } from '../../progression/trainingService.js';
import { processPassiveAccrual } from '../../progression/accrualService.js';
import { getPrimaryCity } from '../engine/state.js';
import { getCanonicalPlayerId } from '../../core/canonicalIdentity.js';
import { MILITARY_TARGET_ARCHETYPES } from '../data/troops.js';
import { spawnMilitaryCombatSite } from '../engine/pathfinding.js';
import { PRIVILEGED_COMMAND_TYPES } from '../../core/commandContract.js';
import { createAppCommandRouter } from '../../core/appCommandRouter.js';

function _dpDispatchPrivileged(simHost, commandRouter, request) {
  const router = commandRouter || createAppCommandRouter({
    simHost: simHost,
    allowPrivilegedCommands: true
  });
  return router.dispatchAsDevOperator(request);
}

export function renderDevPortalModal(simHost, forceRender) {
  const modal = document.getElementById('wgDevPortalModal');
  if (!modal) return;
  const state = simHost ? simHost.state : null;
  if (!state || !state.world || !state._devPortalOpen) {
    modal.classList.add('hidden');
    return;
  }

  modal.classList.remove('hidden');
  // Prevent background 400ms UI sync from wiping out live user input values!
  if (!forceRender && !state._devPortalNeedsRender) {
    return;
  }
  state._devPortalNeedsRender = false;
  const bodyEl = document.getElementById('wgDevPortalBody');
  if (!bodyEl) return;

  const world = state.world;
  const prog = ensureProgressionState(world);
  const pid = getCanonicalPlayerId(state);
  const city = getPrimaryCity(state);

  // 1. Progression Currencies Editor (gold is managed in City Stockpile below — single gold treasury!)
  const currIds = Object.keys(DEFAULT_CURRENCY_DEFINITIONS).filter(function(cid) { return cid !== 'gold'; });
  const currRows = currIds.map(function(cid) {
    const def = DEFAULT_CURRENCY_DEFINITIONS[cid];
    const bal = getCurrencyBalance(prog.currencyLedger, pid, OWNER_TYPES.PLAYER, cid).available;
    return `
      <div class="p-2 rounded bg-[#0a0f18] border border-[#1e293b] flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
        <div class="min-w-0">
          <div class="font-bold text-[#e6edf3]">${def.icon || '💎'} ${def.name}</div>
          <div class="text-[10px] text-[#64748b]">${cid} • Current: <span class="text-[#fbbf24]">${Number(bal).toFixed(5)}</span></div>
        </div>
        <div class="flex items-center gap-1.5">
          <input id="wgDevCurrInput_${cid}" type="number" step="any" value="${bal}" class="w-24 px-2 py-1 rounded bg-[#111722] border border-[#334155] text-[#e6edf3] text-xs font-mono" />
          <button onclick="window.WargameApp.handleDevSetCurrency('${cid}')" class="px-2.5 py-1 rounded bg-[#fbbf24] hover:bg-[#f59e0b] text-[#080b11] font-bold text-[10px] uppercase cursor-pointer">Set</button>
          <button onclick="window.WargameApp.handleDevAddCurrency('${cid}', ${cid === 'gold' ? 500 : 10})" class="px-2 py-1 rounded bg-[#161e2e] hover:bg-[#283347] text-[#34d399] border border-[#34d399]/40 font-bold text-[10px] cursor-pointer">+${cid === 'gold' ? 500 : 10}</button>
        </div>
      </div>
    `;
  }).join('');

  // 2. City Stockpiles Editor
  const stockKeys = ['wood', 'stone', 'food', 'water', 'ore', 'ingots', 'gold'];
  const stockHtml = city ? stockKeys.map(function(sk) {
    const val = (city.stockpile && city.stockpile[sk]) || 0;
    return `
      <div class="p-2 rounded bg-[#0a0f18] border border-[#1e293b] flex items-center justify-between gap-2 text-xs font-mono">
        <span class="uppercase text-[#94a3b8] font-bold">${sk}: <strong class="text-[#e6edf3]">${val}</strong></span>
        <div class="flex items-center gap-1">
          <button onclick="window.WargameApp.handleDevAddStockpile('${sk}', 100)" class="px-2 py-0.5 rounded bg-[#161e2e] hover:bg-[#283347] text-[#34d399] border border-[#34d399]/40 text-[10px] font-bold cursor-pointer">+100</button>
          <button onclick="window.WargameApp.handleDevAddStockpile('${sk}', 1000)" class="px-2 py-0.5 rounded bg-[#161e2e] hover:bg-[#283347] text-[#fbbf24] border border-[#fbbf24]/40 text-[10px] font-bold cursor-pointer">+1000</button>
        </div>
      </div>
    `;
  }).join('') : '<div class="text-xs text-[#64748b] italic">Found a city to edit city stockpiles.</div>';

  // 3. Auto-Surfaced Key Configurations grouped by category
  const byCat = {};
  for (let i = 0; i < DEV_CONFIG_REGISTRY.length; i++) {
    const cfg = DEV_CONFIG_REGISTRY[i];
    if (!byCat[cfg.category]) byCat[cfg.category] = [];
    byCat[cfg.category].push(cfg);
  }

  const configSections = Object.keys(byCat).map(function(cat) {
    const rows = byCat[cat].map(function(cfg) {
      const curVal = getConfigValue(prog, cfg.key);
      return `
        <div class="p-2 rounded bg-[#0a0f18] border border-[#1e293b] flex flex-wrap items-center justify-between gap-2 text-xs">
          <div class="min-w-0 flex-1">
            <div class="font-bold text-[#e6edf3]">${cfg.label}</div>
            <div class="text-[10px] text-[#64748b]">${cfg.desc} <span class="font-mono text-[#94a3b8]">(default: ${cfg.defaultValue})</span></div>
          </div>
          <div class="flex items-center gap-1.5">
            <input id="wgDevCfgInput_${cfg.key}" type="number" step="${cfg.step}" min="${cfg.min}" max="${cfg.max}" value="${curVal}" class="w-24 px-2 py-1 rounded bg-[#111722] border border-[#334155] text-[#38bdf8] text-xs font-mono" />
            <button onclick="window.WargameApp.handleDevSetConfig('${cfg.key}')" class="px-2.5 py-1 rounded bg-[#38bdf8] hover:bg-[#0ea5e9] text-[#080b11] font-bold text-[10px] font-mono uppercase cursor-pointer">Apply</button>
          </div>
        </div>
      `;
    }).join('');
    return `
      <div class="space-y-1.5">
        <div class="text-[10px] font-mono uppercase tracking-wider text-[#38bdf8] font-bold">${cat}</div>
        ${rows}
      </div>
    `;
  }).join('');

  // 3b. DC-01: Developer Combat Site Spawner
  const archIds = Object.keys(MILITARY_TARGET_ARCHETYPES || {});
  const archOptsHtml = archIds.map(function(aid) {
    const a = MILITARY_TARGET_ARCHETYPES[aid];
    return '<option value="' + aid + '">' + (a.icon || '⚔️') + ' ' + a.name + '</option>';
  }).join('');
  const devSpawnFeedback = state._devCombatSiteFeedback || '';
  const defSpawnX = city ? Math.max(1, city.x - 2) : (world.overworld ? Math.max(1, world.overworld.spawnX - 2) : 26);
  const defSpawnY = city ? Math.max(1, city.y + 1) : (world.overworld ? Math.max(1, world.overworld.spawnY + 1) : 21);

  bodyEl.innerHTML = `
    <div class="space-y-4">
      <div class="p-3 rounded-lg bg-[#0b111e] border border-[#a855f7]/50 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div class="min-w-0">
          <div class="font-bold text-[#c084fc]">Need Multi-City Scenarios (setup_multi_city_economy) or Command Terminal?</div>
          <div class="text-[10px] font-mono text-[#94a3b8]">This modal is the legacy Config/Currency Portal. Open the Developer Console (&gt;_ Console / [\`]) for Commands, World Scenarios, and Hero/Training tools.</div>
        </div>
        <button type="button" data-action="switch-to-dev-console" onclick="window.WargameApp.handleCloseDevPortal(); window.WargameApp.handleToggleDevConsole(true);" class="px-3 py-1.5 rounded bg-[#a855f7] hover:bg-[#9333ea] text-white text-[10px] font-mono font-bold uppercase cursor-pointer shrink-0">&gt;_ Open Developer Console</button>
      </div>
      <div class="p-3 rounded-lg bg-[#080b11] border border-[#ef4444]/50 space-y-2.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div class="text-xs font-bold text-[#f87171] uppercase">⚔️ Spawn Military Combat Site (DC-01)</div>
            <div class="text-[10px] text-[#94a3b8]">Spawn a valid military target for repeated combat testing without resetting progress.</div>
          </div>
          <button data-action="dev-spawn-combat-site" onclick="window.WargameApp.handleDevSpawnCombatSite()" class="px-3 py-1.5 rounded bg-[#ef4444] hover:bg-[#dc2626] text-[#080b11] text-[10px] font-mono font-bold uppercase cursor-pointer">⚔️ Spawn Combat Site</button>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs font-mono">
          <label class="space-y-1">
            <span class="text-[10px] text-[#94a3b8] block">Combat Site Type</span>
            <select id="wgDevCombatSiteType" class="w-full px-2 py-1 rounded bg-[#111722] border border-[#334155] text-[#e6edf3] text-xs">${archOptsHtml}</select>
          </label>
          <label class="space-y-1">
            <span class="text-[10px] text-[#94a3b8] block">Threat Power</span>
            <select id="wgDevCombatSitePower" class="w-full px-2 py-1 rounded bg-[#111722] border border-[#334155] text-[#e6edf3] text-xs">
              <option value="60">60 — Weak (1-Round Test)</option>
              <option value="100" selected>100 — Standard (Default)</option>
              <option value="180">180 — Strong (Multi-Round)</option>
            </select>
          </label>
          <div class="space-y-1">
            <span class="text-[10px] text-[#94a3b8] block">Location (blank = Near City)</span>
            <div class="flex items-center gap-1">
              <input id="wgDevCombatSiteX" type="number" placeholder="X (${defSpawnX})" class="w-1/2 px-2 py-1 rounded bg-[#111722] border border-[#334155] text-[#e6edf3] text-xs" />
              <input id="wgDevCombatSiteY" type="number" placeholder="Y (${defSpawnY})" class="w-1/2 px-2 py-1 rounded bg-[#111722] border border-[#334155] text-[#e6edf3] text-xs" />
            </div>
          </div>
        </div>
        ${devSpawnFeedback ? `<div class="text-[11px] font-mono px-2 py-1 rounded bg-[#111722] border border-[#283347] text-[#fbbf24]">${devSpawnFeedback}</div>` : ''}
      </div>

      <div class="p-3 rounded-lg bg-[#080b11] border border-[#fbbf24]/40 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div class="text-xs font-bold text-[#fbbf24] uppercase">⚡ Live Simulation &amp; Offline Testing Tools</div>
          <div class="text-[10px] text-[#94a3b8]">Simulate offline time passage for General RP accrual &amp; active queue completion.</div>
        </div>
        <div class="flex flex-wrap gap-1.5">
          <button onclick="window.WargameApp.handleDevTimeJump(600)" class="px-2.5 py-1.5 rounded bg-[#161e2e] hover:bg-[#283347] text-[#38bdf8] border border-[#38bdf8]/40 text-[10px] font-mono font-bold cursor-pointer">⏩ +10m Offline</button>
          <button onclick="window.WargameApp.handleDevTimeJump(3600)" class="px-2.5 py-1.5 rounded bg-[#161e2e] hover:bg-[#283347] text-[#fbbf24] border border-[#fbbf24]/40 text-[10px] font-mono font-bold cursor-pointer">⏩ +1h Sim Clock</button>
          <button onclick="window.WargameApp.handleDevCompleteQueues()" class="px-2.5 py-1.5 rounded bg-[#34d399] hover:bg-[#10b981] text-[#080b11] text-[10px] font-mono font-bold cursor-pointer">✓ Finish Active Queues</button>
          <button onclick="window.WargameApp.handleOpenDevTrainingTab()" class="px-2.5 py-1.5 rounded bg-[#a855f7]/25 hover:bg-[#a855f7]/40 text-[#e9d5ff] border border-[#a855f7]/50 text-[10px] font-mono font-bold cursor-pointer">🎯 Training Dev Console</button>
          <button onclick="window.WargameApp.handleDevResetConfigs()" class="px-2.5 py-1.5 rounded bg-red-950/60 hover:bg-red-900/60 text-red-300 border border-red-500/40 text-[10px] font-mono font-bold cursor-pointer">↺ Reset Configs</button>
        </div>
        <div class="flex flex-wrap items-center gap-2 pt-1.5 border-t border-[#1e293b] text-[10px] font-mono">
          <span class="text-[#94a3b8] uppercase">Campaign Phase Cap:</span>
          ${['settler_pioneer', 'city_founded', 'frontier_expansion', 'endgame'].map(function(ph) {
            const curPh = (world.campaignPhaseOverride || '');
            const activeCls = curPh === ph ? 'bg-[#34d399] text-[#080b11] font-bold' : 'bg-[#111722] text-[#cbd5e1] border border-[#283347]';
            return `<button onclick="window.WargameApp.handleDevSetCampaignPhase('${ph}')" class="px-2 py-0.5 rounded ${activeCls} cursor-pointer">${ph}</button>`;
          }).join('')}
          <button onclick="window.WargameApp.handleDevSetCampaignPhase('')" class="px-2 py-0.5 rounded bg-[#1a2232] text-[#94a3b8] border border-[#283347] cursor-pointer">Auto</button>
        </div>
      </div>

      <div class="p-3 rounded-lg bg-[#080b11] border border-[#283347] space-y-2">
        <div class="text-xs font-bold text-[#fbbf24] uppercase">💰 Progression Currencies (Ledger)</div>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-2">${currRows}</div>
      </div>

      <div class="p-3 rounded-lg bg-[#080b11] border border-[#283347] space-y-2">
        <div class="text-xs font-bold text-[#34d399] uppercase">📦 Primary City Stockpiles</div>
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">${stockHtml}</div>
      </div>

      <div class="p-3 rounded-lg bg-[#080b11] border border-[#38bdf8]/40 space-y-3">
        <div class="flex items-center justify-between">
          <div class="text-xs font-bold text-[#38bdf8] uppercase">⚙️ Registered Key Configurations (Auto-Surfaced)</div>
          <span class="text-[10px] font-mono text-[#64748b]">${DEV_CONFIG_REGISTRY.length} live settings</span>
        </div>
        ${configSections}
      </div>
    </div>
  `;
}

export function handleOpenDevPortal(simHost) {
  if (!simHost || !simHost.state || !simHost.state.world) return;
  simHost.state._devPortalOpen = true;
  simHost.state._devPortalNeedsRender = true;
  renderDevPortalModal(simHost, true);
}

export function handleCloseDevPortal(simHost) {
  if (!simHost || !simHost.state) return;
  simHost.state._devPortalOpen = false;
  simHost.state._devPortalNeedsRender = false;
  renderDevPortalModal(simHost);
}

export function handleDevSetCurrencyAction(simHost, currencyId, explicitValue, commandRouter) {
  if (!simHost || !simHost.state || !simHost.state.world) return { ok: false };
  let targetVal = explicitValue;
  if (typeof targetVal !== 'number' && typeof document !== 'undefined') {
    const inp = document.getElementById('wgDevCurrInput_' + currencyId);
    targetVal = inp ? parseFloat(inp.value) : NaN;
  }
  if (!isFinite(targetVal) || targetVal < 0) return { ok: false, reason: 'invalid_amount' };

  const out = _dpDispatchPrivileged(simHost, commandRouter, {
    type: PRIVILEGED_COMMAND_TYPES.SET_CURRENCY,
    payload: { currencyId: currencyId, value: targetVal, source: 'dev_portal_set' }
  });
  if (!out || !out.ok) {
    return { ok: false, code: out ? out.code : 'EXECUTION_REJECTED', reason: (out && out.reason) || 'rejected' };
  }
  simHost.save();
  simHost.state._devPortalNeedsRender = true;
  renderDevPortalModal(simHost, true);
  return { ok: true, currencyId: currencyId, balance: out.data ? out.data.balance : targetVal };
}

export function handleDevAddCurrencyAction(simHost, currencyId, delta, commandRouter) {
  if (!simHost || !simHost.state || !simHost.state.world) return { ok: false };
  if (currencyId === 'gold') {
    return handleDevAddStockpileAction(simHost, 'gold', delta, commandRouter);
  }
  const out = _dpDispatchPrivileged(simHost, commandRouter, {
    type: PRIVILEGED_COMMAND_TYPES.ADD_CURRENCY,
    payload: { currencyId: currencyId, delta: Number(delta || 0), source: 'dev_portal_add' }
  });
  if (!out || !out.ok) {
    return { ok: false, code: out ? out.code : 'EXECUTION_REJECTED', reason: (out && out.reason) || 'rejected' };
  }
  simHost.save();
  simHost.state._devPortalNeedsRender = true;
  renderDevPortalModal(simHost, true);
  return { ok: true, currencyId: currencyId, balance: out.data ? out.data.balance : 0 };
}

export function handleDevAddStockpileAction(simHost, resourceId, delta, commandRouter) {
  const out = _dpDispatchPrivileged(simHost, commandRouter, {
    type: PRIVILEGED_COMMAND_TYPES.ADJUST_RESOURCE,
    payload: { resourceId: resourceId, delta: Number(delta || 0) }
  });
  if (!out || !out.ok) {
    return { ok: false, code: out ? out.code : 'EXECUTION_REJECTED', reason: (out && out.reason) || 'rejected' };
  }
  simHost.save();
  simHost.state._devPortalNeedsRender = true;
  renderDevPortalModal(simHost, true);
  return { ok: true, resourceId: resourceId, value: out.data ? out.data.value : 0 };
}

export function handleDevSetConfigAction(simHost, key, explicitValue, commandRouter) {
  if (!simHost || !simHost.state || !simHost.state.world) return { ok: false };
  let val = explicitValue;
  if (typeof val !== 'number' && typeof document !== 'undefined') {
    const inp = document.getElementById('wgDevCfgInput_' + key);
    val = inp ? parseFloat(inp.value) : NaN;
  }
  const out = _dpDispatchPrivileged(simHost, commandRouter, {
    type: PRIVILEGED_COMMAND_TYPES.SET_CONFIG_OVERRIDE,
    payload: { key: key, value: val }
  });
  if (!out || !out.ok) {
    return { ok: false, code: out ? out.code : 'EXECUTION_REJECTED', reason: (out && out.reason) || 'rejected' };
  }
  simHost.save();
  simHost.state._devPortalNeedsRender = true;
  renderDevPortalModal(simHost, true);
  return out.data || { ok: true };
}

export function handleDevResetConfigsAction(simHost, commandRouter) {
  if (!simHost || !simHost.state || !simHost.state.world) return { ok: false };
  const out = _dpDispatchPrivileged(simHost, commandRouter, {
    type: PRIVILEGED_COMMAND_TYPES.RESET_CONFIG_OVERRIDES,
    payload: {}
  });
  if (!out || !out.ok) {
    return { ok: false, code: out ? out.code : 'EXECUTION_REJECTED', reason: (out && out.reason) || 'rejected' };
  }
  simHost.save();
  simHost.state._devPortalNeedsRender = true;
  renderDevPortalModal(simHost, true);
  return { ok: true };
}

export function handleDevTimeJumpAction(simHost, seconds, commandRouter) {
  if (!simHost || !simHost.state || !simHost.state.world) return { ok: false };
  const out = _dpDispatchPrivileged(simHost, commandRouter, {
    type: PRIVILEGED_COMMAND_TYPES.TIME_JUMP,
    payload: { seconds: Number(seconds || 600) }
  });
  if (!out || !out.ok) {
    return { ok: false, code: out ? out.code : 'EXECUTION_REJECTED', reason: (out && out.reason) || 'rejected' };
  }
  simHost.save();
  simHost.state._devPortalNeedsRender = true;
  renderDevPortalModal(simHost, true);
  return { ok: true, jumpedSec: seconds, simTimeMs: out.data ? out.data.simTimeMs : 0 };
}

export function handleDevCompleteQueuesAction(simHost, commandRouter) {
  if (!simHost || !simHost.state || !simHost.state.world) return { ok: false };
  const out = _dpDispatchPrivileged(simHost, commandRouter, {
    type: PRIVILEGED_COMMAND_TYPES.COMPLETE_QUEUES,
    payload: {}
  });
  if (!out || !out.ok) {
    return { ok: false, code: out ? out.code : 'EXECUTION_REJECTED', reason: (out && out.reason) || 'rejected' };
  }
  simHost.save();
  simHost.state._devPortalNeedsRender = true;
  renderDevPortalModal(simHost, true);
  return { ok: true, advancedMs: out.data ? out.data.advancedMs : 0 };
}

export function handleDevSetCampaignPhaseAction(simHost, phaseId, commandRouter) {
  if (!simHost || !simHost.state || !simHost.state.world) return { ok: false };
  const validPhases = ['settler_pioneer', 'city_founded', 'frontier_expansion', 'endgame'];
  const clean = (phaseId && validPhases.indexOf(String(phaseId)) !== -1) ? String(phaseId) : 'auto';
  const out = _dpDispatchPrivileged(simHost, commandRouter, {
    type: PRIVILEGED_COMMAND_TYPES.SET_PHASE,
    payload: { phase: clean }
  });
  if (!out || !out.ok) {
    return { ok: false, code: out ? out.code : 'EXECUTION_REJECTED', reason: (out && out.reason) || 'rejected' };
  }
  simHost.save();
  simHost.state._devPortalNeedsRender = true;
  renderDevPortalModal(simHost, true);
  return { ok: true, campaignPhaseOverride: clean === 'auto' ? null : clean };
}

export function handleDevSpawnCombatSiteAction(simHost, explicitOptions, commandRouter) {
  if (!simHost || !simHost.state || !simHost.state.world) {
    return { ok: false, reason: 'No active campaign world' };
  }
  const opts = Object.assign({}, explicitOptions || {});
  if (typeof document !== 'undefined') {
    const portalBody = document.getElementById('wgDevPortalBody');
    if (portalBody && typeof portalBody.querySelector === 'function') {
      if (!opts.archetypeId) {
        const typeEl = portalBody.querySelector('#wgDevCombatSiteType');
        if (typeEl && typeEl.value) opts.archetypeId = typeEl.value;
      }
      if (typeof opts.enemyPower !== 'number') {
        const pwrEl = portalBody.querySelector('#wgDevCombatSitePower');
        if (pwrEl && pwrEl.value) opts.enemyPower = parseInt(pwrEl.value, 10);
      }
      if (typeof opts.x !== 'number' && typeof opts.y !== 'number') {
        const xEl = portalBody.querySelector('#wgDevCombatSiteX');
        const yEl = portalBody.querySelector('#wgDevCombatSiteY');
        if (xEl && yEl && xEl.value !== '' && yEl.value !== '') {
          const px = parseInt(xEl.value, 10);
          const py = parseInt(yEl.value, 10);
          if (isFinite(px) && isFinite(py)) {
            opts.x = px;
            opts.y = py;
          }
        }
      }
    }
  }

  const out = _dpDispatchPrivileged(simHost, commandRouter, {
    type: PRIVILEGED_COMMAND_TYPES.SPAWN_COMBAT_SITE,
    payload: opts
  });
  const res = (out && out.ok && out.data) ? out.data : { ok: false, code: out ? out.code : 'EXECUTION_REJECTED', reason: (out && out.reason) || 'Invalid location' };
  if (res.ok && res.target) {
    const t = res.target;
    simHost.state._devCombatSiteFeedback = '✓ Spawned ' + t.name + ' (Power ' + t.enemyPower + ') at (' + t.x + ', ' + t.y + ')' +
      (t.discovered ? ' [Discovered]' : ' [Unexplored — scout to discover]') +
      (res.usedFallbackLocation ? ' (used nearest valid hex)' : '');
    simHost.save();
  } else {
    simHost.state._devCombatSiteFeedback = '✕ Spawn failed: ' + ((res && res.reason) || 'Invalid location');
  }
  simHost.state._devPortalNeedsRender = true;
  renderDevPortalModal(simHost, true);
  return res;
}
