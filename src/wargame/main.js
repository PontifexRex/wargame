// Standalone Macro Wargame Entrypoint, App Bootstrap & window.WargameApp Global Bridge

import {
  CAMPAIGN_PHASES,
  WARGAME_VIEWS,
  STREAM_TOPICS,
  COMMAND_TYPES,
  OVERWORLD_VIEWPORT_W,
  OVERWORLD_VIEWPORT_H,
  OVERWORLD_TILE_SIZE,
  BATTLE_OUTCOME_BANNER_DURATION_MS
} from './constants.js';
import { createWargameSimHost } from './engine/simHost.js';
import {
  renderWargameOverworldCanvas,
  setWargameHoverTile,
  getWargameCameraOrigin,
  attachOverworldHexControls,
  centerOverworldOnOffset,
  stepOverworldEdgeScroll,
  clearOverworldEdgeScrollPointer,
  spawnOverworldCasualtyFloaters
} from './ui/overworldView.js';
import { syncWargameUI, updateHeaderFastTick, renderOverworldHoverTooltip } from './ui/wargameUiSync.js';
import { ensureMerchantUiState } from './ui/merchantUi.js';
import { getMerchantConfig } from './data/merchants.js';
import {
  handleOpenResearchHub,
  handleCloseResearchHub,
  handleSelectResearchTree,
  handleBackToResearchOverview,
  handleSelectResearchNode,
  handleOpenTrainingHub,
  handleCloseTrainingHub,
  handleSelectTrainingTree,
  handleBackToTrainingOverview,
  handleSelectTrainingNode,
  handleStartResearchAction,
  handlePauseResearchAction,
  handleResumeResearchAction,
  handleCancelResearchAction,
  handleSelectTrainingHeroAction,
  handleSetTrainingFilterAction,
  handleClearTrainingSourceFilterAction,
  handleArmCancelActiveTrainingAction,
  handleStartHeroTrainingAction,
  handleCancelHeroTrainingAction,
  handleRemovePendingHeroTrainingAction,
  handleReorderHeroTrainingQueueAction,
  handleNavigateToPrerequisiteAction,
  handleReturnFromPrerequisiteAction,
  renderProgressionModals
} from './ui/progressionUi.js';
import { attachCityIsoControls, renderCityIsoCanvas } from './ui/cityIsoCanvas.js';
import { findOverworldPath, isOverworldTilePassable } from './engine/pathfinding.js';
import { executeStrategicAbility } from './engine/strategicAbilities.js';
import { CITY_BUILDINGS_CATALOG } from './data/buildings.js';
import {
  getTroopDefinition,
  getTroopMaxUnlockedLevel,
  computeMaxRecruitableQuantity,
  computeMaxUpgradeableQuantity,
  getCityTroopCountAtLevel,
  getMilitaryTargetById,
  getMilitaryTargetAtHex
} from './data/troops.js';
import { getSelectedOverworldUnit, getPrimaryCity, getOwnedCities } from './engine/state.js';
import { previewBuildingDemolition } from './engine/economicRules.js';
import { evaluateWargameSelfTests } from './test/wargameSelfTest.js';
import { APP_CONTEXTS, createAppContextController } from '../core/appContext.js';
import { DUNGEON_COMMAND_TYPES } from '../core/commandContract.js';
import { createAppCommandRouter } from '../core/appCommandRouter.js';
import { getCanonicalPlayerId } from '../core/canonicalIdentity.js';
import { createFeatureFlagStore } from '../core/featureFlags.js';
import { projectOverworldView, projectCityView, projectOwnedCitiesSummary, projectDungeonView, projectPlayerProgressionSummary } from '../core/stateProjection.js';
import { RENDER_BACKENDS, loadRendererBackend } from '../ui/shared/renderAdapter.js';
import { createDevConsoleController } from '../core/devConsole.js';
import { renderDevConsolePanel, attachDevConsolePanelListeners, setDevConsolePanelRuntime } from './ui/devConsolePanel.js';
import { detectRemoteAuthorityMode } from '../core/remoteClientAdapter.js';
import { isRemoteAuthoritativeCommand } from '../core/remoteDisplayBridge.js';
import { createRemoteWorkspaceController } from './ui/remoteWorkspaceController.js';
import { TILE_SIZE, TILE_STAIRS_UP, TILE_STAIRS_DOWN, TILE_CHEST, TILE_SHRINE, TILE_TRAP_VISIBLE } from '../constants.js';
import { CLASSES } from '../data/classes.js';
import { formatAttributeDisplay, normalizeHeroBonusStats, getClassLevelGrowth } from '../core/heroStats.js';
import { evaluateMonsterKnowledgeReveal } from '../core/knowledge.js';
import { ORE_CATALOG } from '../data/ores.js';
import { getHeroConsumableCount, getHeroUsableCarriedItems, isRangedWeaponItem } from '../data/items.js';
import { gameState, ensureDungeonFloorHydrated, recomputeHeroDerivedStats } from '../engine/state.js';
import { isPracticeSession } from '../engine/practiceHall.js';
import {
  registerActionCallbacks,
  useHealingTonic,
  useRecallScroll,
  useCarriedItem,
  extractToGuild,
  equipItem,
  unequipItem,
  autoEquipBestGear,
  dropItem
} from '../engine/actions.js';
import {
  handlePlayerAction,
  rangedBasicAttack,
  executeClassSkill,
  executeAbility,
  getSkillTargetingInfo,
  getHeroAbilityBarState,
  getHeroQuickAccessBar,
  selectHeroActiveAbility,
  useStairsAtPlayer,
  waitTurn,
  startAutoWalkTo,
  cancelAutoWalk,
  isAutoWalking,
  runCorridor,
  registerCombatFOVCallback
} from '../engine/combat.js';
import {
  getHeroQuickSlots,
  assignQuickSlot,
  clearQuickSlot,
  swapQuickSlots,
  evaluateAbilityReadiness
} from '../core/abilityEngine.js';
import { getAbilityDefinition } from '../data/abilities.js';
import { renderHeroSpellbookHtml, renderSingleAbilityDetailCardHtml } from '../ui/shared/spellbook.js';
import {
  renderDungeonCanvas,
  updateFOV,
  getCameraOrigin,
  setHoverTile,
  setSkillHover,
  setManualTargetingAbility,
  getManualTargetingAbility,
  minimapPixelToGrid,
  spawnFloatingText,
  triggerCombatAnimation,
  triggerHeroLunge
} from '../ui/renderer.js';

export const simHost = createWargameSimHost();
simHost.attachDungeonState(gameState);

const dungeonChronicleEntries = [];
const levelUpNotificationQueue = [];
let levelUpAutoDismissTimer = null;
let dungeonCanvasWired = false;
let dungeonInventoryOpen = false;
let dungeonSpellbookOpen = false;
let dungeonItemPickerOpen = false;
let wargameBootstrapped = false;

export function getLevelUpNotificationQueue() {
  return levelUpNotificationQueue.slice();
}

export function renderLevelUpNotification() {
  if (typeof document === 'undefined') return;
  const el = document.getElementById('wgLevelUpNotification');
  if (!el) return;
  if (levelUpNotificationQueue.length === 0) {
    el.classList.add('hidden');
    el.innerHTML = '';
    return;
  }
  const ev = levelUpNotificationQueue[0];
  const moreBadge = levelUpNotificationQueue.length > 1
    ? '<span class="px-1.5 py-0.5 rounded bg-[#fbbf24]/20 border border-[#fbbf24]/50 text-[10px] font-mono text-[#fde68a]">+' + (levelUpNotificationQueue.length - 1) + ' more</span>'
    : '';
  const noticeKind = ev.kind || 'level_up';
  if (noticeKind !== 'level_up') {
    const borderCol = noticeKind === 'ability_learned'
      ? 'border-[#34d399]'
      : (noticeKind === 'training_milestone' ? 'border-[#c084fc]' : 'border-[#38bdf8]');
    const titleText = noticeKind === 'ability_learned'
      ? '✨ ABILITY LEARNED!'
      : (noticeKind === 'training_milestone' ? '🎯 MASTERY MILESTONE!' : '📚 TRAINING COMPLETE!');
    const titleCol = noticeKind === 'ability_learned'
      ? 'text-[#34d399]'
      : (noticeKind === 'training_milestone' ? 'text-[#c084fc]' : 'text-[#38bdf8]');
    el.innerHTML =
      '<div class="p-3.5 rounded-xl bg-[#111722]/95 border-2 ' + borderCol + ' shadow-2xl backdrop-blur-md space-y-1.5 text-xs">' +
        '<div class="flex items-center justify-between gap-2">' +
          '<div class="flex items-center gap-2">' +
            '<span class="text-sm font-display font-extrabold tracking-wider uppercase ' + titleCol + '">' + titleText + '</span>' +
            moreBadge +
          '</div>' +
          '<button onclick="window.WargameApp.handleDismissLevelUpNotification()" class="px-2 py-0.5 rounded bg-[#1a2232] hover:bg-[#283347] text-[10px] font-mono text-[#cbd5e1] cursor-pointer">✕ Dismiss</button>' +
        '</div>' +
        '<div class="font-bold text-sm text-[#f8fafc]">' + (ev.title || ev.heroName || 'Hero Development') + '</div>' +
        (ev.subtitle ? ('<div class="text-[11px] font-mono text-[#cbd5e1]">' + ev.subtitle + '</div>') : '') +
      '</div>';
    el.classList.remove('hidden');
    return;
  }

  const cls = (ev.classId && CLASSES[ev.classId]) ? CLASSES[ev.classId] : null;
  const classLabel = cls ? cls.name : (ev.classId || 'Hero');
  const ag = ev.autoGrowth || {};
  const growthParts = ['str', 'dex', 'int', 'vit', 'spi']
    .filter(function(k) { return (ag[k] || 0) > 0; })
    .map(function(k) { return '+' + ag[k] + ' ' + k.toUpperCase(); });
  const levelSpan = (ev.levelsGained && ev.levelsGained > 1 && ev.fromLevel)
    ? ('Lv ' + ev.fromLevel + ' → Lv ' + ev.newLevel)
    : ('Level ' + ev.newLevel);
  el.innerHTML =
    '<div class="p-3.5 rounded-xl bg-[#111722]/95 border-2 border-[#fbbf24] shadow-2xl backdrop-blur-md space-y-1.5 text-xs">' +
      '<div class="flex items-center justify-between gap-2">' +
        '<div class="flex items-center gap-2">' +
          '<span class="text-sm font-display font-extrabold tracking-wider uppercase text-[#fbbf24]">✨ LEVEL UP!</span>' +
          moreBadge +
        '</div>' +
        '<button onclick="window.WargameApp.handleDismissLevelUpNotification()" class="px-2 py-0.5 rounded bg-[#1a2232] hover:bg-[#283347] text-[10px] font-mono text-[#cbd5e1] cursor-pointer">✕ Dismiss</button>' +
      '</div>' +
      '<div class="font-bold text-sm text-[#f8fafc]">' + (ev.heroName || 'Hero') + ' <span class="text-xs font-mono text-[#94a3b8]">(' + classLabel + ')</span> • <span class="text-[#34d399]">' + levelSpan + '</span></div>' +
      (growthParts.length > 0 ? ('<div class="text-[11px] font-mono text-[#cbd5e1]"><span class="text-[#94a3b8]">Auto Growth:</span> ' + growthParts.join(' • ') + '</div>') : '') +
      '<div class="flex flex-wrap items-center gap-2 text-[11px] font-mono pt-0.5">' +
        (ev.statPointsGained > 0 ? ('<span class="px-1.5 py-0.5 rounded bg-[#fbbf24]/15 border border-[#fbbf24]/40 text-[#fbbf24] font-bold">+' + ev.statPointsGained + ' Stat Pts (' + (ev.statPointsAvailable || ev.statPointsGained) + ' avail)</span>') : '') +
        (ev.talentPointsGained > 0 ? ('<span class="px-1.5 py-0.5 rounded bg-[#60a5fa]/15 border border-[#60a5fa]/40 text-[#60a5fa] font-bold">+' + ev.talentPointsGained + ' Talent Pt</span>') : '') +
      '</div>' +
    '</div>';
  el.classList.remove('hidden');
}

function drainPendingProgressionNotices() {
  if (!simHost || !simHost.state || !Array.isArray(simHost.state._pendingProgressionNotices)) return;
  while (simHost.state._pendingProgressionNotices.length > 0) {
    const notice = simHost.state._pendingProgressionNotices.shift();
    if (notice) enqueueLevelUpNotification(notice);
  }
}

function scheduleLevelUpAutoDismiss() {
  if (levelUpAutoDismissTimer) {
    clearTimeout(levelUpAutoDismissTimer);
    levelUpAutoDismissTimer = null;
  }
  if (levelUpNotificationQueue.length > 0 && typeof setTimeout === 'function') {
    levelUpAutoDismissTimer = setTimeout(function() {
      dismissLevelUpNotification();
    }, 6500);
  }
}

export function enqueueLevelUpNotification(payload) {
  if (!payload || typeof payload !== 'object') return false;
  levelUpNotificationQueue.push(payload);
  renderLevelUpNotification();
  if (levelUpNotificationQueue.length === 1) {
    scheduleLevelUpAutoDismiss();
  }
  return true;
}

export function dismissLevelUpNotification() {
  if (levelUpAutoDismissTimer) {
    clearTimeout(levelUpAutoDismissTimer);
    levelUpAutoDismissTimer = null;
  }
  if (levelUpNotificationQueue.length > 0) {
    levelUpNotificationQueue.shift();
  }
  renderLevelUpNotification();
  if (levelUpNotificationQueue.length > 0) {
    scheduleLevelUpAutoDismiss();
  }
  return levelUpNotificationQueue.length;
}

function appendUnifiedDungeonLog(msg, tone) {
  dungeonChronicleEntries.unshift({ msg: String(msg || ''), tone: tone || 'info' });
  if (dungeonChronicleEntries.length > 30) dungeonChronicleEntries.pop();
  syncIntegratedDungeonHud();
}

function updateIntegratedDungeonHoverScanner(gx, gy) {
  if (typeof document === 'undefined') return;
  const el = document.getElementById('wgDungeonHoverScanner');
  if (!el || !gameState || !gameState.dungeon || !gameState.hero) return;
  const floor = ensureDungeonFloorHydrated(gameState.dungeon, gameState.dungeon.currentFloor);
  if (!floor || !floor.tiles || gy < 0 || gy >= floor.tiles.length || gx < 0 || gx >= floor.tiles[0].length) {
    el.innerHTML = 'Hover or click any explored tile to Auto-Walk, or use WASD / Arrow keys to move, attack, and mine.';
    return;
  }
  const explored = Boolean(floor.explored && floor.explored[gy] && floor.explored[gy][gx]);
  if (!explored) {
    el.innerHTML = '<span class="text-[#64748b]">Unexplored Shadow (' + gx + ', ' + gy + ')</span>';
    return;
  }
  const mon = (floor.monsters || []).find(function(m) { return !m._dead && m.hp > 0 && m.x === gx && m.y === gy; });
  if (mon) {
    const lore = evaluateMonsterKnowledgeReveal(gameState.hero, mon);
    const loreSuffix = lore && lore.summary ? (' <span class="text-[#c084fc]">[' + lore.summary + ']</span>') : '';
    const telegraphSuffix = mon.telegraph
      ? (' <span class="px-1.5 py-0.5 rounded bg-[#7f1d1d] text-[#fde68a] font-bold">⚠ Winding up ' + (mon.telegraph.name || 'Ability') + '</span>')
      : '';
    const statusText = (mon.statuses && mon.statuses.length > 0)
      ? (' <span class="text-[#60a5fa]">[' + mon.statuses.map(function(s) { return (s.name || s.id) + ' ' + (typeof s.duration === 'number' ? s.duration : (s.turns || 1)) + 't'; }).join(', ') + ']</span>')
      : '';
    el.innerHTML = '<span class="text-[#f87171] font-bold">' + mon.name + '</span> • HP ' + mon.hp + '/' + mon.maxHp + ' • ATK ' + mon.atk + ' • DEF ' + (mon.def || 0) + telegraphSuffix + statusText + loreSuffix + ' — Move adjacent to attack!';
    return;
  }
  const tile = floor.tiles[gy][gx];
  if (ORE_CATALOG[tile]) {
    const ore = ORE_CATALOG[tile];
    el.innerHTML = '<span class="text-[#fbbf24] font-bold">' + ore.name + ' Vein</span> (' + gx + ', ' + gy + ') — Bump adjacent with Pickaxe to mine.';
    return;
  }
  if (tile === TILE_STAIRS_UP) {
    el.innerHTML = '<span class="text-[#38bdf8] font-bold">Ascending Stairs (&lt;)</span> — Stand here and press [E] to ' + (gameState.dungeon.currentFloor === 1 ? 'extract to Overworld!' : 'ascend.');
    return;
  }
  if (tile === TILE_STAIRS_DOWN) {
    el.innerHTML = '<span class="text-[#c084fc] font-bold">Descending Stairs (&gt;)</span> — Stand here and press [E] to descend deeper.';
    return;
  }
  if (tile === TILE_CHEST) {
    el.innerHTML = '<span class="text-[#fbbf24] font-bold">Treasure Chest</span> — Step onto tile to loot.';
    return;
  }
  if (tile === TILE_SHRINE) {
    el.innerHTML = '<span class="text-[#34d399] font-bold">Astral Shrine</span> — Step onto tile to receive a blessing.';
    return;
  }
  if (tile === TILE_TRAP_VISIBLE) {
    el.innerHTML = '<span class="text-[#f87171] font-bold">Runic Trap</span> — Step carefully or disarm.';
    return;
  }
  const obj = (floor.objects || []).find(function(o) { return o && o.x === gx && o.y === gy; });
  if (obj) {
    el.innerHTML = '<span class="text-[#fbbf24] font-bold">' + (obj.name || obj.objectType) + '</span> (' + gx + ', ' + gy + ') — Move into or interact.';
    return;
  }
  el.innerHTML = 'Vault Floor (' + gx + ', ' + gy + ') — Click to Auto-Walk here.';
}

function syncIntegratedDungeonHud() {
  if (typeof document === 'undefined') return;
  const viewEl = document.getElementById('wgDungeonContextView');
  const isDungeon = appContext.getActiveContext() === APP_CONTEXTS.DUNGEON;
  if (viewEl) {
    viewEl.classList.toggle('hidden', !isDungeon);
  }
  if (!isDungeon || !gameState || !gameState.hero) return;

  const h = gameState.hero;
  const cls = CLASSES[h.classId] || { name: h.className || h.classId || 'Unknown', skillName: 'None', skillCost: 0 };
  const dng = gameState.dungeon || {};
  const inPractice = Boolean(isPracticeSession(gameState));
  const practiceBanner = document.getElementById('wgPracticeHallBanner');
  const practiceTrialBtn = document.getElementById('wgBtnPracticeTrialAbility');
  const practiceTrialDetails = document.getElementById('wgPracticeTrialDetails');
  if (inPractice && gameState.practiceSession) {
    const ps = gameState.practiceSession;
    const qualRec = (h.development && h.development.qualifications && h.development.qualifications[ps.courseId]) || null;
    const prog = qualRec ? (qualRec.progress || 0) : (ps.progress || 0);
    const tgt = qualRec ? (qualRec.target || 1) : (ps.target || 1);
    const isQualified = Boolean((qualRec && qualRec.qualified) || ps.qualified || prog >= tgt);
    const trialAbId = ps.abilityId || ps.trialAbilityId || null;
    const trialDef = trialAbId ? getAbilityDefinition(trialAbId) : null;
    const trialReadiness = trialDef ? evaluateAbilityReadiness(h, trialDef, { context: 'tactical_dungeon' }) : null;
    const trialTargeting = Boolean(trialAbId && getManualTargetingAbility() === trialAbId);

    if (practiceBanner) {
      practiceBanner.innerHTML =
        '<div class="flex flex-wrap items-center justify-between gap-2">' +
          '<div class="min-w-0 flex flex-wrap items-center gap-1.5">' +
            '<span class="px-1.5 py-0.5 rounded bg-[#fbbf24] text-[#080b11] font-bold uppercase text-[10px]">GUILD PRACTICE HALL</span>' +
            '<strong class="text-[#fde68a]">' + (ps.courseName || ps.courseId) + '</strong>' +
            ' <span class="px-2 py-0.5 rounded ' + (isQualified ? 'bg-[#34d399]/20 border border-[#34d399] text-[#34d399] font-bold' : 'bg-[#080b11] border border-[#fbbf24]/50 text-[#fbbf24]') + '">' +
              (isQualified ? ('✓ QUALIFIED (' + prog + '/' + tgt + ') — Learned!') : ('Objective: ' + (ps.objectiveLabel || 'Perform trial technique') + ' (' + prog + '/' + tgt + ')')) +
            '</span>' +
            ' <span class="text-[10px] text-[#94a3b8]">0 XP • 0 Loot • Quick Slots [1-4] Unchanged</span>' +
          '</div>' +
          '<div class="flex flex-wrap items-center gap-1.5 shrink-0">' +
            '<button type="button" onclick="window.WargameApp.handleResetPracticeHall()" class="px-2.5 py-1 rounded bg-[#1a2232] hover:bg-[#283347] border border-[#38bdf8]/50 text-[#38bdf8] font-bold uppercase text-[10px] cursor-pointer">↺ Reset Hall</button>' +
            '<button type="button" onclick="window.WargameApp.handleExitPracticeHall()" class="px-2.5 py-1 rounded ' + (isQualified ? 'bg-[#34d399] hover:bg-[#10b981] text-[#080b11]' : 'bg-[#fbbf24] hover:bg-[#f59e0b] text-[#080b11]') + ' font-bold uppercase text-[10px] cursor-pointer">← Exit to Guild</button>' +
          '</div>' +
        '</div>';
      practiceBanner.classList.remove('hidden');
    }

    if (practiceTrialBtn) {
      if (trialDef) {
        const statusTxt = trialTargeting ? 'SELECT TARGET' : (trialReadiness ? trialReadiness.badgeText : 'READY');
        practiceTrialBtn.textContent = (trialDef.icon || '⚔️') + ' Use ' + trialDef.name + ' (' + statusTxt + ')';
        practiceTrialBtn.title = (trialDef.desc || trialDef.name) + ' — ' + (trialReadiness ? trialReadiness.detailText : '');
        practiceTrialBtn.disabled = Boolean(trialReadiness && !trialReadiness.ready);
        practiceTrialBtn.className = 'px-3 py-1.5 rounded font-bold text-xs font-mono transition ' + (
          trialTargeting
            ? 'bg-[#fbbf24] text-[#080b11] ring-2 ring-white cursor-pointer'
            : (trialReadiness && trialReadiness.ready
              ? 'bg-[#38bdf8] hover:bg-[#0ea5e9] text-[#080b11] cursor-pointer shadow'
              : 'bg-[#1a2232] border border-[#334155] text-[#94a3b8] opacity-75 cursor-not-allowed')
        );
        practiceTrialBtn.classList.remove('hidden');
      } else {
        practiceTrialBtn.classList.add('hidden');
      }
    }

    if (practiceTrialDetails) {
      if (trialDef) {
        practiceTrialDetails.innerHTML = renderSingleAbilityDetailCardHtml(h, trialAbId, {
          context: 'tactical_dungeon',
          allowCast: false,
          allowAssign: false,
          showSources: false
        });
        practiceTrialDetails.classList.remove('hidden');
      } else {
        practiceTrialDetails.classList.add('hidden');
        practiceTrialDetails.innerHTML = '';
      }
    }
  } else {
    if (practiceBanner) {
      practiceBanner.classList.add('hidden');
      practiceBanner.innerHTML = '';
    }
    if (practiceTrialBtn) {
      practiceTrialBtn.classList.add('hidden');
      practiceTrialBtn.disabled = false;
    }
    if (practiceTrialDetails) {
      practiceTrialDetails.classList.add('hidden');
      practiceTrialDetails.innerHTML = '';
    }
  }

  const titleEl = document.getElementById('wgDungeonTitleText');
  if (titleEl) titleEl.textContent = inPractice ? 'Guild Practice Hall' : (dng.name || 'The Starfall Vaults');
  const floorEl = document.getElementById('wgDungeonFloorText');
  if (floorEl) floorEl.textContent = inPractice ? 'Supervised Trial' : ('Floor ' + (dng.currentFloor || 1));
  const turnEl = document.getElementById('wgDungeonTurnText');
  if (turnEl) turnEl.textContent = 'Turn ' + (gameState.turn || 0);
  const vitalsEl = document.getElementById('wgDungeonHeroVitalsText');
  if (vitalsEl) {
    vitalsEl.textContent = (h.name || 'Hero') + ' (' + cls.name + ') • Lv ' + (h.level || 1);
  }

  const barsEl = document.getElementById('wgDungeonHeroBars');
  if (barsEl) {
    const hp = Math.max(0, Math.round(h.hp || 0));
    const maxHp = Math.max(1, Math.round(h.maxHp || 1));
    const mp = Math.max(0, Math.round(h.mp || 0));
    const maxMp = Math.max(1, Math.round(h.maxMp || 1));
    const xp = Math.max(0, Math.round(h.xp || 0));
    const maxXp = Math.max(1, Math.round(h.maxXp || 60));
    const hpPct = Math.min(100, Math.round((hp / maxHp) * 100));
    const mpPct = Math.min(100, Math.round((mp / maxMp) * 100));
    const xpPct = Math.min(100, Math.round((xp / maxXp) * 100));
    barsEl.innerHTML =
      '<div><div class="flex justify-between text-[11px]"><span class="text-[#f87171]">HP</span><span>' + hp + '/' + maxHp + '</span></div><div class="h-2 rounded bg-[#080b11] overflow-hidden"><div class="h-full bg-[#ef4444]" style="width:' + hpPct + '%"></div></div></div>' +
      '<div><div class="flex justify-between text-[11px]"><span class="text-[#60a5fa]">MP</span><span>' + mp + '/' + maxMp + '</span></div><div class="h-2 rounded bg-[#080b11] overflow-hidden"><div class="h-full bg-[#3b82f6]" style="width:' + mpPct + '%"></div></div></div>' +
      '<div><div class="flex justify-between text-[11px]"><span class="text-[#fbbf24]">XP</span><span>' + xp + '/' + maxXp + '</span></div><div class="h-2 rounded bg-[#080b11] overflow-hidden"><div class="h-full bg-[#fbbf24]" style="width:' + xpPct + '%"></div></div></div>';
  }

  const statusesEl = document.getElementById('wgDungeonStatuses');
  if (statusesEl) {
    if (Array.isArray(h.statuses) && h.statuses.length > 0) {
      statusesEl.innerHTML = h.statuses.map(function(st) {
        return '<span class="px-1.5 py-0.5 rounded bg-[#1a2232] border border-[#fbbf24]/40 text-[#fbbf24]">' + (st.name || st.id) + ' (' + (st.duration || st.turns || 1) + 't)</span>';
      }).join('');
    } else {
      statusesEl.innerHTML = '';
    }
  }

  const attrsEl = document.getElementById('wgDungeonHeroAttributes');
  if (attrsEl) {
    const sp = h.statPoints || 0;
    const spBanner = sp > 0
      ? '<div class="flex items-center justify-between px-2 py-1 rounded bg-[#fbbf24]/15 border border-[#fbbf24]/50 text-[#fbbf24] font-bold mb-1"><span>✨ Stat Points Available</span><span>' + sp + '</span></div>'
      : '';
    const classGrowth = getClassLevelGrowth(h.classId);
    const statRows = [
      { key: 'str', label: 'STR', raw: h.computedStr || 0, val: formatAttributeDisplay(h.computedStr || 0), color: '#f87171' },
      { key: 'dex', label: 'DEX', raw: h.computedDex || 0, val: formatAttributeDisplay(h.computedDex || 0), color: '#34d399' },
      { key: 'int', label: 'INT', raw: h.computedInt || 0, val: formatAttributeDisplay(h.computedInt || 0), color: '#60a5fa' },
      { key: 'vit', label: 'VIT', raw: h.computedVit || 0, val: formatAttributeDisplay(h.computedVit || 0), color: '#fbbf24' },
      { key: 'spi', label: 'SPI', raw: h.computedSpi || 0, val: formatAttributeDisplay(h.computedSpi || 0), color: '#c084fc' }
    ].map(function(s) {
      const plusBtn = sp > 0
        ? '<button onclick="window.WargameApp.handleDungeonSpendStat(\'' + s.key + '\')" class="px-2 py-0.5 rounded bg-[#fbbf24] hover:bg-[#f59e0b] text-[#080b11] font-bold text-[10px] cursor-pointer">+1</button>'
        : '';
      const gRate = classGrowth[s.key] || 0;
      const tip = s.label + ' — Internal: ' + (Math.round(s.raw * 100) / 100) + ' • Displayed: ' + s.val + ' (+' + gRate + '/lvl auto + bonuses)';
      return '<div title="' + tip + '" class="flex items-center justify-between px-1.5 py-0.5 rounded bg-[#080b11]"><span><span class="text-[#8b949e]">' + s.label + '</span> <strong style="color:' + s.color + '">' + s.val + '</strong></span>' + plusBtn + '</div>';
    }).join('');
    attrsEl.innerHTML = spBanner + '<div class="grid grid-cols-2 gap-1">' + statRows + '</div>';
  }

  // HR-14 Issue E: Populate top-bar Skill button & Skill Card with canonical name, MP cost, range, description & readiness
  const skillInfo = getSkillTargetingInfo(gameState);
  const skillName = (skillInfo && skillInfo.skillName) || cls.skillName || 'Class Skill';
  const skillCost = (skillInfo && typeof skillInfo.effectiveCost === 'number') ? skillInfo.effectiveCost : (cls.skillCost || 0);
  const skillRange = cls.skillRange || 1;
  const skillDesc = cls.skillDesc || 'Active class ability.';
  const skillReady = Boolean(skillInfo && skillInfo.valid);
  const skillStatusText = skillReady
    ? 'Ready'
    : (skillInfo && !skillInfo.canAfford ? 'Low MP' : 'No target in range');

  const skillBtn = document.getElementById('wgBtnDungeonSkill');
  if (skillBtn) {
    skillBtn.textContent = dungeonSpellbookOpen ? '✕ Close [Q] Abilities' : '📖 [Q] Abilities';
    skillBtn.title = 'Toggle Abilities list [Q] (Use Quick Slots [1-4] or Practice Trial button to activate)';
    skillBtn.classList.toggle('opacity-60', false);
  }
  const tonicCount = getHeroConsumableCount(h, 'potions');
  const recallCount = getHeroConsumableCount(h, 'recalls');
  const carriedUsables = getHeroUsableCarriedItems(h, { context: 'tactical_dungeon', inPractice: inPractice });
  let totalUsableItems = 0;
  for (let uiIdx = 0; uiIdx < carriedUsables.length; uiIdx++) {
    totalUsableItems += (carriedUsables[uiIdx].quantity || 0);
  }
  const tonicBtn = document.getElementById('wgBtnDungeonTonic');
  if (tonicBtn) {
    tonicBtn.textContent = dungeonItemPickerOpen
      ? '✕ Close Items [H]'
      : ('🎒 Use Item (' + totalUsableItems + ') [H]');
    tonicBtn.title = 'Open carried usable items picker [H] (Use or assign to Quick Slots [1-4])';
  }
  const itemPickerEl = document.getElementById('wgDungeonUseItemPanel');
  if (itemPickerEl) {
    if (!dungeonItemPickerOpen) {
      itemPickerEl.classList.add('hidden');
      itemPickerEl.innerHTML = '';
    } else {
      const qBarForPicker = getHeroQuickAccessBar(gameState);
      const itemSlotMap = {};
      for (let qi = 0; qi < qBarForPicker.length; qi++) {
        if (qBarForPicker[qi] && qBarForPicker[qi].kind === 'item' && qBarForPicker[qi].itemId) {
          itemSlotMap[qBarForPicker[qi].itemId] = qi;
        }
      }
      const rowsHtml = carriedUsables.length === 0
        ? '<div class="text-[11px] text-[#64748b] py-1">No usable items in carried pack.</div>'
        : carriedUsables.map(function(it) {
          const assignBtns = [0, 1, 2, 3].map(function(si) {
            const isHere = itemSlotMap[it.id] === si;
            return '<button type="button" onclick="window.WargameApp.handleAssignItemQuickSlot(\'tactical_dungeon\',' + si + ',\'' + it.id + '\')" class="px-1.5 py-0.5 rounded text-[9px] font-mono border cursor-pointer ' +
              (isHere ? 'bg-[#34d399]/20 border-[#34d399] text-[#34d399] font-bold' : 'bg-[#1a2232] hover:bg-[#283347] border-[#334155] text-[#cbd5e1]') + '">' +
              (isHere ? ('★S' + (si + 1)) : ('S' + (si + 1))) + '</button>';
          }).join('');
          const statusLbl = it.usableNow
            ? 'Ready'
            : (it.unavailableReason === 'full_health' ? 'Full HP' : (it.unavailableReason === 'disabled_in_practice' ? 'Disabled in Practice' : 'Unavailable'));
          return '<div class="p-2 rounded bg-[#0c121e] border border-[#283347] flex flex-wrap items-center justify-between gap-2">' +
            '<div class="min-w-0 flex-1">' +
              '<div class="flex items-center gap-1.5">' +
                '<span>' + it.icon + '</span>' +
                '<strong class="text-[#e6edf3]">' + it.name + '</strong>' +
                '<span class="px-1.5 py-0.5 rounded bg-[#34d399]/15 border border-[#34d399]/40 text-[#34d399] text-[10px]">×' + it.quantity + '</span>' +
                '<span class="text-[10px] ' + (it.usableNow ? 'text-[#34d399]' : 'text-[#f87171]') + '">' + statusLbl + '</span>' +
              '</div>' +
              '<div class="text-[10px] text-[#94a3b8] mt-0.5">' + it.desc + '</div>' +
              (it.restrictions ? '<div class="text-[9px] text-[#64748b]">' + it.restrictions + '</div>' : '') +
            '</div>' +
            '<div class="flex items-center gap-1 shrink-0">' +
              assignBtns +
              '<button type="button" data-action="use-item-' + it.id + '" onclick="window.WargameApp.handleDungeonUseItem(\'' + it.id + '\')" ' + (!it.usableNow ? 'disabled' : '') + ' class="px-2.5 py-1 rounded text-[10px] font-bold border ' +
                (it.usableNow ? 'bg-[#34d399]/20 hover:bg-[#34d399]/30 border-[#34d399]/60 text-[#34d399] cursor-pointer' : 'bg-[#0f141e] border-[#283347] text-[#64748b] cursor-not-allowed') + '">Use</button>' +
            '</div>' +
          '</div>';
        }).join('');
      itemPickerEl.innerHTML =
        '<div class="flex items-center justify-between border-b border-[#283347] pb-1.5">' +
          '<span class="text-[11px] font-bold uppercase tracking-wider text-[#34d399]">🎒 Carried Usable Items</span>' +
          '<button type="button" data-action="cancel-item-picker" onclick="window.WargameApp.handleToggleDungeonItemPicker(false)" class="px-2 py-0.5 rounded bg-[#1a2232] hover:bg-[#283347] text-[10px] text-[#cbd5e1] cursor-pointer">✕ Cancel [Esc]</button>' +
        '</div>' +
        '<div class="space-y-1.5">' + rowsHtml + '</div>';
      itemPickerEl.classList.remove('hidden');
    }
  }
  const recallBtn = document.getElementById('wgBtnDungeonRecall');
  if (recallBtn) {
    recallBtn.textContent = '📜 Recall (' + recallCount + ') [R]';
    recallBtn.classList.toggle('hidden', inPractice);
  }

  const statsEl = document.getElementById('wgDungeonHeroStatsGrid');
  if (statsEl) {
    const pick = h.equipment && h.equipment.pickaxe ? h.equipment.pickaxe : null;
    const pickText = pick ? ((pick.curDur || 0) + '/' + (pick.maxDur || 30)) : 'None';
    statsEl.innerHTML =
      '<div class="p-1.5 rounded bg-[#080b11]">ATK <strong class="text-[#f87171]">' + (h.atk || 0) + '</strong></div>' +
      '<div class="p-1.5 rounded bg-[#080b11]">DEF <strong class="text-[#38bdf8]">' + (h.def || 0) + '</strong></div>' +
      '<div class="p-1.5 rounded bg-[#080b11]">CRIT <strong class="text-[#fbbf24]">' + (h.crit || 0) + '%</strong></div>' +
      '<div class="p-1.5 rounded bg-[#080b11]">DODGE <strong class="text-[#34d399]">' + (h.dodge || 0) + '%</strong></div>' +
      '<div class="p-1.5 rounded bg-[#080b11] col-span-2">Pickaxe <strong class="text-[#cbd5e1]">' + pickText + '</strong> • Pos (' + h.x + ',' + h.y + ')</div>';
  }

  const summaryEl = document.getElementById('wgDungeonExpeditionSummary');
  if (summaryEl) {
    const eq = h.equipment || {};
    const eqSlots = ['weapon', 'armor', 'helm', 'boots', 'accessory', 'pickaxe'];
    const eqHtml = eqSlots.map(function(sl) {
      const it = eq[sl];
      return '<div class="flex justify-between text-[11px]"><span class="text-[#8b949e] uppercase">' + sl + '</span><span class="text-[#e6edf3] truncate max-w-[140px]">' + (it ? it.name : '—') + '</span></div>';
    }).join('');
    const packList = Array.isArray(h.expeditionPack) && h.expeditionPack.length > 0
      ? h.expeditionPack.map(function(it) { return '<span class="inline-block px-1.5 py-0.5 rounded bg-[#080b11] border border-[#283347] text-[10px]">' + it.name + ' ×' + (it.qty || 1) + '</span>'; }).join(' ')
      : '<span class="text-[#64748b] text-[11px]">No ores/loot yet</span>';
    const gearCount = Array.isArray(h.expeditionGear) ? h.expeditionGear.length : 0;
    const potions = getHeroConsumableCount(h, 'potions');
    const recalls = getHeroConsumableCount(h, 'recalls');
    summaryEl.innerHTML =
      '<div class="space-y-0.5 pb-2 border-b border-[#283347]/70">' + eqHtml + '</div>' +
      '<div class="pt-1 flex justify-between text-[11px]"><span>Tonics: <strong class="text-[#34d399]">' + potions + '</strong></span><span>Recalls: <strong class="text-[#c084fc]">' + recalls + '</strong></span><span>Gear: <strong class="text-[#fbbf24]">' + gearCount + '</strong></span></div>' +
      '<div class="pt-1 flex flex-wrap gap-1">' + packList + '</div>';
  }

  const skillEl = document.getElementById('wgDungeonSkillCard');
  if (skillEl) {
    const quickSlots = getHeroQuickAccessBar(gameState);
    const manualId = getManualTargetingAbility();
    const shieldBanner = (h.absorbShield || 0) > 0
      ? '<div class="px-2 py-1 rounded bg-[#312e81]/40 border border-[#818cf8]/50 text-[10px] font-mono text-[#c7d2fe]">🛡️ Absorb Shield: <strong>' + h.absorbShield + '</strong></div>'
      : '';
    const pendingBanner = h.pendingCast
      ? '<div class="px-2 py-1 rounded bg-[#7c2d12]/40 border border-[#fb923c]/60 text-[10px] font-mono text-[#fed7aa]">⏳ Channeling <strong>' + h.pendingCast.name + '</strong> (' + h.pendingCast.turnsLeft + 't)</div>'
      : '';
    const targetBanner = manualId
      ? '<div class="flex items-center justify-between px-2 py-1 rounded bg-[#1e3a8a]/50 border border-[#fbbf24]/70 text-[10px] font-mono text-[#fef08a]"><span>🎯 Tap/click tile or foe</span><button onclick="window.WargameApp.handleCancelDungeonTargeting()" class="px-1.5 py-0.5 rounded bg-[#0f172a] text-[#e2e8f0] hover:bg-[#1e293b] cursor-pointer">Cancel</button></div>'
      : '';
    const headerBar =
      '<div class="flex items-center justify-between gap-1 pb-1">' +
        '<span class="text-[10px] font-mono uppercase tracking-wider text-[#94a3b8]">Quick Slots [1-4]</span>' +
        '<button type="button" onclick="window.WargameApp.handleToggleDungeonSpellbook()" class="px-2 py-0.5 rounded border text-[10px] font-mono cursor-pointer ' +
          (dungeonSpellbookOpen ? 'bg-[#60a5fa]/20 border-[#60a5fa] text-[#93c5fd] font-bold' : 'bg-[#1a2232] hover:bg-[#283347] border-[#334155] text-[#cbd5e1]') + '">' +
          (dungeonSpellbookOpen ? '✕ Close [Q]' : '📖 [Q] Abilities') +
        '</button>' +
      '</div>';

    let bodyHtml = '';
    if (dungeonSpellbookOpen) {
      bodyHtml = renderHeroSpellbookHtml(h, {
        context: 'tactical_dungeon',
        inPractice: inPractice,
        contextFilter: (simHost.state && simHost.state._spellbookContextFilter) || 'all',
        kindFilter: (simHost.state && simHost.state._spellbookKindFilter) || 'all',
        allowCast: true,
        actionPrefix: 'window.WargameApp'
      });
    } else {
      bodyHtml = '<div class="space-y-1.5">' + quickSlots.map(function(ab) {
        if (ab.empty) {
          return '<button type="button" onclick="window.WargameApp.handleToggleDungeonSpellbook()" class="w-full px-2 py-1.5 rounded border border-dashed border-[#283347] bg-[#080b11] text-left text-[10px] font-mono text-[#64748b] hover:text-[#94a3b8] cursor-pointer">[' + ab.hotkey + '] Empty Slot — Open [Q] Abilities or [H] Use Item to assign</button>';
        }
        if (ab.kind === 'item') {
          const itemQty = typeof ab.quantity === 'number' ? ab.quantity : 0;
          const itemStatus = ab.ready
            ? 'Ready'
            : (ab.unavailableReason === 'depleted'
              ? 'Depleted'
              : (ab.unavailableReason === 'full_health'
                ? 'Full HP'
                : (ab.unavailableReason === 'disabled_in_practice' ? 'Practice N/A' : 'Unavailable')));
          const badgeTone = ab.ready ? 'text-[#34d399]' : 'text-[#f87171]';
          const borderCls = ab.ready
            ? 'border-[#34d399]/50 bg-[#1a2232] hover:bg-[#283347] cursor-pointer'
            : 'border-[#283347] bg-[#0f141e] opacity-65 cursor-not-allowed';
          return '<button type="button" data-quick-slot="' + ab.slotIndex + '" data-slot-kind="item" data-slot-id="' + ab.id + '" title="' + (ab.desc || '') + ' — ' + itemStatus + '" onclick="window.WargameApp.handleDungeonQuickSlot(' + ab.slotIndex + ')" class="w-full px-2 py-1.5 rounded border text-left text-[11px] font-mono transition-colors ' + borderCls + '">' +
            '<div class="flex items-center justify-between gap-1">' +
              '<span class="font-bold ' + (ab.ready ? 'text-[#e6edf3]' : 'text-[#94a3b8]') + ' truncate">[' + ab.hotkey + '] ' + ab.icon + ' ' + ab.name + '</span>' +
              '<span class="text-[10px] ' + (itemQty > 0 ? 'text-[#34d399]' : 'text-[#f87171]') + ' shrink-0">×' + itemQty + '</span>' +
            '</div>' +
            '<div class="flex items-center justify-between text-[9px] text-[#94a3b8] mt-0.5">' +
              '<span class="uppercase">ITEM • CONSUMABLE</span>' +
              '<span class="' + badgeTone + '">' + itemStatus + '</span>' +
            '</div>' +
          '</button>';
        }
        const isTargeting = manualId === ab.id;
        const rd = evaluateAbilityReadiness(h, ab.id, { context: 'tactical_dungeon' });
        const costText = rd.costText || (ab.effectiveMp > 0 ? (ab.effectiveMp + ' MP') : (ab.cooldown > 0 ? (ab.cooldown + 't CD') : 'Free'));
        const badgeTone = rd.ready
          ? 'text-[#34d399]'
          : (rd.reason === 'silenced' ? 'text-[#e879f9]' : (rd.reason === 'requires_ranged_weapon' ? 'text-[#fb923c]' : 'text-[#f87171]'));
        const stateTag = '<span class="' + badgeTone + '">' + rd.badgeText + '</span>';
        const borderCls = isTargeting
          ? 'border-[#fbbf24] bg-[#1e293b]'
          : (rd.ready ? 'border-[#60a5fa]/40 bg-[#1a2232] hover:bg-[#283347] cursor-pointer' : 'border-[#283347] bg-[#0f141e] opacity-60 cursor-not-allowed');
        return '<button type="button" data-quick-slot="' + ab.slotIndex + '" data-slot-kind="ability" data-slot-id="' + ab.id + '" title="' + (ab.desc || '') + ' — ' + rd.detailText + '" onmouseenter="window.WargameApp.handleDungeonAbilityHover(true, \'' + ab.id + '\')" onmouseleave="window.WargameApp.handleDungeonAbilityHover(false)" onclick="window.WargameApp.handleDungeonQuickSlot(' + ab.slotIndex + ')" class="w-full px-2 py-1.5 rounded border text-left text-[11px] font-mono transition-colors ' + borderCls + '">' +
          '<div class="flex items-center justify-between gap-1">' +
            '<span class="font-bold ' + (rd.ready ? 'text-[#e6edf3]' : 'text-[#94a3b8]') + ' truncate">[' + ab.hotkey + '] ' + ab.icon + ' ' + ab.name + '</span>' +
            '<span class="text-[10px] text-[#fbbf24] shrink-0">' + costText + '</span>' +
          '</div>' +
          '<div class="flex items-center justify-between text-[9px] text-[#94a3b8] mt-0.5">' +
            '<span class="uppercase">' + ab.domain + ' • ' + (ab.abilityKind || ab.kind) + (ab.timing === 'delayed' ? ' • 1t windup' : '') + '</span>' +
            stateTag +
          '</div>' +
        '</button>';
      }).join('') + '</div>';
    }

    skillEl.innerHTML = headerBar + shieldBanner + pendingBanner + targetBanner + bodyHtml;
  }

  const logEl = document.getElementById('wgDungeonLog');
  if (logEl) {
    logEl.innerHTML = dungeonChronicleEntries.slice(0, 14).map(function(entry) {
      const col = entry.tone === 'bad' ? 'text-[#f87171]' : (entry.tone === 'good' ? 'text-[#34d399]' : (entry.tone === 'gold' ? 'text-[#fbbf24]' : 'text-[#94a3b8]'));
      return '<div class="' + col + '">• ' + entry.msg + '</div>';
    }).join('');
  }

  syncIntegratedDungeonInventoryModal();
}

