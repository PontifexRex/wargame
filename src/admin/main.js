// Aethelgard Separate Administration Console Application (ADM-01B)
// Desktop-first accessible UI: Overview, Accounts (Create/Edit/Reset Password/Disable/Reactivate/Sessions/Delete),
// Campaign Memberships (Revoke/Reactivate), and Append-Only Audit Log.

import { createAdminClientAdapter, resolveAdminApiBaseUrl } from './adminClientAdapter.js';

function esc(v) {
  return String(v === undefined || v === null ? '' : v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtDate(d) {
  if (!d) return 'Unavailable';
  try { return new Date(d).toLocaleString(); } catch (_e) { return String(d); }
}

function fmtSimDuration(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(Number(ms))) return 'Unavailable';
  const totalSec = Math.max(0, Math.floor(Number(ms) / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${h}h ${m}m ${s}s (${Math.floor(Number(ms))} ms)`;
}

const adapter = createAdminClientAdapter({ baseUrl: resolveAdminApiBaseUrl() });
const root = document.getElementById('admin-console-root');

let activeTab = 'overview'; // 'overview' | 'campaigns' | 'monitoring' | 'accounts' | 'memberships' | 'audit'
let campaignSearch = '';
let campaignStatusFilter = '';
let campaignJobStatusFilter = '';
let accountSearch = '';
let accountStatusFilter = '';
let accountPage = 1;
let auditOperationFilter = '';
let auditOutcomeFilter = '';
let auditPage = 1;
let busy = false;
let notice = '';
let monitoringAutoRefresh = true;
let monitoringTimer = null;
let monitoringPollInFlight = false;

function stopMonitoringPoll() {
  if (monitoringTimer) {
    clearInterval(monitoringTimer);
    monitoringTimer = null;
  }
}

function syncMonitoringPoll() {
  stopMonitoringPoll();
  const snap = adapter.getSnapshot();
  if (!snap.authenticated || activeTab !== 'monitoring' || !monitoringAutoRefresh) return;
  monitoringTimer = setInterval(async () => {
    if (monitoringPollInFlight) return;
    const cur = adapter.getSnapshot();
    if (!cur.authenticated || activeTab !== 'monitoring' || !monitoringAutoRefresh) {
      stopMonitoringPoll();
      return;
    }
    monitoringPollInFlight = true;
    try {
      await adapter.loadDiagnostics();
    } finally {
      monitoringPollInFlight = false;
    }
  }, 5000);
}

async function refreshTabData() {
  const snap = adapter.getSnapshot();
  if (!snap.authenticated) {
    stopMonitoringPoll();
    return;
  }
  if (activeTab === 'overview') {
    await adapter.loadOverview();
  } else if (activeTab === 'campaigns') {
    await adapter.loadCampaigns({ search: campaignSearch, status: campaignStatusFilter, page: 1 });
    const after = adapter.getSnapshot();
    if (after.selectedCampaign && after.selectedCampaign.campaignId) {
      await adapter.loadCampaignDetail(after.selectedCampaign.campaignId);
      await adapter.loadCampaignJobs(after.selectedCampaign.campaignId, { status: campaignJobStatusFilter, page: 1 });
    }
  } else if (activeTab === 'monitoring') {
    await adapter.loadDiagnostics();
  } else if (activeTab === 'accounts') {
    await adapter.loadAccounts({ search: accountSearch, status: accountStatusFilter, page: accountPage });
    const after = adapter.getSnapshot();
    if (after.selectedAccount && after.selectedAccount.id) {
      await adapter.loadAccountDetail(after.selectedAccount.id);
    }
  } else if (activeTab === 'memberships') {
    await adapter.loadMemberships({});
  } else if (activeTab === 'audit') {
    await adapter.loadAudit({ operation: auditOperationFilter, outcome: auditOutcomeFilter, page: auditPage });
  }
  syncMonitoringPoll();
}

function renderLogin(snap) {
  return `
    <main class="max-w-md mx-auto mt-16 p-6 bg-[#111827] border border-[#263147] rounded-xl shadow-2xl">
      <h1 class="text-xl font-bold text-[#fbbf24] mb-1">Administrator Sign In</h1>
      <p class="text-xs text-[#94a3b8] mb-5">
        Sign in with your administrator username (provisioned via local CLI <code>npm.cmd run admin:bootstrap</code>).
        Player fixture accounts are denied by default.
      </p>
      <form id="admin-login-form" data-testid="admin-login-form" method="post" action="/admin.html" class="space-y-4">
        <div>
          <label for="adminUsernameInput" class="block text-xs font-semibold text-[#cbd5e1] mb-1">Administrator Username</label>
          <input id="adminUsernameInput" data-testid="admin-login-username" name="username" type="text" required autocomplete="username" placeholder="admin"
            class="w-full px-3 py-2 rounded-lg bg-[#080c14] border border-[#334155] text-sm text-white focus:border-[#fbbf24] focus:outline-none" />
        </div>
        <div>
          <label for="adminPassInput" class="block text-xs font-semibold text-[#cbd5e1] mb-1">Password</label>
          <input id="adminPassInput" data-testid="admin-login-password" name="password" type="password" required autocomplete="current-password"
            class="w-full px-3 py-2 rounded-lg bg-[#080c14] border border-[#334155] text-sm text-white focus:border-[#fbbf24] focus:outline-none" />
        </div>
        <button data-testid="admin-login-submit" type="submit" ${busy ? 'disabled' : ''}
          class="w-full py-2.5 rounded-lg bg-[#b45309] hover:bg-[#d97706] text-white font-semibold text-sm cursor-pointer disabled:opacity-50">
          ${busy ? 'Signing In...' : 'Sign In to Administration Console'}
        </button>
      </form>
    </main>
  `;
}

function renderOverview(snap) {
  const ov = snap.overview;
  if (!ov) return '<div class="text-sm text-[#94a3b8]">Loading overview...</div>';
  const c = ov.counts || {};
  const camps = (ov.campaigns || []).map((cp) => `
    <tr class="border-t border-[#1e293b]">
      <td class="py-2 px-3 font-mono text-xs text-[#7dd3fc]">${esc(cp.campaignId)}</td>
      <td class="py-2 px-3 text-sm">${esc(cp.name)}</td>
      <td class="py-2 px-3 text-xs">${cp.clockPaused ? '<span class="text-amber-400">Paused</span>' : '<span class="text-emerald-400">Running</span>'}</td>
      <td class="py-2 px-3 text-xs">${cp.activeMemberCount} / ${cp.memberCount} active</td>
    </tr>
  `).join('');

  return `
    <section data-testid="admin-overview-section" class="space-y-6">
      <div class="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div class="bg-[#111827] border border-[#263147] rounded-lg p-4">
          <div class="text-xs text-[#94a3b8]">Total Accounts</div>
          <div data-testid="admin-stat-accounts" class="text-2xl font-bold text-white mt-1">${c.totalAccounts || 0}</div>
          <div class="text-xs text-[#64748b] mt-1">${c.activeAccounts || 0} active / ${c.disabledAccounts || 0} disabled</div>
        </div>
        <div class="bg-[#111827] border border-[#263147] rounded-lg p-4">
          <div class="text-xs text-[#94a3b8]">Active Admins</div>
          <div class="text-2xl font-bold text-[#fbbf24] mt-1">${c.activeAdmins || 0}</div>
          <div class="text-xs text-[#64748b] mt-1">Last-admin protected</div>
        </div>
        <div class="bg-[#111827] border border-[#263147] rounded-lg p-4">
          <div class="text-xs text-[#94a3b8]">Active Sessions</div>
          <div class="text-2xl font-bold text-[#38bdf8] mt-1">${c.activeSessions || 0}</div>
          <div class="text-xs text-[#64748b] mt-1">PostgreSQL Better Auth</div>
        </div>
        <div class="bg-[#111827] border border-[#263147] rounded-lg p-4">
          <div class="text-xs text-[#94a3b8]">Audit Entries</div>
          <div class="text-2xl font-bold text-[#34d399] mt-1">${c.totalAuditEntries || 0}</div>
          <div class="text-xs text-[#64748b] mt-1">Append-only</div>
        </div>
      </div>

      <div class="bg-[#111827] border border-[#263147] rounded-lg p-4">
        <h2 class="text-sm font-bold text-white mb-2">Campaigns (Navigation Context)</h2>
        <p class="text-xs text-[#94a3b8] mb-3">Use the <strong>Campaigns</strong> tab for authoritative clock pause/resume and read-only scheduled-job inspection, or <strong>Monitoring</strong> for service health.</p>
        <table class="w-full text-left border-collapse">
          <thead>
            <tr class="text-xs text-[#94a3b8] uppercase">
              <th class="py-2 px-3">Campaign ID</th>
              <th class="py-2 px-3">Name</th>
              <th class="py-2 px-3">Clock</th>
              <th class="py-2 px-3">Memberships</th>
            </tr>
          </thead>
          <tbody>${camps || '<tr><td colspan="4" class="py-3 px-3 text-xs text-[#64748b]">No campaigns.</td></tr>'}</tbody>
        </table>
      </div>
    </section>
  `;
}

function renderAccounts(snap) {
  const pg = snap.accountsPage || { accounts: [], total: 0, page: 1, pageSize: 20 };
  const rows = (pg.accounts || []).map((a) => `
    <tr data-testid="admin-account-row-${esc(a.id)}" class="border-t border-[#1e293b] hover:bg-[#1e293b]/40">
      <td class="py-2 px-3">
        <div class="text-sm font-medium text-white">${esc(a.name)}</div>
        <div class="text-xs text-[#94a3b8]">${a.username ? `<code>${esc(a.username)}</code>` : ''}${a.username && a.email ? ' • ' : ''}${a.email ? esc(a.email) : (!a.username ? esc(a.id) : '')}</div>
      </td>
      <td class="py-2 px-3 text-xs">
        <span class="px-2 py-0.5 rounded-full font-semibold ${a.status === 'active' ? 'bg-emerald-950 text-emerald-300 border border-emerald-700' : 'bg-red-950 text-red-300 border border-red-700'}">
          ${esc(a.status)}
        </span>
        ${a.hasAdminGrant ? '<span class="ml-1 px-2 py-0.5 rounded-full bg-amber-950 text-amber-300 border border-amber-700 font-semibold">admin</span>' : ''}
      </td>
      <td class="py-2 px-3 text-xs text-[#cbd5e1]">${a.activeSessionCount}</td>
      <td class="py-2 px-3 text-xs text-[#cbd5e1]">${a.membershipCount}</td>
      <td class="py-2 px-3 text-right">
        <button data-action="inspect-account" data-account-id="${esc(a.id)}" data-testid="admin-inspect-${esc(a.email)}"
          class="px-3 py-1 rounded bg-[#1e3a5f] hover:bg-[#2563eb] text-xs text-white cursor-pointer">
          Manage
        </button>
      </td>
    </tr>
  `).join('');

  const det = snap.selectedAccount;
  let detailHtml = '';
  if (det) {
    const sessRows = (det.sessions || []).map((s) => `
      <div data-testid="admin-session-${esc(s.sessionId)}" class="flex justify-between items-center gap-2 py-1.5 px-2 rounded bg-[#080c14] border border-[#1e293b] text-xs">
        <div>
          <span class="font-mono text-[#7dd3fc]">${esc(s.sessionId.slice(0, 14))}…</span>
          <span class="ml-2 ${s.active ? 'text-emerald-400' : 'text-[#64748b]'}">${s.active ? 'active' : 'expired'}</span>
          <span class="ml-2 text-[#94a3b8]">Created: ${esc(fmtDate(s.createdAt))}</span>
        </div>
        <button data-action="revoke-session" data-account-id="${esc(det.id)}" data-session-id="${esc(s.sessionId)}"
          class="px-2 py-0.5 rounded bg-red-950 border border-red-700 text-red-200 hover:bg-red-900 cursor-pointer">
          Revoke
        </button>
      </div>
    `).join('') || '<div class="text-xs text-[#64748b]">No active or recent sessions.</div>';

    const memRows = (det.memberships || []).map((m) => `
      <div class="flex justify-between items-center gap-2 py-1.5 px-2 rounded bg-[#080c14] border border-[#1e293b] text-xs">
        <div>
          <strong class="text-white">${esc(m.campaignName)}</strong> (${esc(m.playerId)}) — ${m.cityCount} cities
          <span class="ml-2 px-1.5 py-0.5 rounded ${m.status === 'active' ? 'bg-emerald-950 text-emerald-300' : 'bg-red-950 text-red-300'}">${esc(m.status)}</span>
        </div>
        ${m.status === 'active' ? `
          <button data-action="revoke-membership" data-campaign="${esc(m.campaignId)}" data-player="${esc(m.playerId)}"
            class="px-2 py-0.5 rounded bg-amber-950 border border-amber-700 text-amber-200 cursor-pointer">Revoke Access</button>
        ` : `
          <button data-action="reactivate-membership" data-campaign="${esc(m.campaignId)}" data-player="${esc(m.playerId)}"
            class="px-2 py-0.5 rounded bg-emerald-950 border border-emerald-700 text-emerald-200 cursor-pointer">Reactivate</button>
        `}
      </div>
    `).join('') || '<div class="text-xs text-[#64748b]">No campaign memberships.</div>';

    const elig = det.deleteEligibility || { eligible: false, reasons: [] };

    detailHtml = `
      <div data-testid="admin-account-detail" class="bg-[#111827] border border-[#fbbf24]/50 rounded-lg p-5 space-y-5">
        <div class="flex flex-wrap justify-between items-start gap-2 border-b border-[#1e293b] pb-3">
          <div>
            <h3 class="text-base font-bold text-[#fbbf24]">${esc(det.name)} <span class="text-xs font-mono text-[#94a3b8]">(${esc(det.id)})</span></h3>
            <div class="text-xs text-[#94a3b8]">${det.username ? `Username: <strong>${esc(det.username)}</strong> | ` : ''}${det.email ? `Email: ${esc(det.email)} | ` : ''}Status: <strong data-testid="admin-detail-status">${esc(det.status)}</strong> | Version: ${det.version}</div>
          </div>
          <div class="flex gap-2">
            ${det.status === 'active' ? `
              <button data-action="disable-account" data-account-id="${esc(det.id)}" data-testid="admin-disable-btn"
                class="px-3 py-1.5 rounded bg-red-900 hover:bg-red-800 text-xs font-semibold text-white cursor-pointer">Disable Account</button>
            ` : `
              <button data-action="reactivate-account" data-account-id="${esc(det.id)}" data-testid="admin-reactivate-btn"
                class="px-3 py-1.5 rounded bg-emerald-800 hover:bg-emerald-700 text-xs font-semibold text-white cursor-pointer">Reactivate Account</button>
            `}
          </div>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <form id="admin-edit-account-form" data-account-id="${esc(det.id)}" data-version="${det.version}" class="space-y-2 bg-[#0b1120] p-3 rounded border border-[#1e293b]">
            <div class="text-xs font-bold text-white">Modify Profile (Allowed Fields Only)</div>
            <input data-testid="admin-edit-name" name="name" type="text" value="${esc(det.name)}" required
              class="w-full px-2.5 py-1.5 rounded bg-[#080c14] border border-[#334155] text-xs text-white" placeholder="Display Name" />
            <input data-testid="admin-edit-email" name="email" type="email" value="${esc(det.email || '')}" ${det.email ? 'required' : ''}
              class="w-full px-2.5 py-1.5 rounded bg-[#080c14] border border-[#334155] text-xs text-white" placeholder="${det.email ? 'Email' : 'Email (optional for username-only admin)'}" />
            <button data-testid="admin-edit-submit" type="submit" class="px-3 py-1.5 rounded bg-[#2563eb] text-xs font-semibold text-white cursor-pointer">Save Profile</button>
          </form>

          <form id="admin-reset-password-form" data-account-id="${esc(det.id)}" class="space-y-2 bg-[#0b1120] p-3 rounded border border-[#1e293b]">
            <div class="text-xs font-bold text-white">Reset Password (Revokes All Sessions)</div>
            <input data-testid="admin-reset-new-password" name="newPassword" type="password" required autocomplete="new-password"
              class="w-full px-2.5 py-1.5 rounded bg-[#080c14] border border-[#334155] text-xs text-white"
              placeholder="${det.hasAdminGrant ? 'New Admin Password (non-empty in local dev)' : 'New Player Password (min 10 chars)'}" />
            <input data-testid="admin-reset-reauth-password" name="reauthPassword" type="password" autocomplete="current-password"
              class="w-full px-2.5 py-1.5 rounded bg-[#080c14] border border-[#334155] text-xs text-white" placeholder="Admin Password (if session > 15m old)" />
            <button data-testid="admin-reset-submit" type="submit" class="px-3 py-1.5 rounded bg-amber-700 hover:bg-amber-600 text-xs font-semibold text-white cursor-pointer">Reset Password</button>
          </form>
        </div>

        <div class="space-y-2">
          <div class="flex justify-between items-center">
            <div class="text-xs font-bold text-white">Sessions (Opaque IDs Only — No Raw Tokens)</div>
            <button data-action="revoke-all-sessions" data-account-id="${esc(det.id)}" data-testid="admin-revoke-all-sessions-btn"
              class="px-2.5 py-1 rounded bg-red-950 border border-red-700 text-xs text-red-200 cursor-pointer">Revoke All Sessions</button>
          </div>
          <div data-testid="admin-sessions-list" class="space-y-1">${sessRows}</div>
        </div>

        <div class="space-y-2">
          <div class="text-xs font-bold text-white">Campaign Memberships (Preserves Cities & Queues on Revoke)</div>
          <div class="space-y-1">${memRows}</div>
        </div>

        <div class="bg-red-950/30 border border-red-900 rounded p-3 space-y-2">
          <div class="text-xs font-bold text-red-300">Permanent Deletion (Irreversible — Zero-Dependency Accounts Only)</div>
          ${elig.eligible ? `
            <p class="text-xs text-red-200">This account has zero gameplay dependencies and is eligible for permanent deletion. Audit logs will be retained.</p>
            <form id="admin-delete-account-form" data-account-id="${esc(det.id)}" class="flex flex-wrap gap-2 items-center">
              <input data-testid="admin-delete-confirm-email" name="confirmEmail" type="email" required placeholder="Type ${esc(det.email)} to confirm"
                class="flex-1 min-w-[200px] px-2.5 py-1.5 rounded bg-[#080c14] border border-red-700 text-xs text-white" />
              <input data-testid="admin-delete-reauth-password" name="reauthPassword" type="password" autocomplete="current-password" placeholder="Admin Password (if session > 15m)"
                class="w-56 px-2.5 py-1.5 rounded bg-[#080c14] border border-red-700 text-xs text-white" />
              <button data-testid="admin-delete-submit" type="submit" class="px-3 py-1.5 rounded bg-red-700 hover:bg-red-600 text-xs font-semibold text-white cursor-pointer">Permanently Delete</button>
            </form>
          ` : `
            <p data-testid="admin-delete-blocked-msg" class="text-xs text-amber-200">
              Deletion blocked: ${esc((elig.reasons || []).join(' '))} Use <strong>Disable Account</strong> instead.
            </p>
          `}
        </div>
      </div>
    `;
  }

  return `
    <section data-testid="admin-accounts-section" class="space-y-5">
      <div class="bg-[#111827] border border-[#263147] rounded-lg p-4">
        <h2 class="text-sm font-bold text-white mb-3">Create New Account (No Default Admin Grant or Membership)</h2>
        <form id="admin-create-account-form" data-testid="admin-create-account-form" class="grid grid-cols-1 md:grid-cols-4 gap-2">
          <input data-testid="admin-create-name" name="name" type="text" required placeholder="Display Name"
            class="px-3 py-1.5 rounded bg-[#080c14] border border-[#334155] text-xs text-white" />
          <input data-testid="admin-create-email" name="email" type="email" required placeholder="Email Address"
            class="px-3 py-1.5 rounded bg-[#080c14] border border-[#334155] text-xs text-white" />
          <input data-testid="admin-create-password" name="password" type="password" minlength="10" required autocomplete="new-password" placeholder="Initial Password (min 10)"
            class="px-3 py-1.5 rounded bg-[#080c14] border border-[#334155] text-xs text-white" />
          <button data-testid="admin-create-submit" type="submit" ${busy ? 'disabled' : ''}
            class="px-4 py-1.5 rounded bg-emerald-700 hover:bg-emerald-600 text-xs font-semibold text-white cursor-pointer">
            Create Account
          </button>
        </form>
      </div>

      <div class="bg-[#111827] border border-[#263147] rounded-lg p-4 space-y-3">
        <div class="flex flex-wrap gap-2 items-center justify-between">
          <form id="admin-search-form" class="flex gap-2">
            <input data-testid="admin-search-input" name="search" type="text" value="${esc(accountSearch)}" placeholder="Search email, name, or ID..."
              class="px-3 py-1.5 rounded bg-[#080c14] border border-[#334155] text-xs text-white w-64" />
            <select data-testid="admin-status-filter" name="status" class="px-2 py-1.5 rounded bg-[#080c14] border border-[#334155] text-xs text-white">
              <option value="" ${accountStatusFilter === '' ? 'selected' : ''}>All Statuses</option>
              <option value="active" ${accountStatusFilter === 'active' ? 'selected' : ''}>Active</option>
              <option value="disabled" ${accountStatusFilter === 'disabled' ? 'selected' : ''}>Disabled</option>
            </select>
            <button data-testid="admin-search-submit" type="submit" class="px-3 py-1.5 rounded bg-[#1e293b] border border-[#475569] text-xs text-white cursor-pointer">Filter</button>
          </form>
          <div class="text-xs text-[#94a3b8]">Total: ${pg.total || 0}</div>
        </div>

        <table class="w-full text-left border-collapse">
          <thead>
            <tr class="text-xs text-[#94a3b8] uppercase">
              <th class="py-2 px-3">Account</th>
              <th class="py-2 px-3">Status</th>
              <th class="py-2 px-3">Sessions</th>
              <th class="py-2 px-3">Campaigns</th>
              <th class="py-2 px-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody>${rows || '<tr><td colspan="5" class="py-4 px-3 text-xs text-[#64748b]">No matching accounts.</td></tr>'}</tbody>
        </table>
      </div>

      ${detailHtml}
    </section>
  `;
}

function renderMemberships(snap) {
  const pg = snap.membershipsPage || { memberships: [], provisioningNote: '' };
  const rows = (pg.memberships || []).map((m) => `
    <tr class="border-t border-[#1e293b]">
      <td class="py-2 px-3 text-xs font-mono text-[#7dd3fc]">${esc(m.campaignName)} (${esc(m.campaignId)})</td>
      <td class="py-2 px-3 text-xs">${esc(m.playerId)} / ${esc(m.houseName)}</td>
      <td class="py-2 px-3 text-xs">${esc(m.accountEmail)}</td>
      <td class="py-2 px-3 text-xs">${m.cityCount}</td>
      <td class="py-2 px-3 text-xs">
        <span class="px-2 py-0.5 rounded-full ${m.status === 'active' ? 'bg-emerald-950 text-emerald-300' : 'bg-red-950 text-red-300'}">${esc(m.status)}</span>
      </td>
      <td class="py-2 px-3 text-right">
        ${m.status === 'active' ? `
          <button data-action="revoke-membership" data-campaign="${esc(m.campaignId)}" data-player="${esc(m.playerId)}" data-testid="admin-revoke-mem-${esc(m.campaignId)}-${esc(m.playerId)}"
            class="px-2.5 py-1 rounded bg-amber-950 border border-amber-700 text-xs text-amber-200 cursor-pointer">Revoke</button>
        ` : `
          <button data-action="reactivate-membership" data-campaign="${esc(m.campaignId)}" data-player="${esc(m.playerId)}" data-testid="admin-reactivate-mem-${esc(m.campaignId)}-${esc(m.playerId)}"
            class="px-2.5 py-1 rounded bg-emerald-950 border border-emerald-700 text-xs text-emerald-200 cursor-pointer">Reactivate</button>
        `}
      </td>
    </tr>
  `).join('');

  const memOptions = (pg.memberships || []).map((m) => `
    <option value="${esc(m.campaignId)}::${esc(m.playerId)}">${esc(m.campaignName)} — ${esc(m.playerId)} (${esc(m.accountEmail)})</option>
  `).join('');

  return `
    <section data-testid="admin-memberships-section" class="space-y-5">
      <div class="bg-[#111827] border border-[#263147] rounded-lg p-4 space-y-3">
        <h2 class="text-sm font-bold text-white">Campaign Memberships</h2>
        <p class="text-xs text-[#94a3b8]">${esc(pg.provisioningNote || '')}</p>
        <table class="w-full text-left border-collapse">
          <thead>
            <tr class="text-xs text-[#94a3b8] uppercase">
              <th class="py-2 px-3">Campaign</th>
              <th class="py-2 px-3">Player</th>
              <th class="py-2 px-3">Account</th>
              <th class="py-2 px-3">Cities</th>
              <th class="py-2 px-3">Access</th>
              <th class="py-2 px-3 text-right">Action</th>
            </tr>
          </thead>
          <tbody>${rows || '<tr><td colspan="6" class="py-4 px-3 text-xs text-[#64748b]">No memberships found.</td></tr>'}</tbody>
        </table>
      </div>

      <div data-testid="admin-acc-grant-card" class="bg-[#111827] border border-[#263147] rounded-lg p-4 space-y-3">
        <h3 class="text-sm font-bold text-[#fbbf24]">Grant Progression Accelerators (ACC-01 — Local/Dev/Test Only)</h3>
        <p class="text-xs text-[#94a3b8]">
          Grant the provisional 88-item starting package (1,000 nominal minutes) or a custom accelerator stack to an existing campaign player.
          Audited in <code>admin_audit_log</code>; allowed during pause without advancing simulation time.
        </p>
        <form id="admin-acc-grant-form" data-testid="admin-acc-grant-form" class="grid grid-cols-1 md:grid-cols-3 gap-2 text-xs">
          <select data-testid="admin-acc-target" name="target" required class="px-2.5 py-1.5 rounded bg-[#080c14] border border-[#334155] text-white">
            ${memOptions || '<option value="">No players available</option>'}
          </select>
          <select data-testid="admin-acc-mode" name="mode" class="px-2.5 py-1.5 rounded bg-[#080c14] border border-[#334155] text-white">
            <option value="starting_package">Configured Starting Package (88 items / 1000m)</option>
            <option value="item">Custom Single Stack</option>
          </select>
          <select data-testid="admin-acc-category" name="category" class="px-2.5 py-1.5 rounded bg-[#080c14] border border-[#334155] text-white">
            <option value="construction">Construction (Usable in Inc A)</option>
            <option value="universal">Universal (Usable for Construction in Inc A)</option>
            <option value="research">Research (Stored; usable in Inc B)</option>
            <option value="military_training">Military Training (Stored; usable in Inc B)</option>
          </select>
          <input data-testid="admin-acc-duration" name="durationSec" type="number" min="1" max="2592000" value="300" placeholder="Duration (sec, e.g. 300)"
            class="px-2.5 py-1.5 rounded bg-[#080c14] border border-[#334155] text-white" />
          <input data-testid="admin-acc-quantity" name="quantity" type="number" min="1" max="10000" value="5" placeholder="Quantity"
            class="px-2.5 py-1.5 rounded bg-[#080c14] border border-[#334155] text-white" />
          <input data-testid="admin-acc-reason" name="reason" type="text" maxlength="240" placeholder="Audit reason (optional)"
            class="px-2.5 py-1.5 rounded bg-[#080c14] border border-[#334155] text-white" />
          <input data-testid="admin-acc-reauth" name="reauthPassword" type="password" autocomplete="current-password" placeholder="Admin Password (if session > 15m)"
            class="px-2.5 py-1.5 rounded bg-[#080c14] border border-[#334155] text-white" />
          <div class="md:col-span-2 flex items-center">
            <button data-testid="admin-acc-grant-submit" type="submit" ${busy || !memOptions ? 'disabled' : ''}
              class="px-4 py-1.5 rounded bg-emerald-700 hover:bg-emerald-600 font-semibold text-white cursor-pointer disabled:opacity-50">
              ${busy ? 'Granting...' : 'Grant Accelerators'}
            </button>
          </div>
        </form>
      </div>
    </section>
  `;
}

function renderCampaigns(snap) {
  const pg = snap.campaignsPage || { campaigns: [], total: 0 };
  const rows = (pg.campaigns || []).map((c) => `
    <tr data-testid="admin-campaign-row-${esc(c.campaignId)}" class="border-t border-[#1e293b] hover:bg-[#1e293b]/40">
      <td class="py-2 px-3">
        <div class="text-sm font-medium text-white">${esc(c.name)}</div>
        <div class="text-xs font-mono text-[#7dd3fc]">${esc(c.campaignId)} (${esc(c.seedCode)})</div>
      </td>
      <td class="py-2 px-3 text-xs">
        <span data-testid="admin-campaign-status-${esc(c.campaignId)}" class="px-2 py-0.5 rounded-full font-semibold ${c.clockPaused ? 'bg-amber-950 text-amber-300 border border-amber-700' : 'bg-emerald-950 text-emerald-300 border border-emerald-700'}">
          ${c.clockPaused ? 'PAUSED' : 'RUNNING'}
        </span>
      </td>
      <td class="py-2 px-3 text-xs font-mono text-[#cbd5e1]">${esc(fmtSimDuration(c.simTimeMs))}</td>
      <td class="py-2 px-3 text-xs text-[#cbd5e1]">${c.counts.activeMembers}/${c.counts.members} players • ${c.counts.cities} cities</td>
      <td class="py-2 px-3 text-xs text-[#cbd5e1]">${c.counts.pendingJobs} pending (${c.counts.dueJobs} due)</td>
      <td class="py-2 px-3 text-xs text-[#94a3b8]">${esc(fmtDate(c.lastActivityAt))}</td>
      <td class="py-2 px-3 text-right">
        <button data-action="inspect-campaign" data-campaign-id="${esc(c.campaignId)}" data-testid="admin-inspect-campaign-${esc(c.campaignId)}"
          class="px-3 py-1 rounded bg-[#1e3a5f] hover:bg-[#2563eb] text-xs text-white cursor-pointer">
          Inspect
        </button>
      </td>
    </tr>
  `).join('');

  const det = snap.selectedCampaign;
  let detailHtml = '';
  if (det) {
    const jobsPg = snap.campaignJobsPage || { jobs: [], summary: null, total: 0 };
    const jRows = (jobsPg.jobs || []).map((j) => `
      <tr data-testid="admin-job-row-${esc(j.jobId)}" class="border-t border-[#1e293b] text-xs">
        <td class="py-1.5 px-2 font-mono text-[#7dd3fc]">${esc(j.jobId.slice(0, 24))}</td>
        <td class="py-1.5 px-2 font-mono">${esc(j.jobType)}</td>
        <td class="py-1.5 px-2">
          <span class="px-1.5 py-0.5 rounded ${j.stateLabel === 'due' ? 'bg-red-950 text-red-300' : (j.stateLabel.startsWith('paused') ? 'bg-amber-950 text-amber-300' : 'bg-slate-800 text-slate-200')}">
            ${esc(j.stateLabel)}
          </span>
        </td>
        <td class="py-1.5 px-2 font-mono">${esc(fmtSimDuration(j.dueSimTimeMs))}</td>
        <td class="py-1.5 px-2 font-mono">${j.status === 'pending' ? esc(fmtSimDuration(j.remainingSimMs)) : '—'}</td>
        <td class="py-1.5 px-2 font-mono text-[#94a3b8]">${esc(j.ownerPlayerId)} / ${esc(j.cityId)}</td>
      </tr>
    `).join('') || '<tr><td colspan="6" class="py-3 px-2 text-xs text-[#64748b]">No scheduled jobs match this filter.</td></tr>';

    detailHtml = `
      <div data-testid="admin-campaign-detail" class="bg-[#111827] border border-[#fbbf24]/50 rounded-lg p-5 space-y-5">
        <div class="flex flex-wrap justify-between items-start gap-3 border-b border-[#1e293b] pb-3">
          <div>
            <h3 class="text-base font-bold text-[#fbbf24]">${esc(det.name)} <span class="text-xs font-mono text-[#94a3b8]">(${esc(det.campaignId)})</span></h3>
            <div class="text-xs text-[#94a3b8] mt-1">
              Clock Status: <strong data-testid="admin-campaign-detail-status" class="${det.clockPaused ? 'text-amber-300' : 'text-emerald-300'}">${det.clockPaused ? 'PAUSED' : 'RUNNING'}</strong>
              | Rate: <strong>${det.clockSpeedMultiplier}x</strong>
              | Version: <strong data-testid="admin-campaign-version">${det.version}</strong>
            </div>
          </div>
          <button data-action="refresh-campaign" data-campaign-id="${esc(det.campaignId)}" data-testid="admin-refresh-campaign-btn"
            class="px-3 py-1 rounded bg-[#1e293b] border border-[#475569] text-xs text-white cursor-pointer">
            Refresh
          </button>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div class="bg-[#080c14] border border-[#1e293b] rounded p-3">
            <div class="text-[#94a3b8]">Authoritative Simulation Time (Game Clock)</div>
            <div data-testid="admin-campaign-sim-time" class="font-mono text-sm text-white mt-1">${esc(fmtSimDuration(det.simTimeMs))}</div>
            <div class="text-[11px] text-[#64748b] mt-1">Sim Anchor: ${det.clockSimAnchorMs} ms</div>
          </div>
          <div class="bg-[#080c14] border border-[#1e293b] rounded p-3">
            <div class="text-[#94a3b8]">Server Wall Time (Reference Only)</div>
            <div class="font-mono text-sm text-[#cbd5e1] mt-1">${esc(fmtDate(det.wallTimeMs))}</div>
            <div class="text-[11px] text-[#64748b] mt-1">Wall Anchor: ${esc(fmtDate(det.clockWallAnchorMs))}</div>
          </div>
          <div class="bg-[#080c14] border border-[#1e293b] rounded p-3">
            <div class="text-[#94a3b8]">Scheduled Job Posture</div>
            <div class="text-sm text-white mt-1">${det.counts.pendingJobs} pending • ${det.counts.dueJobs} due</div>
            <div class="text-[11px] text-[#64748b] mt-1">
              ${det.clockPaused ? 'Paused (jobs frozen until resume)' : `Unpaused Overdue Lag: ${det.overdueLagMs} ms`}
            </div>
          </div>
        </div>

        <form id="admin-clock-control-form" data-campaign-id="${esc(det.campaignId)}" data-version="${det.version}" data-paused="${det.clockPaused ? '1' : '0'}"
          class="bg-[#0b1120] border border-[#263147] rounded p-4 space-y-3">
          <div class="text-xs font-bold text-white">Authoritative Campaign Clock Control</div>
          <p class="text-xs text-[#94a3b8]">
            Pausing freezes game simulation time and prevents job completions across restarts without stopping OS processes.
            Resuming continues from the frozen simulation time without crediting paused wall time.
          </p>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-2">
            <input data-testid="admin-clock-reason" name="reason" type="text" maxlength="240" placeholder="Reason for audit log (optional)"
              class="px-2.5 py-1.5 rounded bg-[#080c14] border border-[#334155] text-xs text-white" />
            <input data-testid="admin-clock-reauth" name="reauthPassword" type="password" autocomplete="current-password" placeholder="Admin Password (if session > 15m)"
              class="px-2.5 py-1.5 rounded bg-[#080c14] border border-[#334155] text-xs text-white" />
          </div>
          <div class="flex gap-2">
            ${!det.clockPaused ? `
              <button data-testid="admin-pause-campaign-btn" type="submit" data-clock-intent="pause" ${busy ? 'disabled' : ''}
                class="px-4 py-1.5 rounded bg-amber-700 hover:bg-amber-600 text-xs font-semibold text-white cursor-pointer disabled:opacity-50">
                ${busy ? 'Pausing...' : 'Pause Campaign Clock'}
              </button>
            ` : `
              <button data-testid="admin-resume-campaign-btn" type="submit" data-clock-intent="resume" ${busy ? 'disabled' : ''}
                class="px-4 py-1.5 rounded bg-emerald-700 hover:bg-emerald-600 text-xs font-semibold text-white cursor-pointer disabled:opacity-50">
                ${busy ? 'Resuming...' : 'Resume Campaign Clock'}
              </button>
            `}
          </div>
        </form>

        <div class="space-y-2">
          <div class="flex flex-wrap justify-between items-center gap-2">
            <div class="text-xs font-bold text-white">Scheduled Jobs (Read-Only Inspection — ${jobsPg.total || 0} total)</div>
            <select data-testid="admin-job-status-filter" id="admin-job-status-filter"
              class="px-2 py-1 rounded bg-[#080c14] border border-[#334155] text-xs text-white">
              <option value="" ${campaignJobStatusFilter === '' ? 'selected' : ''}>All Statuses</option>
              <option value="pending" ${campaignJobStatusFilter === 'pending' ? 'selected' : ''}>Pending</option>
              <option value="due" ${campaignJobStatusFilter === 'due' ? 'selected' : ''}>Due</option>
              <option value="completed" ${campaignJobStatusFilter === 'completed' ? 'selected' : ''}>Completed</option>
              <option value="cancelled" ${campaignJobStatusFilter === 'cancelled' ? 'selected' : ''}>Cancelled</option>
            </select>
          </div>
          <table class="w-full text-left border-collapse">
            <thead>
              <tr class="text-[11px] text-[#94a3b8] uppercase">
                <th class="py-1.5 px-2">Job ID</th>
                <th class="py-1.5 px-2">Type</th>
                <th class="py-1.5 px-2">State</th>
                <th class="py-1.5 px-2">Due Sim Time</th>
                <th class="py-1.5 px-2">Remaining</th>
                <th class="py-1.5 px-2">Owner / City</th>
              </tr>
            </thead>
            <tbody>${jRows}</tbody>
          </table>
        </div>
      </div>
    `;
  }

  return `
    <section data-testid="admin-campaigns-section" class="space-y-5">
      <div class="bg-[#111827] border border-[#263147] rounded-lg p-4 space-y-3">
        <div class="flex flex-wrap justify-between items-center gap-2">
          <form id="admin-campaign-search-form" class="flex gap-2">
            <input data-testid="admin-campaign-search" name="search" type="text" value="${esc(campaignSearch)}" placeholder="Search campaign ID, name, seed..."
              class="px-3 py-1.5 rounded bg-[#080c14] border border-[#334155] text-xs text-white w-64" />
            <select data-testid="admin-campaign-status-filter" name="status" class="px-2 py-1.5 rounded bg-[#080c14] border border-[#334155] text-xs text-white">
              <option value="" ${campaignStatusFilter === '' ? 'selected' : ''}>All States</option>
              <option value="running" ${campaignStatusFilter === 'running' ? 'selected' : ''}>Running</option>
              <option value="paused" ${campaignStatusFilter === 'paused' ? 'selected' : ''}>Paused</option>
            </select>
            <button type="submit" class="px-3 py-1.5 rounded bg-[#1e293b] border border-[#475569] text-xs text-white cursor-pointer">Filter</button>
          </form>
          <div class="text-xs text-[#94a3b8]">Total: ${pg.total || 0}</div>
        </div>
        <table class="w-full text-left border-collapse">
          <thead>
            <tr class="text-xs text-[#94a3b8] uppercase">
              <th class="py-2 px-3">Campaign</th>
              <th class="py-2 px-3">Clock</th>
              <th class="py-2 px-3">Authoritative Sim Time</th>
              <th class="py-2 px-3">Scope</th>
              <th class="py-2 px-3">Jobs</th>
              <th class="py-2 px-3">Last Activity</th>
              <th class="py-2 px-3 text-right">Action</th>
            </tr>
          </thead>
          <tbody>${rows || '<tr><td colspan="7" class="py-4 px-3 text-xs text-[#64748b]">No campaigns found.</td></tr>'}</tbody>
        </table>
      </div>
      ${detailHtml}
    </section>
  `;
}

function renderMonitoring(snap) {
  const d = snap.diagnostics;
  if (!d) return '<div class="text-sm text-[#94a3b8]">Loading service diagnostics...</div>';
  const db = d.database || {};
  const sch = d.scheduler || {};
  const post = d.posture || {};
  const proc = d.process || {};

  const errRows = (sch.recentErrors || []).slice().reverse().map((e) => `
    <div class="text-xs font-mono text-red-200 border-t border-[#1e293b] py-1">
      ${esc(fmtDate(e.at))} — <strong>${esc(e.classification)}</strong>${e.code ? ` (${esc(e.code)})` : ''}${e.campaignId ? ` [${esc(e.campaignId)}]` : ''}
    </div>
  `).join('') || '<div class="text-xs text-[#64748b]">No sanitized worker errors recorded in this process lifetime.</div>';

  return `
    <section data-testid="admin-monitoring-section" class="space-y-5">
      <div class="flex flex-wrap justify-between items-center gap-2">
        <div>
          <h2 class="text-sm font-bold text-white">Service Health & Operational Diagnostics</h2>
          <div class="text-xs text-[#94a3b8]">Checked at: ${esc(fmtDate(d.checkedAt))} | Overall: <strong data-testid="admin-diag-overall">${esc(d.overallStatus)}</strong></div>
        </div>
        <div class="flex gap-2">
          <button data-testid="admin-diag-toggle-poll" id="admin-diag-toggle-poll"
            class="px-3 py-1 rounded bg-[#1e293b] border border-[#475569] text-xs text-white cursor-pointer">
            ${monitoringAutoRefresh ? 'Pause Auto-Refresh (5s)' : 'Resume Auto-Refresh (5s)'}
          </button>
          <button data-testid="admin-diag-refresh-btn" id="admin-diag-refresh-btn"
            class="px-3 py-1 rounded bg-[#1e3a5f] border border-[#38bdf8] text-xs text-white cursor-pointer">
            Refresh Now
          </button>
        </div>
      </div>

      <div class="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
        <div class="bg-[#111827] border border-[#263147] rounded-lg p-4 space-y-1">
          <div class="text-[#94a3b8]">PostgreSQL Database</div>
          <div data-testid="admin-diag-db" class="text-lg font-bold ${db.status === 'connected' ? 'text-emerald-400' : 'text-red-400'}">${esc(db.status || 'unavailable')}</div>
          <div class="text-[#94a3b8]">Probe Latency: ${db.latencyMs !== null && db.latencyMs !== undefined ? `${db.latencyMs} ms` : 'Unavailable'}</div>
          ${db.errorClassification ? `<div class="text-red-300">Error: ${esc(db.errorClassification)}</div>` : ''}
        </div>

        <div class="bg-[#111827] border border-[#263147] rounded-lg p-4 space-y-1">
          <div class="text-[#94a3b8]">Scheduler Worker (Process-Local)</div>
          <div data-testid="admin-diag-worker" class="text-lg font-bold ${sch.workerState === 'healthy' ? 'text-emerald-400' : 'text-amber-400'}">${esc(sch.workerState || 'unknown')}</div>
          <div class="text-[#94a3b8]">Ticks: ${sch.ticks ?? 'Unavailable'} | Completed: ${sch.jobsCompleted ?? 'Unavailable'} | Errors: ${sch.errors ?? 0}</div>
          <div class="text-[#94a3b8]">Last Poll: ${esc(fmtDate(sch.lastPollAt))} | Last Lag: ${sch.lastLagMs ?? 0} ms</div>
        </div>

        <div class="bg-[#111827] border border-[#263147] rounded-lg p-4 space-y-1">
          <div class="text-[#94a3b8]">Campaign & Backlog Posture</div>
          <div class="text-lg font-bold text-white">${post.runningCampaigns ?? 'Unavailable'} running / ${post.pausedCampaigns ?? 'Unavailable'} paused</div>
          <div class="text-[#94a3b8]">Pending Jobs: ${post.pendingJobsTotal ?? 'Unavailable'}</div>
          <div class="text-[#94a3b8]">Unpaused Due: ${post.dueJobsUnpausedTotal ?? 'Unavailable'} | Paused Due: ${post.dueJobsPausedTotal ?? 'Unavailable'}</div>
        </div>
      </div>

      <div class="bg-[#111827] border border-[#263147] rounded-lg p-4 space-y-2">
        <div class="text-xs font-bold text-white">Recent Sanitized Worker Errors (Process-Local — Resets on Restart)</div>
        ${errRows}
      </div>

      <div class="bg-[#111827] border border-[#263147] rounded-lg p-4 text-xs text-[#94a3b8] space-y-1">
        <div><strong class="text-white">Backend Process:</strong> Uptime ${proc.uptimeSec ?? 'Unavailable'}s | Node ${esc(proc.nodeVersion || 'Unavailable')}</div>
        <div>${esc(proc.processLocalMetricsNote || '')}</div>
        <div>Local OS service startup, shutdown, and redacted file logs remain managed exclusively via <code>Aethelgard-Manager.cmd</code> / <code>npm.cmd run game:status</code>.</div>
      </div>
    </section>
  `;
}

function renderAudit(snap) {
  const pg = snap.auditPage || { entries: [], total: 0 };
  const rows = (pg.entries || []).map((e) => `
    <tr class="border-t border-[#1e293b]">
      <td class="py-2 px-3 text-xs text-[#94a3b8] whitespace-nowrap">${esc(fmtDate(e.createdAt))}</td>
      <td class="py-2 px-3 text-xs font-mono text-[#7dd3fc]">${esc(e.operation)}</td>
      <td class="py-2 px-3 text-xs">${esc(e.actorEmail || e.actorAccountId || 'anonymous')}</td>
      <td class="py-2 px-3 text-xs font-mono">${esc(e.targetType)}:${esc(e.targetId)}</td>
      <td class="py-2 px-3 text-xs">
        <span class="px-1.5 py-0.5 rounded ${e.outcome === 'succeeded' ? 'bg-emerald-950 text-emerald-300' : 'bg-red-950 text-red-300'}">${esc(e.outcome)}</span>
      </td>
      <td class="py-2 px-3 text-xs font-mono text-[#94a3b8] max-w-xs truncate">${esc(JSON.stringify(e.summary || {}))}</td>
    </tr>
  `).join('');

  return `
    <section data-testid="admin-audit-section" class="bg-[#111827] border border-[#263147] rounded-lg p-4 space-y-3">
      <div class="flex flex-wrap justify-between items-center gap-2">
        <h2 class="text-sm font-bold text-white">Append-Only Administrative Audit Log (${pg.total || 0})</h2>
        <form id="admin-audit-filter-form" class="flex gap-2">
          <input name="operation" type="text" value="${esc(auditOperationFilter)}" placeholder="Operation (e.g. admin.account.create)"
            class="px-2.5 py-1 rounded bg-[#080c14] border border-[#334155] text-xs text-white w-60" />
          <select name="outcome" class="px-2 py-1 rounded bg-[#080c14] border border-[#334155] text-xs text-white">
            <option value="" ${auditOutcomeFilter === '' ? 'selected' : ''}>All Outcomes</option>
            <option value="succeeded" ${auditOutcomeFilter === 'succeeded' ? 'selected' : ''}>Succeeded</option>
            <option value="denied" ${auditOutcomeFilter === 'denied' ? 'selected' : ''}>Denied</option>
          </select>
          <button type="submit" class="px-3 py-1 rounded bg-[#1e293b] border border-[#475569] text-xs text-white cursor-pointer">Filter</button>
        </form>
      </div>
      <table class="w-full text-left border-collapse">
        <thead>
          <tr class="text-xs text-[#94a3b8] uppercase">
            <th class="py-2 px-3">Time</th>
            <th class="py-2 px-3">Operation</th>
            <th class="py-2 px-3">Actor</th>
            <th class="py-2 px-3">Target</th>
            <th class="py-2 px-3">Outcome</th>
            <th class="py-2 px-3">Summary</th>
          </tr>
        </thead>
        <tbody>${rows || '<tr><td colspan="6" class="py-4 px-3 text-xs text-[#64748b]">No audit entries.</td></tr>'}</tbody>
      </table>
    </section>
  `;
}

function render() {
  const snap = adapter.getSnapshot();
  if (!snap.authenticated) {
    stopMonitoringPoll();
  }
  const errHtml = snap.lastError ? `
    <div data-testid="admin-error-banner" class="bg-red-950/90 border border-red-600 rounded-lg px-4 py-3 mb-4 text-xs text-red-100">
      <strong>Error (${esc(snap.lastError.code)}):</strong> ${esc(snap.lastError.reason)}
    </div>
  ` : '';
  const noticeHtml = notice ? `
    <div data-testid="admin-notice-banner" class="bg-sky-950/80 border border-sky-500 rounded-lg px-4 py-2.5 mb-4 text-xs text-sky-100">
      ${esc(notice)}
    </div>
  ` : '';

  const navHtml = snap.authenticated ? `
    <nav class="flex flex-wrap gap-2 mb-5 border-b border-[#1e293b] pb-3">
      ${[
        ['overview', 'Overview'],
        ['campaigns', 'Campaigns'],
        ['monitoring', 'Monitoring'],
        ['accounts', 'Accounts'],
        ['memberships', 'Memberships'],
        ['audit', 'Audit History']
      ].map(([id, label]) => `
        <button data-nav-tab="${id}" data-testid="admin-tab-${id}"
          class="px-4 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${activeTab === id ? 'bg-[#fbbf24] text-[#080c14]' : 'bg-[#111827] text-[#cbd5e1] border border-[#263147]'}">
          ${label}
        </button>
      `).join('')}
    </nav>
  ` : '';

  let contentHtml = '';
  if (!snap.authenticated) {
    contentHtml = renderLogin(snap);
  } else if (activeTab === 'overview') {
    contentHtml = renderOverview(snap);
  } else if (activeTab === 'campaigns') {
    contentHtml = renderCampaigns(snap);
  } else if (activeTab === 'monitoring') {
    contentHtml = renderMonitoring(snap);
  } else if (activeTab === 'accounts') {
    contentHtml = renderAccounts(snap);
  } else if (activeTab === 'memberships') {
    contentHtml = renderMemberships(snap);
  } else if (activeTab === 'audit') {
    contentHtml = renderAudit(snap);
  }

  root.innerHTML = `
    <header class="border-b border-[#1e293b] bg-[#0f172a] px-6 py-3 flex flex-wrap justify-between items-center gap-3">
      <div>
        <div class="flex items-center gap-2">
          <span class="text-base font-bold text-[#fbbf24]">Aethelgard Administration Console</span>
          <span class="px-2 py-0.5 rounded bg-amber-950 border border-amber-600 text-[10px] font-mono uppercase text-amber-200">
            ${esc(snap.environment || 'dev')} — ADM-01B
          </span>
        </div>
        <div class="text-[11px] text-[#94a3b8]">API: <code>${esc(adapter.baseUrl)}</code> (Separate Admin Authority — Zero Player Fallback)</div>
      </div>
      <div class="flex items-center gap-3">
        ${snap.authenticated && snap.admin ? `
          <span data-testid="admin-user-badge" class="text-xs px-3 py-1 rounded bg-[#1e293b] border border-[#334155]">
            ${esc(snap.admin.name)} (${esc(snap.admin.username || snap.admin.email || snap.admin.accountId)})
          </span>
          <button data-testid="admin-logout-btn" id="admin-logout-btn"
            class="px-3 py-1 rounded bg-red-950 border border-red-700 text-xs text-red-200 hover:bg-red-900 cursor-pointer">
            Sign Out
          </button>
        ` : ''}
      </div>
    </header>
    <div class="max-w-6xl w-full mx-auto px-6 py-5 flex-1">
      ${errHtml}${noticeHtml}${navHtml}${contentHtml}
    </div>
  `;

  bindEvents();
}

function bindEvents() {
  const loginForm = document.getElementById('admin-login-form');
  if (loginForm) {
    loginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const username = loginForm.querySelector('[name="username"]').value;
      const password = loginForm.querySelector('[name="password"]').value;
      busy = true; notice = ''; render();
      const res = await adapter.signIn(username, password);
      busy = false;
      if (res.ok) {
        notice = 'Authenticated to Administration Console.';
        await refreshTabData();
      }
      render();
    });
  }

  const logoutBtn = document.getElementById('admin-logout-btn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', async () => {
      stopMonitoringPoll();
      activeTab = 'overview';
      campaignSearch = '';
      campaignStatusFilter = '';
      campaignJobStatusFilter = '';
      accountSearch = '';
      accountStatusFilter = '';
      accountPage = 1;
      auditOperationFilter = '';
      auditOutcomeFilter = '';
      auditPage = 1;
      notice = 'Signed out. All administration caches cleared.';
      await adapter.signOut();
      render();
    });
  }

  root.querySelectorAll('[data-nav-tab]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      activeTab = btn.getAttribute('data-nav-tab');
      notice = '';
      if (activeTab !== 'monitoring') stopMonitoringPoll();
      render();
      await refreshTabData();
      render();
    });
  });

  const campSearchForm = document.getElementById('admin-campaign-search-form');
  if (campSearchForm) {
    campSearchForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      campaignSearch = campSearchForm.querySelector('[name="search"]').value;
      campaignStatusFilter = campSearchForm.querySelector('[name="status"]').value;
      await adapter.loadCampaigns({ search: campaignSearch, status: campaignStatusFilter, page: 1 });
      render();
    });
  }

  root.querySelectorAll('[data-action="inspect-campaign"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const cid = btn.getAttribute('data-campaign-id');
      notice = '';
      await adapter.loadCampaignDetail(cid);
      await adapter.loadCampaignJobs(cid, { status: campaignJobStatusFilter, page: 1 });
      render();
    });
  });

  root.querySelectorAll('[data-action="refresh-campaign"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const cid = btn.getAttribute('data-campaign-id');
      await adapter.loadCampaignDetail(cid);
      await adapter.loadCampaignJobs(cid, { status: campaignJobStatusFilter, page: 1 });
      render();
    });
  });

  const jobStatusSel = document.getElementById('admin-job-status-filter');
  if (jobStatusSel) {
    jobStatusSel.addEventListener('change', async () => {
      campaignJobStatusFilter = jobStatusSel.value;
      const cur = adapter.getSnapshot().selectedCampaign;
      if (cur && cur.campaignId) {
        await adapter.loadCampaignJobs(cur.campaignId, { status: campaignJobStatusFilter, page: 1 });
      }
      render();
    });
  }

  const clockForm = document.getElementById('admin-clock-control-form');
  if (clockForm) {
    clockForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busy) return;
      const cid = clockForm.getAttribute('data-campaign-id');
      const expectedVersion = Number(clockForm.getAttribute('data-version'));
      const isPaused = clockForm.getAttribute('data-paused') === '1';
      const reason = clockForm.querySelector('[name="reason"]').value;
      const reauthEl = clockForm.querySelector('[name="reauthPassword"]');
      const reauthPassword = reauthEl ? reauthEl.value : '';
      if (reauthEl) reauthEl.value = '';
      busy = true; notice = ''; render();
      const res = isPaused
        ? await adapter.resumeCampaign(cid, { expectedVersion, reason, reauthPassword })
        : await adapter.pauseCampaign(cid, { expectedVersion, reason, reauthPassword });
      busy = false;
      if (res.ok) {
        notice = isPaused
          ? `Campaign ${cid} clock resumed from frozen simulation time.`
          : `Campaign ${cid} clock paused at authoritative simulation time.`;
        await adapter.loadCampaigns({ search: campaignSearch, status: campaignStatusFilter, page: 1 });
        await adapter.loadCampaignDetail(cid);
        await adapter.loadCampaignJobs(cid, { status: campaignJobStatusFilter, page: 1 });
      }
      render();
    });
  }

  const diagRefreshBtn = document.getElementById('admin-diag-refresh-btn');
  if (diagRefreshBtn) {
    diagRefreshBtn.addEventListener('click', async () => {
      if (monitoringPollInFlight) return;
      monitoringPollInFlight = true;
      try {
        await adapter.loadDiagnostics();
      } finally {
        monitoringPollInFlight = false;
      }
      render();
    });
  }

  const diagTogglePoll = document.getElementById('admin-diag-toggle-poll');
  if (diagTogglePoll) {
    diagTogglePoll.addEventListener('click', () => {
      monitoringAutoRefresh = !monitoringAutoRefresh;
      syncMonitoringPoll();
      render();
    });
  }

  const accGrantForm = document.getElementById('admin-acc-grant-form');
  if (accGrantForm) {
    accGrantForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busy) return;
      const targetVal = accGrantForm.querySelector('[name="target"]').value || '';
      const parts = targetVal.split('::');
      if (parts.length !== 2) return;
      const [cid, pid] = parts;
      const mode = accGrantForm.querySelector('[name="mode"]').value;
      const category = accGrantForm.querySelector('[name="category"]').value;
      const durationSec = Number(accGrantForm.querySelector('[name="durationSec"]').value || 300);
      const quantity = Number(accGrantForm.querySelector('[name="quantity"]').value || 1);
      const reason = accGrantForm.querySelector('[name="reason"]').value || '';
      const reauthEl = accGrantForm.querySelector('[name="reauthPassword"]');
      const reauthPassword = reauthEl ? reauthEl.value : '';
      if (reauthEl) reauthEl.value = '';
      busy = true; notice = ''; render();
      const res = await adapter.grantPlayerAccelerators(cid, pid, {
        mode, category, durationSec, quantity, reason, reauthPassword
      });
      busy = false;
      if (res.ok) {
        notice = `Granted ${res.data.totalItemsAdded} accelerator item(s) to ${pid} in ${cid} (${res.data.mode}).`;
      }
      render();
    });
  }

  const createForm = document.getElementById('admin-create-account-form');
  if (createForm) {
    createForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const nameEl = createForm.querySelector('[name="name"]');
      const emailEl = createForm.querySelector('[name="email"]');
      const passEl = createForm.querySelector('[name="password"]');
      const payload = { name: nameEl.value, email: emailEl.value, password: passEl.value };
      passEl.value = ''; // Clear password input immediately
      busy = true; notice = ''; render();
      const res = await adapter.createAccount(payload);
      busy = false;
      if (res.ok) {
        notice = `Account created: ${res.data.account.email} (no default admin grant or campaign membership).`;
        await adapter.loadAccounts({ search: accountSearch, status: accountStatusFilter, page: 1 });
        await adapter.loadAccountDetail(res.data.account.id);
      }
      render();
    });
  }

  const searchForm = document.getElementById('admin-search-form');
  if (searchForm) {
    searchForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      accountSearch = searchForm.querySelector('[name="search"]').value;
      accountStatusFilter = searchForm.querySelector('[name="status"]').value;
      accountPage = 1;
      await adapter.loadAccounts({ search: accountSearch, status: accountStatusFilter, page: 1 });
      render();
    });
  }

  root.querySelectorAll('[data-action="inspect-account"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-account-id');
      notice = '';
      await adapter.loadAccountDetail(id);
      render();
    });
  });

  const editForm = document.getElementById('admin-edit-account-form');
  if (editForm) {
    editForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = editForm.getAttribute('data-account-id');
      const ver = Number(editForm.getAttribute('data-version'));
      const emailVal = editForm.querySelector('[name="email"]').value.trim();
      const updPayload = {
        name: editForm.querySelector('[name="name"]').value,
        expectedVersion: ver
      };
      if (emailVal) updPayload.email = emailVal;
      const res = await adapter.updateAccount(id, updPayload);
      if (res.ok) {
        notice = `Account profile updated (version ${res.data.account.version}).`;
        await refreshTabData();
      }
      render();
    });
  }

  const resetForm = document.getElementById('admin-reset-password-form');
  if (resetForm) {
    resetForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = resetForm.getAttribute('data-account-id');
      const newPwEl = resetForm.querySelector('[name="newPassword"]');
      const reauthEl = resetForm.querySelector('[name="reauthPassword"]');
      const payload = { newPassword: newPwEl.value, reauthPassword: reauthEl.value };
      newPwEl.value = '';
      reauthEl.value = '';
      const res = await adapter.resetPassword(id, payload);
      if (res.ok) {
        notice = `Password reset succeeded. Revoked ${res.data.revokedSessions} session(s).`;
        await refreshTabData();
      }
      render();
    });
  }

  const delForm = document.getElementById('admin-delete-account-form');
  if (delForm) {
    delForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = delForm.getAttribute('data-account-id');
      const confirmEmail = delForm.querySelector('[name="confirmEmail"]').value;
      const reauthEl = delForm.querySelector('[name="reauthPassword"]');
      const reauthPassword = reauthEl ? reauthEl.value : '';
      if (reauthEl) reauthEl.value = '';
      const res = await adapter.deleteAccount(id, { confirmEmail, reauthPassword });
      if (res.ok) {
        notice = `Eligible account permanently deleted (audit trail retained).`;
        await adapter.loadAccounts({ search: accountSearch, status: accountStatusFilter, page: 1 });
      }
      render();
    });
  }

  root.querySelectorAll('[data-action="disable-account"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-account-id');
      const res = await adapter.disableAccount(id, 'Disabled via Administration Console');
      if (res.ok) {
        notice = `Account disabled. Revoked ${res.data.revokedSessions} session(s).`;
        await refreshTabData();
      }
      render();
    });
  });

  root.querySelectorAll('[data-action="reactivate-account"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-account-id');
      const res = await adapter.reactivateAccount(id);
      if (res.ok) {
        notice = 'Account reactivated. User may now sign in fresh.';
        await refreshTabData();
      }
      render();
    });
  });

  root.querySelectorAll('[data-action="revoke-session"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const res = await adapter.revokeSession(btn.getAttribute('data-account-id'), btn.getAttribute('data-session-id'));
      if (res.ok) {
        notice = 'Session revoked.';
        await refreshTabData();
      }
      render();
    });
  });

  root.querySelectorAll('[data-action="revoke-all-sessions"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const res = await adapter.revokeAllSessions(btn.getAttribute('data-account-id'));
      if (res.ok) {
        notice = `Revoked ${res.data.revokedSessions} session(s).`;
        await refreshTabData();
      }
      render();
    });
  });

  root.querySelectorAll('[data-action="revoke-membership"], [data-action="reactivate-membership"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const act = btn.getAttribute('data-action') === 'revoke-membership' ? 'revoke' : 'reactivate';
      const res = await adapter.setMembershipStatus(btn.getAttribute('data-campaign'), btn.getAttribute('data-player'), act);
      if (res.ok) {
        notice = `Campaign membership ${act === 'revoke' ? 'revoked' : 'reactivated'} (cities & queues preserved).`;
        await refreshTabData();
      }
      render();
    });
  });

  const auditForm = document.getElementById('admin-audit-filter-form');
  if (auditForm) {
    auditForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      auditOperationFilter = auditForm.querySelector('[name="operation"]').value;
      auditOutcomeFilter = auditForm.querySelector('[name="outcome"]').value;
      auditPage = 1;
      await adapter.loadAudit({ operation: auditOperationFilter, outcome: auditOutcomeFilter, page: 1 });
      render();
    });
  }
}

adapter.subscribe(() => render());

(async () => {
  render();
  const sess = await adapter.checkAdminSession();
  if (sess.ok) {
    await refreshTabData();
  }
  render();
})();
