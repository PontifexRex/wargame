// Reusable Merchant Configuration & Presentation Helpers (MCF-02A.2)
// Separates canonical item definitions (src/data/items.js: SHOP_ITEMS) from merchant-specific
// configuration: facility binding, offered/accepted items & categories, progression/availability
// requirements, pricing modifiers, and inventory targeting policies.

import {
  SHOP_ITEMS,
  computeItemPowerScore,
  isConsumablePackItem,
  resolveConsumableDefinition
} from '../../data/items.js';
import { MARKET_RARITY_BASE_VALUES } from './buildings.js';

export const MERCHANT_ITEM_CATEGORIES = {
  WEAPON: 'weapon',
  ARMOR: 'armor',
  ACCESSORY: 'accessory',
  PICKAXE: 'pickaxe',
  CONSUMABLE: 'consumable',
  OTHER: 'other'
};

export const MERCHANT_FILTER_GROUPS = [
  { id: 'all',        label: 'All' },
  { id: 'weapon',     label: 'Weapons & Tools' },
  { id: 'armor',      label: 'Armor' },
  { id: 'accessory',  label: 'Accessories' },
  { id: 'consumable', label: 'Consumables' }
];

export const MERCHANT_SORT_OPTIONS = [
  { id: 'type',   label: 'Type' },
  { id: 'rarity', label: 'Rarity' },
  { id: 'value',  label: 'Value' },
  { id: 'power',  label: 'Power' }
];

export const DEFAULT_HERO_BAG_CAPACITY = 24;

const SLOT_ORDER_WEIGHTS = {
  weapon: 1,
  pickaxe: 2,
  armor: 3,
  helm: 4,
  boots: 5,
  accessory: 6,
  consumable: 7
};

const RARITY_ORDER_WEIGHTS = {
  relic: 5,
  epic: 4,
  rare: 3,
  uncommon: 2,
  common: 1
};

export const COMPARISON_STAT_KEYS = [
  { k: 'atk',        label: 'Attack' },
  { k: 'magicPower', label: 'Magic Power' },
  { k: 'def',        label: 'Defense' },
  { k: 'str',        label: 'Strength' },
  { k: 'dex',        label: 'Dexterity' },
  { k: 'int',        label: 'Intelligence' },
  { k: 'vit',        label: 'Vitality' },
  { k: 'spi',        label: 'Spirit' },
  { k: 'crit',       label: 'Crit Chance %' },
  { k: 'dodge',      label: 'Dodge %' },
  { k: 'ward',       label: 'Astral Ward' },
  { k: 'leech',      label: 'Leech' },
  { k: 'thorns',     label: 'Thorns' },
  { k: 'maxHp',      label: 'Max HP' },
  { k: 'maxMp',      label: 'Max MP' },
  { k: 'maxDur',     label: 'Base Durability' }
];

// Canonical Merchant Registry — interim Market retains its current equipment catalog and pricing.
export const MERCHANT_CONFIGS = {
  market_equipment_merchant: {
    id: 'market_equipment_merchant',
    name: 'Equipment Market',
    facilityId: 'market_post',
    currencyResource: 'gold',
    offers: {
      itemIds: null,
      categories: ['weapon', 'armor', 'accessory', 'pickaxe']
    },
    accepts: {
      itemIds: null,
      categories: ['weapon', 'armor', 'accessory', 'pickaxe'],
      allowLocked: false
    },
    availability: {
      minFacilityLevel: 1,
      itemLevelOffset: 1
    },
    pricing: {
      buyPriceMultiplier: 1.0,
      sellBonusPerFacilityLevel: 0.05,
      benefitModifierKey: 'relic_gold_mult',
      purchaseResaleCapRatio: 0.6
    },
    inventoryPolicy: {
      defaultSource: 'hero',
      allowedSources: ['hero', 'vault'],
      requireHeroPresence: true
    }
  }
};

export function getMerchantConfig(merchantIdOrConfig, customRegistry) {
  if (merchantIdOrConfig && typeof merchantIdOrConfig === 'object' && merchantIdOrConfig.id) {
    return merchantIdOrConfig;
  }
  const key = typeof merchantIdOrConfig === 'string' && merchantIdOrConfig.trim()
    ? merchantIdOrConfig.trim()
    : 'market_equipment_merchant';
  if (customRegistry && customRegistry[key]) {
    return customRegistry[key];
  }
  return MERCHANT_CONFIGS[key] || null;
}