function syncIntegratedDungeonInventoryModal() {
  if (typeof document === 'undefined') return;
  const modalEl = document.getElementById('wgDungeonInventoryModal');
  if (!modalEl) return;
  const isDungeon = appContext.getActiveContext() === APP_CONTEXTS.DUNGEON;
  if (!isDungeon || !dungeonInventoryOpen || !gameState || !gameState.hero) {
    modalEl.classList.add('hidden');
    return;
  }
  modalEl.classList.remove('hidden');
  const bodyEl = document.getElementById('wgDungeonInventoryBody');
  if (!bodyEl) return;

  const h = gameState.hero;
  const formatDungeonItemStats = function(it) {
    if (!it) return 'Empty';
    const maxHpVal = typeof it.maxHp === 'number' ? it.maxHp : (it.hp || 0);
    const maxMpVal = typeof it.maxMp === 'number' ? it.maxMp : (it.mp || 0);
    const usedS = Array.isArray(it.sockets) ? it.sockets.length : 0;
    const maxS = typeof it.maxSockets === 'number' ? it.maxSockets : 0;
    return [
      it.atk ? ('ATK +' + it.atk) : '',
      it.magicPower ? ('MAG +' + it.magicPower) : '',
      it.def ? ('DEF +' + it.def) : '',
      maxHpVal ? ('MaxHP +' + maxHpVal) : '',
      maxMpVal ? ('MaxMP +' + maxMpVal) : '',
      it.crit ? ('CRIT +' + it.crit + '%') : '',
      it.dodge ? ('DODGE +' + it.dodge + '%') : '',
      it.ward ? ('WARD +' + it.ward) : '',
      it.spi ? ('SPI +' + it.spi) : '',
      it.str ? ('STR +' + it.str) : '',
      it.dex ? ('DEX +' + it.dex) : '',
      it.int ? ('INT +' + it.int) : '',
      it.vit ? ('VIT +' + it.vit) : '',
      it.maxDur ? ('Dur ' + (it.curDur || 0) + '/' + it.maxDur) : '',
      maxS > 0 ? ('Sockets ' + usedS + '/' + maxS + (usedS > 0 ? (' [' + it.sockets.join(', ') + ']') : '')) : ''
    ].filter(Boolean).join(' • ') || (it.rarity || 'common');
  };
  const eq = h.equipment || {};
  const eqSlots = ['weapon', 'armor', 'helm', 'boots', 'accessory', 'pickaxe'];
  const eqRows = eqSlots.map(function(sl) {
    const it = eq[sl];
    const statLine = formatDungeonItemStats(it);
    const unequipBtn = (it && sl !== 'pickaxe')
      ? '<button onclick="window.WargameApp.handleDungeonUnequipItem(\'' + sl + '\')" class="px-2 py-0.5 rounded bg-[#1a2232] hover:bg-[#283347] border border-[#f87171]/40 text-[#f87171] text-[10px] cursor-pointer">Unequip</button>'
      : '';
    const unsecBadge = (it && it.isSecured === false)
      ? '<span class="ml-1.5 px-1.5 py-0.5 rounded bg-[#f59e0b]/15 border border-[#f59e0b]/40 text-[#fbbf24] text-[9px] font-mono uppercase">Unsecured loot</span>'
      : '';
    return '<div class="flex items-center justify-between gap-2 p-2 rounded bg-[#080b11] border border-[#283347]"><div><span class="uppercase text-[#8b949e] mr-2">' + sl + '</span><strong class="text-[#e6edf3]">' + (it ? it.name : '—') + '</strong>' + unsecBadge + '<div class="text-[10px] text-[#94a3b8]">' + statLine + '</div></div>' + unequipBtn + '</div>';
  }).join('');

  const bagGear = Array.isArray(h.expeditionGear) ? h.expeditionGear : [];
  const bagRows = bagGear.length > 0
    ? bagGear.map(function(it) {
        const statLine = formatDungeonItemStats(it);
        const unsecBadge = (it && it.isSecured === false)
          ? '<span class="ml-1.5 px-1.5 py-0.5 rounded bg-[#f59e0b]/15 border border-[#f59e0b]/40 text-[#fbbf24] text-[9px] font-mono uppercase">Unsecured loot</span>'
          : '';
        return '<div class="flex items-center justify-between gap-2 p-2 rounded bg-[#080b11] border border-[#283347]"><div><span class="uppercase text-[#fbbf24] mr-1.5">[' + (it.slot || 'gear') + ']</span><strong class="text-[#e6edf3]">' + it.name + '</strong>' + unsecBadge + '<div class="text-[10px] text-[#94a3b8]">' + statLine + '</div></div><div class="flex items-center gap-1.5"><button onclick="window.WargameApp.handleDungeonEquipItem(\'' + it.uid + '\')" class="px-2 py-0.5 rounded bg-[#34d399]/20 hover:bg-[#34d399]/30 border border-[#34d399]/50 text-[#34d399] text-[10px] font-bold cursor-pointer">Equip</button><button onclick="window.WargameApp.handleDungeonDropItem(\'' + it.uid + '\')" class="px-2 py-0.5 rounded bg-[#1a2232] hover:bg-[#283347] border border-[#f87171]/40 text-[#f87171] text-[10px] cursor-pointer">Drop</button></div></div>';
      }).join('')
    : '<div class="text-[#64748b]">No unequipped gear in Expedition Bag.</div>';

  const pack = Array.isArray(h.expeditionPack) ? h.expeditionPack : [];
  const packHtml = pack.length > 0
    ? pack.map(function(it) {
        const q = typeof it.qty === 'number' ? it.qty : (typeof it.quantity === 'number' ? it.quantity : 1);
        const unsecTag = it.isSecured === false ? ' <span class="text-[#fbbf24]">(Unsecured)</span>' : '';
        return '<span class="px-2 py-1 rounded bg-[#080b11] border border-[#283347] text-[#34d399]">' + it.name + ' ×' + q + unsecTag + '</span>';
      }).join('')
    : '<span class="text-[#64748b]">No ores, gems, or consumables carried yet.</span>';

  const vitalsStrip =
    '<div class="p-2.5 rounded-lg bg-[#080b11] border border-[#34d399]/40 flex flex-wrap items-center justify-between gap-2 text-xs font-mono">' +
      '<span class="font-bold text-[#fbbf24]">' + h.name + ' (Lv ' + (h.level || 1) + ')</span>' +
      '<div class="flex flex-wrap items-center gap-3">' +
        '<span>HP <strong class="text-[#34d399]">' + (h.hp || 0) + '/' + (h.maxHp || 0) + '</strong></span>' +
        '<span>MP <strong class="text-[#60a5fa]">' + (h.mp || 0) + '/' + (h.maxMp || 0) + '</strong></span>' +
        '<span>ATK <strong class="text-[#fb923c]">' + (h.atk || 0) + '</strong></span>' +
        '<span>MAG <strong class="text-[#c084fc]">' + (h.magicPower || 0) + '</strong></span>' +
        '<span>DEF <strong class="text-[#38bdf8]">' + (h.def || 0) + '</strong></span>' +
        ((h.ward || 0) > 0 ? ('<span>WARD <strong class="text-[#fde68a]">' + h.ward + '</strong></span>') : '') +
      '</div>' +
    '</div>';

  bodyEl.innerHTML =
    vitalsStrip +
    '<div><div class="text-[11px] font-bold uppercase text-[#fbbf24] mb-1.5">Equipped Loadout (6 Slots)</div><div class="grid grid-cols-1 md:grid-cols-2 gap-1.5">' + eqRows + '</div></div>' +
    '<div><div class="text-[11px] font-bold uppercase text-[#38bdf8] mb-1.5">Expedition Gear Bag (' + bagGear.length + ')</div><div class="space-y-1.5">' + bagRows + '</div></div>' +
    '<div><div class="text-[11px] font-bold uppercase text-[#34d399] mb-1.5">Expedition Pack (Ores, Gems &amp; Relics)</div><div class="flex flex-wrap gap-1.5">' + packHtml + '</div></div>';
}

export function handleDungeonTileClick(gx, gy) {
  if (appContext.getActiveContext() !== APP_CONTEXTS.DUNGEON || !gameState || !gameState.hero || !gameState.dungeon) {
    return { ok: false, reason: 'invalid_context' };
  }
  const floor = ensureDungeonFloorHydrated(gameState.dungeon, gameState.dungeon.currentFloor);
  if (!floor) return { ok: false, reason: 'no_floor' };

  const manualAbId = getManualTargetingAbility();
  if (manualAbId) {
    return appCommandRouter.dispatchAsPlayer({
      type: DUNGEON_COMMAND_TYPES.USE_ABILITY,
      payload: { abilityId: manualAbId, targetX: gx, targetY: gy }
    });
  }

  const dx = gx - gameState.hero.x;
  const dy = gy - gameState.hero.y;
  const cheb = Math.max(Math.abs(dx), Math.abs(dy));
  const clickedMon = (floor.monsters || []).find(function(m) {
    return m && !m._dead && m.hp > 0 && m.x === gx && m.y === gy;
  });
  if (clickedMon && (cheb > 1 || (Math.abs(dx) === 1 && Math.abs(dy) === 1)) && isRangedWeaponItem(gameState.hero.equipment && gameState.hero.equipment.weapon)) {
    const shotOut = appCommandRouter.dispatchAsPlayer({
      type: DUNGEON_COMMAND_TYPES.RANGED_ATTACK,
      payload: { targetX: gx, targetY: gy }
    });
    if (shotOut && shotOut.ok) return shotOut;
  }

  // Adjacent legal tile: issue one normal single-step move/attack/mine EVEN when monsters are nearby
  if (Math.abs(dx) + Math.abs(dy) === 1) {
    return handleDungeonMove(dx, dy);
  }

  if (dx === 0 && dy === 0) {
    return { ok: false, reason: 'same_tile' };
  }

  // Distant tile: safe auto-walk with explicit user-visible feedback when halted by nearby hostiles
  const awRes = startAutoWalkTo(gx, gy);
  if (awRes && !awRes.ok && typeof document !== 'undefined') {
    const scannerEl = document.getElementById('wgDungeonHoverScanner');
    if (scannerEl) {
      if (awRes.reason === 'hostile_in_sight') {
        scannerEl.innerHTML = '<span class="text-[#fbbf24] font-bold">⚔ Auto-walk paused (hostile in sight):</span> Click an adjacent tile or use WASD/Arrow keys to step tactically.';
      } else if (awRes.reason === 'no_path' || awRes.reason === 'unexplored') {
        scannerEl.innerHTML = '<span class="text-[#94a3b8]">No safe explored path to (' + gx + ', ' + gy + ').</span>';
      }
    }
  }
  return awRes || { ok: false, reason: 'auto_walk_failed' };
}

function wireIntegratedDungeonCallbacksOnce() {
  registerCombatFOVCallback(updateFOV);
  registerActionCallbacks({
    log: appendUnifiedDungeonLog,
    updateUI: syncIntegratedDungeonHud,
    floatingText: spawnFloatingText,
    outcomeModal: function(title, desc) {
      appendUnifiedDungeonLog(title + ': ' + desc, 'good');
    },
    updateFOV: updateFOV,
    combatAnim: triggerCombatAnimation,
    heroLunge: triggerHeroLunge,
    onDungeonReturn: function(returnPayload) {
      appContext.exitDungeon(returnPayload);
    },
    onExitPracticeHall: function() {
      handleExitPracticeHall();
    },
    onLevelUp: function(levelUpPayload) {
      enqueueLevelUpNotification(levelUpPayload);
    }
  });

  if (!dungeonCanvasWired && typeof document !== 'undefined') {
    dungeonCanvasWired = true;
    const dCanvas = document.getElementById('dungeonCanvas');
    if (dCanvas) {
      dCanvas.addEventListener('mousemove', function(e) {
        if (appContext.getActiveContext() !== APP_CONTEXTS.DUNGEON || !gameState || !gameState.hero || !gameState.dungeon) return;
        const floor = ensureDungeonFloorHydrated(gameState.dungeon, gameState.dungeon.currentFloor);
        if (!floor) return;
        const rect = dCanvas.getBoundingClientRect();
        const scaleX = dCanvas.width / (rect.width || dCanvas.width);
        const scaleY = dCanvas.height / (rect.height || dCanvas.height);
        const cam = getCameraOrigin(floor, gameState.hero.x, gameState.hero.y);
        const gx = cam.camX + Math.floor(((e.clientX - rect.left) * scaleX) / TILE_SIZE);
        const gy = cam.camY + Math.floor(((e.clientY - rect.top) * scaleY) / TILE_SIZE);
        setHoverTile({ x: gx, y: gy });
        updateIntegratedDungeonHoverScanner(gx, gy);
      });
      dCanvas.addEventListener('mouseleave', function() {
        setHoverTile(null);
      });
      dCanvas.addEventListener('click', function(e) {
        if (appContext.getActiveContext() !== APP_CONTEXTS.DUNGEON || !gameState || !gameState.hero || !gameState.dungeon) return;
        const floor = ensureDungeonFloorHydrated(gameState.dungeon, gameState.dungeon.currentFloor);
        if (!floor) return;
        const rect = dCanvas.getBoundingClientRect();
        const scaleX = dCanvas.width / (rect.width || dCanvas.width);
        const scaleY = dCanvas.height / (rect.height || dCanvas.height);
        const cam = getCameraOrigin(floor, gameState.hero.x, gameState.hero.y);
        const gx = cam.camX + Math.floor(((e.clientX - rect.left) * scaleX) / TILE_SIZE);
        const gy = cam.camY + Math.floor(((e.clientY - rect.top) * scaleY) / TILE_SIZE);
        handleDungeonTileClick(gx, gy);
      });
    }

    const mmCanvas = document.getElementById('minimapCanvas');
    if (mmCanvas) {
      mmCanvas.addEventListener('click', function(e) {
        if (appContext.getActiveContext() !== APP_CONTEXTS.DUNGEON || !gameState || !gameState.dungeon) return;
        const floor = ensureDungeonFloorHydrated(gameState.dungeon, gameState.dungeon.currentFloor);
        if (!floor) return;
        const pt = minimapPixelToGrid(mmCanvas, e.clientX, e.clientY, floor);
        if (pt) {
          startAutoWalkTo(pt.x, pt.y);
        }
      });
    }
  }
}

export const appContext = createAppContextController({
  simHost: simHost,
  dungeonState: gameState,
  onEnsureDungeonInitialized: wireIntegratedDungeonCallbacksOnce,
  onContextChanged: function(ctx) {
    setManualTargetingAbility(null);
    setSkillHover(false);
    dungeonSpellbookOpen = false;
    dungeonItemPickerOpen = false;
    if (ctx === APP_CONTEXTS.DUNGEON) {
      dungeonInventoryOpen = false;
      updateFOV();
      syncIntegratedDungeonHud();
    } else {
      dungeonInventoryOpen = false;
      cancelAutoWalk();
      syncIntegratedDungeonHud();
      syncWargameUI(simHost);
    }
    if (typeof renderDevConsoleDrawer === 'function') {
      renderDevConsoleDrawer();
    }
    syncExperimentalRendererView();
  }
});

const featureFlags = createFeatureFlagStore({ remoteHost: false });

// ---------------------------------------------------------------------------
// AT-F03 Experimental Renderer Seam Controller (Default: Canvas 2D)
// Strictly consumes read-only projections; never mutates sim state directly.
// ---------------------------------------------------------------------------
let activeRendererBackend = RENDER_BACKENDS.CANVAS_2D;
let threeRendererController = null;
let lastRendererFallbackReason = null;
let lastRendererBenchmarkReport = null;
let dungeonActionCueSeq = 0;
let rendererModeRequestSeq = 0;
let lastDungeonRendererSyncKey = '';
let expandedViewportEnabled = false;
let benchmarkUiRunning = false;

function recordDungeonActionCue(kind, targetX, targetY, abilityId) {
  if (!gameState) return;
  gameState._lastActionCue = {
    seq: ++dungeonActionCueSeq,
    kind: kind || 'idle',
    targetX: typeof targetX === 'number' ? targetX : null,
    targetY: typeof targetY === 'number' ? targetY : null,
    abilityId: abilityId || null
  };
}

function updateExperimentalRendererBarUI() {
  if (typeof document === 'undefined') return;
  const bar = document.getElementById('wgExpRendererBar');
  const seamOn = featureFlags.isEnabled('experimental_renderer_seam');
  if (bar) {
    bar.classList.toggle('hidden', !seamOn);
  }
  if (!seamOn) return;
  const btns = [
    { id: 'wgBtnRendererCanvas2D', mode: RENDER_BACKENDS.CANVAS_2D },
    { id: 'wgBtnRendererThree25D', mode: RENDER_BACKENDS.THREE_25D_SPRITE },
    { id: 'wgBtnRendererThree3D', mode: RENDER_BACKENDS.THREE_3D }
  ];
  for (let i = 0; i < btns.length; i++) {
    const el = document.getElementById(btns[i].id);
    if (!el) continue;
    const isAct = activeRendererBackend === btns[i].mode;
    el.className = isAct
      ? 'px-2 py-0.5 rounded bg-[#fbbf24] text-[#080b11] font-bold cursor-pointer'
      : 'px-2 py-0.5 rounded bg-[#1a2232] hover:bg-[#283347] text-[#e6edf3] cursor-pointer';
  }
  const stEl = document.getElementById('wgExpRendererStatus');
  if (stEl) {
    if (lastRendererFallbackReason) {
      stEl.textContent = 'Fallback: ' + lastRendererFallbackReason;
      stEl.className = 'text-[10px] text-[#f87171]';
    } else {
      stEl.textContent = 'Active: ' + activeRendererBackend;
      stEl.className = 'text-[10px] text-[#34d399]';
    }
  }
}

function restoreCanvas2DVisibility() {
  if (typeof document === 'undefined') return;
  const pairs = [
    ['wgCityIsoCanvas', 'wgCity3dMount'],
    ['dungeonCanvas', 'wgDungeon3dMount'],
    ['wgOverworldCanvas', 'wgOverworld3dMount']
  ];
  for (let i = 0; i < pairs.length; i++) {
    const c2d = document.getElementById(pairs[i][0]);
    const c3d = document.getElementById(pairs[i][1]);
    if (c2d) c2d.classList.remove('hidden');
    if (c3d) {
      c3d.classList.add('hidden');
      c3d.innerHTML = '';
    }
  }
}

function fallbackToCanvas2D(reason) {
  lastRendererFallbackReason = reason || 'Falling back to Canvas 2D.';
  activeRendererBackend = RENDER_BACKENDS.CANVAS_2D;
  if (threeRendererController) {
    try { threeRendererController.unmountActive(); } catch (_) {}
  }
  restoreCanvas2DVisibility();
  updateExperimentalRendererBarUI();
}

