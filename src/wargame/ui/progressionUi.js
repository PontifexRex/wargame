// =============================================================================
// SEPARATE RESEARCH & HERO DEVELOPMENT TRAINING SCREENS (TR-02 Read-Only UI)
// 100% Read-Only Renderers (zero render-time state mutations or ledger writes):
//   - Dedicated Research Screen (#wgResearchModal): Overview -> Node Graph & Detail
//   - Dedicated Hero Development Training Hub (#wgTrainingModal):
//     * Guild/domain & category filters + Eligible-only toggle + Clear Filter pill
//     * Hero switcher with In City / Away / Training status & Perm vs. Eff stats
//     * Single combined player queue (Active X/1, Pending Y/5) with blocked-head
//       reason banner, reorder (↑/↓), free pending remove, and inline 2-step
//       active cancel warning (0% refund, unfinished instruction lost)
//     * All 5 guilds, 21 trainable class abilities, Resilient Grit, disciplines &
//       9 broad Lore courses + Practice Hall qualification launch CTA
//   - All state mutations dispatch strictly through simHost.dispatch(COMMAND_TYPES.*)
// =============================================================================

import { ensureProgressionState, getPlayerResearchQueue, getPlayerTrainingQueue } from '../../progression/progressionState.js';
import { createAppCommandRouter } from '../../core/appCommandRouter.js';
import {
  OWNER_TYPES,
  DEFAULT_CURRENCY_DEFINITIONS,
  getCurrencyBalance,
  formatRpDisplay
} from '../../progression/currencyService.js';
import {
  PROTOTYPE_RESEARCH_TREES,
  PROTOTYPE_RESEARCH_ITEMS,
  getAllTrainingTrees,
  getAllTrainingDefinitions
} from '../../progression/researchCatalog.js';
import { evaluateResearchEligibility } from '../../progression/eligibilityService.js';
import { processPassiveAccrual } from '../../progression/accrualService.js';
import { buildOwnerProgressLookup } from '../../progression/queueService.js';
import {
  SUBJECT_TYPES,
  evaluateTrainingEligibility,
  getSubjectTrainingSummary
} from '../../progression/trainingService.js';
import {
  HERO_DEVELOPMENT_SUBJECTS,
  getEffectiveSubjectCap,
  getHeroCampaignPhase,
  getHeroPendingQualifications,
  getSubjectThresholdForNextLevel
} from '../../progression/heroDevelopment.js';
import { hasAbilityAccess, getGrantedAbilitySources } from '../../core/abilityEngine.js';
import { isTreeCompleted } from '../../progression/milestonesAndAnalytics.js';
import { getConfigValue } from '../../progression/configRegistry.js';
import { getPrimaryCity } from '../engine/state.js';
import { getCityAcademyBenefitEffects, isHeroPresentAtCity } from '../data/buildings.js';
import { collectActiveEffects, resolveNumericStat, EFFECT_TYPES } from '../../progression/benefitService.js';
import { getProductionImageSrc } from '../../ui/shared/assetRegistry.js';
import { getCanonicalPlayerId } from '../../core/canonicalIdentity.js';
import { COMMAND_TYPES } from '../constants.js';

function _puiGetPlayerId(simHost) {
  return getCanonicalPlayerId(simHost ? simHost.state : null);
}

// Floor to tenths (e.g. 12.49 -> "12.4", 0.09 -> "0.0") per UI Design System §7.2
export function formatRpTenths(val) {
  const num = Number(val || 0);
  const floored = Math.floor((num + 1e-9) * 10) / 10;
  return floored.toFixed(1);
}

// Render open/filled pips (e.g. ● ○ ○) for multi-level items
export function renderLevelPipsHtml(currentLevel, maxLevel) {
  const maxL = Math.max(1, Number(maxLevel || 1));
  const curL = Math.max(0, Math.min(maxL, Number(currentLevel || 0)));
  const pips = [];
  for (let i = 1; i <= maxL; i++) {
    const filled = i <= curL;
    pips.push(filled
      ? '<span class="inline-block w-2 h-2 rounded-full bg-[#fbbf24] shadow-[0_0_6px_rgba(251,191,36,0.8)]"></span>'
      : '<span class="inline-block w-2 h-2 rounded-full border border-[#64748b] bg-[#080b11]"></span>');
  }
  return '<span class="inline-flex items-center gap-1" title="Level ' + curL + ' / ' + maxL + '">' + pips.join('') + '</span>';
}

function _puiFormatDurationShort(sec) {
  const s = Math.max(0, Math.round(Number(sec || 0)));
  if (s < 60) return s + 's';
  if (s < 3600) return Math.floor(s / 60) + 'm ' + (s % 60) + 's';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h + 'h ' + m + 'm';
}

function _puiComputeEffectiveRates(prog, city, pid) {
  const acadEffects = getCityAcademyBenefitEffects(city);
  const activeEffs = collectActiveEffects(prog, { playerId: pid, extraEffects: acadEffects });
  const genAdditive = resolveNumericStat(0, 'rp_general', activeEffs.modifiers, { effectType: EFFECT_TYPES.ACCRUAL_MODIFIER }).finalValue;
  const speedAdditive = resolveNumericStat(0, 'personal', activeEffs.modifiers, { effectType: EFFECT_TYPES.RESEARCH_SPEED_MODIFIER }).finalValue;
  const trainSpeedAdditive = resolveNumericStat(0, 'hero', activeEffs.modifiers, { effectType: EFFECT_TYPES.TRAINING_SPEED_MODIFIER }).finalValue;

  const baseGenRate = getConfigValue(prog, 'passive_rp_general_per_sec');
  const effectiveGenRate = Math.round((baseGenRate * (1 + genAdditive)) * 10000000) / 10000000;
  const baseAdvAction = getConfigValue(prog, 'activity_rp_dungeon_move');
  const baseWarKill = getConfigValue(prog, 'activity_rp_monster_defeat');
  const baseWarAction = getConfigValue(prog, 'activity_rp_warrior_action');
  const globalResMult = getConfigValue(prog, 'global_research_speed_mult') || 1;
  const globalTrainMult = getConfigValue(prog, 'global_training_speed_mult') || 1;

  return {
    baseGenRate: baseGenRate,
    genAdditive: genAdditive,
    effectiveGenRate: effectiveGenRate,
    baseAdvAction: baseAdvAction,
    baseWarKill: baseWarKill,
    baseWarAction: baseWarAction,
    researchSpeedBonus: ((1 + speedAdditive) * globalResMult) - 1,
    trainingSpeedBonus: ((1 + trainSpeedAdditive) * globalTrainMult) - 1
  };
}

// Explicit wall-clock General RP accrual helper (called by live loop/tests — NEVER by UI render!)
export function tickWorldProgression(simHost, explicitWallNowMs) {
  if (!simHost || !simHost.state || !simHost.state.world) return;
  const world = simHost.state.world;
  const prog = ensureProgressionState(world);
  const wallNowMs = typeof explicitWallNowMs === 'number' ? explicitWallNowMs : Date.now();
  const pid = _puiGetPlayerId(simHost);
  const city = getPrimaryCity(simHost.state);
  const rates = _puiComputeEffectiveRates(prog, city, pid);

  if (typeof prog.lastWallClockAtMs !== 'number') prog.lastWallClockAtMs = wallNowMs;
  const wallDeltaMs = Math.max(0, wallNowMs - prog.lastWallClockAtMs);
  if (wallDeltaMs >= 1000) {
    const prevAccrual = typeof prog.lastAccrualAtMs === 'number' ? prog.lastAccrualAtMs : 0;
    processPassiveAccrual(prog, pid, prevAccrual + wallDeltaMs, {
      baseRatePerSec: rates.baseGenRate,
      generationModifiers: { additiveBonus: rates.genAdditive },
      perPlayerTimestamp: true,
      syncLegacyTimestamp: true
    });
    prog.lastWallClockAtMs = wallNowMs;
  }
}

function _puiComputeResearchTreePct(tree, lookup) {
  const ids = Array.isArray(tree.itemIds) ? tree.itemIds : [];
  if (ids.length === 0) return 0;
  let totalMax = 0;
  let totalCur = 0;
  for (let i = 0; i < ids.length; i++) {
    const def = PROTOTYPE_RESEARCH_ITEMS[ids[i]];
    if (!def || def.hiddenInUi === true) continue;
    totalMax += (def.levelLimit || 1);
    const inst = lookup[ids[i]];
    totalCur += inst ? Math.min(def.levelLimit || 1, inst.currentLevel || 0) : 0;
  }
  return totalMax > 0 ? Math.floor((totalCur / totalMax) * 100) : 0;
}

// Format a cost row as "Gold 700/50" — city.stockpile.gold is SOLE treasury for gold!
export function buildCostComparisonRowHtml(cost, prog, city, pid) {
  let label = '';
  let owned = 0;
  const need = Number(cost.amount || 0);

  if (cost.kind === 'stockpile' || cost.currencyId === 'gold') {
    const resKey = cost.kind === 'stockpile' ? cost.resourceId : 'gold';
    label = resKey === 'gold' ? 'City Gold' : String(resKey || '').toUpperCase();
    owned = city && city.stockpile ? Number(city.stockpile[resKey] || 0) : 0;
  } else {
    const cDef = DEFAULT_CURRENCY_DEFINITIONS[cost.currencyId];
    label = cDef ? cDef.name : cost.currencyId;
    owned = getCurrencyBalance(prog.currencyLedger, pid, OWNER_TYPES.PLAYER, cost.currencyId).available;
  }

  const affordable = owned + 1e-9 >= need;
  const isRp = cost.kind !== 'stockpile' && cost.currencyId !== 'gold';
  const ownedText = isRp ? formatRpDisplay(owned) : String(Math.floor(owned));
  const needText = isRp ? formatRpDisplay(need) : String(Math.floor(need));
  const colorCls = affordable ? 'text-[#34d399]' : 'text-[#f87171]';
  const icon = affordable ? '✓' : '✕';

  return `<div class="flex items-center justify-between text-xs font-mono ${colorCls}"><span>${icon} ${label}</span><strong>${ownedText}/${needText}</strong></div>`;
}

// Shared navigable prerequisite renderer for both Research and Training screens.
// Only turns actual navigable research/training/qualification prerequisites into links;
// attribute, level, class, building, presence, and currency requirements stay plain text.
function _puiBuildUnmetConditionsHtml(unmetList) {
  if (!Array.isArray(unmetList) || unmetList.length === 0) return '';
  const allTraining = getAllTrainingDefinitions();
  const rows = unmetList.map(function(u) {
    if (!u) return '';
    const reasonText = u.reason || u.type || 'Requirement not met';
    if (u.type === 'research_level' && (u.researchItemId || u.research_item_id)) {
      const rId = u.researchItemId || u.research_item_id;
      const rDef = PROTOTYPE_RESEARCH_ITEMS[rId];
      if (rDef && rDef.hiddenInUi !== true) {
        return `<div class="flex items-center justify-between gap-2 py-0.5"><span>✕ ${reasonText}</span><button type="button" onclick="window.WargameApp.handleNavigateToPrerequisite('research', '${rId}')" class="px-1.5 py-0.5 rounded bg-[#fbbf24]/20 hover:bg-[#fbbf24]/35 border border-[#fbbf24]/50 text-[#fbbf24] text-[10px] font-mono font-bold cursor-pointer shrink-0">→ View Research</button></div>`;
      }
    }
    if ((u.type === 'qualification_completed' || u.type === 'training_level') && (u.courseId || u.trainingDefinitionId)) {
      const cId = u.courseId || u.trainingDefinitionId;
      const cDef = allTraining[cId];
      if (cDef && cDef.hiddenInUi !== true && cDef.deprecated !== true) {
        return `<div class="flex items-center justify-between gap-2 py-0.5"><span>✕ ${reasonText}</span><button type="button" onclick="window.WargameApp.handleNavigateToPrerequisite('training', '${cId}')" class="px-1.5 py-0.5 rounded bg-[#34d399]/20 hover:bg-[#34d399]/35 border border-[#34d399]/50 text-[#34d399] text-[10px] font-mono font-bold cursor-pointer shrink-0">→ View Course</button></div>`;
      }
    }
    return `<div class="py-0.5">✕ ${reasonText}</div>`;
  }).join('');
  return `<div class="p-2 rounded bg-red-950/40 border border-red-500/40 text-[11px] text-[#f87171] space-y-0.5">${rows}</div>`;
}

