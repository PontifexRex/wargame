// Authoritative Hero Recruitment, Roster, Party Assignment & Safe Dismissal Service (AT-F04.5A)
// Preserves exact shared rules from src/wargame/data/heroRecruitment.js, src/data/classes.js,
// src/core/heroStats.js, src/wargame/data/buildings.js, and src/engine/consumables.js.
// Enforces D-01 (one physical location per hero, no duplicate party members, no orphaned Vanguard)
// and atomic safe dismissal (explicit owned city, physical presence, vault capacity check, zero disappearance).

import crypto from 'node:crypto';
import {
  COMMAND_TYPES,
  STREAM_TOPICS,
  BASE_HERO_RECRUIT_DURATION_MS,
  BASE_MAX_HERO_ROSTER,
  CITY_STORAGE_BASE_CAPACITY
} from '../../src/wargame/constants.js';
import { COMMAND_ERROR_CODES } from '../../src/core/commandContract.js';
import { CLASSES, normalizeHeroClassId, isHeroDungeonEligible } from '../../src/data/classes.js';
import { UNIT_ARCHETYPES } from '../../src/wargame/data/terrain.js';
import {
  getRecruitableHeroEntry,
  evaluateHeroRecruitmentEligibility
} from '../../src/wargame/data/heroRecruitment.js';
import { computeMaxPartySize } from '../../src/wargame/data/buildings.js';
import { computeCityStorageSlotCapacity } from '../../src/wargame/engine/state.js';
import { computeHeroDerivedStats, createDefaultBonusStats } from '../../src/core/heroStats.js';
import { normalizeActorAbilityState } from '../../src/core/abilityEngine.js';
import {
  normalizeEquipmentItem,
  getHeroConsumableCount,
  consumeHeroConsumable
} from '../../src/data/items.js';
import { isExpansionRecruitmentJob } from '../../src/wargame/engine/expansionRules.js';
import { creditCityResourcesAccounted } from '../../src/wargame/engine/economicRules.js';
import {
  ensureCampaignWorldInitialized,
  ensurePlayerWorldInitialized,
  refreshPlayerVisibilityInTx
} from './worldService.js';

export const HERO_RECRUIT_JOB_TYPE = 'HERO_RECRUIT_COMPLETE';

export const HERO_LIFECYCLE_COMMANDS = new Set([
  COMMAND_TYPES.RECRUIT_HERO,
  COMMAND_TYPES.DISMISS_HERO,
  COMMAND_TYPES.SET_OVERALL_LEADER,
  COMMAND_TYPES.ASSIGN_HERO_TO_PARTY
]);

function _clone(val) {
  return val === undefined ? undefined : JSON.parse(JSON.stringify(val));
}