function syncExperimentalRendererView() {
  updateExperimentalRendererBarUI();
  if (typeof document === 'undefined') return;
  const seamOn = featureFlags.isEnabled('experimental_renderer_seam');
  if (!seamOn || activeRendererBackend === RENDER_BACKENDS.CANVAS_2D || !threeRendererController) {
    if (threeRendererController) {
      try { threeRendererController.unmountActive(); } catch (_) {}
    }
    restoreCanvas2DVisibility();
    return;
  }

  const ctx = appCommandRouter.buildPlayerContext();
  try {
    if (appContext.getActiveContext() === APP_CONTEXTS.DUNGEON) {
      const c2d = document.getElementById('dungeonCanvas');
      const mountEl = document.getElementById('wgDungeon3dMount');
      if (!mountEl) return;
      threeRendererController.mountView('dungeon', mountEl, activeRendererBackend, {
        onTileClick: function(gx, gy) {
          handleDungeonTileClick(gx, gy);
        }
      });
      if (c2d) c2d.classList.add('hidden');
      threeRendererController.syncSnapshot('dungeon', projectDungeonView(gameState, appContext, ctx));
      return;
    }

    if (!simHost.state.world || simHost.state.campaignPhase === CAMPAIGN_PHASES.TITLE) {
      threeRendererController.unmountActive();
      restoreCanvas2DVisibility();
      return;
    }

    if (simHost.state.activeView === WARGAME_VIEWS.CITY) {
      const c2d = document.getElementById('wgCityIsoCanvas');
      const mountEl = document.getElementById('wgCity3dMount');
      if (!mountEl) return;
      threeRendererController.mountView('city', mountEl, activeRendererBackend, {
        onSelectPlot: function(plotIndex) {
          handleSelectCityPlot(plotIndex);
        },
        onMovePlot: function(fromIdx, toIdx) {
          delete simHost.state._moveSourcePlotIndex;
          handleMoveBuilding(fromIdx, toIdx);
        }
      });
      if (c2d) c2d.classList.add('hidden');
      const selCity3d = getPrimaryCity(simHost.state);
      threeRendererController.syncSnapshot('city', projectCityView(simHost.state, selCity3d ? selCity3d.id : null, ctx));
    } else if (simHost.state.activeView === WARGAME_VIEWS.OVERWORLD) {
      const c2d = document.getElementById('wgOverworldCanvas');
      const mountEl = document.getElementById('wgOverworld3dMount');
      if (!mountEl) return;
      threeRendererController.mountView('overworld', mountEl, activeRendererBackend, {
        onTileClick: function(gx, gy) {
          const sel = getSelectedOverworldUnit(simHost.state);
          if (sel) {
            appCommandRouter.dispatchAsPlayer({
              type: COMMAND_TYPES.ORDER_UNIT_MARCH,
              payload: { unitId: sel.id, targetX: gx, targetY: gy }
            });
            simHost.state._dirty = true;
            syncWargameUI(simHost);
          }
        }
      });
      if (c2d) c2d.classList.add('hidden');
      threeRendererController.syncSnapshot('overworld', projectOverworldView(simHost.state, ctx));
    } else {
      threeRendererController.unmountActive();
      restoreCanvas2DVisibility();
    }
  } catch (err) {
    fallbackToCanvas2D('WebGL mount error (' + (err && err.message ? err.message : 'unknown') + '); falling back to Canvas 2D.');
  }
}

export function handleSetExperimentalRendererSeam(enabled) {
  rendererModeRequestSeq++;
  const res = featureFlags.setHostFlag('experimental_renderer_seam', Boolean(enabled), appCommandRouter.buildDevOperatorContext());
  if (!enabled) {
    if (expandedViewportEnabled) {
      handleToggleExpandedViewport(false);
    }
    activeRendererBackend = RENDER_BACKENDS.CANVAS_2D;
    lastRendererFallbackReason = null;
    lastDungeonRendererSyncKey = '';
    if (threeRendererController) {
      try { threeRendererController.dispose(); } catch (_) {}
      threeRendererController = null;
    }
    restoreCanvas2DVisibility();
  }
  syncExperimentalRendererView();
  return res;
}

export function handleSetExperimentalRendererMode(backendId) {
  const reqSeq = ++rendererModeRequestSeq;
  const requested = backendId || RENDER_BACKENDS.CANVAS_2D;
  if (requested === RENDER_BACKENDS.CANVAS_2D) {
    activeRendererBackend = RENDER_BACKENDS.CANVAS_2D;
    lastRendererFallbackReason = null;
    lastDungeonRendererSyncKey = '';
    if (threeRendererController) {
      try { threeRendererController.unmountActive(); } catch (_) {}
    }
    restoreCanvas2DVisibility();
    updateExperimentalRendererBarUI();
    return Promise.resolve({ ok: true, backend: RENDER_BACKENDS.CANVAS_2D, fallbackReason: null });
  }

  return loadRendererBackend(requested, {
    experimentalEnabled: featureFlags.isEnabled('experimental_renderer_seam')
  }).then(function(res) {
    if (reqSeq !== rendererModeRequestSeq || !featureFlags.isEnabled('experimental_renderer_seam')) {
      return { ok: false, backend: activeRendererBackend, fallbackReason: 'Superseded renderer mode request.' };
    }
    if (!res || !res.ok || !res.module || typeof res.module.createThreeRendererController !== 'function') {
      fallbackToCanvas2D((res && res.fallbackReason) || 'Experimental renderer unavailable; using Canvas 2D.');
      return { ok: false, backend: RENDER_BACKENDS.CANVAS_2D, fallbackReason: lastRendererFallbackReason };
    }
    if (!threeRendererController) {
      threeRendererController = res.module.createThreeRendererController({
        onFallback: function(reason) {
          fallbackToCanvas2D(reason);
        }
      });
    }
    activeRendererBackend = requested;
    lastRendererFallbackReason = null;
    lastDungeonRendererSyncKey = '';
    syncExperimentalRendererView();
    return { ok: true, backend: activeRendererBackend, fallbackReason: null };
  });
}

export function getExperimentalRendererStatus() {
  return {
    seamEnabled: featureFlags.isEnabled('experimental_renderer_seam'),
    activeBackend: activeRendererBackend,
    expandedViewport: expandedViewportEnabled,
    fallbackReason: lastRendererFallbackReason,
    diagnostics: threeRendererController ? threeRendererController.getDiagnostics() : null,
    lastBenchmarkReport: lastRendererBenchmarkReport
  };
}

export function handleToggleExpandedViewport(forceVal) {
  const next = typeof forceVal === 'boolean' ? forceVal : !expandedViewportEnabled;
  expandedViewportEnabled = next;
  if (typeof document !== 'undefined' && document.body) {
    document.body.classList.toggle('wg-exp-viewport', expandedViewportEnabled);
    const btn = document.getElementById('wgBtnRendererExpandView');
    if (btn) {
      btn.textContent = expandedViewportEnabled ? '⊡ Normal View' : '⛶ Expand View';
    }
  }
  if (threeRendererController && typeof threeRendererController.resizeActive === 'function') {
    threeRendererController.resizeActive();
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(function() {
        if (threeRendererController && typeof threeRendererController.resizeActive === 'function') {
          threeRendererController.resizeActive();
        }
      });
    }
  }
  return { ok: true, expandedViewport: expandedViewportEnabled };
}

function triggerFileDownload(filename, content, mimeType) {
  if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') return false;
  const blob = new Blob([content], { type: mimeType || 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
  return true;
}

export function handleDownloadBenchmarkJson() {
  if (!lastRendererBenchmarkReport || !lastRendererBenchmarkReport.json) return false;
  return triggerFileDownload(
    'aethelgard-at-f03-benchmark.json',
    JSON.stringify(lastRendererBenchmarkReport.json, null, 2),
    'application/json;charset=utf-8'
  );
}

export function handleDownloadBenchmarkMarkdown() {
  if (!lastRendererBenchmarkReport || !lastRendererBenchmarkReport.markdown) return false;
  return triggerFileDownload(
    'aethelgard-at-f03-benchmark.md',
    lastRendererBenchmarkReport.markdown + '\n',
    'text/markdown;charset=utf-8'
  );
}

export function handleCloseBenchmarkModal() {
  if (typeof document === 'undefined') return;
  const modal = document.getElementById('wgBenchmarkModal');
  if (modal) modal.classList.add('hidden');
}

function renderBenchmarkModalState(stateText, report) {
  if (typeof document === 'undefined') return;
  const modal = document.getElementById('wgBenchmarkModal');
  const sub = document.getElementById('wgBenchmarkSubtitle');
  const body = document.getElementById('wgBenchmarkBody');
  const btnJson = document.getElementById('wgBtnDownloadBenchJson');
  const btnMd = document.getElementById('wgBtnDownloadBenchMd');
  if (modal) modal.classList.remove('hidden');
  if (sub) sub.textContent = stateText || '';

  const hasReport = Boolean(report && report.json && Array.isArray(report.json.stressResults));
  if (btnJson) btnJson.disabled = !hasReport;
  if (btnMd) btnMd.disabled = !hasReport;

  if (!body) return;
  if (!hasReport) {
    body.innerHTML = '<div class="p-3 rounded bg-[#111722] border border-[#283347] text-[#38bdf8]">' + String(stateText || 'Running...') + '</div>';
    return;
  }

  const env = report.json.environment || {};
  const rows = report.json.stressResults || [];
  const rowsHtml = rows.map(function(r) {
    return '<tr class="border-b border-[#1e293b]">' +
      '<td class="py-1 pr-2">' + r.workload + '</td>' +
      '<td class="py-1 pr-2">' + r.viewportLabel + ' (' + r.backingWidth + 'x' + r.backingHeight + ')</td>' +
      '<td class="py-1 pr-2 text-right">' + r.objectCount + '</td>' +
      '<td class="py-1 pr-2 text-[#fbbf24]">' + r.backend + '</td>' +
      '<td class="py-1 pr-2 text-right">' + r.medianRafMs + ' / ' + r.p95RafMs + '</td>' +
      '<td class="py-1 pr-2 text-right text-[#34d399]">' + r.observedFps + '</td>' +
      '<td class="py-1 pr-2 text-right">' + r.medianCpuSubmitMs + ' / ' + r.p95CpuSubmitMs + '</td>' +
      '<td class="py-1 text-right">' + r.drawCalls + ' / ' + r.triangles + '</td>' +
    '</tr>';
  }).join('');

  body.innerHTML =
    '<div class="p-2.5 rounded bg-[#111722] border border-[#283347] space-y-1">' +
      '<div><strong>GPU:</strong> ' + (env.gpuRenderer || 'unknown') + '</div>' +
      '<div class="' + (env.isSoftwareRenderer ? 'text-[#fbbf24]' : 'text-[#34d399]') + '">' + (env.hardwareDisclaimer || '') + '</div>' +
      '<div class="text-[10px] text-[#94a3b8]">Observed FPS = real requestAnimationFrame cadence (vsync-limited). CPU submit reported separately.</div>' +
    '</div>' +
    '<div class="overflow-x-auto"><table class="w-full text-left text-[11px]">' +
      '<thead><tr class="border-b border-[#334155] text-[#94a3b8]">' +
        '<th class="py-1 pr-2">Workload</th><th class="py-1 pr-2">Viewport (Backing)</th><th class="py-1 pr-2 text-right">Objs</th>' +
        '<th class="py-1 pr-2">Backend</th><th class="py-1 pr-2 text-right">RAF Med/p95</th><th class="py-1 pr-2 text-right">Obs FPS</th>' +
        '<th class="py-1 pr-2 text-right">CPU Med/p95</th><th class="py-1 text-right">Calls / Tris</th>' +
      '</tr></thead><tbody>' + rowsHtml + '</tbody></table></div>';
}

export function runExperimentalRendererBenchmark(opts) {
  if (!featureFlags.isEnabled('experimental_renderer_seam')) {
    return Promise.resolve({ ok: false, reason: 'experimental_renderer_seam is disabled.' });
  }
  if (benchmarkUiRunning) {
    return Promise.resolve({ ok: false, reason: 'Benchmark already running.' });
  }
  benchmarkUiRunning = true;
  const savedBackend = activeRendererBackend;
  const savedExpanded = expandedViewportEnabled;
  const benchOpts = Object.assign({}, opts || {});

  const ensureCtrl = threeRendererController
    ? Promise.resolve({ ok: true })
    : loadRendererBackend(RENDER_BACKENDS.THREE_3D, { experimentalEnabled: true }).then(function(res) {
      if (!res || !res.ok || !res.module) {
        return { ok: false, reason: (res && res.fallbackReason) || 'Three.js backend unavailable.' };
      }
      threeRendererController = res.module.createThreeRendererController({
        onFallback: function(reason) { fallbackToCanvas2D(reason); }
      });
      return { ok: true };
    });

  function restoreAfterBenchmark() {
    benchmarkUiRunning = false;
    if (expandedViewportEnabled !== savedExpanded) {
      handleToggleExpandedViewport(savedExpanded);
    }
    activeRendererBackend = savedBackend;
    syncExperimentalRendererView();
  }

  return ensureCtrl.then(function(initRes) {
    if (!initRes || !initRes.ok || !threeRendererController) {
      restoreAfterBenchmark();
      return { ok: false, reason: (initRes && initRes.reason) || 'Unable to initialize benchmark controller.' };
    }
    return threeRendererController.runBenchmark(benchOpts).then(function(report) {
      if (report && report.ok) {
        lastRendererBenchmarkReport = report;
      }
      restoreAfterBenchmark();
      return report;
    });
  }).catch(function(err) {
    restoreAfterBenchmark();
    return { ok: false, reason: err && err.message ? err.message : 'benchmark_error' };
  });
}

export function handleRunRendererBenchmarkClick() {
  if (benchmarkUiRunning) return Promise.resolve({ ok: false, reason: 'already_running' });
  const stEl = document.getElementById('wgExpRendererStatus');
  if (stEl) stEl.textContent = 'Running benchmark...';
  renderBenchmarkModalState('Running matched Small + Expanded RAF benchmarks...', null);
  return runExperimentalRendererBenchmark({
    counts: [25, 100, 500],
    warmupFrames: 4,
    frames: 18,
    onProgress: function(stage, pct) {
      const msg = 'Benchmarking ' + stage + ' (' + pct + '%)...';
      if (stEl) stEl.textContent = msg;
      renderBenchmarkModalState(msg, null);
    }
  }).then(function(res) {
    if (res && res.ok) {
      const env = res.json && res.json.environment ? res.json.environment : {};
      if (stEl) {
        stEl.textContent = 'Bench done (' + (env.isSoftwareRenderer ? 'Software GL' : 'GPU') + ')';
        stEl.className = 'text-[10px] text-[#34d399]';
      }
      renderBenchmarkModalState('Complete — Click Download JSON or Markdown below', res);
    } else {
      const errMsg = 'Bench failed: ' + ((res && res.reason) || 'error');
      if (stEl) {
        stEl.textContent = errMsg;
        stEl.className = 'text-[10px] text-[#f87171]';
      }
      renderBenchmarkModalState(errMsg, lastRendererBenchmarkReport);
    }
    return res;
  });
}

const appCommandRouter = createAppCommandRouter({
  simHost: simHost,
  appContext: appContext,
  dungeonState: gameState,
  allowPrivilegedCommands: true,
  getDungeonHandlers: function() {
    return {
      move: function(dx, dy) {
        if (isAutoWalking()) cancelAutoWalk();
        const prevHp = gameState && gameState.hero ? gameState.hero.hp : 0;
        const floor = gameState && gameState.dungeon ? ensureDungeonFloorHydrated(gameState.dungeon, gameState.dungeon.currentFloor) : null;
        const tx = (gameState && gameState.hero ? gameState.hero.x : 0) + dx;
        const ty = (gameState && gameState.hero ? gameState.hero.y : 0) + dy;
        const hadMon = Boolean(floor && Array.isArray(floor.monsters) && floor.monsters.some(function(m) {
          return m && !m._dead && m.hp > 0 && m.x === tx && m.y === ty;
        }));
        if (gameState && gameState.hero) {
          gameState.hero.facing = { dx: dx, dy: dy };
        }
        const r = handlePlayerAction(dx, dy);
        if (gameState && gameState.hero && gameState.hero.hp <= 0) {
          recordDungeonActionCue('death', tx, ty, null);
        } else if (hadMon) {
          recordDungeonActionCue('attack', tx, ty, null);
        } else if (gameState && gameState.hero && gameState.hero.hp < prevHp) {
          recordDungeonActionCue('hit', tx, ty, null);
        } else {
          recordDungeonActionCue('move', tx, ty, null);
        }
        syncIntegratedDungeonHud();
        return r;
      },
      wait: function() {
        waitTurn();
        recordDungeonActionCue('idle', null, null, null);
        syncIntegratedDungeonHud();
      },
      useStairs: function() {
        setManualTargetingAbility(null);
        setSkillHover(false);
        useStairsAtPlayer();
        recordDungeonActionCue('idle', null, null, null);
        syncIntegratedDungeonHud();
      },
      spendStat: function(statKey) {
        const h = gameState.hero;
        if (!h || (h.statPoints || 0) <= 0) return false;
        h.bonusStats = normalizeHeroBonusStats(h.bonusStats);
        h.bonusStats[statKey] = (h.bonusStats[statKey] || 0) + 1;
        h.statPoints -= 1;
        recomputeHeroDerivedStats(false, gameState);
        appendUnifiedDungeonLog('Allocated +1 ' + statKey.toUpperCase() + '!', 'good');
        syncIntegratedDungeonHud();
        return true;
      },
      equipItem: function(itemUid) {
        const r = equipItem(itemUid, gameState);
        syncIntegratedDungeonHud();
        return r;
      },
      unequipItem: function(slot) {
        const r = unequipItem(slot, gameState);
        syncIntegratedDungeonHud();
        return r;
      },
      autoEquip: function() {
        const r = autoEquipBestGear(gameState);
        syncIntegratedDungeonHud();
        return r;
      },
      dropItem: function(itemUid) {
        const r = dropItem(itemUid, true, gameState);
        syncIntegratedDungeonHud();
        return r;
      },
      usePracticeTrialAbility: function() {
        const trialAbId = gameState.practiceSession.abilityId || gameState.practiceSession.trialAbilityId || null;
        if (!trialAbId) {
          appendUnifiedDungeonLog('This qualification has no trial ability — follow the room objective.', 'info');
          syncIntegratedDungeonHud();
          return { ok: false, reason: 'no_trial_ability' };
        }
        const rd = evaluateAbilityReadiness(gameState.hero, trialAbId, { context: 'tactical_dungeon' });
        if (!rd.ready) {
          appendUnifiedDungeonLog((getAbilityDefinition(trialAbId) ? getAbilityDefinition(trialAbId).name : trialAbId) + ' not ready: ' + rd.detailText + '.', 'bad');
          syncIntegratedDungeonHud();
          return { ok: false, reason: rd.reason || 'not_ready' };
        }
        return _wgExecuteDungeonAbilityCore(trialAbId);
      },
      useQuickSlot: function(slotIndex) {
        const qSlots = getHeroQuickAccessBar(gameState);
        const slot = qSlots[slotIndex];
        if (!slot || slot.empty || !slot.id) {
          appendUnifiedDungeonLog('Quick Slot [' + (slotIndex + 1) + '] is empty. Open [Q] Abilities or [H] Use Item to assign.', 'info');
          syncIntegratedDungeonHud();
          return { ok: false, reason: 'empty_slot' };
        }
        if (slot.kind === 'item') {
          const itemRes = useCarriedItem(slot.itemId || slot.id, gameState);
          if (itemRes && itemRes.ok) {
            dungeonItemPickerOpen = false;
          }
          syncIntegratedDungeonHud();
          return itemRes;
        }
        if (!slot.granted) {
          appendUnifiedDungeonLog(slot.name + ' is currently unavailable (no access).', 'bad');
          syncIntegratedDungeonHud();
          return { ok: false, reason: 'not_granted' };
        }
        if (!slot.availableInContext) {
          appendUnifiedDungeonLog(slot.name + ' cannot be used in Tactical Dungeon.', 'bad');
          syncIntegratedDungeonHud();
          return { ok: false, reason: 'invalid_context' };
        }
        if (!slot.ready) {
          const why = slot.silenced ? 'Silenced' : (slot.cooldownRemaining > 0 ? ('Cooldown ' + slot.cooldownRemaining + 't') : (slot.unavailableReason === 'requires_ranged_weapon' ? 'Requires Ranged Weapon' : 'Insufficient MP'));
          appendUnifiedDungeonLog(slot.name + ' cannot be used (' + why + ').', 'bad');
          syncIntegratedDungeonHud();
          return { ok: false, reason: slot.unavailableReason || 'unavailable' };
        }
        return _wgExecuteDungeonAbilityCore(slot.id);
      },
      assignQuickSlot: function(contextId, slotIndex, target) {
        if (!gameState || !gameState.hero) return { ok: false, reason: 'no_hero' };
        const res = assignQuickSlot(gameState.hero, contextId || 'tactical_dungeon', slotIndex, target);
        if (res && res.ok) {
          if (!isPracticeSession(gameState)) {
            mirrorQuickSlotsToCanonicalHero(gameState.hero);
            simHost.save();
          }
          syncIntegratedDungeonHud();
        }
        return res;
      },
      clearQuickSlot: function(contextId, slotIndex) {
        if (!gameState || !gameState.hero) return { ok: false, reason: 'no_hero' };
        const res = clearQuickSlot(gameState.hero, contextId || 'tactical_dungeon', slotIndex);
        if (res && res.ok) {
          if (!isPracticeSession(gameState)) {
            mirrorQuickSlotsToCanonicalHero(gameState.hero);
            simHost.save();
          }
          syncIntegratedDungeonHud();
        }
        return res;
      },
      swapQuickSlots: function(contextId, idxA, idxB) {
        if (!gameState || !gameState.hero) return { ok: false, reason: 'no_hero' };
        const res = swapQuickSlots(gameState.hero, contextId || 'tactical_dungeon', idxA, idxB);
        if (res && res.ok) {
          if (!isPracticeSession(gameState)) {
            mirrorQuickSlotsToCanonicalHero(gameState.hero);
            simHost.save();
          }
          syncIntegratedDungeonHud();
        }
        return res;
      },
      useItem: function(itemId) {
        const res = useCarriedItem(itemId, gameState);
        if (res && res.ok) {
          dungeonItemPickerOpen = false;
        }
        syncIntegratedDungeonHud();
        return res;
      },
      useAbility: function(abilityId, targetOpts) {
        const res = _wgExecuteDungeonAbilityCore(abilityId, targetOpts);
        if (res && res.ok && !res.targeting) {
          recordDungeonActionCue('ability', targetOpts && targetOpts.targetX, targetOpts && targetOpts.targetY, abilityId);
        }
        return res;
      },
      rangedAttack: function(targetX, targetY) {
        const floor = ensureDungeonFloorHydrated(gameState.dungeon, gameState.dungeon.currentFloor);
        if (!floor) return { ok: false, reason: 'no_floor' };
        const mon = (floor.monsters || []).find(function(m) {
          return m && !m._dead && m.hp > 0 && m.x === targetX && m.y === targetY;
        });
        if (!mon) return { ok: false, reason: 'no_target' };
        const r = rangedBasicAttack(mon, gameState);
        if (r && r.ok) {
          recordDungeonActionCue('attack', targetX, targetY, null);
        }
        syncIntegratedDungeonHud();
        return r;
      },
      runCorridor: function(dx, dy) {
        if (isAutoWalking()) cancelAutoWalk();
        const r = runCorridor(dx, dy);
        syncIntegratedDungeonHud();
        return r;
      },
      useTonic: function() {
        const r = useHealingTonic(gameState);
        syncIntegratedDungeonHud();
        return r;
      },
      useRecall: function() {
        return useRecallScroll(gameState);
      },
      surfaceExit: function() {
        if (isPracticeSession(gameState)) {
          return handleExitPracticeHall();
        }
        if (gameState && gameState.hero && gameState.wargameSession && gameState.wargameSession.active && gameState.wargameSession.inProcess) {
          extractToGuild('Dungeon Surface Exit', gameState);
          return { ok: true, mode: 'extract_to_guild' };
        }
        return appContext.exitDungeon(null);
      }
    };
  }
});

const devConsole = createDevConsoleController({
  simHost: simHost,
  dungeonState: gameState,
  appContext: appContext,
  commandRouter: appCommandRouter,
  isRemoteMode: function() {
    return remoteController.isRemoteMode();
  },
  getContext: function() {
    return appContext.getActiveContext() === APP_CONTEXTS.DUNGEON ? 'dungeon' : 'strategy';
  },
  onEnterDungeon: function(poiId) {
    return handleEnterDungeon(poiId);
  },
  onExitDungeon: function() {
    handleDungeonSurfaceExit();
  },
  onEnterPracticeHall: function(heroId, courseId) {
    return handleEnterTrainingPractice(heroId, courseId);
  },
  onResetPracticeHall: function() {
    return handleResetPracticeHall();
  },
  onExitPracticeHall: function() {
    return handleExitPracticeHall();
  },
  onTriggerSkill: function() {
    handleDungeonSkill();
  },
  onStateMutated: function() {
    if (appContext.getActiveContext() === APP_CONTEXTS.DUNGEON) {
      updateFOV();
      syncIntegratedDungeonHud();
    } else if (simHost && simHost.state) {
      simHost.state._dirty = true;
      simHost.save();
      syncWargameUI(simHost);
    }
    renderDevConsoleDrawer();
  }
});

export function renderDevConsoleDrawer() {
  renderDevConsolePanel(devConsole);
}

export function handleToggleDevConsole(forceOpen) {
  if (typeof forceOpen === 'boolean') devConsole.setOpen(forceOpen);
  else devConsole.toggle();
  renderDevConsoleDrawer();
  if (devConsole.isOpen() && devConsole.getTab() === 'commands' && typeof document !== 'undefined') {
    const inp = document.getElementById('wgDevConsoleInput');
    if (inp) inp.focus();
  }
  return devConsole.isOpen();
}

export function handleSelectDevConsoleTab(tabId) {
  const nextTab = devConsole.setTab(tabId);
  renderDevConsoleDrawer();
  if (devConsole.isOpen() && nextTab === 'commands' && typeof document !== 'undefined') {
    const inp = document.getElementById('wgDevConsoleInput');
    if (inp) inp.focus();
  }
  return nextTab;
}

export function handleRunDevConsoleCommand(explicitCmd) {
  let cmdText = explicitCmd;
  let inp = null;
  if (typeof document !== 'undefined') {
    inp = document.getElementById('wgDevConsoleInput');
    if (cmdText === undefined && inp) {
      cmdText = inp.value;
      inp.value = '';
    }
  }
  const res = devConsole.execute(cmdText || '');
  renderDevConsoleDrawer();
  return res;
}

export function handleClearDevConsole() {
  const res = devConsole.execute('clear');
  renderDevConsoleDrawer();
  return res;
}

export function handleDevConsoleHelp() {
  devConsole.setOpen(true);
  devConsole.setTab('help');
  renderDevConsoleDrawer();
  return devConsole.getHelpCatalog();
}

let lastFrameTimestamp = null;
let autoSaveAccumulatorMs = 0;

export function handleStartNewCampaignSubmit(e) {
  if (e && e.preventDefault) e.preventDefault();
  const houseInput = document.getElementById('wgInputHouseName');
  const worldInput = document.getElementById('wgInputWorldName');
  const seedInput  = document.getElementById('wgInputSeedCode');
  const speedSelect = document.getElementById('wgSelectStartSpeed');

  const houseName = (houseInput && houseInput.value) || 'House Vanguard';
  const worldName = (worldInput && worldInput.value) || 'Starfall Frontier';
  const seedCode  = (seedInput && seedInput.value) || ('STAR-' + Math.floor(1000 + Math.random() * 8999));
  const simSpeed  = speedSelect ? parseFloat(speedSelect.value) || 1 : 1;

  simHost.resetAttachedDungeonState();
  appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.START_NEW_CAMPAIGN,
    payload: {
      houseName: houseName,
      worldName: worldName,
      seedCode: seedCode,
      simSpeed: simSpeed
    }
  });
  simHost.state._openFacilityId = null;
  simHost.state._openFacilityPlotIndex = null;
  simHost.state._recruitQtyByTroop = {};
  simHost.state._recruitLevelByTroop = {};
  simHost.state._upgradeQtyByKey = {};

  appContext.restoreDungeonSession();
  simHost.save();
  syncWargameUI(simHost);
}

export function handleContinueCampaignClick() {
  const loaded = simHost.load();
  if (loaded) {
    appContext.restoreDungeonSession();
    simHost.state._dirty = true;
    syncWargameUI(simHost);
  }
}

export function handleResetToTitle() {
  if (remoteController && remoteController.isRemoteMode && remoteController.isRemoteMode()) {
    remoteController.handleRemoteSwitchCampaign();
    return;
  }
  if (simHost && simHost.state && simHost.state.world) {
    simHost.save();
  }
  simHost.state.campaignPhase = CAMPAIGN_PHASES.TITLE;
  simHost.state.world = null;
  appContext.restoreDungeonSession();
  syncWargameUI(simHost);
  syncExperimentalRendererView();
}

export function handleSwitchView(viewName) {
  if (remoteController.isRemoteWorkspaceActive()) {
    appCommandRouter.dispatchAsPlayer({
      type: COMMAND_TYPES.SWITCH_VIEW,
      payload: { view: viewName }
    });
    return;
  }
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.SWITCH_VIEW,
    payload: { view: viewName }
  });
  if (res && res.ok) {
    if (viewName === WARGAME_VIEWS.GUILD) {
      simHost.state._openFacilityId = 'guild_hall';
      simHost.state._openFacilityPlotIndex = null;
    } else if (viewName === WARGAME_VIEWS.CITY || viewName === WARGAME_VIEWS.OVERWORLD) {
      simHost.state._openFacilityId = null;
      simHost.state._openFacilityPlotIndex = null;
    }
    simHost.state._showFacilityInfo = false;
    simHost.state._showBuildingLevels = false;
    simHost.state._confirmFacilityDemolish = false;
  }
  syncWargameUI(simHost);
  syncExperimentalRendererView();
}

export function handleSetSimSpeed(multiplier) {
  if (remoteController.isRemoteWorkspaceActive()) return;
  appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.SET_SIM_SPEED,
    payload: { speedMultiplier: multiplier, paused: false }
  });
  syncWargameUI(simHost);
}

export function handleTogglePauseClock() {
  if (remoteController.isRemoteWorkspaceActive()) return;
  const isPaused = simHost.state.world && simHost.state.world.clock && simHost.state.world.clock.paused;
  appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.SET_SIM_SPEED,
    payload: { paused: !isPaused }
  });
  syncWargameUI(simHost);
}

export function handleStepOverworld(dx, dy) {
  const host = remoteController.getActiveHost();
  const selUnit = getSelectedOverworldUnit(host.state);
  appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.STEP_UNIT_ADJACENT,
    scope: selUnit ? { unitId: selUnit.id } : {},
    payload: { unitId: selUnit ? selUnit.id : undefined, dx: dx, dy: dy }
  });
  if (!remoteController.isRemoteWorkspaceActive()) {
    syncWargameUI(simHost);
  }
}

export function handleFoundCity(cityName) {
  if (remoteController.isRemoteWorkspaceActive()) {
    const activeHost = remoteController.getActiveHost();
    const selUnit = getSelectedOverworldUnit(activeHost.state);
    if (!selUnit) return null;
    const ownedCount = getOwnedCities(activeHost.state, getCanonicalPlayerId(activeHost.state)).length;
    const reqName = (typeof cityName === 'string' && cityName.trim())
      ? cityName.trim()
      : (ownedCount === 0 ? 'Oakhaven Bastion' : undefined);
    const payload = reqName ? { unitId: selUnit.id, cityName: reqName } : { unitId: selUnit.id };
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.FOUND_CITY, {}, payload).then(function(res) {
      const uiState = remoteController.getRemoteUiState();
      if (res && res.ok) {
        if (res.data && res.data.establishing) {
          uiState.lastStrategicFeedback = 'City establishment started (' + Math.round((res.data.durationMs || 3600000) / 60000) + 'm) at (' + res.data.x + ', ' + res.data.y + ').';
        } else {
          uiState.activeView = WARGAME_VIEWS.CITY;
          uiState.lastStrategicFeedback = 'City founded successfully!';
        }
      } else if (res) {
        uiState.lastStrategicFeedback = res.reason || res.error || 'City establishment failed.';
      }
      remoteController.syncRemoteWorkspace();
      return res;
    });
  }
  const selUnit = getSelectedOverworldUnit(simHost.state);
  if (!selUnit) return null;
  const ownedCount = getOwnedCities(simHost.state, getCanonicalPlayerId(simHost.state)).length;
  const reqName = (typeof cityName === 'string' && cityName.trim())
    ? cityName.trim()
    : (ownedCount === 0 ? 'Oakhaven Bastion' : undefined);
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.FOUND_CITY,
    scope: { unitId: selUnit.id },
    payload: reqName ? { unitId: selUnit.id, cityName: reqName } : { unitId: selUnit.id }
  });
  if (res && res.ok) {
    if (res.data && res.data.establishing) {
      simHost.state._lastStrategicFeedback = 'City establishment started (' + Math.round((res.data.durationMs || 3600000) / 60000) + 'm) at (' + res.data.x + ', ' + res.data.y + ').';
    } else {
      simHost.state.activeView = WARGAME_VIEWS.CITY;
    }
    simHost.state._dirty = true;
    simHost.save();
  } else if (res) {
    simHost.state._lastStrategicFeedback = res.reason || res.error || 'City establishment failed.';
  }
  syncWargameUI(simHost);
  return res;
}

