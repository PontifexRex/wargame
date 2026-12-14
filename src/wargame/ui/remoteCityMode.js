// Explicit Opt-In Remote Authoritative Backend UI Mode (MCF-03 / AT-F04.1)
// Provides real browser login, campaign & owned-city selection, construction queue/cancel/reorder,
// live event polling & server-side completion reflection, and explicit server-down error handling
// with ZERO silent fallback to local simHost or LocalStorage.

import { COMMAND_TYPES } from '../constants.js';
import { CITY_BUILDINGS_CATALOG } from '../data/buildings.js';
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
  const sec = Math.max(0, Math.ceil(Number(ms || 0) / 1000));
  return `${sec}s`;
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
  let statusNotice = '';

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
      ? activeCity.plots.filter((p) => p && !p.buildingId && !p.underConstruction)
      : [];
    if (emptyPlots.length > 0 && (selectedPlotIndex === null || !emptyPlots.some((p) => p.plotIndex === selectedPlotIndex))) {
      selectedPlotIndex = emptyPlots[0].plotIndex;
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
          <div style="font-size:20px;font-weight:700;color:#fbbf24;letter-spacing:0.02em;">Aethelgard — Remote Authoritative Mode (AT-F04.1)</div>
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
        <span style="background:#064e3b;border:1px solid #10b981;color:#a7f3d0;padding:4px 10px;border-radius:999px;">Active: City Construction (Queue / Cancel / Reorder / Server Completion)</span>
        <span data-testid="remote-unsupported-overworld" style="background:#1e293b;border:1px solid #475569;color:#94a3b8;padding:4px 10px;border-radius:999px;">Disabled in AT-F04.1: Overworld / Fog</span>
        <span data-testid="remote-unsupported-dungeon" style="background:#1e293b;border:1px solid #475569;color:#94a3b8;padding:4px 10px;border-radius:999px;">Disabled in AT-F04.1: Dungeon / Heroes / Research / Market</span>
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
      const buildingsObj = (activeCity && activeCity.buildings) || {};
      const buildingsList = Object.keys(buildingsObj)
        .filter((k) => Number(buildingsObj[k]) > 0)
        .map((k) => {
          const def = CITY_BUILDINGS_CATALOG[k];
          return `<span data-testid="remote-building-${_esc(k)}" style="background:#1e293b;border:1px solid #334155;padding:4px 10px;border-radius:6px;font-size:12px;">${_esc(def ? def.name : k)} Lv.${_esc(buildingsObj[k])}</span>`;
        }).join('') || '<span style="color:#64748b;font-size:12px;">No completed buildings</span>';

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

      const queueRows = (snap.playerBuildQueue || []).map((item, idx) => {
        const def = CITY_BUILDINGS_CATALOG[item.buildingId];
        const bName = def ? def.name : item.buildingId;
        const isActive = item.status === 'building' || item.status === 'active' || item.status === 'demolishing' || item.status === 'moving';
        const remMs = isActive && item.dueSimTimeMs
          ? Math.max(0, Number(item.dueSimTimeMs) - Number(snap.simTimeMs || 0))
          : Number(item.durationMs || 0);
        const statusColor = isActive ? '#34d399' : (item.status === 'blocked' ? '#f87171' : '#fbbf24');
        return `
          <div data-testid="remote-queue-item-${_esc(item.queueItemId)}" data-queue-index="${idx}"
            style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;background:#0f172a;border:1px solid #334155;border-radius:8px;padding:10px 12px;">
            <div>
              <strong style="color:#f8fafc;">#${idx + 1} ${_esc(bName)}</strong>
              <span style="font-size:12px;color:#94a3b8;margin-left:6px;">City: ${_esc(item.cityId)} | Plot #${_esc(item.plotIndex)}</span>
              <span style="font-size:11px;font-weight:700;color:${statusColor};margin-left:8px;text-transform:uppercase;">${_esc(item.status || 'queued')}</span>
              <span style="font-size:12px;color:#cbd5e1;margin-left:8px;">(${_formatDurationSec(remMs)})</span>
            </div>
            <div style="display:flex;gap:6px;">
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
              Clock: <strong>${snap.clockPaused ? 'PAUSED' : 'RUNNING'}</strong>
            </div>
          </div>

          <div style="display:flex;flex-wrap:wrap;gap:8px;" data-testid="remote-city-tabs">
            ${cityTabs || '<div style="color:#94a3b8;">No owned cities in this campaign.</div>'}
          </div>

          ${activeCity ? `
            <div style="background:#111827;border:1px solid #263147;border-radius:10px;padding:16px;">
              <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;margin-bottom:12px;">
                <h3 data-testid="remote-active-city-name" style="margin:0;font-size:17px;color:#fbbf24;">${_esc(activeCity.name)} (${_esc(activeCity.id)})</h3>
                <div data-testid="remote-city-stockpile" style="display:flex;flex-wrap:wrap;gap:12px;font-size:13px;">
                  <span>Wood: <strong data-testid="remote-res-wood">${Math.floor(sp.wood || 0)}</strong></span>
                  <span>Stone: <strong data-testid="remote-res-stone">${Math.floor(sp.stone || 0)}</strong></span>
                  <span>Food: <strong data-testid="remote-res-food">${Math.floor(sp.food || 0)}</strong></span>
                  <span>Gold: <strong data-testid="remote-res-gold">${Math.floor(sp.gold || 0)}</strong></span>
                  <span>Water: <strong data-testid="remote-res-water">${Math.floor(sp.water || 0)}</strong></span>
                  <span>Ore: <strong data-testid="remote-res-ore">${Math.floor(sp.ore || 0)}</strong></span>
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
            </div>
          ` : ''}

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
        await _refreshActiveCampaign();
        _render();
      });
    }

    root.querySelectorAll('[data-city-id]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const cid = btn.getAttribute('data-city-id');
        selectedPlotIndex = null;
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
