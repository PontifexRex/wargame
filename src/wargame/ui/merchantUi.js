// Reusable Merchant Interface Component (MCF-02A.2)
// Renders any configured merchant from src/wargame/data/merchants.js with recovered
// historical capabilities: item-type icons, concise stat summaries, upgrade badges,
// directly accessible sorting (Type/Rarity/Value/Power), category filtering,
// keep-lock protection, explicit Hero-default / City-Vault inventory selector, and
// detailed item inspection with side-by-side comparison against equipped gear.

import { RARITY } from '../../constants.js';
import {
  SHOP_ITEMS,
  getItemTypeIcon,
  computeItemPowerScore,
  isItemUpgrade,
  getHeroConsumableCount,
  resolveConsumableDefinition
} from '../../data/items.js';
import { GEM_CATALOG } from '../../data/gems.js';
import { getCanonicalPlayerId } from '../../core/canonicalIdentity.js';
import { collectActiveEffects, resolveNumericStat } from '../../progression/benefitService.js';
import { evaluateEquipmentLoreIdentification } from '../../progression/heroDevelopment.js';
import {
  computeCityStorageSlotCapacity
} from '../engine/state.js';
import {
  CITY_BUILDINGS_CATALOG,
  isHeroPresentAtCity
} from '../data/buildings.js';
import {
  DEFAULT_HERO_BAG_CAPACITY,
  MERCHANT_FILTER_GROUPS,
  MERCHANT_SORT_OPTIONS,
  MERCHANT_ITEM_CATEGORIES,
  getMerchantConfig,
  classifyMerchantItemCategory,
  matchesMerchantCategoryFilter,
  isItemAcceptedByMerchant,
  getMerchantOfferCatalog,
  computeMerchantSellPrice,
  sortMerchantEntries,
  formatItemConciseStats,
  buildItemComparisonRows,
  formatSocketPipsHtml
} from '../data/merchants.js';

export function ensureMerchantUiState(simHost, city, merchantConfig) {
  if (!simHost || !simHost.state) {
    return { tab: 'buy', filter: 'all', sortBy: 'type', inventoryTarget: 'hero', heroId: null, inspectRef: null, cityId: null };
  }
  const world = simHost.state.world;
  const pid = getCanonicalPlayerId(simHost.state);
  const ownedHeroes = (world && Array.isArray(world.heroes))
    ? world.heroes.filter(function(h) {
        if (!h) return false;
        const owner = h.ownerPlayerId !== undefined ? h.ownerPlayerId : h.ownerId;
        return !owner || owner === pid;
      })
    : [];
  const presentHeroes = ownedHeroes.filter(function(h) {
    return city && isHeroPresentAtCity(world, city, h);
  });

  if (!simHost.state._merchantUi || typeof simHost.state._merchantUi !== 'object') {
    simHost.state._merchantUi = {
      cityId: city ? city.id : null,
      merchantId: merchantConfig ? merchantConfig.id : 'market_equipment_merchant',
      tab: 'buy',
      filter: 'all',
      sortBy: 'type',
      inventoryTarget: null,
      heroId: null,
      inspectRef: null
    };
  }
  const ui = simHost.state._merchantUi;
  const cityChanged = Boolean(city && ui.cityId !== city.id);
  const merchantChanged = Boolean(merchantConfig && ui.merchantId !== merchantConfig.id);
  if (cityChanged || merchantChanged) {
    ui.cityId = city ? city.id : null;
    ui.merchantId = merchantConfig ? merchantConfig.id : 'market_equipment_merchant';
    ui.inspectRef = null;
    ui.inventoryTarget = null;
    ui.heroId = null;
  }

  // Pick selected hero if present at this city, otherwise first present owned hero.
  const preferredHeroId = simHost.state.selectedHeroId || (world && world.selectedHeroId) || null;
  let activeHero = null;
  if (ui.heroId) {
    activeHero = presentHeroes.find(function(h) { return h.id === ui.heroId; }) || null;
  }
  if (!activeHero && preferredHeroId) {
    activeHero = presentHeroes.find(function(h) { return h.id === preferredHeroId; }) || null;
  }
  if (!activeHero && presentHeroes.length > 0) {
    activeHero = presentHeroes[0];
  }
  ui.heroId = activeHero ? activeHero.id : null;

  // Default strictly to 'hero' (MCF-02A.2 policy: default purchases/sales to selected eligible hero,
  // with City Vault as explicit alternative; never silently redirect).
  const defaultSrc = (merchantConfig && merchantConfig.inventoryPolicy && merchantConfig.inventoryPolicy.defaultSource)
    ? merchantConfig.inventoryPolicy.defaultSource
    : 'hero';
  if (ui.inventoryTarget !== 'hero' && ui.inventoryTarget !== 'vault') {
    ui.inventoryTarget = defaultSrc;
  }

  return {
    ui: ui,
    ownedHeroes: ownedHeroes,
    presentHeroes: presentHeroes,
    activeHero: activeHero,
    compareHero: activeHero || (preferredHeroId ? ownedHeroes.find(function(h) { return h.id === preferredHeroId; }) : null) || ownedHeroes[0] || null
  };
}