export function handleCancelCityEstablishment(unitId) {
  if (remoteController.isRemoteWorkspaceActive()) {
    const activeHost = remoteController.getActiveHost();
    const units = (activeHost.state && activeHost.state.world && activeHost.state.world.overworld && activeHost.state.world.overworld.units) || [];
    const selUnit = unitId
      ? units.find(function(u) { return u && u.id === unitId; })
      : getSelectedOverworldUnit(activeHost.state);
    if (!selUnit) return null;
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.CANCEL_CITY_ESTABLISHMENT, {}, { unitId: selUnit.id }).then(function(res) {
      const uiState = remoteController.getRemoteUiState();
      uiState.lastStrategicFeedback = (res && res.ok)
        ? 'City establishment cancelled; footprint claim released.'
        : ((res && (res.reason || res.error)) || 'Unable to cancel city establishment.');
      remoteController.syncRemoteWorkspace();
      return res;
    });
  }
  const selUnit = unitId
    ? ((simHost.state && simHost.state.world && simHost.state.world.overworld && simHost.state.world.overworld.units) || []).find(function(u) { return u && u.id === unitId; })
    : getSelectedOverworldUnit(simHost.state);
  if (!selUnit) return null;
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.CANCEL_CITY_ESTABLISHMENT,
    scope: { unitId: selUnit.id },
    payload: { unitId: selUnit.id }
  });
  simHost.state._lastStrategicFeedback = (res && res.ok)
    ? 'City establishment cancelled; footprint claim released.'
    : ((res && (res.reason || res.error)) || 'Unable to cancel city establishment.');
  simHost.state._dirty = true;
  if (res && res.ok) simHost.save();
  syncWargameUI(simHost);
  return res;
}

export function handleRespawnSettler() {
  if (remoteController.isRemoteWorkspaceActive()) {
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.RESPAWN_SETTLER, {}, {}).then(function(res) {
      const uiState = remoteController.getRemoteUiState();
      uiState.lastStrategicFeedback = (res && res.ok)
        ? 'Pioneer Settler respawned on the Overworld.'
        : ((res && (res.reason || res.error)) || 'Unable to respawn settler.');
      remoteController.syncRemoteWorkspace();
      return res;
    });
  }
  appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.RESPAWN_SETTLER
  });
  simHost.state._dirty = true;
  simHost.save();
  syncWargameUI(simHost);
}

export function handleCancelMarch() {
  const host = remoteController.getActiveHost();
  const selUnit = getSelectedOverworldUnit(host.state);
  if (!selUnit) return;
  appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.CANCEL_UNIT_MARCH,
    payload: { unitId: selUnit.id }
  });
  if (!remoteController.isRemoteWorkspaceActive()) {
    simHost.state._dirty = true;
    simHost.save();
    syncWargameUI(simHost);
  }
}

export function handleSelectCity(cityId) {
  if (!cityId) return;
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.SELECT_CITY,
    scope: { cityId: cityId },
    payload: { cityId: cityId }
  });
  if (res && res.ok) {
    simHost.state._dirty = true;
    simHost.save();
  }
  syncWargameUI(simHost);
  syncExperimentalRendererView();
}

export function handleReorderBuildingQueue(queueItemId, directionOrIndex) {
  if (!queueItemId) return;
  const payload = { queueItemId: queueItemId };
  if (typeof directionOrIndex === 'number') payload.targetIndex = directionOrIndex;
  else payload.direction = directionOrIndex || 'up';
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.REORDER_BUILDING_QUEUE,
    payload: payload
  });
  if (res && res.ok) {
    simHost.state._dirty = true;
    simHost.save();
  }
  syncWargameUI(simHost);
  syncExperimentalRendererView();
}

export function handleSelectCityPlot(plotIndex) {
  const isRemote = remoteController.isRemoteWorkspaceActive();
  const city = getPrimaryCity(_activeState());
  appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.SELECT_CITY_PLOT,
    scope: city ? { cityId: city.id } : {},
    payload: { plotIndex: plotIndex }
  });
  if (!isRemote) {
    simHost.state._dirty = true;
    syncWargameUI(simHost);
    syncExperimentalRendererView();
  }
}

function _activeState() {
  return remoteController.isRemoteWorkspaceActive() ? remoteController.getActiveHost().state : simHost.state;
}

export function handleClosePlotPopup() {
  if (remoteController.isRemoteWorkspaceActive()) {
    remoteController.getRemoteUiState().selectedPlotIndex = null;
    remoteController.syncRemoteWorkspace();
    return;
  }
  if (!simHost.state) return;
  simHost.state._plotPopupOpen = false;
  simHost.state._dirty = true;
  syncWargameUI(simHost);
}

export function handleMoveBuilding(fromPlotIndex, toPlotIndex) {
  const city = getPrimaryCity(_activeState());
  appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.MOVE_BUILDING,
    scope: city ? { cityId: city.id } : {},
    payload: { fromPlotIndex: fromPlotIndex, toPlotIndex: toPlotIndex, cityId: city ? city.id : undefined }
  });
  if (remoteController.isRemoteWorkspaceActive()) {
    remoteController.getRemoteUiState().moveBuildingSourcePlot = null;
    return;
  }
  simHost.state._dirty = true;
  simHost.save();
  syncWargameUI(simHost);
  syncExperimentalRendererView();
}

export function handleStartMoveMode(plotIndex) {
  if (remoteController.isRemoteWorkspaceActive()) {
    remoteController.getRemoteUiState().moveBuildingSourcePlot = plotIndex;
    remoteController.syncRemoteWorkspace();
    return;
  }
  simHost.state._moveSourcePlotIndex = plotIndex;
  simHost.state._dirty = true;
  syncWargameUI(simHost);
}

export function handleCancelMoveMode() {
  if (remoteController.isRemoteWorkspaceActive()) {
    remoteController.getRemoteUiState().moveBuildingSourcePlot = null;
    remoteController.syncRemoteWorkspace();
    return;
  }
  delete simHost.state._moveSourcePlotIndex;
  simHost.state._dirty = true;
  syncWargameUI(simHost);
}

export function handleQueueBuilding(plotIndex, buildingId) {
  const city = getPrimaryCity(_activeState());
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.QUEUE_BUILDING,
    scope: city ? { cityId: city.id } : {},
    payload: { plotIndex: plotIndex, buildingId: buildingId, cityId: city ? city.id : undefined }
  });
  if (remoteController.isRemoteWorkspaceActive()) return;
  if (res && res.ok) {
    simHost.state._dirty = true;
    simHost.save();
  }
  syncWargameUI(simHost);
  syncExperimentalRendererView();
}

export function handleCancelBuilding(queueItemId, explicitCityId) {
  const city = getPrimaryCity(_activeState());
  const cid = explicitCityId || (city ? city.id : '');
  const scope = cid ? { cityId: cid } : {};
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.CANCEL_BUILDING,
    scope: scope,
    payload: { queueItemId: queueItemId, cityId: cid || undefined }
  });
  if (remoteController.isRemoteWorkspaceActive()) return;
  if (res && res.ok) {
    simHost.state._dirty = true;
    simHost.save();
  }
  syncWargameUI(simHost);
  syncExperimentalRendererView();
}

export function handleDemolishBuilding(plotIndex, forceConfirmed) {
  const activeSt = _activeState();
  const city = getPrimaryCity(activeSt);
  if (!city) return { ok: false, reason: 'No active city.' };
  const pid = getCanonicalPlayerId(activeSt);
  const preview = previewBuildingDemolition(activeSt, city.id, plotIndex, pid);
  if (remoteController.isRemoteWorkspaceActive()) {
    return appCommandRouter.dispatchAsPlayer({
      type: COMMAND_TYPES.DEMOLISH_BUILDING,
      scope: { cityId: city.id },
      payload: {
        cityId: city.id,
        plotIndex: plotIndex,
        confirmDemolition: forceConfirmed === true || Boolean(preview && preview.requiresConfirmation),
        confirmedSnapshot: preview ? preview.snapshot : undefined
      }
    });
  }
  if (!preview || !preview.ok || !preview.canDemolish) {
    simHost.state._pendingDemolishPreview = null;
    syncWargameUI(simHost);
    return { ok: false, reason: (preview && preview.reason) || 'Building cannot be demolished.' };
  }

  // If demolition has capacity losses or dependent active jobs and user has not explicitly confirmed, show inline preview!
  if (preview.requiresConfirmation && forceConfirmed !== true) {
    simHost.state._pendingDemolishPreview = preview;
    simHost.state._dirty = true;
    syncWargameUI(simHost);
    return { ok: false, code: 'CONFIRMATION_REQUIRED', preview: preview };
  }

  const snap = (simHost.state._pendingDemolishPreview &&
    simHost.state._pendingDemolishPreview.cityId === city.id &&
    simHost.state._pendingDemolishPreview.plotIndex === plotIndex &&
    simHost.state._pendingDemolishPreview.snapshot)
    ? simHost.state._pendingDemolishPreview.snapshot
    : preview.snapshot;

  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.DEMOLISH_BUILDING,
    scope: { cityId: city.id },
    payload: {
      plotIndex: plotIndex,
      confirmDemolition: forceConfirmed === true,
      confirmedSnapshot: snap
    }
  });
  if (res && res.ok) {
    simHost.state._pendingDemolishPreview = null;
    simHost.state._confirmFacilityDemolish = false;
    simHost.state._dirty = true;
    simHost.save();
  } else if (res && res.data && res.data.preview) {
    simHost.state._pendingDemolishPreview = res.data.preview;
    simHost.state._dirty = true;
  }
  syncWargameUI(simHost);
  syncExperimentalRendererView();
  return res;
}

export function handleCancelDemolishPreview() {
  if (simHost.state) {
    simHost.state._pendingDemolishPreview = null;
    simHost.state._confirmFacilityDemolish = false;
    simHost.state._dirty = true;
  }
  syncWargameUI(simHost);
}

export function handleConfirmDemolishCompletion(queueItemId, explicitCityId) {
  const scope = (typeof explicitCityId === 'string' && explicitCityId.trim())
    ? { cityId: explicitCityId.trim() }
    : _getSelectedCityScope();
  const city = (simHost.state && simHost.state.world && simHost.state.world.cities && scope.cityId)
    ? simHost.state.world.cities[scope.cityId]
    : getPrimaryCity(simHost.state);
  let snap = null;
  if (city && simHost.state && simHost.state.world) {
    const pid = getCanonicalPlayerId(simHost.state);
    const pQueue = (simHost.state.world.constructionQueues && simHost.state.world.constructionQueues[pid]) || [];
    const match = pQueue.find(function(q) { return q && q.queueItemId === queueItemId; }) || null;
    if (match && match.pendingPreview && match.pendingPreview.snapshot) {
      snap = match.pendingPreview.snapshot;
    }
  }
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.CONFIRM_DEMOLISH_COMPLETION,
    scope: scope,
    payload: { queueItemId: queueItemId, confirmedSnapshot: snap }
  });
  if (res && res.ok) {
    simHost.state._dirty = true;
    simHost.save();
  }
  syncWargameUI(simHost);
  syncExperimentalRendererView();
  return res;
}

export function handleCancelRecruitment(queueItemId, explicitCityId) {
  const scope = (typeof explicitCityId === 'string' && explicitCityId.trim())
    ? { cityId: explicitCityId.trim() }
    : _getSelectedCityScope();
  if (remoteController.isRemoteWorkspaceActive()) {
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.CANCEL_RECRUITMENT, scope, { queueItemId: queueItemId }).then(function(res) {
      const uiState = remoteController.getRemoteUiState();
      uiState.settlerFeedback = (res && res.ok)
        ? { cityId: scope.cityId || null, ok: true, text: 'Cancelled Expansion Settler recruitment.' }
        : { cityId: scope.cityId || null, ok: false, text: (res && (res.reason || res.error)) || 'Could not cancel settler recruitment.' };
      remoteController.syncRemoteWorkspace();
      return res;
    });
  }
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.CANCEL_RECRUITMENT,
    scope: scope,
    payload: { queueItemId: queueItemId }
  });
  const cancelledItem = res && res.data ? res.data.cancelled : null;
  const isSettlerCancel = Boolean(cancelledItem && (cancelledItem.itemKind === 'expansion_unit' || cancelledItem.unitType === 'settler'));
  if (isSettlerCancel) {
    simHost.state._settlerFeedback = (res && res.ok)
      ? { cityId: scope.cityId || null, ok: true, text: 'Cancelled Expansion Settler recruitment.' }
      : { cityId: scope.cityId || null, ok: false, text: (res && (res.reason || res.error)) || 'Could not cancel settler recruitment.' };
  } else {
    simHost.state._recruitFeedback = (res && res.ok)
      ? { cityId: scope.cityId || null, ok: true, text: 'Cancelled queued hero recruitment and refunded prorated Gold & Food.' }
      : { cityId: scope.cityId || null, ok: false, text: (res && (res.reason || res.error)) || 'Could not cancel recruitment.' };
  }
  simHost.state._dirty = true;
  if (res && res.ok) simHost.save();
  syncWargameUI(simHost);
  return res;
}

export function handleRecruitSettler() {
  const scope = _getSelectedCityScope();
  if (remoteController.isRemoteWorkspaceActive()) {
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.RECRUIT_SETTLER, scope, {}).then(function(res) {
      const uiState = remoteController.getRemoteUiState();
      const qItem = res && res.ok && res.data ? res.data.queueItem : null;
      uiState.settlerFeedback = (res && res.ok && qItem)
        ? { cityId: scope.cityId || null, ok: true, text: 'Expansion Settler ' + (qItem.status === 'training' ? 'recruitment started' : 'queued') + ' (' + Math.round((qItem.durationMs || 14400000) / 60000) + 'm).' }
        : { cityId: scope.cityId || null, ok: false, text: (res && (res.reason || res.error)) || 'Settler recruitment failed.' };
      remoteController.syncRemoteWorkspace();
      return res;
    });
  }
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.RECRUIT_SETTLER,
    scope: scope,
    payload: {}
  });
  const qItem = res && res.ok && res.data ? res.data.queueItem : null;
  simHost.state._settlerFeedback = (res && res.ok && qItem)
    ? { cityId: scope.cityId || null, ok: true, text: 'Expansion Settler ' + (qItem.status === 'training' ? 'recruitment started' : 'queued') + ' (' + Math.round((qItem.durationMs || 14400000) / 60000) + 'm).' }
    : { cityId: scope.cityId || null, ok: false, text: (res && (res.reason || res.error)) || 'Settler recruitment failed.' };
  simHost.state._dirty = true;
  if (res && res.ok) simHost.save();
  syncWargameUI(simHost);
  return res;
}

export function handleRecruitHero(classId) {
  const scope = _getSelectedCityScope();
  if (remoteController.isRemoteWorkspaceActive()) {
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.RECRUIT_HERO, scope, { classId: classId }).then(function(res) {
      const rUi = remoteController.getRemoteUiState();
      const qItem = res && res.ok && res.data && res.data.data ? res.data.data.queueItem : null;
      rUi.recruitFeedback = (res && res.ok && qItem)
        ? { cityId: scope.cityId || null, ok: true, text: 'Queued ' + qItem.heroName + ' (' + qItem.className + ') for recruitment (' + Math.round((qItem.durationMs || 12000) / 1000) + 's).' }
        : { cityId: scope.cityId || null, ok: false, text: (res && (res.reason || (res.error && res.error.reason))) || 'Hero recruitment failed.' };
      remoteController.syncRemoteWorkspace();
      return res;
    });
  }
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.RECRUIT_HERO,
    scope: scope,
    payload: { classId: classId }
  });
  const qItem = res && res.ok && res.data ? res.data.queueItem : null;
  simHost.state._recruitFeedback = (res && res.ok && qItem)
    ? { cityId: scope.cityId || null, ok: true, text: 'Queued ' + qItem.heroName + ' (' + qItem.className + ') for recruitment (' + Math.round((qItem.durationMs || 60000) / 1000) + 's).' }
    : { cityId: scope.cityId || null, ok: false, text: (res && (res.reason || res.error)) || 'Hero recruitment failed.' };
  simHost.state._dirty = true;
  if (res && res.ok) simHost.save();
  syncWargameUI(simHost);
  return res;
}

export function handleSetTroopRecruitLevel(troopDefId, rawLevel) {
  if (!simHost.state || !simHost.state.world || !troopDefId) return 1;
  const city = getPrimaryCity(simHost.state);
  const troopDef = getTroopDefinition(troopDefId);
  if (!city || !troopDef) return 1;

  const maxLvl = getTroopMaxUnlockedLevel(city, troopDef);
  const parsed = Math.floor(Number(rawLevel));
  const clampedLvl = (isFinite(parsed) && parsed >= 1 && parsed <= maxLvl) ? parsed : Math.max(1, maxLvl);

  if (!simHost.state._recruitLevelByTroop || typeof simHost.state._recruitLevelByTroop !== 'object') {
    simHost.state._recruitLevelByTroop = {};
  }
  // If user selects the current max level, store null so camp upgrades auto-advance default
  simHost.state._recruitLevelByTroop[troopDefId] = (clampedLvl === maxLvl) ? null : clampedLvl;

  const nextMaxQty = computeMaxRecruitableQuantity(simHost.state.world, city, troopDef, clampedLvl);
  if (!simHost.state._recruitQtyByTroop || typeof simHost.state._recruitQtyByTroop !== 'object') {
    simHost.state._recruitQtyByTroop = {};
  }
  const curQty = simHost.state._recruitQtyByTroop[troopDefId] || 1;
  simHost.state._recruitQtyByTroop[troopDefId] = Math.max(1, Math.min(curQty, Math.max(1, nextMaxQty)));
  simHost.state._dirty = true;
  syncWargameUI(simHost);
  return clampedLvl;
}

export function handleSetTroopRecruitQty(troopDefId, rawValue) {
  if (!simHost.state || !simHost.state.world || !troopDefId) return 1;
  const city = getPrimaryCity(simHost.state);
  const troopDef = getTroopDefinition(troopDefId);
  if (!city || !troopDef) return 1;

  const maxLvl = getTroopMaxUnlockedLevel(city, troopDef);
  const storedLvl = simHost.state._recruitLevelByTroop && simHost.state._recruitLevelByTroop[troopDefId];
  const selLvl = (typeof storedLvl === 'number' && storedLvl >= 1 && storedLvl <= maxLvl) ? storedLvl : maxLvl;
  const maxQty = computeMaxRecruitableQuantity(simHost.state.world, city, troopDef, selLvl);
  const parsed = Number(rawValue);
  let clamped = 1;
  if (isFinite(parsed) && parsed >= 1) {
    clamped = Math.floor(parsed);
    if (maxQty >= 1 && clamped > maxQty) clamped = maxQty;
  }

  if (!simHost.state._recruitQtyByTroop || typeof simHost.state._recruitQtyByTroop !== 'object') {
    simHost.state._recruitQtyByTroop = {};
  }
  simHost.state._recruitQtyByTroop[troopDefId] = clamped;
  simHost.state._dirty = true;
  syncWargameUI(simHost);
  return clamped;
}

export function handleSetTroopUpgradeQty(troopDefId, fromLevel, rawValue) {
  if (!simHost.state || !simHost.state.world || !troopDefId) return 1;
  const city = getPrimaryCity(simHost.state);
  const troopDef = getTroopDefinition(troopDefId);
  if (!city || !troopDef) return 1;

  const maxLvl = getTroopMaxUnlockedLevel(city, troopDef);
  const maxQty = computeMaxUpgradeableQuantity(simHost.state.world, city, troopDef, fromLevel, maxLvl);
  const parsed = Number(rawValue);
  let clamped = 1;
  if (isFinite(parsed) && parsed >= 1) {
    clamped = Math.floor(parsed);
    if (maxQty >= 1 && clamped > maxQty) clamped = maxQty;
  }

  const key = troopDefId + ':' + fromLevel;
  if (!simHost.state._upgradeQtyByKey || typeof simHost.state._upgradeQtyByKey !== 'object') {
    simHost.state._upgradeQtyByKey = {};
  }
  simHost.state._upgradeQtyByKey[key] = clamped;
  simHost.state._dirty = true;
  syncWargameUI(simHost);
  return clamped;
}

export function handleTrainTroops(troopDefId, quantity, level) {
  const activeSt = _activeState();
  const city = getPrimaryCity(activeSt);
  const troopDef = getTroopDefinition(troopDefId);
  const maxLvl = (city && troopDef) ? getTroopMaxUnlockedLevel(city, troopDef) : 1;
  let qty = quantity;
  if (qty === undefined || qty === null) {
    qty = (activeSt && activeSt._recruitQtyByTroop && activeSt._recruitQtyByTroop[troopDefId]) || 1;
  }
  let lvl = level;
  if (lvl === undefined || lvl === null) {
    const stored = activeSt && activeSt._recruitLevelByTroop && activeSt._recruitLevelByTroop[troopDefId];
    lvl = (typeof stored === 'number' && stored >= 1 && stored <= maxLvl) ? stored : maxLvl;
  }
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.TRAIN_TROOPS,
    scope: city ? { cityId: city.id } : {},
    payload: { cityId: city ? city.id : undefined, troopDefId: troopDefId, quantity: qty, level: lvl }
  });
  if (remoteController.isRemoteWorkspaceActive()) return res;
  if (res && res.ok && simHost.state._recruitQtyByTroop && city && troopDef) {
    const nextMax = computeMaxRecruitableQuantity(simHost.state.world, city, troopDef, lvl);
    simHost.state._recruitQtyByTroop[troopDefId] = Math.max(1, Math.min(simHost.state._recruitQtyByTroop[troopDefId] || 1, Math.max(1, nextMax)));
  }
  simHost.state._dirty = true;
  simHost.save();
  syncWargameUI(simHost);
  return res;
}

export function handleUpgradeTroops(troopDefId, fromLevel, quantity, toLevel) {
  const activeSt = _activeState();
  const city = getPrimaryCity(activeSt);
  const key = troopDefId + ':' + fromLevel;
  let qty = quantity;
  if (qty === undefined || qty === null) {
    qty = (activeSt && activeSt._upgradeQtyByKey && activeSt._upgradeQtyByKey[key]) || 1;
  }
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.UPGRADE_TROOPS,
    scope: city ? { cityId: city.id } : {},
    payload: { cityId: city ? city.id : undefined, troopDefId: troopDefId, fromLevel: fromLevel, toLevel: toLevel, quantity: qty }
  });
  if (remoteController.isRemoteWorkspaceActive()) return res;
  simHost.state._dirty = true;
  simHost.save();
  syncWargameUI(simHost);
  return res;
}

export function handleDisbandTroopsByLevel(troopDefId, level, quantity) {
  const city = getPrimaryCity(_activeState());
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.DISBAND_TROOPS,
    scope: city ? { cityId: city.id } : {},
    payload: { cityId: city ? city.id : undefined, troopDefId: troopDefId, level: level, quantity: quantity }
  });
  if (remoteController.isRemoteWorkspaceActive()) return res;
  simHost.state._dirty = true;
  simHost.save();
  syncWargameUI(simHost);
  return res;
}

export function handleOpenDeployArmyModal(targetX, targetY, targetId, formationType) {
  const isRemote = remoteController.isRemoteWorkspaceActive();
  const st = _activeState();
  if (!st || !st.world) return;
  const city = getPrimaryCity(st);
  if (!city) return;
  const ow = st.world.overworld;
  const target = targetId ? getMilitaryTargetById(ow, targetId) : null;
  const defX = target ? target.x : ((typeof targetX === 'number' && !isNaN(targetX)) ? targetX : Math.min((ow.width || 56) - 1, city.x + 1));
  const defY = target ? target.y : ((typeof targetY === 'number' && !isNaN(targetY)) ? targetY : city.y);
  const heroParties = isRemote ? [] : (ow.units || []).filter(function(u) { return u && u.alive && u.unitType === 'hero_party' && u.status !== 'in_dungeon'; });
  // PF-05: Default explicitly to 'army' (Barracks Field Army), NEVER blindly defaulting to Hero Team
  const resolvedType = (isRemote || target) ? 'army' : (formationType === 'hero_party' && heroParties.length > 0 ? 'hero_party' : 'army');
  const draft = {
    homeCityId: city.id,
    formationType: resolvedType,
    heroPartyId: heroParties[0] ? heroParties[0].id : null,
    targetId: target ? target.id : null,
    targetX: defX,
    targetY: defY,
    stayDeployed: false,
    qtyByKey: {}
  };
  if (isRemote) {
    const ui = remoteController.getRemoteUiState();
    ui.pickingDeployHex = false;
    ui.deployArmyModalOpen = true;
    ui.deployArmyDraft = draft;
    remoteController.syncRemoteWorkspace();
    return;
  }
  simHost.state._pickingDeployHex = false;
  simHost.state._deployArmyModalOpen = true;
  simHost.state._deployArmyDraft = draft;
  simHost.state._dirty = true;
  syncWargameUI(simHost);
}

export function handleSetDeployFormationType(formationType) {
  if (remoteController.isRemoteWorkspaceActive()) {
    const ui = remoteController.getRemoteUiState();
    if (!ui.deployArmyDraft) return;
    // Hero Team deployment is deferred to AT-F04.5 in remote mode
    ui.deployArmyDraft.formationType = 'army';
    remoteController.syncRemoteWorkspace();
    return;
  }
  if (!simHost.state || !simHost.state._deployArmyDraft) return;
  if (simHost.state._deployArmyDraft.targetId) return; // Military targets require a Field Army
  simHost.state._deployArmyDraft.formationType = (formationType === 'hero_party') ? 'hero_party' : 'army';
  simHost.state._dirty = true;
  syncWargameUI(simHost);
}

export function handleSelectDeployHeroParty(unitId) {
  if (remoteController.isRemoteWorkspaceActive()) return;
  if (!simHost.state || !simHost.state._deployArmyDraft) return;
  simHost.state._deployArmyDraft.heroPartyId = unitId || null;
  simHost.state._dirty = true;
  syncWargameUI(simHost);
}

export function handleStartPickDeployHex() {
  if (remoteController.isRemoteWorkspaceActive()) {
    const ui = remoteController.getRemoteUiState();
    if (!ui.deployArmyDraft) return;
    ui.pickingDeployHex = true;
    ui.deployArmyModalOpen = false;
    remoteController.syncRemoteWorkspace();
    return;
  }
  if (!simHost.state || !simHost.state._deployArmyDraft) return;
  simHost.state._pickingDeployHex = true;
  simHost.state._deployArmyModalOpen = false;
  simHost.state._dirty = true;
  syncWargameUI(simHost);
}

export function handleSetDiscoveryFilter(category) {
  if (!simHost.state) return;
  const valid = category === 'threats' || category === 'dungeons' || category === 'resources' || category === 'locations';
  simHost.state._discoveryFilter = valid ? category : 'all';
  simHost.state._dirty = true;
  syncWargameUI(simHost);
}

export function handleLocateOverworldHex(x, y, targetId) {
  if (!simHost.state || !simHost.state.world || !simHost.state.world.overworld) return;
  if (simHost.state.activeView !== WARGAME_VIEWS.OVERWORLD) {
    appCommandRouter.dispatchAsPlayer({ type: COMMAND_TYPES.SWITCH_VIEW, payload: { view: WARGAME_VIEWS.OVERWORLD } });
  }
  centerOverworldOnOffset(x, y);
  if (targetId) {
    simHost.state._selectedMilitaryTargetId = targetId;
  }
  simHost.state._dirty = true;
  syncWargameUI(simHost);
  renderWargameOverworldCanvas(simHost);
}

export function handleInspectMilitaryTarget(targetId) {
  const isRemote = remoteController.isRemoteWorkspaceActive();
  const st = _activeState();
  if (!st || !st.world || !st.world.overworld) return;
  const ow = st.world.overworld;
  const mt = getMilitaryTargetById(ow, targetId);
  if (!mt) return;
  const isDisc = Boolean(mt.discovered || (ow.explored[mt.y] && ow.explored[mt.y][mt.x]));
  if (!isDisc) return;
  if (isRemote) {
    remoteController.getRemoteUiState().selectedMilitaryTargetId = mt.id;
    remoteController.syncRemoteWorkspace();
    return;
  }
  simHost.state._selectedMilitaryTargetId = mt.id;
  simHost.state._dirty = true;
  syncWargameUI(simHost);
}

export function handleDismissBattleResultsPopup() {
  if (remoteController.isRemoteWorkspaceActive()) {
    const ui = remoteController.getRemoteUiState();
    ui.battleResultsPopup = null;
    ui.battleOutcomeBanner = null;
    remoteController.syncRemoteWorkspace();
    return;
  }
  if (!simHost.state) return;
  simHost.state._battleResultsPopup = null;
  simHost.state._battleOutcomeBanner = null;
  simHost.state._dirty = true;
  syncWargameUI(simHost);
}

export function handleOpenLastBattleReport() {
  const isRemote = remoteController.isRemoteWorkspaceActive();
  const st = _activeState();
  const rpt = st && st.world && st.world.lastMilitaryCombatReport ? st.world.lastMilitaryCombatReport : null;
  if (!rpt) return;
  if (isRemote) {
    const ui = remoteController.getRemoteUiState();
    ui.battleOutcomeBanner = null;
    ui.battleResultsPopup = rpt;
    remoteController.syncRemoteWorkspace();
    return;
  }
  simHost.state._battleOutcomeBanner = null;
  simHost.state._battleResultsPopup = rpt;
  simHost.state._dirty = true;
  syncWargameUI(simHost);
}

export function handleCloseMilitaryTargetInspector() {
  if (remoteController.isRemoteWorkspaceActive()) {
    remoteController.getRemoteUiState().selectedMilitaryTargetId = null;
    remoteController.syncRemoteWorkspace();
    return;
  }
  if (!simHost.state) return;
  simHost.state._selectedMilitaryTargetId = null;
  simHost.state._dirty = true;
  syncWargameUI(simHost);
}

export function handleAssignArmyToTarget(armyId, targetId) {
  if (remoteController.isRemoteWorkspaceActive()) {
    return remoteController.dispatchRemoteCommand(
      COMMAND_TYPES.REDIRECT_ARMY,
      {},
      { armyId: armyId, targetId: targetId }
    ).then(function(res) {
      if (res && res.ok) {
        remoteController.setRemoteSelectedUnitId(armyId);
      } else {
        remoteController.syncRemoteWorkspace();
      }
      return res;
    });
  }
  if (!simHost.state || !simHost.state.world) return { ok: false };
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.REDIRECT_ARMY,
    payload: { armyId: armyId, targetId: targetId }
  });
  simHost.state._dirty = true;
  simHost.save();
  syncWargameUI(simHost);
  return res;
}

export function handleCloseDeployArmyModal() {
  if (remoteController.isRemoteWorkspaceActive()) {
    const ui = remoteController.getRemoteUiState();
    ui.deployArmyModalOpen = false;
    ui.pickingDeployHex = false;
    remoteController.syncRemoteWorkspace();
    return;
  }
  if (!simHost.state) return;
  simHost.state._deployArmyModalOpen = false;
  simHost.state._dirty = true;
  syncWargameUI(simHost);
}

export function handleSetDeployTargetCoord(axis, rawVal) {
  const v = Math.floor(Number(rawVal));
  if (!isFinite(v) || v < 0) return;
  if (remoteController.isRemoteWorkspaceActive()) {
    const ui = remoteController.getRemoteUiState();
    if (!ui.deployArmyDraft) return;
    if (axis === 'x') ui.deployArmyDraft.targetX = v;
    else if (axis === 'y') ui.deployArmyDraft.targetY = v;
    remoteController.syncRemoteWorkspace();
    return;
  }
  if (!simHost.state || !simHost.state._deployArmyDraft) return;
  if (axis === 'x') simHost.state._deployArmyDraft.targetX = v;
  else if (axis === 'y') simHost.state._deployArmyDraft.targetY = v;
  syncWargameUI(simHost);
}

export function handleSetDeployTroopQty(troopDefId, level, rawVal) {
  const isRemote = remoteController.isRemoteWorkspaceActive();
  const st = _activeState();
  const draft = isRemote ? remoteController.getRemoteUiState().deployArmyDraft : (st && st._deployArmyDraft);
  if (!st || !st.world || !draft) return;
  const city = (draft.homeCityId && st.world.cities && st.world.cities[draft.homeCityId]) || getPrimaryCity(st);
  if (!city) return;
  const maxAvail = getCityTroopCountAtLevel(st.world, city.id, troopDefId, level);
  const parsed = Math.floor(Number(rawVal));
  const clamped = isFinite(parsed) ? Math.max(0, Math.min(maxAvail, parsed)) : 0;
  draft.qtyByKey[troopDefId + ':' + level] = clamped;
  if (isRemote) {
    remoteController.syncRemoteWorkspace();
    return;
  }
  syncWargameUI(simHost);
}

export function handleToggleDeployStayDeployed(checked) {
  if (remoteController.isRemoteWorkspaceActive()) {
    const ui = remoteController.getRemoteUiState();
    if (!ui.deployArmyDraft) return;
    ui.deployArmyDraft.stayDeployed = Boolean(checked);
    remoteController.syncRemoteWorkspace();
    return;
  }
  if (!simHost.state || !simHost.state._deployArmyDraft) return;
  simHost.state._deployArmyDraft.stayDeployed = Boolean(checked);
  syncWargameUI(simHost);
}

