// Integrated Online Authoritative Workspace Controller (AT-F04.2D)
// Wires normal wargame.html (#wgTitleScreenOverlay + #wgCampaignWorkspace + cityIsoCanvas +
// wargameUiSync + progressionUi + acceleratorUi) to remoteClientAdapter.js with ZERO full-screen
// overlay, ZERO local clock ticking, ZERO localStorage fallback, and strict authority separation.

import { COMMAND_TYPES, WARGAME_VIEWS } from '../constants.js';
import { createRemoteClientAdapter } from '../../core/remoteClientAdapter.js';
import { createRemoteDisplayHost, isRemoteAuthoritativeCommand } from '../../core/remoteDisplayBridge.js';
import { resetRemoteDevConsoleTargetState } from './remoteDevConsoleTab.js';
import {
  getPlayerAcceleratorStacks,
  getPlayerAcceleratorTotalCount,
  renderAcceleratorInventoryModalHtml,
  renderAcceleratePickerModalHtml
} from './acceleratorUi.js';

const ACTIVE_TAB_CAMPAIGN_KEY = 'aethelgard_active_remote_tab_v1';

function _readTabResumeHint() {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const raw = sessionStorage.getItem(ACTIVE_TAB_CAMPAIGN_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (_e) {
    return null;
  }
}

function _writeTabResumeHint(accountId, campaignId) {
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (!accountId || !campaignId) {
      sessionStorage.removeItem(ACTIVE_TAB_CAMPAIGN_KEY);
    } else {
      sessionStorage.setItem(ACTIVE_TAB_CAMPAIGN_KEY, JSON.stringify({ accountId: String(accountId), campaignId: String(campaignId) }));
    }
  } catch (_e) {}
}