export function getMerchantForFacility(facilityId, customRegistry) {
  if (!facilityId) return null;
  if (customRegistry) {
    const cKeys = Object.keys(customRegistry);
    for (let i = 0; i < cKeys.length; i++) {
      const mc = customRegistry[cKeys[i]];
      if (mc && mc.facilityId === facilityId) return mc;
    }
  }
  const keys = Object.keys(MERCHANT_CONFIGS);
  for (let i = 0; i < keys.length; i++) {
    const mc = MERCHANT_CONFIGS[keys[i]];
    if (mc && mc.facilityId === facilityId) return mc;
  }
  return null;
}

export function classifyMerchantItemCategory(item) {
  if (!item || typeof item !== 'object') return MERCHANT_ITEM_CATEGORIES.OTHER;
  if (item.type === 'consumable' || item.itemType === 'consumable' || isConsumablePackItem(item)) {
    return MERCHANT_ITEM_CATEGORIES.CONSUMABLE;
  }
  const slot = String(item.slot || '').toLowerCase();
  if (slot === 'weapon') return MERCHANT_ITEM_CATEGORIES.WEAPON;
  if (slot === 'pickaxe') return MERCHANT_ITEM_CATEGORIES.PICKAXE;
  if (slot === 'armor' || slot === 'helm' || slot === 'boots') return MERCHANT_ITEM_CATEGORIES.ARMOR;
  if (slot === 'accessory') return MERCHANT_ITEM_CATEGORIES.ACCESSORY;
  return MERCHANT_ITEM_CATEGORIES.OTHER;
}

export function matchesMerchantCategoryFilter(item, filterKey) {
  const f = filterKey || 'all';
  if (f === 'all') return true;
  const cat = classifyMerchantItemCategory(item);
  if (f === 'weapon') return cat === 'weapon' || cat === 'pickaxe';
  if (f === 'armor') return cat === 'armor';
  if (f === 'accessory') return cat === 'accessory';
  if (f === 'consumable') return cat === 'consumable';
  return cat === f;
}

export function isItemOfferedByMerchant(merchantConfig, shopItem) {
  if (!merchantConfig || !shopItem) return false;
  const offers = merchantConfig.offers || {};
  if (Array.isArray(offers.itemIds)) {
    if (offers.itemIds.length === 0 || offers.itemIds.indexOf(shopItem.id) === -1) return false;
  }
  if (Array.isArray(offers.categories)) {
    if (offers.categories.length === 0) return false;
    const cat = classifyMerchantItemCategory(shopItem);
    if (offers.categories.indexOf(cat) === -1) return false;
  }
  return true;
}

export function isItemAcceptedByMerchant(merchantConfig, item) {
  if (!merchantConfig || !item) return false;
  const accepts = merchantConfig.accepts || {};
  if (accepts.allowLocked !== true && item.locked === true) {
    return false;
  }
  if (Array.isArray(accepts.itemIds)) {
    if (accepts.itemIds.length === 0) return false;
    const itemId = item.catalogId || item.id || item.definitionId || item.sourceShopId || null;
    if (!itemId || accepts.itemIds.indexOf(itemId) === -1) return false;
  }
  if (Array.isArray(accepts.categories)) {
    if (accepts.categories.length === 0) return false;
    const cat = classifyMerchantItemCategory(item);
    if (accepts.categories.indexOf(cat) === -1) return false;
  }
  return true;
}

export function getMerchantItemUnlockLevel(merchantConfig, shopItem) {
  const avail = (merchantConfig && merchantConfig.availability) || {};
  if (typeof avail.itemLevelGate === 'function') {
    return Math.max(1, Number(avail.itemLevelGate(shopItem)) || 1);
  }
  const offset = typeof avail.itemLevelOffset === 'number' ? avail.itemLevelOffset : 1;
  const baseReq = (shopItem && typeof shopItem.reqQM === 'number') ? shopItem.reqQM : 0;
  return Math.max(1, baseReq + offset);
}