export function handleConfirmDeployArmy() {
  const isRemote = remoteController.isRemoteWorkspaceActive();
  const st = _activeState();
  const draft = isRemote ? remoteController.getRemoteUiState().deployArmyDraft : (st && st._deployArmyDraft);
  if (!st || !st.world || !draft) return { ok: false };
  const city = (draft.homeCityId && st.world.cities && st.world.cities[draft.homeCityId]) || getPrimaryCity(st);
  const formationType = (isRemote || draft.targetId) ? 'army' : (draft.formationType === 'hero_party' ? 'hero_party' : 'army');

  if (formationType === 'hero_party') {
    const resHero = appCommandRouter.dispatchAsPlayer({
      type: COMMAND_TYPES.ORDER_UNIT_MARCH,
      payload: {
        unitId: draft.heroPartyId,
        targetX: draft.targetX,
        targetY: draft.targetY
      }
    });
    if (resHero && resHero.ok) {
      simHost.state._deployArmyModalOpen = false;
      simHost.state._pickingDeployHex = false;
    }
    simHost.state._dirty = true;
    simHost.save();
    syncWargameUI(simHost);
    return resHero;
  }

  const troops = [];
  const keys = Object.keys(draft.qtyByKey || {});
  for (let i = 0; i < keys.length; i++) {
    const qty = Math.floor(Number(draft.qtyByKey[keys[i]] || 0));
    if (qty <= 0) continue;
    const parts = keys[i].split(':');
    troops.push({ troopDefId: parts[0], level: parseInt(parts[1], 10) || 1, quantity: qty });
  }
  if (isRemote) {
    return remoteController.dispatchRemoteCommand(
      COMMAND_TYPES.DEPLOY_ARMY,
      city ? { cityId: city.id } : {},
      {
        homeCityId: city ? city.id : null,
        targetId: draft.targetId || null,
        targetX: draft.targetX,
        targetY: draft.targetY,
        stayDeployed: Boolean(draft.stayDeployed),
        troops: troops
      }
    ).then(function(res) {
      if (res && res.ok) {
        const ui = remoteController.getRemoteUiState();
        ui.deployArmyModalOpen = false;
        ui.pickingDeployHex = false;
        ui.deployArmyDraft = null;
        if (res.data && res.data.armyId) {
          remoteController.setRemoteSelectedUnitId(res.data.armyId);
        } else {
          remoteController.syncRemoteWorkspace();
        }
      }
      return res;
    });
  }
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.DEPLOY_ARMY,
    payload: {
      homeCityId: city ? city.id : null,
      targetId: draft.targetId || null,
      targetX: draft.targetX,
      targetY: draft.targetY,
      stayDeployed: Boolean(draft.stayDeployed),
      troops: troops
    }
  });
  if (res && res.ok) {
    simHost.state._deployArmyModalOpen = false;
    simHost.state._pickingDeployHex = false;
  }
  simHost.state._dirty = true;
  simHost.save();
  syncWargameUI(simHost);
  return res;
}

export function handleSelectOverworldUnit(unitId) {
  if (remoteController.isRemoteWorkspaceActive()) {
    remoteController.setRemoteSelectedUnitId(unitId);
    return;
  }
  if (!simHost.state || !simHost.state.world || !simHost.state.world.overworld) return;
  const ow = simHost.state.world.overworld;
  const found = (ow.units || []).find(function(u) { return u && u.alive && u.id === unitId; });
  if (found) {
    ow.selectedUnitId = found.id;
    simHost.state._dirty = true;
    syncWargameUI(simHost);
  }
}

export function handleReturnArmyHome(armyId) {
  if (remoteController.isRemoteWorkspaceActive()) {
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.RETURN_ARMY_HOME, {}, { armyId: armyId });
  }
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.RETURN_ARMY_HOME,
    payload: { armyId: armyId }
  });
  simHost.state._dirty = true;
  simHost.save();
  syncWargameUI(simHost);
  return res;
}

export function handleSetArmyReturnPolicy(armyId, stayDeployed) {
  if (remoteController.isRemoteWorkspaceActive()) {
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.SET_ARMY_RETURN_POLICY, {}, {
      armyId: armyId,
      stayDeployed: Boolean(stayDeployed)
    });
  }
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.SET_ARMY_RETURN_POLICY,
    payload: { armyId: armyId, stayDeployed: Boolean(stayDeployed) }
  });
  simHost.state._dirty = true;
  simHost.save();
  syncWargameUI(simHost);
  return res;
}

export function handleCancelTroopTraining(queueItemId) {
  const city = getPrimaryCity(_activeState());
  appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.CANCEL_TROOP_TRAINING,
    scope: city ? { cityId: city.id } : {},
    payload: { cityId: city ? city.id : undefined, queueItemId: queueItemId }
  });
  if (remoteController.isRemoteWorkspaceActive()) return;
  simHost.state._dirty = true;
  simHost.save();
  syncWargameUI(simHost);
}

export function handleDisbandTroops(troopGroupId, quantity) {
  appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.DISBAND_TROOPS,
    payload: { troopGroupId: troopGroupId, quantity: quantity }
  });
  simHost.state._dirty = true;
  simHost.save();
  syncWargameUI(simHost);
}

export function handleClaimTask(taskId) {
  if (remoteController.isRemoteWorkspaceActive()) {
    const rHost = remoteController.getActiveHost();
    const rState = rHost ? rHost.state : null;
    const activeCity = rState ? getPrimaryCity(rState) : null;
    const scope = (activeCity && activeCity.id) ? { cityId: activeCity.id } : {};
    return remoteController.dispatchRemoteCommand(
      COMMAND_TYPES.CLAIM_TASK_REWARD,
      scope,
      { taskId: taskId }
    );
  }
  appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.CLAIM_TASK_REWARD,
    payload: { taskId: taskId }
  });
  simHost.state._dirty = true;
  simHost.save();
  syncWargameUI(simHost);
}

export function handleOpenHeroSheet(heroId) {
  if (remoteController.isRemoteWorkspaceActive()) {
    const rHost = remoteController.getActiveHost();
    const rState = rHost ? rHost.state : null;
    if (!rState || !rState.world) return;
    const heroes = rState.world.heroes || [];
    let targetId = heroId || null;
    if (!targetId) {
      const sel = getSelectedOverworldUnit(rState);
      if (sel && sel.leaderHeroId) targetId = sel.leaderHeroId;
      else if (heroes.length > 0) targetId = heroes[0].id;
    }
    if (!targetId) return;
    const rUi = remoteController.getRemoteUiState();
    rUi.openHeroSheetId = targetId;
    rUi.confirmRetireHero = false;
    remoteController.syncRemoteWorkspace();
    return;
  }
  if (!simHost.state || !simHost.state.world) return;
  const heroes = simHost.state.world.heroes || [];
  let targetId = heroId || null;
  if (!targetId) {
    const sel = getSelectedOverworldUnit(simHost.state);
    if (sel && sel.leaderHeroId) targetId = sel.leaderHeroId;
    else if (heroes.length > 0) targetId = heroes[0].id;
  }
  if (!targetId) return;
  simHost.state._openHeroSheetId = targetId;
  simHost.state._confirmRetireHero = false;
  simHost.state._dirty = true;
  syncWargameUI(simHost);
}

export function handleCloseHeroSheet() {
  if (remoteController.isRemoteWorkspaceActive()) {
    const rUi = remoteController.getRemoteUiState();
    rUi.openHeroSheetId = null;
    rUi.confirmRetireHero = false;
    remoteController.syncRemoteWorkspace();
    return;
  }
  if (!simHost.state) return;
  delete simHost.state._openHeroSheetId;
  simHost.state._confirmRetireHero = false;
  simHost.state._dirty = true;
  syncWargameUI(simHost);
}

export function handleToggleRetireHeroConfirm() {
  if (remoteController.isRemoteWorkspaceActive()) {
    const rUi = remoteController.getRemoteUiState();
    rUi.confirmRetireHero = !rUi.confirmRetireHero;
    remoteController.syncRemoteWorkspace();
    return;
  }
  if (!simHost.state) return;
  simHost.state._confirmRetireHero = !simHost.state._confirmRetireHero;
  syncWargameUI(simHost);
}

export function handleEquipHeroItem(heroId, itemUid) {
  if (remoteController.isRemoteWorkspaceActive()) {
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.EQUIP_HERO_ITEM, {}, { heroId: heroId, itemUid: itemUid });
  }
  appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.EQUIP_HERO_ITEM,
    payload: { heroId: heroId, itemUid: itemUid }
  });
  simHost.state._dirty = true;
  simHost.save();
  syncWargameUI(simHost);
}

export function handleUnequipHeroItem(heroId, slot) {
  if (remoteController.isRemoteWorkspaceActive()) {
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.UNEQUIP_HERO_ITEM, {}, { heroId: heroId, slot: slot });
  }
  appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.UNEQUIP_HERO_ITEM,
    payload: { heroId: heroId, slot: slot }
  });
  simHost.state._dirty = true;
  simHost.save();
  syncWargameUI(simHost);
}

export function handleAutoEquipHero() {
  if (remoteController.isRemoteWorkspaceActive()) {
    const rUi = remoteController.getRemoteUiState();
    if (!rUi.openHeroSheetId) return;
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.AUTO_EQUIP_HERO, {}, { heroId: rUi.openHeroSheetId });
  }
  const heroId = simHost.state && simHost.state._openHeroSheetId;
  if (!heroId) return;
  appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.AUTO_EQUIP_HERO,
    payload: { heroId: heroId }
  });
  simHost.state._dirty = true;
  simHost.save();
  syncWargameUI(simHost);
}

function _getSelectedCityScope() {
  const activeHost = remoteController.getActiveHost();
  const city = getPrimaryCity(activeHost ? activeHost.state : simHost.state);
  return city ? { cityId: city.id } : {};
}

export function handleDepositToCityStorage(heroId, itemUid) {
  if (remoteController.isRemoteWorkspaceActive()) {
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.DEPOSIT_TO_CITY_STORAGE, _getSelectedCityScope(), { heroId: heroId, itemUid: itemUid });
  }
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.DEPOSIT_TO_CITY_STORAGE,
    scope: _getSelectedCityScope(),
    payload: { heroId: heroId, itemUid: itemUid }
  });
  simHost.state._dirty = true;
  if (res && res.ok) simHost.save();
  syncWargameUI(simHost);
  return res;
}

export function handleWithdrawFromCityStorage(heroId, itemUid) {
  if (remoteController.isRemoteWorkspaceActive()) {
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.WITHDRAW_FROM_CITY_STORAGE, _getSelectedCityScope(), { heroId: heroId, itemUid: itemUid });
  }
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.WITHDRAW_FROM_CITY_STORAGE,
    scope: _getSelectedCityScope(),
    payload: { heroId: heroId, itemUid: itemUid }
  });
  simHost.state._dirty = true;
  if (res && res.ok) simHost.save();
  syncWargameUI(simHost);
  return res;
}

export function handleDumpHeroBagToCity() {
  if (remoteController.isRemoteWorkspaceActive()) {
    const rUi = remoteController.getRemoteUiState();
    if (!rUi.openHeroSheetId) return;
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.DUMP_HERO_BAG_TO_CITY, _getSelectedCityScope(), { heroId: rUi.openHeroSheetId });
  }
  const heroId = simHost.state && simHost.state._openHeroSheetId;
  if (!heroId) return;
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.DUMP_HERO_BAG_TO_CITY,
    scope: _getSelectedCityScope(),
    payload: { heroId: heroId }
  });
  simHost.state._dirty = true;
  if (res && res.ok) simHost.save();
  syncWargameUI(simHost);
  return res;
}

export function handleSetOverallLeader(heroId) {
  if (remoteController.isRemoteWorkspaceActive()) {
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.SET_OVERALL_LEADER, {}, { heroId: heroId });
  }
  appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.SET_OVERALL_LEADER,
    payload: { heroId: heroId }
  });
  simHost.state._dirty = true;
  simHost.save();
  syncWargameUI(simHost);
}

export function handleDismissHero(heroId) {
  if (remoteController.isRemoteWorkspaceActive()) {
    const rUi = remoteController.getRemoteUiState();
    const scope = _getSelectedCityScope();
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.DISMISS_HERO, scope, {
      heroId: heroId,
      confirmCancelTraining: Boolean(rUi.confirmRetireHero)
    }).then(function(res) {
      if (res && res.ok && rUi.openHeroSheetId === heroId) {
        rUi.openHeroSheetId = null;
      }
      rUi.confirmRetireHero = false;
      remoteController.syncRemoteWorkspace();
      return res;
    });
  }
  appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.DISMISS_HERO,
    payload: {
      heroId: heroId,
      confirmCancelTraining: Boolean(simHost.state && simHost.state._confirmRetireHero)
    }
  });
  if (simHost.state && simHost.state._openHeroSheetId === heroId) {
    delete simHost.state._openHeroSheetId;
  }
  if (simHost.state) {
    simHost.state._confirmRetireHero = false;
  }
  simHost.state._dirty = true;
  simHost.save();
  syncWargameUI(simHost);
}

const _rawDispatchAsPlayer = appCommandRouter.dispatchAsPlayer;
const remoteController = createRemoteWorkspaceController({
  syncWargameUI: syncWargameUI,
  renderCityIsoCanvas: renderCityIsoCanvas,
  renderWargameOverworldCanvas: renderWargameOverworldCanvas,
  spawnOverworldCasualtyFloaters: spawnOverworldCasualtyFloaters,
  renderResearchHubModal: function(host) { renderProgressionModals(host); },
  renderTrainingHubModal: function(host) { renderProgressionModals(host); },
  getLocalSimHost: function() { return simHost; },
  dispatchLocalCommand: function(req) { return _rawDispatchAsPlayer(req); }
});

let activeRemotePracticeSession = null;
let remotePracticeActionInFlight = false;

function _applyRemotePracticeSessionSnapshot(sessionObj) {
  if (!sessionObj || !sessionObj.sessionId) return false;
  activeRemotePracticeSession = sessionObj;
  const dng = sessionObj.dungeon ? JSON.parse(JSON.stringify(sessionObj.dungeon)) : null;
  if (dng && dng.floors && !dng.floors[1] && dng.floors['1']) {
    dng.floors[1] = dng.floors['1'];
  }
  if (!gameState.dungeons || typeof gameState.dungeons !== 'object') {
    gameState.dungeons = {};
  }
  if (dng) {
    gameState.dungeons[dng.id] = dng;
    gameState.activeDungeonId = dng.id;
    gameState.dungeon = dng;
  }
  gameState.hero = sessionObj.hero ? JSON.parse(JSON.stringify(sessionObj.hero)) : null;
  gameState.practiceSession = sessionObj.practiceSession ? JSON.parse(JSON.stringify(sessionObj.practiceSession)) : null;
  gameState.turn = Number(sessionObj.turn || 0);
  gameState.inGuild = false;
  gameState.wargameSession = null;
  if (typeof updateFOV === 'function') updateFOV();
  syncIntegratedDungeonHud();
  return true;
}

function _mountRemotePracticeSession(sessionObj) {
  if (!_applyRemotePracticeSessionSnapshot(sessionObj)) return false;
  if (!appContext.isDungeonInitialized()) {
    wireIntegratedDungeonCallbacksOnce();
  }
  appContext.setContext(APP_CONTEXTS.DUNGEON);
  if (typeof updateFOV === 'function') updateFOV();
  syncIntegratedDungeonHud();
  return true;
}

function _unmountRemotePracticeSession(returnFacilityId) {
  activeRemotePracticeSession = null;
  remotePracticeActionInFlight = false;
  gameState.practiceSession = null;
  gameState.inGuild = true;
  appContext.setContext(APP_CONTEXTS.STRATEGY);
  const rUi = remoteController.getRemoteUiState();
  rUi.activeView = WARGAME_VIEWS.GUILD;
  rUi.openFacilityId = returnFacilityId || rUi.trainingSourceFacilityId || 'fighters_guild';
  remoteController.syncRemoteWorkspace();
}

export function handleResumeRemotePracticeSession(sessionId) {
  if (!remoteController.isRemoteWorkspaceActive()) return { ok: false, reason: 'not_remote' };
  const adapter = remoteController.getRemoteAdapter();
  const snap = adapter ? adapter.getSnapshot() : null;
  const list = (snap && Array.isArray(snap.practiceSessions)) ? snap.practiceSessions : [];
  const target = sessionId
    ? list.find(function(s) { return s && s.sessionId === sessionId && s.status === 'active'; })
    : list.find(function(s) { return s && s.status === 'active'; });
  if (!target) return { ok: false, reason: 'practice_session_not_found' };
  const rUi = remoteController.getRemoteUiState();
  rUi.trainingHubOpen = false;
  const modalEl = document.getElementById('wgTrainingModal');
  if (modalEl) modalEl.classList.add('hidden');
  _mountRemotePracticeSession(target);
  const psInfo = target.practiceSession || {};
  appendUnifiedDungeonLog('Resumed Guild Practice Hall for ' + (psInfo.courseName || target.courseId) + ' (' + (psInfo.progress || 0) + '/' + (psInfo.target || 1) + ').', 'gold');
  return { ok: true, sessionId: target.sessionId, session: target };
}

appCommandRouter.dispatchAsPlayer = function(req) {
  if (remoteController.isRemoteWorkspaceActive()) {
    const r = req || {};
    if (r.type === COMMAND_TYPES.SELECT_CITY) {
      const cid = r.payload && r.payload.cityId;
      remoteController.selectRemoteCity(cid);
      return { ok: true, code: 'OK', data: { cityId: cid } };
    }
    if (r.type === COMMAND_TYPES.SELECT_CITY_PLOT) {
      const rUi = remoteController.getRemoteUiState();
      rUi.selectedPlotIndex = (r.payload && typeof r.payload.plotIndex === 'number') ? r.payload.plotIndex : null;
      remoteController.syncRemoteWorkspace();
      return { ok: true, code: 'OK', data: { plotIndex: rUi.selectedPlotIndex } };
    }
    if (r.type === COMMAND_TYPES.SWITCH_VIEW) {
      const rUi = remoteController.getRemoteUiState();
      const targetView = r.payload && r.payload.view;
      if (targetView === WARGAME_VIEWS.CITY || targetView === WARGAME_VIEWS.GUILD || targetView === WARGAME_VIEWS.OVERWORLD) {
        rUi.activeView = targetView;
        if (targetView === WARGAME_VIEWS.CITY || targetView === WARGAME_VIEWS.OVERWORLD) {
          rUi.openFacilityId = null;
        }
        if (targetView === WARGAME_VIEWS.OVERWORLD) {
          const rHost = remoteController.getActiveHost();
          const rState = rHost ? rHost.state : null;
          const rUnit = rState ? getSelectedOverworldUnit(rState) : null;
          const rCity = (rState && rState.world && rState.world.activeCityId && rState.world.cities)
            ? rState.world.cities[rState.world.activeCityId]
            : null;
          if (rUnit) {
            centerOverworldOnOffset(rUnit.x, rUnit.y);
          } else if (rCity && typeof rCity.x === 'number' && typeof rCity.y === 'number') {
            centerOverworldOnOffset(rCity.x, rCity.y);
          }
          const adapter = remoteController.getRemoteAdapter();
          if (adapter && typeof adapter.loadOverworld === 'function') {
            adapter.loadOverworld().then(function() {
              remoteController.syncRemoteWorkspace();
            });
          }
        }
        remoteController.syncRemoteWorkspace();
        return { ok: true, code: 'OK', data: { view: targetView } };
      }
      return { ok: false, code: 'REMOTE_DEFERRED', reason: 'Requested view is deferred in Online Authoritative Mode.' };
    }
    if (isRemoteAuthoritativeCommand(r.type)) {
      remoteController.dispatchRemoteCommand(r.type, r.scope, r.payload);
      return { ok: true, code: 'PENDING_REMOTE', data: null };
    }
    if (activeRemotePracticeSession && activeRemotePracticeSession.sessionId && String(r.type || '').indexOf('DNG_') === 0) {
      if (remotePracticeActionInFlight) {
        return { ok: false, code: 'ACTION_IN_FLIGHT', reason: 'A practice action is already in flight.' };
      }
      if (r.type === DUNGEON_COMMAND_TYPES.USE_STAIRS || r.type === DUNGEON_COMMAND_TYPES.SURFACE_EXIT) {
        handleExitPracticeHall();
        return { ok: true, code: 'PENDING_REMOTE', data: { exiting: true } };
      }
      remotePracticeActionInFlight = true;
      const sessId = activeRemotePracticeSession.sessionId;
      const expVer = activeRemotePracticeSession.version;
      remoteController.dispatchPracticeAction(sessId, {
        type: r.type,
        expectedVersion: expVer,
        payload: r.payload || {}
      }).then(function(res) {
        remotePracticeActionInFlight = false;
        if (res && res.ok && res.data && res.data.session) {
          const prevProg = (activeRemotePracticeSession && activeRemotePracticeSession.practiceSession)
            ? Number(activeRemotePracticeSession.practiceSession.progress || 0)
            : 0;
          _applyRemotePracticeSessionSnapshot(res.data.session);
          const nextPs = res.data.session.practiceSession || {};
          if (Number(nextPs.progress || 0) > prevProg) {
            if (nextPs.qualified) {
              appendUnifiedDungeonLog('Qualification complete (' + nextPs.progress + '/' + nextPs.target + ')! Exit Practice Hall to permanently learn this skill.', 'gold');
            } else {
              appendUnifiedDungeonLog('Practice progress: ' + nextPs.progress + '/' + nextPs.target + ' (' + (nextPs.objectiveLabel || '') + ').', 'info');
            }
          }
        } else if (res && res.code === 'STALE_SESSION_VERSION' && res.data && res.data.session) {
          _applyRemotePracticeSessionSnapshot(res.data.session);
          appendUnifiedDungeonLog('Practice Hall state changed in another tab; resynced without resubmitting.', 'info');
        } else if (res && res.code === 'SESSION_NOT_ACTIVE') {
          const fallbackFac = (activeRemotePracticeSession && activeRemotePracticeSession.practiceSession && activeRemotePracticeSession.practiceSession.returnFacilityId) || 'fighters_guild';
          _unmountRemotePracticeSession(fallbackFac);
          remoteController.loadPracticeSessions();
        } else if (res && res.reason) {
          appendUnifiedDungeonLog(res.reason, 'bad');
        }
      }).catch(function() {
        remotePracticeActionInFlight = false;
      });
      return { ok: true, code: 'PENDING_REMOTE', data: null };
    }
    return { ok: false, code: 'REMOTE_DEFERRED', reason: 'Action "' + String(r.type || '') + '" is deferred in Online Authoritative Mode.' };
  }
  return _rawDispatchAsPlayer(req);
};

export function handleOpenFacilityModal(buildingId, plotIndex) {
  if (remoteController.isRemoteWorkspaceActive()) {
    if (!buildingId || !CITY_BUILDINGS_CATALOG[buildingId]) return;
    const rUi = remoteController.getRemoteUiState();
    rUi.openFacilityId = buildingId;
    rUi.facilityTab = null;
    rUi.activeView = WARGAME_VIEWS.GUILD;
    remoteController.syncRemoteWorkspace();
    return;
  }
  if (!simHost.state || !buildingId || !CITY_BUILDINGS_CATALOG[buildingId]) return;
  simHost.state._openFacilityId = buildingId;
  simHost.state._openFacilityPlotIndex = (typeof plotIndex === 'number' && !isNaN(plotIndex)) ? plotIndex : null;
  simHost.state._facilityTab = null;
  simHost.state._showFacilityInfo = false;
  simHost.state._showBuildingLevels = false;
  simHost.state._confirmFacilityDemolish = false;
  simHost.state._plotPopupOpen = false;
  simHost.state.activeView = WARGAME_VIEWS.GUILD;
  simHost.state._dirty = true;
  syncWargameUI(simHost);
}

export function handleToggleBuildingLevels() {
  if (!simHost.state) return;
  simHost.state._showBuildingLevels = !simHost.state._showBuildingLevels;
  if (simHost.state._showBuildingLevels) {
    simHost.state._showFacilityInfo = false;
    simHost.state._confirmFacilityDemolish = false;
  }
  syncWargameUI(simHost);
}

export function handleSwitchFacilityTab(tabId) {
  if (remoteController.isRemoteWorkspaceActive()) {
    const rUi = remoteController.getRemoteUiState();
    rUi.facilityTab = tabId || null;
    remoteController.syncRemoteWorkspace();
    return;
  }
  if (!simHost.state) return;
  simHost.state._facilityTab = tabId || null;
  syncWargameUI(simHost);
}

export function handleToggleFacilityInfo() {
  if (!simHost.state) return;
  simHost.state._showFacilityInfo = !simHost.state._showFacilityInfo;
  if (simHost.state._showFacilityInfo) simHost.state._confirmFacilityDemolish = false;
  syncWargameUI(simHost);
}

export function handleToggleFacilityDemolishConfirm() {
  if (!simHost.state) return;
  simHost.state._confirmFacilityDemolish = !simHost.state._confirmFacilityDemolish;
  if (simHost.state._confirmFacilityDemolish) simHost.state._showFacilityInfo = false;
  syncWargameUI(simHost);
}

export function handleOpenScreenInfo() {
  if (!simHost.state) return;
  simHost.state._showScreenInfo = true;
  syncWargameUI(simHost);
}

export function handleCloseScreenInfo() {
  if (!simHost.state) return;
  simHost.state._showScreenInfo = false;
  syncWargameUI(simHost);
}

export function handleToggleMobileDrawer(side) {
  if (!simHost.state) return;
  simHost.state._mobileDrawer = (simHost.state._mobileDrawer === side) ? null : side;
  syncWargameUI(simHost);
}

export function handleToggleMobilePreview() {
  if (!simHost.state) return;
  simHost.state._mobilePreview = !simHost.state._mobilePreview;
  if (!simHost.state._mobilePreview) {
    simHost.state._mobileDrawer = null;
  }
  syncWargameUI(simHost);
}

export function handleToggleCityProjection() {
  if (remoteController.isRemoteWorkspaceActive()) {
    const rUi = remoteController.getRemoteUiState();
    rUi.cityViewMode = (rUi.cityViewMode === 'flat') ? 'iso' : 'flat';
    remoteController.syncRemoteWorkspace();
    return;
  }
  if (!simHost.state) return;
  simHost.state._cityViewMode = (simHost.state._cityViewMode === 'flat') ? 'iso' : 'flat';
  syncWargameUI(simHost);
}

export function handleCloseFacilityModal() {
  if (remoteController.isRemoteWorkspaceActive()) {
    const rUi = remoteController.getRemoteUiState();
    rUi.openFacilityId = null;
    rUi.facilityTab = null;
    rUi.activeView = WARGAME_VIEWS.CITY;
    remoteController.syncRemoteWorkspace();
    return;
  }
  if (!simHost.state) return;
  delete simHost.state._openFacilityId;
  simHost.state._confirmFacilityDemolish = false;
  simHost.state._showFacilityInfo = false;
  simHost.state._facilityTab = null;
  simHost.state._dirty = true;
  syncWargameUI(simHost);
}

export function handleSmeltIngots(batches) {
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.SMELT_INGOTS,
    scope: _getSelectedCityScope(),
    payload: { batches: batches || 1 }
  });
  if (res && res.ok && res.data && res.data.queueItem) {
    const qi = res.data.queueItem;
    simHost.state._smelteryFeedback = {
      ok: true,
      text: qi.status === 'active'
        ? ('Started ' + qi.recipeName + ' (' + qi.batches + 'x) in local crafting queue.')
        : (qi.status === 'blocked'
          ? ('Queued ' + qi.recipeName + ' (blocked: ' + (qi.blockedReason || 'waiting on inputs') + ').')
          : ('Queued ' + qi.recipeName + ' (' + qi.batches + 'x) in local crafting queue.'))
    };
  } else {
    simHost.state._smelteryFeedback = {
      ok: false,
      text: (res && (res.reason || res.error)) || 'Could not smelt ingots.'
    };
  }
  simHost.state._dirty = true;
  if (res && res.ok) simHost.save();
  syncWargameUI(simHost);
  return res;
}

export function handleQueueCrafting(recipeId, batches) {
  const city = getPrimaryCity(_activeState());
  const scope = city ? { cityId: city.id } : _getSelectedCityScope();
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.QUEUE_CRAFTING,
    scope: scope,
    payload: { cityId: scope.cityId || undefined, recipeId: recipeId || 'smelt_ingots', batches: batches || 1 }
  });
  if (remoteController.isRemoteWorkspaceActive()) return res;
  if (res && res.ok && res.data && res.data.queueItem) {
    const qi = res.data.queueItem;
    const stText = qi.status === 'active'
      ? 'Started smelting batch (' + qi.batches + 'x)'
      : (qi.status === 'blocked' ? ('Queued [BLOCKED]: ' + (qi.blockedReason || 'Waiting for materials')) : ('Queued batch (' + qi.batches + 'x)'));
    simHost.state._smelteryFeedback = { ok: true, text: stText + '.' };
  } else {
    simHost.state._smelteryFeedback = { ok: false, text: (res && (res.reason || res.error)) || 'Could not queue crafting.' };
  }
  simHost.state._dirty = true;
  if (res && res.ok) simHost.save();
  syncWargameUI(simHost);
  return res;
}

export function handleCancelCrafting(queueItemId, explicitCityId) {
  const city = getPrimaryCity(_activeState());
  const scope = (typeof explicitCityId === 'string' && explicitCityId.trim())
    ? { cityId: explicitCityId.trim() }
    : (city ? { cityId: city.id } : _getSelectedCityScope());
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.CANCEL_CRAFTING,
    scope: scope,
    payload: { cityId: scope.cityId || undefined, queueItemId: queueItemId }
  });
  if (remoteController.isRemoteWorkspaceActive()) return res;
  simHost.state._smelteryFeedback = (res && res.ok)
    ? { ok: true, text: 'Cancelled crafting job.' }
    : { ok: false, text: (res && (res.reason || res.error)) || 'Could not cancel crafting job.' };
  simHost.state._dirty = true;
  if (res && res.ok) simHost.save();
  syncWargameUI(simHost);
  return res;
}

export function handleReorderCraftingQueue(queueItemId, direction, explicitCityId) {
  const city = getPrimaryCity(_activeState());
  const scope = (typeof explicitCityId === 'string' && explicitCityId.trim())
    ? { cityId: explicitCityId.trim() }
    : (city ? { cityId: city.id } : _getSelectedCityScope());
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.REORDER_CRAFTING_QUEUE,
    scope: scope,
    payload: { cityId: scope.cityId || undefined, queueItemId: queueItemId, direction: direction || 'up' }
  });
  if (remoteController.isRemoteWorkspaceActive()) return res;
  if (res && res.ok) {
    simHost.state._dirty = true;
    simHost.save();
  }
  syncWargameUI(simHost);
  return res;
}

export function handleBrewProvision(kind) {
  if (remoteController.isRemoteWorkspaceActive()) {
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.BREW_PROVISION, _getSelectedCityScope(), { kind: kind || 'potions' }).then(function(res) {
      const rUi = remoteController.getRemoteUiState();
      rUi.provisionFeedback = (res && res.ok)
        ? { ok: true, text: 'Added 1 ' + (kind === 'recalls' ? 'Astral Recall Scroll' : 'Healing Tonic') + ' to City Provisions.' }
        : { ok: false, text: (res && (res.reason || (res.error && res.error.reason))) || 'Could not brew provision.' };
      remoteController.syncRemoteWorkspace();
      return res;
    });
  }
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.BREW_PROVISION,
    scope: _getSelectedCityScope(),
    payload: { kind: kind || 'potions' }
  });
  simHost.state._provisionFeedback = (res && res.ok)
    ? { ok: true, text: 'Added 1 ' + (kind === 'recalls' ? 'Astral Recall Scroll' : 'Healing Tonic') + ' to City Provisions.' }
    : { ok: false, text: (res && (res.reason || res.error)) || 'Could not brew provision.' };
  simHost.state._dirty = true;
  if (res && res.ok) simHost.save();
  syncWargameUI(simHost);
  return res;
}

export function handleTransferCityProvision(heroId, kind, quantity, direction) {
  const qty = Number(quantity);
  if (remoteController.isRemoteWorkspaceActive()) {
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.TRANSFER_CITY_PROVISION, _getSelectedCityScope(), {
      heroId: heroId,
      kind: kind || 'potions',
      quantity: isFinite(qty) ? qty : 1,
      direction: direction === 'to_city' ? 'to_city' : 'to_hero'
    }).then(function(res) {
      const rUi = remoteController.getRemoteUiState();
      const d = res && res.ok && res.data && res.data.data ? res.data.data : null;
      rUi.provisionFeedback = d
        ? {
            ok: true,
            text: d.direction === 'to_city'
              ? ('Returned ' + d.quantity + '× ' + d.itemName + ' to City Provisions (City: ' + d.cityRemaining + ', Hero: ' + d.heroTotal + ').')
              : ('Issued ' + d.quantity + '× ' + d.itemName + ' to Hero (City: ' + d.cityRemaining + ', Hero: ' + d.heroTotal + ').')
          }
        : { ok: false, text: (res && (res.reason || (res.error && res.error.reason))) || 'Could not transfer provisions.' };
      remoteController.syncRemoteWorkspace();
      return res;
    });
  }
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.TRANSFER_CITY_PROVISION,
    scope: _getSelectedCityScope(),
    payload: {
      heroId: heroId,
      kind: kind || 'potions',
      quantity: isFinite(qty) ? qty : 1,
      direction: direction === 'to_city' ? 'to_city' : 'to_hero'
    }
  });
  if (res && res.ok && res.data) {
    const d = res.data;
    simHost.state._provisionFeedback = {
      ok: true,
      text: d.direction === 'to_city'
        ? ('Returned ' + d.quantity + '× ' + d.itemName + ' to City Provisions (City: ' + d.cityRemaining + ', Hero: ' + d.heroTotal + ').')
        : ('Issued ' + d.quantity + '× ' + d.itemName + ' to Hero (City: ' + d.cityRemaining + ', Hero: ' + d.heroTotal + ').')
    };
    simHost.save();
  } else {
    simHost.state._provisionFeedback = {
      ok: false,
      text: (res && (res.reason || res.error)) || 'Could not transfer provisions.'
    };
  }
  simHost.state._dirty = true;
  syncWargameUI(simHost);
  return res;
}