function _escHtml(str) {
  return String(str === undefined || str === null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function createRemoteWorkspaceController(deps) {
  const syncWargameUI = deps.syncWargameUI;
  const renderCityIsoCanvas = deps.renderCityIsoCanvas;
  const renderWargameOverworldCanvas = deps.renderWargameOverworldCanvas;
  const spawnOverworldCasualtyFloaters = deps.spawnOverworldCasualtyFloaters;
  const renderResearchHubModal = deps.renderResearchHubModal;
  const renderTrainingHubModal = deps.renderTrainingHubModal || null;
  const getLocalSimHost = deps.getLocalSimHost;
  const dispatchLocalCommand = deps.dispatchLocalCommand;

  let authorityMode = 'local'; // 'local' | 'remote'
  let inRemoteWorkspace = false;
  let remoteAdapter = null;
  let pollTimer = null;
  let pollInFlight = false;
  let commandInFlightCount = 0;
  let marchSyncTimer = null;
  let marchSyncInFlight = false;
  let marchSyncScheduledDueMs = 0;
  let marchSyncLastBoundaryDueMs = 0;
  let marchSyncOverdueRetries = 0;
  let workspaceEpoch = 0;
  let statusNotice = '';
  let workspaceError = '';

  const remoteUiState = {
    activeView: WARGAME_VIEWS.CITY,
    selectedPlotIndex: null,
    selectedUnitId: null,
    openFacilityId: null,
    facilityTab: null,
    cityViewMode: 'iso',
    researchHubOpen: false,
    trainingHubOpen: false,
    trainingTreeId: null,
    trainingSelectedId: null,
    trainingSelectedHeroId: null,
    trainingSourceFacilityId: null,
    trainingFilterCategory: 'all',
    trainingFilterStatus: 'all',
    trainingFeedbackMsg: '',
    trainingArmedCancelEntryId: null,
    moveBuildingSourcePlot: null,
    pendingDemolishPlot: null,
    selectedTroopQty: {},
    selectedTroopLevel: {},
    selectedTroopUpgradeQty: {},
    cityBuildMenuCategory: 'all',
    deployArmyModalOpen: false,
    deployArmyDraft: null,
    pickingDeployHex: false,
    selectedMilitaryTargetId: null,
    battleOutcomeBanner: null,
    battleResultsPopup: null,
    openHeroSheetId: null,
    confirmRetireHero: false,
    spellbookContextFilter: 'all',
    spellbookKindFilter: 'all',
    spellbookActiveContext: 'tactical_dungeon',
    selectedForgeSlot: 'weapon',
    selectedTemperOwner: 'vault',
    merchantUi: null,
    recruitFeedback: null,
    provisionFeedback: null,
    forgeFeedback: null,
    marketFeedback: null
  };

  let battleBannerTimer = null;
  let seenBattleIds = {};
  let seenCombatRounds = {};
  let initialBattleIdsSeeded = false;

  function _clearBattleBannerTimer() {
    if (battleBannerTimer) {
      clearTimeout(battleBannerTimer);
      battleBannerTimer = null;
    }
  }

  function _spawnRoundFloaterIfUnseen(battleId, roundPayload) {
    if (!battleId || !roundPayload || typeof roundPayload.round !== 'number') return;
    const key = String(battleId) + ':' + String(roundPayload.round);
    if (seenCombatRounds[key]) return;
    seenCombatRounds[key] = true;
    if (typeof spawnOverworldCasualtyFloaters === 'function') {
      spawnOverworldCasualtyFloaters(roundPayload);
    }
  }

  function _seedSeenBattlesFromSnapshot(snap) {
    const ow = snap && snap.overworld;
    if (!ow) return;
    if (Array.isArray(ow.battleHistory)) {
      for (let i = 0; i < ow.battleHistory.length; i++) {
        const b = ow.battleHistory[i];
        if (b && b.battleId) {
          seenBattleIds[b.battleId] = true;
          if (Array.isArray(b.rounds)) {
            for (let ri = 0; ri < b.rounds.length; ri++) {
              if (b.rounds[ri] && typeof b.rounds[ri].round === 'number') {
                seenCombatRounds[String(b.battleId) + ':' + String(b.rounds[ri].round)] = true;
              }
            }
          }
        }
      }
    }
    if (ow.lastMilitaryCombatReport && ow.lastMilitaryCombatReport.battleId) {
      seenBattleIds[ow.lastMilitaryCombatReport.battleId] = true;
    }
    if (Array.isArray(ow.units)) {
      for (let ui = 0; ui < ow.units.length; ui++) {
        const u = ow.units[ui];
        const b = u && u.objective && u.objective.battle;
        if (b && b.battleId && Array.isArray(b.rounds)) {
          for (let ri = 0; ri < b.rounds.length; ri++) {
            if (b.rounds[ri] && typeof b.rounds[ri].round === 'number') {
              seenCombatRounds[String(b.battleId) + ':' + String(b.rounds[ri].round)] = true;
            }
          }
        }
      }
    }
    initialBattleIdsSeeded = true;
  }

  function _presentNewBattleReportIfUnseen(report) {
    if (!report || !report.battleId) return;
    if (Array.isArray(report.rounds)) {
      for (let ri = 0; ri < report.rounds.length; ri++) {
        const r = report.rounds[ri];
        if (r && typeof r.round === 'number') {
          _spawnRoundFloaterIfUnseen(report.battleId, {
            x: typeof report.x === 'number' ? report.x : 0,
            y: typeof report.y === 'number' ? report.y : 0,
            round: r.round,
            friendlyLosses: r.friendlyLosses || 0,
            enemyPowerLost: r.enemyPowerLost || 0
          });
        }
      }
    }
    if (seenBattleIds[report.battleId]) return;
    seenBattleIds[report.battleId] = true;
    _clearBattleBannerTimer();
    const myEpoch = workspaceEpoch;
    // Brief 600ms beat so final-round friendly/enemy floating casualty numbers are visible before the banner overlays the map
    battleBannerTimer = setTimeout(function() {
      battleBannerTimer = null;
      if (myEpoch !== workspaceEpoch || authorityMode !== 'remote' || !inRemoteWorkspace) return;
      remoteUiState.battleOutcomeBanner = {
        battleId: report.battleId,
        victory: Boolean(report.victory),
        armyName: report.armyName || 'Field Army',
        targetName: report.targetName || 'Military Target',
        report: report,
        expiresAtRealMs: Date.now() + 1800
      };
      remoteUiState.battleResultsPopup = null;
      syncRemoteWorkspace();
      battleBannerTimer = setTimeout(function() {
        battleBannerTimer = null;
        if (myEpoch !== workspaceEpoch || authorityMode !== 'remote' || !inRemoteWorkspace) return;
        if (remoteUiState.battleOutcomeBanner && remoteUiState.battleOutcomeBanner.battleId === report.battleId) {
          remoteUiState.battleResultsPopup = remoteUiState.battleOutcomeBanner.report || report;
          remoteUiState.battleOutcomeBanner = null;
          syncRemoteWorkspace();
        }
      }, 1800);
    }, 600);
  }

  function _checkSnapshotForNewBattleReport(snap) {
    const ow = snap && snap.overworld;
    if (!ow) return;
    if (!initialBattleIdsSeeded) {
      _seedSeenBattlesFromSnapshot(snap);
      return;
    }
    // Spawn floating casualty numbers for any newly completed in-progress battle rounds immediately on sync
    if (Array.isArray(ow.units)) {
      for (let ui = 0; ui < ow.units.length; ui++) {
        const u = ow.units[ui];
        const b = u && u.objective && u.objective.battle;
        if (!b || !b.battleId || !Array.isArray(b.rounds)) continue;
        const bx = (b.location && typeof b.location.x === 'number') ? b.location.x : Number(u.x || 0);
        const by = (b.location && typeof b.location.y === 'number') ? b.location.y : Number(u.y || 0);
        for (let ri = 0; ri < b.rounds.length; ri++) {
          const r = b.rounds[ri];
          if (r && typeof r.round === 'number') {
            _spawnRoundFloaterIfUnseen(b.battleId, {
              x: bx,
              y: by,
              round: r.round,
              friendlyLosses: r.friendlyLosses || 0,
              enemyPowerLost: r.enemyPowerLost || 0
            });
          }
        }
      }
    }
    if (ow.lastMilitaryCombatReport && ow.lastMilitaryCombatReport.battleId && !seenBattleIds[ow.lastMilitaryCombatReport.battleId]) {
      _presentNewBattleReportIfUnseen(ow.lastMilitaryCombatReport);
    }
  }

  function _resetTransientArmyUiState() {
    _clearBattleBannerTimer();
    seenBattleIds = {};
    seenCombatRounds = {};
    initialBattleIdsSeeded = false;
    remoteUiState.deployArmyModalOpen = false;
    remoteUiState.deployArmyDraft = null;
    remoteUiState.pickingDeployHex = false;
    remoteUiState.selectedMilitaryTargetId = null;
    remoteUiState.battleOutcomeBanner = null;
    remoteUiState.battleResultsPopup = null;
    remoteUiState.selectedTroopQty = {};
    remoteUiState.selectedTroopLevel = {};
    remoteUiState.selectedTroopUpgradeQty = {};
    remoteUiState.openHeroSheetId = null;
    remoteUiState.confirmRetireHero = false;
    remoteUiState.merchantUi = null;
    remoteUiState.recruitFeedback = null;
    remoteUiState.provisionFeedback = null;
    remoteUiState.forgeFeedback = null;
    remoteUiState.marketFeedback = null;
    if (typeof document !== 'undefined') {
      const m = document.getElementById('wgDeployArmyModal');
      if (m) m.classList.add('hidden');
      const bm = document.getElementById('wgBattleResultsModal');
      if (bm) bm.classList.add('hidden');
      const bb = document.getElementById('wgBattleOutcomeBanner');
      if (bb) bb.classList.add('hidden');
    }
  }

  let accelInventoryOpen = false;
  let accelPickerState = null;

  function _getAdapter(explicitApiBaseUrl) {
    if (!remoteAdapter) {
      remoteAdapter = createRemoteClientAdapter({
        baseUrl: explicitApiBaseUrl || undefined
      });
    }
    return remoteAdapter;
  }

  function _stopPolling() {
    workspaceEpoch += 1;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (marchSyncTimer) {
      clearTimeout(marchSyncTimer);
      marchSyncTimer = null;
    }
    marchSyncInFlight = false;
    marchSyncScheduledDueMs = 0;
    marchSyncLastBoundaryDueMs = 0;
    marchSyncOverdueRetries = 0;
    if (visibilityListener && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', visibilityListener);
      visibilityListener = null;
    }
    pollInFlight = false;
  }

  function _handleRemoteSessionLost() {
    _stopPolling();
    _writeTabResumeHint(null, null);
    resetRemoteDevConsoleTargetState();
    inRemoteWorkspace = false;
    remoteUiState.activeView = WARGAME_VIEWS.CITY;
    remoteUiState.selectedUnitId = null;
    _resetTransientArmyUiState();
    workspaceError = '';
    accelInventoryOpen = false;
    accelPickerState = null;
    _syncTitleEntryDom();
  }

  function _isSessionInvalidError(resOrErr) {
    if (!resOrErr) return false;
    const code = resOrErr.code || (resOrErr.error && resOrErr.error.code) || '';
    const status = resOrErr.httpStatus || (resOrErr.error && resOrErr.error.httpStatus) || 0;
    return status === 401 || code === 'UNAUTHENTICATED' || code === 'ACCOUNT_SESSION_MISMATCH';
  }

  let visibilityListener = null;

  function _startPolling() {
    _stopPolling();
    pollTimer = setInterval(function() {
      if (authorityMode !== 'remote' || !inRemoteWorkspace || pollInFlight || !remoteAdapter) return;
      const snap = remoteAdapter.getSnapshot();
      if (!snap.authenticated || !snap.activeCampaignId) return;
      const myEpoch = workspaceEpoch;
      pollInFlight = true;
      remoteAdapter.pollEvents(snap.activeCampaignId).then(function(evRes) {
        if (myEpoch !== workspaceEpoch) return null;
        if (evRes && !evRes.ok && _isSessionInvalidError(evRes)) {
          _handleRemoteSessionLost();
          return null;
        }
        if (evRes && evRes.ok && Array.isArray(evRes.events) && evRes.events.length > 0) {
          for (let ei = 0; ei < evRes.events.length; ei++) {
            const ev = evRes.events[ei];
            if (ev && ev.topic === 'army.combat.round.resolved' && ev.payload) {
              _spawnRoundFloaterIfUnseen(ev.payload.battleId || ev.payload.armyId, ev.payload);
            } else if (ev && ev.topic === 'army.combat.resolved' && ev.payload) {
              _presentNewBattleReportIfUnseen(ev.payload);
            }
          }
          const onlyMarchSteps = remoteUiState.activeView === WARGAME_VIEWS.OVERWORLD && evRes.events.every(function(ev) {
            return ev && ev.topic === 'unit.march.step';
          });
          if (onlyMarchSteps) {
            return marchSyncInFlight ? null : remoteAdapter.loadOverworld(snap.activeCampaignId);
          }
          return _refreshActiveCampaign();
        }
        return null;
      }).catch(function() {
        // Non-fatal background poll error surfaced via adapter state
      }).then(function() {
        if (myEpoch !== workspaceEpoch) return;
        pollInFlight = false;
        if (authorityMode === 'remote' && inRemoteWorkspace) {
          syncRemoteWorkspace();
        }
      });
    }, 2000);
    if (typeof document !== 'undefined' && !visibilityListener) {
      visibilityListener = function() {
        if (document.visibilityState === 'visible' && authorityMode === 'remote' && inRemoteWorkspace && !pollInFlight) {
          handleRemoteRefresh();
        }
      };
      document.addEventListener('visibilitychange', visibilityListener);
    }
  }

  function _scheduleNextMarchBoundarySync() {
    if (authorityMode !== 'remote' || !inRemoteWorkspace || !remoteAdapter || remoteUiState.activeView !== WARGAME_VIEWS.OVERWORLD) {
      if (marchSyncTimer) {
        clearTimeout(marchSyncTimer);
        marchSyncTimer = null;
        marchSyncScheduledDueMs = 0;
      }
      return;
    }
    const snap = remoteAdapter.getSnapshot();
    if (!snap.authenticated || !snap.activeCampaignId || snap.clockPaused || !snap.overworld || !Array.isArray(snap.overworld.units)) {
      if (marchSyncTimer) {
        clearTimeout(marchSyncTimer);
        marchSyncTimer = null;
        marchSyncScheduledDueMs = 0;
      }
      return;
    }
    let earliestDueMs = Infinity;
    for (let i = 0; i < snap.overworld.units.length; i++) {
      const u = snap.overworld.units[i];
      if (!u || !u.isOwned || u.alive === false || u.reintegrated) continue;
      if ((u.status === 'marching' || u.status === 'returning') && u.marchPlan && typeof u.marchPlan.stepDueSimTimeMs === 'number') {
        if (u.marchPlan.stepDueSimTimeMs < earliestDueMs) {
          earliestDueMs = u.marchPlan.stepDueSimTimeMs;
        }
      }
      if (u.status === 'objective_in_progress' && u.objective && typeof u.objective.dueSimTimeMs === 'number') {
        if (u.objective.dueSimTimeMs < earliestDueMs) {
          earliestDueMs = u.objective.dueSimTimeMs;
        }
      }
    }
    if (!isFinite(earliestDueMs)) {
      if (marchSyncTimer) {
        clearTimeout(marchSyncTimer);
        marchSyncTimer = null;
        marchSyncScheduledDueMs = 0;
      }
      marchSyncLastBoundaryDueMs = 0;
      marchSyncOverdueRetries = 0;
      return;
    }
    if (earliestDueMs !== marchSyncLastBoundaryDueMs) {
      marchSyncLastBoundaryDueMs = earliestDueMs;
      marchSyncOverdueRetries = 0;
    }
    if (marchSyncTimer && marchSyncScheduledDueMs === earliestDueMs) {
      return;
    }
    if (marchSyncTimer) {
      clearTimeout(marchSyncTimer);
      marchSyncTimer = null;
    }
    const speedMult = (typeof snap.clockSpeedMultiplier === 'number' && isFinite(snap.clockSpeedMultiplier) && snap.clockSpeedMultiplier > 0)
      ? snap.clockSpeedMultiplier
      : 1;
    const nowPerf = (typeof performance !== 'undefined' && typeof performance.now === 'function') ? performance.now() : Date.now();
    const anchoredPerf = Number(snap.simTimeAnchoredPerfMs || 0);
    const estSimMs = anchoredPerf > 0
      ? (Number(snap.simTimeMs || 0) + Math.max(0, nowPerf - anchoredPerf) * speedMult)
      : Number(snap.simTimeMs || 0);
    const rawDeltaMs = Math.ceil((earliestDueMs - estSimMs) / speedMult) + 15;
    const backoffFloorMs = marchSyncOverdueRetries > 0
      ? Math.min(1500, 40 * Math.pow(2, Math.min(5, marchSyncOverdueRetries - 1)))
      : 25;
    const delayMs = Math.max(backoffFloorMs, Math.min(2000, rawDeltaMs));
    const shouldJustRearm = rawDeltaMs > 2050;
    marchSyncScheduledDueMs = earliestDueMs;
    const campId = snap.activeCampaignId;
    const myEpoch = workspaceEpoch;

    marchSyncTimer = setTimeout(function() {
      marchSyncTimer = null;
      marchSyncScheduledDueMs = 0;
      if (myEpoch !== workspaceEpoch || authorityMode !== 'remote' || !inRemoteWorkspace || !remoteAdapter) return;
      if (shouldJustRearm) {
        _scheduleNextMarchBoundarySync();
        return;
      }
      if (marchSyncInFlight) {
        _scheduleNextMarchBoundarySync();
        return;
      }
      const preSnap = remoteAdapter.getSnapshot();
      const preArmyIds = (preSnap && preSnap.overworld && Array.isArray(preSnap.overworld.units))
        ? preSnap.overworld.units.filter(function(u) { return u && u.isOwned && u.unitType === 'army' && u.alive !== false && !u.reintegrated; }).map(function(u) { return u.id; })
        : [];
      marchSyncInFlight = true;
      remoteAdapter.loadOverworld(campId).then(function(owRes) {
        if (myEpoch !== workspaceEpoch) return null;
        if (owRes && !owRes.ok && _isSessionInvalidError(owRes)) {
          _handleRemoteSessionLost();
          return null;
        }
        const postSnap = remoteAdapter.getSnapshot();
        _checkSnapshotForNewBattleReport(postSnap);
        const postArmyIds = (postSnap && postSnap.overworld && Array.isArray(postSnap.overworld.units))
          ? postSnap.overworld.units.filter(function(u) { return u && u.isOwned && u.unitType === 'army' && u.alive !== false && !u.reintegrated; }).map(function(u) { return u.id; })
          : [];
        // Check if same boundary remained overdue (bounded retry backoff)
        let postEarliest = Infinity;
        const postUnits = (postSnap && postSnap.overworld && Array.isArray(postSnap.overworld.units)) ? postSnap.overworld.units : [];
        for (let pi = 0; pi < postUnits.length; pi++) {
          const pu = postUnits[pi];
          if (!pu || !pu.isOwned || pu.alive === false || pu.reintegrated) continue;
          if ((pu.status === 'marching' || pu.status === 'returning') && pu.marchPlan && typeof pu.marchPlan.stepDueSimTimeMs === 'number') {
            if (pu.marchPlan.stepDueSimTimeMs < postEarliest) postEarliest = pu.marchPlan.stepDueSimTimeMs;
          }
          if (pu.status === 'objective_in_progress' && pu.objective && typeof pu.objective.dueSimTimeMs === 'number') {
            if (pu.objective.dueSimTimeMs < postEarliest) postEarliest = pu.objective.dueSimTimeMs;
          }
        }
        if (postEarliest === earliestDueMs) {
          marchSyncOverdueRetries = Math.min(6, marchSyncOverdueRetries + 1);
        } else {
          marchSyncOverdueRetries = 0;
        }
        // If any army reintegrated on this boundary, refresh cities & current city view WITHOUT changing activeCityId
        const armyReintegrated = preArmyIds.some(function(id) { return postArmyIds.indexOf(id) === -1; });
        if (armyReintegrated && myEpoch === workspaceEpoch && authorityMode === 'remote' && inRemoteWorkspace) {
          const activeCityId = postSnap.activeCityId || null;
          const tasks = [remoteAdapter.loadCities(campId)];
          if (activeCityId) tasks.push(remoteAdapter.loadCityView(campId, activeCityId));
          return Promise.all(tasks).then(function() {
            if (myEpoch === workspaceEpoch && authorityMode === 'remote' && inRemoteWorkspace) syncRemoteWorkspace();
          });
        }
        if (myEpoch === workspaceEpoch && authorityMode === 'remote' && inRemoteWorkspace) {
          syncRemoteWorkspace();
        }
        return null;
      }).catch(function() {
        // Back off on network / 5xx errors instead of hammering every 25ms
        if (myEpoch === workspaceEpoch) {
          marchSyncOverdueRetries = Math.min(6, marchSyncOverdueRetries + 1);
        }
      }).then(function() {
        if (myEpoch !== workspaceEpoch) return;
        marchSyncInFlight = false;
        if (authorityMode === 'remote' && inRemoteWorkspace) {
          _scheduleNextMarchBoundarySync();
        }
      });
    }, delayMs);
  }

  function _refreshActiveCampaign() {
    if (!remoteAdapter) return Promise.resolve();
    const snap = remoteAdapter.getSnapshot();
    if (!snap.activeCampaignId) return Promise.resolve();
    const campId = snap.activeCampaignId;
    return remoteAdapter.loadCities(campId).then(function(citiesRes) {
      if (!citiesRes || !citiesRes.ok) {
        if (_isSessionInvalidError(citiesRes)) {
          _handleRemoteSessionLost();
        }
        return null;
      }
      const nextSnap = remoteAdapter.getSnapshot();
      const cList = Array.isArray(nextSnap.citiesSummary) ? nextSnap.citiesSummary : [];
      const targetCityId = nextSnap.activeCityId || (cList[0] && cList[0].id) || null;
      const tasks = [
        remoteAdapter.loadInventory(campId),
        remoteAdapter.loadProgression(campId),
        remoteAdapter.loadPracticeSessions(campId),
        remoteAdapter.loadOverworld(campId)
      ];
      if (targetCityId) {
        tasks.push(remoteAdapter.loadCityView(campId, targetCityId));
      }
      return Promise.all(tasks);
    }).then(function() {
      if (!inRemoteWorkspace) return;
      const cur = remoteAdapter.getSnapshot();
      _checkSnapshotForNewBattleReport(cur);
      const errObj = cur.lastError || cur.error || null;
      if (_isSessionInvalidError(errObj)) {
        _handleRemoteSessionLost();
        return;
      }
      workspaceError = errObj ? (errObj.reason || errObj.code || 'Server error') : '';
    });
  }

  const remoteDisplayHost = createRemoteDisplayHost(
    function() { return remoteAdapter ? remoteAdapter.getSnapshot() : {}; },
    function() { return remoteUiState; },
    function(cmd) {
      return dispatchRemoteCommand(cmd && cmd.type, cmd && cmd.scope, cmd && cmd.payload);
    }
  );

  function getActiveHost() {
    return (authorityMode === 'remote' && inRemoteWorkspace) ? remoteDisplayHost : getLocalSimHost();
  }

  function isRemoteMode() {
    return authorityMode === 'remote';
  }

  function isRemoteWorkspaceActive() {
    return authorityMode === 'remote' && inRemoteWorkspace;
  }

  function getRemoteAdapter() {
    return remoteAdapter;
  }

  function getRemoteUiState() {
    return remoteUiState;
  }

  function _syncTitleEntryDom() {
    if (typeof window !== 'undefined') {
      window.__aethelgardRemoteWorkspaceActive = Boolean(authorityMode === 'remote' && inRemoteWorkspace);
    }
    if (typeof document === 'undefined') return;
    const titleOverlay = document.getElementById('wgTitleScreenOverlay');
    const workspace = document.getElementById('wgCampaignWorkspace');
    const startForm = document.getElementById('wgStartCampaignForm');
    const continueBox = document.getElementById('wgContinueCampaignBox');
    const remotePanel = document.getElementById('wgRemoteEntryPanel');
    const loginForm = document.getElementById('wgRemoteLoginForm');
    const pickerBox = document.getElementById('wgRemoteCampaignPicker');
    const errBox = document.getElementById('wgRemoteEntryError');
    const errTxt = document.getElementById('wgRemoteEntryErrorText');
    const userEl = document.getElementById('wgRemoteSignedInUser');
    const campSel = document.getElementById('wgRemoteCampaignSelect');
    const noCampMsg = document.getElementById('wgRemoteNoCampaignsMsg');
    const enterBtn = document.getElementById('wgRemoteEnterCampaignBtn');

    if (authorityMode !== 'remote') {
      if (remotePanel) remotePanel.classList.add('hidden');
      if (startForm) startForm.classList.remove('hidden');
      return;
    }

    if (inRemoteWorkspace) {
      if (titleOverlay) titleOverlay.classList.add('hidden');
      if (workspace) workspace.classList.remove('hidden');
      return;
    }

    if (titleOverlay) titleOverlay.classList.remove('hidden');
    if (workspace) workspace.classList.add('hidden');
    if (startForm) startForm.classList.add('hidden');
    if (continueBox) continueBox.classList.add('hidden');
    if (remotePanel) remotePanel.classList.remove('hidden');

    const snap = remoteAdapter ? remoteAdapter.getSnapshot() : {};
    const snapErr = snap.lastError || snap.error || null;
    if (errBox && errTxt) {
      if (snapErr) {
        errTxt.textContent = (snapErr.code || 'ERROR') + ': ' + (snapErr.reason || 'Server request failed.');
        errBox.classList.remove('hidden');
      } else {
        errBox.classList.add('hidden');
      }
    }

    if (snap.authenticated) {
      if (loginForm) loginForm.classList.add('hidden');
      if (pickerBox) pickerBox.classList.remove('hidden');
      if (userEl) userEl.textContent = (snap.user && (snap.user.email || snap.user.name)) || 'Player';
      const camps = Array.isArray(snap.campaigns) ? snap.campaigns : [];
      if (campSel) {
        const prev = campSel.value;
        campSel.innerHTML = camps.map(function(c) {
          const sel = (c.campaignId === (prev || snap.activeCampaignId)) ? ' selected' : '';
          return '<option value="' + _escHtml(c.campaignId) + '"' + sel + '>' + _escHtml(c.name || c.campaignId) + ' (' + _escHtml(c.playerId) + ')</option>';
        }).join('');
      }
      if (noCampMsg) noCampMsg.classList.toggle('hidden', camps.length > 0);
      if (enterBtn) enterBtn.disabled = camps.length === 0;
    } else {
      if (loginForm) loginForm.classList.remove('hidden');
      if (pickerBox) pickerBox.classList.add('hidden');
    }
  }

  function syncAuthorityHeaderAndModals() {
    if (typeof document === 'undefined') return;
    const activeHost = getActiveHost();
    const st = activeHost ? activeHost.state : null;

    // Update header Authority Badge, Identity Chip & Accelerator count in BOTH modes
    const badge = document.getElementById('wgAuthorityModeBadge');
    const idChip = document.getElementById('wgHeaderIdentityChip');
    if (badge) {
      if (authorityMode === 'remote') {
        badge.textContent = 'SERVER';
        badge.className = 'px-2 py-1 rounded text-[10px] font-mono font-bold uppercase bg-[#065f46] border border-[#34d399]/60 text-[#a7f3d0]';
      } else {
        badge.textContent = 'LEGACY LOCAL';
        badge.className = 'px-2 py-1 rounded text-[10px] font-mono font-bold uppercase bg-[#451a03] border border-[#f59e0b]/60 text-[#fde68a]';
      }
    }
    if (idChip) {
      if (authorityMode === 'remote' && inRemoteWorkspace && remoteAdapter) {
        const snapId = remoteAdapter.getSnapshot();
        const uLabel = (snapId.user && (snapId.user.name || snapId.user.email)) || 'Account';
        const pLabel = snapId.activePlayerId || '';
        idChip.textContent = uLabel + (pLabel ? (' (' + pLabel + ')') : '');
        idChip.title = 'Account: ' + ((snapId.user && snapId.user.email) || uLabel) + ' | Player ID: ' + pLabel + ' | Campaign: ' + (snapId.activeCampaignId || '');
        idChip.className = 'hidden md:inline-flex items-center gap-1 px-2 py-1 rounded text-[10px] font-mono bg-[#0c192c] border border-[#38bdf8]/40 text-[#bae6fd]';
      } else {
        idChip.textContent = 'Legacy Offline Save';
        idChip.title = 'Temporary Offline Prototype — separate from server accounts';
        idChip.className = 'hidden md:inline-flex items-center gap-1 px-2 py-1 rounded text-[10px] font-mono bg-[#1a2232] border border-[#475569] text-[#94a3b8]';
      }
    }
    const accCountEl = document.getElementById('wgBtnAcceleratorsCount');
    if (accCountEl && st) {
      accCountEl.textContent = String(getPlayerAcceleratorTotalCount(st));
    }

    // Remote workspace status/identity bar
    const wsBar = document.getElementById('wgRemoteWorkspaceBar');
    const noticeBar = document.getElementById('wgRemoteNoticeBar');
    const errBar = document.getElementById('wgRemoteWorkspaceError');
    const errTxt = document.getElementById('wgRemoteWorkspaceErrorText');
    const trainBtn = document.getElementById('wgBtnTrainingHub');

    if (authorityMode === 'remote' && inRemoteWorkspace && remoteAdapter) {
      const snap = remoteAdapter.getSnapshot();
      const activeCamp = (snap.campaigns || []).find(function(c) { return c.campaignId === snap.activeCampaignId; }) || null;
      if (wsBar) wsBar.classList.remove('hidden');
      const uEl = document.getElementById('wgRemoteBarUser');
      const pEl = document.getElementById('wgRemoteBarPlayerId');
      const cEl = document.getElementById('wgRemoteBarCampaign');
      const clkEl = document.getElementById('wgRemoteBarClock');
      const userDisplay = (snap.user && snap.user.name && snap.user.email)
        ? (snap.user.name + ' <' + snap.user.email + '>')
        : ((snap.user && (snap.user.email || snap.user.name)) || snap.activePlayerId || '');
      if (uEl) uEl.textContent = userDisplay;
      if (pEl) pEl.textContent = snap.activePlayerId || '';
      if (cEl) cEl.textContent = (activeCamp && activeCamp.name) || snap.activeCampaignId || '';
      if (clkEl) clkEl.textContent = snap.clockPaused ? 'PAUSED' : 'RUNNING';
      if (trainBtn) {
        trainBtn.disabled = false;
        trainBtn.title = 'Open Hero Training & Practice Hub';
        trainBtn.classList.remove('opacity-40', 'cursor-not-allowed');
      }
    } else {
      if (wsBar) wsBar.classList.add('hidden');
      if (trainBtn) {
        trainBtn.disabled = false;
        trainBtn.classList.remove('opacity-40', 'cursor-not-allowed');
      }
    }

    if (noticeBar) {
      if (statusNotice) {
        noticeBar.textContent = statusNotice;
        noticeBar.classList.remove('hidden');
      } else {
        noticeBar.classList.add('hidden');
      }
    }
    if (errBar && errTxt) {
      if (authorityMode === 'remote' && workspaceError) {
        errTxt.textContent = workspaceError;
        errBar.classList.remove('hidden');
      } else {
        errBar.classList.add('hidden');
      }
    }

    // Re-render Accelerator Inventory or Picker modal if open
    if (accelInventoryOpen && st) {
      const body = document.getElementById('wgAcceleratorModalBody');
      if (body) body.innerHTML = renderAcceleratorInventoryModalHtml(st, authorityMode === 'remote');
    }
    if (accelPickerState && st) {
      const pBody = document.getElementById('wgAcceleratePickerBody');
      if (pBody) pBody.innerHTML = renderAcceleratePickerModalHtml(st, accelPickerState);
    }
  }

  function syncRemoteWorkspace() {
    if (authorityMode !== 'remote' || !inRemoteWorkspace) {
      _syncTitleEntryDom();
      syncAuthorityHeaderAndModals();
      return;
    }
    _syncTitleEntryDom();
    if (typeof syncWargameUI === 'function') {
      syncWargameUI(remoteDisplayHost);
    }
    if (remoteUiState.activeView === WARGAME_VIEWS.OVERWORLD && typeof renderWargameOverworldCanvas === 'function') {
      renderWargameOverworldCanvas(remoteDisplayHost);
    } else if (typeof renderCityIsoCanvas === 'function') {
      renderCityIsoCanvas(remoteDisplayHost);
    }
    if (remoteUiState.researchHubOpen && typeof renderResearchHubModal === 'function') {
      renderResearchHubModal(remoteDisplayHost);
    }
    if (remoteUiState.trainingHubOpen && typeof renderTrainingHubModal === 'function') {
      renderTrainingHubModal(remoteDisplayHost);
    }
    syncAuthorityHeaderAndModals();
    _scheduleNextMarchBoundarySync();
  }

  function enterRemoteMode(explicitApiBaseUrl) {
    authorityMode = 'remote';
    inRemoteWorkspace = false;
    statusNotice = '';
    workspaceError = '';
    _stopPolling();
    const adapter = _getAdapter(explicitApiBaseUrl);
    _syncTitleEntryDom();
    return adapter.refreshSessionAndCampaigns().then(function() {
      const snap = adapter.getSnapshot();
      const hint = _readTabResumeHint();
      // Only auto-resume workspace on page reload when this exact tab previously entered
      // the same campaign under the SAME authenticated accountId (never on fresh sign-in or account switch!).
      if (
        snap.authenticated &&
        snap.user &&
        hint &&
        hint.accountId === String(snap.user.id) &&
        hint.campaignId &&
        Array.isArray(snap.campaigns) &&
        snap.campaigns.some(function(c) { return c && c.campaignId === hint.campaignId; })
      ) {
        adapter.selectCampaign(hint.campaignId);
        return handleRemoteEnterCampaign();
      }
      _writeTabResumeHint(null, null);
      _syncTitleEntryDom();
      return snap;
    });
  }

  function handleRemoteLogin() {
    if (typeof document === 'undefined') return Promise.resolve({ ok: false });
    const emailEl = document.getElementById('wgRemoteLoginEmail');
    const passEl = document.getElementById('wgRemoteLoginPassword');
    const email = emailEl ? emailEl.value.trim() : '';
    const password = passEl ? passEl.value : '';
    const adapter = _getAdapter();
    _writeTabResumeHint(null, null);
    resetRemoteDevConsoleTargetState();
    return adapter.signIn(email, password).then(function(res) {
      if (res && res.ok) {
        if (passEl) passEl.value = '';
        // AT-F04.2D.2 Owner Decision: ALWAYS show account & campaign confirmation screen
        // after fresh sign-in, even when only one campaign membership exists.
      }
      _syncTitleEntryDom();
      return res;
    });
  }

  function handleRemoteEnterCampaign() {
    if (!remoteAdapter) return Promise.resolve({ ok: false });
    const sel = typeof document !== 'undefined' ? document.getElementById('wgRemoteCampaignSelect') : null;
    const snap = remoteAdapter.getSnapshot();
    const chosenId = (sel && sel.value) || snap.activeCampaignId || (snap.campaigns[0] && snap.campaigns[0].campaignId) || null;
    if (!chosenId) {
      _syncTitleEntryDom();
      return Promise.resolve({ ok: false, reason: 'No campaign available.' });
    }
    remoteAdapter.selectCampaign(chosenId);
    resetRemoteDevConsoleTargetState();
    remoteUiState.selectedPlotIndex = null;
    remoteUiState.openFacilityId = null;
    remoteUiState.researchHubOpen = false;
    remoteUiState.trainingHubOpen = false;
    remoteUiState.moveBuildingSourcePlot = null;
    remoteUiState.pendingDemolishPlot = null;
    inRemoteWorkspace = true;
    statusNotice = '';
    workspaceError = '';
    if (snap.user && snap.user.id) {
      _writeTabResumeHint(snap.user.id, chosenId);
    }
    return _refreshActiveCampaign().then(function() {
      _startPolling();
      syncRemoteWorkspace();
      return { ok: true, campaignId: chosenId };
    });
  }

  function handleRemoteSwitchCampaign() {
    _stopPolling();
    _writeTabResumeHint(null, null);
    resetRemoteDevConsoleTargetState();
    inRemoteWorkspace = false;
    remoteUiState.activeView = WARGAME_VIEWS.CITY;
    remoteUiState.selectedUnitId = null;
    _resetTransientArmyUiState();
    statusNotice = '';
    workspaceError = '';
    accelInventoryOpen = false;
    accelPickerState = null;
    if (remoteAdapter && typeof remoteAdapter.clearActiveCampaign === 'function') {
      remoteAdapter.clearActiveCampaign();
    }
    _syncTitleEntryDom();
    if (remoteAdapter) {
      return remoteAdapter.refreshSessionAndCampaigns().then(function() {
        _syncTitleEntryDom();
      });
    }
    return Promise.resolve();
  }

  function handleRemoteLogout() {
    _stopPolling();
    _writeTabResumeHint(null, null);
    resetRemoteDevConsoleTargetState();
    inRemoteWorkspace = false;
    remoteUiState.activeView = WARGAME_VIEWS.CITY;
    remoteUiState.selectedUnitId = null;
    _resetTransientArmyUiState();
    statusNotice = '';
    workspaceError = '';
    accelInventoryOpen = false;
    accelPickerState = null;
    if (remoteAdapter) {
      return remoteAdapter.signOut().then(function() {
        _syncTitleEntryDom();
      });
    }
    _syncTitleEntryDom();
    return Promise.resolve();
  }

  function handleRemoteSwitchAccount() {
    return handleRemoteLogout().then(function() {
      if (typeof document !== 'undefined') {
        const emailEl = document.getElementById('wgRemoteLoginEmail');
        if (emailEl) {
          emailEl.value = '';
          emailEl.focus();
        }
      }
      return { ok: true };
    });
  }

  function handleExitRemoteToLocal() {
    _stopPolling();
    _writeTabResumeHint(null, null);
    resetRemoteDevConsoleTargetState();
    authorityMode = 'local';
    inRemoteWorkspace = false;
    _resetTransientArmyUiState();
    statusNotice = '';
    workspaceError = '';
    accelInventoryOpen = false;
    accelPickerState = null;
    _syncTitleEntryDom();
    syncAuthorityHeaderAndModals();
    if (typeof window !== 'undefined' && window.location) {
      const targetSearch = '?authority=local';
      if (window.location.search !== targetSearch) {
        window.location.href = window.location.pathname + targetSearch;
      }
    }
  }

  function handleRemoteRetry() {
    if (!remoteAdapter) return Promise.resolve();
    return remoteAdapter.refreshSessionAndCampaigns().then(function() {
      _syncTitleEntryDom();
    });
  }

  function handleRemoteRefresh() {
    if (!remoteAdapter || authorityMode !== 'remote') return Promise.resolve();
    return _refreshActiveCampaign().then(function() {
      statusNotice = 'Synced with authoritative server.';
      syncRemoteWorkspace();
    });
  }

  function selectRemoteCity(cityId) {
    if (!remoteAdapter || !cityId) return Promise.resolve();
    const snap = remoteAdapter.getSnapshot();
    if (!snap.activeCampaignId) return Promise.resolve();
    remoteUiState.selectedPlotIndex = null;
    remoteUiState.openFacilityId = null;
    remoteUiState.moveBuildingSourcePlot = null;
    remoteUiState.pendingDemolishPlot = null;
    _resetTransientArmyUiState();
    return remoteAdapter.loadCityView(snap.activeCampaignId, cityId).then(function() {
      syncRemoteWorkspace();
    });
  }

  function dispatchRemoteCommand(cmdType, scope, payload) {
    if (authorityMode !== 'remote' || !remoteAdapter) {
      return Promise.resolve({ ok: false, code: 'NOT_REMOTE_MODE', reason: 'Not in Online Server Mode.' });
    }
    if (!isRemoteAuthoritativeCommand(cmdType)) {
      workspaceError = 'Action "' + String(cmdType || '') + '" is deferred in Online Authoritative Mode.';
      syncRemoteWorkspace();
      return Promise.resolve({ ok: false, code: 'REMOTE_DEFERRED', reason: workspaceError });
    }
    const snap = remoteAdapter.getSnapshot();
    if (!snap.activeCampaignId) {
      return Promise.resolve({ ok: false, code: 'NO_CAMPAIGN', reason: 'No active online campaign.' });
    }
    const isOverworldCmd = (
      cmdType === COMMAND_TYPES.ORDER_UNIT_MARCH ||
      cmdType === COMMAND_TYPES.STEP_UNIT_ADJACENT ||
      cmdType === COMMAND_TYPES.CANCEL_UNIT_MARCH ||
      cmdType === COMMAND_TYPES.FOUND_CITY ||
      cmdType === COMMAND_TYPES.CANCEL_CITY_ESTABLISHMENT ||
      cmdType === COMMAND_TYPES.RESPAWN_SETTLER ||
      cmdType === COMMAND_TYPES.REDIRECT_ARMY ||
      cmdType === COMMAND_TYPES.RETURN_ARMY_HOME ||
      cmdType === COMMAND_TYPES.SET_ARMY_RETURN_POLICY ||
      cmdType === COMMAND_TYPES.USE_STRATEGIC_ABILITY
    );
    const cityId = isOverworldCmd ? null : ((scope && scope.cityId) || (payload && (payload.homeCityId || payload.cityId)) || snap.activeCityId || null);
    const reqScope = cityId ? { cityId: cityId } : {};
    statusNotice = '';
    workspaceError = '';
    commandInFlightCount += 1;
    return remoteAdapter.dispatchCommand(snap.activeCampaignId, {
      type: cmdType,
      scope: reqScope,
      payload: payload || {}
    }).then(function(res) {
      if (res && res.ok) {
        statusNotice = 'Confirmed by server: ' + String(cmdType).replace(/^CMD_/, '').replace(/_/g, ' ');
        return _refreshActiveCampaign().then(function() {
          commandInFlightCount = Math.max(0, commandInFlightCount - 1);
          syncRemoteWorkspace();
          return res;
        });
      }
      commandInFlightCount = Math.max(0, commandInFlightCount - 1);
      if (_isSessionInvalidError(res)) {
        _handleRemoteSessionLost();
        return res;
      }
      workspaceError = (res && (res.reason || res.code)) || 'Server rejected command.';
      syncRemoteWorkspace();
      return res;
    }).catch(function(err) {
      commandInFlightCount = Math.max(0, commandInFlightCount - 1);
      throw err;
    });
  }

  // -------------------------------------------------------------------------
  // ACC-01 Accelerator Inventory & Contextual Picker (Works in BOTH Local & Remote!)
  // -------------------------------------------------------------------------
  function handleOpenAcceleratorInventory() {
    accelInventoryOpen = true;
    const modal = typeof document !== 'undefined' ? document.getElementById('wgAcceleratorModal') : null;
    if (modal) modal.classList.remove('hidden');
    syncAuthorityHeaderAndModals();
    _scheduleNextMarchBoundarySync();
  }

  function handleCloseAcceleratorInventory() {
    accelInventoryOpen = false;
    const modal = typeof document !== 'undefined' ? document.getElementById('wgAcceleratorModal') : null;
    if (modal) modal.classList.add('hidden');
  }

  function handleOpenAccelPicker(targetType, targetJobId, cityId, targetLabel, remainingMs) {
    accelPickerState = {
      targetType: targetType,
      targetJobId: targetJobId,
      cityId: cityId || null,
      targetLabel: targetLabel || targetJobId,
      remainingMs: Math.max(0, Number(remainingMs || 0)),
      selectedQty: {},
      allowExcess: false,
      errorMsg: ''
    };
    const modal = typeof document !== 'undefined' ? document.getElementById('wgAcceleratePickerModal') : null;
    if (modal) modal.classList.remove('hidden');
    syncAuthorityHeaderAndModals();
    _scheduleNextMarchBoundarySync();
  }

  function handleCloseAccelPicker() {
    accelPickerState = null;
    const modal = typeof document !== 'undefined' ? document.getElementById('wgAcceleratePickerModal') : null;
    if (modal) modal.classList.add('hidden');
  }

  function handleSetAccelQty(itemKey, val) {
    if (!accelPickerState) return;
    accelPickerState.selectedQty[itemKey] = Math.max(0, Math.floor(Number(val || 0)));
    accelPickerState.allowExcess = false;
    accelPickerState.errorMsg = '';
    syncAuthorityHeaderAndModals();
    _scheduleNextMarchBoundarySync();
  }

  function handleAdjustAccelQty(itemKey, delta) {
    if (!accelPickerState) return;
    const cur = Math.floor(Number(accelPickerState.selectedQty[itemKey] || 0));
    accelPickerState.selectedQty[itemKey] = Math.max(0, cur + Number(delta || 0));
    accelPickerState.allowExcess = false;
    accelPickerState.errorMsg = '';
    syncAuthorityHeaderAndModals();
    _scheduleNextMarchBoundarySync();
  }

  function handleToggleAccelAllowExcess(checked) {
    if (!accelPickerState) return;
    accelPickerState.allowExcess = Boolean(checked);
    syncAuthorityHeaderAndModals();
    _scheduleNextMarchBoundarySync();
  }

  function handleApplyAccelerators() {
    if (!accelPickerState) return Promise.resolve({ ok: false });
    const activeHost = getActiveHost();
    const st = activeHost ? activeHost.state : null;
    const stacks = st ? getPlayerAcceleratorStacks(st) : [];
    const items = [];
    for (let i = 0; i < stacks.length; i++) {
      const s = stacks[i];
      const q = Math.floor(Number(accelPickerState.selectedQty[s.itemKey] || 0));
      if (q > 0) {
        items.push({ category: s.category, durationSec: s.durationSec, quantity: q });
      }
    }
    if (items.length === 0) {
      accelPickerState.errorMsg = 'Select at least one accelerator item.';
      syncAuthorityHeaderAndModals();
      return Promise.resolve({ ok: false });
    }
    const payload = {
      targetType: accelPickerState.targetType,
      targetJobId: accelPickerState.targetJobId,
      items: items,
      allowExcess: Boolean(accelPickerState.allowExcess),
      cityId: accelPickerState.cityId || (st && st.world && st.world.activeCityId) || undefined
    };
    const scope = payload.cityId ? { cityId: payload.cityId } : {};

    if (authorityMode === 'remote') {
      return dispatchRemoteCommand(COMMAND_TYPES.USE_ACCELERATOR, scope, payload).then(function(res) {
        if (res && res.ok) {
          const completed = Boolean(res.data && res.data.completedNow);
          statusNotice = completed
            ? 'Applied acceleration — target completed immediately!'
            : 'Applied acceleration successfully.';
          handleCloseAccelPicker();
          syncRemoteWorkspace();
          return res;
        }
        if (res && res.code === 'EXCESS_CONFIRMATION_REQUIRED' && res.data) {
          accelPickerState.remainingMs = Number(res.data.remainingMs || 0);
          accelPickerState.allowExcess = false;
          accelPickerState.errorMsg = 'Remaining time changed on server. Confirm excess warning below to proceed.';
          syncAuthorityHeaderAndModals();
          return res;
        }
        if (accelPickerState) {
          accelPickerState.errorMsg = (res && (res.reason || res.code)) || 'Acceleration rejected.';
          syncAuthorityHeaderAndModals();
        }
        return res;
      });
    }

    // Local Prototype Mode dispatch through shared command router
    const localRes = dispatchLocalCommand({
      type: COMMAND_TYPES.USE_ACCELERATOR,
      scope: scope,
      payload: payload
    });
    if (localRes && localRes.ok) {
      handleCloseAccelPicker();
      if (typeof syncWargameUI === 'function') syncWargameUI(getLocalSimHost());
      syncAuthorityHeaderAndModals();
      return Promise.resolve(localRes);
    }
    if (localRes && localRes.code === 'EXCESS_CONFIRMATION_REQUIRED' && localRes.data) {
      accelPickerState.remainingMs = Number(localRes.data.remainingMs || 0);
      accelPickerState.allowExcess = false;
      accelPickerState.errorMsg = 'Confirm excess time discard below to complete immediately.';
    } else if (accelPickerState) {
      accelPickerState.errorMsg = (localRes && (localRes.reason || localRes.code)) || 'Acceleration rejected.';
    }
    syncAuthorityHeaderAndModals();
    return Promise.resolve(localRes);
  }

  function setRemoteSelectedUnitId(unitId) {
    remoteUiState.selectedUnitId = unitId || null;
    syncRemoteWorkspace();
  }

  return {
    isRemoteMode: isRemoteMode,
    isRemoteWorkspaceActive: isRemoteWorkspaceActive,
    getActiveHost: getActiveHost,
    getRemoteAdapter: getRemoteAdapter,
    getRemoteUiState: getRemoteUiState,
    enterRemoteMode: enterRemoteMode,
    syncRemoteWorkspace: syncRemoteWorkspace,
    syncRemoteDisplayTick: function() {
      if (commandInFlightCount > 0 || pollInFlight) return;
      if (typeof document !== 'undefined' && document.activeElement) {
        const tag = String(document.activeElement.tagName || '').toUpperCase();
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      }
      syncRemoteWorkspace();
    },
    syncAuthorityHeaderAndModals: syncAuthorityHeaderAndModals,
    selectRemoteCity: selectRemoteCity,
    setRemoteSelectedUnitId: setRemoteSelectedUnitId,
    dispatchRemoteCommand: dispatchRemoteCommand,
    loadPracticeSessions: function(campId) { return remoteAdapter ? remoteAdapter.loadPracticeSessions(campId) : Promise.resolve({ ok: false }); },
    dispatchPracticeAction: function(sessionId, actionReq) {
      if (!remoteAdapter) return Promise.resolve({ ok: false });
      const snap = remoteAdapter.getSnapshot();
      return remoteAdapter.dispatchPracticeAction(snap.activeCampaignId, sessionId, actionReq);
    },
    handleRemoteLogin: handleRemoteLogin,
    handleRemoteEnterCampaign: handleRemoteEnterCampaign,
    handleRemoteSwitchCampaign: handleRemoteSwitchCampaign,
    handleRemoteSwitchAccount: handleRemoteSwitchAccount,
    handleRemoteLogout: handleRemoteLogout,
    handleExitRemoteToLocal: handleExitRemoteToLocal,
    handleRemoteRetry: handleRemoteRetry,
    handleRemoteRefresh: handleRemoteRefresh,
    handleOpenAcceleratorInventory: handleOpenAcceleratorInventory,
    handleCloseAcceleratorInventory: handleCloseAcceleratorInventory,
    handleOpenAccelPicker: handleOpenAccelPicker,
    handleCloseAccelPicker: handleCloseAccelPicker,
    handleSetAccelQty: handleSetAccelQty,
    handleAdjustAccelQty: handleAdjustAccelQty,
    handleToggleAccelAllowExcess: handleToggleAccelAllowExcess,
    handleApplyAccelerators: handleApplyAccelerators
  };
}