function _buildSellableEntries(merchantConfig, targetSource, activeHero, city, facilityLevel, appraisalMult) {
  const entries = [];
  if (targetSource === 'hero') {
    if (!activeHero) return entries;
    const bag = Array.isArray(activeHero.bagGear) ? activeHero.bagGear : [];
    for (let i = 0; i < bag.length; i++) {
      const it = bag[i];
      if (!it) continue;
      const accepted = isItemAcceptedByMerchant(merchantConfig, {
        catalogId: it.catalogId,
        id: it.id,
        definitionId: it.definitionId,
        sourceShopId: it.sourceShopId,
        slot: it.slot,
        type: it.type,
        itemType: it.itemType,
        locked: false
      });
      if (!accepted) continue;
      const payout = computeMerchantSellPrice(merchantConfig, it, {
        facilityLevel: facilityLevel,
        appraisalMult: appraisalMult
      });
      entries.push({
        item: it,
        uid: it.uid,
        name: it.name,
        category: classifyMerchantItemCategory(it),
        rarity: it.rarity || 'common',
        slot: it.slot || 'other',
        payout: payout,
        power: computeItemPowerScore(it),
        locked: Boolean(it.locked),
        source: 'hero'
      });
    }
    // Include hero consumables if this merchant accepts consumables
    const accepts = merchantConfig && merchantConfig.accepts ? merchantConfig.accepts : {};
    if (Array.isArray(accepts.categories) && accepts.categories.indexOf(MERCHANT_ITEM_CATEGORIES.CONSUMABLE) !== -1) {
      const consumableIds = ['healing_tonic', 'recall_scroll'];
      for (let ci = 0; ci < consumableIds.length; ci++) {
        const cDef = resolveConsumableDefinition(consumableIds[ci]);
        if (!cDef) continue;
        const qty = getHeroConsumableCount(activeHero, cDef.id);
        if (qty <= 0) continue;
        const cObj = {
          uid: cDef.id,
          id: cDef.id,
          definitionId: cDef.definitionId,
          name: cDef.name + ' (x' + qty + ')',
          type: 'Consumable',
          itemType: 'consumable',
          val: cDef.val,
          desc: cDef.desc || 'Carried consumable'
        };
        if (!isItemAcceptedByMerchant(merchantConfig, cObj)) continue;
        const payout = computeMerchantSellPrice(merchantConfig, cObj, {
          facilityLevel: facilityLevel,
          appraisalMult: appraisalMult
        });
        entries.push({
          item: cObj,
          uid: cDef.id,
          name: cObj.name,
          category: MERCHANT_ITEM_CATEGORIES.CONSUMABLE,
          rarity: 'common',
          slot: 'consumable',
          payout: payout,
          power: 0,
          locked: false,
          source: 'hero'
        });
      }
    }
    return entries;
  }

  // Vault source
  const vaultItems = (city && city.storage && Array.isArray(city.storage.items)) ? city.storage.items : [];
  for (let vi = 0; vi < vaultItems.length; vi++) {
    const it = vaultItems[vi];
    if (!it) continue;
    const accepted = isItemAcceptedByMerchant(merchantConfig, {
      id: it.id,
      definitionId: it.definitionId,
      slot: it.slot,
      type: it.type,
      itemType: it.itemType,
      locked: false
    });
    if (!accepted) continue;
    const payout = computeMerchantSellPrice(merchantConfig, it, {
      facilityLevel: facilityLevel,
      appraisalMult: appraisalMult
    });
    entries.push({
      item: it,
      uid: it.uid,
      name: it.name,
      category: classifyMerchantItemCategory(it),
      rarity: it.rarity || 'common',
      slot: it.slot || 'other',
      payout: payout,
      power: computeItemPowerScore(it),
      locked: Boolean(it.locked),
      source: 'vault'
    });
  }
  return entries;
}