export function handleSelectForgeSlot(slot) {
  if (remoteController.isRemoteWorkspaceActive()) {
    remoteController.getRemoteUiState().selectedForgeSlot = slot || 'weapon';
    remoteController.syncRemoteWorkspace();
    return;
  }
  simHost.state._selectedForgeSlot = slot || 'weapon';
  simHost.state._dirty = true;
  syncWargameUI(simHost);
}

export function handleSelectTemperOwner(ownerKey) {
  if (remoteController.isRemoteWorkspaceActive()) {
    remoteController.getRemoteUiState().selectedTemperOwner = ownerKey || 'vault';
    remoteController.syncRemoteWorkspace();
    return;
  }
  simHost.state._selectedTemperOwner = ownerKey || 'vault';
  simHost.state._dirty = true;
  syncWargameUI(simHost);
}

export function handleForgeEquipment(slot) {
  if (remoteController.isRemoteWorkspaceActive()) {
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.FORGE_EQUIPMENT, _getSelectedCityScope(), { slot: slot || 'weapon' }).then(function(res) {
      const rUi = remoteController.getRemoteUiState();
      const item = res && res.ok && res.data && res.data.data ? res.data.data.item : null;
      rUi.forgeFeedback = item
        ? { ok: true, text: 'Forged ' + item.name + ' -> delivered to City Vault Storage (open Hero Sheet -> Take -> Equip).' }
        : { ok: false, text: (res && (res.reason || (res.error && res.error.reason))) || 'Could not forge item.' };
      remoteController.syncRemoteWorkspace();
      return res;
    });
  }
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.FORGE_EQUIPMENT,
    scope: _getSelectedCityScope(),
    payload: { slot: slot || 'weapon' }
  });
  simHost.state._forgeFeedback = (res && res.ok && res.data && res.data.item)
    ? { ok: true, text: 'Forged ' + res.data.item.name + ' -> delivered to City Vault Storage (open Hero Sheet -> Take -> Equip).' }
    : { ok: false, text: (res && (res.reason || res.error)) || 'Could not forge item.' };
  simHost.state._dirty = true;
  if (res && res.ok) simHost.save();
  syncWargameUI(simHost);
  return res;
}

export function handleTemperEquipment(itemUid, source, heroId) {
  if (remoteController.isRemoteWorkspaceActive()) {
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.TEMPER_EQUIPMENT, _getSelectedCityScope(), {
      itemUid: itemUid,
      source: source || 'vault',
      heroId: heroId || null
    }).then(function(res) {
      const rUi = remoteController.getRemoteUiState();
      const d = res && res.ok && res.data && res.data.data ? res.data.data : null;
      rUi.forgeFeedback = (d && d.item)
        ? { ok: true, text: 'Tempered ' + d.item.name + ' to +' + d.temperRank + ' (' + d.statLabel + ' ' + d.prevStat + ' → ' + d.nextStat + ').' }
        : { ok: false, text: (res && (res.reason || (res.error && res.error.reason))) || 'Could not temper item.' };
      remoteController.syncRemoteWorkspace();
      return res;
    });
  }
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.TEMPER_EQUIPMENT,
    scope: _getSelectedCityScope(),
    payload: {
      itemUid: itemUid,
      source: source || 'vault',
      heroId: heroId || null
    }
  });
  simHost.state._forgeFeedback = (res && res.ok && res.data && res.data.item)
    ? { ok: true, text: 'Tempered ' + res.data.item.name + ' to +' + res.data.temperRank + ' (' + res.data.statLabel + ' ' + res.data.prevStat + ' → ' + res.data.nextStat + ').' }
    : { ok: false, text: (res && (res.reason || res.error)) || 'Could not temper item.' };
  simHost.state._dirty = true;
  if (res && res.ok) simHost.save();
  syncWargameUI(simHost);
  return res;
}

export function handlePunchSocket(itemUid) {
  if (remoteController.isRemoteWorkspaceActive()) {
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.PUNCH_SOCKET, _getSelectedCityScope(), { itemUid: itemUid });
  }
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.PUNCH_SOCKET,
    scope: _getSelectedCityScope(),
    payload: { itemUid: itemUid }
  });
  simHost.state._dirty = true;
  if (res && res.ok) simHost.save();
  syncWargameUI(simHost);
  return res;
}

export function handleSocketCityGem(itemUid, gemId) {
  if (remoteController.isRemoteWorkspaceActive()) {
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.SOCKET_CITY_GEM, _getSelectedCityScope(), { itemUid: itemUid, gemId: gemId || 'ruby' });
  }
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.SOCKET_CITY_GEM,
    scope: _getSelectedCityScope(),
    payload: { itemUid: itemUid, gemId: gemId || 'ruby' }
  });
  simHost.state._dirty = true;
  if (res && res.ok) simHost.save();
  syncWargameUI(simHost);
  return res;
}

export function handleUnsocketCityGem(itemUid) {
  if (remoteController.isRemoteWorkspaceActive()) {
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.UNSOCKET_CITY_GEM, _getSelectedCityScope(), { itemUid: itemUid });
  }
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.UNSOCKET_CITY_GEM,
    scope: _getSelectedCityScope(),
    payload: { itemUid: itemUid }
  });
  simHost.state._dirty = true;
  if (res && res.ok) simHost.save();
  syncWargameUI(simHost);
  return res;
}

export function handleAssignHeroToParty(partyId, heroId) {
  if (remoteController.isRemoteWorkspaceActive()) {
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.ASSIGN_HERO_TO_PARTY, _getSelectedCityScope(), { partyId: partyId, heroId: heroId });
  }
  appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.ASSIGN_HERO_TO_PARTY,
    payload: { partyId: partyId, heroId: heroId }
  });
  simHost.state._dirty = true;
  simHost.save();
  syncWargameUI(simHost);
}

export function handleSelectPartyByHero(heroId) {
  if (remoteController.isRemoteWorkspaceActive()) {
    const rHost = remoteController.getActiveHost();
    const rState = rHost ? rHost.state : null;
    const ow = rState && rState.world ? rState.world.overworld : null;
    if (!ow) return;
    const pUnit = (ow.units || []).find(function(u) { return u && u.leaderHeroId === heroId && u.alive !== false; });
    if (pUnit) {
      const rUi = remoteController.getRemoteUiState();
      rUi.selectedUnitId = pUnit.id;
      rUi.activeView = WARGAME_VIEWS.OVERWORLD;
      rUi.openFacilityId = null;
      centerOverworldOnOffset(pUnit.x, pUnit.y);
      remoteController.syncRemoteWorkspace();
    }
    return;
  }
  if (!simHost.state.world || !simHost.state.world.overworld) return;
  const ow = simHost.state.world.overworld;
  const pUnit = (ow.units || []).find(function(u) { return u.leaderHeroId === heroId && u.alive; });
  if (pUnit) {
    ow.selectedUnitId = pUnit.id;
    simHost.state.activeView = WARGAME_VIEWS.OVERWORLD;
    simHost.state._dirty = true;
    syncWargameUI(simHost);
  }
}

export function handleMarchToDungeon(poiId) {
  if (remoteController.isRemoteWorkspaceActive()) return;
  const selUnit = getSelectedOverworldUnit(simHost.state);
  if (!selUnit) return;
  appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.MARCH_TO_DUNGEON,
    payload: { unitId: selUnit.id, poiId: poiId }
  });
  simHost.state._dirty = true;
  simHost.save();
  syncWargameUI(simHost);
}

export function handleReturnToCity() {
  if (remoteController.isRemoteWorkspaceActive()) {
    const rHost = remoteController.getActiveHost();
    const rState = rHost ? rHost.state : null;
    const selUnit = rState ? getSelectedOverworldUnit(rState) : null;
    const city = rState ? getPrimaryCity(rState) : null;
    if (!selUnit || !city) return;
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.ORDER_UNIT_MARCH, {}, {
      unitId: selUnit.id,
      targetX: city.x,
      targetY: city.y,
      intent: 'move'
    });
  }
  const selUnit = getSelectedOverworldUnit(simHost.state);
  const city = getPrimaryCity(simHost.state);
  if (!selUnit || !city) return;
  appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.ORDER_UNIT_MARCH,
    payload: {
      unitId: selUnit.id,
      targetX: city.x,
      targetY: city.y,
      intent: 'return_city',
      targetCityId: city.id
    }
  });
  simHost.state._dirty = true;
  simHost.save();
  syncWargameUI(simHost);
}

export function handleExitDungeonToSurface(unitId) {
  if (remoteController.isRemoteWorkspaceActive()) {
    return { ok: false, code: 'REMOTE_DEFERRED', reason: 'Dungeon delving is deferred in Online Authoritative Mode.' };
  }
  appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.EXIT_DUNGEON_TO_SURFACE,
    payload: { unitId: unitId || null }
  });
  simHost.state._dirty = true;
  simHost.save();
  syncWargameUI(simHost);
}

export function handleMarketTrade(resourceId, side) {
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.MARKET_TRADE,
    scope: _getSelectedCityScope(),
    payload: { resourceId: resourceId, side: side }
  });
  simHost.state._marketFeedback = {
    ok: false,
    text: (res && (res.reason || res.error)) || 'Bulk resource trading is disabled at the Market.'
  };
  simHost.state._dirty = true;
  syncWargameUI(simHost);
  return res;
}

function _getActiveMerchantUiContext() {
  const scope = _getSelectedCityScope();
  const isRemote = remoteController.isRemoteWorkspaceActive();
  const activeHost = isRemote ? remoteController.getActiveHost() : simHost;
  const activeState = activeHost && activeHost.state ? activeHost.state : null;
  const city = (activeState && activeState.world && activeState.world.cities && scope.cityId)
    ? activeState.world.cities[scope.cityId]
    : null;
  const merchantId = (activeState && activeState._merchantUi && activeState._merchantUi.merchantId)
    ? activeState._merchantUi.merchantId
    : 'market_equipment_merchant';
  if (isRemote) {
    const rUi = remoteController.getRemoteUiState();
    const proxyHost = { state: Object.assign({}, activeState, { _merchantUi: rUi.merchantUi || null }) };
    const ctx = ensureMerchantUiState(proxyHost, city, getMerchantConfig(merchantId));
    rUi.merchantUi = ctx.ui;
    return { scope: scope, city: city, ui: ctx.ui, activeHero: ctx.activeHero, merchantId: merchantId, isRemote: true };
  }
  const ctx = ensureMerchantUiState(simHost, city, getMerchantConfig(merchantId));
  return { scope: scope, city: city, ui: ctx.ui, activeHero: ctx.activeHero, merchantId: merchantId, isRemote: false };
}

export function handleMerchantSetTab(tab) {
  const ctx = _getActiveMerchantUiContext();
  ctx.ui.tab = (tab === 'sell') ? 'sell' : 'buy';
  ctx.ui.inspectRef = null;
  if (ctx.isRemote) { remoteController.syncRemoteWorkspace(); return; }
  simHost.state._dirty = true;
  syncWargameUI(simHost);
}

export function handleMerchantSetFilter(filterKey) {
  const ctx = _getActiveMerchantUiContext();
  ctx.ui.filter = filterKey || 'all';
  if (ctx.isRemote) { remoteController.syncRemoteWorkspace(); return; }
  simHost.state._dirty = true;
  syncWargameUI(simHost);
}

export function handleMerchantSetSort(sortKey) {
  const ctx = _getActiveMerchantUiContext();
  ctx.ui.sortBy = sortKey || 'type';
  if (ctx.isRemote) { remoteController.syncRemoteWorkspace(); return; }
  simHost.state._dirty = true;
  syncWargameUI(simHost);
}

export function handleMerchantSetInventoryTarget(target) {
  const ctx = _getActiveMerchantUiContext();
  ctx.ui.inventoryTarget = (target === 'vault') ? 'vault' : 'hero';
  ctx.ui.inspectRef = null;
  if (ctx.isRemote) { remoteController.syncRemoteWorkspace(); return; }
  simHost.state._dirty = true;
  syncWargameUI(simHost);
}

export function handleMerchantSelectHero(heroId) {
  const ctx = _getActiveMerchantUiContext();
  ctx.ui.heroId = heroId || null;
  ctx.ui.inventoryTarget = 'hero';
  ctx.ui.inspectRef = null;
  if (ctx.isRemote) { remoteController.syncRemoteWorkspace(); return; }
  simHost.state._dirty = true;
  syncWargameUI(simHost);
}

export function handleMerchantInspect(mode, refId) {
  const ctx = _getActiveMerchantUiContext();
  ctx.ui.inspectRef = { mode: mode === 'sell' ? 'sell' : 'buy', refId: String(refId || '') };
  if (ctx.isRemote) { remoteController.syncRemoteWorkspace(); return; }
  simHost.state._dirty = true;
  syncWargameUI(simHost);
}

export function handleMerchantCloseInspect() {
  const ctx = _getActiveMerchantUiContext();
  ctx.ui.inspectRef = null;
  if (ctx.isRemote) { remoteController.syncRemoteWorkspace(); return; }
  simHost.state._dirty = true;
  syncWargameUI(simHost);
}

export function handleMerchantToggleLock(itemUid) {
  const ctx = _getActiveMerchantUiContext();
  const target = ctx.ui.inventoryTarget === 'vault' ? 'vault' : 'hero';
  if (ctx.isRemote) {
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.TOGGLE_ITEM_LOCK, ctx.scope, {
      itemUid: itemUid,
      inventoryTarget: target,
      heroId: target === 'hero' ? ctx.ui.heroId : null
    }).then(function(res) {
      const rUi = remoteController.getRemoteUiState();
      const d = res && res.ok && res.data && res.data.data ? res.data.data : null;
      rUi.marketFeedback = d
        ? { cityId: ctx.scope.cityId || null, ok: true, text: (d.locked ? 'Locked ' : 'Unlocked ') + d.itemName + '.' }
        : { cityId: ctx.scope.cityId || null, ok: false, text: (res && (res.reason || (res.error && res.error.reason))) || 'Could not update item lock.' };
      remoteController.syncRemoteWorkspace();
      return res;
    });
  }
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.TOGGLE_ITEM_LOCK,
    scope: ctx.scope,
    payload: {
      itemUid: itemUid,
      inventoryTarget: target,
      heroId: target === 'hero' ? ctx.ui.heroId : null
    }
  });
  simHost.state._marketFeedback = (res && res.ok && res.data)
    ? { cityId: ctx.scope.cityId || null, ok: true, text: (res.data.locked ? 'Locked ' : 'Unlocked ') + res.data.itemName + '.' }
    : { cityId: ctx.scope.cityId || null, ok: false, text: (res && (res.reason || res.error)) || 'Could not update item lock.' };
  simHost.state._dirty = true;
  if (res && res.ok) simHost.save();
  syncWargameUI(simHost);
  return res;
}

export function handleMarketBuyEquipment(itemId) {
  const ctx = _getActiveMerchantUiContext();
  const target = ctx.ui.inventoryTarget === 'vault' ? 'vault' : 'hero';
  const destLabel = target === 'hero'
    ? ((ctx.activeHero ? ctx.activeHero.name : 'Hero') + '\'s pack')
    : 'local City Vault';
  if (ctx.isRemote) {
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.MARKET_BUY_EQUIPMENT, ctx.scope, {
      merchantId: ctx.merchantId,
      itemId: itemId,
      inventoryTarget: target,
      heroId: target === 'hero' ? ctx.ui.heroId : null
    }).then(function(res) {
      const rUi = remoteController.getRemoteUiState();
      const d = res && res.ok && res.data && res.data.data ? res.data.data : null;
      rUi.marketFeedback = (d && d.item)
        ? { cityId: ctx.scope.cityId || null, ok: true, text: 'Purchased ' + d.item.name + ' for ' + d.goldSpent + 'g → delivered to ' + destLabel + '.' }
        : { cityId: ctx.scope.cityId || null, ok: false, text: (res && (res.reason || (res.error && res.error.reason))) || 'Equipment purchase failed.' };
      remoteController.syncRemoteWorkspace();
      return res;
    });
  }
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.MARKET_BUY_EQUIPMENT,
    scope: ctx.scope,
    payload: {
      merchantId: ctx.merchantId,
      itemId: itemId,
      inventoryTarget: target,
      heroId: target === 'hero' ? ctx.ui.heroId : null
    }
  });
  simHost.state._marketFeedback = (res && res.ok && res.data && res.data.item)
    ? { cityId: ctx.scope.cityId || null, ok: true, text: 'Purchased ' + res.data.item.name + ' for ' + res.data.goldSpent + 'g → delivered to ' + destLabel + '.' }
    : { cityId: ctx.scope.cityId || null, ok: false, text: (res && (res.reason || res.error)) || 'Equipment purchase failed.' };
  simHost.state._dirty = true;
  if (res && res.ok) simHost.save();
  syncWargameUI(simHost);
  return res;
}

export function handleMarketLiquidateItem(itemUid) {
  const ctx = _getActiveMerchantUiContext();
  const target = ctx.ui.inventoryTarget === 'vault' ? 'vault' : 'hero';
  if (ctx.isRemote) {
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.MARKET_LIQUIDATE_ITEM, ctx.scope, {
      merchantId: ctx.merchantId,
      itemUid: itemUid,
      inventoryTarget: target,
      heroId: target === 'hero' ? ctx.ui.heroId : null
    }).then(function(res) {
      const rUi = remoteController.getRemoteUiState();
      if (res && res.ok) {
        ctx.ui.inspectRef = null;
      }
      const d = res && res.ok && res.data && res.data.data ? res.data.data : null;
      rUi.marketFeedback = (d && d.item)
        ? { cityId: ctx.scope.cityId || null, ok: true, text: 'Sold ' + d.item.name + ' for +' + d.payoutGold + 'g into local City Gold.' }
        : { cityId: ctx.scope.cityId || null, ok: false, text: (res && (res.reason || (res.error && res.error.reason))) || 'Equipment sale failed.' };
      remoteController.syncRemoteWorkspace();
      return res;
    });
  }
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.MARKET_LIQUIDATE_ITEM,
    scope: ctx.scope,
    payload: {
      merchantId: ctx.merchantId,
      itemUid: itemUid,
      inventoryTarget: target,
      heroId: target === 'hero' ? ctx.ui.heroId : null
    }
  });
  if (res && res.ok) {
    ctx.ui.inspectRef = null;
  }
  simHost.state._marketFeedback = (res && res.ok && res.data && res.data.item)
    ? { cityId: ctx.scope.cityId || null, ok: true, text: 'Sold ' + res.data.item.name + ' for +' + res.data.payoutGold + 'g into local City Gold.' }
    : { cityId: ctx.scope.cityId || null, ok: false, text: (res && (res.reason || res.error)) || 'Equipment sale failed.' };
  simHost.state._dirty = true;
  if (res && res.ok) simHost.save();
  syncWargameUI(simHost);
  return res;
}

export function handleAcademyStudySession() {
  const city = getPrimaryCity(_activeState());
  const scope = city ? { cityId: city.id } : _getSelectedCityScope();
  const res = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.ACADEMY_STUDY_SESSION,
    scope: scope,
    payload: { cityId: scope.cityId || undefined }
  });
  if (remoteController.isRemoteWorkspaceActive()) return res;
  simHost.state._dirty = true;
  if (res && res.ok) simHost.save();
  syncWargameUI(simHost);
  return res;
}

export function handleEnterDungeon(poiId) {
  if (remoteController.isRemoteWorkspaceActive()) {
    return { ok: false, code: 'REMOTE_DEFERRED', reason: 'Dungeon delving is deferred in Online Authoritative Mode.' };
  }
  if (!simHost || !simHost.state || !simHost.state.world) {
    return { ok: false, reason: 'no_active_world' };
  }
  const ow = simHost.state.world.overworld || {};
  const units = Array.isArray(ow.units) ? ow.units : [];
  let targetUnit = getSelectedOverworldUnit(simHost.state);

  // If selected unit isn't a dungeon-capable party, resolve the party standing at or delving in poiId
  if (!targetUnit || !targetUnit.alive || !targetUnit.canEnterDungeon) {
    targetUnit = units.find(function(u) {
      if (!u.alive || !u.canEnterDungeon) return false;
      if (poiId && u.status === 'in_dungeon' && u.activeDungeonPoiId === poiId) return true;
      return u.status === 'in_dungeon';
    }) || units.find(function(u) {
      return u.alive && u.canEnterDungeon;
    }) || null;
  }
  if (!targetUnit) {
    return { ok: false, reason: 'no_selected_party' };
  }
  ow.selectedUnitId = targetUnit.id;
  simHost.state._openFacilityId = null;
  simHost.state._openHeroSheetId = null;

  const res = appContext.enterDungeon({
    unitId: targetUnit.id,
    poiId: poiId || targetUnit.activeDungeonPoiId || null
  });
  simHost.save();
  if (!res || !res.ok) {
    syncWargameUI(simHost);
    return res || { ok: false };
  }
  return res;
}

export function handleDungeonMove(dx, dy) {
  return appCommandRouter.dispatchAsPlayer({
    type: DUNGEON_COMMAND_TYPES.MOVE,
    payload: { dx: dx, dy: dy }
  });
}

export function handleDungeonWait() {
  return appCommandRouter.dispatchAsPlayer({
    type: DUNGEON_COMMAND_TYPES.WAIT,
    payload: {}
  });
}

export function handleDungeonUseStairs() {
  return appCommandRouter.dispatchAsPlayer({
    type: DUNGEON_COMMAND_TYPES.USE_STAIRS,
    payload: {}
  });
}

export function handleDungeonSpendStat(statKey) {
  const res = appCommandRouter.dispatchAsPlayer({
    type: DUNGEON_COMMAND_TYPES.SPEND_STAT,
    payload: { statKey: statKey }
  });
  return Boolean(res && res.ok);
}

export function handleToggleDungeonInventory(forceOpen) {
  if (appContext.getActiveContext() !== APP_CONTEXTS.DUNGEON) return;
  dungeonInventoryOpen = typeof forceOpen === 'boolean' ? forceOpen : !dungeonInventoryOpen;
  syncIntegratedDungeonInventoryModal();
}

export function handleDungeonEquipItem(itemUid) {
  return appCommandRouter.dispatchAsPlayer({
    type: DUNGEON_COMMAND_TYPES.EQUIP_ITEM,
    payload: { itemUid: itemUid }
  });
}

export function handleDungeonUnequipItem(slot) {
  return appCommandRouter.dispatchAsPlayer({
    type: DUNGEON_COMMAND_TYPES.UNEQUIP_ITEM,
    payload: { slot: slot }
  });
}

export function handleDungeonAutoEquip() {
  return appCommandRouter.dispatchAsPlayer({
    type: DUNGEON_COMMAND_TYPES.AUTO_EQUIP,
    payload: {}
  });
}

export function handleDungeonDropItem(itemUid) {
  return appCommandRouter.dispatchAsPlayer({
    type: DUNGEON_COMMAND_TYPES.DROP_ITEM,
    payload: { itemUid: itemUid }
  });
}

export function handleDungeonSkill() {
  if (appContext.getActiveContext() !== APP_CONTEXTS.DUNGEON) return;
  handleToggleDungeonSpellbook();
}

export function handleTriggerPracticeTrialAbility() {
  const out = appCommandRouter.dispatchAsPlayer({
    type: DUNGEON_COMMAND_TYPES.USE_PRACTICE_TRIAL_ABILITY,
    payload: {}
  });
  return (out && out.ok && out.data && typeof out.data === 'object') ? out.data : out;
}

export function handleToggleDungeonSpellbook(forceOpen) {
  dungeonSpellbookOpen = typeof forceOpen === 'boolean' ? forceOpen : !dungeonSpellbookOpen;
  syncIntegratedDungeonHud();
}

function resolveSpellbookHero() {
  if (appContext.getActiveContext() === APP_CONTEXTS.DUNGEON && gameState && gameState.hero) {
    return gameState.hero;
  }
  const w = simHost && simHost.state && simHost.state.world;
  if (!w || !Array.isArray(w.heroes)) return null;
  if (simHost.state._openHeroSheetId) {
    return w.heroes.find(function(h) { return h && h.id === simHost.state._openHeroSheetId; }) || w.heroes[0] || null;
  }
  return w.heroes[0] || null;
}

function mirrorQuickSlotsToCanonicalHero(hero) {
  if (!hero || isPracticeSession(gameState)) return;
  if (!simHost || !simHost.state || !simHost.state.world || !Array.isArray(simHost.state.world.heroes)) return;
  const canonical = simHost.state.world.heroes.find(function(h) { return h && h.id === hero.id; });
  if (canonical && canonical !== hero && hero.quickSlots) {
    canonical.quickSlots = JSON.parse(JSON.stringify(hero.quickSlots));
    canonical._quickSlotsCustomized = Boolean(hero._quickSlotsCustomized);
    canonical._quickSlotsInitialized = hero._quickSlotsInitialized ? Object.assign({}, hero._quickSlotsInitialized) : null;
  }
}

export function handleSpellbookFilter(ctxFilter, kindFilter) {
  if (remoteController.isRemoteWorkspaceActive()) {
    const rUi = remoteController.getRemoteUiState();
    rUi.spellbookContextFilter = ctxFilter || 'all';
    rUi.spellbookKindFilter = kindFilter || 'all';
    if (ctxFilter === 'overworld' || ctxFilter === 'tactical_dungeon') {
      rUi.spellbookActiveContext = ctxFilter;
    }
    remoteController.syncRemoteWorkspace();
    return;
  }
  if (simHost && simHost.state) {
    simHost.state._spellbookContextFilter = ctxFilter || 'all';
    simHost.state._spellbookKindFilter = kindFilter || 'all';
    if (ctxFilter === 'overworld' || ctxFilter === 'tactical_dungeon') {
      simHost.state._spellbookActiveContext = ctxFilter;
    }
    simHost.state._dirty = true;
  }
  if (appContext.getActiveContext() === APP_CONTEXTS.DUNGEON) syncIntegratedDungeonHud();
  else syncWargameUI(simHost);
}

export function handleToggleDungeonItemPicker(forceOpen) {
  if (appContext.getActiveContext() !== APP_CONTEXTS.DUNGEON) return;
  dungeonItemPickerOpen = typeof forceOpen === 'boolean' ? forceOpen : !dungeonItemPickerOpen;
  syncIntegratedDungeonHud();
}

export function handleDungeonUseItem(itemId) {
  const out = appCommandRouter.dispatchAsPlayer({
    type: DUNGEON_COMMAND_TYPES.USE_ITEM,
    payload: { itemId: itemId }
  });
  return (out && out.ok && out.data && typeof out.data === 'object') ? out.data : out;
}

export function handleAssignQuickSlot(contextId, slotIndex, abilityId) {
  if (remoteController.isRemoteWorkspaceActive()) {
    const rHost = remoteController.getActiveHost();
    const rState = rHost ? rHost.state : null;
    const rUi = remoteController.getRemoteUiState();
    const heroes = (rState && rState.world && rState.world.heroes) || [];
    const hero = (rUi.openHeroSheetId && heroes.find(function(h) { return h && h.id === rUi.openHeroSheetId; })) || heroes[0] || null;
    if (!hero) return { ok: false, reason: 'no_hero' };
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.ASSIGN_HERO_QUICK_SLOT, {}, {
      heroId: hero.id, contextId: contextId || 'tactical_dungeon', slotIndex: slotIndex, kind: 'ability', id: abilityId
    });
  }
  if (appContext.getActiveContext() === APP_CONTEXTS.DUNGEON) {
    const out = appCommandRouter.dispatchAsPlayer({
      type: DUNGEON_COMMAND_TYPES.ASSIGN_QUICK_SLOT,
      payload: { contextId: contextId || 'tactical_dungeon', slotIndex: slotIndex, kind: 'ability', id: abilityId }
    });
    return (out && out.ok && out.data) ? out.data : out;
  }
  const hero = resolveSpellbookHero();
  if (!hero) return { ok: false, reason: 'no_hero' };
  const out = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.ASSIGN_HERO_QUICK_SLOT,
    payload: { heroId: hero.id, contextId: contextId || 'tactical_dungeon', slotIndex: slotIndex, kind: 'ability', id: abilityId }
  });
  if (out && out.ok) {
    simHost.save();
    syncWargameUI(simHost);
    return out.data || out;
  }
  return out;
}

export function handleAssignItemQuickSlot(contextId, slotIndex, itemId) {
  if (remoteController.isRemoteWorkspaceActive()) {
    const rHost = remoteController.getActiveHost();
    const rState = rHost ? rHost.state : null;
    const rUi = remoteController.getRemoteUiState();
    const heroes = (rState && rState.world && rState.world.heroes) || [];
    const hero = (rUi.openHeroSheetId && heroes.find(function(h) { return h && h.id === rUi.openHeroSheetId; })) || heroes[0] || null;
    if (!hero) return { ok: false, reason: 'no_hero' };
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.ASSIGN_HERO_QUICK_SLOT, {}, {
      heroId: hero.id, contextId: contextId || 'tactical_dungeon', slotIndex: slotIndex, kind: 'item', id: itemId
    });
  }
  if (appContext.getActiveContext() === APP_CONTEXTS.DUNGEON) {
    const out = appCommandRouter.dispatchAsPlayer({
      type: DUNGEON_COMMAND_TYPES.ASSIGN_QUICK_SLOT,
      payload: { contextId: contextId || 'tactical_dungeon', slotIndex: slotIndex, kind: 'item', id: itemId }
    });
    return (out && out.ok && out.data) ? out.data : out;
  }
  const hero = resolveSpellbookHero();
  if (!hero) return { ok: false, reason: 'no_hero' };
  const out = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.ASSIGN_HERO_QUICK_SLOT,
    payload: { heroId: hero.id, contextId: contextId || 'tactical_dungeon', slotIndex: slotIndex, kind: 'item', id: itemId }
  });
  if (out && out.ok) {
    simHost.save();
    syncWargameUI(simHost);
    return out.data || out;
  }
  return out;
}

export function handleClearQuickSlot(contextId, slotIndex) {
  if (remoteController.isRemoteWorkspaceActive()) {
    const rHost = remoteController.getActiveHost();
    const rState = rHost ? rHost.state : null;
    const rUi = remoteController.getRemoteUiState();
    const heroes = (rState && rState.world && rState.world.heroes) || [];
    const hero = (rUi.openHeroSheetId && heroes.find(function(h) { return h && h.id === rUi.openHeroSheetId; })) || heroes[0] || null;
    if (!hero) return { ok: false, reason: 'no_hero' };
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.CLEAR_HERO_QUICK_SLOT, {}, {
      heroId: hero.id, contextId: contextId || 'tactical_dungeon', slotIndex: slotIndex
    });
  }
  if (appContext.getActiveContext() === APP_CONTEXTS.DUNGEON) {
    const out = appCommandRouter.dispatchAsPlayer({
      type: DUNGEON_COMMAND_TYPES.CLEAR_QUICK_SLOT,
      payload: { contextId: contextId || 'tactical_dungeon', slotIndex: slotIndex }
    });
    return (out && out.ok && out.data) ? out.data : out;
  }
  const hero = resolveSpellbookHero();
  if (!hero) return { ok: false, reason: 'no_hero' };
  const out = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.CLEAR_HERO_QUICK_SLOT,
    payload: { heroId: hero.id, contextId: contextId || 'tactical_dungeon', slotIndex: slotIndex }
  });
  if (out && out.ok) {
    simHost.save();
    syncWargameUI(simHost);
    return out.data || out;
  }
  return out;
}

export function handleSwapQuickSlots(contextId, idxA, idxB) {
  if (remoteController.isRemoteWorkspaceActive()) {
    const rHost = remoteController.getActiveHost();
    const rState = rHost ? rHost.state : null;
    const rUi = remoteController.getRemoteUiState();
    const heroes = (rState && rState.world && rState.world.heroes) || [];
    const hero = (rUi.openHeroSheetId && heroes.find(function(h) { return h && h.id === rUi.openHeroSheetId; })) || heroes[0] || null;
    if (!hero) return { ok: false, reason: 'no_hero' };
    return remoteController.dispatchRemoteCommand(COMMAND_TYPES.SWAP_HERO_QUICK_SLOTS, {}, {
      heroId: hero.id, contextId: contextId || 'tactical_dungeon', idxA: idxA, idxB: idxB
    });
  }
  if (appContext.getActiveContext() === APP_CONTEXTS.DUNGEON) {
    const out = appCommandRouter.dispatchAsPlayer({
      type: DUNGEON_COMMAND_TYPES.SWAP_QUICK_SLOTS,
      payload: { contextId: contextId || 'tactical_dungeon', idxA: idxA, idxB: idxB }
    });
    return (out && out.ok && out.data) ? out.data : out;
  }
  const hero = resolveSpellbookHero();
  if (!hero) return { ok: false, reason: 'no_hero' };
  const out = appCommandRouter.dispatchAsPlayer({
    type: COMMAND_TYPES.SWAP_HERO_QUICK_SLOTS,
    payload: { heroId: hero.id, contextId: contextId || 'tactical_dungeon', idxA: idxA, idxB: idxB }
  });
  if (out && out.ok) {
    simHost.save();
    syncWargameUI(simHost);
    return out.data || out;
  }
  return out;
}