function _puiRenderResearchQueueBoxHtml(rq, citiesMap, selectedCity) {
  const cMap = citiesMap || {};
  const activeQHtml = rq.activeItems.length > 0
    ? rq.activeItems.map(function(e) {
        const itemDef = PROTOTYPE_RESEARCH_ITEMS[e.researchItemId];
        const fCityName = (e.fundingCityId && cMap[e.fundingCityId]) ? cMap[e.fundingCityId].name : (e.fundingCityId || null);
        const cityBadge = fCityName ? `<span class="px-1.5 py-0.5 rounded bg-[#162033] text-[#38bdf8] text-[9px] font-mono">Funded: ${fCityName}</span>` : '';
        const pct = Math.min(100, Math.round((e.elapsedMs / Math.max(1, e.effectiveDurationMs)) * 100));
        const remSec = Math.max(0, Math.ceil((e.effectiveDurationMs - e.elapsedMs) / 1000));
        const toggleBtn = e.status === 'paused'
          ? `<button onclick="window.WargameApp.handleResumeResearch('${e.researchItemId}')" class="px-2 py-0.5 rounded bg-[#34d399]/20 text-[#34d399] text-[10px] font-mono cursor-pointer">▶ Resume</button>`
          : `<button onclick="window.WargameApp.handlePauseResearch('${e.researchItemId}')" class="px-2 py-0.5 rounded bg-[#fbbf24]/20 text-[#fbbf24] text-[10px] font-mono cursor-pointer">⏸ Pause</button>`;
        const remMs = Math.max(0, (e.effectiveDurationMs || 0) - (e.elapsedMs || 0));
        const accBtn = e.status === 'active'
          ? `<button type="button" data-testid="btn-accel-research-${e.queueEntryId || e.researchItemId}" onclick="window.WargameApp.handleOpenAccelPicker('research', '${e.queueEntryId || e.researchItemId}', '${e.fundingCityId || ''}', '${String(itemDef ? itemDef.name : e.researchItemId).replace(/'/g, '')}', ${remMs})" class="px-2 py-0.5 rounded bg-[#0369a1] hover:bg-[#0284c7] text-[#e0f2fe] text-[10px] font-mono cursor-pointer">⚡ Accel</button>`
          : '';
        return `
          <div class="p-2.5 rounded-lg bg-[#0a0f18] border border-[#fbbf24]/50 space-y-1.5">
            <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span class="font-bold text-[#fbbf24] flex flex-wrap items-center gap-1.5">✨ ${itemDef ? itemDef.name : e.researchItemId} <span class="text-[10px] font-mono text-[#94a3b8]">Lv ${e.targetLevel} (${pct}%)</span> ${cityBadge}</span>
              <div class="flex items-center gap-1.5 font-mono">
                <span class="text-[11px] text-[#38bdf8]">${e.status === 'paused' ? 'PAUSED' : _puiFormatDurationShort(remSec)}</span>
                ${accBtn}
                ${toggleBtn}
                <button onclick="window.WargameApp.handleCancelResearch('${e.researchItemId}')" class="px-2 py-0.5 rounded bg-red-950/60 text-red-300 text-[10px] cursor-pointer" title="Cancel Research">✕</button>
              </div>
            </div>
            <div class="w-full h-1.5 bg-[#111722] rounded-full overflow-hidden"><div class="h-full bg-[#fbbf24]" style="width:${pct}%"></div></div>
          </div>
        `;
      }).join('')
    : `<div class="text-xs text-[#64748b] italic py-1">Research queue is idle (0/${rq.capacity || 1}).</div>`;

  const pendingHtml = rq.pendingItems.length > 0
    ? `<div class="space-y-1 pt-1">${rq.pendingItems.map(function(p, idx) {
        const pDef = PROTOTYPE_RESEARCH_ITEMS[p.researchItemId];
        const fCityName = (p.fundingCityId && cMap[p.fundingCityId]) ? cMap[p.fundingCityId].name : (p.fundingCityId || null);
        const cityTag = fCityName ? ` [${fCityName}]` : '';
        const isBlk = p.status === 'blocked';
        const upBtn = idx > 0
          ? `<button type="button" data-testid="btn-reorder-research-up-${idx}" onclick="window.WargameApp.handleReorderResearchQueue(${idx}, ${idx - 1})" class="px-1.5 py-0.5 rounded bg-[#1a2232] hover:bg-[#283347] text-[#cbd5e1] cursor-pointer" title="Move Up">↑</button>`
          : '';
        const downBtn = idx < rq.pendingItems.length - 1
          ? `<button type="button" data-testid="btn-reorder-research-down-${idx}" onclick="window.WargameApp.handleReorderResearchQueue(${idx}, ${idx + 1})" class="px-1.5 py-0.5 rounded bg-[#1a2232] hover:bg-[#283347] text-[#cbd5e1] cursor-pointer" title="Move Down">↓</button>`
          : '';
        return `<div class="px-2 py-1 rounded border text-[10px] font-mono flex items-center justify-between gap-2 ${isBlk ? 'bg-amber-950/35 border-[#f59e0b]/60 text-[#fbbf24]' : 'bg-[#0b101b] border-[#1e293b] text-[#cbd5e1]'}"><span>#${idx + 1} ${pDef ? pDef.name : p.researchItemId} (Lv ${p.targetLevel})${cityTag}${isBlk ? (' — ⚠ BLOCKED: ' + (p.blockedReason || 'check reqs')) : ''}</span><div class="flex items-center gap-1">${upBtn}${downBtn}<button onclick="window.WargameApp.handleCancelResearch('${p.researchItemId}')" class="px-1.5 py-0.5 rounded bg-red-950/60 text-red-300 cursor-pointer">✕</button></div></div>`;
      }).join('')}</div>`
    : '';

  const selFundingNote = selectedCity
    ? `<span class="text-[#38bdf8] font-normal normal-case ml-2">• Selected Funding City: <strong>${selectedCity.name}</strong></span>`
    : '';

  return `
    <div class="space-y-1.5">
      <div class="text-[10px] font-mono uppercase tracking-wider text-[#fbbf24] font-bold">Shared Player Research Queue (${rq.activeItems.length}/${rq.capacity || 1}${rq.pendingItems.length > 0 ? (' • Pending ' + rq.pendingItems.length) : ''})${selFundingNote}</div>
      ${activeQHtml}
      ${pendingHtml}
    </div>
  `;
}

function _puiBuildScrollableNodeGraphHtml(nodes, selectedId, onClickHandlerName) {
  const COL_W = 210;
  const ROW_H = 104;
  const NODE_W = 166;
  const NODE_H = 74;
  const PAD_X = 24;
  const PAD_Y = 24;

  let maxCol = 0;
  let maxRow = 0;
  const posById = {};

  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const col = (n.nodePos && typeof n.nodePos.col === 'number') ? n.nodePos.col : i;
    const row = (n.nodePos && typeof n.nodePos.row === 'number') ? n.nodePos.row : 0;
    if (col > maxCol) maxCol = col;
    if (row > maxRow) maxRow = row;
    posById[n.id] = { x: PAD_X + col * COL_W, y: PAD_Y + row * ROW_H };
  }

  const canvasW = Math.max(640, PAD_X * 2 + (maxCol + 1) * COL_W);
  const canvasH = Math.max(240, PAD_Y * 2 + (maxRow + 1) * ROW_H);

  const edgeLines = [];
  for (let i = 0; i < nodes.length; i++) {
    const child = nodes[i];
    const parents = Array.isArray(child.parentIds) ? child.parentIds : [];
    const cPos = posById[child.id];
    for (let p = 0; p < parents.length; p++) {
      const pPos = posById[parents[p]];
      if (!pPos || !cPos) continue;
      const x1 = pPos.x + NODE_W;
      const y1 = pPos.y + Math.floor(NODE_H / 2);
      const x2 = cPos.x;
      const y2 = cPos.y + Math.floor(NODE_H / 2);
      const midX = Math.floor((x1 + x2) / 2);
      const isLit = child.isUnlockedOrDone;
      const stroke = isLit ? '#fbbf24' : '#334155';
      const strokeW = isLit ? '2.5' : '1.75';
      edgeLines.push(`<path d="M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}" fill="none" stroke="${stroke}" stroke-width="${strokeW}" stroke-opacity="${isLit ? '0.9' : '0.65'}" />`);
    }
  }

  const nodeCards = nodes.map(function(n) {
    const pos = posById[n.id];
    const isSel = n.id === selectedId;
    let borderCls = 'border-[#334155] bg-[#0f1520]';
    let statusBadge = '<span class="text-[8px] font-mono text-[#64748b]">LOCKED</span>';
    if (n.isActive) {
      borderCls = 'border-[#fbbf24] bg-[#1a1625] shadow-[0_0_16px_rgba(251,191,36,0.45)]';
      statusBadge = '<span class="text-[8px] font-mono font-bold text-[#fbbf24]">✨ ' + (n.activePct || 0) + '%</span>';
    } else if (n.isBlocked) {
      borderCls = 'border-[#f59e0b]/70 bg-amber-950/30';
      statusBadge = '<span class="text-[8px] font-mono font-bold text-[#fbbf24]">⚠ BLOCKED</span>';
    } else if (n.isQueued) {
      borderCls = 'border-[#a855f7]/70 bg-[#150f22]';
      statusBadge = '<span class="text-[8px] font-mono font-bold text-[#c084fc]">QUEUED</span>';
    } else if (n.isMaxed) {
      borderCls = 'border-[#34d399]/70 bg-[#0d1f1c]';
      statusBadge = '<span class="text-[8px] font-mono font-bold text-[#34d399]">DONE ✓</span>';
    } else if (n.canStart) {
      borderCls = 'border-[#38bdf8]/60 bg-[#101a2a]';
      statusBadge = '<span class="text-[8px] font-mono text-[#38bdf8]">READY</span>';
    } else {
      borderCls = 'border-[#1e293b] bg-[#090d14] opacity-75';
    }
    if (isSel) borderCls += ' ring-2 ring-[#fbbf24]';

    return `
      <button data-node-id="${n.id}" onclick="window.WargameApp.${onClickHandlerName}('${n.id}')" style="left:${pos.x}px; top:${pos.y}px; width:${NODE_W}px; height:${NODE_H}px;" class="absolute p-2 rounded-lg border ${borderCls} text-left flex flex-col justify-between cursor-pointer transition hover:brightness-110">
        <div class="flex items-center justify-between gap-1">
          ${renderLevelPipsHtml(n.currentLevel, n.maxLevel)}
          ${statusBadge}
        </div>
        <div class="flex items-center gap-1.5 min-w-0">
          <span class="text-base leading-none shrink-0">${n.icon || '📘'}</span>
          <span class="text-[11px] font-bold text-[#e6edf3] leading-tight line-clamp-2">${n.name}</span>
        </div>
      </button>
    `;
  }).join('');

  return `
    <div class="w-full overflow-auto rounded-lg bg-[#05080f] border border-[#1e293b] max-h-[340px]">
      <div class="relative" style="width:${canvasW}px; height:${canvasH}px;">
        <svg class="absolute inset-0 pointer-events-none" width="${canvasW}" height="${canvasH}">
          ${edgeLines.join('')}
        </svg>
        ${nodeCards}
      </div>
    </div>
  `;
}

// =============================================================================
// 1. DEDICATED RESEARCH SCREEN (#wgResearchModal) — 100% READ-ONLY
// =============================================================================
export function renderResearchModal(simHost) {
  const modal = document.getElementById('wgResearchModal');
  if (!modal) return;
  const state = simHost ? simHost.state : null;
  if (!state || !state.world || !state._researchModalOpen) {
    modal.classList.add('hidden');
    return;
  }

  modal.classList.remove('hidden');
  const bodyEl = document.getElementById('wgResearchBody');
  if (!bodyEl) return;

  const world = state.world;
  const prog = world.progression || ensureProgressionState(world);
  const pid = _puiGetPlayerId(simHost);
  const city = getPrimaryCity(state);
  const rates = _puiComputeEffectiveRates(prog, city, pid);
  const lookup = buildOwnerProgressLookup(prog, OWNER_TYPES.PLAYER, pid);
  const bannerSrc = getProductionImageSrc('city_interior_mages_guild_default_static');
  const selectedTreeId = state._researchSelectedTreeId || null;
  const errBanner = state._researchFeedbackMsg
    ? `<div class="px-3 py-1.5 rounded bg-[#1a1426] border border-[#fbbf24]/50 text-xs font-mono text-[#fbbf24]">${state._researchFeedbackMsg}</div>`
    : '';

  const headerHtml = `
    <div class="relative h-32 sm:h-36 w-full overflow-hidden border-b border-[#fbbf24]/40 bg-[#080b11] shrink-0">
      ${bannerSrc ? `<img src="${bannerSrc}" alt="Arcane Library & Laboratory" class="absolute inset-0 w-full h-full object-cover object-center" />` : ''}
      <div class="absolute inset-0 bg-gradient-to-b from-[#080b11]/55 via-[#080b11]/25 to-[#080b11]/95"></div>
      <div class="relative z-10 h-full px-4 py-3 flex flex-col justify-between">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2 flex-wrap">
            ${selectedTreeId ? `<button onclick="window.WargameApp.handleBackToResearchOverview()" class="px-2.5 py-1 rounded-lg bg-[#080b11]/80 hover:bg-[#fbbf24] hover:text-[#080b11] border border-[#fbbf24]/50 text-[#fbbf24] text-xs font-mono font-bold cursor-pointer transition">← Overview</button>` : ''}
            ${state._progressionReturnNav ? `<button onclick="window.WargameApp.handleReturnFromPrerequisite()" class="px-2.5 py-1 rounded-lg bg-[#38bdf8]/20 hover:bg-[#38bdf8]/35 border border-[#38bdf8]/50 text-[#38bdf8] text-xs font-mono font-bold cursor-pointer transition">↩ Return to ${state._progressionReturnNav.label || 'Previous'}</button>` : ''}
            <div class="px-3 py-1 rounded-lg bg-[#080b11]/75 backdrop-blur-md border border-[#fbbf24]/40">
              <h2 class="font-display text-sm sm:text-base font-bold text-[#fbbf24]">📚 ${selectedTreeId && PROTOTYPE_RESEARCH_TREES[selectedTreeId] ? PROTOTYPE_RESEARCH_TREES[selectedTreeId].name : 'Grand Archive of Research'}</h2>
            </div>
          </div>
          <div class="flex items-center gap-2">
            <span class="px-2.5 py-1 rounded bg-[#080b11]/80 border border-[#fbbf24]/40 text-xs font-mono text-[#fbbf24]">💰 ${city && city.stockpile ? Math.floor(city.stockpile.gold || 0) : 0}g</span>
            <button id="wgResearchCloseBtn" onclick="window.WargameApp.handleCloseResearchHub()" class="px-3 py-1 rounded-lg bg-[#080b11]/80 hover:bg-[#283347] border border-[#334155] text-xs font-mono font-bold text-[#e6edf3] cursor-pointer">✕ Close</button>
          </div>
        </div>
        <div class="text-[11px] text-[#cbd5e1] drop-shadow">
          ${selectedTreeId && PROTOTYPE_RESEARCH_TREES[selectedTreeId]
            ? PROTOTYPE_RESEARCH_TREES[selectedTreeId].shortDescription
            : 'Select an active Research Tree to chart connected doctrines and unlock new capabilities.'}
        </div>
      </div>
    </div>
  `;

  if (!selectedTreeId || !PROTOTYPE_RESEARCH_TREES[selectedTreeId]) {
    const rpDefs = Object.values(DEFAULT_CURRENCY_DEFINITIONS).filter(function(c) {
      return c.enabled !== false && (
        c.category === 'personal_research' ||
        c.category === 'guild_research' ||
        c.category === 'alliance_research'
      );
    });

    const rpListHtml = rpDefs.map(function(cDef) {
      const bal = getCurrencyBalance(prog.currencyLedger, pid, OWNER_TYPES.PLAYER, cDef.currencyId).available;
      let rateLabel = 'Org activity (inactive)';
      let rateColor = 'text-[#64748b]';
      let tooltip = cDef.description || cDef.name;
      if (cDef.currencyId === 'rp_general') {
        rateLabel = '+' + rates.effectiveGenRate.toFixed(5) + '/sec';
        rateColor = 'text-[#34d399]';
        tooltip = 'Passive sim-clock accrual: Base ' + rates.baseGenRate.toFixed(5) + '/sec • Modifiers: +' + Math.round(rates.genAdditive * 100) + '%';
      } else if (cDef.currencyId === 'rp_adventurer') {
        rateLabel = '+' + rates.baseAdvAction.toFixed(4) + '/action';
        rateColor = 'text-[#38bdf8]';
      } else if (cDef.currencyId === 'rp_warrior') {
        rateLabel = '+' + rates.baseWarKill.toFixed(4) + '/kill';
        rateColor = 'text-[#f87171]';
      }
      return `
        <div title="${tooltip}" class="px-2.5 py-1.5 rounded bg-[#0a0f18] border border-[#1e293b] flex items-center justify-between gap-2 text-xs font-mono">
          <span class="text-[#e6edf3] truncate">${cDef.icon || '📘'} ${cDef.name.replace(' Research Points', ' RP')}</span>
          <div class="flex items-center gap-2 shrink-0">
            <span class="text-[10px] ${rateColor}">${rateLabel}</span>
            <strong class="text-[#fbbf24]">${formatRpDisplay(bal)}</strong>
          </div>
        </div>
      `;
    }).join('');

    const rq = getPlayerResearchQueue(prog, pid, pid);
    const queueBoxHtml = _puiRenderResearchQueueBoxHtml(rq, world.cities, city);

    const activeTrees = Object.values(PROTOTYPE_RESEARCH_TREES).filter(function(tr) {
      return _puiComputeResearchTreePct(tr, lookup) < 100 && !isTreeCompleted(prog, tr.treeId, pid);
    });

    const treesGridHtml = activeTrees.length > 0
      ? activeTrees.map(function(tr) {
          const pct = _puiComputeResearchTreePct(tr, lookup);
          const hasActiveInTree = rq.activeItems.some(function(a) {
            return (tr.itemIds || []).indexOf(a.researchItemId) !== -1;
          });
          const cardCls = hasActiveInTree
            ? 'border-[#fbbf24] bg-gradient-to-b from-[#1d1829] to-[#0d111a] shadow-[0_0_20px_rgba(251,191,36,0.3)]'
            : 'border-[#283347] hover:border-[#fbbf24]/60 bg-[#0f1520] hover:bg-[#161e2e]';
          return `
            <button onclick="window.WargameApp.handleSelectResearchTree('${tr.treeId}')" class="p-4 rounded-xl border ${cardCls} text-center flex flex-col items-center justify-between gap-2.5 cursor-pointer transition group">
              <div class="relative">
                <div class="w-14 h-14 rounded-2xl bg-[#080b11] border ${hasActiveInTree ? 'border-[#fbbf24]' : 'border-[#334155]'} flex items-center justify-center text-3xl shadow-inner group-hover:scale-105 transition">
                  ${tr.icon || '📘'}
                </div>
                ${hasActiveInTree ? '<span class="absolute -top-1.5 -right-2 text-sm animate-pulse" title="Active Research in Progress">✨</span>' : ''}
              </div>
              <div class="space-y-0.5">
                <div class="font-display text-xs sm:text-sm font-bold text-[#e6edf3]">${tr.name}</div>
                <div class="text-[10px] font-mono ${hasActiveInTree ? 'text-[#fbbf24]' : 'text-[#94a3b8]'}">${pct}% Complete</div>
              </div>
              <div class="w-full h-1.5 bg-[#080b11] rounded-full overflow-hidden">
                <div class="h-full ${hasActiveInTree ? 'bg-[#fbbf24]' : 'bg-[#38bdf8]'}" style="width:${pct}%"></div>
              </div>
            </button>
          `;
        }).join('')
      : `<div class="col-span-full p-6 text-center text-xs text-[#34d399]">All available Research Trees are 100% mastered!</div>`;

    bodyEl.innerHTML = `
      ${headerHtml}
      <div class="p-4 space-y-4 overflow-y-auto">
        ${errBanner}
        <div class="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          <div class="lg:col-span-4 space-y-3">
            <div class="space-y-1.5">
              <div class="text-[10px] font-mono uppercase tracking-wider text-[#94a3b8] font-bold">Research Points • City Gold: <span class="text-[#fbbf24]">${city && city.stockpile ? Math.floor(city.stockpile.gold || 0) : 0}g</span></div>
              <div class="space-y-1">${rpListHtml}</div>
            </div>
            ${queueBoxHtml}
          </div>
          <div class="lg:col-span-8 space-y-2">
            <div class="text-[10px] font-mono uppercase tracking-wider text-[#fbbf24] font-bold">Active Research Trees</div>
            <div class="grid grid-cols-2 sm:grid-cols-3 gap-3">${treesGridHtml}</div>
          </div>
        </div>
      </div>
    `;
    return;
  }

  // VIEW 2: TREE NODE GRAPH & SELECTED ITEM DETAIL (hide deprecated display-only nodes!)
  const tree = PROTOTYPE_RESEARCH_TREES[selectedTreeId];
  const visibleItemIds = (Array.isArray(tree.itemIds) ? tree.itemIds : []).filter(function(id) {
    const def = PROTOTYPE_RESEARCH_ITEMS[id];
    return Boolean(def && def.hiddenInUi !== true);
  });
  let selItemId = state._researchSelectedItemId;
  if (!selItemId || visibleItemIds.indexOf(selItemId) === -1) {
    selItemId = visibleItemIds[0] || null;
  }

  const rq = prog.researchQueue || { capacity: 1, activeItems: [], pendingItems: [] };
  const maxHeroLvl = (world.heroes || []).reduce(function(m, h) { return Math.max(m, (h && h.level) || 1); }, 1);
  const graphNodes = visibleItemIds.map(function(id, idx) {
    const def = PROTOTYPE_RESEARCH_ITEMS[id];
    const inst = lookup[id];
    const curLv = inst ? (inst.currentLevel || 0) : 0;
    const maxLv = def.levelLimit || 1;
    const activeRec = rq.activeItems.find(function(a) { return a.researchItemId === id; }) || null;
    const pendingRec = rq.pendingItems.find(function(p) { return p.researchItemId === id; }) || null;
    const isActive = Boolean(activeRec);
    const isQueued = Boolean(pendingRec);
    const isBlocked = Boolean(pendingRec && pendingRec.status === 'blocked');
    const activePct = activeRec ? Math.min(100, Math.round((activeRec.elapsedMs / Math.max(1, activeRec.effectiveDurationMs)) * 100)) : 0;
    const nextLv = curLv + 1;
    const elig = curLv < maxLv
      ? evaluateResearchEligibility(def, nextLv, {
          ownerId: pid,
          ownerType: OWNER_TYPES.PLAYER,
          ledger: prog.currencyLedger,
          researchProgress: lookup,
          city: city,
          heroLevel: maxHeroLvl,
          alignment: prog.alignment,
          discoveries: prog.discoveries
        })
      : { canStart: false };
    return {
      id: id,
      name: def.name,
      icon: def.icon,
      nodePos: def.nodePos || { col: idx % 4, row: Math.floor(idx / 4) },
      parentIds: (Array.isArray(def.parentIds) ? def.parentIds : []).filter(function(pid2) { return visibleItemIds.indexOf(pid2) !== -1; }),
      currentLevel: curLv,
      maxLevel: maxLv,
      isActive: isActive,
      activePct: activePct,
      isQueued: isQueued,
      isBlocked: isBlocked,
      isMaxed: curLv >= maxLv,
      canStart: elig.canStart,
      isUnlockedOrDone: curLv > 0 || isActive || isQueued || elig.canStart
    };
  });

  const graphHtml = _puiBuildScrollableNodeGraphHtml(graphNodes, selItemId, 'handleSelectResearchNode');
  const selItem = selItemId ? PROTOTYPE_RESEARCH_ITEMS[selItemId] : null;
  const selInst = selItemId ? lookup[selItemId] : null;
  const curLv = selInst ? (selInst.currentLevel || 0) : 0;
  const nextLv = curLv + 1;
  const selActiveRec = selItemId ? (rq.activeItems.find(function(a) { return a.researchItemId === selItemId; }) || null) : null;
  const selPendingRec = selItemId ? (rq.pendingItems.find(function(p) { return p.researchItemId === selItemId; }) || null) : null;
  const lvlDef = selItem && Array.isArray(selItem.levelDefinitions)
    ? selItem.levelDefinitions.find(function(l) { return l.level === nextLv; })
    : null;
  const elig = (selItem && lvlDef)
    ? evaluateResearchEligibility(selItem, nextLv, {
        ownerId: pid,
        ownerType: OWNER_TYPES.PLAYER,
        ledger: prog.currencyLedger,
        researchProgress: lookup,
        city: city,
        heroLevel: maxHeroLvl,
        alignment: prog.alignment,
        discoveries: prog.discoveries
      })
    : { canStart: false, unmetConditions: [] };

  const costRowsHtml = lvlDef && Array.isArray(lvlDef.costs)
    ? lvlDef.costs.map(function(c) { return buildCostComparisonRowHtml(c, prog, city, pid); }).join('')
    : '<div class="text-xs text-[#34d399] font-mono">✓ Maximum Level Mastered</div>';

  const unmetHtml = (elig.unmetConditions && elig.unmetConditions.length > 0 && !selActiveRec && !selPendingRec)
    ? _puiBuildUnmetConditionsHtml(elig.unmetConditions)
    : (lvlDef && !selActiveRec && !selPendingRec ? '<div class="text-[11px] text-[#34d399] font-mono">✓ Prerequisites Met</div>' : '');

  const benefitsHtml = lvlDef && Array.isArray(lvlDef.benefits)
    ? lvlDef.benefits.map(function(b) {
        return '<div class="text-[11px] text-[#cbd5e1] font-mono">• ' + b.effectType.replace(/_/g, ' ') + ': <span class="text-[#fbbf24]">' + b.target + ' (' + b.value + ')</span></div>';
      }).join('')
    : '';

  let researchCtaHtml = '';
  if (!lvlDef) {
    researchCtaHtml = `<button disabled class="w-full py-2 rounded-lg font-bold text-xs uppercase bg-[#0c1d18] text-[#34d399] border border-[#34d399]/50 cursor-default">✓ Mastered</button>`;
  } else if (selActiveRec) {
    const aPct = Math.min(100, Math.round((selActiveRec.elapsedMs / Math.max(1, selActiveRec.effectiveDurationMs)) * 100));
    const aRem = Math.max(0, Math.ceil((selActiveRec.effectiveDurationMs - selActiveRec.elapsedMs) / 1000));
    researchCtaHtml = `<button disabled class="w-full py-2 rounded-lg font-bold text-xs uppercase bg-[#1a1625] text-[#fbbf24] border border-[#fbbf24]/50 cursor-not-allowed">✨ In Progress (${aPct}% • ${_puiFormatDurationShort(aRem)})</button>`;
  } else if (selPendingRec) {
    researchCtaHtml = `<button disabled class="w-full py-2 rounded-lg font-bold text-xs uppercase bg-[#150f22] text-[#c084fc] border border-[#a855f7]/50 cursor-not-allowed">${selPendingRec.status === 'blocked' ? '⚠ Queued (Blocked)' : '🕒 Already Queued'}</button>`;
  } else {
    const canStartNow = Boolean(elig.canStart);
    const willQueueRes = rq.activeItems.length >= (rq.capacity || 1);
    researchCtaHtml = `<button onclick="window.WargameApp.handleStartResearch('${selItem.researchItemId}')" ${!canStartNow ? 'disabled' : ''} class="w-full py-2 rounded-lg font-bold text-xs uppercase ${canStartNow ? 'bg-[#fbbf24] hover:bg-[#f59e0b] text-[#080b11] cursor-pointer' : 'bg-[#1a2232] text-[#64748b] cursor-not-allowed'}">${canStartNow ? (willQueueRes ? ('+ Queue Research (Lv ' + nextLv + ')') : ('Start Research (Lv ' + nextLv + ')')) : 'Locked / Insufficient Resources'}</button>`;
  }

  bodyEl.innerHTML = `
    ${headerHtml}
    <div class="p-4 space-y-3 overflow-y-auto">
      ${errBanner}
      <div class="p-3 rounded-lg bg-[#080c14] border border-[#1e293b]">
        ${_puiRenderResearchQueueBoxHtml(rq, world.cities, city)}
      </div>
      ${graphHtml}
      ${selItem ? `
        <div class="p-3.5 rounded-xl bg-[#0f1520] border border-[#fbbf24]/40 grid grid-cols-1 md:grid-cols-12 gap-3 items-start">
          <div class="md:col-span-7 space-y-1.5">
            <div class="flex items-center gap-2">
              <span class="text-xl">${selItem.icon || '📘'}</span>
              <div>
                <div class="font-display text-sm font-bold text-[#fbbf24]">${selItem.name}</div>
                <div class="flex items-center gap-2 text-[10px] font-mono text-[#94a3b8]">
                  ${renderLevelPipsHtml(curLv, selItem.levelLimit)}
                  <span>Level ${curLv} / ${selItem.levelLimit}</span>
                  ${lvlDef ? '<span>• ⏱ ' + _puiFormatDurationShort(lvlDef.durationSec) + '</span>' : ''}
                </div>
              </div>
            </div>
            <p class="text-xs text-[#e6edf3]">${selItem.description}</p>
            ${benefitsHtml}
            ${unmetHtml}
          </div>
          <div class="md:col-span-5 p-3 rounded-lg bg-[#080b11] border border-[#1e293b] space-y-2">
            <div class="text-[10px] font-mono uppercase tracking-wider text-[#94a3b8] font-bold">Required Resources (Have / Need)</div>
            <div class="space-y-1">${costRowsHtml}</div>
            ${researchCtaHtml}
          </div>
        </div>
      ` : ''}
    </div>
  `;
}

// =============================================================================
// 2. HERO DEVELOPMENT TRAINING HUB (#wgTrainingModal) — 100% READ-ONLY (TR-02)
// =============================================================================
const _puiGuildFilterTabs = [
  { id: 'all', label: 'All Guilds', icon: '🏛️' },
  { id: 'fighters', label: 'Fighters', icon: '⚔️', facilityId: 'fighters_guild' },
  { id: 'mages', label: 'Mages', icon: '✨', facilityId: 'mages_guild' },
  { id: 'temple', label: 'Temple', icon: '⛪', facilityId: 'temple_chapterhouse' },
  { id: 'rangers', label: 'Rangers', icon: '🏹', facilityId: 'rangers_lodge' },
  { id: 'adventurers', label: 'Adventurers', icon: '🧭', facilityId: 'guild_hall' }
];

const _puiCategoryFilterTabs = [
  { id: 'all', label: 'All' },
  { id: 'capability', label: 'Abilities' },
  { id: 'discipline', label: 'Disciplines' },
  { id: 'study', label: 'Study' },
  { id: 'lore', label: 'Lore' },
  { id: 'eligible', label: 'Eligible Only' }
];

function _puiMatchesDomainFilter(course, domainFilter) {
  if (!domainFilter || domainFilter === 'all') return true;
  if (course.domain === domainFilter) return true;
  if (domainFilter === 'fighters' && (course.guildId === 'guild_fighters' || course.guildId === 'fighters_guild' || course.domain === 'martial')) return true;
  if (domainFilter === 'adventurers' && (course.guildId === 'guild_adventurers' || course.guildId === 'guild_hall' || course.domain === 'adventuring')) return true;
  if (domainFilter === 'mages' && course.guildId === 'mages_guild') return true;
  if (domainFilter === 'temple' && course.guildId === 'temple_chapterhouse') return true;
  if (domainFilter === 'rangers' && course.guildId === 'rangers_lodge') return true;
  return false;
}

export function renderTrainingModal(simHost) {
  const modal = document.getElementById('wgTrainingModal');
  if (!modal) return;
  const state = simHost ? simHost.state : null;
  if (!state || !state.world || !state._trainingModalOpen) {
    modal.classList.add('hidden');
    return;
  }

  modal.classList.remove('hidden');
  const bodyEl = document.getElementById('wgTrainingBody');
  if (!bodyEl) return;

  const world = state.world;
  const prog = world.progression || ensureProgressionState(world);
  const pid = _puiGetPlayerId(simHost);
  const city = getPrimaryCity(state);
  const heroes = Array.isArray(world.heroes) ? world.heroes : [];
  const heroById = {};
  for (let i = 0; i < heroes.length; i++) {
    if (heroes[i]) heroById[heroes[i].id] = heroes[i];
  }

  let selHeroId = state._trainingSelectedHeroId || (heroes[0] ? heroes[0].id : null);
  if (selHeroId && !heroById[selHeroId]) {
    selHeroId = heroes[0] ? heroes[0].id : null;
  }
  const selHero = selHeroId ? heroById[selHeroId] : null;
  const domainFilter = state._trainingDomainFilter || 'all';
  const catFilter = state._trainingCategoryFilter || 'all';
  const sourceFacilityId = state._trainingSourceFacilityId || null;
  const armedCancelEntryId = state._trainingArmedCancelEntryId || null;
  const pendingCap = getConfigValue(prog, 'training_pending_capacity') || 5;
  const bannerSrc = getProductionImageSrc('city_interior_fighters_guild_default_static');
  const campaignPhase = getHeroCampaignPhase(world);

  const headerHtml = `
    <div class="relative h-28 sm:h-32 w-full overflow-hidden border-b border-[#34d399]/40 bg-[#080b11] shrink-0">
      ${bannerSrc ? `<img src="${bannerSrc}" alt="Guild Training Grounds" class="absolute inset-0 w-full h-full object-cover object-center" />` : ''}
      <div class="absolute inset-0 bg-gradient-to-b from-[#080b11]/60 via-[#080b11]/35 to-[#080b11]/95"></div>
      <div class="relative z-10 h-full px-4 py-3 flex flex-col justify-between">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2 flex-wrap">
            <div class="px-3 py-1 rounded-lg bg-[#080b11]/80 backdrop-blur-md border border-[#34d399]/40">
              <h2 class="font-display text-sm sm:text-base font-bold text-[#34d399]">🎯 Hero Development &amp; Guild Training</h2>
            </div>
            ${state._progressionReturnNav ? `<button onclick="window.WargameApp.handleReturnFromPrerequisite()" class="px-2.5 py-1 rounded-lg bg-[#38bdf8]/20 hover:bg-[#38bdf8]/35 border border-[#38bdf8]/50 text-[#38bdf8] text-xs font-mono font-bold cursor-pointer transition">↩ Return to ${state._progressionReturnNav.label || 'Previous'}</button>` : ''}
            ${sourceFacilityId ? `<button onclick="window.WargameApp.handleClearTrainingSourceFilter()" class="px-2 py-0.5 rounded bg-[#fbbf24]/20 border border-[#fbbf24]/50 text-[#fbbf24] text-[10px] font-mono cursor-pointer">Filtered: ${sourceFacilityId.replace(/_/g, ' ')} ✕ Show All</button>` : ''}
          </div>
          <div class="flex items-center gap-2">
            <span class="px-2.5 py-1 rounded bg-[#080b11]/80 border border-[#fbbf24]/40 text-xs font-mono text-[#fbbf24]">💰 ${city && city.stockpile ? Math.floor(city.stockpile.gold || 0) : 0}g</span>
            <button id="wgTrainingCloseBtn" onclick="window.WargameApp.handleCloseTrainingHub()" class="px-3 py-1 rounded-lg bg-[#080b11]/80 hover:bg-[#283347] border border-[#334155] text-xs font-mono font-bold text-[#e6edf3] cursor-pointer">✕ Close</button>
          </div>
        </div>
        <div class="text-[11px] text-[#cbd5e1] drop-shadow">
          Single combined sequential queue across your roster • Pay on course start • Qualify in Guild Practice Hall to permanently learn new abilities.
        </div>
      </div>
    </div>
  `;

  if (!selHero) {
    bodyEl.innerHTML = `
      ${headerHtml}
      <div class="p-6 text-center text-xs text-[#94a3b8]">
        Recruit at least one Hero at a City Guild Hall before enrolling in formal Hero Training.
      </div>
    `;
    return;
  }

  const allCatalog = getAllTrainingDefinitions();
  const tq = getPlayerTrainingQueue(prog, pid, pid) || { capacity: 1, activeItems: [], pendingItems: [] };
  const heroSummary = getSubjectTrainingSummary(prog, SUBJECT_TYPES.HERO, selHero.id);
  const heroAtCity = Boolean(city && isHeroPresentAtCity(world, city, selHero));
  const heroLock = selHero.development && selHero.development.activityLock ? selHero.development.activityLock : null;
  const pendingQuals = getHeroPendingQualifications(selHero);

  const feedbackBanner = state._trainingFeedbackMsg
    ? `<div class="px-3 py-1.5 rounded bg-[#0d1f1c] border border-[#34d399]/50 text-xs font-mono text-[#34d399]">${state._trainingFeedbackMsg}</div>`
    : '';

  // Hero Selector Bar with Presence Pill & Perm vs. Eff summary
  const permD = selHero.permanentDerived || selHero.stats || {};
  const effD = selHero.stats || {};
  const heroBarHtml = `
    <div class="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg bg-[#0a0f18] border border-[#1e293b]">
      <div class="flex flex-wrap items-center gap-1.5">
        ${heroes.map(function(h) {
          const isSel = h.id === selHero.id;
          const hAtCity = Boolean(city && isHeroPresentAtCity(world, city, h));
          const hLocked = Boolean(h.development && h.development.activityLock);
          const badge = hLocked
            ? '<span class="px-1 rounded bg-[#38bdf8]/20 text-[#38bdf8] text-[9px]">TRAINING</span>'
            : (hAtCity
              ? '<span class="px-1 rounded bg-[#34d399]/20 text-[#34d399] text-[9px]">IN CITY</span>'
              : '<span class="px-1 rounded bg-[#f59e0b]/20 text-[#fbbf24] text-[9px]">AWAY</span>');
          return `<button onclick="window.WargameApp.handleSelectTrainingHero('${h.id}')" class="px-2.5 py-1 rounded-lg text-xs font-mono cursor-pointer flex items-center gap-1.5 ${isSel ? 'bg-[#173029] text-[#34d399] border border-[#34d399] font-bold' : 'bg-[#111722] text-[#cbd5e1] border border-[#283347]'}">${h.name} <span class="text-[9px] uppercase text-[#94a3b8]">${h.classId}</span> ${badge}</button>`;
        }).join('')}
      </div>
      <div class="text-[11px] font-mono text-[#cbd5e1] flex flex-wrap items-center gap-2">
        <span title="Permanent baseline vs. Effective with equipment &amp; contextual disciplines">ATK <span class="text-[#94a3b8]">${permD.atk || 0}</span>/<strong class="text-[#34d399]">${effD.atk || 0}</strong></span>
        <span>DEF <span class="text-[#94a3b8]">${permD.def || 0}</span>/<strong class="text-[#34d399]">${effD.def || 0}</strong></span>
        <span>MAG <span class="text-[#94a3b8]">${permD.magicPower || 0}</span>/<strong class="text-[#c084fc]">${effD.magicPower || 0}</strong></span>
        <span>HP <strong class="text-[#34d399]">${effD.maxHp || 100}</strong></span>
      </div>
    </div>
  `;

  // Pending Qualification Callout Bar (for selected hero)
  const pendingQualHtml = pendingQuals.length > 0
    ? `<div class="p-2.5 rounded-lg bg-[#0b1f1a] border border-[#34d399]/60 flex flex-wrap items-center justify-between gap-2">
        <div class="text-xs font-mono text-[#34d399]">
          <strong>🎓 Ready for Qualification (${pendingQuals.length}):</strong>
          ${pendingQuals.map(function(q) {
            return '<span class="ml-1.5">' + (q.courseName || q.courseId) + ' (' + (q.progress || 0) + '/' + (q.target || 1) + ')</span>';
          }).join(' • ')}
        </div>
        <div class="flex flex-wrap gap-1.5">
          ${pendingQuals.map(function(q) {
            if (q.mode === 'overworld_activity' || q.objectiveType === 'assigned_activity') {
              return `<span class="px-2 py-1 rounded bg-[#162234] text-[#38bdf8] text-[10px] font-mono border border-[#38bdf8]/40">🗺 Field Activity (${q.progress || 0}/${q.target || 1})</span>`;
            }
            const activePs = Array.isArray(state._activePracticeSessions)
              ? state._activePracticeSessions.find(function(s) { return s && s.status === 'active' && s.heroId === selHero.id && s.courseId === q.courseId; })
              : null;
            if (activePs) {
              const pProg = activePs.practiceSession ? (activePs.practiceSession.progress || 0) : (q.progress || 0);
              const pTgt = activePs.practiceSession ? (activePs.practiceSession.target || 1) : (q.target || 1);
              return `<button data-action="resume-practice-hall" data-session-id="${activePs.sessionId}" onclick="window.WargameApp.handleResumeRemotePracticeSession('${activePs.sessionId}')" class="px-2.5 py-1 rounded text-[11px] font-mono font-bold bg-[#34d399] hover:bg-[#10b981] text-[#080b11] cursor-pointer">⚔️ Resume Practice Hall (${q.courseName || q.courseId} ${pProg}/${pTgt})</button>`;
            }
            return `<button onclick="window.WargameApp.handleEnterTrainingPractice('${selHero.id}', '${q.courseId}')" ${!heroAtCity || heroLock ? 'disabled' : ''} class="px-2.5 py-1 rounded text-[11px] font-mono font-bold ${heroAtCity && !heroLock ? 'bg-[#34d399] hover:bg-[#10b981] text-[#080b11] cursor-pointer' : 'bg-[#1a2232] text-[#64748b] cursor-not-allowed'}">⚔️ Launch Practice Hall (${q.courseName || q.courseId})</button>`;
          }).join('')}
        </div>
      </div>`
    : '';

  // Single Combined Player Queue Panel (Active + Pending across ALL heroes)
  const activeQueueHtml = tq.activeItems.length > 0
    ? tq.activeItems.map(function(e) {
        const cDef = allCatalog[e.trainingDefinitionId];
        const hObj = heroById[e.subjectId];
        const pct = Math.min(100, Math.round((e.elapsedMs / Math.max(1, e.effectiveDurationMs)) * 100));
        const remSec = Math.max(0, Math.ceil((e.effectiveDurationMs - e.elapsedMs) / 1000));
        const isArmed = armedCancelEntryId === e.queueEntryId;
        const cancelControls = isArmed
          ? `<span class="text-[10px] text-[#f87171] font-bold">0% refund • progress lost!</span>
             <button onclick="window.WargameApp.handleCancelHeroTraining('${e.subjectId}', '${e.trainingDefinitionId}')" class="px-2 py-0.5 rounded bg-red-600 hover:bg-red-500 text-white text-[10px] font-bold cursor-pointer">Confirm Cancel</button>
             <button onclick="window.WargameApp.handleArmCancelActiveTraining(null)" class="px-2 py-0.5 rounded bg-[#1a2232] text-[#94a3b8] text-[10px] cursor-pointer">Keep</button>`
          : `<button onclick="window.WargameApp.handleArmCancelActiveTraining('${e.queueEntryId}')" class="px-2 py-0.5 rounded bg-red-950/60 hover:bg-red-900/70 text-red-300 border border-red-500/40 text-[10px] cursor-pointer">✕ Cancel (No Refund)</button>`;
        return `
          <div class="p-2.5 rounded-lg bg-[#0a0f18] border border-[#34d399]/60 space-y-1.5">
            <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span class="font-bold text-[#34d399]">✨ ${cDef ? cDef.name : e.trainingDefinitionId} <span class="text-[#e6edf3] font-mono text-[11px]">— ${hObj ? hObj.name : e.subjectId} (Lv ${e.targetLevel})</span>${(e.serviceCityId || e.fundingCityId) && world.cities && world.cities[e.serviceCityId || e.fundingCityId] ? (' <span class="px-1.5 py-0.5 rounded bg-[#162033] text-[#38bdf8] text-[9px] font-mono">' + world.cities[e.serviceCityId || e.fundingCityId].name + '</span>') : ''}</span>
              <div class="flex flex-wrap items-center gap-1.5 font-mono">
                <span class="text-[11px] text-[#fbbf24]">⏱ ${_puiFormatDurationShort(remSec)} (${pct}%)</span>
                ${cancelControls}
              </div>
            </div>
            <div class="w-full h-1.5 bg-[#111722] rounded-full overflow-hidden"><div class="h-full bg-[#34d399]" style="width:${pct}%"></div></div>
          </div>
        `;
      }).join('')
    : `<div class="text-xs text-[#64748b] italic py-1">Active instruction slot is free (0/${tq.capacity || 1}).</div>`;

  const pendingQueueHtml = tq.pendingItems.length > 0
    ? `<div class="space-y-1 pt-1">
        ${tq.pendingItems.map(function(p, idx) {
          const cDef = allCatalog[p.trainingDefinitionId];
          const hObj = heroById[p.subjectId];
          const isBlocked = p.status === 'blocked';
          return `
            <div class="px-2.5 py-1.5 rounded border ${isBlocked ? 'bg-amber-950/35 border-[#f59e0b]/60' : 'bg-[#0b101b] border-[#1e293b]'} flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
              <div class="min-w-0">
                <span class="text-[#94a3b8]">#${idx + 1}</span>
                <strong class="text-[#e6edf3] ml-1">${cDef ? cDef.name : p.trainingDefinitionId}</strong>
                <span class="text-[#38bdf8] ml-1">(${hObj ? hObj.name : p.subjectId})</span>${(p.serviceCityId || p.fundingCityId) && world.cities && world.cities[p.serviceCityId || p.fundingCityId] ? (' <span class="text-[9px] text-[#94a3b8]">[' + world.cities[p.serviceCityId || p.fundingCityId].name + ']</span>') : ''}
                ${isBlocked ? `<div class="text-[10px] text-[#fbbf24] mt-0.5">⚠ BLOCKED: ${p.blockedReason || 'Waiting for gold, hero presence, or prerequisites'}</div>` : '<span class="text-[10px] text-[#64748b] ml-1.5">Pay on start</span>'}
              </div>
              <div class="flex items-center gap-1 shrink-0">
                <button onclick="window.WargameApp.handleReorderHeroTrainingQueue(${idx}, ${Math.max(0, idx - 1)})" ${idx === 0 ? 'disabled' : ''} class="px-1.5 py-0.5 rounded bg-[#162033] text-[#cbd5e1] disabled:opacity-35 cursor-pointer">↑</button>
                <button onclick="window.WargameApp.handleReorderHeroTrainingQueue(${idx}, ${Math.min(tq.pendingItems.length - 1, idx + 1)})" ${idx === tq.pendingItems.length - 1 ? 'disabled' : ''} class="px-1.5 py-0.5 rounded bg-[#162033] text-[#cbd5e1] disabled:opacity-35 cursor-pointer">↓</button>
                <button onclick="window.WargameApp.handleRemovePendingHeroTraining('${p.queueEntryId}')" class="px-1.5 py-0.5 rounded bg-red-950/60 text-red-300 cursor-pointer" title="Remove free">✕</button>
              </div>
            </div>
          `;
        }).join('')}
      </div>`
    : '';

  // Filter Courses (hide deprecated display-only nodes!)
  const eligCtxBase = {
    hero: selHero,
    heroLevel: selHero.level || 1,
    heroClassId: selHero.classId,
    heroPresentAtCity: heroAtCity,
    heroBusy: Boolean(heroLock),
    city: city,
    buildings: city ? (city.buildings || {}) : {},
    campaignPhase: campaignPhase
  };

  const allCourseList = Object.values(allCatalog).filter(function(c) {
    return c && c.hiddenInUi !== true && c.deprecated !== true;
  });

  const evaluatedCourses = allCourseList.map(function(c) {
    const rec = heroSummary.find(function(s) { return s.trainingDefinitionId === c.trainingDefinitionId; });
    const curLv = rec ? (rec.currentLevel || 0) : 0;
    const maxLv = Array.isArray(c.levels) ? c.levels.length : 1;
    const abId = c.abilityGrant || c.abilityId || null;
    const abSources = abId ? getGrantedAbilitySources(selHero, abId) : [];
    const alreadyLearned = Boolean(abId && abSources.some(function(src) {
      return src === 'learned' || src === 'class' || src === 'innate';
    }));
    const qualRec = (selHero.development && selHero.development.qualifications && selHero.development.qualifications[c.trainingDefinitionId]) || null;
    const qualPending = Boolean(qualRec && qualRec.courseCompleted && !qualRec.qualified);
    const isActive = tq.activeItems.some(function(a) { return a.subjectId === selHero.id && a.trainingDefinitionId === c.trainingDefinitionId; });
    const isPending = tq.pendingItems.some(function(p) { return p.subjectId === selHero.id && p.trainingDefinitionId === c.trainingDefinitionId; });
    const elig = evaluateTrainingEligibility(prog, {
      ownerId: pid,
      subjectType: SUBJECT_TYPES.HERO,
      subjectId: selHero.id,
      trainingDefinitionId: c.trainingDefinitionId,
      subjectAvailable: heroAtCity,
      eligibilityCtx: eligCtxBase,
      trainingCatalog: allCatalog
    });
    const kind = c.courseKind || c.category || (abId ? 'capability' : 'discipline');
    return {
      def: c,
      curLv: curLv,
      maxLv: maxLv,
      abId: abId,
      kind: kind,
      alreadyLearned: alreadyLearned,
      qualRec: qualRec,
      qualPending: qualPending,
      isActive: isActive,
      isPending: isPending,
      elig: elig
    };
  });

  const filteredCourses = evaluatedCourses.filter(function(entry) {
    if (!_puiMatchesDomainFilter(entry.def, domainFilter)) return false;
    if (catFilter === 'eligible') return entry.elig.canStart && !entry.alreadyLearned && !entry.qualPending;
    if (catFilter !== 'all' && entry.kind !== catFilter) return false;
    return true;
  });

  let selCourseId = state._trainingSelectedItemId;
  if (!selCourseId || !filteredCourses.some(function(e) { return e.def.trainingDefinitionId === selCourseId; })) {
    selCourseId = filteredCourses.length > 0 ? filteredCourses[0].def.trainingDefinitionId : null;
  }
  const selEntry = selCourseId
    ? (filteredCourses.find(function(e) { return e.def.trainingDefinitionId === selCourseId; }) || null)
    : null;

  const filterBarHtml = `
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap gap-1">
        ${_puiGuildFilterTabs.map(function(tab) {
          const active = domainFilter === tab.id;
          return `<button onclick="window.WargameApp.handleSetTrainingFilter('domain', '${tab.id}')" class="px-2 py-1 rounded text-[11px] font-mono cursor-pointer ${active ? 'bg-[#34d399] text-[#080b11] font-bold' : 'bg-[#111722] text-[#cbd5e1] border border-[#283347] hover:border-[#34d399]/50'}">${tab.icon} ${tab.label}</button>`;
        }).join('')}
      </div>
      <div class="flex flex-wrap gap-1">
        ${_puiCategoryFilterTabs.map(function(tab) {
          const active = catFilter === tab.id;
          return `<button onclick="window.WargameApp.handleSetTrainingFilter('category', '${tab.id}')" class="px-2 py-0.5 rounded text-[10px] font-mono cursor-pointer ${active ? 'bg-[#38bdf8] text-[#080b11] font-bold' : 'bg-[#0b101b] text-[#94a3b8] border border-[#1e293b]'}">${tab.label}</button>`;
        }).join('')}
      </div>
    </div>
  `;

  const courseGridHtml = filteredCourses.length > 0
    ? filteredCourses.map(function(entry) {
        const c = entry.def;
        const isSel = c.trainingDefinitionId === selCourseId;
        let statusTag = '<span class="text-[9px] text-[#64748b]">LOCKED</span>';
        let cardBorder = 'border-[#1e293b] bg-[#0a0f18] opacity-80';
        if (entry.alreadyLearned || (entry.curLv >= entry.maxLv && !entry.qualPending)) {
          statusTag = '<span class="text-[9px] text-[#34d399] font-bold">LEARNED ✓</span>';
          cardBorder = 'border-[#34d399]/60 bg-[#0c1d18]';
        } else if (entry.qualPending) {
          statusTag = '<span class="text-[9px] text-[#fbbf24] font-bold">QUALIFY (' + (entry.qualRec.progress || 0) + '/' + (entry.qualRec.target || 1) + ')</span>';
          cardBorder = 'border-[#fbbf24] bg-[#1b160b]';
        } else if (entry.isActive) {
          statusTag = '<span class="text-[9px] text-[#38bdf8] font-bold">IN TRAINING</span>';
          cardBorder = 'border-[#38bdf8] bg-[#0c1926]';
        } else if (entry.isPending) {
          statusTag = '<span class="text-[9px] text-[#c084fc] font-bold">QUEUED</span>';
          cardBorder = 'border-[#a855f7]/60 bg-[#150f22]';
        } else if (entry.elig.canStart) {
          statusTag = '<span class="text-[9px] text-[#38bdf8]">AVAILABLE</span>';
          cardBorder = 'border-[#38bdf8]/45 bg-[#0f1726]';
        }
        if (isSel) cardBorder += ' ring-2 ring-[#34d399]';
        const nextLvlDef = Array.isArray(c.levels) ? c.levels.find(function(l) { return l.level === (entry.curLv + 1); }) : null;
        const goldCost = nextLvlDef && Array.isArray(nextLvlDef.costs) && nextLvlDef.costs[0] ? nextLvlDef.costs[0].amount : 0;
        return `
          <button data-course-id="${c.trainingDefinitionId}" onclick="window.WargameApp.handleSelectTrainingNode('${c.trainingDefinitionId}')" class="p-2.5 rounded-lg border ${cardBorder} text-left flex flex-col justify-between gap-1.5 cursor-pointer hover:brightness-110 transition">
            <div class="flex items-center justify-between gap-1">
              <span class="text-[9px] font-mono uppercase text-[#94a3b8]">${entry.kind}</span>
              ${statusTag}
            </div>
            <div class="flex items-center gap-1.5 min-w-0">
              <span class="text-base shrink-0">${c.icon || '🎯'}</span>
              <span class="text-xs font-bold text-[#e6edf3] truncate">${c.name}</span>
            </div>
            <div class="flex items-center justify-between text-[10px] font-mono text-[#94a3b8]">
              <span>${entry.maxLv > 1 ? ('Lv ' + entry.curLv + '/' + entry.maxLv) : (c.qualification ? 'Practice Trial' : 'Direct')}</span>
              <span class="text-[#fbbf24]">${goldCost > 0 ? (goldCost + 'g') : '—'}</span>
            </div>
          </button>
        `;
      }).join('')
    : '<div class="col-span-full p-4 text-center text-xs text-[#64748b] italic">No courses match the active filters.</div>';

  // Docked Detail Panel
  let detailHtml = '';
  if (selEntry) {
    const c = selEntry.def;
    const nextLv = selEntry.curLv + 1;
    const lvlDef = Array.isArray(c.levels) ? c.levels.find(function(l) { return l.level === nextLv; }) : null;
    const costRows = lvlDef && Array.isArray(lvlDef.costs)
      ? lvlDef.costs.map(function(cost) { return buildCostComparisonRowHtml(cost, prog, city, pid); }).join('')
      : '<div class="text-xs text-[#34d399] font-mono">✓ Completed</div>';
    const unmetHtml = (selEntry.elig.unmetConditions && selEntry.elig.unmetConditions.length > 0 && !selEntry.alreadyLearned && !selEntry.qualPending)
      ? _puiBuildUnmetConditionsHtml(selEntry.elig.unmetConditions)
      : '';
    const subjInfoHtml = (c.subjectId && HERO_DEVELOPMENT_SUBJECTS[c.subjectId])
      ? (function() {
          const sDef = HERO_DEVELOPMENT_SUBJECTS[c.subjectId];
          const sEntry = (selHero.development && selHero.development.subjects && selHero.development.subjects[c.subjectId]) || { level: 0, credit: 0 };
          const cap = getEffectiveSubjectCap(c.subjectId, campaignPhase);
          const thresh = getSubjectThresholdForNextLevel(c.subjectId, sEntry.level || 0);
          return `<div class="text-[11px] font-mono text-[#38bdf8]">Subject: <strong>${sDef.name}</strong> Lv ${sEntry.level || 0}/${cap} (Phase Cap: ${campaignPhase}) • Progress: ${Math.floor(sEntry.credit || 0)}/${thresh}</div>`;
        })()
      : '';

    let ctaHtml = '';
    if (selEntry.alreadyLearned || (selEntry.curLv >= selEntry.maxLv && !selEntry.qualPending)) {
      ctaHtml = `<button disabled class="w-full py-2 rounded-lg font-bold text-xs uppercase bg-[#0c1d18] text-[#34d399] border border-[#34d399]/50 cursor-default">✓ Learned / Mastered</button>`;
    } else if (selEntry.qualPending) {
      if (selEntry.qualRec && (selEntry.qualRec.mode === 'overworld_activity' || selEntry.qualRec.objectiveType === 'assigned_activity')) {
        ctaHtml = `<div class="p-2 rounded bg-[#0c1926] border border-[#38bdf8]/50 text-[11px] font-mono text-[#38bdf8]">🗺 Assigned Field Objective: ${selEntry.qualRec.objectiveLabel || 'Complete Overworld activity'} (${selEntry.qualRec.progress || 0}/${selEntry.qualRec.target || 1})</div>`;
      } else {
        const activePsDetail = Array.isArray(state._activePracticeSessions)
          ? state._activePracticeSessions.find(function(s) { return s && s.status === 'active' && s.heroId === selHero.id && s.courseId === c.trainingDefinitionId; })
          : null;
        if (activePsDetail) {
          const dProg = activePsDetail.practiceSession ? (activePsDetail.practiceSession.progress || 0) : (selEntry.qualRec.progress || 0);
          const dTgt = activePsDetail.practiceSession ? (activePsDetail.practiceSession.target || 1) : (selEntry.qualRec.target || 1);
          ctaHtml = `<button data-action="resume-practice-hall" data-session-id="${activePsDetail.sessionId}" onclick="window.WargameApp.handleResumeRemotePracticeSession('${activePsDetail.sessionId}')" class="w-full py-2 rounded-lg font-bold text-xs uppercase bg-[#34d399] hover:bg-[#10b981] text-[#080b11] cursor-pointer">⚔️ Resume Practice Hall (${dProg}/${dTgt})</button>`;
        } else {
          ctaHtml = `<button onclick="window.WargameApp.handleEnterTrainingPractice('${selHero.id}', '${c.trainingDefinitionId}')" ${!heroAtCity || heroLock ? 'disabled' : ''} class="w-full py-2 rounded-lg font-bold text-xs uppercase ${heroAtCity && !heroLock ? 'bg-[#fbbf24] hover:bg-[#f59e0b] text-[#080b11] cursor-pointer' : 'bg-[#1a2232] text-[#64748b] cursor-not-allowed'}">⚔️ Launch Practice Hall (${selEntry.qualRec.progress || 0}/${selEntry.qualRec.target || 1})</button>`;
        }
      }
    } else if (selEntry.isActive || selEntry.isPending) {
      ctaHtml = `<button disabled class="w-full py-2 rounded-lg font-bold text-xs uppercase bg-[#162033] text-[#38bdf8] cursor-default">${selEntry.isActive ? '✨ Currently In Training' : '🕒 Queued in Training Queue'}</button>`;
    } else {
      const willQueue = tq.activeItems.length >= (tq.capacity || 1) || Boolean(heroLock);
      const canClick = selEntry.elig.canStart && heroAtCity;
      ctaHtml = `<button onclick="window.WargameApp.handleStartHeroTraining('${selHero.id}', '${c.trainingDefinitionId}')" ${!canClick ? 'disabled' : ''} class="w-full py-2 rounded-lg font-bold text-xs uppercase ${canClick ? 'bg-[#34d399] hover:bg-[#10b981] text-[#080b11] cursor-pointer' : 'bg-[#1a2232] text-[#64748b] cursor-not-allowed'}">${canClick ? (willQueue ? ('+ Queue Course (Lv ' + nextLv + ')') : ('Start Course (Lv ' + nextLv + ')')) : (!heroAtCity ? 'Hero Must Return to City' : 'Locked')}</button>`;
    }

    detailHtml = `
      <div class="p-3.5 rounded-xl bg-[#0f1520] border border-[#34d399]/45 grid grid-cols-1 md:grid-cols-12 gap-3 items-start">
        <div class="md:col-span-7 space-y-1.5">
          <div class="flex items-center gap-2">
            <span class="text-xl">${c.icon || '🎯'}</span>
            <div>
              <div class="font-display text-sm font-bold text-[#34d399]">${c.name}</div>
              <div class="flex flex-wrap items-center gap-2 text-[10px] font-mono text-[#94a3b8]">
                ${renderLevelPipsHtml(selEntry.curLv, selEntry.maxLv)}
                <span>Rank ${selEntry.curLv}/${selEntry.maxLv}</span>
                ${lvlDef ? '<span>• ⏱ ' + _puiFormatDurationShort(lvlDef.durationSec) + '</span>' : ''}
                ${c.qualification ? '<span>• 🎓 Practice Hall Qualification</span>' : '<span>• ✓ Direct Completion</span>'}
              </div>
            </div>
          </div>
          <p class="text-xs text-[#e6edf3]">${c.description}</p>
          ${c.qualification ? `<div class="text-[11px] font-mono text-[#fbbf24]">Qualification: ${c.qualification.label || 'Practice drill'}</div>` : ''}
          ${subjInfoHtml}
          ${unmetHtml}
        </div>
        <div class="md:col-span-5 p-3 rounded-lg bg-[#080b11] border border-[#1e293b] space-y-2">
          <div class="text-[10px] font-mono uppercase tracking-wider text-[#94a3b8] font-bold">Cost on Start (Have / Need)</div>
          <div class="space-y-1">${costRows}</div>
          ${ctaHtml}
        </div>
      </div>
    `;
  }

  bodyEl.innerHTML = `
    ${headerHtml}
    <div class="p-4 space-y-3 overflow-y-auto">
      ${feedbackBanner}
      ${heroBarHtml}
      ${pendingQualHtml}
      <div class="p-3 rounded-lg bg-[#080c14] border border-[#1e293b] space-y-1.5">
        <div class="flex items-center justify-between text-[10px] font-mono uppercase tracking-wider font-bold">
          <span class="text-[#34d399]">Combined Hero Development Queue — Active ${tq.activeItems.length}/${tq.capacity || 1} • Pending ${tq.pendingItems.length}/${pendingCap}</span>
          <span class="text-[#64748b]">No pause • Active cancel = 0% refund</span>
        </div>
        ${activeQueueHtml}
        ${pendingQueueHtml}
      </div>
      ${filterBarHtml}
      <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2 max-h-[260px] overflow-y-auto pr-1">
        ${courseGridHtml}
      </div>
      ${detailHtml}
    </div>
  `;
}

export function renderProgressionModals(simHost) {
  renderResearchModal(simHost);
  renderTrainingModal(simHost);
}

// =============================================================================
// 3. UI ACTION HANDLERS (ALL MUTATIONS DISPATCH THROUGH simHost.dispatch!)
// =============================================================================
export function handleOpenResearchHub(simHost, treeId) {
  if (!simHost || !simHost.state || !simHost.state.world) return;
  simHost.state._trainingModalOpen = false;
  simHost.state._researchModalOpen = true;
  simHost.state._researchSelectedTreeId = treeId || null;
  simHost.state._researchFeedbackMsg = null;
  renderProgressionModals(simHost);
}

export function handleCloseResearchHub(simHost) {
  if (!simHost || !simHost.state) return;
  simHost.state._researchModalOpen = false;
  renderResearchModal(simHost);
}

export function handleSelectResearchTree(simHost, treeId) {
  if (!simHost || !simHost.state) return;
  simHost.state._researchSelectedTreeId = treeId;
  simHost.state._researchSelectedItemId = null;
  renderResearchModal(simHost);
}

export function handleBackToResearchOverview(simHost) {
  if (!simHost || !simHost.state) return;
  simHost.state._researchSelectedTreeId = null;
  renderResearchModal(simHost);
}

export function handleSelectResearchNode(simHost, itemId) {
  if (!simHost || !simHost.state) return;
  simHost.state._researchSelectedItemId = itemId;
  renderResearchModal(simHost);
}

export function handleOpenTrainingHub(simHost, optsOrTreeId) {
  if (!simHost || !simHost.state || !simHost.state.world) return;
  simHost.state._researchModalOpen = false;
  simHost.state._trainingModalOpen = true;
  simHost.state._trainingFeedbackMsg = null;
  simHost.state._trainingArmedCancelEntryId = null;
  if (optsOrTreeId && typeof optsOrTreeId === 'object') {
    if (optsOrTreeId.domain) simHost.state._trainingDomainFilter = optsOrTreeId.domain;
    if (optsOrTreeId.sourceFacilityId !== undefined) simHost.state._trainingSourceFacilityId = optsOrTreeId.sourceFacilityId;
    if (optsOrTreeId.heroId) simHost.state._trainingSelectedHeroId = optsOrTreeId.heroId;
    if (optsOrTreeId.courseId) simHost.state._trainingSelectedItemId = optsOrTreeId.courseId;
  } else if (typeof optsOrTreeId === 'string' && optsOrTreeId) {
    // Map legacy treeId or domain string cleanly
    if (optsOrTreeId === 'tr_tree_fighters' || optsOrTreeId === 'tr_tree_martial') simHost.state._trainingDomainFilter = 'fighters';
    else if (optsOrTreeId === 'tr_tree_mages') simHost.state._trainingDomainFilter = 'mages';
    else if (optsOrTreeId === 'tr_tree_temple') simHost.state._trainingDomainFilter = 'temple';
    else if (optsOrTreeId === 'tr_tree_rangers') simHost.state._trainingDomainFilter = 'rangers';
    else if (optsOrTreeId === 'tr_tree_adventurers' || optsOrTreeId === 'tr_tree_delving') simHost.state._trainingDomainFilter = 'adventurers';
    else simHost.state._trainingDomainFilter = optsOrTreeId;
    simHost.state._trainingSourceFacilityId = null;
  }
  renderProgressionModals(simHost);
}

export function handleCloseTrainingHub(simHost) {
  if (!simHost || !simHost.state) return;
  simHost.state._trainingModalOpen = false;
  simHost.state._trainingArmedCancelEntryId = null;
  renderTrainingModal(simHost);
}

export function handleSelectTrainingTree(simHost, treeId) {
  if (!simHost || !simHost.state) return;
  handleOpenTrainingHub(simHost, treeId);
}

export function handleBackToTrainingOverview(simHost) {
  if (!simHost || !simHost.state) return;
  simHost.state._trainingDomainFilter = 'all';
  simHost.state._trainingSourceFacilityId = null;
  renderTrainingModal(simHost);
}

export function handleSelectTrainingNode(simHost, trainingDefId) {
  if (!simHost || !simHost.state) return;
  simHost.state._trainingSelectedItemId = trainingDefId;
  renderTrainingModal(simHost);
}

export function handleSelectTrainingHeroAction(simHost, heroId) {
  if (!simHost || !simHost.state) return;
  simHost.state._trainingSelectedHeroId = heroId;
  simHost.state._trainingArmedCancelEntryId = null;
  renderTrainingModal(simHost);
}

export function handleSetTrainingFilterAction(simHost, kind, value) {
  if (!simHost || !simHost.state) return;
  if (kind === 'domain') {
    simHost.state._trainingDomainFilter = value || 'all';
    if (value === 'all') simHost.state._trainingSourceFacilityId = null;
  } else if (kind === 'category') {
    simHost.state._trainingCategoryFilter = value || 'all';
  }
  renderTrainingModal(simHost);
}

export function handleClearTrainingSourceFilterAction(simHost) {
  if (!simHost || !simHost.state) return;
  simHost.state._trainingDomainFilter = 'all';
  simHost.state._trainingCategoryFilter = 'all';
  simHost.state._trainingSourceFacilityId = null;
  renderTrainingModal(simHost);
}

export function handleArmCancelActiveTrainingAction(simHost, queueEntryId) {
  if (!simHost || !simHost.state) return;
  simHost.state._trainingArmedCancelEntryId = queueEntryId || null;
  renderTrainingModal(simHost);
}

function _puiDispatchPlayer(simHost, commandRouter, request) {
  const router = commandRouter || createAppCommandRouter({
    simHost: simHost,
    allowPrivilegedCommands: false
  });
  return router.dispatchAsPlayer(request);
}

export function handleStartResearchAction(simHost, itemId, commandRouter) {
  if (!simHost || !simHost.state || !simHost.state.world) return { ok: false };
  const city = getPrimaryCity(simHost.state);
  const res = _puiDispatchPlayer(simHost, commandRouter, {
    type: COMMAND_TYPES.START_RESEARCH,
    scope: city ? { cityId: city.id } : {},
    payload: { researchItemId: itemId }
  });
  simHost.state._researchFeedbackMsg = res && res.ok
    ? ('Started research (' + ((res.data && res.data.queuedAs) || 'active') + ').')
    : ((res && (res.reason || res.error)) || 'Could not start research');
  if (res && res.ok) simHost.save();
  renderResearchModal(simHost);
  return res;
}

export function handlePauseResearchAction(simHost, itemId, commandRouter) {
  if (!simHost || !simHost.state || !simHost.state.world) return { ok: false };
  const res = _puiDispatchPlayer(simHost, commandRouter, {
    type: COMMAND_TYPES.PAUSE_RESEARCH,
    payload: { researchItemId: itemId }
  });
  if (res && res.ok) simHost.save();
  renderResearchModal(simHost);
  return res;
}

export function handleResumeResearchAction(simHost, itemId, commandRouter) {
  if (!simHost || !simHost.state || !simHost.state.world) return { ok: false };
  const res = _puiDispatchPlayer(simHost, commandRouter, {
    type: COMMAND_TYPES.RESUME_RESEARCH,
    payload: { researchItemId: itemId }
  });
  if (res && res.ok) simHost.save();
  renderResearchModal(simHost);
  return res;
}

export function handleCancelResearchAction(simHost, itemId, commandRouter) {
  if (!simHost || !simHost.state || !simHost.state.world) return { ok: false };
  const city = getPrimaryCity(simHost.state);
  const res = _puiDispatchPlayer(simHost, commandRouter, {
    type: COMMAND_TYPES.CANCEL_RESEARCH,
    scope: city ? { cityId: city.id } : {},
    payload: { researchItemId: itemId }
  });
  if (res && res.ok) simHost.save();
  renderResearchModal(simHost);
  return res;
}

export function handleStartHeroTrainingAction(simHost, heroId, trainingDefinitionId, commandRouter) {
  if (!simHost || !simHost.state || !simHost.state.world) return { ok: false };
  const city = getPrimaryCity(simHost.state);
  const res = _puiDispatchPlayer(simHost, commandRouter, {
    type: COMMAND_TYPES.START_HERO_TRAINING,
    scope: Object.assign({}, city ? { cityId: city.id } : {}, heroId ? { heroId: heroId } : {}),
    payload: { heroId: heroId, trainingDefinitionId: trainingDefinitionId }
  });
  simHost.state._trainingFeedbackMsg = res && res.ok
    ? ('Enrolled course (' + ((res.data && res.data.queuedAs) || 'active') + ').')
    : ((res && (res.reason || res.error)) || 'Could not enroll course');
  simHost.state._trainingArmedCancelEntryId = null;
  if (res && res.ok) simHost.save();
  renderTrainingModal(simHost);
  return res;
}

export function handleCancelHeroTrainingAction(simHost, heroId, trainingDefinitionId, commandRouter) {
  if (!simHost || !simHost.state || !simHost.state.world) return { ok: false };
  const city = getPrimaryCity(simHost.state);
  const res = _puiDispatchPlayer(simHost, commandRouter, {
    type: COMMAND_TYPES.CANCEL_HERO_TRAINING,
    scope: Object.assign({}, city ? { cityId: city.id } : {}, heroId ? { heroId: heroId } : {}),
    payload: { heroId: heroId, trainingDefinitionId: trainingDefinitionId }
  });
  simHost.state._trainingArmedCancelEntryId = null;
  simHost.state._trainingFeedbackMsg = res && res.ok
    ? 'Cancelled active training course (0% refund; unfinished instruction forfeited).'
    : ((res && (res.reason || res.error)) || 'Could not cancel training');
  if (res && res.ok) simHost.save();
  renderTrainingModal(simHost);
  return res;
}

export function handleRemovePendingHeroTrainingAction(simHost, queueEntryId, commandRouter) {
  if (!simHost || !simHost.state || !simHost.state.world) return { ok: false };
  const res = _puiDispatchPlayer(simHost, commandRouter, {
    type: COMMAND_TYPES.REMOVE_QUEUED_HERO_TRAINING,
    payload: { queueEntryId: queueEntryId }
  });
  simHost.state._trainingFeedbackMsg = res && res.ok
    ? 'Removed queued training entry (no gold was spent).'
    : ((res && (res.reason || res.error)) || 'Could not remove queued training');
  if (res && res.ok) simHost.save();
  renderTrainingModal(simHost);
  return res;
}

export function handleNavigateToPrerequisiteAction(simHost, targetKind, targetId) {
  if (!simHost || !simHost.state || !targetId) return { ok: false };
  const st = simHost.state;
  // Save current screen context as return breadcrumb
  if (st._trainingModalOpen) {
    st._progressionReturnNav = {
      modal: 'training',
      label: 'Training',
      domainFilter: st._trainingDomainFilter || 'all',
      categoryFilter: st._trainingCategoryFilter || 'all',
      sourceFacilityId: st._trainingSourceFacilityId || null,
      selectedItemId: st._trainingSelectedItemId || null,
      selectedHeroId: st._trainingSelectedHeroId || null
    };
  } else if (st._researchModalOpen) {
    const prevTree = st._researchSelectedTreeId ? PROTOTYPE_RESEARCH_TREES[st._researchSelectedTreeId] : null;
    st._progressionReturnNav = {
      modal: 'research',
      label: prevTree ? prevTree.name : 'Research',
      selectedTreeId: st._researchSelectedTreeId || null,
      selectedItemId: st._researchSelectedItemId || null
    };
  }

  if (targetKind === 'research') {
    const rDef = PROTOTYPE_RESEARCH_ITEMS[targetId];
    if (!rDef || rDef.hiddenInUi === true) return { ok: false, reason: 'unknown_research_item' };
    let targetTreeId = rDef.treeId || null;
    if (!targetTreeId) {
      const trees = Object.values(PROTOTYPE_RESEARCH_TREES);
      for (let i = 0; i < trees.length; i++) {
        if (Array.isArray(trees[i].itemIds) && trees[i].itemIds.indexOf(targetId) !== -1) {
          targetTreeId = trees[i].treeId;
          break;
        }
      }
    }
    st._trainingModalOpen = false;
    st._researchModalOpen = true;
    st._researchSelectedTreeId = targetTreeId;
    st._researchSelectedItemId = targetId;
    renderProgressionModals(simHost);
    if (typeof document !== 'undefined' && document.querySelector) {
      const el = document.querySelector('#wgResearchBody [data-node-id="' + targetId + '"]');
      if (el && typeof el.scrollIntoView === 'function') {
        try { el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' }); } catch (e) {}
      }
    }
    return { ok: true, modal: 'research', treeId: targetTreeId, itemId: targetId };
  }

  if (targetKind === 'training') {
    const allTr = getAllTrainingDefinitions();
    const cDef = allTr[targetId];
    if (!cDef || cDef.hiddenInUi === true || cDef.deprecated === true) return { ok: false, reason: 'unknown_training_course' };
    st._researchModalOpen = false;
    st._trainingModalOpen = true;
    // Update filters so target course is guaranteed visible!
    if (st._trainingDomainFilter && st._trainingDomainFilter !== 'all' && !_puiMatchesDomainFilter(cDef, st._trainingDomainFilter)) {
      st._trainingDomainFilter = 'all';
      st._trainingSourceFacilityId = null;
    }
    if (st._trainingCategoryFilter && st._trainingCategoryFilter !== 'all') {
      const kind = cDef.courseKind || cDef.category || ((cDef.abilityGrant || cDef.abilityId) ? 'capability' : 'discipline');
      if (st._trainingCategoryFilter !== kind) {
        st._trainingCategoryFilter = 'all';
      }
    }
    st._trainingSelectedItemId = targetId;
    renderProgressionModals(simHost);
    if (typeof document !== 'undefined' && document.querySelector) {
      const el = document.querySelector('#wgTrainingBody [data-course-id="' + targetId + '"]');
      if (el && typeof el.scrollIntoView === 'function') {
        try { el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' }); } catch (e) {}
      }
    }
    return { ok: true, modal: 'training', courseId: targetId };
  }

  return { ok: false, reason: 'unsupported_prerequisite_target' };
}

export function handleReturnFromPrerequisiteAction(simHost) {
  if (!simHost || !simHost.state || !simHost.state._progressionReturnNav) return { ok: false };
  const st = simHost.state;
  const nav = st._progressionReturnNav;
  st._progressionReturnNav = null;
  if (nav.modal === 'training') {
    st._researchModalOpen = false;
    st._trainingModalOpen = true;
    st._trainingDomainFilter = nav.domainFilter || 'all';
    st._trainingCategoryFilter = nav.categoryFilter || 'all';
    st._trainingSourceFacilityId = nav.sourceFacilityId || null;
    st._trainingSelectedItemId = nav.selectedItemId || null;
    if (nav.selectedHeroId) st._trainingSelectedHeroId = nav.selectedHeroId;
  } else {
    st._trainingModalOpen = false;
    st._researchModalOpen = true;
    st._researchSelectedTreeId = nav.selectedTreeId || null;
    st._researchSelectedItemId = nav.selectedItemId || null;
  }
  renderProgressionModals(simHost);
  return { ok: true, modal: nav.modal };
}

export function handleReorderHeroTrainingQueueAction(simHost, fromIdx, toIdx, commandRouter) {
  if (!simHost || !simHost.state || !simHost.state.world) return { ok: false };
  const res = _puiDispatchPlayer(simHost, commandRouter, {
    type: COMMAND_TYPES.REORDER_HERO_TRAINING_QUEUE,
    payload: { fromIdx: fromIdx, toIdx: toIdx }
  });
  if (res && res.ok) simHost.save();
  renderTrainingModal(simHost);
  return res;
}