export function computeMerchantBuyPrice(merchantConfig, shopItem) {
  if (!shopItem || typeof shopItem.cost !== 'number') return 0;
  const pricing = (merchantConfig && merchantConfig.pricing) || {};
  const mult = (typeof pricing.buyPriceMultiplier === 'number' && pricing.buyPriceMultiplier > 0)
    ? pricing.buyPriceMultiplier
    : 1.0;
  return Math.max(1, Math.round(shopItem.cost * mult));
}

export function computeMerchantSellPrice(merchantConfig, item, ctx) {
  if (!item || typeof item !== 'object') return 0;
  const pricing = (merchantConfig && merchantConfig.pricing) || {};
  const facilityLevel = (ctx && typeof ctx.facilityLevel === 'number') ? ctx.facilityLevel : 1;
  const bonusPerLvl = typeof pricing.sellBonusPerFacilityLevel === 'number' ? pricing.sellBonusPerFacilityLevel : 0.05;
  const baseMult = 1 + (Math.max(0, facilityLevel - 1) * bonusPerLvl);
  const appraisalMult = (ctx && typeof ctx.appraisalMult === 'number' && ctx.appraisalMult > 0)
    ? ctx.appraisalMult
    : baseMult;
  const sellPriceMultiplier = (typeof pricing.sellPriceMultiplier === 'number' && pricing.sellPriceMultiplier > 0)
    ? pricing.sellPriceMultiplier
    : 1.0;

  const cat = classifyMerchantItemCategory(item);
  let rawBase = 0;
  if (cat === MERCHANT_ITEM_CATEGORIES.CONSUMABLE) {
    const def = resolveConsumableDefinition(item.definitionId || item.id || item.consumableKey);
    rawBase = (typeof item.val === 'number' && item.val > 0) ? item.val : ((def && def.val) || 10);
  } else {
    const baseVal = MARKET_RARITY_BASE_VALUES[item.rarity || 'common'] || 25;
    const temperBonus = (item.temperRank || 0) * 20;
    const gemBonus = Array.isArray(item.sockets)
      ? item.sockets.length * 30
      : (Array.isArray(item.gems) ? item.gems.length * 30 : 0);
    rawBase = baseVal + temperBonus + gemBonus;
  }

  let payout = Math.max(1, Math.round(rawBase * appraisalMult * sellPriceMultiplier));
  const capRatio = (typeof pricing.purchaseResaleCapRatio === 'number' && pricing.purchaseResaleCapRatio > 0)
    ? pricing.purchaseResaleCapRatio
    : 0.6;
  if (typeof item.purchasePrice === 'number' && isFinite(item.purchasePrice) && item.purchasePrice > 0) {
    payout = Math.min(payout, Math.max(1, Math.floor(item.purchasePrice * capRatio)));
  }
  return payout;
}

export function getMerchantOfferCatalog(merchantConfig, ctx) {
  if (!merchantConfig) return [];
  const facilityLevel = (ctx && typeof ctx.facilityLevel === 'number') ? ctx.facilityLevel : 0;
  const out = [];
  for (let i = 0; i < SHOP_ITEMS.length; i++) {
    const s = SHOP_ITEMS[i];
    if (!isItemOfferedByMerchant(merchantConfig, s)) continue;
    const reqLevel = getMerchantItemUnlockLevel(merchantConfig, s);
    const price = computeMerchantBuyPrice(merchantConfig, s);
    out.push({
      shopItem: s,
      id: s.id,
      name: s.name,
      category: classifyMerchantItemCategory(s),
      rarity: s.rarity || 'common',
      slot: s.slot || (s.type === 'consumable' ? 'consumable' : 'other'),
      reqLevel: reqLevel,
      unlocked: facilityLevel >= reqLevel,
      price: price,
      power: s.type === 'gear' ? computeItemPowerScore(s) : 0
    });
  }
  return out;
}