export function handleSpellbookCast(abilityId, contextId) {
  if (contextId === 'overworld') {
    return handleStrategicAbility(abilityId);
  }
  if (appContext.getActiveContext() === APP_CONTEXTS.DUNGEON) {
    dungeonSpellbookOpen = false;
    handleDungeonAbilityClick(abilityId);
    return { ok: true };
  }
  return { ok: false, reason: 'wrong_context' };
}

export function handleDungeonAbilityHover(active, abilityId) {
  if (appContext.getActiveContext() !== APP_CONTEXTS.DUNGEON) return;
  setSkillHover(Boolean(active), abilityId || null);
}

export function handleCancelDungeonTargeting() {
  setManualTargetingAbility(null);
  setSkillHover(false);
  syncIntegratedDungeonHud();
}

export function handleStrategicAbility(abilityId, opts) {
  if (remoteController.isRemoteWorkspaceActive()) {
    const rHost = remoteController.getActiveHost();
    const rState = rHost ? rHost.state : null;
    if (!rState || !rState.world) return { ok: false, reason: 'no_world' };
    const selUnit = (opts && opts.unit) || getSelectedOverworldUnit(rState);
    if (!selUnit || !selUnit.id) return { ok: false, reason: 'no_active_unit' };
    const payload = { abilityId: abilityId, unitId: selUnit.id };
    if (opts && opts.targetItemUid) payload.targetItemUid = opts.targetItemUid;
    return remoteController.dispatchRemoteCommand(
      COMMAND_TYPES.USE_STRATEGIC_ABILITY,
      {},
      payload
    ).then(function(res) {
      const fb = (res && res.ok && res.data && res.data.data && res.data.data.feedback)
        ? res.data.data.feedback
        : ((res && !res.ok && res.reason) ? res.reason : null);
      if (fb) {
        const uiRef = remoteController.getRemoteUiState();
        if (uiRef) uiRef.lastStrategicFeedback = fb;
        remoteController.syncRemoteWorkspace();
      }
      return res;
    });
  }
  if (!simHost || !simHost.state || !simHost.state.world) return { ok: false };
  const res = executeStrategicAbility(simHost, abilityId, opts);
  simHost.save();
  syncWargameUI(simHost);
  return res;
}

export function handleDungeonQuickSlot(slotIndex) {
  const out = appCommandRouter.dispatchAsPlayer({
    type: DUNGEON_COMMAND_TYPES.USE_QUICK_SLOT,
    payload: { slotIndex: slotIndex }
  });
  return (out && out.ok && out.data && typeof out.data === 'object') ? out.data : out;
}

export function handleOverworldQuickSlot(slotIndex) {
  if (remoteController.isRemoteWorkspaceActive()) {
    const rHost = remoteController.getActiveHost();
    const rState = rHost ? rHost.state : null;
    if (!rState || !rState.world) return { ok: false, reason: 'no_world' };
    const selUnit = getSelectedOverworldUnit(rState);
    if (!selUnit || !selUnit.leaderHeroId) return { ok: false, reason: 'no_hero_unit' };
    const hero = (rState.world.heroes || []).find(function(h) { return h && h.id === selUnit.leaderHeroId; }) || null;
    if (!hero) return { ok: false, reason: 'no_hero' };
    const slots = getHeroQuickSlots(hero, 'overworld');
    const sl = slots[slotIndex];
    if (!sl || !sl.abilityId) return { ok: false, reason: 'empty_slot' };
    if (!sl.granted || !sl.availableInContext) {
      const uiRef = remoteController.getRemoteUiState();
      if (uiRef) uiRef.lastStrategicFeedback = 'Quick Slot [' + (slotIndex + 1) + '] is currently unavailable.';
      remoteController.syncRemoteWorkspace();
      return { ok: false, reason: !sl.granted ? 'not_granted' : 'invalid_context' };
    }
    return handleStrategicAbility(sl.abilityId, { unit: selUnit });
  }
  if (!simHost || !simHost.state || !simHost.state.world) return { ok: false, reason: 'no_world' };
  const selUnit = getSelectedOverworldUnit(simHost.state);
  if (!selUnit || !selUnit.leaderHeroId) return { ok: false, reason: 'no_hero_unit' };
  const hero = (simHost.state.world.heroes || []).find(function(h) { return h && h.id === selUnit.leaderHeroId; }) || null;
  if (!hero) return { ok: false, reason: 'no_hero' };
  const slots = getHeroQuickSlots(hero, 'overworld');
  const sl = slots[slotIndex];
  if (!sl || !sl.abilityId) return { ok: false, reason: 'empty_slot' };
  if (!sl.granted || !sl.availableInContext) {
    simHost.state._lastStrategicFeedback = 'Quick Slot [' + (slotIndex + 1) + '] is currently unavailable.';
    syncWargameUI(simHost);
    return { ok: false, reason: !sl.granted ? 'not_granted' : 'invalid_context' };
  }
  return handleStrategicAbility(sl.abilityId);
}

export function handleToggleBuildingCategory(categoryId) {
  if (!simHost || !simHost.state || !categoryId) return;
  if (!simHost.state._collapsedBuildingCategories || typeof simHost.state._collapsedBuildingCategories !== 'object') {
    simHost.state._collapsedBuildingCategories = {};
  }
  simHost.state._collapsedBuildingCategories[categoryId] = !simHost.state._collapsedBuildingCategories[categoryId];
  simHost.state._dirty = true;
  syncWargameUI(simHost);
}

function _wgExecuteDungeonAbilityCore(abilityId, targetOpts) {
  if (appContext.getActiveContext() !== APP_CONTEXTS.DUNGEON || !gameState || !gameState.hero) return { ok: false, reason: 'wrong_context' };
  const bar = getHeroAbilityBarState(gameState);
  const entry = bar.find(function(a) { return a.id === abilityId; });
  if (!entry) {
    appendUnifiedDungeonLog('That spell or skill is not currently accessible.', 'bad');
    syncIntegratedDungeonHud();
    return { ok: false, reason: 'not_granted' };
  }
  if (!entry.ready) {
    const why = entry.silenced ? 'Silenced' : (entry.cooldownRemaining > 0 ? ('Cooldown ' + entry.cooldownRemaining + 't') : (entry.unavailableReason === 'requires_ranged_weapon' ? 'Requires Ranged Weapon' : 'Insufficient MP'));
    appendUnifiedDungeonLog(entry.name + ' cannot be used (' + why + ').', 'bad');
    syncIntegratedDungeonHud();
    return { ok: false, reason: entry.unavailableReason || 'unavailable' };
  }
  if (entry.requiresManualTarget && !targetOpts) {
    if (getManualTargetingAbility() === abilityId) {
      setManualTargetingAbility(null);
      setSkillHover(false);
    } else {
      setManualTargetingAbility(abilityId);
      setSkillHover(true, abilityId);
    }
    syncIntegratedDungeonHud();
    return { ok: true, targeting: getManualTargetingAbility() };
  }
  const res = executeAbility(abilityId, targetOpts || null, gameState);
  if (!targetOpts || (res && res.ok)) {
    setManualTargetingAbility(null);
    setSkillHover(false);
  }
  syncIntegratedDungeonHud();
  return res;
}

export function handleDungeonAbilityClick(abilityId) {
  if (appContext.getActiveContext() !== APP_CONTEXTS.DUNGEON || !gameState || !gameState.hero) return { ok: false, reason: 'wrong_context' };
  const bar = getHeroAbilityBarState(gameState);
  const entry = bar.find(function(a) { return a.id === abilityId; });
  // Pure UI targeting reticle toggle stays presentation-only (not an authoritative state mutation)
  if (entry && entry.ready && entry.requiresManualTarget) {
    if (getManualTargetingAbility() === abilityId) {
      setManualTargetingAbility(null);
      setSkillHover(false);
    } else {
      setManualTargetingAbility(abilityId);
      setSkillHover(true, abilityId);
    }
    syncIntegratedDungeonHud();
    return { ok: true, targeting: getManualTargetingAbility() };
  }
  const out = appCommandRouter.dispatchAsPlayer({
    type: DUNGEON_COMMAND_TYPES.USE_ABILITY,
    payload: { abilityId: abilityId }
  });
  return (out && out.ok && out.data && typeof out.data === 'object') ? out.data : out;
}

export function handleDungeonTonic() {
  return appCommandRouter.dispatchAsPlayer({
    type: DUNGEON_COMMAND_TYPES.USE_TONIC,
    payload: {}
  });
}

export function handleDungeonRecall() {
  return appCommandRouter.dispatchAsPlayer({
    type: DUNGEON_COMMAND_TYPES.USE_RECALL,
    payload: {}
  });
}

export function handleDungeonSurfaceExit() {
  return appCommandRouter.dispatchAsPlayer({
    type: DUNGEON_COMMAND_TYPES.SURFACE_EXIT,
    payload: {}
  });
}

export function handleEnterTrainingPractice(heroId, courseId) {
  if (remoteController.isRemoteWorkspaceActive()) {
    const rUi = remoteController.getRemoteUiState();
    const rHost = remoteController.getActiveHost();
    const rState = rHost ? rHost.state : null;
    const selCity = rState ? getPrimaryCity(rState) : null;
    const returnFac = rUi.trainingSourceFacilityId || rUi.openFacilityId || 'guild_hall';
    return remoteController.dispatchRemoteCommand(
      COMMAND_TYPES.ENTER_PRACTICE_HALL,
      Object.assign({}, selCity ? { cityId: selCity.id } : {}, heroId ? { heroId: heroId } : {}),
      {
        heroId: heroId,
        courseId: courseId,
        cityId: selCity ? selCity.id : null,
        returnFacilityId: returnFac
      }
    ).then(function(res) {
      const cmdData = (res && res.data && res.data.data) || (res && res.data) || null;
      if (res && res.ok && cmdData && cmdData.session) {
        rUi.trainingHubOpen = false;
        const modalEl = document.getElementById('wgTrainingModal');
        if (modalEl) modalEl.classList.add('hidden');
        _mountRemotePracticeSession(cmdData.session);
        const psInfo = cmdData.session.practiceSession || {};
        appendUnifiedDungeonLog('Entered Guild Practice Hall for ' + (psInfo.courseName || courseId) + '. Objective: ' + (psInfo.objectiveLabel || 'Complete trial'), 'gold');
        return { ok: true, sessionId: cmdData.sessionId, session: cmdData.session };
      }
      rUi.trainingFeedbackMsg = (res && (res.reason || res.code)) || 'Could not enter Practice Hall.';
      remoteController.syncRemoteWorkspace();
      return res || { ok: false };
    });
  }
  if (!simHost || !simHost.state || !simHost.state.world) return { ok: false, reason: 'no_world' };
  const returnFac = simHost.state._trainingSourceFacilityId || simHost.state._openFacilityId || 'guild_hall';
  handleCloseTrainingHub(simHost);
  simHost.state._openHeroSheetId = null;
  const selCity = getPrimaryCity(simHost.state);
  const res = appContext.enterPracticeHall({
    cityId: selCity ? selCity.id : null,
    heroId: heroId,
    courseId: courseId,
    returnFacilityId: returnFac
  });
  if (res && res.ok) {
    const psInfo = res.practiceSession || res;
    appendUnifiedDungeonLog('Entered Guild Practice Hall for ' + (psInfo.courseName || courseId) + '. Objective: ' + (psInfo.objectiveLabel || 'Complete trial'), 'gold');
    syncIntegratedDungeonHud();
  } else {
    simHost.state._trainingFeedbackMsg = (res && (res.reason || res.error)) || 'Could not enter Practice Hall.';
    syncWargameUI(simHost);
  }
  return res || { ok: false };
}

export function handleResetPracticeHall() {
  if (remoteController.isRemoteWorkspaceActive()) {
    if (!activeRemotePracticeSession || !activeRemotePracticeSession.sessionId) {
      return Promise.resolve({ ok: false, reason: 'not_in_practice_hall' });
    }
    return remoteController.dispatchRemoteCommand(
      COMMAND_TYPES.RESET_PRACTICE_HALL,
      {},
      {
        sessionId: activeRemotePracticeSession.sessionId,
        expectedVersion: activeRemotePracticeSession.version
      }
    ).then(function(res) {
      const cmdData = (res && res.data && res.data.data) || (res && res.data) || null;
      if (res && res.ok && cmdData && cmdData.session) {
        _applyRemotePracticeSessionSnapshot(cmdData.session);
        appendUnifiedDungeonLog('Practice Hall layout, dummies, and HP/MP reset.', 'good');
      } else if (res && res.code === 'STALE_SESSION_VERSION' && cmdData && cmdData.session) {
        _applyRemotePracticeSessionSnapshot(cmdData.session);
        appendUnifiedDungeonLog('Practice Hall state changed in another tab; resynced without resubmitting reset.', 'info');
      } else if (res && res.code === 'SESSION_NOT_ACTIVE') {
        const fallbackFac = (activeRemotePracticeSession && activeRemotePracticeSession.practiceSession && activeRemotePracticeSession.practiceSession.returnFacilityId) || 'fighters_guild';
        _unmountRemotePracticeSession(fallbackFac);
        remoteController.loadPracticeSessions();
      }
      return res || { ok: false };
    });
  }
  const res = appContext.resetPracticeHall();
  if (res && res.ok) {
    appendUnifiedDungeonLog('Practice Hall layout, dummies, and HP/MP reset.', 'good');
    updateFOV();
    syncIntegratedDungeonHud();
  }
  return res || { ok: false };
}

export function handleExitPracticeHall() {
  if (remoteController.isRemoteWorkspaceActive()) {
    if (!activeRemotePracticeSession || !activeRemotePracticeSession.sessionId) {
      return Promise.resolve({ ok: false, reason: 'not_in_practice_hall' });
    }
    const sessId = activeRemotePracticeSession.sessionId;
    const expVer = activeRemotePracticeSession.version;
    const fallbackFac = (activeRemotePracticeSession.practiceSession && activeRemotePracticeSession.practiceSession.returnFacilityId) || 'fighters_guild';
    return remoteController.dispatchRemoteCommand(
      COMMAND_TYPES.EXIT_PRACTICE_HALL,
      {},
      {
        sessionId: sessId,
        expectedVersion: expVer
      }
    ).then(function(res) {
      const cmdData = (res && res.data && res.data.data) || (res && res.data) || null;
      const retFac = (cmdData && cmdData.returnFacilityId) || fallbackFac;
      if (res && res.ok) {
        _unmountRemotePracticeSession(retFac);
        remoteController.loadPracticeSessions();
        if (cmdData && cmdData.newlyQualified) {
          remoteController.getRemoteUiState().trainingFeedbackMsg = 'Qualified for ' + (cmdData.courseName || cmdData.courseId) + '!';
        }
        remoteController.syncRemoteWorkspace();
      } else if (res && res.code === 'STALE_SESSION_VERSION' && cmdData && cmdData.session) {
        _applyRemotePracticeSessionSnapshot(cmdData.session);
        appendUnifiedDungeonLog('Practice Hall state changed in another tab; resynced without resubmitting exit.', 'info');
      } else if (res && res.code === 'SESSION_NOT_ACTIVE') {
        _unmountRemotePracticeSession(fallbackFac);
        remoteController.loadPracticeSessions();
        remoteController.syncRemoteWorkspace();
      }
      return res || { ok: false };
    });
  }
  const res = appContext.exitPracticeHall();
  if (res && res.ok) {
    if (res.qualified && res.abilityLearned) {
      enqueueLevelUpNotification({
        kind: 'ability_learned',
        title: (res.heroName || 'Hero') + ' learned ' + res.abilityLearned + '!',
        subtitle: 'Passed Guild Practice Hall qualification for ' + (res.courseName || res.courseId) + '.'
      });
    }
    simHost.save();
    drainPendingProgressionNotices();
    syncWargameUI(simHost);
  }
  return res || { ok: false };
}

export function handleOpenDevTrainingTab() {
  devConsole.setOpen(true);
  devConsole.setTab('training');
  renderDevConsoleDrawer();
  return true;
}

export function handleDevStepClock(sec) {
  const res = devConsole.devAdvanceSimClock(sec);
  drainPendingProgressionNotices();
  syncWargameUI(simHost);
  return res;
}

export function handleDevSetCampaignPhase(phaseId) {
  const res = devConsole.devSetCampaignPhase(phaseId);
  syncWargameUI(simHost);
  return res;
}

// ---------------------------------------------------------------------------
// Canvas Mouse & Keyboard Listeners
// ---------------------------------------------------------------------------
function setupWargameListeners() {
  if (typeof document === 'undefined') return;

  const isoCanvas = document.getElementById('wgCityIsoCanvas');
  if (isoCanvas) {
    attachCityIsoControls(isoCanvas, {
      onRepaint: function() {
        renderCityIsoCanvas(remoteController.getActiveHost());
      },
      onSelectPlot: function(plotIndex) {
        const isRemote = remoteController.isRemoteWorkspaceActive();
        if (isRemote) {
          const rUi = remoteController.getRemoteUiState();
          if (typeof rUi.moveBuildingSourcePlot === 'number') {
            const srcIdx = rUi.moveBuildingSourcePlot;
            rUi.moveBuildingSourcePlot = null;
            if (srcIdx !== plotIndex) handleMoveBuilding(srcIdx, plotIndex);
            else remoteController.syncRemoteWorkspace();
            return;
          }
          const st = _activeState();
          const city = getPrimaryCity(st);
          const plot = city && Array.isArray(city.plots) ? city.plots[plotIndex] : null;
          const alreadySelected = Boolean(city && city.selectedPlotIndex === plotIndex);
          if (alreadySelected && plot && plot.buildingId && !plot.underConstruction && !plot.demolishing && !plot.relocating) {
            handleOpenFacilityModal(plot.buildingId, plotIndex);
            return;
          }
          handleSelectCityPlot(plotIndex);
          return;
        }
        if (typeof simHost.state._moveSourcePlotIndex === 'number') {
          const srcIdx = simHost.state._moveSourcePlotIndex;
          delete simHost.state._moveSourcePlotIndex;
          if (srcIdx !== plotIndex) handleMoveBuilding(srcIdx, plotIndex);
          else syncWargameUI(simHost);
          return;
        }
        const city = getPrimaryCity(simHost.state);
        const plot = city && Array.isArray(city.plots) ? city.plots[plotIndex] : null;
        const alreadySelected = Boolean(city && city.selectedPlotIndex === plotIndex);
        if (alreadySelected && plot && plot.buildingId && !plot.underConstruction && !plot.demolishing && !plot.relocating) {
          handleOpenFacilityModal(plot.buildingId, plotIndex);
          return;
        }
        handleSelectCityPlot(plotIndex);
      }
    });
  }

  const canvas = document.getElementById('wgOverworldCanvas');
  if (canvas) {
    attachOverworldHexControls(canvas, {
      onHoverOffset: function(off, pos) {
        const host = remoteController.getActiveHost();
        const st = host ? host.state : null;
        if (!st || !st.world || !st.world.overworld || !off) {
          setWargameHoverTile(null, null);
          renderOverworldHoverTooltip(st || simHost.state, null, null);
          return;
        }
        const ow = st.world.overworld;
        const selUnit = getSelectedOverworldUnit(st);
        if (off.x >= 0 && off.x < ow.width && off.y >= 0 && off.y < ow.height) {
          let previewRoute = null;
          const isExp = Boolean(ow.explored && ow.explored[off.y] && ow.explored[off.y][off.x]);
          if (selUnit && selUnit.alive && (!st._isRemoteDisplay || isExp) && isOverworldTilePassable(ow, off.x, off.y)) {
            previewRoute = findOverworldPath(ow, selUnit.x, selUnit.y, off.x, off.y);
          }
          setWargameHoverTile({ x: off.x, y: off.y }, previewRoute);
          renderOverworldHoverTooltip(st, { x: off.x, y: off.y }, pos);
        } else {
          setWargameHoverTile(null, null);
          renderOverworldHoverTooltip(st, null, null);
        }
      },
      onTapOffset: function(off) {
        const isRemote = remoteController.isRemoteWorkspaceActive();
        const host = remoteController.getActiveHost();
        const st = host ? host.state : null;
        if (!st || !st.world || !st.world.overworld || !off) return;
        const ow = st.world.overworld;
        if (off.x < 0 || off.x >= ow.width || off.y < 0 || off.y >= ow.height) return;

        if (isRemote) {
          const rUi = remoteController.getRemoteUiState();
          if (rUi.pickingDeployHex && rUi.deployArmyDraft) {
            rUi.pickingDeployHex = false;
            rUi.deployArmyDraft.targetX = off.x;
            rUi.deployArmyDraft.targetY = off.y;
            rUi.deployArmyDraft.targetId = null;
            rUi.deployArmyModalOpen = true;
            remoteController.syncRemoteWorkspace();
            return;
          }
          const tappedTargetR = getMilitaryTargetAtHex(ow, off.x, off.y);
          if (tappedTargetR && (tappedTargetR.discovered || (ow.explored[tappedTargetR.y] && ow.explored[tappedTargetR.y][tappedTargetR.x]))) {
            rUi.selectedMilitaryTargetId = tappedTargetR.id;
            remoteController.syncRemoteWorkspace();
            return;
          }
          const remoteCitiesMap = st.world.cities || {};
          const tappedOwnedCity = Object.values(remoteCitiesMap).find(function(c) {
            return c && c.isOwned && c.x === off.x && c.y === off.y;
          }) || null;
          const tappedOwnedUnit = (ow.units || []).find(function(u) {
            return u && u.isOwned && u.alive !== false && !u.reintegrated && u.x === off.x && u.y === off.y;
          });
          const selUnit = getSelectedOverworldUnit(st);
          const marchSelIntoOwnedCity = Boolean(
            tappedOwnedCity &&
            selUnit &&
            selUnit.alive !== false &&
            !selUnit.reintegrated &&
            (selUnit.x !== off.x || selUnit.y !== off.y)
          );
          if (!marchSelIntoOwnedCity && tappedOwnedUnit && (!selUnit || tappedOwnedUnit.id !== selUnit.id)) {
            rUi.selectedMilitaryTargetId = null;
            remoteController.setRemoteSelectedUnitId(tappedOwnedUnit.id);
            return;
          }
          rUi.selectedMilitaryTargetId = null;
          if (selUnit && selUnit.alive !== false && !selUnit.reintegrated) {
            if (selUnit.unitType === 'army') {
              remoteController.dispatchRemoteCommand(COMMAND_TYPES.REDIRECT_ARMY, {}, {
                armyId: selUnit.id,
                targetX: off.x,
                targetY: off.y
              });
            } else {
              remoteController.dispatchRemoteCommand(COMMAND_TYPES.ORDER_UNIT_MARCH, {}, {
                unitId: selUnit.id,
                targetX: off.x,
                targetY: off.y
              });
            }
            return;
          }
          const cMap = st.world.cities || {};
          const cKeys = Object.keys(cMap);
          for (let ci = 0; ci < cKeys.length; ci++) {
            const c = cMap[cKeys[ci]];
            if (c && c.isOwned && c.x === off.x && c.y === off.y) {
              remoteController.selectRemoteCity(c.id);
              return;
            }
          }
          return;
        }

        // PF-05: Picking a map tile for Army/Team Formation destination
        if (simHost.state._pickingDeployHex && simHost.state._deployArmyDraft) {
          simHost.state._pickingDeployHex = false;
          simHost.state._deployArmyDraft.targetX = off.x;
          simHost.state._deployArmyDraft.targetY = off.y;
          simHost.state._deployArmyDraft.targetId = null;
          simHost.state._deployArmyModalOpen = true;
          simHost.state._dirty = true;
          syncWargameUI(simHost);
          return;
        }

        // Task 05B-2 explicit UI contract: tapping a discovered military target ALWAYS selects & inspects it
        // and NEVER auto-redirects an army or marches a unit without explicit Deploy/Assign confirmation.
        const tappedTarget = getMilitaryTargetAtHex(ow, off.x, off.y);
        if (tappedTarget && (tappedTarget.discovered || (ow.explored[tappedTarget.y] && ow.explored[tappedTarget.y][tappedTarget.x]))) {
          simHost.state._selectedMilitaryTargetId = tappedTarget.id;
          simHost.state._dirty = true;
          syncWargameUI(simHost);
          return;
        }

        // Selecting an existing player unit/army on the tapped hex (unless marching another selected unit into an owned city)
        const localCitiesMap = (simHost.state.world && simHost.state.world.cities) || {};
        const tappedLocalOwnedCity = Object.values(localCitiesMap).find(function(c) {
          return c && c.x === off.x && c.y === off.y;
        }) || null;
        const tappedUnit = (ow.units || []).find(function(u) {
          return u && u.alive && u.x === off.x && u.y === off.y;
        });
        const selUnit = getSelectedOverworldUnit(simHost.state);
        const marchLocalIntoOwnedCity = Boolean(
          tappedLocalOwnedCity &&
          selUnit &&
          selUnit.alive &&
          (selUnit.x !== off.x || selUnit.y !== off.y)
        );
        if (!marchLocalIntoOwnedCity && tappedUnit && (!selUnit || tappedUnit.id !== selUnit.id)) {
          simHost.state._selectedMilitaryTargetId = null;
          ow.selectedUnitId = tappedUnit.id;
          simHost.state._dirty = true;
          syncWargameUI(simHost);
          return;
        }

        simHost.state._selectedMilitaryTargetId = null;
        if (selUnit && selUnit.alive) {
          if (selUnit.unitType === 'army') {
            appCommandRouter.dispatchAsPlayer({
              type: COMMAND_TYPES.REDIRECT_ARMY,
              payload: { armyId: selUnit.id, targetX: off.x, targetY: off.y }
            });
          } else {
            appCommandRouter.dispatchAsPlayer({
              type: COMMAND_TYPES.ORDER_UNIT_MARCH,
              payload: { unitId: selUnit.id, targetX: off.x, targetY: off.y }
            });
          }
          simHost.state._dirty = true;
          simHost.save();
          syncWargameUI(simHost);
        }
      },
      onRepaint: function() {
        renderWargameOverworldCanvas(remoteController.getActiveHost());
      }
    });

    canvas.addEventListener('mouseleave', function() {
      setWargameHoverTile(null, null);
      clearOverworldEdgeScrollPointer();
      const host = remoteController.getActiveHost();
      renderOverworldHoverTooltip((host && host.state) || simHost.state, null, null);
    });
  }

  // Delegated Button Click Dispatcher (Guarantees clicks register even across re-renders)
  document.addEventListener('click', function(e) {
    if (!e.target) return;
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    // Avoid double-firing buttons that already execute via inline onclick
    if (btn.getAttribute && btn.getAttribute('onclick')) return;
    const action = btn.dataset.action;
    if (action === 'found-city') {
      handleFoundCity();
    } else if (action === 'claim-task') {
      const taskId = btn.dataset.taskId;
      if (taskId) handleClaimTask(taskId);
    } else if (action === 'respawn-settler') {
      handleRespawnSettler();
    } else if (action === 'cancel-march') {
      handleCancelMarch();
    } else if (action === 'enter-dungeon') {
      handleEnterDungeon(btn.dataset.poiId || null);
    } else if (action === 'march-to-dungeon') {
      if (btn.dataset.poiId) handleMarchToDungeon(btn.dataset.poiId);
    } else if (action === 'return-to-city') {
      handleReturnToCity();
    } else if (action === 'queue-building') {
      const pIdx = parseInt(btn.dataset.plotIndex, 10);
      const bId = btn.dataset.buildingId;
      if (!isNaN(pIdx) && bId) handleQueueBuilding(pIdx, bId);
    } else if (action === 'select-city') {
      const cId = btn.dataset.cityId;
      if (cId) handleSelectCity(cId);
    } else if (action === 'reorder-building-queue') {
      const qId = btn.dataset.queueItemId;
      const dir = btn.dataset.direction || 'up';
      if (qId) handleReorderBuildingQueue(qId, dir);
    } else if (action === 'cancel-building') {
      const qId = btn.dataset.queueItemId;
      const cId = btn.dataset.cityId || null;
      if (qId) handleCancelBuilding(qId, cId);
    } else if (action === 'demolish-building') {
      const pIdx = parseInt(btn.dataset.plotIndex, 10);
      if (!isNaN(pIdx)) handleDemolishBuilding(pIdx);
    } else if (action === 'recruit-hero') {
      const cId = btn.dataset.classId;
      if (cId) handleRecruitHero(cId);
    } else if (action === 'cancel-recruitment') {
      const qId = btn.dataset.queueItemId;
      if (qId) handleCancelRecruitment(qId);
    } else if (action === 'select-party') {
      const hId = btn.dataset.heroId;
      if (hId) handleSelectPartyByHero(hId);
    } else if (action === 'select-plot') {
      const pIdx = parseInt(btn.dataset.plotIndex, 10);
      if (!isNaN(pIdx)) {
        if (typeof simHost.state._moveSourcePlotIndex === 'number') {
          const srcIdx = simHost.state._moveSourcePlotIndex;
          delete simHost.state._moveSourcePlotIndex;
          if (srcIdx !== pIdx) handleMoveBuilding(srcIdx, pIdx);
          else syncWargameUI(simHost);
        } else {
          handleSelectCityPlot(pIdx);
        }
      }
    } else if (action === 'start-move-mode') {
      const pIdx = parseInt(btn.dataset.plotIndex, 10);
      if (!isNaN(pIdx)) handleStartMoveMode(pIdx);
    } else if (action === 'cancel-move-mode') {
      handleCancelMoveMode();
    } else if (action === 'continue-campaign') {
      handleContinueCampaignClick();
    } else if (action === 'reset-title') {
      handleResetToTitle();
    }
  });

  // Guarantee state preservation when leaving page (strictly disabled in Online Server Mode!)
  window.addEventListener('beforeunload', function() {
    if (remoteController.isRemoteMode()) return;
    if (simHost && simHost.state && simHost.state.world) {
      simHost.save();
    }
  });
  window.addEventListener('pagehide', function() {
    if (remoteController.isRemoteMode()) return;
    if (simHost && simHost.state && simHost.state.world) {
      simHost.save();
    }
  });

  // Wire visual Developer Control Panel delegated listeners (HR-15 + AT-F04.2D consolidated)
  setDevConsolePanelRuntime({ remoteController: remoteController, simHost: simHost });
  attachDevConsolePanelListeners(devConsole, renderDevConsoleDrawer);

  // Global Keyboard shortcuts (context-gated: Strategy vs. Dungeon)
  window.addEventListener('keydown', function(e) {
    const isConsoleInput = Boolean(e.target && e.target.id === 'wgDevConsoleInput');
    if (isConsoleInput) {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleRunDevConsoleCommand();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.target.value = devConsole.getHistoryPrev();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.target.value = devConsole.getHistoryNext();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        handleToggleDevConsole(false);
      }
      return;
    }
    // Avoid capturing inputs when typing into input fields
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT')) {
      if (e.key === 'Escape' && devConsole.isOpen()) {
        e.preventDefault();
        handleToggleDevConsole(false);
      }
      return;
    }
    if (e.key === '`' || e.key === '~') {
      e.preventDefault();
      handleToggleDevConsole();
      return;
    }
    if (e.key === 'Escape' && devConsole.isOpen()) {
      e.preventDefault();
      handleToggleDevConsole(false);
      return;
    }

    if (appContext.getActiveContext() === APP_CONTEXTS.DUNGEON) {
      if (isAutoWalking()) cancelAutoWalk();
      let dx = 0;
      let dy = 0;
      if (e.key === 'w' || e.key === 'W' || e.key === 'ArrowUp') dy = -1;
      else if (e.key === 's' || e.key === 'S' || e.key === 'ArrowDown') dy = 1;
      else if (e.key === 'a' || e.key === 'A' || e.key === 'ArrowLeft') dx = -1;
      else if (e.key === 'd' || e.key === 'D' || e.key === 'ArrowRight') dx = 1;

      if (dx !== 0 || dy !== 0) {
        e.preventDefault();
        if (e.shiftKey && !activeRemotePracticeSession) {
          appCommandRouter.dispatchAsPlayer({
            type: DUNGEON_COMMAND_TYPES.RUN_CORRIDOR,
            payload: { dx: dx, dy: dy }
          });
        } else {
          handleDungeonMove(dx, dy);
        }
      } else if (e.key === ' ') {
        e.preventDefault();
        handleDungeonWait();
      } else if (e.key === 'q' || e.key === 'Q') {
        e.preventDefault();
        handleToggleDungeonSpellbook();
      } else if (e.key >= '1' && e.key <= '4') {
        e.preventDefault();
        const slotIdx = parseInt(e.key, 10) - 1;
        handleDungeonQuickSlot(slotIdx);
      } else if (e.key === 'Escape' && getManualTargetingAbility()) {
        e.preventDefault();
        handleCancelDungeonTargeting();
      } else if (e.key === 'Escape' && dungeonItemPickerOpen) {
        e.preventDefault();
        handleToggleDungeonItemPicker(false);
      } else if (e.key === 'Escape' && dungeonSpellbookOpen) {
        e.preventDefault();
        handleToggleDungeonSpellbook(false);
      } else if (e.key === 'h' || e.key === 'H') {
        e.preventDefault();
        handleToggleDungeonItemPicker();
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        handleDungeonRecall();
      } else if (e.key === 'e' || e.key === 'E') {
        e.preventDefault();
        handleDungeonUseStairs();
      } else if (e.key === 'i' || e.key === 'I' || e.key === 'c' || e.key === 'C') {
        e.preventDefault();
        handleToggleDungeonInventory();
      } else if (e.key === 'Escape' && dungeonInventoryOpen) {
        e.preventDefault();
        handleToggleDungeonInventory(false);
      }
      return;
    }

    if (!simHost.state.world) return;

    if (e.key === 'w' || e.key === 'W' || e.key === 'ArrowUp') {
      handleStepOverworld(0, -1);
    } else if (e.key === 's' || e.key === 'S' || e.key === 'ArrowDown') {
      handleStepOverworld(0, 1);
    } else if (e.key === 'a' || e.key === 'A' || e.key === 'ArrowLeft') {
      handleStepOverworld(-1, 0);
    } else if (e.key === 'd' || e.key === 'D' || e.key === 'ArrowRight') {
      handleStepOverworld(1, 0);
    } else if (e.key === ' ') {
      handleTogglePauseClock();
    } else if (e.key === 'q' || e.key === 'Q') {
      e.preventDefault();
      if (simHost.state._openHeroSheetId) {
        handleCloseHeroSheet();
      } else {
        const selOw = getSelectedOverworldUnit(simHost.state);
        const hId = (selOw && selOw.leaderHeroId) || null;
        if (simHost.state.activeView === WARGAME_VIEWS.OVERWORLD) {
          simHost.state._spellbookActiveContext = 'overworld';
        }
        handleOpenHeroSheet(hId);
      }
    } else if (e.key >= '1' && e.key <= '4' && simHost.state.activeView === WARGAME_VIEWS.OVERWORLD && !simHost.state._openHeroSheetId) {
      const selOw = getSelectedOverworldUnit(simHost.state);
      if (selOw && selOw.leaderHeroId) {
        e.preventDefault();
        handleOverworldQuickSlot(parseInt(e.key, 10) - 1);
      } else if (e.key === '1') {
        handleSetSimSpeed(1);
      } else if (e.key === '2') {
        handleSetSimSpeed(2);
      }
    } else if (e.key === '1') {
      handleSetSimSpeed(1);
    } else if (e.key === '2') {
      handleSetSimSpeed(2);
    } else if (e.key === '5') {
      handleSetSimSpeed(5);
    } else if (e.key === 'i' || e.key === 'I' || e.key === 'c' || e.key === 'C') {
      if (simHost.state._openHeroSheetId) handleCloseHeroSheet();
      else handleOpenHeroSheet();
    } else if (e.key === 'Escape' && simHost.state._openHeroSheetId) {
      handleCloseHeroSheet();
    }
  });
}