function _renderInspectDrawerHtml(inspectRef, merchantConfig, facilityLevel, localGold, appraisalMult, ctx) {
  const ui = ctx.ui;
  const activeHero = ctx.activeHero;
  const compareHero = ctx.compareHero;
  const city = ctx.city;
  const vaultFull = ctx.vaultFull;
  const heroBagFull = ctx.heroBagFull;

  let item = null;
  let isBuyMode = inspectRef.mode === 'buy';
  let buyEntry = null;
  let sellEntry = null;

  if (isBuyMode) {
    const catalog = getMerchantOfferCatalog(merchantConfig, { facilityLevel: facilityLevel });
    buyEntry = catalog.find(function(e) { return e.id === inspectRef.refId; }) || null;
    item = buyEntry ? buyEntry.shopItem : null;
  } else {
    const sellList = _buildSellableEntries(merchantConfig, ui.inventoryTarget, activeHero, city, facilityLevel, appraisalMult);
    sellEntry = sellList.find(function(e) { return e.uid === inspectRef.refId; }) || null;
    item = sellEntry ? sellEntry.item : null;
  }

  if (!item) {
    return '<div class="p-3 rounded bg-[#111722] border border-[#283347] text-xs text-[#94a3b8] flex items-center justify-between">' +
      '<span>Item is no longer available.</span>' +
      '<button type="button" data-action="merchant-close-inspect" onclick="window.WargameApp.handleMerchantCloseInspect()" class="px-2 py-1 rounded bg-[#1a2232] text-[#e6edf3] text-[10px] font-mono cursor-pointer">← Back</button>' +
    '</div>';
  }

  const r = RARITY[item.rarity] || RARITY.common;
  const slot = item.slot || (classifyMerchantItemCategory(item) === 'consumable' ? 'consumable' : 'other');
  const equippedItem = (compareHero && compareHero.equipment && item.slot) ? compareHero.equipment[item.slot] : null;
  const compRows = buildItemComparisonRows(item, equippedItem);
  const pwr = computeItemPowerScore(item);
  const isUp = Boolean(compareHero && compareHero.equipment && item.slot && isItemUpgrade(item, compareHero.equipment, compareHero.classId));

  // Archetype metadata tags
  const metaTags = [];
  if (item.weaponFamily) metaTags.push(item.weaponFamily.replace(/_/g, ' '));
  if (item.handedness) metaTags.push(item.handedness.replace(/_/g, ' '));
  if (item.armorClass) metaTags.push(item.armorClass + ' armor');
  if (item.weightClass) metaTags.push(item.weightClass + ' weight');
  if (item.temperRank > 0) metaTags.push('Tempered +' + item.temperRank);
  if (item.isSecured === false) metaTags.push('Unsecured Loot');

  const compHtml = compRows.length > 0
    ? compRows.map(function(row) {
        const diffHtml = row.diff > 0
          ? '<span class="text-[#34d399] font-bold">(+' + row.diff + ')</span>'
          : (row.diff < 0
              ? '<span class="text-[#f87171] font-bold">(' + row.diff + ')</span>'
              : '<span class="text-[#8b949e]">(0)</span>');
        return '<div class="flex items-center justify-between text-[11px] font-mono py-0.5 border-b border-[#1e293b]/60">' +
          '<span class="text-[#94a3b8]">' + row.label + '</span>' +
          '<span class="text-[#e6edf3]"><strong>' + row.newVal + '</strong> ' + diffHtml + '</span>' +
        '</div>';
      }).join('')
    : '<div class="text-[11px] text-[#8b949e] italic">' + (item.desc || 'Standard item') + '</div>';

  // Affixes, Sockets & Lore Disclosures
  const extraParts = [];
  if (item.desc) {
    extraParts.push('<div class="text-[11px] text-[#cbd5e1] bg-[#0b1019] px-2 py-1.5 rounded border border-[#1e293b]">' + item.desc + '</div>');
  }
  if (Array.isArray(item.affixes) && item.affixes.length > 0) {
    extraParts.push(item.affixes.map(function(a) {
      return '<div class="text-[11px] text-[#fbbf24] font-mono">★ +' + a.val + ' ' + String(a.stat || '').toUpperCase() + ' (' + a.label + ')</div>';
    }).join(''));
  }
  if ((item.maxSockets || 0) > 0) {
    const sockets = Array.isArray(item.sockets) ? item.sockets : [];
    const sockLines = [];
    for (let si = 0; si < item.maxSockets; si++) {
      const gid = sockets[si];
      const gDef = gid && GEM_CATALOG[gid] ? GEM_CATALOG[gid] : null;
      sockLines.push(gDef
        ? '<span style="color:' + gDef.color + '">◆ ' + gDef.name + ' (' + gDef.desc + ')</span>'
        : '<span class="text-[#64748b]">◇ Empty Socket</span>');
    }
    extraParts.push('<div class="text-[10px] font-mono text-[#60a5fa] space-y-0.5"><div class="uppercase font-bold">Astral Sockets (' + sockets.length + '/' + item.maxSockets + ')</div>' + sockLines.join('<br/>') + '</div>');
  }
  if (compareHero && item.slot) {
    const loreIdent = evaluateEquipmentLoreIdentification(compareHero, item);
    if (loreIdent && Array.isArray(loreIdent.disclosures) && loreIdent.disclosures.length > 0) {
      extraParts.push('<div class="text-[10px] px-2 py-1 rounded bg-[#0a1220] border border-[#283347] text-[#94a3b8]"><strong class="text-[#60a5fa]">Lore:</strong> ' + loreIdent.disclosures.join(' • ') + '</div>');
    }
  }

  // Primary Action Button inside Inspect Drawer
  let actionBarHtml = '';
  if (isBuyMode && buyEntry) {
    const targetIsHero = ui.inventoryTarget === 'hero';
    const targetReady = targetIsHero ? Boolean(activeHero && !heroBagFull) : !vaultFull;
    const canBuy = buyEntry.unlocked && localGold >= buyEntry.price && targetReady;
    let buyLabel = 'Buy — ' + buyEntry.price + 'g (' + (targetIsHero ? (activeHero ? activeHero.name : 'Hero') : 'City Vault') + ')';
    if (!buyEntry.unlocked) buyLabel = 'Requires Lv ' + buyEntry.reqLevel;
    else if (targetIsHero && !activeHero) buyLabel = 'No Hero Present';
    else if (targetIsHero && heroBagFull) buyLabel = 'Hero Pack Full';
    else if (!targetIsHero && vaultFull) buyLabel = 'Vault Full';
    actionBarHtml = '<button type="button" data-action="merchant-inspect-buy" data-item-id="' + buyEntry.id + '" onclick="window.WargameApp.handleMarketBuyEquipment(\'' + buyEntry.id + '\')" ' + (canBuy ? '' : 'disabled') +
      ' class="px-3 py-1.5 rounded font-mono text-[11px] font-bold ' + (canBuy ? 'bg-[#fbbf24] hover:bg-[#f59e0b] text-[#080b11] cursor-pointer' : 'bg-[#1a2232] text-[#64748b] border border-[#283347] cursor-not-allowed') + '">' + buyLabel + '</button>';
  } else if (sellEntry) {
    const isLocked = Boolean(sellEntry.locked);
    const lockBtn = sellEntry.category !== MERCHANT_ITEM_CATEGORIES.CONSUMABLE
      ? '<button type="button" data-action="merchant-toggle-lock" data-item-uid="' + sellEntry.uid + '" onclick="window.WargameApp.handleMerchantToggleLock(\'' + sellEntry.uid + '\')" class="px-2.5 py-1.5 rounded font-mono text-[11px] bg-[#111722] hover:bg-[#1a2232] border border-[#283347] text-[#fbbf24] cursor-pointer">' + (isLocked ? '🔒 Unlock' : '🔓 Lock') + '</button>'
      : '';
    const sellBtn = '<button type="button" data-action="merchant-inspect-sell" data-item-uid="' + sellEntry.uid + '" onclick="window.WargameApp.handleMarketLiquidateItem(\'' + sellEntry.uid + '\')" ' + (isLocked ? 'disabled' : '') +
      ' class="px-3 py-1.5 rounded font-mono text-[11px] font-bold ' + (isLocked ? 'bg-[#1a2232] text-[#64748b] cursor-not-allowed' : 'bg-[#34d399]/20 hover:bg-[#34d399] hover:text-[#080b11] text-[#34d399] border border-[#34d399]/40 cursor-pointer') + '">' + (isLocked ? '🔒 Locked' : ('💰 Sell +' + sellEntry.payout + 'g')) + '</button>';
    actionBarHtml = lockBtn + ' ' + sellBtn;
  }

  return '<div data-merchant-inspect="1" class="p-3 rounded-lg bg-[#0d1320] border border-[#38bdf8]/50 space-y-2.5 max-h-[375px] overflow-y-auto">' +
    '<div class="flex items-start justify-between gap-2">' +
      '<div class="min-w-0">' +
        '<div class="flex items-center gap-1.5 flex-wrap">' +
          '<span class="text-base">' + getItemTypeIcon(item) + '</span>' +
          '<span class="text-sm font-bold" style="color:' + r.color + '">' + item.name + '</span>' + formatSocketPipsHtml(item) +
          (isUp ? '<span class="px-1.5 py-0.5 rounded bg-[#34d399]/20 text-[#34d399] border border-[#34d399]/40 text-[9px] font-mono font-bold">▲ UPGRADE</span>' : '') +
        '</div>' +
        '<div class="text-[10px] font-mono uppercase text-[#94a3b8] mt-0.5">' +
          '<span style="color:' + r.color + '">' + (r.name || item.rarity || 'Common') + '</span> • ' + slot +
          (pwr > 0 ? (' • <span class="text-[#60a5fa]">PWR ' + pwr + '</span>') : '') +
          (metaTags.length > 0 ? (' • ' + metaTags.join(' • ')) : '') +
        '</div>' +
      '</div>' +
      '<button type="button" data-action="merchant-close-inspect" onclick="window.WargameApp.handleMerchantCloseInspect()" class="px-2 py-1 rounded bg-[#1a2232] hover:bg-[#283347] text-[#e6edf3] border border-[#334155] text-[10px] font-mono shrink-0 cursor-pointer">← Back</button>' +
    '</div>' +
    '<div class="p-2 rounded bg-[#080b11] border border-[#1e293b] space-y-1">' +
      '<div class="flex items-center justify-between text-[10px] font-mono uppercase text-[#60a5fa] font-bold">' +
        '<span>Attributes &amp; Equipped Comparison</span>' +
        '<span class="text-[#94a3b8]">vs ' + (compareHero ? (compareHero.name + ': ' + (equippedItem ? equippedItem.name : 'Empty ' + slot)) : 'None') + '</span>' +
      '</div>' +
      compHtml +
    '</div>' +
    (extraParts.length > 0 ? ('<div class="space-y-1.5">' + extraParts.join('') + '</div>') : '') +
    '<div class="pt-1 flex items-center justify-end gap-2">' + actionBarHtml + '</div>' +
  '</div>';
}

