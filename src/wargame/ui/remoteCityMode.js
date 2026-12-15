// Explicit Opt-In Remote Authoritative Backend UI Mode (MCF-03 / AT-F04.1)
// Provides real browser login, campaign & owned-city selection, construction queue/cancel/reorder,
// live event polling & server-side completion reflection, and explicit server-down error handling
// with ZERO silent fallback to local simHost or LocalStorage.

import { COMMAND_TYPES } from '../constants.js';
import { CITY_BUILDINGS_CATALOG } from '../data/buildings.js';
import {
  ACCELERATOR_CATEGORIES,
  formatDurationDHMS,
  formatAcceleratorLabel,
  isAcceleratorCompatibleWithTarget
} from '../data/accelerators.js';
import { createRemoteClientAdapter } from '../../core/remoteClientAdapter.js';

const BUILDABLE_IDS = [
  'hut',
  'lumber_camp',
  'quarry',
  'garden',
  'well',
  'silo',
  'warehouse',
  'mine',
  'smeltery',
  'guild_hall'
];

function _esc(str) {
  return String(str === undefined || str === null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function _formatDurationSec(ms) {
  return formatDurationDHMS(ms);
}

export function mountRemoteAuthorityUI({ apiBaseUrl, onExitToLocal }) {
  const existing = document.querySelector('[data-testid="remote-authority-root"]');
  if (existing) existing.remove();

  const adapter = createRemoteClientAdapter({ baseUrl: apiBaseUrl || 'http://127.0.0.1:3001' });
  let pollTimer = null;
  let pollInFlight = false;
  let busyMessage = '';
  let selectedPlotIndex = null;
  let selectedBuildingId = 'hut';
  let selectedBuiltPlotIndex = null;
  let selectedMoveDestPlotIndex = null;
  let statusNotice = '';
  let activeAccelJobId = null;
  let accelQuantities = {};
  let accelAllowExcess = false;
  let accelExcessPrompt = null;
  let pendingDemolishConfirm = null;

  function _resetTransientUiState() {
    activeAccelJobId = null;
    accelQuantities = {};
    accelAllowExcess = false;
    accelExcessPrompt = null;
    pendingDemolishConfirm = null;
  }

  const root = document.createElement('div');
  root.id = 'remote-authority-root';
  root.setAttribute('data-testid', 'remote-authority-root');
  root.style.cssText = [
    'position:fixed', 'inset:0', 'z-index:9999', 'overflow-y:auto',
    'background:linear-gradient(160deg,#0b101b 0%,#131a2a 55%,#0e1420 100%)',
    'color:#e2e8f0', 'font-family:system-ui,-apple-system,Segoe UI,sans-serif',
    'padding:20px'
  ].join(';');
  document.body.appendChild(root);

  function _stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function _startPolling() {
    _stopPolling();
    pollTimer = setInterval(async () => {
      if (pollInFlight) return;
      const snap = adapter.getSnapshot();
      if (!snap.authenticated || !snap.activeCampaignId) {
        if (!snap.authenticated) _stopPolling();
        return;
      }
      pollInFlight = true;
      try {
        const evRes = await adapter.pollEvents(snap.activeCampaignId);
        if (evRes.ok && evRes.events.length > 0) {
          await adapter.loadCities(snap.activeCampaignId);
          const updated = adapter.getSnapshot();
          if (updated.authenticated && updated.activeCityId) {
            await adapter.loadCityView(updated.activeCampaignId, updated.activeCityId);
          }
        }
      } finally {
        pollInFlight = false;
      }
    }, 1500);
  }

  async function _refreshActiveCampaign() {
    const snap = adapter.getSnapshot();
    if (!snap.authenticated || !snap.activeCampaignId) return;
    await adapter.loadCities(snap.activeCampaignId);
    const afterCities = adapter.getSnapshot();
    const targetCity = afterCities.activeCityId || (afterCities.citiesSummary[0] && afterCities.citiesSummary[0].id);
    if (targetCity) {
      await adapter.loadCityView(afterCities.activeCampaignId, targetCity);
    }
    await adapter.pollEvents(afterCities.activeCampaignId);
  }

  function _render() {
    const snap = adapter.getSnapshot();
    const activeCity = snap.activeCityId ? snap.cityViewById[snap.activeCityId] : null;
    const emptyPlots = activeCity && Array.isArray(activeCity.plots)
      ? activeCity.plots.filter((p) => p && !p.buildingId && !p.underConstruction && !p.demolishing && !p.relocating)
      : [];
    const builtPlots = activeCity && Array.isArray(activeCity.plots)
      ? activeCity.plots.filter((p) => p && p.buildingId && (p.level || 0) > 0 && !p.underConstruction && !p.demolishing && !p.relocating)
      : [];
    if (emptyPlots.length > 0 && (selectedPlotIndex === null || !emptyPlots.some((p) => p.plotIndex === selectedPlotIndex))) {
      selectedPlotIndex = emptyPlots[0].plotIndex;
    }
    if (emptyPlots.length > 0 && (selectedMoveDestPlotIndex === null || !emptyPlots.some((p) => p.plotIndex === selectedMoveDestPlotIndex))) {
      selectedMoveDestPlotIndex = emptyPlots[0].plotIndex;
    }
    if (builtPlots.length > 0 && (selectedBuiltPlotIndex === null || !builtPlots.some((p) => p.plotIndex === selectedBuiltPlotIndex))) {
      selectedBuiltPlotIndex = builtPlots[0].plotIndex;
    } else if (builtPlots.length === 0) {
      selectedBuiltPlotIndex = null;
    }

    const errorBannerHtml = snap.lastError ? `
      <div data-testid="remote-error-banner" style="background:#450a0a;border:1px solid #ef4444;border-radius:8px;padding:12px 16px;margin-bottom:16px;display:flex;justify-content:space-between;align-items:center;gap:12px;">
        <div>
          <strong style="color:#fca5a5;">Authoritative Backend Error (${_esc(snap.lastError.code)})</strong>
          <div style="font-size:13px;color:#fecaca;margin-top:2px;">${_esc(snap.lastError.reason)}</div>
        </div>
        <button data-testid="remote-retry-btn" style="background:#991b1b;color:#fff;border:1px solid #f87171;border-radius:6px;padding:6px 12px;cursor:pointer;">Retry</button>
      </div>
    ` : '';

    const noticeHtml = statusNotice ? `
      <div data-testid="remote-status-notice" style="background:#0f2942;border:1px solid #38bdf8;border-radius:8px;padding:8px 14px;margin-bottom:14px;font-size:13px;color:#bae6fd;">
        ${_esc(statusNotice)}
      </div>
    ` : '';

    const headerHtml = `
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;border-bottom:1px solid #263147;padding-bottom:14px;margin-bottom:18px;">
        <div>
          <div style="font-size:20px;font-weight:700;color:#fbbf24;letter-spacing:0.02em;">Aethelgard — Remote Authoritative Mode (AT-F04.2A / ACC-01)</div>
          <div style="font-size:12px;color:#94a3b8;margin-top:2px;">
            API: <code style="color:#7dd3fc;">${_esc(adapter.baseUrl)}</code> |
            Authority: <strong style="color:#34d399;">PostgreSQL Server-Authoritative</strong> (Zero Local Fallback)
          </div>
        </div>
        <div style="display:flex;gap:8px;align-items:center;">
          ${snap.authenticated && snap.user ? `
            <span data-testid="remote-user-badge" style="font-size:13px;background:#1e293b;border:1px solid #334155;border-radius:6px;padding:6px 10px;color:#e2e8f0;">
              ${_esc(snap.user.name || snap.user.email)} (${_esc(snap.user.email)})
            </span>
            <button data-testid="remote-refresh-btn" style="background:#1e3a5f;color:#e0f2fe;border:1px solid #38bdf8;border-radius:6px;padding:6px 12px;cursor:pointer;">Refresh</button>
            <button data-testid="remote-logout-btn" style="background:#3f1d2e;color:#fda4af;border:1px solid #fb7185;border-radius:6px;padding:6px 12px;cursor:pointer;">Sign Out</button>
          ` : ''}
          <button data-testid="remote-exit-local-btn" style="background:#1e293b;color:#cbd5e1;border:1px solid #475569;border-radius:6px;padding:6px 12px;cursor:pointer;">Exit to Local Mode</button>
        </div>
      </div>
    `;

    const scopeBadgesHtml = `
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:16px;font-size:12px;">
        <span style="background:#064e3b;border:1px solid #10b981;color:#a7f3d0;padding:4px 10px;border-radius:999px;">Active: City Economy, Full Construction (Queue/Cancel/Reorder/Move/Demolish) & Construction Accelerators</span>
        <span data-testid="remote-unsupported-inc-b" style="background:#1e293b;border:1px solid #475569;color:#94a3b8;padding:4px 10px;border-radius:999px;">Deferred to Inc B: Research / Crafting / Ordinary Troops</span>
        <span data-testid="remote-unsupported-overworld" style="background:#1e293b;border:1px solid #475569;color:#94a3b8;padding:4px 10px;border-radius:999px;">Deferred: Overworld / Fog</span>
        <span data-testid="remote-unsupported-dungeon" style="background:#1e293b;border:1px solid #475569;color:#94a3b8;padding:4px 10px;border-radius:999px;">Deferred: Dungeon / Heroes / Market</span>
      </div>
    `;

    let bodyHtml = '';
    if (!snap.authenticated) {
      bodyHtml = `
        <div style="max-width:440px;margin:36px auto;background:#111827;border:1px solid #2d3a54;border-radius:12px;padding:24px;">
          <h2 style="margin:0 0 8px 0;font-size:18px;color:#f8fafc;">Sign In to Authoritative Server</h2>
          <p style="margin:0 0 16px 0;font-size:13px;color:#94a3b8;">
            Authenticate with a seeded Better Auth account (e.g. <code>account_a@aethelgard.local</code> or <code>account_b@aethelgard.local</code>).
          </p>
          <form id="remote-login-form" data-testid="remote-login-form" style="display:flex;flex-direction:column;gap:12px;">
            <label style="font-size:13px;color:#cbd5e1;">
              Email
              <input data-testid="remote-login-email" name="email" type="email" required value="account_a@aethelgard.local"
                style="display:block;width:100%;box-sizing:border-box;margin-top:4px;padding:8px 10px;background:#0b101b;border:1px solid #334155;border-radius:6px;color:#f8fafc;" />
            </label>
            <label style="font-size:13px;color:#cbd5e1;">
              Password
              <input data-testid="remote-login-password" name="password" type="password" required
                style="display:block;width:100%;box-sizing:border-box;margin-top:4px;padding:8px 10px;background:#0b101b;border:1px solid #334155;border-radius:6px;color:#f8fafc;" />
            </label>
            <button data-testid="remote-login-submit" type="submit"
              style="margin-top:4px;background:#b45309;color:#fff;border:1px solid #f59e0b;border-radius:6px;padding:10px;font-weight:600;cursor:pointer;">
              Sign In
            </button>
          </form>
        </div>
      `;
    } else {
      const campaignOpts = snap.campaigns.map((c) => `
        <option value="${_esc(c.campaignId)}" ${c.campaignId === snap.activeCampaignId ? 'selected' : ''}>
          ${_esc(c.name)} (${_esc(c.campaignId)}) — ${_esc(c.houseName || c.playerId)}
        </option>
      `).join('');

      const cityTabs = snap.citiesSummary.map((c) => {
        const isSelected = c.id === snap.activeCityId;
        return `
          <button data-testid="remote-city-tab-${_esc(c.id)}" data-city-id="${_esc(c.id)}"
            style="padding:8px 14px;border-radius:8px;cursor:pointer;font-weight:600;border:1px solid ${isSelected ? '#fbbf24' : '#334155'};background:${isSelected ? '#422006' : '#1e293b'};color:${isSelected ? '#fef08a' : '#cbd5e1'};">
            ${_esc(c.name)} (${_esc(c.id)})
          </button>
        `;
      }).join('');

      const sp = (activeCity && activeCity.stockpile) || {};
      const caps = (activeCity && activeCity.storageCaps) || {};
      const rates = (activeCity && activeCity.hourlyRates) || {};
      const sust = (activeCity && activeCity.hourlySustenance) || {};
      const pop = (activeCity && activeCity.population) || { current: 5, max: 10, starving: false };
      const overCap = (activeCity && activeCity.overCapacity && activeCity.overCapacity.hasOverCapacity) ? activeCity.overCapacity : null;
      const buildingsObj = (activeCity && activeCity.buildings) || {};
      const buildingsList = Object.keys(buildingsObj)
        .filter((k) => Number(buildingsObj[k]) > 0)
        .map((k) => {
          const def = CITY_BUILDINGS_CATALOG[k];
          return `<span data-testid="remote-building-${_esc(k)}" style="background:#1e293b;border:1px solid #334155;padding:4px 10px;border-radius:6px;font-size:12px;">${_esc(def ? def.name : k)} Lv.${_esc(buildingsObj[k])}</span>`;
        }).join('') || '<span style="color:#64748b;font-size:12px;">No completed buildings</span>';

      const builtPlotOptions = builtPlots.map((p) => {
        const def = CITY_BUILDINGS_CATALOG[p.buildingId];
        return `<option value="${p.plotIndex}" ${p.plotIndex === selectedBuiltPlotIndex ? 'selected' : ''}>Plot #${p.plotIndex}: ${_esc(def ? def.name : p.buildingId)} Lv.${p.level}</option>`;
      }).join('');

      const moveDestOptions = emptyPlots.slice(0, 20).map((p) => `
        <option value="${p.plotIndex}" ${p.plotIndex === selectedMoveDestPlotIndex ? 'selected' : ''}>Plot #${p.plotIndex} (${p.x}, ${p.y})</option>
      `).join('');

      const plotOptions = emptyPlots.slice(0, 20).map((p) => `
        <option value="${p.plotIndex}" ${p.plotIndex === selectedPlotIndex ? 'selected' : ''}>
          Plot #${p.plotIndex} (${p.x}, ${p.y})
        </option>
      `).join('');

      const buildingOptions = BUILDABLE_IDS.map((bid) => {
        const def = CITY_BUILDINGS_CATALOG[bid];
        const label = def ? `${def.name} (${bid})` : bid;
        return `<option value="${_esc(bid)}" ${bid === selectedBuildingId ? 'selected' : ''}>${_esc(label)}</option>`;
      }).join('');

      const compatibleConstrStacks = (snap.accelerators || []).filter((s) => isAcceleratorCompatibleWithTarget(s.category, ACCELERATOR_CATEGORIES.CONSTRUCTION));
      const allInvHtml = (snap.accelerators || []).map((s) => {
        const usableInA = isAcceleratorCompatibleWithTarget(s.category, ACCELERATOR_CATEGORIES.CONSTRUCTION);
        return `
          <span data-testid="remote-inv-stack-${_esc(s.itemKey)}" style="background:#0f172a;border:1px solid ${usableInA ? '#38bdf8' : '#334155'};padding:4px 10px;border-radius:6px;font-size:12px;color:${usableInA ? '#e0f2fe' : '#94a3b8'};">
            ${_esc(s.label || formatAcceleratorLabel(s.category, s.durationSec))}: <strong>x${s.quantity}</strong>${usableInA ? '' : ' (Inc B)'}
          </span>
        `;
      }).join('') || '<span data-testid="remote-inv-empty" style="font-size:12px;color:#64748b;">No accelerator items in player inventory. Use Admin Console to grant test items.</span>';

      const queueRows = (snap.playerBuildQueue || []).map((item, idx) => {
        const def = CITY_BUILDINGS_CATALOG[item.buildingId];
        const bName = def ? def.name : item.buildingId;
        const isActive = item.status === 'building' || item.status === 'active' || item.status === 'demolishing' || item.status === 'moving';
        const canAccelerate = item.canAccelerate !== undefined
          ? Boolean(item.canAccelerate)
          : ((item.status === 'building' || item.status === 'active') && (!item.type || item.type === 'build' || item.type === 'upgrade'));
        const remMs = isActive && item.dueSimTimeMs
          ? Math.max(0, Number(item.dueSimTimeMs) - Number(snap.simTimeMs || 0))
          : Number(item.remainingMs || item.totalDurationMs || item.durationMs || 0);
        const statusColor = isActive ? '#34d399' : (item.status === 'blocked' ? '#f87171' : '#fbbf24');
        const blockedHtml = item.blockedReason ? `<div style="font-size:11px;color:#fca5a5;margin-top:3px;">Blocked: ${_esc(item.blockedReason)}</div>` : '';

        let pickerHtml = '';
        if (canAccelerate && activeAccelJobId === item.queueItemId) {
          let totalRedMs = 0;
          const stackInputs = compatibleConstrStacks.map((s) => {
            const qVal = Math.max(0, Math.min(s.quantity, Number(accelQuantities[s.itemKey] || 0)));
            totalRedMs += qVal * s.durationSec * 1000;
            return `
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:4px 0;border-bottom:1px solid #1e293b;font-size:12px;">
                <span>${_esc(s.label)} (avail: ${s.quantity})</span>
                <input data-testid="remote-acc-qty-${_esc(s.itemKey)}" data-acc-key="${_esc(s.itemKey)}" type="number" min="0" max="${s.quantity}" value="${qVal}"
                  style="width:72px;padding:3px 6px;background:#0b101b;border:1px solid #475569;border-radius:4px;color:#f8fafc;" />
              </div>
            `;
          }).join('') || '<div style="font-size:12px;color:#94a3b8;">No compatible construction/universal accelerators available.</div>';

          const effectiveRem = (accelExcessPrompt && accelExcessPrompt.targetJobId === item.queueItemId)
            ? accelExcessPrompt.remainingMs
            : remMs;
          const resultingRem = Math.max(0, effectiveRem - totalRedMs);
          const excessMs = Math.max(0, totalRedMs - effectiveRem);
          const isExcess = excessMs > 0;

          pickerHtml = `
            <div data-testid="remote-acc-picker" style="width:100%;margin-top:10px;padding:12px;background:#0b1120;border:1px solid #38bdf8;border-radius:8px;">
              <div style="font-size:12px;font-weight:700;color:#7dd3fc;margin-bottom:6px;">Accelerate Active Construction: ${_esc(bName)}</div>
              ${stackInputs}
              <div data-testid="remote-acc-preview" style="margin-top:8px;font-size:12px;color:#cbd5e1;">
                Remaining: <strong>${_formatDurationSec(effectiveRem)}</strong> |
                Selected Reduction: <strong>${_formatDurationSec(totalRedMs)}</strong> |
                Resulting Remaining: <strong>${_formatDurationSec(resultingRem)}</strong>
              </div>
              ${isExcess ? `
                <div data-testid="remote-acc-excess-warning" style="margin-top:8px;padding:8px;background:#451a03;border:1px solid #f59e0b;border-radius:6px;font-size:12px;color:#fde68a;">
                  <strong>Excess Time Warning:</strong> ${_formatDurationSec(excessMs)} exceeds remaining time and will be discarded (no spillover to next queue item).
                  <label style="display:flex;align-items:center;gap:6px;margin-top:6px;cursor:pointer;">
                    <input data-testid="remote-acc-allow-excess" type="checkbox" ${accelAllowExcess ? 'checked' : ''} />
                    I confirm discarding excess time
                  </label>
                </div>
              ` : ''}
              <div style="display:flex;gap:8px;margin-top:10px;">
                <button data-testid="remote-acc-apply-btn" data-action="apply-accel" data-qi="${_esc(item.queueItemId)}" data-city="${_esc(item.cityId)}"
                  ${totalRedMs <= 0 || snap.clockPaused ? 'disabled' : ''}
                  style="background:#0284c7;color:#fff;border:1px solid #38bdf8;border-radius:6px;padding:5px 12px;font-size:12px;font-weight:600;cursor:pointer;">
                  Apply Accelerators
                </button>
                <button data-testid="remote-acc-close-btn" data-action="close-accel"
                  style="background:#1e293b;color:#cbd5e1;border:1px solid #475569;border-radius:6px;padding:5px 10px;font-size:12px;cursor:pointer;">
                  Close
                </button>
              </div>
            </div>
          `;
        }

        return `
          <div data-testid="remote-queue-item-${_esc(item.queueItemId)}" data-queue-index="${idx}"
            style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;background:#0f172a;border:1px solid #334155;border-radius:8px;padding:10px 12px;">
            <div>
              <strong style="color:#f8fafc;">#${idx + 1} ${_esc(bName)} ${item.type && item.type !== 'build' ? `[${_esc(item.type)}]` : ''}</strong>
              <span style="font-size:12px;color:#94a3b8;margin-left:6px;">City: ${_esc(item.cityId)} | Plot #${_esc(item.plotIndex)}</span>
              <span style="font-size:11px;font-weight:700;color:${statusColor};margin-left:8px;text-transform:uppercase;">${_esc(item.status || 'queued')}</span>
              <span data-testid="remote-queue-rem-${_esc(item.queueItemId)}" style="font-size:12px;color:#cbd5e1;margin-left:8px;">(${_formatDurationSec(remMs)})</span>
              ${blockedHtml}
            </div>
            <div style="display:flex;gap:6px;">
              ${canAccelerate ? `
                <button data-testid="remote-accelerate-open-${_esc(item.queueItemId)}" data-action="open-accel" data-qi="${_esc(item.queueItemId)}"
                  ${snap.clockPaused ? 'disabled' : ''}
                  style="background:#0369a1;color:#e0f2fe;border:1px solid #38bdf8;border-radius:5px;padding:4px 10px;font-size:12px;cursor:pointer;">
                  Accelerate
                </button>
              ` : ''}
              ${idx > 0 && !isActive ? `
                <button data-testid="remote-reorder-up-${_esc(item.queueItemId)}" data-action="reorder-up" data-qi="${_esc(item.queueItemId)}"
                  style="background:#1e293b;color:#e2e8f0;border:1px solid #475569;border-radius:5px;padding:4px 8px;font-size:12px;cursor:pointer;">Up</button>
              ` : ''}
              ${idx < snap.playerBuildQueue.length - 1 && !isActive ? `
                <button data-testid="remote-reorder-down-${_esc(item.queueItemId)}" data-action="reorder-down" data-qi="${_esc(item.queueItemId)}"
                  style="background:#1e293b;color:#e2e8f0;border:1px solid #475569;border-radius:5px;padding:4px 8px;font-size:12px;cursor:pointer;">Down</button>
              ` : ''}
              <button data-testid="remote-cancel-btn-${_esc(item.queueItemId)}" data-action="cancel" data-qi="${_esc(item.queueItemId)}" data-city="${_esc(item.cityId)}"
                style="background:#450a0a;color:#fecaca;border:1px solid #ef4444;border-radius:5px;padding:4px 10px;font-size:12px;cursor:pointer;">Cancel</button>
            </div>
            ${pickerHtml}
          </div>
        `;
      }).join('') || '<div data-testid="remote-queue-empty" style="color:#64748b;font-size:13px;">No buildings currently queued.</div>';

      const eventsHtml = (snap.events || []).slice(-10).reverse().map((ev) => `
        <div style="font-size:12px;color:#94a3b8;border-bottom:1px solid #1e293b;padding:4px 0;">
          <code style="color:#7dd3fc;">#${_esc(ev.eventSeq)}</code>
          <strong style="color:#e2e8f0;margin-left:6px;">${_esc(ev.topic)}</strong>
          <span style="margin-left:6px;">${_esc(JSON.stringify(ev.payload || {}))}</span>
        </div>
      `).join('') || '<div style="font-size:12px;color:#64748b;">No server events received yet.</div>';

      bodyHtml = `
        <div style="display:grid;grid-template-columns:1fr;gap:16px;max-width:1100px;margin:0 auto;">
          <div style="background:#111827;border:1px solid #263147;border-radius:10px;padding:14px 16px;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;">
            <label style="font-size:13px;color:#cbd5e1;display:flex;align-items:center;gap:8px;">
              <strong>Campaign:</strong>
              <select data-testid="remote-campaign-select" style="background:#0b101b;color:#f8fafc;border:1px solid #334155;border-radius:6px;padding:6px 10px;">
                ${campaignOpts}
              </select>
            </label>
            <div style="font-size:12px;color:#94a3b8;">
              Player Version: <strong data-testid="remote-player-version" style="color:#38bdf8;">${snap.playerVersion}</strong> |
              Event Cursor: <strong data-testid="remote-event-cursor" style="color:#34d399;">${snap.lastEventSeq}</strong> |
              Clock: <strong data-testid="remote-clock-state">${snap.clockPaused ? 'PAUSED' : 'RUNNING'}</strong>
              ${snap.catchUpPending ? ' | <strong data-testid="remote-catchup-badge" style="color:#fbbf24;">CATCHING UP...</strong>' : ''}
            </div>
          </div>

          <div style="display:flex;flex-wrap:wrap;gap:8px;" data-testid="remote-city-tabs">
            ${cityTabs || '<div style="color:#94a3b8;">No owned cities in this campaign.</div>'}
          </div>

          ${activeCity ? `
            <div style="background:#111827;border:1px solid #263147;border-radius:10px;padding:16px;">
              <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;margin-bottom:10px;">
                <div>
                  <h3 data-testid="remote-active-city-name" style="margin:0;font-size:17px;color:#fbbf24;">${_esc(activeCity.name)} (${_esc(activeCity.id)})</h3>
                  <div data-testid="remote-city-pop" style="font-size:12px;color:#94a3b8;margin-top:2px;">
                    Population: <strong style="color:#f8fafc;">${pop.current} / ${pop.max}</strong>
                    ${pop.starving ? '<span data-testid="remote-starving-badge" style="color:#f87171;font-weight:700;margin-left:6px;">STARVING</span>' : '<span style="color:#34d399;margin-left:6px;">Fed</span>'}
                    | Sustenance: -${Math.round(sust.food || 5)}/hr Food & Water
                    ${overCap ? '<span data-testid="remote-overcap-badge" style="color:#fbbf24;font-weight:700;margin-left:8px;">OVER CAPACITY</span>' : ''}
                  </div>
                </div>
                <div data-testid="remote-city-stockpile" style="display:flex;flex-wrap:wrap;gap:12px;font-size:13px;">
                  <span>Wood: <strong data-testid="remote-res-wood">${Math.floor(sp.wood || 0)}</strong><span style="color:#64748b;font-size:11px;">/${caps.wood || 200} (+${Math.round(rates.wood || 0)}/h)</span></span>
                  <span>Stone: <strong data-testid="remote-res-stone">${Math.floor(sp.stone || 0)}</strong><span style="color:#64748b;font-size:11px;">/${caps.stone || 200} (+${Math.round(rates.stone || 0)}/h)</span></span>
                  <span>Food: <strong data-testid="remote-res-food">${Math.floor(sp.food || 0)}</strong><span style="color:#64748b;font-size:11px;">/${caps.food || 200} (+${Math.round(rates.food || 0)}/h)</span></span>
                  <span>Gold: <strong data-testid="remote-res-gold">${Math.floor(sp.gold || 0)}</strong><span style="color:#64748b;font-size:11px;">/${caps.gold || 300} (+${Math.round(rates.gold || 0)}/h)</span></span>
                  <span>Water: <strong data-testid="remote-res-water">${Math.floor(sp.water || 0)}</strong><span style="color:#64748b;font-size:11px;">/${caps.water || 200} (+${Math.round(rates.water || 0)}/h)</span></span>
                  <span>Ore: <strong data-testid="remote-res-ore">${Math.floor(sp.ore || 0)}</strong><span style="color:#64748b;font-size:11px;">/${caps.ore || 100} (+${Math.round(rates.ore || 0)}/h)</span></span>
                </div>
              </div>

              <div style="margin-bottom:14px;">
                <div style="font-size:12px;color:#94a3b8;margin-bottom:6px;">Completed Buildings:</div>
                <div data-testid="remote-city-buildings" style="display:flex;flex-wrap:wrap;gap:6px;">${buildingsList}</div>
              </div>

              <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;border-top:1px solid #1e293b;padding-top:14px;">
                <label style="font-size:12px;color:#cbd5e1;">
                  Empty Plot
                  <select data-testid="remote-plot-select" style="display:block;margin-top:4px;background:#0b101b;color:#f8fafc;border:1px solid #334155;border-radius:6px;padding:6px 10px;">
                    ${plotOptions || '<option value="">No empty plots</option>'}
                  </select>
                </label>
                <label style="font-size:12px;color:#cbd5e1;">
                  Building
                  <select data-testid="remote-building-select" style="display:block;margin-top:4px;background:#0b101b;color:#f8fafc;border:1px solid #334155;border-radius:6px;padding:6px 10px;">
                    ${buildingOptions}
                  </select>
                </label>
                <button data-testid="remote-queue-building-btn" ${emptyPlots.length === 0 ? 'disabled' : ''}
                  style="background:#059669;color:#fff;border:1px solid #34d399;border-radius:6px;padding:8px 16px;font-weight:600;cursor:pointer;">
                  Queue Building
                </button>
              </div>

              <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;border-top:1px solid #1e293b;margin-top:12px;padding-top:12px;">
                <label style="font-size:12px;color:#cbd5e1;">
                  Existing Plot
                  <select data-testid="remote-built-plot-select" style="display:block;margin-top:4px;background:#0b101b;color:#f8fafc;border:1px solid #334155;border-radius:6px;padding:6px 10px;">
                    ${builtPlotOptions || '<option value="">No built plots</option>'}
                  </select>
                </label>
                <label style="font-size:12px;color:#cbd5e1;">
                  Move Destination
                  <select data-testid="remote-move-dest-select" style="display:block;margin-top:4px;background:#0b101b;color:#f8fafc;border:1px solid #334155;border-radius:6px;padding:6px 10px;">
                    ${moveDestOptions || '<option value="">No empty plots</option>'}
                  </select>
                </label>
                <button data-testid="remote-move-building-btn" ${builtPlots.length === 0 || emptyPlots.length === 0 ? 'disabled' : ''}
                  style="background:#1e3a5f;color:#e0f2fe;border:1px solid #38bdf8;border-radius:6px;padding:7px 14px;font-size:12px;font-weight:600;cursor:pointer;">
                  Move Building
                </button>
                <button data-testid="remote-demolish-building-btn" ${builtPlots.length === 0 ? 'disabled' : ''}
                  style="background:#7f1d1d;color:#fecaca;border:1px solid #f87171;border-radius:6px;padding:7px 14px;font-size:12px;font-weight:600;cursor:pointer;">
                  Demolish Building
                </button>
              </div>
              ${pendingDemolishConfirm ? `
                <div data-testid="remote-demolish-confirm-box" style="margin-top:10px;padding:10px;background:#450a0a;border:1px solid #f87171;border-radius:6px;font-size:12px;color:#fecaca;">
                  <strong>Demolition Consequences Warning:</strong> ${_esc(pendingDemolishConfirm.reason || 'Storage excess or active dependent jobs will be affected.')}
                  <div style="display:flex;gap:8px;margin-top:8px;">
                    <button data-testid="remote-demolish-confirm-btn" style="background:#dc2626;color:#fff;border:1px solid #fca5a5;border-radius:5px;padding:5px 12px;cursor:pointer;">Confirm Demolition</button>
                    <button data-testid="remote-demolish-abort-btn" style="background:#1e293b;color:#cbd5e1;border:1px solid #475569;border-radius:5px;padding:5px 10px;cursor:pointer;">Abort</button>
                  </div>
                </div>
              ` : ''}
            </div>
          ` : ''}

          <div style="background:#111827;border:1px solid #263147;border-radius:10px;padding:16px;">
            <h3 style="margin:0 0 8px 0;font-size:15px;color:#7dd3fc;">Player Progression Accelerators (ACC-01 — Shared Across Owned Cities)</h3>
            <div data-testid="remote-player-inventory" style="display:flex;flex-wrap:wrap;gap:8px;">${allInvHtml}</div>
          </div>

          <div style="background:#111827;border:1px solid #263147;border-radius:10px;padding:16px;">
            <h3 style="margin:0 0 10px 0;font-size:15px;color:#f8fafc;">Player Construction Queue (Cross-City Authoritative)</h3>
            <div data-testid="remote-construction-queue" style="display:flex;flex-direction:column;gap:8px;">
              ${queueRows}
            </div>
          </div>

          <div style="background:#111827;border:1px solid #263147;border-radius:10px;padding:16px;">
            <h3 style="margin:0 0 8px 0;font-size:14px;color:#cbd5e1;">Recipient-Scoped Server Events</h3>
            <div data-testid="remote-events-log">${eventsHtml}</div>
          </div>
        </div>
      `;
    }

    root.innerHTML = `${headerHtml}${scopeBadgesHtml}${errorBannerHtml}${noticeHtml}${busyMessage ? `<div style="font-size:12px;color:#fbbf24;margin-bottom:8px;">${_esc(busyMessage)}</div>` : ''}${bodyHtml}`;
    _bindEvents();
  }

  function _bindEvents() {
    const exitBtn = root.querySelector('[data-testid="remote-exit-local-btn"]');
    if (exitBtn) {
      exitBtn.addEventListener('click', () => {
        _stopPolling();
        adapter.resetCache(false);
        root.remove();
        if (typeof onExitToLocal === 'function') onExitToLocal();
      });
    }

    const retryBtn = root.querySelector('[data-testid="remote-retry-btn"]');
    if (retryBtn) {
      retryBtn.addEventListener('click', async () => {
        statusNotice = 'Retrying connection to authoritative server...';
        _render();
        const sess = await adapter.refreshSessionAndCampaigns();
        if (sess.ok) {
          statusNotice = 'Reconnected to authoritative server.';
          await _refreshActiveCampaign();
        } else {
          statusNotice = '';
        }
        _render();
      });
    }

    const refreshBtn = root.querySelector('[data-testid="remote-refresh-btn"]');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', async () => {
        statusNotice = '';
        await _refreshActiveCampaign();
        _render();
      });
    }

    const logoutBtn = root.querySelector('[data-testid="remote-logout-btn"]');
    if (logoutBtn) {
      logoutBtn.addEventListener('click', async () => {
        _stopPolling();
        _resetTransientUiState();
        statusNotice = 'Signed out. Cleared client projection cache.';
        await adapter.signOut();
        _render();
      });
    }

    const loginForm = root.querySelector('#remote-login-form');
    if (loginForm) {
      loginForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const emailEl = loginForm.querySelector('[data-testid="remote-login-email"]');
        const passEl = loginForm.querySelector('[data-testid="remote-login-password"]');
        busyMessage = 'Authenticating with server...';
        statusNotice = '';
        _render();
        const res = await adapter.signIn(emailEl.value, passEl.value);
        busyMessage = '';
        if (res.ok) {
          statusNotice = 'Signed in to authoritative server.';
          await _refreshActiveCampaign();
          _startPolling();
        }
        _render();
      });
    }

    const campSelect = root.querySelector('[data-testid="remote-campaign-select"]');
    if (campSelect) {
      campSelect.addEventListener('change', async () => {
        adapter.selectCampaign(campSelect.value);
        selectedPlotIndex = null;
        _resetTransientUiState();
        await _refreshActiveCampaign();
        _render();
      });
    }

    root.querySelectorAll('[data-city-id]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const cid = btn.getAttribute('data-city-id');
        selectedPlotIndex = null;
        _resetTransientUiState();
        await adapter.loadCityView(adapter.getSnapshot().activeCampaignId, cid);
        _render();
      });
    });

    const plotSel = root.querySelector('[data-testid="remote-plot-select"]');
    if (plotSel) {
      plotSel.addEventListener('change', () => {
        selectedPlotIndex = Number(plotSel.value);
      });
    }

    const bldSel = root.querySelector('[data-testid="remote-building-select"]');
    if (bldSel) {
      bldSel.addEventListener('change', () => {
        selectedBuildingId = bldSel.value;
      });
    }

    const queueBtn = root.querySelector('[data-testid="remote-queue-building-btn"]');
    if (queueBtn) {
      queueBtn.addEventListener('click', async () => {
        const snap = adapter.getSnapshot();
        if (!snap.activeCampaignId || !snap.activeCityId || selectedPlotIndex === null) return;
        busyMessage = 'Dispatching CMD_QUEUE_BUILDING...';
        statusNotice = '';
        _render();
        const res = await adapter.dispatchCommand(snap.activeCampaignId, {
          type: COMMAND_TYPES.QUEUE_BUILDING,
          scope: { cityId: snap.activeCityId },
          payload: {
            cityId: snap.activeCityId,
            plotIndex: Number(selectedPlotIndex),
            buildingId: selectedBuildingId
          }
        });
        busyMessage = '';
        if (res.ok) {
          statusNotice = `Queued ${selectedBuildingId} on plot #${selectedPlotIndex}.`;
          await _refreshActiveCampaign();
        }
        _render();
      });
    }

    root.querySelectorAll('[data-action="cancel"]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const snap = adapter.getSnapshot();
        const qi = btn.getAttribute('data-qi');
        const cty = btn.getAttribute('data-city') || snap.activeCityId;
        busyMessage = 'Dispatching CMD_CANCEL_BUILDING...';
        statusNotice = '';
        _render();
        const res = await adapter.dispatchCommand(snap.activeCampaignId, {
          type: COMMAND_TYPES.CANCEL_BUILDING,
          scope: { cityId: cty },
          payload: { queueItemId: qi, cityId: cty }
        });
        busyMessage = '';
        if (res.ok) {
          statusNotice = `Cancelled build queue item ${qi}.`;
          await _refreshActiveCampaign();
        }
        _render();
      });
    });

    root.querySelectorAll('[data-action="reorder-up"], [data-action="reorder-down"]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const snap = adapter.getSnapshot();
        const qi = btn.getAttribute('data-qi');
        const dir = btn.getAttribute('data-action') === 'reorder-up' ? 'up' : 'down';
        busyMessage = 'Dispatching CMD_REORDER_BUILDING_QUEUE...';
        statusNotice = '';
        _render();
        const res = await adapter.dispatchCommand(snap.activeCampaignId, {
          type: COMMAND_TYPES.REORDER_BUILDING_QUEUE,
          scope: {},
          payload: { queueItemId: qi, direction: dir }
        });
        busyMessage = '';
        if (res.ok) {
          statusNotice = `Moved queue item ${qi} ${dir}.`;
          await _refreshActiveCampaign();
        }
        _render();
      });
    });

    const builtSel = root.querySelector('[data-testid="remote-built-plot-select"]');
    if (builtSel) builtSel.addEventListener('change', () => { selectedBuiltPlotIndex = Number(builtSel.value); });
    const moveDestSel = root.querySelector('[data-testid="remote-move-dest-select"]');
    if (moveDestSel) moveDestSel.addEventListener('change', () => { selectedMoveDestPlotIndex = Number(moveDestSel.value); });

    const moveBtn = root.querySelector('[data-testid="remote-move-building-btn"]');
    if (moveBtn) {
      moveBtn.addEventListener('click', async () => {
        const snap = adapter.getSnapshot();
        if (!snap.activeCampaignId || !snap.activeCityId || selectedBuiltPlotIndex === null || selectedMoveDestPlotIndex === null) return;
        busyMessage = 'Dispatching CMD_MOVE_BUILDING...';
        statusNotice = '';
        _render();
        const res = await adapter.dispatchCommand(snap.activeCampaignId, {
          type: COMMAND_TYPES.MOVE_BUILDING,
          scope: { cityId: snap.activeCityId },
          payload: { cityId: snap.activeCityId, fromPlotIndex: Number(selectedBuiltPlotIndex), toPlotIndex: Number(selectedMoveDestPlotIndex) }
        });
        busyMessage = '';
        if (res.ok) {
          statusNotice = `Queued relocation from plot #${selectedBuiltPlotIndex} to #${selectedMoveDestPlotIndex}.`;
          await _refreshActiveCampaign();
        }
        _render();
      });
    }

    const demoBtn = root.querySelector('[data-testid="remote-demolish-building-btn"]');
    if (demoBtn) {
      demoBtn.addEventListener('click', async () => {
        const snap = adapter.getSnapshot();
        if (!snap.activeCampaignId || !snap.activeCityId || selectedBuiltPlotIndex === null) return;
        busyMessage = 'Dispatching CMD_DEMOLISH_BUILDING...';
        statusNotice = '';
        pendingDemolishConfirm = null;
        _render();
        const res = await adapter.dispatchCommand(snap.activeCampaignId, {
          type: COMMAND_TYPES.DEMOLISH_BUILDING,
          scope: { cityId: snap.activeCityId },
          payload: { cityId: snap.activeCityId, plotIndex: Number(selectedBuiltPlotIndex) }
        });
        busyMessage = '';
        if (res.ok) {
          statusNotice = `Queued demolition on plot #${selectedBuiltPlotIndex}.`;
          await _refreshActiveCampaign();
        } else if (res.data && (res.data.code === 'CONFIRMATION_REQUIRED' || res.data.code === 'STALE_CONFIRMATION')) {
          pendingDemolishConfirm = {
            cityId: snap.activeCityId,
            plotIndex: Number(selectedBuiltPlotIndex),
            reason: res.data.reason,
            snapshot: res.data.data && res.data.data.preview ? res.data.data.preview.snapshot : null
          };
        }
        _render();
      });
    }

    const demoConfirmBtn = root.querySelector('[data-testid="remote-demolish-confirm-btn"]');
    if (demoConfirmBtn && pendingDemolishConfirm) {
      demoConfirmBtn.addEventListener('click', async () => {
        const snap = adapter.getSnapshot();
        const pend = pendingDemolishConfirm;
        busyMessage = 'Confirming demolition...';
        _render();
        const res = await adapter.dispatchCommand(snap.activeCampaignId, {
          type: COMMAND_TYPES.DEMOLISH_BUILDING,
          scope: { cityId: pend.cityId },
          payload: {
            cityId: pend.cityId,
            plotIndex: pend.plotIndex,
            confirmDemolition: true,
            confirmedSnapshot: pend.snapshot
          }
        });
        busyMessage = '';
        pendingDemolishConfirm = null;
        if (res.ok) {
          statusNotice = `Confirmed demolition on plot #${pend.plotIndex}.`;
          await _refreshActiveCampaign();
        }
        _render();
      });
    }

    const demoAbortBtn = root.querySelector('[data-testid="remote-demolish-abort-btn"]');
    if (demoAbortBtn) {
      demoAbortBtn.addEventListener('click', () => {
        pendingDemolishConfirm = null;
        _render();
      });
    }

    // ACC-01 Accelerator Picker handlers
    root.querySelectorAll('[data-action="open-accel"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeAccelJobId = btn.getAttribute('data-qi');
        accelQuantities = {};
        accelAllowExcess = false;
        accelExcessPrompt = null;
        _render();
      });
    });

    const closeAccBtn = root.querySelector('[data-action="close-accel"]');
    if (closeAccBtn) {
      closeAccBtn.addEventListener('click', () => {
        activeAccelJobId = null;
        accelQuantities = {};
        accelAllowExcess = false;
        accelExcessPrompt = null;
        _render();
      });
    }

    root.querySelectorAll('[data-acc-key]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const key = inp.getAttribute('data-acc-key');
        const val = Math.max(0, Math.floor(Number(inp.value || 0)));
        accelQuantities[key] = val;
        accelAllowExcess = false;
        accelExcessPrompt = null;
        _render();
      });
    });

    const excessChk = root.querySelector('[data-testid="remote-acc-allow-excess"]');
    if (excessChk) {
      excessChk.addEventListener('change', () => {
        accelAllowExcess = Boolean(excessChk.checked);
      });
    }

    const applyAccBtn = root.querySelector('[data-action="apply-accel"]');
    if (applyAccBtn) {
      applyAccBtn.addEventListener('click', async () => {
        const snap = adapter.getSnapshot();
        const qi = applyAccBtn.getAttribute('data-qi');
        const cty = applyAccBtn.getAttribute('data-city') || snap.activeCityId;
        const items = [];
        for (const s of (snap.accelerators || [])) {
          const qty = Math.floor(Number(accelQuantities[s.itemKey] || 0));
          if (qty > 0) {
            items.push({ category: s.category, durationSec: s.durationSec, quantity: qty });
          }
        }
        if (items.length === 0) return;
        busyMessage = 'Applying progression accelerators...';
        statusNotice = '';
        _render();
        const res = await adapter.dispatchCommand(snap.activeCampaignId, {
          type: COMMAND_TYPES.USE_ACCELERATOR,
          scope: { cityId: cty },
          payload: {
            targetType: ACCELERATOR_CATEGORIES.CONSTRUCTION,
            targetJobId: qi,
            cityId: cty,
            items: items,
            allowExcess: accelAllowExcess
          }
        });
        busyMessage = '';
        if (res.ok) {
          const d = res.data && res.data.data ? res.data.data : {};
          statusNotice = d.completedNow
            ? `Accelerated construction completed immediately! (${d.excessDiscardedMs > 0 ? formatDurationDHMS(d.excessDiscardedMs) + ' excess discarded' : 'exact finish'})`
            : `Applied acceleration: ${formatDurationDHMS(d.resultingRemainingMs)} remaining.`;
          activeAccelJobId = null;
          accelQuantities = {};
          accelAllowExcess = false;
          accelExcessPrompt = null;
          await _refreshActiveCampaign();
        } else if (res.data && res.data.code === 'EXCESS_CONFIRMATION_REQUIRED' && res.data.data) {
          accelExcessPrompt = res.data.data;
          statusNotice = 'Remaining time changed: confirm excess time warning before applying.';
        }
        _render();
      });
    }
  }

  adapter.subscribe(() => _render());

  // Initial session check (never falls back to local state!)
  (async () => {
    _render();
    const sess = await adapter.refreshSessionAndCampaigns();
    if (sess.ok) {
      await _refreshActiveCampaign();
      _startPolling();
    }
    _render();
  })();

  return {
    adapter,
    unmount() {
      _stopPolling();
      root.remove();
    }
  };
}