// ---------------------------------------------------------------------------
// Main Real-Time Simulation Loop
// ---------------------------------------------------------------------------
let lastUiSyncRealMs = 0;

function wargameMainLoop(timestamp) {
  if (!lastFrameTimestamp) lastFrameTimestamp = timestamp;
  const elapsedRealMs = Math.min(250, timestamp - lastFrameTimestamp);
  lastFrameTimestamp = timestamp;

  if (remoteController.isRemoteMode()) {
    // Online Authoritative Mode: NEVER tick local simHost clock or write localStorage!
    // Render display-only Overworld animation frames smoothly within server-confirmed segments,
    // and refresh display-only DOM countdown timers & progress bars on a throttled 500ms tick.
    if (remoteController.isRemoteWorkspaceActive()) {
      if (appContext.getActiveContext() === APP_CONTEXTS.DUNGEON) {
        if (activeRendererBackend === RENDER_BACKENDS.CANVAS_2D || !featureFlags.isEnabled('experimental_renderer_seam')) {
          renderDungeonCanvas();
        } else if (threeRendererController) {
          syncExperimentalRendererView();
        }
      } else {
        const rHost = remoteController.getActiveHost();
        const rUi = remoteController.getRemoteUiState();
        if (rHost && rUi && rUi.activeView === WARGAME_VIEWS.OVERWORLD) {
          stepOverworldEdgeScroll(elapsedRealMs / 1000, rHost.state);
          renderWargameOverworldCanvas(rHost);
        }
        if (timestamp - lastUiSyncRealMs >= 500) {
          lastUiSyncRealMs = timestamp;
          remoteController.syncRemoteDisplayTick();
        }
      }
    }
    requestAnimationFrame(wargameMainLoop);
    return;
  }

  if (appContext.getActiveContext() === APP_CONTEXTS.DUNGEON) {
    if (activeRendererBackend === RENDER_BACKENDS.CANVAS_2D || !featureFlags.isEnabled('experimental_renderer_seam')) {
      renderDungeonCanvas();
    } else {
      const dh = gameState && gameState.hero ? gameState.hero : null;
      const dFloor = gameState && gameState.dungeon ? ensureDungeonFloorHydrated(gameState.dungeon, gameState.dungeon.currentFloor) : null;
      const monCount = dFloor && Array.isArray(dFloor.monsters) ? dFloor.monsters.length : 0;
      const facingStr = (dh && dh.facing) ? (dh.facing.dx + ',' + dh.facing.dy) : '0,1';
      const dKey = [
        activeRendererBackend,
        gameState && gameState.dungeon ? gameState.dungeon.currentFloor : 0,
        gameState ? gameState.turn : 0,
        dh ? dh.x : 0,
        dh ? dh.y : 0,
        dh ? dh.hp : 0,
        facingStr,
        monCount,
        dungeonActionCueSeq
      ].join('|');
      if (dKey !== lastDungeonRendererSyncKey) {
        lastDungeonRendererSyncKey = dKey;
        syncExperimentalRendererView();
      }
    }
    if (!isPracticeSession(gameState)) {
      autoSaveAccumulatorMs += elapsedRealMs;
      if (autoSaveAccumulatorMs >= 5000) {
        autoSaveAccumulatorMs = 0;
        simHost.save();
      }
    }
  } else if (simHost.state.world && simHost.state.campaignPhase !== CAMPAIGN_PHASES.TITLE) {
    appContext.syncFromCampaignPhase();
    simHost.stepClock(elapsedRealMs);

    autoSaveAccumulatorMs += elapsedRealMs;
    if (autoSaveAccumulatorMs >= 5000) {
      autoSaveAccumulatorMs = 0;
      simHost.save();
    }

    if (simHost.state.activeView === WARGAME_VIEWS.OVERWORLD) {
      stepOverworldEdgeScroll(elapsedRealMs / 1000, simHost.state);
      renderWargameOverworldCanvas(simHost);
    }

    // CB-03 -> CB-04: Transition Victory/Defeat banner (~2s) cleanly into Battle Results Popup
    if (simHost.state._battleOutcomeBanner && Date.now() >= simHost.state._battleOutcomeBanner.expiresAtRealMs) {
      simHost.state._battleResultsPopup = simHost.state._battleOutcomeBanner.report || null;
      simHost.state._battleOutcomeBanner = null;
      simHost.state._dirty = true;
    }

    updateHeaderFastTick(simHost);

    // Throttle DOM rebuilds so buttons don't get destroyed mid-click
    if (simHost.state._dirty || (timestamp - lastUiSyncRealMs >= 400)) {
      lastUiSyncRealMs = timestamp;
      simHost.state._dirty = false;
      drainPendingProgressionNotices();
      syncWargameUI(simHost);
      remoteController.syncAuthorityHeaderAndModals();
      syncExperimentalRendererView();
    }
  }

  requestAnimationFrame(wargameMainLoop);
}

export const WargameApp = {
  simHost: simHost,
  evaluateWargameSelfTests: evaluateWargameSelfTests,
  handleStartNewCampaignSubmit: handleStartNewCampaignSubmit,
  handleContinueCampaignClick: handleContinueCampaignClick,
  handleResetToTitle: handleResetToTitle,
  handleSwitchView: handleSwitchView,
  handleSetSimSpeed: handleSetSimSpeed,
  handleTogglePauseClock: handleTogglePauseClock,
  handleStepOverworld: handleStepOverworld,
  handleFoundCity: handleFoundCity,
  handleCancelCityEstablishment: handleCancelCityEstablishment,
  handleRespawnSettler: handleRespawnSettler,
  handleCancelMarch: handleCancelMarch,
  handleSelectCityPlot: handleSelectCityPlot,
  handleMoveBuilding: handleMoveBuilding,
  handleStartMoveMode: handleStartMoveMode,
  handleCancelMoveMode: handleCancelMoveMode,
  handleQueueBuilding: handleQueueBuilding,
  handleCancelBuilding: handleCancelBuilding,
  handleDemolishBuilding: handleDemolishBuilding,
  handleCancelDemolishPreview: handleCancelDemolishPreview,
  handleConfirmDemolishCompletion: handleConfirmDemolishCompletion,
  handleRecruitHero: handleRecruitHero,
  handleRecruitSettler: handleRecruitSettler,
  handleCancelRecruitment: handleCancelRecruitment,
  handleClaimTask: handleClaimTask,
  handleSelectPartyByHero: handleSelectPartyByHero,
  handleOpenHeroSheet: handleOpenHeroSheet,
  handleCloseHeroSheet: handleCloseHeroSheet,
  handleToggleRetireHeroConfirm: handleToggleRetireHeroConfirm,
  handleEquipHeroItem: handleEquipHeroItem,
  handleUnequipHeroItem: handleUnequipHeroItem,
  handleAutoEquipHero: handleAutoEquipHero,
  handleDepositToCityStorage: handleDepositToCityStorage,
  handleWithdrawFromCityStorage: handleWithdrawFromCityStorage,
  handleDumpHeroBagToCity: handleDumpHeroBagToCity,
  handleSetOverallLeader: handleSetOverallLeader,
  handleDismissHero: handleDismissHero,
  handleSetTroopRecruitLevel: handleSetTroopRecruitLevel,
  handleSetTroopRecruitQty: handleSetTroopRecruitQty,
  handleSetTroopUpgradeQty: handleSetTroopUpgradeQty,
  handleTrainTroops: handleTrainTroops,
  handleUpgradeTroops: handleUpgradeTroops,
  handleDisbandTroopsByLevel: handleDisbandTroopsByLevel,
  handleOpenDeployArmyModal: handleOpenDeployArmyModal,
  handleCloseDeployArmyModal: handleCloseDeployArmyModal,
  handleSetDeployFormationType: handleSetDeployFormationType,
  handleSelectDeployHeroParty: handleSelectDeployHeroParty,
  handleStartPickDeployHex: handleStartPickDeployHex,
  handleSetDiscoveryFilter: handleSetDiscoveryFilter,
  handleLocateOverworldHex: handleLocateOverworldHex,
  handleInspectMilitaryTarget: handleInspectMilitaryTarget,
  handleCloseMilitaryTargetInspector: handleCloseMilitaryTargetInspector,
  handleDismissBattleResultsPopup: handleDismissBattleResultsPopup,
  handleOpenLastBattleReport: handleOpenLastBattleReport,
  handleAssignArmyToTarget: handleAssignArmyToTarget,
  handleSetDeployTargetCoord: handleSetDeployTargetCoord,
  handleSetDeployTroopQty: handleSetDeployTroopQty,
  handleToggleDeployStayDeployed: handleToggleDeployStayDeployed,
  handleConfirmDeployArmy: handleConfirmDeployArmy,
  handleSelectOverworldUnit: handleSelectOverworldUnit,
  handleReturnArmyHome: handleReturnArmyHome,
  handleSetArmyReturnPolicy: handleSetArmyReturnPolicy,
  handleCancelTroopTraining: handleCancelTroopTraining,
  handleDisbandTroops: handleDisbandTroops,
  handleOpenFacilityModal: handleOpenFacilityModal,
  handleSwitchFacilityTab: handleSwitchFacilityTab,
  handleToggleFacilityInfo: handleToggleFacilityInfo,
  handleToggleBuildingLevels: handleToggleBuildingLevels,
  handleToggleFacilityDemolishConfirm: handleToggleFacilityDemolishConfirm,
  handleClosePlotPopup: handleClosePlotPopup,
  handleOpenScreenInfo: handleOpenScreenInfo,
  handleCloseScreenInfo: handleCloseScreenInfo,
  handleToggleMobileDrawer: handleToggleMobileDrawer,
  handleToggleMobilePreview: handleToggleMobilePreview,
  handleToggleCityProjection: handleToggleCityProjection,
  handleCloseFacilityModal: handleCloseFacilityModal,
  handleSmeltIngots: handleSmeltIngots,
  handleQueueCrafting: handleQueueCrafting,
  handleCancelCrafting: handleCancelCrafting,
  handleReorderCraftingQueue: handleReorderCraftingQueue,
  handleBrewProvision: handleBrewProvision,
  handleTransferCityProvision: handleTransferCityProvision,
  handleSelectForgeSlot: handleSelectForgeSlot,
  handleSelectTemperOwner: handleSelectTemperOwner,
  handleForgeEquipment: handleForgeEquipment,
  handleTemperEquipment: handleTemperEquipment,
  handlePunchSocket: handlePunchSocket,
  handleSocketCityGem: handleSocketCityGem,
  handleUnsocketCityGem: handleUnsocketCityGem,
  handleMarketTrade: handleMarketTrade,
  handleMarketBuyEquipment: handleMarketBuyEquipment,
  handleMarketLiquidateItem: handleMarketLiquidateItem,
  handleMerchantSetTab: handleMerchantSetTab,
  handleMerchantSetFilter: handleMerchantSetFilter,
  handleMerchantSetSort: handleMerchantSetSort,
  handleMerchantSetInventoryTarget: handleMerchantSetInventoryTarget,
  handleMerchantSelectHero: handleMerchantSelectHero,
  handleMerchantInspect: handleMerchantInspect,
  handleMerchantCloseInspect: handleMerchantCloseInspect,
  handleMerchantToggleLock: handleMerchantToggleLock,
  handleAcademyStudySession: handleAcademyStudySession,
  handleAssignHeroToParty: handleAssignHeroToParty,
  handleMarchToDungeon: handleMarchToDungeon,
  handleReturnToCity: handleReturnToCity,
  handleExitDungeonToSurface: handleExitDungeonToSurface,
  handleEnterDungeon: handleEnterDungeon,
  handleDungeonMove: handleDungeonMove,
  handleDungeonTileClick: handleDungeonTileClick,
  handleDungeonWait: handleDungeonWait,
  handleDungeonUseStairs: handleDungeonUseStairs,
  handleDungeonSpendStat: handleDungeonSpendStat,
  handleDismissLevelUpNotification: dismissLevelUpNotification,
  handleToggleDungeonInventory: handleToggleDungeonInventory,
  handleDungeonEquipItem: handleDungeonEquipItem,
  handleDungeonUnequipItem: handleDungeonUnequipItem,
  handleDungeonAutoEquip: handleDungeonAutoEquip,
  handleDungeonDropItem: handleDungeonDropItem,
  handleDungeonSkill: handleDungeonSkill,
  handleDungeonAbilityClick: handleDungeonAbilityClick,
  handleDungeonAbilityHover: handleDungeonAbilityHover,
  handleCancelDungeonTargeting: handleCancelDungeonTargeting,
  handleDungeonQuickSlot: handleDungeonQuickSlot,
  handleOverworldQuickSlot: handleOverworldQuickSlot,
  handleToggleBuildingCategory: handleToggleBuildingCategory,
  handleToggleDungeonSpellbook: handleToggleDungeonSpellbook,
  handleSpellbookFilter: handleSpellbookFilter,
  handleAssignQuickSlot: handleAssignQuickSlot,
  handleAssignItemQuickSlot: handleAssignItemQuickSlot,
  handleClearQuickSlot: handleClearQuickSlot,
  handleSwapQuickSlots: handleSwapQuickSlots,
  handleToggleDungeonItemPicker: handleToggleDungeonItemPicker,
  handleDungeonUseItem: handleDungeonUseItem,
  handleSpellbookCast: handleSpellbookCast,
  handleStrategicAbility: handleStrategicAbility,
  handleDungeonTonic: handleDungeonTonic,
  handleDungeonRecall: handleDungeonRecall,
  handleDungeonSurfaceExit: handleDungeonSurfaceExit,
  appContext: appContext,
  handleOpenResearchHub: function(treeId) {
    if (remoteController.isRemoteWorkspaceActive()) {
      const rUi = remoteController.getRemoteUiState();
      rUi.researchHubOpen = true;
      if (treeId) rUi.researchSelectedTreeId = treeId;
      remoteController.syncRemoteWorkspace();
      return;
    }
    handleOpenResearchHub(simHost, treeId);
  },
  handleCloseResearchHub: function() {
    if (remoteController.isRemoteWorkspaceActive()) {
      const rUi = remoteController.getRemoteUiState();
      rUi.researchHubOpen = false;
      renderProgressionModals(remoteController.getActiveHost());
      return;
    }
    handleCloseResearchHub(simHost);
  },
  handleSelectResearchTree: function(treeId) {
    if (remoteController.isRemoteWorkspaceActive()) {
      remoteController.getRemoteUiState().researchSelectedTreeId = treeId || null;
      remoteController.syncRemoteWorkspace();
      return;
    }
    handleSelectResearchTree(simHost, treeId);
  },
  handleBackToResearchOverview: function() {
    if (remoteController.isRemoteWorkspaceActive()) {
      remoteController.getRemoteUiState().researchSelectedTreeId = null;
      remoteController.getRemoteUiState().researchSelectedItemId = null;
      remoteController.syncRemoteWorkspace();
      return;
    }
    handleBackToResearchOverview(simHost);
  },
  handleSelectResearchNode: function(itemId) {
    if (remoteController.isRemoteWorkspaceActive()) {
      remoteController.getRemoteUiState().researchSelectedItemId = itemId || null;
      remoteController.syncRemoteWorkspace();
      return;
    }
    handleSelectResearchNode(simHost, itemId);
  },
  handleOpenTrainingHub: function(optsOrTreeId) {
    if (remoteController.isRemoteWorkspaceActive()) {
      const rUi = remoteController.getRemoteUiState();
      rUi.trainingHubOpen = true;
      rUi.trainingFeedbackMsg = '';
      rUi.trainingArmedCancelEntryId = null;
      if (optsOrTreeId && typeof optsOrTreeId === 'object') {
        if (optsOrTreeId.domain) rUi.trainingDomainFilter = optsOrTreeId.domain;
        if (optsOrTreeId.sourceFacilityId !== undefined) rUi.trainingSourceFacilityId = optsOrTreeId.sourceFacilityId;
        if (optsOrTreeId.facilityId) rUi.trainingSourceFacilityId = optsOrTreeId.facilityId;
        if (optsOrTreeId.heroId) rUi.trainingSelectedHeroId = optsOrTreeId.heroId;
        if (optsOrTreeId.courseId) rUi.trainingSelectedItemId = optsOrTreeId.courseId;
      } else if (typeof optsOrTreeId === 'string') {
        if (optsOrTreeId === 'tr_tree_fighters' || optsOrTreeId === 'tr_tree_martial') rUi.trainingDomainFilter = 'fighters';
        else if (optsOrTreeId === 'tr_tree_mages') rUi.trainingDomainFilter = 'mages';
        else if (optsOrTreeId === 'tr_tree_temple') rUi.trainingDomainFilter = 'temple';
        else if (optsOrTreeId === 'tr_tree_rangers') rUi.trainingDomainFilter = 'rangers';
        else if (optsOrTreeId === 'tr_tree_adventurers' || optsOrTreeId === 'tr_tree_delving') rUi.trainingDomainFilter = 'adventurers';
        else rUi.trainingDomainFilter = optsOrTreeId;
        rUi.trainingSourceFacilityId = null;
      }
      const modal = document.getElementById('wgTrainingModal');
      if (modal) modal.classList.remove('hidden');
      remoteController.syncRemoteWorkspace();
      return;
    }
    handleOpenTrainingHub(simHost, optsOrTreeId);
  },
  handleCloseTrainingHub: function() {
    if (remoteController.isRemoteWorkspaceActive()) {
      remoteController.getRemoteUiState().trainingHubOpen = false;
      const modal = document.getElementById('wgTrainingModal');
      if (modal) modal.classList.add('hidden');
      remoteController.syncRemoteWorkspace();
      return;
    }
    handleCloseTrainingHub(simHost);
  },
  handleSelectTrainingTree: function(treeId) {
    if (remoteController.isRemoteWorkspaceActive()) {
      const rUi = remoteController.getRemoteUiState();
      rUi.trainingDomainFilter = treeId || 'all';
      rUi.trainingSelectedItemId = null;
      remoteController.syncRemoteWorkspace();
      return;
    }
    handleSelectTrainingTree(simHost, treeId);
  },
  handleBackToTrainingOverview: function() {
    if (remoteController.isRemoteWorkspaceActive()) {
      const rUi = remoteController.getRemoteUiState();
      rUi.trainingDomainFilter = 'all';
      rUi.trainingSelectedItemId = null;
      remoteController.syncRemoteWorkspace();
      return;
    }
    handleBackToTrainingOverview(simHost);
  },
  handleSelectTrainingNode: function(tid) {
    if (remoteController.isRemoteWorkspaceActive()) {
      remoteController.getRemoteUiState().trainingSelectedItemId = tid || null;
      remoteController.syncRemoteWorkspace();
      return;
    }
    handleSelectTrainingNode(simHost, tid);
  },
  handleSetTrainingFilter: function(kind, val) {
    if (remoteController.isRemoteWorkspaceActive()) {
      const rUi = remoteController.getRemoteUiState();
      if (kind === 'domain') {
        rUi.trainingDomainFilter = val || 'all';
        rUi.trainingSourceFacilityId = null;
      } else if (kind === 'category') {
        rUi.trainingCategoryFilter = val || 'all';
      }
      remoteController.syncRemoteWorkspace();
      return;
    }
    handleSetTrainingFilterAction(simHost, kind, val);
  },
  handleClearTrainingSourceFilter: function() {
    if (remoteController.isRemoteWorkspaceActive()) {
      remoteController.getRemoteUiState().trainingSourceFacilityId = null;
      remoteController.syncRemoteWorkspace();
      return;
    }
    handleClearTrainingSourceFilterAction(simHost);
  },
  handleArmCancelActiveTraining: function(entryId) {
    if (remoteController.isRemoteWorkspaceActive()) {
      const rUi = remoteController.getRemoteUiState();
      rUi.trainingArmedCancelEntryId = (rUi.trainingArmedCancelEntryId === entryId) ? null : entryId;
      remoteController.syncRemoteWorkspace();
      return;
    }
    handleArmCancelActiveTrainingAction(simHost, entryId);
  },
  handleStartResearch: function(itemId) { return handleStartResearchAction(remoteController.getActiveHost(), itemId, appCommandRouter); },
  handlePauseResearch: function(itemId) { return handlePauseResearchAction(remoteController.getActiveHost(), itemId, appCommandRouter); },
  handleResumeResearch: function(itemId) { return handleResumeResearchAction(remoteController.getActiveHost(), itemId, appCommandRouter); },
  handleCancelResearch: function(itemId) { return handleCancelResearchAction(remoteController.getActiveHost(), itemId, appCommandRouter); },
  handleReorderResearchQueue: function(fromIdx, toIdx) {
    return appCommandRouter.dispatchAsPlayer({
      type: COMMAND_TYPES.REORDER_RESEARCH_QUEUE,
      payload: { fromIdx: Number(fromIdx), toIdx: Number(toIdx) }
    });
  },
  handleSelectTrainingHero: function(heroId) {
    if (remoteController.isRemoteWorkspaceActive()) {
      remoteController.getRemoteUiState().trainingSelectedHeroId = heroId || null;
      remoteController.syncRemoteWorkspace();
      return;
    }
    handleSelectTrainingHeroAction(simHost, heroId);
  },
  handleStartHeroTraining: function(heroId, tid) { return handleStartHeroTrainingAction(remoteController.getActiveHost(), heroId, tid, appCommandRouter); },
  handleCancelHeroTraining: function(heroId, tid) { return handleCancelHeroTrainingAction(remoteController.getActiveHost(), heroId, tid, appCommandRouter); },
  handleRemovePendingHeroTraining: function(entryId) { return handleRemovePendingHeroTrainingAction(remoteController.getActiveHost(), entryId, appCommandRouter); },
  handleReorderHeroTrainingQueue: function(fromIdx, toIdx) { return handleReorderHeroTrainingQueueAction(remoteController.getActiveHost(), fromIdx, toIdx, appCommandRouter); },
  handleEnterTrainingPractice: handleEnterTrainingPractice,
  handleResumeRemotePracticeSession: handleResumeRemotePracticeSession,
  handleTriggerPracticeTrialAbility: handleTriggerPracticeTrialAbility,
  handleResetPracticeHall: handleResetPracticeHall,
  handleExitPracticeHall: handleExitPracticeHall,
  handleNavigateToPrerequisite: function(kind, id) { return handleNavigateToPrerequisiteAction(simHost, kind, id); },
  handleReturnFromPrerequisite: function() { return handleReturnFromPrerequisiteAction(simHost); },
  handleOpenDevTrainingTab: handleOpenDevTrainingTab,
  handleDevStepClock: handleDevStepClock,
  handleDevSetCampaignPhase: handleDevSetCampaignPhase,
  handleToggleDevConsole: handleToggleDevConsole,
  handleSelectDevConsoleTab: handleSelectDevConsoleTab,
  handleRunDevConsoleCommand: handleRunDevConsoleCommand,
  handleClearDevConsole: handleClearDevConsole,
  handleDevConsoleHelp: handleDevConsoleHelp,
  devConsole: devConsole,
  handleSelectCity: handleSelectCity,
  handleReorderBuildingQueue: handleReorderBuildingQueue,
  dispatchPlayerCommand: function(req) { return appCommandRouter.dispatchAsPlayer(req); },
  getCommandAuditLog: function() { return appCommandRouter.getPrivilegedAuditLog(); },
  getViewProjection: function(kind, cityId) {
    const ctx = appCommandRouter.buildPlayerContext();
    if (kind === 'overworld') return projectOverworldView(simHost.state, ctx);
    if (kind === 'city') return projectCityView(simHost.state, cityId || null, ctx);
    if (kind === 'owned_cities') return projectOwnedCitiesSummary(simHost.state, ctx);
    if (kind === 'progression') return projectPlayerProgressionSummary(simHost.state, ctx);
    if (kind === 'dungeon') return projectDungeonView(gameState, appContext, ctx);
    return { ok: false, code: 'INVALID_PAYLOAD', reason: 'Unknown projection kind "' + String(kind || '') + '". Valid: overworld, city, owned_cities, progression, dungeon.', data: null };
  },
  getFeatureFlags: function() { return featureFlags.getSnapshot(); },
  handleSetExperimentalRendererSeam: handleSetExperimentalRendererSeam,
  handleSetExperimentalRendererMode: handleSetExperimentalRendererMode,
  handleToggleExpandedViewport: handleToggleExpandedViewport,
  handleDownloadBenchmarkJson: handleDownloadBenchmarkJson,
  handleDownloadBenchmarkMarkdown: handleDownloadBenchmarkMarkdown,
  handleCloseBenchmarkModal: handleCloseBenchmarkModal,
  getExperimentalRendererStatus: getExperimentalRendererStatus,
  runExperimentalRendererBenchmark: runExperimentalRendererBenchmark,
  handleRunRendererBenchmarkClick: handleRunRendererBenchmarkClick,
  handleDevSetCurrency: function(cid, val) { return devConsole.devSetCurrency(cid, val); },
  handleDevAddCurrency: function(cid, delta) { return devConsole.devGrantResearchPoints(cid, delta); },
  handleDevAddStockpile: function(rid, delta) { return devConsole.adjustCityResource(rid, delta, null); },
  handleDevSetConfig: function(key, val) { return devConsole.devSetConfigOverride(key, val); },
  handleDevResetConfigs: function() { return devConsole.devResetConfigOverrides(); },
  handleDevTimeJump: function(sec) { return devConsole.devTimeJump(sec); },
  handleDevCompleteQueues: function() { return devConsole.devCompleteAllQueues(); },
  handleDevSpawnCombatSite: function(opts) {
    const res = devConsole.devSpawnCombatSite(opts);
    syncWargameUI(simHost);
    return res;
  },
  syncWargameUI: function() {
    if (remoteController.isRemoteWorkspaceActive()) { remoteController.syncRemoteWorkspace(); return; }
    syncWargameUI(simHost);
    remoteController.syncAuthorityHeaderAndModals();
  },
  enterRemoteAuthorityMode: function(explicitApiBaseUrl) {
    const detected = detectRemoteAuthorityMode();
    return remoteController.enterRemoteMode(explicitApiBaseUrl || detected.apiBaseUrl);
  },
  handleRemoteLogin: function() { return remoteController.handleRemoteLogin(); },
  handleRemoteEnterCampaign: function() { return remoteController.handleRemoteEnterCampaign(); },
  handleRemoteSwitchCampaign: function() { return remoteController.handleRemoteSwitchCampaign(); },
  handleRemoteSwitchAccount: function() { return remoteController.handleRemoteSwitchAccount(); },
  handleRemoteLogout: function() { return remoteController.handleRemoteLogout(); },
  handleExitRemoteToLocal: function() { return remoteController.handleExitRemoteToLocal(); },
  handleRemoteRetry: function() { return remoteController.handleRemoteRetry(); },
  handleRemoteRefresh: function() { return remoteController.handleRemoteRefresh(); },
  handleOpenAcceleratorInventory: function() { return remoteController.handleOpenAcceleratorInventory(); },
  handleCloseAcceleratorInventory: function() { return remoteController.handleCloseAcceleratorInventory(); },
  handleOpenAccelPicker: function(t, id, cid, lbl, rem) { return remoteController.handleOpenAccelPicker(t, id, cid, lbl, rem); },
  handleCloseAccelPicker: function() { return remoteController.handleCloseAccelPicker(); },
  handleSetAccelQty: function(k, v) { return remoteController.handleSetAccelQty(k, v); },
  handleAdjustAccelQty: function(k, d) { return remoteController.handleAdjustAccelQty(k, d); },
  handleToggleAccelAllowExcess: function(c) { return remoteController.handleToggleAccelAllowExcess(c); },
  handleApplyAccelerators: function() { return remoteController.handleApplyAccelerators(); },
  getRemoteController: function() { return remoteController; }
};

export function bootstrapWargame() {
  if (wargameBootstrapped) return;
  wargameBootstrapped = true;

  // CB-02 & CB-03: Subscribe presentation feedback strictly to authoritative combat events
  simHost.eventStream.subscribe(STREAM_TOPICS.ARMY_COMBAT_ROUND_RESOLVED, function(ev) {
    if (ev && ev.payload) {
      spawnOverworldCasualtyFloaters(ev.payload);
      simHost.state._dirty = true;
    }
  });
  simHost.eventStream.subscribe(STREAM_TOPICS.ARMY_COMBAT_RESOLVED, function(ev) {
    if (ev && ev.payload) {
      const rpt = ev.payload;
      simHost.state._battleOutcomeBanner = {
        battleId: rpt.battleId || null,
        victory: Boolean(rpt.victory),
        armyName: rpt.armyName || 'Field Army',
        targetName: rpt.targetName || 'Military Target',
        report: rpt,
        expiresAtRealMs: Date.now() + (BATTLE_OUTCOME_BANNER_DURATION_MS || 2000)
      };
      simHost.state._battleResultsPopup = null;
      simHost.state._dirty = true;
    }
  });

  simHost.eventStream.subscribe(STREAM_TOPICS.OVERWORLD_SKIRMISH, function(ev) {
    if (ev && ev.payload) {
      const sk = ev.payload;
      if (typeof sk.x === 'number' && typeof sk.y === 'number') {
        spawnOverworldCasualtyFloaters({
          x: sk.x,
          y: sk.y,
          attackerLosses: sk.damageTaken || 0,
          defenderLosses: sk.victory ? 1 : 0
        });
      }
      simHost.state._battleOutcomeBanner = {
        battleId: 'skirmish_' + (sk.hostileId || Date.now()),
        isSkirmish: true,
        victory: Boolean(sk.victory),
        armyName: sk.unitName || 'Hero Party',
        targetName: sk.hostileName || 'Wandering Hostile',
        summary: sk.victory
          ? ('Skirmish Victory! Took ' + (sk.damageTaken || 0) + ' dmg • +' + (sk.rewardGold || 0) + 'g, +' + (sk.rewardOre || 0) + ' Ore, +' + (sk.rewardXp || 0) + ' XP')
          : ('Retreated to ' + (sk.retreatedToCity || 'Bastion') + ' after taking ' + (sk.damageTaken || 0) + ' dmg'),
        report: null,
        expiresAtRealMs: Date.now() + (BATTLE_OUTCOME_BANNER_DURATION_MS || 2000) + 1500
      };
      simHost.state._dirty = true;
    }
  });

  setupWargameListeners();
  appContext.syncFromCampaignPhase();
  syncWargameUI(simHost);
  requestAnimationFrame(wargameMainLoop);

  const remoteMode = detectRemoteAuthorityMode();
  if (remoteMode.enabled) {
    remoteController.enterRemoteMode(remoteMode.apiBaseUrl);
  } else {
    remoteController.syncRemoteWorkspace();
  }
}

if (typeof window !== 'undefined') {
  window.WargameApp = WargameApp;
  window.WargameSimHost = simHost;

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      window.addEventListener('DOMContentLoaded', bootstrapWargame);
    } else {
      bootstrapWargame();
    }
  }
}