export function renderMerchantPanelHtml(simHost, city, merchantIdOrConfig, facilityLevel) {
  const merchantConfig = getMerchantConfig(merchantIdOrConfig || 'market_equipment_merchant');
  if (!merchantConfig || !city) return '';

  const lvl = Math.max(1, Number(facilityLevel) || 1);
  const ctxState = ensureMerchantUiState(simHost, city, merchantConfig);
  const ui = ctxState.ui;
  const activeHero = ctxState.activeHero;
  const presentHeroes = ctxState.presentHeroes;
  const compareHero = ctxState.compareHero;

  const world = simHost && simHost.state ? simHost.state.world : null;
  const pid = getCanonicalPlayerId(simHost && simHost.state ? simHost.state : null);
  const pricing = merchantConfig.pricing || {};
  const bonusPerLvl = typeof pricing.sellBonusPerFacilityLevel === 'number' ? pricing.sellBonusPerFacilityLevel : 0.05;
  const baseMult = 1 + (Math.max(0, lvl - 1) * bonusPerLvl);
  const activeMods = (world && world.progression && pricing.benefitModifierKey)
    ? collectActiveEffects(world.progression, { playerId: pid }).modifiers
    : [];
  const appraisalMult = pricing.benefitModifierKey
    ? resolveNumericStat(baseMult, pricing.benefitModifierKey, activeMods).finalValue
    : baseMult;
  const displayBonusPct = Math.round((appraisalMult - 1) * 100);

  const currencyKey = merchantConfig.currencyResource || 'gold';
  const localGold = Math.floor(Number((city.stockpile && city.stockpile[currencyKey]) || 0));
  const slotCap = computeCityStorageSlotCapacity(city);
  const vaultItems = (city.storage && Array.isArray(city.storage.items)) ? city.storage.items : [];
  const vaultFull = vaultItems.length >= slotCap;

  const heroBagCount = (activeHero && Array.isArray(activeHero.bagGear)) ? activeHero.bagGear.length : 0;
  const heroBagCap = (activeHero && typeof activeHero.bagCapacity === 'number' && activeHero.bagCapacity > 0)
    ? activeHero.bagCapacity
    : DEFAULT_HERO_BAG_CAPACITY;
  const heroBagFull = Boolean(activeHero && heroBagCount >= heroBagCap);

  // Build Inventory Target Switcher (Default: Present Selected Hero; Explicit Alternative: City Vault)
  const heroBtnActive = ui.inventoryTarget === 'hero';
  const vaultBtnActive = ui.inventoryTarget === 'vault';
  const heroTargetLabel = activeHero
    ? ('🎒 ' + activeHero.name + ' (' + heroBagCount + '/' + heroBagCap + ')')
    : ('🎒 Hero Pack (No Hero at ' + city.name + ')');

  let heroSelectorExtra = '';
  if (presentHeroes.length > 1) {
    heroSelectorExtra = presentHeroes.map(function(h) {
      const sel = activeHero && h.id === activeHero.id;
      return '<button type="button" data-action="merchant-select-hero" data-hero-id="' + h.id + '" onclick="window.WargameApp.handleMerchantSelectHero(\'' + h.id + '\')" class="px-1.5 py-0.5 rounded text-[10px] font-mono cursor-pointer ' + (sel ? 'bg-[#38bdf8]/20 text-[#38bdf8] border border-[#38bdf8]/50 font-bold' : 'bg-[#111722] text-[#94a3b8] border border-[#283347]') + '">' + h.name + '</button>';
    }).join('');
  }

  const inventoryBarHtml =
    '<div data-merchant-inventory-bar="1" class="flex flex-wrap items-center justify-between gap-1.5 text-[10px] font-mono">' +
      '<div class="flex flex-wrap items-center gap-1.5">' +
        '<span class="text-[#94a3b8] uppercase">Inventory:</span>' +
        '<button type="button" data-action="merchant-target-hero" onclick="window.WargameApp.handleMerchantSetInventoryTarget(\'hero\')" class="px-2 py-0.5 rounded cursor-pointer border ' + (heroBtnActive ? 'bg-[#38bdf8]/20 text-[#38bdf8] border-[#38bdf8]/60 font-bold' : 'bg-[#111722] text-[#94a3b8] border-[#283347] hover:text-[#e6edf3]') + '">' + heroTargetLabel + '</button>' +
        '<button type="button" data-action="merchant-target-vault" onclick="window.WargameApp.handleMerchantSetInventoryTarget(\'vault\')" class="px-2 py-0.5 rounded cursor-pointer border ' + (vaultBtnActive ? 'bg-[#fbbf24]/20 text-[#fbbf24] border-[#fbbf24]/60 font-bold' : 'bg-[#111722] text-[#94a3b8] border-[#283347] hover:text-[#e6edf3]') + '">🏛️ City Vault (' + vaultItems.length + '/' + slotCap + ')</button>' +
      '</div>' +
      (heroSelectorExtra ? ('<div class="flex items-center gap-1">' + heroSelectorExtra + '</div>') : '') +
    '</div>';

  // Reserved feedback row (D03 layout stability)
  const rawMktFb = simHost && simHost.state && simHost.state._marketFeedback ? simHost.state._marketFeedback : null;
  const mktFb = (rawMktFb && (!rawMktFb.cityId || rawMktFb.cityId === city.id)) ? rawMktFb : null;
  let defaultHint = heroBtnActive
    ? (activeHero
        ? ('Trading with ' + activeHero.name + '\'s pack using ' + city.name + '\'s local Gold (' + localGold + 'g).')
        : ('No owned hero is physically present at ' + city.name + '. Station a hero here or switch to City Vault.'))
    : ('Trading with ' + city.name + ' City Vault (' + vaultItems.length + '/' + slotCap + ' slots) using local Gold.');
  const mktFbHtml = mktFb
    ? '<div data-market-feedback="1" class="min-h-[26px] flex items-center text-[10px] font-mono px-2 py-1 rounded ' + (mktFb.ok ? 'bg-[#064e3b]/50 text-[#6ee7b7] border border-[#34d399]/40' : 'bg-[#450a0a]/60 text-[#fca5a5] border border-[#f87171]/40') + '">' + mktFb.text + '</div>'
    : '<div data-market-feedback="1" class="min-h-[26px] flex items-center text-[10px] font-mono px-2 py-1 rounded bg-[#0d1320]/70 text-[#94a3b8] border border-[#1e293b]">' + defaultHint + '</div>';

  // If inspecting an item, render the rich Inspection + Comparison Drawer
  if (ui.inspectRef) {
    return '<div data-market-interior="1" data-merchant-id="' + merchantConfig.id + '" class="p-3 rounded-lg bg-[#080b11]/95 border border-[#fbbf24]/50 space-y-2">' +
      '<div class="flex items-center justify-between gap-2 text-xs font-mono">' +
        '<span class="text-[#fbbf24] font-bold truncate">⚖️ ' + merchantConfig.name + ' — ' + city.name + ' (Lv ' + lvl + ')</span>' +
        '<span class="text-[#34d399] whitespace-nowrap shrink-0">Gold: <strong>' + localGold + 'g</strong> • Appraisal: +' + displayBonusPct + '%</span>' +
      '</div>' +
      inventoryBarHtml +
      mktFbHtml +
      _renderInspectDrawerHtml(ui.inspectRef, merchantConfig, lvl, localGold, appraisalMult, {
        ui: ui,
        activeHero: activeHero,
        compareHero: compareHero,
        city: city,
        vaultFull: vaultFull,
        heroBagFull: heroBagFull
      }) +
    '</div>';
  }

  // Catalog & Sell lists
  const allOffers = getMerchantOfferCatalog(merchantConfig, { facilityLevel: lvl });
  const allSellables = _buildSellableEntries(merchantConfig, ui.inventoryTarget, activeHero, city, lvl, appraisalMult);

  const filteredOffers = sortMerchantEntries(
    allOffers.filter(function(e) { return matchesMerchantCategoryFilter(e.shopItem, ui.filter); }),
    ui.sortBy
  );
  const filteredSellables = sortMerchantEntries(
    allSellables.filter(function(e) { return matchesMerchantCategoryFilter(e.item, ui.filter); }),
    ui.sortBy
  );

  // Show only relevant category filters (include Consumables only if merchant offers or accepts consumables)
  const offersCats = (merchantConfig.offers && Array.isArray(merchantConfig.offers.categories)) ? merchantConfig.offers.categories : [];
  const acceptsCats = (merchantConfig.accepts && Array.isArray(merchantConfig.accepts.categories)) ? merchantConfig.accepts.categories : [];
  const supportsConsumables = offersCats.indexOf('consumable') !== -1 || acceptsCats.indexOf('consumable') !== -1;

  const filterPillsHtml = MERCHANT_FILTER_GROUPS
    .filter(function(fg) { return fg.id !== 'consumable' || supportsConsumables; })
    .map(function(fg) {
      const act = ui.filter === fg.id;
      return '<button type="button" data-action="merchant-filter" data-filter="' + fg.id + '" onclick="window.WargameApp.handleMerchantSetFilter(\'' + fg.id + '\')" class="px-2 py-0.5 rounded text-[10px] font-mono cursor-pointer border ' + (act ? 'bg-[#38bdf8]/20 text-[#38bdf8] border-[#38bdf8]/60 font-bold' : 'bg-[#111722] text-[#94a3b8] border-[#283347] hover:text-[#e6edf3]') + '">' + fg.label + '</button>';
    }).join('');

  const sortPillsHtml = MERCHANT_SORT_OPTIONS.map(function(so) {
    const act = ui.sortBy === so.id;
    return '<button type="button" data-action="merchant-sort" data-sort="' + so.id + '" onclick="window.WargameApp.handleMerchantSetSort(\'' + so.id + '\')" class="px-1.5 py-0.5 rounded text-[10px] font-mono cursor-pointer border ' + (act ? 'bg-[#fbbf24]/20 text-[#fbbf24] border-[#fbbf24]/60 font-bold' : 'bg-[#111722] text-[#94a3b8] border-[#283347] hover:text-[#e6edf3]') + '">' + so.label + '</button>';
  }).join('');

  const modeTabsHtml =
    '<div class="flex flex-wrap items-center justify-between gap-2 pt-0.5">' +
      '<div class="flex items-center gap-1.5">' +
        '<button type="button" data-action="merchant-tab" data-tab="buy" onclick="window.WargameApp.handleMerchantSetTab(\'buy\')" class="px-2.5 py-1 rounded text-[10px] font-mono font-bold uppercase cursor-pointer border ' + (ui.tab === 'buy' ? 'bg-[#38bdf8]/20 text-[#38bdf8] border-[#38bdf8]/60' : 'bg-[#111722] text-[#94a3b8] border-[#283347] hover:text-[#e6edf3]') + '">🛒 Buy Stock (' + allOffers.length + ')</button>' +
        '<button type="button" data-action="merchant-tab" data-tab="sell" onclick="window.WargameApp.handleMerchantSetTab(\'sell\')" class="px-2.5 py-1 rounded text-[10px] font-mono font-bold uppercase cursor-pointer border ' + (ui.tab === 'sell' ? 'bg-[#fbbf24]/20 text-[#fbbf24] border-[#fbbf24]/60' : 'bg-[#111722] text-[#94a3b8] border-[#283347] hover:text-[#e6edf3]') + '">💰 Sell (' + allSellables.length + ')</button>' +
      '</div>' +
      '<div class="flex items-center gap-1"><span class="text-[10px] font-mono text-[#64748b]">Sort:</span>' + sortPillsHtml + '</div>' +
    '</div>' +
    '<div class="flex flex-wrap items-center gap-1">' + filterPillsHtml + '</div>';

  // Render active tab rows
  let listHtml = '';
  if (ui.tab === 'buy') {
    if (filteredOffers.length === 0) {
      listHtml = '<div class="text-[11px] text-[#64748b] italic py-4 text-center">No merchant stock matches this category filter.</div>';
    } else {
      listHtml = filteredOffers.map(function(entry) {
        const s = entry.shopItem;
        const r = RARITY[s.rarity] || RARITY.common;
        const isUp = Boolean(compareHero && compareHero.equipment && s.slot && isItemUpgrade(s, compareHero.equipment, compareHero.classId));
        const targetReady = heroBtnActive ? Boolean(activeHero && !heroBagFull) : !vaultFull;
        const canBuy = entry.unlocked && localGold >= entry.price && targetReady;
        const levelLabel = (merchantConfig.facilityId === 'market_post') ? 'Market Lv ' : 'Req Lv ';
        let btnLabel = 'Buy — ' + entry.price + 'g';
        if (!entry.unlocked) btnLabel = levelLabel + entry.reqLevel;
        else if (heroBtnActive && !activeHero) btnLabel = 'Hero Away';
        else if (heroBtnActive && heroBagFull) btnLabel = 'Pack Full';
        else if (!heroBtnActive && vaultFull) btnLabel = 'Vault Full';

        const statSummary = formatItemConciseStats(s);
        return '<div data-merchant-row="buy" data-item-id="' + s.id + '" class="p-2 rounded bg-[#111722] border ' + (isUp ? 'border-[#34d399]/50' : 'border-[#283347]') + ' flex items-center justify-between gap-2 text-xs">' +
          '<div class="flex items-center gap-2 min-w-0 flex-1">' +
            '<span class="text-base shrink-0 select-none">' + getItemTypeIcon(s) + '</span>' +
            '<div class="min-w-0 flex-1">' +
              '<div class="flex items-center gap-1.5 truncate">' +
                '<span class="font-bold truncate" style="color:' + r.color + '">' + s.name + '</span>' +
                (isUp ? '<span class="px-1 py-0.2 rounded bg-[#34d399]/20 text-[#34d399] border border-[#34d399]/40 text-[9px] font-mono font-bold shrink-0">▲ UPG</span>' : '') +
                '<span class="text-[10px] font-mono text-[#94a3b8] shrink-0">(' + (s.rarity || 'common') + ' • ' + entry.slot + ')</span>' +
              '</div>' +
              '<div class="text-[10px] font-mono text-[#94a3b8] truncate">' + statSummary + (entry.power > 0 ? (' • <span class="text-[#60a5fa]">PWR ' + entry.power + '</span>') : '') + '</div>' +
            '</div>' +
          '</div>' +
          '<div class="flex items-center gap-1 shrink-0">' +
            '<button type="button" data-action="merchant-inspect" data-mode="buy" data-ref-id="' + s.id + '" onclick="window.WargameApp.handleMerchantInspect(\'buy\', \'' + s.id + '\')" class="px-2 py-1 rounded font-mono text-[10px] bg-[#1a2232] hover:bg-[#283347] text-[#38bdf8] border border-[#334155] cursor-pointer" title="Inspect & Compare">🔍</button>' +
            '<button type="button" data-action="market-buy-equipment" data-item-id="' + s.id + '" onclick="window.WargameApp.handleMarketBuyEquipment(\'' + s.id + '\')" ' + (canBuy ? '' : 'disabled') + ' class="px-2.5 py-1 rounded font-mono text-[10px] font-bold whitespace-nowrap ' + (canBuy ? 'bg-[#fbbf24] hover:bg-[#f59e0b] text-[#080b11] cursor-pointer' : 'bg-[#1a2232] text-[#64748b] border border-[#283347] cursor-not-allowed') + '">' + btnLabel + '</button>' +
          '</div>' +
        '</div>';
      }).join('');
    }
  } else {
    if (heroBtnActive && !activeHero) {
      listHtml = '<div class="text-[11px] text-[#f59e0b] italic py-4 text-center">No owned hero is physically present at ' + city.name + '. Station a hero here or switch Inventory to <strong>City Vault</strong>.</div>';
    } else if (filteredSellables.length === 0) {
      listHtml = '<div class="text-[11px] text-[#64748b] italic py-4 text-center">No eligible items in ' + (heroBtnActive ? (activeHero.name + '\'s pack') : (city.name + ' Vault')) + ' matching this filter.</div>';
    } else {
      listHtml = filteredSellables.map(function(entry) {
        const it = entry.item;
        const r = RARITY[it.rarity] || RARITY.common;
        const isLocked = Boolean(entry.locked);
        const isUp = Boolean(compareHero && compareHero.equipment && it.slot && isItemUpgrade(it, compareHero.equipment, compareHero.classId));
        const statSummary = formatItemConciseStats(it);
        const lockBtnHtml = entry.category !== MERCHANT_ITEM_CATEGORIES.CONSUMABLE
          ? '<button type="button" data-action="merchant-toggle-lock" data-item-uid="' + entry.uid + '" onclick="window.WargameApp.handleMerchantToggleLock(\'' + entry.uid + '\')" class="px-1.5 py-1 rounded font-mono text-[10px] bg-[#1a2232] hover:bg-[#283347] border border-[#283347] cursor-pointer" title="' + (isLocked ? 'Locked (Protected from sale)' : 'Unlocked (Click to lock)') + '">' + (isLocked ? '🔒' : '🔓') + '</button>'
          : '';
        return '<div data-merchant-row="sell" data-item-uid="' + entry.uid + '" class="p-2 rounded bg-[#111722] border ' + (isLocked ? 'border-[#fbbf24]/40' : 'border-[#283347]') + ' flex items-center justify-between gap-2 text-xs">' +
          '<div class="flex items-center gap-2 min-w-0 flex-1">' +
            '<span class="text-base shrink-0 select-none">' + getItemTypeIcon(it) + '</span>' +
            '<div class="min-w-0 flex-1">' +
              '<div class="flex items-center gap-1.5 truncate">' +
                '<span class="font-bold truncate" style="color:' + r.color + '">' + it.name + '</span>' + formatSocketPipsHtml(it) +
                (isUp ? '<span class="px-1 py-0.2 rounded bg-[#34d399]/20 text-[#34d399] border border-[#34d399]/40 text-[9px] font-mono font-bold shrink-0">▲ UPG</span>' : '') +
                '<span class="text-[10px] font-mono text-[#94a3b8] shrink-0">(' + (it.rarity || 'common') + ' • ' + entry.slot + (isLocked ? ' • 🔒' : '') + ')</span>' +
              '</div>' +
              '<div class="text-[10px] font-mono text-[#94a3b8] truncate">' + statSummary + (entry.power > 0 ? (' • <span class="text-[#60a5fa]">PWR ' + entry.power + '</span>') : '') + '</div>' +
            '</div>' +
          '</div>' +
          '<div class="flex items-center gap-1 shrink-0">' +
            lockBtnHtml +
            '<button type="button" data-action="merchant-inspect" data-mode="sell" data-ref-id="' + entry.uid + '" onclick="window.WargameApp.handleMerchantInspect(\'sell\', \'' + entry.uid + '\')" class="px-2 py-1 rounded font-mono text-[10px] bg-[#1a2232] hover:bg-[#283347] text-[#38bdf8] border border-[#334155] cursor-pointer" title="Inspect & Compare">🔍</button>' +
            '<button type="button" data-action="market-sell-equipment" data-item-uid="' + entry.uid + '" onclick="window.WargameApp.handleMarketLiquidateItem(\'' + entry.uid + '\')" ' + (isLocked ? 'disabled' : '') + ' class="px-2 py-1 rounded font-mono text-[10px] font-bold whitespace-nowrap ' + (isLocked ? 'bg-[#1a2232] text-[#64748b] cursor-not-allowed' : 'bg-[#34d399]/20 hover:bg-[#34d399] hover:text-[#080b11] text-[#34d399] border border-[#34d399]/40 cursor-pointer') + '">' + (isLocked ? '🔒 Locked' : ('💰 Sell +' + entry.payout + 'g')) + '</button>' +
          '</div>' +
        '</div>';
      }).join('');
    }
  }

  return '<div data-market-interior="1" data-merchant-id="' + merchantConfig.id + '" class="p-3 rounded-lg bg-[#080b11]/95 border border-[#fbbf24]/50 space-y-2">' +
    '<div class="flex items-center justify-between gap-2 text-xs font-mono">' +
      '<span class="text-[#fbbf24] font-bold truncate">⚖️ ' + merchantConfig.name + ' — ' + city.name + ' (Lv ' + lvl + ')</span>' +
      '<span class="text-[#34d399] whitespace-nowrap shrink-0">Gold: <strong>' + localGold + 'g</strong> • Appraisal: +' + displayBonusPct + '%</span>' +
    '</div>' +
    inventoryBarHtml +
    mktFbHtml +
    modeTabsHtml +
    '<div data-merchant-list="1" class="space-y-1.5 max-h-[260px] overflow-y-auto pr-1">' + listHtml + '</div>' +
  '</div>';
}