function _sanitizeName(raw, fallback) {
  const cleaned = String(raw || '').replace(/[<>"'&`]/g, '').replace(/\s+/g, ' ').trim().slice(0, 48);
  return cleaned || fallback;
}

async function _appendPlayerEvent(client, { campaignId, playerId, nextEventSeqRef, topic, simTimeMs, payload }) {
  const seq = nextEventSeqRef.value;
  nextEventSeqRef.value += 1;
  await client.query(
    `INSERT INTO player_events (campaign_id, recipient_player_id, event_seq, topic, sim_time_ms, payload)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [campaignId, playerId, seq, topic, Math.floor(Number(simTimeMs || 0)), JSON.stringify(payload || {})]
  );
  return { eventSeq: seq, topic, simTimeMs: Math.floor(Number(simTimeMs || 0)), payload: payload || {} };
}

// ---------------------------------------------------------------------------
// 1. Lossless DB <-> Domain Hydration Helpers
// ---------------------------------------------------------------------------
export function hydrateHeroRow(row) {
  if (!row) return null;
  const hd = _clone(row.hero_data || {});
  const hero = Object.assign({}, hd, {
    id: row.hero_id,
    ownerPlayerId: row.owner_player_id,
    ownerId: row.owner_player_id,
    homeCityId: row.home_city_id || hd.homeCityId || null,
    stationedCityId: row.home_city_id || hd.stationedCityId || null,
    partyId: row.party_id || null,
    classId: row.class_id,
    name: row.name,
    level: Number(row.level || 1),
    xp: Number(row.xp || 0),
    bagCapacity: Number(row.bag_capacity || 16)
  });
  if (!hero.equipment || typeof hero.equipment !== 'object') {
    hero.equipment = { weapon: null, armor: null, helm: null, boots: null, accessory: null, pickaxe: null };
  }
  if (!Array.isArray(hero.bagGear)) hero.bagGear = [];
  if (!Array.isArray(hero.carriedPack)) hero.carriedPack = [];
  hero._consumablesMigrated = true;
  normalizeActorAbilityState(hero);
  const derived = computeHeroDerivedStats(hero);
  if (derived) {
    hero.stats = Object.assign({}, hero.stats || {}, derived);
  }
  return hero;
}

export function dehydrateHeroObj(hero) {
  const copy = _clone(hero || {});
  const heroId = copy.id;
  const ownerPlayerId = copy.ownerPlayerId || copy.ownerId || null;
  const homeCityId = copy.homeCityId || copy.stationedCityId || null;
  const partyId = copy.partyId || null;
  const classId = copy.classId || 'adventurer';
  const name = copy.name || 'Hero';
  const level = Math.max(1, Math.floor(Number(copy.level || 1)));
  const xp = Math.max(0, Math.floor(Number(copy.xp || 0)));
  const bagCapacity = Math.max(1, Math.floor(Number(copy.bagCapacity || 16)));
  return {
    hero_id: heroId,
    owner_player_id: ownerPlayerId,
    home_city_id: homeCityId,
    party_id: partyId,
    class_id: classId,
    name,
    level,
    xp,
    bag_capacity: bagCapacity,
    hero_data: copy
  };
}

export function hydratePartyRow(row) {
  if (!row) return null;
  const members = Array.isArray(row.member_hero_ids) ? row.member_hero_ids.slice() : [];
  return {
    id: row.party_id,
    unitId: row.party_id,
    ownerPlayerId: row.owner_player_id,
    leaderHeroId: row.leader_hero_id,
    memberIds: members,
    memberHeroIds: members.slice(),
    cityId: row.city_id || null
  };
}

export function getCityVaultFromRow(cityRow) {
  const authoritativeCap = computeCityStorageSlotCapacity({
    plots: (cityRow && Array.isArray(cityRow.plots)) ? cityRow.plots : []
  });
  const raw = (cityRow && cityRow.vault_storage) || (cityRow && cityRow.storage_meta && cityRow.storage_meta.storage) || null;
  if (raw && typeof raw === 'object' && Array.isArray(raw.items)) {
    const out = _clone(raw);
    out.capacity = authoritativeCap;
    return out;
  }
  return {
    id: 'city_storage_' + cityRow.city_id,
    name: (cityRow.name || cityRow.city_id) + ' Vault Storage',
    capacity: authoritativeCap,
    items: []
  };
}

export function getCityProvisionsFromRow(cityRow) {
  const raw = (cityRow && cityRow.provisions) || (cityRow && cityRow.storage_meta && cityRow.storage_meta.provisions) || null;
  return {
    potions: Math.max(0, Math.floor(Number((raw && raw.potions) || 0))),
    recalls: Math.max(0, Math.floor(Number((raw && raw.recalls) || 0)))
  };
}

export function getCityGemsFromRow(cityRow) {
  const raw = (cityRow && cityRow.gems) || (cityRow && cityRow.storage_meta && cityRow.storage_meta.gems) || null;
  return Object.assign(
    { ruby: 0, emerald: 0, sapphire: 0, topaz: 0, void_diamond: 0 },
    raw && typeof raw === 'object' ? _clone(raw) : {}
  );
}

// ---------------------------------------------------------------------------
// 2. Shared Queue Integration: Activate, Complete & Cancel Hero Recruitment
// ---------------------------------------------------------------------------
export async function activateNextHeroRecruitHeadInTx(client, {
  campaignId,
  playerId,
  cityRow,
  simTimeMs,
  nextJobSeqRef
}) {
  const queue = Array.isArray(cityRow.recruitment_queue) ? cityRow.recruitment_queue : [];
  if (queue.length === 0) return { activated: false, events: [] };
  const front = queue[0];
  if (!front || isExpansionRecruitmentJob(front)) return { activated: false, events: [] };
  if (front.status === 'training' && front.jobId) return { activated: false, events: [] };

  const dur = Math.max(1000, Math.floor(Number(front.durationMs || BASE_HERO_RECRUIT_DURATION_MS || 12000)));
  const startMs = Math.floor(Number(simTimeMs || 0));
  const dueMs = startMs + dur;
  const jobId = 'hero_rec_' + cityRow.city_id + '_' + crypto.randomBytes(6).toString('hex');
  const seq = nextJobSeqRef.value;
  nextJobSeqRef.value += 1;

  front.status = 'training';
  front.jobId = jobId;
  front.startSimTimeMs = startMs;
  front.dueSimTimeMs = dueMs;

  await client.query(
    `INSERT INTO scheduled_jobs (
       job_id, campaign_id, owner_player_id, city_id, job_type, queue_item_id, due_sim_time_ms, seq, status, payload
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', $9::jsonb)`,
    [
      jobId,
      campaignId,
      playerId,
      cityRow.city_id,
      HERO_RECRUIT_JOB_TYPE,
      front.queueItemId,
      dueMs,
      seq,
      JSON.stringify({
        cityId: cityRow.city_id,
        queueItemId: front.queueItemId,
        classId: front.classId,
        heroName: front.heroName,
        startSimTimeMs: startMs
      })
    ]
  );

  await client.query(
    `UPDATE cities SET recruitment_queue = $3::jsonb, version = version + 1 WHERE campaign_id = $1 AND city_id = $2`,
    [campaignId, cityRow.city_id, JSON.stringify(queue)]
  );

  return { activated: true, events: [] };
}

export async function completeHeroRecruitmentJobInTx(client, {
  campaignRow,
  playerRow,
  cityRows,
  worldRow,
  job,
  nextEventSeqRef,
  nextJobSeqRef
}) {
  const campaignId = campaignRow.campaign_id;
  const playerId = playerRow.player_id;
  const dueMs = Math.floor(Number(job.due_sim_time_ms || 0));
  const p = job.payload || {};
  const cityRow = (cityRows || []).find((c) => c && c.city_id === (p.cityId || job.city_id));
  if (!cityRow) return { ok: false, events: [] };

  const queue = Array.isArray(cityRow.recruitment_queue) ? cityRow.recruitment_queue : [];
  const idx = queue.findIndex((q) => q && (q.queueItemId === p.queueItemId || q.jobId === job.job_id));
  if (idx === -1) return { ok: false, events: [] };
  const item = queue[idx];
  if (isExpansionRecruitmentJob(item)) return { ok: false, events: [] };
  if (item.jobId && item.jobId !== job.job_id) return { ok: false, events: [] };

  const normClassId = normalizeHeroClassId(item.classId || p.classId || 'adventurer') || 'adventurer';
  const cls = CLASSES[normClassId] || CLASSES.adventurer;
  const recEntry = getRecruitableHeroEntry(normClassId);

  const unitSeq = Number(playerRow.next_unit_seq || 1);
  playerRow.next_unit_seq = unitSeq + 1;
  const heroId = 'hero_' + playerId + '_' + unitSeq + '_' + crypto.randomBytes(4).toString('hex');
  const partyUnitId = 'unit_party_' + playerId + '_' + unitSeq + '_' + crypto.randomBytes(4).toString('hex');
  const heroName = _sanitizeName(item.heroName || p.heroName || (cls.name + ' #' + unitSeq), cls.name + ' #' + unitSeq);

  // Build starter equipment with collision-free UIDs & isSecured: true
  const starterEq = { weapon: null, armor: null, helm: null, boots: null, accessory: null, pickaxe: null };
  const rawStarter = (cls && cls.starterGear) || {};
  for (const slot of Object.keys(starterEq)) {
    if (rawStarter[slot]) {
      const cloned = _clone(rawStarter[slot]);
      cloned.uid = 'eq_' + heroId + '_' + slot + '_' + crypto.randomBytes(3).toString('hex');
      cloned.isSecured = true;
      starterEq[slot] = normalizeEquipmentItem(cloned);
    }
  }

  const bagRing = normalizeEquipmentItem({
    uid: 'bag_ring_' + heroId + '_' + crypto.randomBytes(3).toString('hex'),
    slot: 'accessory',
    name: 'Aethelgard Signet',
    rarity: 'uncommon',
    atk: 3,
    def: 2,
    value: 45,
    isSecured: true
  });

  const baseAttrs = (recEntry && recEntry.baseAttributes)
    ? _clone(recEntry.baseAttributes)
    : _clone(cls.baseStats || { str: 10, dex: 10, int: 10, vit: 10, spi: 10 });

  const heroObj = {
    id: heroId,
    ownerPlayerId: playerId,
    ownerId: playerId,
    homeCityId: cityRow.city_id,
    stationedCityId: cityRow.city_id,
    partyId: partyUnitId,
    classId: cls.id,
    className: cls.name,
    name: heroName,
    title: cls.title || cls.name,
    color: cls.color || '#60a5fa',
    icon: (recEntry && recEntry.icon) || '⚔️',
    level: 1,
    xp: 0,
    bagCapacity: 16,
    baseStats: baseAttrs,
    bonusStats: createDefaultBonusStats(),
    talentsAllocated: {},
    statuses: [],
    equipment: starterEq,
    cosmetics: { cloak: null, aura: null, banner_crest: null, weapon_glow: null },
    bagGear: [bagRing],
    carriedPack: [],
    _consumablesMigrated: true,
    recruitedAtSimMs: dueMs
  };
  normalizeActorAbilityState(heroObj);
  const derived = computeHeroDerivedStats(heroObj);
  heroObj.stats = Object.assign({}, baseAttrs, derived || { maxHp: 100, maxMp: 40, atk: 12, def: 8, magicPower: 12 });
  heroObj.stats.hp = heroObj.stats.maxHp || 100;
  heroObj.stats.mp = heroObj.stats.maxMp || 40;

  const partyArch = UNIT_ARCHETYPES.hero_party || { visionRadius: 5, maxHp: 100 };
  const visionRadius = cls.id === 'ranger' ? 7 : (partyArch.visionRadius || 5);
  const partyMaxHp = Math.max(1, Math.floor(Number(heroObj.stats.maxHp || partyArch.maxHp || 100)));

  // 1. Insert player_heroes
  await client.query(
    `INSERT INTO player_heroes (
       campaign_id, hero_id, owner_player_id, home_city_id, party_id, class_id, name, level, xp, bag_capacity, hero_data
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, 1, 0, 16, $8::jsonb)`,
    [campaignId, heroId, playerId, cityRow.city_id, partyUnitId, cls.id, heroName, JSON.stringify(heroObj)]
  );

  // 2. Insert Vanguard world_units row at city gates
  await client.query(
    `INSERT INTO world_units (
       campaign_id, unit_id, owner_player_id, origin_city_id, unit_type, is_expansion_unit,
       name, short_name, x, y, hp, max_hp, vision_radius, speed_multiplier,
       status, alive, leader_hero_id, hero_class_id, cargo, skirmish_stranded
     ) VALUES (
       $1, $2, $3, $4, 'hero_party', FALSE,
       $5, $6, $7, $8, $9, $9, $10, 1.0,
       'idle', TRUE, $11, $12, NULL, FALSE
     )`,
    [
      campaignId,
      partyUnitId,
      playerId,
      cityRow.city_id,
      heroName + "'s Vanguard",
      heroName,
      Number(cityRow.x),
      Number(cityRow.y),
      partyMaxHp,
      visionRadius,
      heroId,
      cls.id
    ]
  );

  // 3. Insert player_parties row
  await client.query(
    `INSERT INTO player_parties (
       campaign_id, party_id, owner_player_id, leader_hero_id, member_hero_ids, city_id
     ) VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
    [campaignId, partyUnitId, playerId, heroId, JSON.stringify([heroId]), cityRow.city_id]
  );

  // 4. Update roster_meta & player_stats
  const rosterMeta = Object.assign({ maxHeroes: BASE_MAX_HERO_ROSTER || 3, overallLeaderHeroId: null }, playerRow.roster_meta || {});
  if (!rosterMeta.overallLeaderHeroId) {
    rosterMeta.overallLeaderHeroId = heroId;
  }
  playerRow.roster_meta = rosterMeta;

  const pStats = Object.assign({ skirmishesWon: 0, expeditionsBanked: 0, troopsTrained: 0, heroesRecruited: 0, totalUnitSteps: 0 }, playerRow.player_stats || {});
  pStats.heroesRecruited = Number(pStats.heroesRecruited || 0) + 1;
  playerRow.player_stats = pStats;

  await client.query(
    `UPDATE campaign_players
     SET next_unit_seq = $3, roster_meta = $4::jsonb, player_stats = $5::jsonb, version = version + 1
     WHERE campaign_id = $1 AND player_id = $2`,
    [campaignId, playerId, playerRow.next_unit_seq, JSON.stringify(rosterMeta), JSON.stringify(pStats)]
  );

  // 5. Remove completed queue item from city.recruitment_queue
  queue.splice(idx, 1);
  cityRow.recruitment_queue = queue;
  await client.query(
    `UPDATE cities SET recruitment_queue = $3::jsonb, version = version + 1 WHERE campaign_id = $1 AND city_id = $2`,
    [campaignId, cityRow.city_id, JSON.stringify(queue)]
  );

  // 6. Refresh player visibility with the new Vanguard unit
  if (worldRow) {
    const unitsRes = await client.query(
      'SELECT * FROM world_units WHERE campaign_id = $1 AND owner_player_id = $2 AND alive = TRUE ORDER BY unit_id ASC',
      [campaignId, playerId]
    );
    await refreshPlayerVisibilityInTx(client, {
      campaignRow,
      playerId,
      worldRow,
      ownedCities: cityRows,
      ownedUnits: unitsRes.rows,
      simTimeMs: dueMs
    });
  }

  const events = [
    await _appendPlayerEvent(client, {
      campaignId,
      playerId,
      nextEventSeqRef,
      topic: STREAM_TOPICS.HERO_RECRUITED,
      simTimeMs: dueMs,
      payload: {
        heroId,
        heroName,
        classId: cls.id,
        partyUnitId,
        cityId: cityRow.city_id
      }
    }),
    await _appendPlayerEvent(client, {
      campaignId,
      playerId,
      nextEventSeqRef,
      topic: STREAM_TOPICS.PARTY_FORMED,
      simTimeMs: dueMs,
      payload: {
        partyUnitId,
        leaderHeroId: heroId,
        leaderName: heroName,
        x: Number(cityRow.x),
        y: Number(cityRow.y)
      }
    })
  ];

  return { ok: true, cityRow, heroId, partyUnitId, events };
}

export async function cancelHeroRecruitmentItemInTx(client, {
  campaignId,
  playerId,
  cityRow,
  removed,
  simTimeMs,
  nextEventSeqRef
}) {
  const events = [];
  let refundRatio = 1.0;
  if (removed.status === 'training') {
    if (removed.jobId) {
      await client.query(
        `UPDATE scheduled_jobs SET status = 'cancelled' WHERE job_id = $1 AND campaign_id = $2 AND status = 'pending'`,
        [removed.jobId, campaignId]
      );
    }
    const elapsed = Math.max(0, Math.floor(Number(simTimeMs || 0)) - Number(removed.startSimTimeMs || simTimeMs || 0));
    const totalDur = Math.max(1, Number(removed.durationMs || BASE_HERO_RECRUIT_DURATION_MS || 12000));
    refundRatio = Math.max(0, Math.min(1, 1.0 - (elapsed / totalDur)));
  }

  const refGold = Math.floor(Number(removed.costGold || 0) * refundRatio);
  const refFood = Math.floor(Number(removed.costFood || 0) * refundRatio);

  const cityShim = {
    id: cityRow.city_id,
    name: cityRow.name,
    stockpile: _clone(cityRow.stockpile || {}),
    buildings: _clone(cityRow.buildings || {}),
    plots: _clone(cityRow.plots || []),
    accountingLog: _clone(cityRow.accounting_log || [])
  };
  if (refGold > 0 || refFood > 0) {
    creditCityResourcesAccounted(cityShim, { gold: refGold, food: refFood }, {
      respectCaps: true,
      reason: 'hero_recruit_cancel_refund',
      jobId: removed.queueItemId,
      simTimeMs: Math.floor(Number(simTimeMs || 0))
    });
    cityRow.stockpile = cityShim.stockpile;
    cityRow.accounting_log = Array.isArray(cityShim.accountingLog) ? cityShim.accountingLog.slice(-50) : [];
  }

  await client.query(
    `UPDATE cities
     SET stockpile = $3::jsonb,
         accounting_log = $4::jsonb,
         recruitment_queue = $5::jsonb,
         version = version + 1
     WHERE campaign_id = $1 AND city_id = $2`,
    [
      campaignId,
      cityRow.city_id,
      JSON.stringify(cityRow.stockpile),
      JSON.stringify(cityRow.accounting_log || []),
      JSON.stringify(cityRow.recruitment_queue || [])
    ]
  );

  events.push(await _appendPlayerEvent(client, {
    campaignId,
    playerId,
    nextEventSeqRef,
    topic: STREAM_TOPICS.HERO_RECRUIT_CANCEL,
    simTimeMs,
    payload: {
      cityId: cityRow.city_id,
      classId: removed.classId,
      heroName: removed.heroName,
      refundGold: refGold,
      refundFood: refFood,
      refundRatio
    }
  }));

  return {
    ok: true,
    refundRatio,
    refundGold: refGold,
    refundFood: refFood,
    events
  };
}

// ---------------------------------------------------------------------------
// 3. Execute Authoritative Hero Lifecycle Commands Inside Locked Transaction
// ---------------------------------------------------------------------------
export async function executeHeroLifecycleCommandInTx(client, {
  campaignRow,
  playerRow,
  cityRows,
  cmdType,
  payload,
  scope,
  simTimeMs
}) {
  const campaignId = campaignRow.campaign_id;
  const playerId = playerRow.player_id;
  const p = payload || {};
  const sc = scope || {};

  const worldRow = await ensureCampaignWorldInitialized(client, campaignRow);

  // Canonical lock order: campaign_players -> campaigns(FOR SHARE) -> cities -> player_heroes -> player_parties -> world_units
  const heroesRes = await client.query(
    `SELECT * FROM player_heroes WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY hero_id ASC FOR UPDATE`,
    [campaignId, playerId]
  );
  const partiesRes = await client.query(
    `SELECT * FROM player_parties WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY party_id ASC FOR UPDATE`,
    [campaignId, playerId]
  );
  const unitsRes = await client.query(
    `SELECT * FROM world_units WHERE campaign_id = $1 AND owner_player_id = $2 AND alive = TRUE ORDER BY unit_id ASC FOR UPDATE`,
    [campaignId, playerId]
  );

  const heroRows = heroesRes.rows;
  const partyRows = partiesRes.rows;
  const unitRows = unitsRes.rows;

  await ensurePlayerWorldInitialized(client, {
    campaignRow,
    playerId,
    worldRow,
    ownedCities: cityRows,
    ownedUnits: unitRows
  });

  const nextEventSeqRef = { value: Number(playerRow.next_event_seq || 1) };
  const nextJobSeqRef = { value: Number(playerRow.next_job_seq || 1) };

  const persistPlayerSeqs = async () => {
    playerRow.next_event_seq = nextEventSeqRef.value;
    playerRow.next_job_seq = nextJobSeqRef.value;
    const uRes = await client.query(
      `UPDATE campaign_players
       SET next_event_seq = $3,
           next_job_seq = $4,
           roster_meta = $5::jsonb,
           player_stats = $6::jsonb,
           version = version + 1
       WHERE campaign_id = $1 AND player_id = $2
       RETURNING version`,
      [
        campaignId,
        playerId,
        nextEventSeqRef.value,
        nextJobSeqRef.value,
        JSON.stringify(playerRow.roster_meta || { maxHeroes: BASE_MAX_HERO_ROSTER || 3, overallLeaderHeroId: null }),
        JSON.stringify(playerRow.player_stats || {})
      ]
    );
    if (uRes.rowCount > 0) playerRow.version = Number(uRes.rows[0].version);
  };

  const reject = (reason, code) => ({ ok: false, code: code || COMMAND_ERROR_CODES.EXECUTION_REJECTED, reason, events: [] });

  // Helper: find authoritative unit for a hero via party membership or leader_hero_id
  const findHeroUnitAndParty = (heroRow) => {
    const party = heroRow.party_id
      ? partyRows.find((pt) => pt.party_id === heroRow.party_id)
      : partyRows.find((pt) => Array.isArray(pt.member_hero_ids) && pt.member_hero_ids.includes(heroRow.hero_id));
    const unit = party
      ? unitRows.find((u) => u.alive && u.unit_id === party.party_id)
      : unitRows.find((u) => u.alive && u.unit_type === 'hero_party' && u.leader_hero_id === heroRow.hero_id);
    return { party: party || null, unit: unit || null };
  };

  // -------------------------------------------------------------------------
  // A. CMD_RECRUIT_HERO (Checks global roster across ALL cities & queues)
  // -------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.RECRUIT_HERO) {
    const targetCityId = (typeof sc.cityId === 'string' && sc.cityId.trim())
      ? sc.cityId.trim()
      : (typeof p.cityId === 'string' ? p.cityId.trim() : '');
    if (!targetCityId) {
      return reject('Explicit cityId is required for CMD_RECRUIT_HERO.', COMMAND_ERROR_CODES.INVALID_SCOPE);
    }
    const cityRow = (cityRows || []).find((c) => c && c.city_id === targetCityId && c.owner_player_id === playerId);
    if (!cityRow) {
      return reject('City not found or not owned by player.', COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH);
    }

    const classId = (typeof p.classId === 'string' && p.classId.trim()) ? p.classId.trim() : 'adventurer';

    // Build cross-city world shim so evaluateHeroRecruitmentEligibility counts ALL pending hero recruits across ALL cities!
    const citiesMap = {};
    for (let i = 0; i < cityRows.length; i++) {
      const cr = cityRows[i];
      citiesMap[cr.city_id] = {
        id: cr.city_id,
        name: cr.name,
        ownerPlayerId: cr.owner_player_id,
        stockpile: _clone(cr.stockpile || {}),
        buildings: _clone(cr.buildings || {}),
        plots: _clone(cr.plots || []),
        recruitmentQueue: _clone(cr.recruitment_queue || []).filter((q) => q && !isExpansionRecruitmentJob(q)),
        maxRecruitQueueSlots: 3
      };
    }
    const rosterMeta = Object.assign({ maxHeroes: BASE_MAX_HERO_ROSTER || 3, overallLeaderHeroId: null }, playerRow.roster_meta || {});
    const worldShim = {
      cities: citiesMap,
      heroes: heroRows.map(hydrateHeroRow),
      roster: rosterMeta
    };
    const elig = evaluateHeroRecruitmentEligibility(citiesMap[cityRow.city_id], worldShim, classId);
    if (!elig.eligible) {
      return reject(elig.reason || 'Hero recruitment requirements are not met.');
    }

    // Also verify cross-city total hero commitments (active heroes + ALL queued/training hero items across ALL owned cities)
    let pendingHeroCountAllCities = 0;
    for (let i = 0; i < cityRows.length; i++) {
      const q = Array.isArray(cityRows[i].recruitment_queue) ? cityRows[i].recruitment_queue : [];
      for (let qi = 0; qi < q.length; qi++) {
        if (q[qi] && !isExpansionRecruitmentJob(q[qi])) pendingHeroCountAllCities += 1;
      }
    }
    const maxHeroes = Number(rosterMeta.maxHeroes || BASE_MAX_HERO_ROSTER || 3);
    if (heroRows.length + pendingHeroCountAllCities >= maxHeroes) {
      return reject(`Hero Roster limit reached (${maxHeroes}/${maxHeroes} including pending recruits across all cities).`);
    }

    const classDef = elig.classDef;
    const stock = _clone(cityRow.stockpile || {});
    if (Number(stock.gold || 0) < classDef.costGold || Number(stock.food || 0) < classDef.costFood) {
      return reject(`Insufficient resources in ${cityRow.name} (need ${classDef.costGold} Gold and ${classDef.costFood} Food).`);
    }
    stock.gold = Number(stock.gold || 0) - classDef.costGold;
    stock.food = Number(stock.food || 0) - classDef.costFood;
    cityRow.stockpile = stock;

    const queue = Array.isArray(cityRow.recruitment_queue) ? _clone(cityRow.recruitment_queue) : [];
    const heroIndex = heroRows.length + pendingHeroCountAllCities + 1;
    const heroName = _sanitizeName(p.heroName || (classDef.name + ' #' + heroIndex), classDef.name + ' #' + heroIndex);
    const recruitDurMs = Math.max(1000, Math.floor(Number(classDef.durationMs || BASE_HERO_RECRUIT_DURATION_MS || 12000)));
    const queueItem = {
      queueItemId: 'rec_' + cityRow.city_id + '_' + crypto.randomBytes(6).toString('hex'),
      cityId: cityRow.city_id,
      classId: classDef.classId,
      className: classDef.name,
      heroName,
      costGold: classDef.costGold,
      costFood: classDef.costFood,
      durationMs: recruitDurMs,
      status: 'queued',
      jobId: null,
      startSimTimeMs: null,
      dueSimTimeMs: null
    };
    queue.push(queueItem);
    cityRow.recruitment_queue = queue;

    await client.query(
      `UPDATE cities
       SET stockpile = $3::jsonb, recruitment_queue = $4::jsonb, version = version + 1
       WHERE campaign_id = $1 AND city_id = $2`,
      [campaignId, cityRow.city_id, JSON.stringify(cityRow.stockpile), JSON.stringify(queue)]
    );

    // Activate immediately if at front of the shared recruitment queue!
    const actRes = await activateNextHeroRecruitHeadInTx(client, {
      campaignId,
      playerId,
      cityRow,
      simTimeMs,
      nextJobSeqRef
    });

    const events = [
      await _appendPlayerEvent(client, {
        campaignId,
        playerId,
        nextEventSeqRef,
        topic: STREAM_TOPICS.HERO_RECRUIT_STARTED,
        simTimeMs,
        payload: {
          cityId: cityRow.city_id,
          queueItemId: queueItem.queueItemId,
          classId: classDef.classId,
          heroName,
          durationMs: recruitDurMs
        }
      })
    ].concat(actRes.events || []);

    await persistPlayerSeqs();
    return {
      ok: true,
      result: {
        cityId: cityRow.city_id,
        queueItem: cityRow.recruitment_queue.find((q) => q.queueItemId === queueItem.queueItemId) || queueItem,
        stockpile: cityRow.stockpile
      },
      events
    };
  }

  // -------------------------------------------------------------------------
  // B. CMD_SET_OVERALL_LEADER
  // -------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.SET_OVERALL_LEADER) {
    const heroId = typeof p.heroId === 'string' ? p.heroId.trim() : '';
    const heroRow = heroRows.find((h) => h.hero_id === heroId);
    if (!heroRow) {
      return reject('Hero not found in your roster.', COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH);
    }
    const rosterMeta = Object.assign({ maxHeroes: BASE_MAX_HERO_ROSTER || 3, overallLeaderHeroId: null }, playerRow.roster_meta || {});
    rosterMeta.overallLeaderHeroId = heroRow.hero_id;
    playerRow.roster_meta = rosterMeta;

    const events = [
      await _appendPlayerEvent(client, {
        campaignId,
        playerId,
        nextEventSeqRef,
        topic: STREAM_TOPICS.LEADER_CHANGED,
        simTimeMs,
        payload: { heroId: heroRow.hero_id, heroName: heroRow.name }
      })
    ];
    await persistPlayerSeqs();
    return { ok: true, result: { overallLeaderHeroId: heroRow.hero_id }, events };
  }

  // -------------------------------------------------------------------------
  // C. CMD_ASSIGN_HERO_TO_PARTY (D-01: One physical location, zero duplicates, retire solo former Vanguard)
  // -------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.ASSIGN_HERO_TO_PARTY) {
    const heroId = typeof p.heroId === 'string' ? p.heroId.trim() : '';
    const targetPartyId = typeof p.partyId === 'string' ? p.partyId.trim() : '';
    const heroRow = heroRows.find((h) => h.hero_id === heroId);
    if (!heroRow) {
      return reject('Hero not found in your roster.', COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH);
    }
    const targetParty = partyRows.find((pt) => pt.party_id === targetPartyId);
    if (!targetParty) {
      return reject('Target party not found or not owned by player.', COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH);
    }
    const targetUnit = unitRows.find((u) => u.alive && u.unit_id === targetParty.party_id);
    if (!targetUnit || targetUnit.status !== 'idle') {
      return reject('Target party must be idle at an owned city before reassigning heroes.');
    }

    const hostCity = (cityRows || []).find((c) => Number(c.x) === Number(targetUnit.x) && Number(c.y) === Number(targetUnit.y));
    if (!hostCity) {
      return reject('Target party must be physically present at an owned city to change membership.');
    }

    const { party: prevParty, unit: prevUnit } = findHeroUnitAndParty(heroRow);
    if (prevParty && prevParty.party_id === targetParty.party_id) {
      return reject('Hero is already assigned to this party.');
    }
    if (prevUnit) {
      if (prevUnit.status !== 'idle') {
        return reject(heroRow.name + ' is currently active/marching and cannot be reassigned.');
      }
      if (Number(prevUnit.x) !== Number(hostCity.x) || Number(prevUnit.y) !== Number(hostCity.y)) {
        return reject(heroRow.name + ' must be physically present at ' + hostCity.name + ' to join this party.');
      }
    }

    const hd = heroRow.hero_data || {};
    if (hd.development && hd.development.activityLock) {
      return reject(heroRow.name + ' is committed to active training and cannot join a field party.');
    }
    const activeHeroSess = await client.query(
      `SELECT session_id, session_kind FROM dungeon_sessions
       WHERE campaign_id = $1 AND hero_id = $2 AND status = 'active' LIMIT 1`,
      [campaignId, heroRow.hero_id]
    );
    if (activeHeroSess.rowCount > 0) {
      return reject(heroRow.name + ' is currently in an active ' + activeHeroSess.rows[0].session_kind + ' session and cannot be reassigned.');
    }

    const maxSize = computeMaxPartySize({
      buildings: hostCity.buildings || {},
      plots: hostCity.plots || []
    });
    const targetMembers = Array.isArray(targetParty.member_hero_ids) ? targetParty.member_hero_ids.slice() : [];
    if (targetMembers.includes(heroRow.hero_id)) {
      return reject('Hero is already in this party.');
    }
    if (targetMembers.length >= maxSize) {
      return reject(`Party is at maximum capacity (${maxSize}). Build or upgrade the City Garrison in ${hostCity.name} to add more Heroes.`);
    }

    const events = [];

    // Reconcile previous party & former Vanguard unit atomically (D-01)
    if (prevParty) {
      const remaining = (Array.isArray(prevParty.member_hero_ids) ? prevParty.member_hero_ids : []).filter((id) => id !== heroRow.hero_id);
      if (remaining.length === 0) {
        // Former solo Vanguard: bank any cargo at hostCity and retire unit + delete party row so NO orphaned unit remains!
        if (prevUnit) {
          if (prevUnit.cargo && (Number(prevUnit.cargo.gold || 0) > 0 || Number(prevUnit.cargo.ore || 0) > 0)) {
            const stock = _clone(hostCity.stockpile || {});
            stock.gold = Number(stock.gold || 0) + Number(prevUnit.cargo.gold || 0);
            stock.ore = Number(stock.ore || 0) + Number(prevUnit.cargo.ore || 0);
            hostCity.stockpile = stock;
            await client.query(
              'UPDATE cities SET stockpile = $3::jsonb, version = version + 1 WHERE campaign_id = $1 AND city_id = $2',
              [campaignId, hostCity.city_id, JSON.stringify(stock)]
            );
          }
          await client.query(
            `UPDATE scheduled_jobs SET status = 'cancelled' WHERE campaign_id = $1 AND queue_item_id = $2 AND status = 'pending'`,
            [campaignId, prevUnit.unit_id]
          );
          await client.query(
            `UPDATE world_units SET alive = FALSE, status = 'retired', march_plan = NULL, cargo = NULL, leader_hero_id = NULL, version = version + 1
             WHERE campaign_id = $1 AND unit_id = $2`,
            [campaignId, prevUnit.unit_id]
          );
          prevUnit.alive = false;
        }
        await client.query(
          'DELETE FROM player_parties WHERE campaign_id = $1 AND party_id = $2',
          [campaignId, prevParty.party_id]
        );
      } else {
        const nextLeaderId = prevParty.leader_hero_id === heroRow.hero_id ? remaining[0] : prevParty.leader_hero_id;
        await client.query(
          `UPDATE player_parties SET leader_hero_id = $3, member_hero_ids = $4::jsonb, version = version + 1
           WHERE campaign_id = $1 AND party_id = $2`,
          [campaignId, prevParty.party_id, nextLeaderId, JSON.stringify(remaining)]
        );
        if (prevUnit && prevParty.leader_hero_id === heroRow.hero_id) {
          const nextLeaderRow = heroRows.find((h) => h.hero_id === nextLeaderId);
          const nextClassId = nextLeaderRow ? nextLeaderRow.class_id : 'adventurer';
          const nextName = nextLeaderRow ? nextLeaderRow.name : 'Vanguard';
          const nextVis = nextClassId === 'ranger' ? 7 : ((UNIT_ARCHETYPES.hero_party && UNIT_ARCHETYPES.hero_party.visionRadius) || 5);
          await client.query(
            `UPDATE world_units
             SET leader_hero_id = $3, hero_class_id = $4, name = $5, short_name = $6, vision_radius = $7, version = version + 1
             WHERE campaign_id = $1 AND unit_id = $2`,
            [campaignId, prevUnit.unit_id, nextLeaderId, nextClassId, nextName + "'s Vanguard", nextName, nextVis]
          );
        }
      }
    }

    // Add hero to target party & update hero's authoritative party_id
    targetMembers.push(heroRow.hero_id);
    await client.query(
      `UPDATE player_parties SET member_hero_ids = $3::jsonb, city_id = $4, version = version + 1
       WHERE campaign_id = $1 AND party_id = $2`,
      [campaignId, targetParty.party_id, JSON.stringify(targetMembers), hostCity.city_id]
    );
    const updatedHd = _clone(heroRow.hero_data || {});
    updatedHd.partyId = targetParty.party_id;
    await client.query(
      `UPDATE player_heroes SET party_id = $3, hero_data = $4::jsonb, version = version + 1
       WHERE campaign_id = $1 AND hero_id = $2`,
      [campaignId, heroRow.hero_id, targetParty.party_id, JSON.stringify(updatedHd)]
    );

    await refreshPlayerVisibilityInTx(client, {
      campaignRow,
      playerId,
      worldRow,
      ownedCities: cityRows,
      ownedUnits: unitRows.filter((u) => u.alive),
      simTimeMs
    });

    await persistPlayerSeqs();
    return {
      ok: true,
      result: {
        partyId: targetParty.party_id,
        heroId: heroRow.hero_id,
        memberIds: targetMembers,
        maxPartySize: maxSize
      },
      events
    };
  }

  // -------------------------------------------------------------------------
  // D. CMD_DISMISS_HERO (Strict presence, vault capacity check, atomic reconciliation, zero item loss)
  // -------------------------------------------------------------------------
  if (cmdType === COMMAND_TYPES.DISMISS_HERO) {
    const heroId = typeof p.heroId === 'string' ? p.heroId.trim() : '';
    const heroRow = heroRows.find((h) => h.hero_id === heroId);
    if (!heroRow) {
      return reject('Hero not found in your roster.', COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH);
    }

    const explicitCityId = (typeof sc.cityId === 'string' && sc.cityId.trim())
      ? sc.cityId.trim()
      : (typeof p.cityId === 'string' && p.cityId.trim() ? p.cityId.trim() : '');
    if (!explicitCityId) {
      return reject('Explicit owned cityId is required to dismiss a hero.', COMMAND_ERROR_CODES.INVALID_SCOPE);
    }
    const cityRow = (cityRows || []).find((c) => c && c.city_id === explicitCityId && c.owner_player_id === playerId);
    if (!cityRow) {
      return reject('Specified city not found or not owned by player.', COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH);
    }

    const { party: heroParty, unit: heroUnit } = findHeroUnitAndParty(heroRow);
    if (!heroUnit || !heroUnit.alive || heroUnit.status !== 'idle' || Number(heroUnit.x) !== Number(cityRow.x) || Number(heroUnit.y) !== Number(cityRow.y)) {
      return reject(heroRow.name + ' must be idle and physically present at ' + cityRow.name + ' to be dismissed.', 'HERO_NOT_AT_CITY');
    }

    const heroObj = hydrateHeroRow(heroRow);
    if (heroObj.development && heroObj.development.activityLock) {
      return reject(heroRow.name + ' is committed to active training and cannot be dismissed.');
    }
    const activeDismissSess = await client.query(
      `SELECT session_id, session_kind FROM dungeon_sessions
       WHERE campaign_id = $1 AND hero_id = $2 AND status = 'active' LIMIT 1`,
      [campaignId, heroRow.hero_id]
    );
    if (activeDismissSess.rowCount > 0) {
      return reject(heroRow.name + ' is currently in an active ' + activeDismissSess.rows[0].session_kind + ' session and cannot be dismissed.');
    }

    // Collect ALL equipped + bag gear items BEFORE mutating and check exact Vault capacity
    const itemsToDeposit = [];
    if (heroObj.equipment) {
      for (const slot of Object.keys(heroObj.equipment)) {
        if (heroObj.equipment[slot]) {
          const it = _clone(heroObj.equipment[slot]);
          it.isSecured = true;
          itemsToDeposit.push(it);
        }
      }
    }
    if (Array.isArray(heroObj.bagGear)) {
      for (let i = 0; i < heroObj.bagGear.length; i++) {
        if (heroObj.bagGear[i]) {
          const it = _clone(heroObj.bagGear[i]);
          it.isSecured = true;
          itemsToDeposit.push(it);
        }
      }
    }

    const vault = getCityVaultFromRow(cityRow);
    const vaultCap = computeCityStorageSlotCapacity({
      plots: Array.isArray(cityRow.plots) ? cityRow.plots : []
    });
    vault.capacity = vaultCap;
    if (vault.items.length + itemsToDeposit.length > vaultCap) {
      return reject(
        `${cityRow.name} Vault Storage lacks space for ${heroRow.name}'s ${itemsToDeposit.length} item(s) (${vault.items.length}/${vaultCap} used). Free Vault space before dismissing.`,
        'VAULT_STORAGE_FULL'
      );
    }

    // Reconcile carried consumables into city.provisions (zero disappearance)
    const provisions = getCityProvisionsFromRow(cityRow);
    const carriedPotions = getHeroConsumableCount(heroObj, 'potions');
    const carriedRecalls = getHeroConsumableCount(heroObj, 'recalls');
    if (carriedPotions > 0) {
      consumeHeroConsumable(heroObj, 'potions', carriedPotions);
      provisions.potions += carriedPotions;
    }
    if (carriedRecalls > 0) {
      consumeHeroConsumable(heroObj, 'recalls', carriedRecalls);
      provisions.recalls += carriedRecalls;
    }

    // Deposit all equipment + bag items into Vault
    for (let i = 0; i < itemsToDeposit.length; i++) {
      vault.items.push(itemsToDeposit[i]);
    }

    // Bank cargo if hero is sole member of their party unit
    const stock = _clone(cityRow.stockpile || {});
    let cargoBanked = null;
    const prevMembers = heroParty && Array.isArray(heroParty.member_hero_ids) ? heroParty.member_hero_ids : [heroRow.hero_id];
    const remainingMembers = prevMembers.filter((id) => id !== heroRow.hero_id);
    if (remainingMembers.length === 0 && heroUnit.cargo && (Number(heroUnit.cargo.gold || 0) > 0 || Number(heroUnit.cargo.ore || 0) > 0)) {
      stock.gold = Number(stock.gold || 0) + Number(heroUnit.cargo.gold || 0);
      stock.ore = Number(stock.ore || 0) + Number(heroUnit.cargo.ore || 0);
      cargoBanked = _clone(heroUnit.cargo);
    }

    // Persist city vault, provisions, and stockpile atomically
    cityRow.vault_storage = vault;
    cityRow.provisions = provisions;
    cityRow.stockpile = stock;
    await client.query(
      `UPDATE cities
       SET vault_storage = $3::jsonb,
           provisions = $4::jsonb,
           stockpile = $5::jsonb,
           version = version + 1
       WHERE campaign_id = $1 AND city_id = $2`,
      [campaignId, cityRow.city_id, JSON.stringify(vault), JSON.stringify(provisions), JSON.stringify(stock)]
    );

    // Reconcile party & Overworld Vanguard unit
    if (remainingMembers.length === 0) {
      await client.query(
        `UPDATE scheduled_jobs SET status = 'cancelled' WHERE campaign_id = $1 AND queue_item_id = $2 AND status = 'pending'`,
        [campaignId, heroUnit.unit_id]
      );
      await client.query(
        `UPDATE world_units SET alive = FALSE, status = 'retired', march_plan = NULL, cargo = NULL, leader_hero_id = NULL, version = version + 1
         WHERE campaign_id = $1 AND unit_id = $2`,
        [campaignId, heroUnit.unit_id]
      );
      heroUnit.alive = false;
      if (heroParty) {
        await client.query('DELETE FROM player_parties WHERE campaign_id = $1 AND party_id = $2', [campaignId, heroParty.party_id]);
      }
    } else if (heroParty) {
      const nextLeaderId = heroParty.leader_hero_id === heroRow.hero_id ? remainingMembers[0] : heroParty.leader_hero_id;
      await client.query(
        `UPDATE player_parties SET leader_hero_id = $3, member_hero_ids = $4::jsonb, version = version + 1
         WHERE campaign_id = $1 AND party_id = $2`,
        [campaignId, heroParty.party_id, nextLeaderId, JSON.stringify(remainingMembers)]
      );
      if (heroParty.leader_hero_id === heroRow.hero_id) {
        const nextLeaderRow = heroRows.find((h) => h.hero_id === nextLeaderId);
        const nextClassId = nextLeaderRow ? nextLeaderRow.class_id : 'adventurer';
        const nextName = nextLeaderRow ? nextLeaderRow.name : 'Vanguard';
        const nextVis = nextClassId === 'ranger' ? 7 : ((UNIT_ARCHETYPES.hero_party && UNIT_ARCHETYPES.hero_party.visionRadius) || 5);
        await client.query(
          `UPDATE world_units
           SET leader_hero_id = $3, hero_class_id = $4, name = $5, short_name = $6, vision_radius = $7, version = version + 1
           WHERE campaign_id = $1 AND unit_id = $2`,
          [campaignId, heroUnit.unit_id, nextLeaderId, nextClassId, nextName + "'s Vanguard", nextName, nextVis]
        );
      }
    }

    // Delete dismissed hero & reconcile overallLeaderHeroId
    await client.query('DELETE FROM player_heroes WHERE campaign_id = $1 AND hero_id = $2', [campaignId, heroRow.hero_id]);
    const remainingHeroRows = heroRows.filter((h) => h.hero_id !== heroRow.hero_id);
    const rosterMeta = Object.assign({ maxHeroes: BASE_MAX_HERO_ROSTER || 3, overallLeaderHeroId: null }, playerRow.roster_meta || {});
    if (rosterMeta.overallLeaderHeroId === heroRow.hero_id) {
      rosterMeta.overallLeaderHeroId = remainingHeroRows.length > 0 ? remainingHeroRows[0].hero_id : null;
    }
    playerRow.roster_meta = rosterMeta;

    await refreshPlayerVisibilityInTx(client, {
      campaignRow,
      playerId,
      worldRow,
      ownedCities: cityRows,
      ownedUnits: unitRows.filter((u) => u.alive),
      simTimeMs
    });

    const events = [
      await _appendPlayerEvent(client, {
        campaignId,
        playerId,
        nextEventSeqRef,
        topic: STREAM_TOPICS.HERO_DISMISSED,
        simTimeMs,
        payload: {
          heroId: heroRow.hero_id,
          heroName: heroRow.name,
          cityId: cityRow.city_id,
          depositedItems: itemsToDeposit.length,
          returnedPotions: carriedPotions,
          returnedRecalls: carriedRecalls,
          cargoBanked
        }
      })
    ];

    await persistPlayerSeqs();
    return {
      ok: true,
      result: {
        dismissedHeroId: heroRow.hero_id,
        cityId: cityRow.city_id,
        depositedItems: itemsToDeposit.length,
        returnedPotions: carriedPotions,
        returnedRecalls: carriedRecalls,
        remainingHeroes: remainingHeroRows.length
      },
      events
    };
  }

  return reject('Unsupported hero lifecycle command: ' + String(cmdType));
}