export function sortMerchantEntries(entries, sortBy) {
  const mode = sortBy || 'type';
  const copy = Array.isArray(entries) ? entries.slice() : [];
  copy.sort(function(a, b) {
    const itemA = a.item || a.shopItem || a;
    const itemB = b.item || b.shopItem || b;
    const slotA = itemA.slot || (itemA.type === 'consumable' ? 'consumable' : 'other');
    const slotB = itemB.slot || (itemB.type === 'consumable' ? 'consumable' : 'other');
    const pwrA = typeof a.power === 'number' ? a.power : computeItemPowerScore(itemA);
    const pwrB = typeof b.power === 'number' ? b.power : computeItemPowerScore(itemB);
    const valA = typeof a.price === 'number' ? a.price : (typeof a.payout === 'number' ? a.payout : (itemA.cost || itemA.value || 0));
    const valB = typeof b.price === 'number' ? b.price : (typeof b.payout === 'number' ? b.payout : (itemB.cost || itemB.value || 0));

    if (mode === 'type') {
      const swA = SLOT_ORDER_WEIGHTS[slotA] || 99;
      const swB = SLOT_ORDER_WEIGHTS[slotB] || 99;
      if (swA !== swB) return swA - swB;
      if (pwrB !== pwrA) return pwrB - pwrA;
      return valA - valB;
    }
    if (mode === 'rarity') {
      const rwA = RARITY_ORDER_WEIGHTS[itemA.rarity || 'common'] || 0;
      const rwB = RARITY_ORDER_WEIGHTS[itemB.rarity || 'common'] || 0;
      if (rwB !== rwA) return rwB - rwA;
      if (valB !== valA) return valB - valA;
      return String(itemA.name || '').localeCompare(String(itemB.name || ''));
    }
    if (mode === 'value') {
      if (valB !== valA) return valB - valA;
      return pwrB - pwrA;
    }
    if (mode === 'power') {
      if (pwrB !== pwrA) return pwrB - pwrA;
      return valB - valA;
    }
    return String(itemA.name || '').localeCompare(String(itemB.name || ''));
  });
  return copy;
}

export function formatItemConciseStats(item) {
  if (!item || typeof item !== 'object') return '';
  if (classifyMerchantItemCategory(item) === MERCHANT_ITEM_CATEGORIES.CONSUMABLE) {
    return item.desc || 'Consumable supply';
  }
  const parts = [];
  if (item.atk) parts.push('+' + item.atk + ' ATK');
  if (item.magicPower) parts.push('+' + item.magicPower + ' MAG');
  if (item.def) parts.push('+' + item.def + ' DEF');
  if (item.str) parts.push('+' + item.str + ' STR');
  if (item.dex) parts.push('+' + item.dex + ' DEX');
  if (item.int) parts.push('+' + item.int + ' INT');
  if (item.vit) parts.push('+' + item.vit + ' VIT');
  if (item.spi) parts.push('+' + item.spi + ' SPI');
  if (item.crit) parts.push('+' + item.crit + '% Crit');
  if (item.dodge) parts.push('+' + item.dodge + '% Dodge');
  if (item.maxHp) parts.push('+' + item.maxHp + ' HP');
  if (item.maxMp) parts.push('+' + item.maxMp + ' MP');
  if (item.ward) parts.push('+' + item.ward + ' Ward');
  if (item.leech) parts.push('+' + item.leech + ' Leech');
  if (item.thorns) parts.push('+' + item.thorns + ' Thorns');
  if (item.maxDur) parts.push(item.maxDur + ' Dur');
  return parts.length > 0 ? parts.join(' • ') : (item.desc || 'Standard equipment');
}

export function buildItemComparisonRows(item, equippedItem) {
  if (!item || typeof item !== 'object') return [];
  const rows = [];
  for (let i = 0; i < COMPARISON_STAT_KEYS.length; i++) {
    const entry = COMPARISON_STAT_KEYS[i];
    const newVal = Number(item[entry.k] || 0);
    const oldVal = equippedItem ? Number(equippedItem[entry.k] || 0) : 0;
    if (newVal > 0 || oldVal > 0) {
      rows.push({
        key: entry.k,
        label: entry.label,
        newVal: newVal,
        oldVal: oldVal,
        diff: newVal - oldVal
      });
    }
  }
  return rows;
}

export function formatSocketPipsHtml(item) {
  if (!item || !(item.maxSockets > 0)) return '';
  const sockets = Array.isArray(item.sockets) ? item.sockets : [];
  let html = '';
  for (let i = 0; i < item.maxSockets; i++) {
    if (sockets[i]) {
      html += '<span class="text-[#38bdf8] text-[10px]" title="Socketed Gem">◆</span>';
    } else {
      html += '<span class="text-[#64748b] text-[10px]" title="Empty Socket">◇</span>';
    }
  }
  return ' <span class="inline-flex items-center gap-0.5 ml-1">' + html + '</span>';
}
