// Authority-Aware Server / ACC-01 / Military / Crafting / Diagnostics Tab for Consolidated Developer Console (AT-F04.2D)
// Separate Admin Operator Authentication (never shares player credentials or localStorage).
// Strictly invokes audited local-dev-only /api/admin/* endpoints in remote mode, or local privileged tools in local mode.

import { DEFAULT_ACCELERATOR_STARTING_PACKAGE, addAcceleratorStacksToPlayer } from '../data/accelerators.js';
import { getPlayerAcceleratorStacks } from './acceleratorUi.js';

function _rdcEsc(str) {
  return String(str === undefined || str === null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function _idemKey(prefix) {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return prefix + '_' + crypto.randomUUID();
  }
  return prefix + '_' + Date.now() + '_' + Math.floor(Math.random() * 1000000000);
}

let adminAuthState = {
  checked: false,
  checking: false,
  authenticated: false,
  username: '',
  notice: '',
  error: '',
  diagnostics: null,
  jobs: [],
  audit: [],
  overworldInspect: null,
  boundTargetKey: ''
};

// Clear stale diagnostics/target feedback whenever active player/campaign changes (AT-F04.2D.2)
// Never clears the independent admin operator session cookie itself.
export function resetRemoteDevConsoleTargetState() {
  adminAuthState.notice = '';
  adminAuthState.error = '';
  adminAuthState.diagnostics = null;
  adminAuthState.jobs = [];
  adminAuthState.audit = [];
  adminAuthState.overworldInspect = null;
  adminAuthState.boundTargetKey = '';
}

export function checkAdminOperatorSession(remoteController, onRender) {
  if (adminAuthState.checking) return Promise.resolve();
  adminAuthState.checking = true;
  return _adminFetch(remoteController, 'GET', '/api/admin/me').then(function(res) {
    adminAuthState.checked = true;
    adminAuthState.checking = false;
    const prevAuth = adminAuthState.authenticated;
    const prevUser = adminAuthState.username;
    if (res.ok && res.json && res.json.ok && res.json.admin) {
      adminAuthState.authenticated = true;
      adminAuthState.username = res.json.admin.username || res.json.admin.actorIdentifier || res.json.admin.email || 'admin';
    } else {
      adminAuthState.authenticated = false;
      adminAuthState.username = '';
    }
    if ((adminAuthState.authenticated !== prevAuth || adminAuthState.username !== prevUser) && typeof onRender === 'function') {
      onRender();
    }
  });
}

function _apiBase(remoteController) {
  const adapter = remoteController && remoteController.getRemoteAdapter ? remoteController.getRemoteAdapter() : null;
  if (adapter && typeof adapter.getApiBaseUrl === 'function') return adapter.getApiBaseUrl();
  if (typeof window !== 'undefined' && window.location) {
    const params = new URLSearchParams(window.location.search || '');
    const api = params.get('api');
    if (api) return api.replace(/\/+$/, '');
  }
  return 'http://127.0.0.1:3001';
}

function _adminFetch(remoteController, method, path, body, extraHeaders) {
  const base = _apiBase(remoteController);
  const headers = Object.assign({ Accept: 'application/json' }, extraHeaders || {});
  const init = { method: method, credentials: 'include', headers: headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    headers['X-Aethelgard-CSRF'] = '1';
    init.body = JSON.stringify(body);
  }
  return fetch(base + path, init).then(function(res) {
    return res.text().then(function(txt) {
      let json = null;
      try { json = txt ? JSON.parse(txt) : null; } catch (_e) {}
      return { ok: res.ok, status: res.status, json: json };
    });
  }).catch(function(err) {
    return { ok: false, status: 0, json: { ok: false, code: 'SERVER_UNREACHABLE', reason: String(err && err.message ? err.message : err) } };
  });
}

export function renderServerAndAccTabHtml(snap, devConsole, remoteController) {
  const isRemote = Boolean(remoteController && remoteController.isRemoteWorkspaceActive && remoteController.isRemoteWorkspaceActive());
  const activeHost = remoteController && remoteController.getActiveHost ? remoteController.getActiveHost() : null;
  const st = activeHost ? activeHost.state : null;
  const world = st && st.world ? st.world : null;
  const cities = world && world.cities ? Object.values(world.cities) : [];
  const activeCity = (world && world.activeCityId && world.cities && world.cities[world.activeCityId]) || cities[0] || null;
  const accStacks = st ? getPlayerAcceleratorStacks(st) : [];
  const garrison = (world && Array.isArray(world.troopGroups)) ? world.troopGroups.filter(function(g) {
    return g && (!activeCity || g.locationId === activeCity.id) && Number(g.count || 0) > 0;
  }) : [];
  const milQueue = (activeCity && Array.isArray(activeCity.troopTrainingQueue)) ? activeCity.troopTrainingQueue : [];
  const craftQueue = (activeCity && Array.isArray(activeCity.craftingQueue)) ? activeCity.craftingQueue : [];
  const rMeta = (st && st._remoteAuthority) || null;

  const accSummaryHtml = accStacks.length === 0
    ? '<span class="text-[#64748b]">No accelerator stacks held.</span>'
    : accStacks.map(function(s) {
        return '<span class="px-1.5 py-0.5 rounded bg-[#080b11] border border-[#334155] text-[10px] text-[#7dd3fc]">' + _rdcEsc(s.label || s.itemKey) + ' x' + Number(s.quantity || 0) + '</span>';
      }).join(' ');

  const garrHtml = garrison.length === 0
    ? '<span class="text-[#64748b]">Empty Barracks garrison.</span>'
    : garrison.map(function(g) {
        return '<span class="px-1.5 py-0.5 rounded bg-[#080b11] border border-[#f87171]/40 text-[10px] text-[#fecaca]">' + _rdcEsc(g.troopDefId) + ' Lv.' + Number(g.level || 1) + ' x' + Number(g.count || 0) + '</span>';
      }).join(' ');

  const milHtml = milQueue.length === 0
    ? '<span class="text-[#64748b]">No active military batches.</span>'
    : milQueue.map(function(q) {
        return '<div class="text-[10px] text-[#fca5a5]">[' + _rdcEsc(q.status) + '] ' + _rdcEsc(q.jobKind) + ' ' + _rdcEsc(q.troopDefId) + ' x' + Number(q.quantity || 1) + ' (Total ' + Math.round(Number(q.totalDurationMs || 0) / 1000) + 's)</div>';
      }).join('');

  const craftHtml = craftQueue.length === 0
    ? '<span class="text-[#64748b]">Smeltery queue idle.</span>'
    : craftQueue.map(function(c) {
        return '<div class="text-[10px] text-[#fdba74]">[' + _rdcEsc(c.status) + '] ' + _rdcEsc(c.recipeId) + ' x' + Number(c.batches || 1) + '</div>';
      }).join('');

  // Local mode panel
  if (!isRemote) {
    return (
      '<div class="space-y-3 font-mono text-[11px]">' +
        '<div class="p-2.5 rounded bg-[#0b111e] border border-[#fbbf24]/40 flex flex-wrap items-center justify-between gap-2">' +
          '<div><span class="px-1.5 py-0.5 rounded bg-[#451a03] text-[#fbbf24] font-bold">LOCAL PROTOTYPE MODE</span> ' +
          '<span class="text-[#cbd5e1] ml-1">Active City: <strong>' + _rdcEsc(activeCity ? activeCity.name : 'None') + '</strong></span></div>' +
          '<button type="button" data-dev-action="grant-local-accel-pkg" class="px-2.5 py-1 rounded bg-[#0369a1] hover:bg-[#0284c7] text-white font-bold cursor-pointer">⚡ Grant Local ACC-01 Package (88 items)</button>' +
        '</div>' +
        '<div class="grid grid-cols-1 md:grid-cols-2 gap-2.5">' +
          '<div class="p-2.5 rounded bg-[#0b111e] border border-[#283347] space-y-1.5"><div class="text-[#7dd3fc] font-bold uppercase text-[10px]">⚡ ACC-01 Inventory</div><div class="flex flex-wrap gap-1">' + accSummaryHtml + '</div></div>' +
          '<div class="p-2.5 rounded bg-[#0b111e] border border-[#283347] space-y-1.5"><div class="text-[#f87171] font-bold uppercase text-[10px]">⚔️ Barracks Garrison &amp; Atomic Batches</div><div class="flex flex-wrap gap-1">' + garrHtml + '</div>' + milHtml + '</div>' +
          '<div class="p-2.5 rounded bg-[#0b111e] border border-[#283347] space-y-1.5"><div class="text-[#fb923c] font-bold uppercase text-[10px]">🔥 Smeltery Crafting Queue</div>' + craftHtml + '</div>' +
        '</div>' +
      '</div>'
    );
  }

  // Remote Authoritative Mode panel (with separate Admin Operator Auth!)
  const targetKey = (rMeta ? (String(rMeta.campaignId || '') + ':' + String(rMeta.playerId || '')) : '');
  if (targetKey && adminAuthState.boundTargetKey && adminAuthState.boundTargetKey !== targetKey) {
    resetRemoteDevConsoleTargetState();
  }
  adminAuthState.boundTargetKey = targetKey;

  const cityOpts = cities.map(function(c) {
    const sel = activeCity && c.id === activeCity.id ? ' selected' : '';
    return '<option value="' + _rdcEsc(c.id) + '"' + sel + '>' + _rdcEsc(c.name) + ' (' + _rdcEsc(c.id) + ')</option>';
  }).join('');

  const adminSection = !adminAuthState.authenticated
    ? (
      '<div data-testid="dev-admin-auth-box" class="p-3 rounded bg-[#0b111e] border border-[#f59e0b]/50 space-y-2">' +
        '<div class="text-[#fbbf24] font-bold">🔐 Separate Admin Operator Authentication (Local Dev Only)</div>' +
        '<div class="text-[10px] text-[#94a3b8]">Remote developer mutations require an independent system_admin session (separate from your player account). Denied in production.</div>' +
        '<div class="flex flex-wrap items-center gap-2">' +
          '<input data-testid="dev-admin-username" data-dev-field="adminUser" type="text" placeholder="admin username" autocomplete="username" class="px-2 py-1 rounded bg-[#080b11] border border-[#334155] text-[#e6edf3] w-36" />' +
          '<input data-testid="dev-admin-password" data-dev-field="adminPass" type="password" placeholder="password" autocomplete="current-password" class="px-2 py-1 rounded bg-[#080b11] border border-[#334155] text-[#e6edf3] w-36" />' +
          '<button type="button" data-testid="dev-admin-login-btn" data-dev-remote-action="admin-login" class="px-3 py-1 rounded bg-[#d97706] hover:bg-[#b45309] text-white font-bold cursor-pointer">Sign In as Admin Operator</button>' +
          '<a href="/admin.html" target="_blank" class="px-2 py-1 rounded bg-[#1e293b] text-[#7dd3fc] border border-[#38bdf8]/40">Open Admin Console ↗</a>' +
        '</div>' +
      '</div>'
    )
    : (
      '<div data-testid="dev-remote-tools-box" class="p-3 rounded bg-[#0b111e] border border-[#34d399]/50 space-y-2.5">' +
        '<div class="flex flex-wrap items-center justify-between gap-2">' +
          '<span class="text-[#34d399] font-bold">✅ Authorized Operator: ' + _rdcEsc(adminAuthState.username) + ' (Audited Local-Dev Tools)</span>' +
          '<div class="flex items-center gap-1.5">' +
            '<button type="button" data-testid="dev-remote-inspect-overworld" data-dev-remote-action="inspect-overworld" class="px-2 py-0.5 rounded bg-[#0f4c5c] text-[#cffafe] cursor-pointer">🗺️ Inspect Overworld</button>' +
            '<button type="button" data-dev-remote-action="load-diagnostics" class="px-2 py-0.5 rounded bg-[#1e3a5f] text-[#e0f2fe] cursor-pointer">Load Jobs &amp; Diagnostics</button>' +
            '<button type="button" data-dev-remote-action="admin-logout" class="px-2 py-0.5 rounded bg-[#3f1d2e] text-[#fda4af] cursor-pointer">Admin Sign Out</button>' +
          '</div>' +
        '</div>' +
        '<div class="flex flex-wrap items-center gap-1.5">' +
          '<span class="text-[#94a3b8]">Target City:</span>' +
          '<select data-dev-field="remoteCitySel" class="px-2 py-0.5 rounded bg-[#080b11] border border-[#334155] text-[#f8fafc]">' + cityOpts + '</select>' +
          '<button type="button" data-testid="dev-remote-grant-acc-pkg" data-dev-remote-action="grant-acc-pkg" class="px-2 py-1 rounded bg-[#0369a1] hover:bg-[#0284c7] text-white font-bold cursor-pointer">⚡ Grant ACC-01 Package (88)</button>' +
          '<button type="button" data-testid="dev-remote-grant-res" data-dev-remote-action="grant-resources" class="px-2 py-1 rounded bg-[#065f46] hover:bg-[#047857] text-white cursor-pointer">+1000 All Resources</button>' +
          '<button type="button" data-testid="dev-remote-grant-rp" data-dev-remote-action="grant-rp" class="px-2 py-1 rounded bg-[#6d28d9] hover:bg-[#5b21b6] text-white cursor-pointer">+200 General RP</button>' +
        '</div>' +
        '<div class="flex flex-wrap items-center gap-1.5 pt-1 border-t border-[#1e293b]">' +
          '<span class="text-[#94a3b8]">Repeatable Remote Scenarios:</span>' +
          '<button type="button" data-testid="dev-remote-scen-acc" data-dev-remote-action="scenario" data-preset="remote_acc_ready" class="px-2 py-0.5 rounded bg-[#1e293b] hover:bg-[#334155] text-[#7dd3fc] border border-[#38bdf8]/40 cursor-pointer">ACC-01 + All Facilities Ready</button>' +
          '<button type="button" data-dev-remote-action="scenario" data-preset="remote_research_ready" class="px-2 py-0.5 rounded bg-[#1e293b] hover:bg-[#334155] text-[#c084fc] border border-[#a855f7]/40 cursor-pointer">Research Ready</button>' +
          '<button type="button" data-dev-remote-action="scenario" data-preset="remote_smeltery_ready" class="px-2 py-0.5 rounded bg-[#1e293b] hover:bg-[#334155] text-[#fb923c] border border-[#f97316]/40 cursor-pointer">Smeltery Ready</button>' +
          '<button type="button" data-dev-remote-action="scenario" data-preset="remote_military_ready" class="px-2 py-0.5 rounded bg-[#1e293b] hover:bg-[#334155] text-[#fca5a5] border border-[#ef4444]/40 cursor-pointer">Military Ready</button>' +
        '</div>' +
        '<div class="flex flex-wrap items-center gap-1.5 pt-1 border-t border-[#1e293b]">' +
          '<span class="text-[#94a3b8]">Quick Setup:</span>' +
          '<select data-dev-field="remoteBldSel" class="px-1.5 py-0.5 rounded bg-[#080b11] border border-[#334155] text-[#f8fafc]">' +
            '<option value="arcane_academy">Arcane Academy</option><option value="smeltery">Smeltery</option><option value="barracks">Barracks</option><option value="fighter_camp">Fighter Camp</option><option value="archer_camp">Archer Camp</option><option value="warehouse">Warehouse</option>' +
          '</select>' +
          '<button type="button" data-dev-remote-action="setup-building" class="px-2 py-0.5 rounded bg-[#334155] text-white cursor-pointer">Place Lv.1</button>' +
          '<button type="button" data-dev-remote-action="grant-troops" class="px-2 py-0.5 rounded bg-[#7f1d1d] text-[#fecaca] cursor-pointer">+3 Infantry Lv.1</button>' +
          '<button type="button" data-testid="dev-remote-spawn-settler" data-dev-remote-action="spawn-settler" class="px-2 py-0.5 rounded bg-[#065f46] text-[#a7f3d0] cursor-pointer">🧭 Spawn Test Settler (Dev)</button>' +
        '</div>' +
        (adminAuthState.overworldInspect ? (
          '<div data-testid="dev-remote-overworld-inspect" class="text-[10px] text-[#cbd5e1] pt-1 border-t border-[#1e293b] space-y-0.5">' +
            '<div class="text-[#67e8f9] font-bold">🗺️ Overworld Support Inspection (Seed: ' + _rdcEsc(adminAuthState.overworldInspect.world ? adminAuthState.overworldInspect.world.seedCode : '') + ')</div>' +
            '<div>Units: ' + Number((adminAuthState.overworldInspect.units || []).length) +
              ' • Locations: ' + Number((adminAuthState.overworldInspect.locations || []).length) +
              ' • Pending March Jobs: ' + Number((adminAuthState.overworldInspect.pendingMarchJobs || []).length) +
              ((adminAuthState.overworldInspect.visibilityDiagnostics && adminAuthState.overworldInspect.visibilityDiagnostics[0])
                ? (' • Explored: ' + adminAuthState.overworldInspect.visibilityDiagnostics[0].exploredHexes + '/' + adminAuthState.overworldInspect.visibilityDiagnostics[0].totalHexes)
                : '') +
            '</div>' +
          '</div>'
        ) : '') +
        (adminAuthState.diagnostics ? '<div class="text-[10px] text-[#94a3b8] pt-1 border-t border-[#1e293b]">Diagnostics: DB=' + _rdcEsc(adminAuthState.diagnostics.status) + ' • Pending Jobs=' + Number((adminAuthState.jobs || []).length) + ' • Audit=' + Number((adminAuthState.audit || []).length) + '</div>' : '') +
      '</div>'
    );

  return (
    '<div class="space-y-3 font-mono text-[11px]">' +
      '<div class="p-2.5 rounded bg-[#0b111e] border border-[#34d399]/50 flex flex-wrap items-center justify-between gap-2">' +
        '<div><span class="px-1.5 py-0.5 rounded bg-[#065f46] text-[#a7f3d0] font-bold">SERVER AUTHORITATIVE</span> ' +
        '<span class="text-[#cbd5e1] ml-1">Account: <strong>' + _rdcEsc(rMeta ? (rMeta.userEmail || rMeta.userName || '') : '') + '</strong> • Campaign: <strong>' + _rdcEsc(rMeta ? rMeta.campaignId : '') + '</strong> • Player: <strong>' + _rdcEsc(rMeta ? rMeta.playerId : '') + '</strong> • City: <strong>' + _rdcEsc(activeCity ? activeCity.name : '') + '</strong></span></div>' +
        '<span class="text-[#94a3b8]">Local simHost mutations disabled</span>' +
      '</div>' +
      (adminAuthState.notice ? '<div data-testid="dev-remote-notice" class="p-2 rounded bg-[#0f2942] border border-[#38bdf8] text-[#e0f2fe]">' + _rdcEsc(adminAuthState.notice) + '</div>' : '') +
      (adminAuthState.error ? '<div data-testid="dev-remote-error" class="p-2 rounded bg-[#450a0a] border border-[#ef4444] text-[#fecaca]">' + _rdcEsc(adminAuthState.error) + '</div>' : '') +
      adminSection +
      '<div class="grid grid-cols-1 md:grid-cols-3 gap-2">' +
        '<div class="p-2 rounded bg-[#0b111e] border border-[#283347] space-y-1"><div class="text-[#7dd3fc] font-bold text-[10px] uppercase">⚡ ACC-01 Stacks</div><div class="flex flex-wrap gap-1">' + accSummaryHtml + '</div></div>' +
        '<div class="p-2 rounded bg-[#0b111e] border border-[#283347] space-y-1"><div class="text-[#f87171] font-bold text-[10px] uppercase">⚔️ Garrison &amp; Batches</div><div class="flex flex-wrap gap-1">' + garrHtml + '</div>' + milHtml + '</div>' +
        '<div class="p-2 rounded bg-[#0b111e] border border-[#283347] space-y-1"><div class="text-[#fb923c] font-bold text-[10px] uppercase">🔥 Smeltery Queue</div>' + craftHtml + '</div>' +
      '</div>' +
    '</div>'
  );
}

export function handleRemoteDevConsoleAction(action, btn, remoteController, onRender) {
  adminAuthState.notice = '';
  adminAuthState.error = '';
  const activeHost = remoteController && remoteController.getActiveHost ? remoteController.getActiveHost() : null;
  const st = activeHost ? activeHost.state : null;
  const rMeta = (st && st._remoteAuthority) || {};
  const campId = rMeta.campaignId || '';
  const playerId = rMeta.playerId || '';
  const citySel = typeof document !== 'undefined' ? document.querySelector('[data-dev-field="remoteCitySel"]') : null;
  const cityId = (citySel && citySel.value) || (st && st.world && st.world.activeCityId) || '';

  function finish(res, okMsg) {
    if (res && res.ok) {
      adminAuthState.notice = okMsg;
      if (remoteController && remoteController.handleRemoteRefresh) {
        return remoteController.handleRemoteRefresh().then(function() { onRender(); });
      }
    } else {
      if (res && (res.status === 401 || (res.status === 403 && res.json && res.json.code === 'ADMIN_FORBIDDEN'))) {
        adminAuthState.authenticated = false;
        adminAuthState.username = '';
        resetRemoteDevConsoleTargetState();
      }
      adminAuthState.error = (res && res.json && (res.json.reason || res.json.code)) || 'Operation failed.';
    }
    onRender();
    return Promise.resolve();
  }

  if (action === 'admin-login') {
    const uEl = document.querySelector('[data-dev-field="adminUser"]');
    const pEl = document.querySelector('[data-dev-field="adminPass"]');
    const username = uEl ? uEl.value.trim() : '';
    const password = pEl ? pEl.value : '';
    return _adminFetch(remoteController, 'POST', '/api/admin/auth/login', { username: username, password: password }).then(function(res) {
      if (res.ok && res.json && res.json.ok) {
        adminAuthState.authenticated = true;
        adminAuthState.username = (res.json.admin && (res.json.admin.username || res.json.admin.email)) || username;
        adminAuthState.notice = 'Signed in as authorized admin operator.';
        if (pEl) pEl.value = '';
      } else {
        adminAuthState.error = (res.json && (res.json.reason || res.json.code)) || 'Admin login failed.';
      }
      onRender();
    });
  }

  if (action === 'admin-logout') {
    return _adminFetch(remoteController, 'POST', '/api/admin/auth/logout', {}).then(function() {
      adminAuthState.authenticated = false;
      adminAuthState.username = '';
      resetRemoteDevConsoleTargetState();
      adminAuthState.notice = 'Signed out of admin operator session.';
      onRender();
    });
  }

  if (action === 'grant-acc-pkg') {
    return _adminFetch(remoteController, 'POST', '/api/admin/campaigns/' + encodeURIComponent(campId) + '/players/' + encodeURIComponent(playerId) + '/accelerators/grant', {
      mode: 'starting_package',
      reason: 'Dev Console playtest grant'
    }, { 'X-Idempotency-Key': _idemKey('dev_acc') }).then(function(r) { return finish(r, 'Granted ACC-01 starting package (88 items).'); });
  }

  if (action === 'grant-resources') {
    return _adminFetch(remoteController, 'POST', '/api/admin/campaigns/' + encodeURIComponent(campId) + '/dev/resources', {
      playerId: playerId, cityId: cityId, mode: 'add',
      resources: { food: 1000, water: 1000, wood: 1000, stone: 1000, gold: 1000, ore: 200 },
      reason: 'Dev Console resource grant'
    }, { 'X-Idempotency-Key': _idemKey('dev_res') }).then(function(r) { return finish(r, 'Granted +1000 resources & +200 ore to ' + cityId + '.'); });
  }

  if (action === 'grant-rp') {
    return _adminFetch(remoteController, 'POST', '/api/admin/campaigns/' + encodeURIComponent(campId) + '/dev/rp', {
      playerId: playerId, currencyId: 'rp_general', mode: 'add', amount: 200,
      reason: 'Dev Console RP grant'
    }, { 'X-Idempotency-Key': _idemKey('dev_rp') }).then(function(r) { return finish(r, 'Granted +200 General RP.'); });
  }

  if (action === 'scenario') {
    const preset = btn ? btn.getAttribute('data-preset') : 'remote_acc_ready';
    return _adminFetch(remoteController, 'POST', '/api/admin/campaigns/' + encodeURIComponent(campId) + '/dev/scenario', {
      playerId: playerId, cityId: cityId, preset: preset,
      reason: 'Dev Console scenario ' + preset
    }, { 'X-Idempotency-Key': _idemKey('dev_scen') }).then(function(r) { return finish(r, 'Applied remote scenario "' + preset + '" to ' + cityId + '.'); });
  }

  if (action === 'setup-building') {
    const bEl = document.querySelector('[data-dev-field="remoteBldSel"]');
    const bId = bEl ? bEl.value : 'arcane_academy';
    return _adminFetch(remoteController, 'POST', '/api/admin/campaigns/' + encodeURIComponent(campId) + '/dev/building', {
      playerId: playerId, cityId: cityId, buildingId: bId, level: 1,
      reason: 'Dev Console building setup'
    }, { 'X-Idempotency-Key': _idemKey('dev_bld') }).then(function(r) { return finish(r, 'Placed ' + bId + ' Lv.1 in ' + cityId + '.'); });
  }

  if (action === 'grant-troops') {
    return _adminFetch(remoteController, 'POST', '/api/admin/campaigns/' + encodeURIComponent(campId) + '/dev/troops', {
      playerId: playerId, cityId: cityId, troopDefId: 'infantry', level: 1, quantity: 3,
      reason: 'Dev Console garrison grant'
    }, { 'X-Idempotency-Key': _idemKey('dev_trp') }).then(function(r) { return finish(r, 'Granted +3 Infantry Lv.1 to ' + cityId + ' Barracks.'); });
  }

  if (action === 'spawn-settler') {
    return _adminFetch(remoteController, 'POST', '/api/admin/campaigns/' + encodeURIComponent(campId) + '/dev/settler', {
      playerId: playerId,
      isExpansionUnit: false,
      reason: 'Dev Console AT-F04.3A test settler'
    }, { 'X-Idempotency-Key': _idemKey('dev_set') }).then(function(r) { return finish(r, 'Spawned test Settler for ' + playerId + '.'); });
  }

  if (action === 'inspect-overworld') {
    return _adminFetch(remoteController, 'GET', '/api/admin/campaigns/' + encodeURIComponent(campId) + '/overworld?playerId=' + encodeURIComponent(playerId)).then(function(r) {
      if (r && (r.status === 401 || (r.status === 403 && r.json && r.json.code === 'ADMIN_FORBIDDEN'))) {
        adminAuthState.authenticated = false;
        adminAuthState.username = '';
        resetRemoteDevConsoleTargetState();
        adminAuthState.error = (r.json && (r.json.reason || r.json.code)) || 'Admin session expired.';
        onRender();
        return;
      }
      if (r && r.ok && r.json) {
        adminAuthState.overworldInspect = r.json;
        adminAuthState.notice = 'Loaded Overworld support inspection for ' + playerId + '.';
      } else {
        adminAuthState.error = (r && r.json && (r.json.reason || r.json.code)) || 'Failed to inspect Overworld.';
      }
      onRender();
    });
  }

  if (action === 'load-diagnostics') {
    return Promise.all([
      _adminFetch(remoteController, 'GET', '/api/admin/diagnostics'),
      _adminFetch(remoteController, 'GET', '/api/admin/campaigns/' + encodeURIComponent(campId) + '/jobs?limit=20'),
      _adminFetch(remoteController, 'GET', '/api/admin/audit?limit=10')
    ]).then(function(all) {
      const authFailed = all.find(function(r) {
        return r && (r.status === 401 || (r.status === 403 && r.json && r.json.code === 'ADMIN_FORBIDDEN'));
      });
      if (authFailed) {
        adminAuthState.authenticated = false;
        adminAuthState.username = '';
        resetRemoteDevConsoleTargetState();
        adminAuthState.error = (authFailed.json && (authFailed.json.reason || authFailed.json.code)) || 'Admin session expired.';
        onRender();
        return;
      }
      adminAuthState.diagnostics = all[0].ok ? all[0].json : null;
      adminAuthState.jobs = (all[1].ok && all[1].json && Array.isArray(all[1].json.jobs)) ? all[1].json.jobs : [];
      adminAuthState.audit = (all[2].ok && all[2].json && Array.isArray(all[2].json.entries)) ? all[2].json.entries : [];
      const anyErr = all.find(function(r) { return !r || !r.ok; });
      if (anyErr) {
        adminAuthState.error = (anyErr.json && (anyErr.json.reason || anyErr.json.code)) || 'Some diagnostic endpoints failed.';
      } else {
        adminAuthState.notice = 'Refreshed server diagnostics, jobs, and audit log.';
      }
      onRender();
    });
  }

  return Promise.resolve();
}

export function grantLocalAcceleratorPackage(simHost) {
  if (!simHost || !simHost.state || !simHost.state.world) return { ok: false, reason: 'No active local world.' };
  const pkgItems = Array.isArray(DEFAULT_ACCELERATOR_STARTING_PACKAGE)
    ? DEFAULT_ACCELERATOR_STARTING_PACKAGE
    : (DEFAULT_ACCELERATOR_STARTING_PACKAGE && Array.isArray(DEFAULT_ACCELERATOR_STARTING_PACKAGE.items) ? DEFAULT_ACCELERATOR_STARTING_PACKAGE.items : []);
  addAcceleratorStacksToPlayer(simHost.state.world, pkgItems);
  simHost.state._dirty = true;
  return { ok: true, totalItems: 88 };
}
