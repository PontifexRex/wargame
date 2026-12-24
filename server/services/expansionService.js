// Authoritative Settler Recruitment, City Founding & Durable Expansion Job Service (AT-F04.3B)
// Reuses canonical shared rules from src/wargame/engine/expansionRules.js without competing formulas.
// Enforces atomic territory footprint contention via world_footprint_claims + world_footprint_tiles PK,
// strict player/campaign isolation, offline durable scheduling, and zero duplicate ACC-01 grants.

import crypto from 'node:crypto';
import {
  COMMAND_TYPES,
  STREAM_TOPICS,
  SETTLER_RECRUIT_DURATION_MS,
  CITY_ESTABLISHMENT_DURATION_MS,
  SETTLER_STRATEGIC_SPEED_MULT
} from '../../src/wargame/constants.js';
import { COMMAND_ERROR_CODES } from '../../src/core/commandContract.js';
import {
  SETTLER_RECRUIT_JOB_TYPE,
  CITY_ESTABLISHMENT_JOB_TYPE,
  SETTLER_POPULATION_COST,
  isExpansionRecruitmentJob,
  getPlayerExpansionAllowance,
  getPlayerExpansionCommitments,
  computeSettlerRecruitmentCost,
  evaluateSettlerRecruitmentAdmission,
  evaluateSettlerJobStartRequirements,
  createFoundedExpansionCity
} from '../../src/wargame/engine/expansionRules.js';
import {
  createDefaultCityPlots,
  computeCityStorageCaps
} from '../../src/wargame/engine/state.js';
import { recordResourceAccounting } from '../../src/wargame/engine/economicRules.js';
import { computeHasBlockedQueueHead } from './economyReconciler.js';
import {
  OVERWORLD_TERRAIN_DEFS,
  UNIT_ARCHETYPES
} from '../../src/wargame/data/terrain.js';
import {
  ACCELERATOR_ENTITLEMENT_KEY,
  DEFAULT_ACCELERATOR_STARTING_PACKAGE,
  makeAcceleratorItemKey
} from '../../src/wargame/data/accelerators.js';
import { isInOverworldBounds } from '../../src/wargame/engine/hexSpatial.js';
import { isOverworldTilePassable } from '../../src/wargame/engine/pathfinding.js';
import {
  ensureCampaignWorldInitialized,
  ensureCityFootprintClaimsBackfilled,
  ensurePlayerWorldInitialized,
  refreshPlayerVisibilityInTx
} from './worldService.js';
import {
  HERO_RECRUIT_JOB_TYPE,
  activateNextHeroRecruitHeadInTx,
  completeHeroRecruitmentJobInTx,
  cancelHeroRecruitmentItemInTx
} from './heroService.js';

export { SETTLER_RECRUIT_JOB_TYPE, CITY_ESTABLISHMENT_JOB_TYPE, HERO_RECRUIT_JOB_TYPE };

export const EXPANSION_COMMANDS = new Set([
  COMMAND_TYPES.RECRUIT_SETTLER,
  COMMAND_TYPES.CANCEL_RECRUITMENT,
  COMMAND_TYPES.FOUND_CITY,
  COMMAND_TYPES.CANCEL_CITY_ESTABLISHMENT,
  COMMAND_TYPES.RESPAWN_SETTLER
]);

export const EXPANSION_JOB_TYPES = new Set([
  SETTLER_RECRUIT_JOB_TYPE,
  CITY_ESTABLISHMENT_JOB_TYPE,
  HERO_RECRUIT_JOB_TYPE
]);

function _clone(val) {
  return val === undefined ? undefined : JSON.parse(JSON.stringify(val));
}

async function _appendPlayerEvent(client, { campaignId, playerId, nextEventSeqRef, topic, simTimeMs, payload }) {
  const seq = nextEventSeqRef.value;
  nextEventSeqRef.value += 1;
  await client.query(
    `INSERT INTO player_events (campaign_id, recipient_player_id, event_seq, topic, sim_time_ms, payload)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [campaignId, playerId, seq, topic, Math.floor(simTimeMs), JSON.stringify(payload || {})]
  );
  return { eventSeq: seq, topic, simTimeMs: Math.floor(simTimeMs), payload: payload || {} };
}

function _computePlayerHasBlockedQueueHeadFromRows(playerRow, allCityRows) {
  const playerId = playerRow.player_id;
  const citiesMap = {};
  for (let i = 0; i < allCityRows.length; i++) {
    const c = allCityRows[i];
    citiesMap[c.city_id] = {
      id: c.city_id,
      craftingQueue: Array.isArray(c.crafting_queue) ? c.crafting_queue : [],
      troopTrainingQueue: Array.isArray(c.troop_training_queue) ? c.troop_training_queue : [],
      recruitmentQueue: Array.isArray(c.recruitment_queue) ? c.recruitment_queue : []
    };
  }
  const constructionQueues = {};
  constructionQueues[playerId] = Array.isArray(playerRow.construction_queue) ? playerRow.construction_queue : [];
  return computeHasBlockedQueueHead({
    state: {
      world: {
        constructionQueues,
        cities: citiesMap,
        progression: playerRow.progression || null
      }
    }
  }, playerId);
}

function _buildRuleStateFromRows({ campaignRow, playerRow, cityRows, unitRows, simTimeMs }) {
  const citiesMap = {};
  for (let i = 0; i < cityRows.length; i++) {
    const cr = cityRows[i];
    citiesMap[cr.city_id] = {
      id: cr.city_id,
      ownerPlayerId: cr.owner_player_id,
      name: cr.name,
      x: Number(cr.x),
      y: Number(cr.y),
      level: Number(cr.level || 1),
      stockpile: _clone(cr.stockpile || {}),
      buildings: _clone(cr.buildings || {}),
      plots: _clone(cr.plots || []),
      population: _clone(cr.population || { current: 5, max: 10, growthProgress: 0, starving: false, starveTicks: 0 }),
      recruitmentQueue: _clone(cr.recruitment_queue || []),
      maxRecruitQueueSlots: 3
    };
  }
  const unitsArr = (Array.isArray(unitRows) ? unitRows : []).map((u) => ({
    id: u.unit_id,
    ownerPlayerId: u.owner_player_id,
    unitType: u.unit_type,
    isExpansionUnit: Boolean(u.is_expansion_unit),
    expansionRole: u.unit_type === 'settler' ? 'settler' : null,
    alive: Boolean(u.alive),
    status: u.status || 'idle',
    x: Number(u.x),
    y: Number(u.y)
  }));
  const wc = (campaignRow && campaignRow.world_config) || {};
  return {
    world: {
      id: campaignRow.campaign_id,
      campaignId: campaignRow.campaign_id,
      player: { id: playerRow.player_id },
      clock: { simTimeMs: Number(simTimeMs || 0) },
      cities: citiesMap,
      progression: _clone(playerRow.progression || {}),
      scopedSettings: _clone(wc.scopedSettings || null),
      overworld: {
        units: unitsArr
      }
    }
  };
}

export function buildPlayerExpansionSummaryFromRows({ campaignRow, playerRow, cityRows, unitRows, simTimeMs }) {
  const playerId = playerRow.player_id;
  const ruleState = _buildRuleStateFromRows({ campaignRow, playerRow, cityRows, unitRows, simTimeMs });
  const commitments = getPlayerExpansionCommitments(ruleState, playerId);
  const previewCost = computeSettlerRecruitmentCost(commitments.total);
  const cityEligibility = {};
  for (let i = 0; i < cityRows.length; i++) {
    const cr = cityRows[i];
    const cityObj = ruleState.world.cities[cr.city_id];
    const adm = evaluateSettlerRecruitmentAdmission(ruleState, cityObj, playerId);
    cityEligibility[cr.city_id] = {
      eligible: Boolean(adm.eligible),
      code: adm.code || 'OK',
      reason: adm.reason || null
    };
  }
  return {
    playerId,
    allowance: commitments.allowance,
    totalCommitments: commitments.total,
    ownedCitiesCount: commitments.ownedCitiesCount,
    pendingOrActiveJobsCount: commitments.pendingOrActiveJobsCount,
    unusedUnitsCount: commitments.unusedUnitsCount,
    canAdmitNew: commitments.canAdmitNew,
    previewCost: {
      otherCommitments: previewCost.otherCommitments,
      multiplier: previewCost.multiplier,
      resources: previewCost.resources,
      populationCost: previewCost.populationCost,
      durationMs: previewCost.durationMs
    },
    cityEligibility
  };
}

function _sanitizeDisplayName(raw, fallback) {
  const cleaned = String(raw || '').replace(/[<>"'&`]/g, '').replace(/\s+/g, ' ').trim().slice(0, 64);
  return cleaned || fallback;
}

async function _validateFootprintInDb(client, { campaignId, worldRow, x, y, playerId = null, claimingUnitId = null }) {
  const width = Number(worldRow.width);
  const height = Number(worldRow.height);
  const tx = Math.floor(Number(x));
  const ty = Math.floor(Number(y));
  if (!Number.isInteger(tx) || !Number.isInteger(ty) || !isInOverworldBounds({ width, height }, tx, ty)) {
    return { ok: false, code: 'OUT_OF_BOUNDS', reason: 'Target tile is outside Overworld bounds.' };
  }
  const tiles = worldRow.terrain_grid;
  const tId = (tiles && tiles[ty]) ? tiles[ty][tx] : -1;
  const tDef = OVERWORLD_TERRAIN_DEFS[tId];
  if (!tDef || !tDef.buildable) {
    return {
      ok: false,
      code: 'UNBUILDABLE_TERRAIN',
      reason: 'Cities can only be established on Sunlit Grasslands or Verdant River Vales.'
    };
  }

  const cityRes = await client.query(
    'SELECT city_id, name FROM cities WHERE campaign_id = $1 AND x = $2 AND y = $3 LIMIT 1',
    [campaignId, tx, ty]
  );
  if (cityRes.rowCount > 0) {
    return {
      ok: false,
      code: 'FOOTPRINT_OCCUPIED_BY_CITY',
      reason: `Footprint (${tx}, ${ty}) is already occupied by ${cityRes.rows[0].name || cityRes.rows[0].city_id}.`
    };
  }

  const locRes = await client.query(
    `SELECT location_id, name, location_type, depleted
     FROM world_locations
     WHERE campaign_id = $1 AND x = $2 AND y = $3
       AND (location_type = 'dungeon_entrance' OR depleted = FALSE)
       AND (location_scope <> 'player_consumable' OR owner_player_id = $4)
     LIMIT 1`,
    [campaignId, tx, ty, playerId || '']
  );
  if (locRes.rowCount > 0) {
    return {
      ok: false,
      code: 'FOOTPRINT_OCCUPIED_BY_POI',
      reason: `Footprint (${tx}, ${ty}) is occupied by ${locRes.rows[0].name || 'an Overworld site'}.`
    };
  }

  const threatRes = await client.query(
    `SELECT threat_id, threat_kind, name
     FROM world_threats
     WHERE campaign_id = $1 AND x = $2 AND y = $3
       AND alive = TRUE AND status <> 'cleared'
     LIMIT 1`,
    [campaignId, tx, ty]
  );
  if (threatRes.rowCount > 0) {
    const th = threatRes.rows[0];
    return {
      ok: false,
      code: th.threat_kind === 'hostile' ? 'FOOTPRINT_BLOCKED_BY_HOSTILE' : 'FOOTPRINT_BLOCKED_BY_THREAT',
      reason: `Footprint (${tx}, ${ty}) is blocked by ${th.name || 'hostile forces'}.`
    };
  }

  const claimRes = await client.query(
    `SELECT wft.claim_id, wfc.claim_kind, wfc.unit_id, wfc.city_id
     FROM world_footprint_tiles wft
     JOIN world_footprint_claims wfc
       ON wfc.campaign_id = wft.campaign_id AND wfc.claim_id = wft.claim_id
     WHERE wft.campaign_id = $1 AND wft.x = $2 AND wft.y = $3
     LIMIT 1`,
    [campaignId, tx, ty]
  );
  if (claimRes.rowCount > 0) {
    const existing = claimRes.rows[0];
    if (!(claimingUnitId && existing.claim_kind === 'establishment' && existing.unit_id === claimingUnitId)) {
      return {
        ok: false,
        code: 'FOOTPRINT_CLAIMED',
        reason: `Footprint (${tx}, ${ty}) is already claimed by another city or active establishment.`
      };
    }
  }

  return { ok: true, code: 'OK', x: tx, y: ty, claimKey: tx + ',' + ty };
}

async function _activateNextSettlerRecruitInTx(client, {
  campaignRow,
  playerRow,
  cityRow,
  allCityRows,
  unitRows,
  simTimeMs,
  nextJobSeqRef,
  nextEventSeqRef
}) {
  const campaignId = campaignRow.campaign_id;
  const playerId = playerRow.player_id;
  const rq = Array.isArray(cityRow.recruitment_queue) ? cityRow.recruitment_queue : [];
  if (rq.length === 0) return { changed: false, started: false, blocked: false };

  const front = rq[0];
  if (!front) {
    return { changed: false, started: false, blocked: false };
  }
  if (!isExpansionRecruitmentJob(front)) {
    const heroAct = await activateNextHeroRecruitHeadInTx(client, {
      campaignId,
      playerId,
      cityRow,
      simTimeMs,
      nextJobSeqRef
    });
    return { changed: Boolean(heroAct && heroAct.activated), started: Boolean(heroAct && heroAct.activated), blocked: false };
  }
  if (front.status === 'training') {
    return { changed: false, started: false, blocked: false };
  }

  const ruleState = _buildRuleStateFromRows({ campaignRow, playerRow, cityRows: allCityRows, unitRows, simTimeMs });
  const cityObj = ruleState.world.cities[cityRow.city_id];
  const reqCheck = evaluateSettlerJobStartRequirements(ruleState, cityObj, front);
  if (!reqCheck.ok) {
    const prevStatus = front.status;
    const prevReason = front.blockedReason;
    front.status = 'blocked';
    front.blockedReason = reqCheck.reason || 'Requirements not met';
    const changed = prevStatus !== 'blocked' || prevReason !== front.blockedReason;
    return { changed, started: false, blocked: true, reason: front.blockedReason };
  }

  const costSpec = reqCheck.costSpec;
  const stock = Object.assign({}, cityRow.stockpile || {});
  const pop = Object.assign({ current: 5, max: 10, growthProgress: 0, starving: false, starveTicks: 0 }, cityRow.population || {});

  if (!front.paid) {
    const resKeys = Object.keys(costSpec.resources);
    for (let i = 0; i < resKeys.length; i++) {
      const k = resKeys[i];
      stock[k] = Math.max(0, Number(stock[k] || 0) - Number(costSpec.resources[k] || 0));
    }
    pop.current = Math.max(0, Number(pop.current || 0) - Number(costSpec.populationCost || SETTLER_POPULATION_COST));
    front.paid = true;
    front.populationConsumed = Number(costSpec.populationCost || SETTLER_POPULATION_COST);
    front.lockedCost = Object.assign({}, costSpec.resources);
    front.lockedDurationMs = Number(costSpec.durationMs || SETTLER_RECRUIT_DURATION_MS || 14400000);
    front.otherCommitmentsAtStart = Number(costSpec.otherCommitments || 1);
  }

  const dur = Math.max(1000, Number(front.lockedDurationMs || front.durationMs || SETTLER_RECRUIT_DURATION_MS || 14400000));
  const dueMs = Math.floor(simTimeMs + dur);
  const jobId = 'settler_rec_' + crypto.randomBytes(6).toString('hex');
  const jobSeq = nextJobSeqRef.value;
  nextJobSeqRef.value += 1;

  front.blockedReason = null;
  front.status = 'training';
  front.jobId = jobId;
  front.startSimTimeMs = Math.floor(simTimeMs);
  front.dueSimTimeMs = dueMs;

  cityRow.stockpile = stock;
  cityRow.population = pop;
  cityRow.recruitment_queue = rq;

  await client.query(
    `INSERT INTO scheduled_jobs (
       job_id, campaign_id, owner_player_id, city_id, job_type, queue_item_id,
       due_sim_time_ms, seq, status, payload
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', $9::jsonb)`,
    [
      jobId,
      campaignId,
      playerId,
      cityRow.city_id,
      SETTLER_RECRUIT_JOB_TYPE,
      front.queueItemId,
      dueMs,
      jobSeq,
      JSON.stringify({
        cityId: cityRow.city_id,
        ownerPlayerId: playerId,
        queueItemId: front.queueItemId,
        unitType: front.unitType || 'settler',
        expansionRole: front.expansionRole || 'settler',
        unitName: front.unitName || 'Pioneer Settler',
        startSimTimeMs: Math.floor(simTimeMs)
      })
    ]
  );

  await _appendPlayerEvent(client, {
    campaignId,
    playerId,
    nextEventSeqRef,
    topic: STREAM_TOPICS.SETTLER_RECRUIT_STARTED,
    simTimeMs,
    payload: {
      cityId: cityRow.city_id,
      queueItemId: front.queueItemId,
      ownerPlayerId: playerId,
      lockedCost: front.lockedCost,
      populationConsumed: front.populationConsumed || SETTLER_POPULATION_COST,
      otherCommitmentsAtStart: front.otherCommitmentsAtStart || 1,
      durationMs: dur,
      dueSimTimeMs: dueMs
    }
  });

  return { changed: true, started: true, blocked: false, jobId, dueSimTimeMs: dueMs };
}

async function _grantInitialAcceleratorEntitlementIfEligible(client, { campaignId, playerId, simTimeMs, nextEventSeqRef }) {
  const pkg = DEFAULT_ACCELERATOR_STARTING_PACKAGE;
  const totalItems = (pkg.items || []).reduce((sum, it) => sum + (Number(it.quantity) || 0), 0);
  const entRes = await client.query(
    `INSERT INTO player_entitlements (campaign_id, player_id, entitlement_key, config_version, metadata)
     VALUES ($1, $2, $3, $4, $5::jsonb)
     ON CONFLICT (campaign_id, player_id, entitlement_key) DO NOTHING
     RETURNING entitlement_key`,
    [
      campaignId,
      playerId,
      ACCELERATOR_ENTITLEMENT_KEY,
      String(pkg.configVersion || 'acc-pkg-v0.1'),
      JSON.stringify({ totalItems, source: 'first_city_founding', grantedAtSimMs: Math.floor(simTimeMs) })
    ]
  );
  if (entRes.rowCount === 0) {
    return { granted: false, totalItems: 0 };
  }

  for (let i = 0; i < pkg.items.length; i++) {
    const it = pkg.items[i];
    const itemKey = makeAcceleratorItemKey(it.category, it.durationSec);
    await client.query(
      `INSERT INTO player_inventory_stacks (campaign_id, player_id, item_key, item_type, category, duration_sec, quantity)
       VALUES ($1, $2, $3, 'accelerator', $4, $5, $6)
       ON CONFLICT (campaign_id, player_id, item_key)
       DO UPDATE SET quantity = player_inventory_stacks.quantity + EXCLUDED.quantity, updated_at = NOW()`,
      [campaignId, playerId, itemKey, it.category, Number(it.durationSec), Number(it.quantity)]
    );
  }

  await _appendPlayerEvent(client, {
    campaignId,
    playerId,
    nextEventSeqRef,
    topic: STREAM_TOPICS.ACCELERATOR_GRANTED,
    simTimeMs,
    payload: {
      source: 'initial_entitlement',
      entitlementKey: ACCELERATOR_ENTITLEMENT_KEY,
      configVersion: pkg.configVersion,
      totalItems
    }
  });

  return { granted: true, totalItems };
}

// ---------------------------------------------------------------------------
// 1. Reconcile Due SETTLER_RECRUIT_COMPLETE & CITY_ESTABLISHMENT_COMPLETE Jobs
// ---------------------------------------------------------------------------
export async function reconcileDueExpansionJobsInTx(client, {
  campaignRow,
  playerRow,
  cityRows,
  simTimeMs,
  maxJobsPerPass = 32
}) {
  const campaignId = campaignRow.campaign_id;
  const playerId = playerRow.player_id;

  const hasBlockedRecruit = cityRows.some((cr) => {
    const rq = Array.isArray(cr.recruitment_queue) ? cr.recruitment_queue : [];
    return rq.length > 0 && rq[0] && rq[0].status !== 'training';
  });

  // Canonical lock order: cities -> world_units -> scheduled_jobs
  const ownedUnitsRes = await client.query(
    `SELECT * FROM world_units
     WHERE campaign_id = $1 AND owner_player_id = $2 AND alive = TRUE
     ORDER BY unit_id ASC
     FOR UPDATE`,
    [campaignId, playerId]
  );

  const initialDueRes = await client.query(
    `SELECT * FROM scheduled_jobs
     WHERE campaign_id = $1 AND owner_player_id = $2
       AND job_type IN ($3, $4, $5) AND status = 'pending'
       AND due_sim_time_ms <= $6
     ORDER BY due_sim_time_ms ASC, seq ASC, job_id ASC
     FOR UPDATE`,
    [campaignId, playerId, SETTLER_RECRUIT_JOB_TYPE, CITY_ESTABLISHMENT_JOB_TYPE, HERO_RECRUIT_JOB_TYPE, Math.floor(simTimeMs)]
  );

  if (initialDueRes.rowCount === 0 && !hasBlockedRecruit) {
    return { didMutate: false, completedCount: 0, completedJobIds: [], events: [], cityRows };
  }

  const worldRow = await ensureCampaignWorldInitialized(client, campaignRow);
  await ensureCityFootprintClaimsBackfilled(client, campaignId);

  const ownedUnits = ownedUnitsRes.rows.slice();
  const workingCities = cityRows.slice();

  await ensurePlayerWorldInitialized(client, {
    campaignRow,
    playerId,
    worldRow,
    ownedCities: workingCities,
    ownedUnits
  });

  const nextEventSeqRef = { value: Number(playerRow.next_event_seq || 1) };
  const nextJobSeqRef = { value: Number(playerRow.next_job_seq || 1) };
  let nextUnitSeq = Number(playerRow.next_unit_seq || 1);
  const dirtyCityIds = new Set();
  const completedJobIds = [];
  let jobsProcessed = 0;
  let didMutate = false;

  while (jobsProcessed < maxJobsPerPass) {
    const dueRes = await client.query(
      `SELECT * FROM scheduled_jobs
       WHERE campaign_id = $1 AND owner_player_id = $2
         AND job_type IN ($3, $4, $5) AND status = 'pending'
         AND due_sim_time_ms <= $6
       ORDER BY due_sim_time_ms ASC, seq ASC, job_id ASC
       LIMIT 1
       FOR UPDATE`,
      [campaignId, playerId, SETTLER_RECRUIT_JOB_TYPE, CITY_ESTABLISHMENT_JOB_TYPE, HERO_RECRUIT_JOB_TYPE, Math.floor(simTimeMs)]
    );
    if (dueRes.rowCount === 0) break;

    const job = dueRes.rows[0];
    const dueMs = Number(job.due_sim_time_ms);
    const p = job.payload || {};

    await client.query(
      `UPDATE scheduled_jobs SET status = 'completed', completed_at_sim_ms = $2 WHERE job_id = $1`,
      [job.job_id, Math.floor(dueMs)]
    );
    completedJobIds.push(job.job_id);
    jobsProcessed += 1;
    didMutate = true;

    if (job.job_type === HERO_RECRUIT_JOB_TYPE) {
      playerRow.next_unit_seq = nextUnitSeq;
      const heroDone = await completeHeroRecruitmentJobInTx(client, {
        campaignRow,
        playerRow,
        cityRows: workingCities,
        worldRow,
        job,
        nextEventSeqRef,
        nextJobSeqRef
      });
      nextUnitSeq = Math.max(nextUnitSeq, Number(playerRow.next_unit_seq || 1));
      if (heroDone && heroDone.ok && heroDone.cityRow) {
        const actRes = await _activateNextSettlerRecruitInTx(client, {
          campaignRow,
          playerRow,
          cityRow: heroDone.cityRow,
          allCityRows: workingCities,
          unitRows: ownedUnits,
          simTimeMs: dueMs,
          nextJobSeqRef,
          nextEventSeqRef
        });
        if (actRes && actRes.changed) {
          dirtyCityIds.add(heroDone.cityRow.city_id);
        }
      }
      continue;
    }

    if (job.job_type === SETTLER_RECRUIT_JOB_TYPE) {
      const city = workingCities.find((c) => c.city_id === (p.cityId || job.city_id));
      if (!city || !Array.isArray(city.recruitment_queue)) continue;
      const idx = city.recruitment_queue.findIndex((q) =>
        q && q.status === 'training' && isExpansionRecruitmentJob(q) &&
        (q.queueItemId === p.queueItemId || (job.job_id && q.jobId === job.job_id))
      );
      if (idx === -1) continue;

      const entry = city.recruitment_queue.splice(idx, 1)[0];
      dirtyCityIds.add(city.city_id);

      const settlerArch = UNIT_ARCHETYPES.settler || { name: 'Pioneer Settler Caravan', shortName: 'Settler', maxHp: 100, visionRadius: 4 };
      const unitSeq = nextUnitSeq;
      nextUnitSeq += 1;
      const unitId = 'unit_settler_exp_' + playerId + '_' + unitSeq + '_' + crypto.randomBytes(3).toString('hex');
      const unitName = String(entry.unitName || ('Pioneer Settler #' + unitSeq)).trim();
      const shortName = 'Settler #' + unitSeq;

      const insUnitRes = await client.query(
        `INSERT INTO world_units (
           campaign_id, unit_id, owner_player_id, origin_city_id, unit_type, is_expansion_unit,
           name, short_name, x, y, hp, max_hp, vision_radius, speed_multiplier, status, alive
         ) VALUES ($1, $2, $3, $4, 'settler', TRUE, $5, $6, $7, $8, $9, $10, $11, $12, 'idle', TRUE)
         RETURNING *`,
        [
          campaignId,
          unitId,
          playerId,
          city.city_id,
          unitName,
          shortName,
          Number(city.x),
          Number(city.y),
          settlerArch.maxHp || 100,
          settlerArch.maxHp || 100,
          settlerArch.visionRadius || 4,
          SETTLER_STRATEGIC_SPEED_MULT
        ]
      );
      ownedUnits.push(insUnitRes.rows[0]);

      await refreshPlayerVisibilityInTx(client, {
        campaignRow,
        playerId,
        worldRow,
        ownedCities: workingCities,
        ownedUnits,
        simTimeMs: dueMs
      });

      await _appendPlayerEvent(client, {
        campaignId,
        playerId,
        nextEventSeqRef,
        topic: STREAM_TOPICS.SETTLER_RECRUITED,
        simTimeMs: dueMs,
        payload: {
          cityId: city.city_id,
          ownerPlayerId: playerId,
          queueItemId: entry.queueItemId,
          unitId,
          unitName,
          x: Number(city.x),
          y: Number(city.y)
        }
      });

      // Promote next item in recruitment queue if present
      const actRes = await _activateNextSettlerRecruitInTx(client, {
        campaignRow,
        playerRow,
        cityRow: city,
        allCityRows: workingCities,
        unitRows: ownedUnits,
        simTimeMs: dueMs,
        nextJobSeqRef,
        nextEventSeqRef
      });
      if (actRes.changed) dirtyCityIds.add(city.city_id);
    } else if (job.job_type === CITY_ESTABLISHMENT_JOB_TYPE) {
      const unitIdx = ownedUnits.findIndex((u) => u && u.unit_id === p.unitId && u.alive && u.status === 'establishing');
      if (unitIdx === -1) {
        await client.query(
          `DELETE FROM world_footprint_claims
           WHERE campaign_id = $1 AND claim_kind = 'establishment' AND unit_id = $2`,
          [campaignId, p.unitId || '']
        );
        continue;
      }
      const unit = ownedUnits[unitIdx];
      const plan = unit.establishment_plan || {};
      if (plan.jobId && plan.jobId !== job.job_id) continue;

      const targetX = Number.isInteger(p.x) ? p.x : Number(unit.x);
      const targetY = Number.isInteger(p.y) ? p.y : Number(unit.y);

      // Revalidate unit position & footprint (ignoring this unit's own establishment claim)
      let failReason = null;
      if (Number(unit.x) !== targetX || Number(unit.y) !== targetY) {
        failReason = 'Settler is no longer positioned on the claimed footprint.';
      } else {
        const fpCheck = await _validateFootprintInDb(client, {
          campaignId,
          worldRow,
          x: targetX,
          y: targetY,
          playerId,
          claimingUnitId: unit.unit_id
        });
        if (!fpCheck.ok) failReason = fpCheck.reason;
      }

      if (failReason) {
        await client.query(
          `DELETE FROM world_footprint_claims
           WHERE campaign_id = $1 AND claim_kind = 'establishment' AND unit_id = $2`,
          [campaignId, unit.unit_id]
        );
        unit.status = 'idle';
        unit.establishment_plan = null;
        await client.query(
          `UPDATE world_units
           SET status = 'idle', establishment_plan = NULL, version = version + 1
           WHERE campaign_id = $1 AND unit_id = $2`,
          [campaignId, unit.unit_id]
        );
        await _appendPlayerEvent(client, {
          campaignId,
          playerId,
          nextEventSeqRef,
          topic: STREAM_TOPICS.CITY_ESTABLISHMENT_FAILED,
          simTimeMs: dueMs,
          payload: {
            unitId: unit.unit_id,
            x: targetX,
            y: targetY,
            reason: failReason
          }
        });
        continue;
      }

      // Atomic conversion: reuse createFoundedExpansionCity for exact MC-D1.3 starting state (Meeting Hall Lv 1, 2 pop, NEW_CITY_FOUNDING_GRANT, ZERO ACC-01 regrant)
      const ruleState = _buildRuleStateFromRows({ campaignRow, playerRow, cityRows: workingCities, unitRows: ownedUnits, simTimeMs: dueMs });
      const newCityId = 'city_' + crypto.randomBytes(6).toString('hex');
      const requestedName = String(plan.cityName || p.cityName || '').trim() || ('Bastion ' + (workingCities.length + 1));
      const newCityObj = createFoundedExpansionCity(ruleState, {
        ownerPlayerId: playerId,
        unitId: unit.unit_id,
        x: targetX,
        y: targetY,
        cityName: requestedName,
        simTimeMs: dueMs,
        jobId: job.job_id
      }, {
        idGen: { nextId: () => newCityId }
      }, null);

      const insCityRes = await client.query(
        `INSERT INTO cities (
           city_id, campaign_id, owner_player_id, name, x, y, level, founded_at_sim_ms,
           stockpile, buildings, plots, population, economy_carry, crafting_queue,
           recruitment_queue, troop_training_queue, troop_groups, accounting_log, storage_meta,
           vault_storage, provisions, gems
         ) VALUES (
           $1, $2, $3, $4, $5, $6, 1, $7,
           $8::jsonb, $9::jsonb, $10::jsonb, $11::jsonb, $12::jsonb, '[]'::jsonb,
           '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, $13::jsonb, $14::jsonb,
           $15::jsonb, $16::jsonb, $17::jsonb
         )
         RETURNING *`,
        [
          newCityId,
          campaignId,
          playerId,
          newCityObj.name,
          targetX,
          targetY,
          Math.floor(dueMs),
          JSON.stringify(newCityObj.stockpile),
          JSON.stringify(newCityObj.buildings),
          JSON.stringify(newCityObj.plots),
          JSON.stringify(newCityObj.population),
          JSON.stringify({
            productionCarry: { wood: 0, stone: 0, food: 0, gold: 0, water: 0, ore: 0 },
            sustenanceCarry: { food: 0, water: 0 }
          }),
          JSON.stringify(newCityObj.accountingLog || []),
          JSON.stringify({
            storage: newCityObj.storage,
            provisions: newCityObj.provisions,
            gems: newCityObj.gems
          }),
          JSON.stringify(newCityObj.storage || { id: 'city_storage_' + newCityId, name: newCityObj.name + ' Vault Storage', capacity: 200, items: [] }),
          JSON.stringify(newCityObj.provisions || { potions: 0, recalls: 0 }),
          JSON.stringify(newCityObj.gems || { ruby: 0, emerald: 0, sapphire: 0, topaz: 0, void_diamond: 0 })
        ]
      );
      const insertedCityRow = insCityRes.rows[0];
      workingCities.push(insertedCityRow);

      // Atomically convert the establishment claim in-place to a permanent city claim (zero gap on world_footprint_tiles!)
      const updClaim = await client.query(
        `UPDATE world_footprint_claims
         SET claim_kind = 'city',
             city_id = $3,
             unit_id = NULL,
             city_name = $4,
             job_id = NULL,
             due_sim_time_ms = NULL
         WHERE campaign_id = $1 AND claim_kind = 'establishment' AND unit_id = $2
         RETURNING claim_id`,
        [campaignId, unit.unit_id, newCityId, newCityObj.name]
      );
      if (updClaim.rowCount === 0) {
        const claimId = 'claim_city_' + newCityId;
        await client.query(
          `INSERT INTO world_footprint_claims (
             campaign_id, claim_id, claim_kind, owner_player_id, city_id,
             center_x, center_y, footprint_radius, city_name, start_sim_time_ms
           ) VALUES ($1, $2, 'city', $3, $4, $5, $6, 0, $7, $8)
           ON CONFLICT (campaign_id, claim_id) DO NOTHING`,
          [campaignId, claimId, playerId, newCityId, targetX, targetY, newCityObj.name, Math.floor(dueMs)]
        );
        await client.query(
          `INSERT INTO world_footprint_tiles (campaign_id, x, y, claim_id, owner_player_id)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (campaign_id, x, y) DO NOTHING`,
          [campaignId, targetX, targetY, claimId, playerId]
        );
      }

      // Consume settler unit
      unit.alive = false;
      unit.status = 'settled';
      unit.march_plan = null;
      unit.establishment_plan = null;
      await client.query(
        `UPDATE world_units
         SET alive = FALSE, status = 'settled', march_plan = NULL, establishment_plan = NULL, version = version + 1
         WHERE campaign_id = $1 AND unit_id = $2`,
        [campaignId, unit.unit_id]
      );
      ownedUnits.splice(unitIdx, 1);

      // Reveal radius-5 city vision for owner
      await refreshPlayerVisibilityInTx(client, {
        campaignRow,
        playerId,
        worldRow,
        ownedCities: workingCities,
        ownedUnits,
        simTimeMs: dueMs
      });

      await _appendPlayerEvent(client, {
        campaignId,
        playerId,
        nextEventSeqRef,
        topic: STREAM_TOPICS.CITY_FOUNDED,
        simTimeMs: dueMs,
        payload: {
          cityId: newCityId,
          cityName: newCityObj.name,
          x: targetX,
          y: targetY,
          foundedByUnitId: unit.unit_id,
          isExpansionCity: true
        }
      });
    }
  }

  // Wake up any blocked/queued expansion settler heads now that economy or prior jobs may have unblocked them
  for (let i = 0; i < workingCities.length; i++) {
    const city = workingCities[i];
    const rq = Array.isArray(city.recruitment_queue) ? city.recruitment_queue : [];
    if (rq.length > 0 && isExpansionRecruitmentJob(rq[0]) && rq[0].status !== 'training') {
      const actRes = await _activateNextSettlerRecruitInTx(client, {
        campaignRow,
        playerRow,
        cityRow: city,
        allCityRows: workingCities,
        unitRows: ownedUnits,
        simTimeMs,
        nextJobSeqRef,
        nextEventSeqRef
      });
      if (actRes.changed) {
        dirtyCityIds.add(city.city_id);
        didMutate = true;
      }
    }
  }

  if (didMutate) {
    for (const cid of dirtyCityIds) {
      const c = workingCities.find((row) => row.city_id === cid);
      if (!c) continue;
      await client.query(
        `UPDATE cities
         SET stockpile = $3::jsonb,
             population = $4::jsonb,
             recruitment_queue = $5::jsonb,
             version = version + 1
         WHERE campaign_id = $1 AND city_id = $2`,
        [campaignId, cid, JSON.stringify(c.stockpile), JSON.stringify(c.population), JSON.stringify(c.recruitment_queue)]
      );
      c.version = Number(c.version || 1) + 1;
    }

    const hasBlockedHead = _computePlayerHasBlockedQueueHeadFromRows(playerRow, workingCities);

    await client.query(
      `UPDATE campaign_players
       SET next_event_seq = $3,
           next_job_seq = $4,
           next_unit_seq = $5,
           has_blocked_queue_head = $6,
           version = version + 1
       WHERE campaign_id = $1 AND player_id = $2`,
      [campaignId, playerId, nextEventSeqRef.value, nextJobSeqRef.value, nextUnitSeq, hasBlockedHead]
    );
    playerRow.next_event_seq = nextEventSeqRef.value;
    playerRow.next_job_seq = nextJobSeqRef.value;
    playerRow.next_unit_seq = nextUnitSeq;
    playerRow.has_blocked_queue_head = hasBlockedHead;
    playerRow.version = Number(playerRow.version || 1) + 1;
  }

  return {
    didMutate,
    completedCount: completedJobIds.length,
    completedJobIds,
    cityRows: workingCities
  };
}

// ---------------------------------------------------------------------------
// 2. Execute Authoritative Expansion & Founding Commands Inside Locked Transaction
// ---------------------------------------------------------------------------
export async function executeAuthoritativeExpansionCommandInTx(client, {
  campaignRow,
  playerRow,
  cityRows,
  type,
  scope,
  payload,
  simTimeMs
}) {
  const campaignId = campaignRow.campaign_id;
  const playerId = playerRow.player_id;

  const worldRow = await ensureCampaignWorldInitialized(client, campaignRow);
  await ensureCityFootprintClaimsBackfilled(client, campaignId);

  const ownedUnitsRes = await client.query(
    `SELECT * FROM world_units
     WHERE campaign_id = $1 AND owner_player_id = $2 AND alive = TRUE
     ORDER BY unit_id ASC
     FOR UPDATE`,
    [campaignId, playerId]
  );
  const ownedUnits = ownedUnitsRes.rows.slice();
  const workingCities = cityRows.slice();

  await ensurePlayerWorldInitialized(client, {
    campaignRow,
    playerId,
    worldRow,
    ownedCities: workingCities,
    ownedUnits
  });

  const nextEventSeqRef = { value: Number(playerRow.next_event_seq || 1) };
  const nextJobSeqRef = { value: Number(playerRow.next_job_seq || 1) };
  let nextUnitSeq = Number(playerRow.next_unit_seq || 1);

  const reject = (code, reason) => ({ ok: false, code: code || COMMAND_ERROR_CODES.PRECONDITION_FAILED, reason, data: null });

  // -------------------------------------------------------------------------
  // A. CMD_RECRUIT_SETTLER
  // -------------------------------------------------------------------------
  if (type === COMMAND_TYPES.RECRUIT_SETTLER) {
    const targetCityId = (scope && scope.cityId) || (payload && payload.cityId) || null;
    if (!targetCityId) {
      return reject(COMMAND_ERROR_CODES.INVALID_SCOPE, 'scope.cityId is required for CMD_RECRUIT_SETTLER.');
    }
    const cityRow = workingCities.find((c) => c.city_id === targetCityId);
    if (!cityRow) {
      return reject(COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH, `Actor does not own city "${targetCityId}".`);
    }

    const ruleState = _buildRuleStateFromRows({ campaignRow, playerRow, cityRows: workingCities, unitRows: ownedUnits, simTimeMs });
    const cityObj = ruleState.world.cities[cityRow.city_id];
    const adm = evaluateSettlerRecruitmentAdmission(ruleState, cityObj, playerId);
    if (!adm.eligible) {
      return reject(COMMAND_ERROR_CODES.PRECONDITION_FAILED, adm.reason || 'Settler recruitment requirements are not met.');
    }

    const rq = Array.isArray(cityRow.recruitment_queue) ? cityRow.recruitment_queue.slice() : [];
    const qId = 'settler_rec_' + crypto.randomBytes(6).toString('hex');
    const unitName = _sanitizeDisplayName(payload && payload.unitName, 'Pioneer Settler');

    const queueItem = {
      queueItemId: qId,
      itemKind: 'expansion_unit',
      unitType: 'settler',
      expansionRole: 'settler',
      ownerPlayerId: playerId,
      cityId: cityRow.city_id,
      unitName,
      durationMs: SETTLER_RECRUIT_DURATION_MS || 14400000,
      status: 'queued',
      blockedReason: null,
      paid: false,
      populationConsumed: 0,
      lockedCost: null,
      lockedDurationMs: null,
      otherCommitmentsAtStart: null,
      jobId: null,
      startSimTimeMs: null,
      dueSimTimeMs: null
    };

    rq.push(queueItem);
    cityRow.recruitment_queue = rq;

    const actRes = await _activateNextSettlerRecruitInTx(client, {
      campaignRow,
      playerRow,
      cityRow,
      allCityRows: workingCities,
      unitRows: ownedUnits,
      simTimeMs,
      nextJobSeqRef,
      nextEventSeqRef
    });

    await client.query(
      `UPDATE cities
       SET stockpile = $3::jsonb,
           population = $4::jsonb,
           recruitment_queue = $5::jsonb,
           version = version + 1
       WHERE campaign_id = $1 AND city_id = $2`,
      [campaignId, cityRow.city_id, JSON.stringify(cityRow.stockpile), JSON.stringify(cityRow.population), JSON.stringify(cityRow.recruitment_queue)]
    );
    cityRow.version = Number(cityRow.version || 1) + 1;

    const hasBlockedAfterRecruit = _computePlayerHasBlockedQueueHeadFromRows(playerRow, workingCities);
    await client.query(
      `UPDATE campaign_players
       SET next_event_seq = $3,
           next_job_seq = $4,
           has_blocked_queue_head = $5,
           version = version + 1
       WHERE campaign_id = $1 AND player_id = $2`,
      [campaignId, playerId, nextEventSeqRef.value, nextJobSeqRef.value, hasBlockedAfterRecruit]
    );
    playerRow.next_event_seq = nextEventSeqRef.value;
    playerRow.next_job_seq = nextJobSeqRef.value;
    playerRow.has_blocked_queue_head = hasBlockedAfterRecruit;
    playerRow.version = Number(playerRow.version || 1) + 1;

    return {
      ok: true,
      code: 'OK',
      reason: null,
      cityId: cityRow.city_id,
      data: {
        cityId: cityRow.city_id,
        queueItem: cityRow.recruitment_queue.find((q) => q.queueItemId === qId) || queueItem,
        stockpile: cityRow.stockpile,
        population: cityRow.population
      }
    };
  }

  // -------------------------------------------------------------------------
  // B. CMD_CANCEL_RECRUITMENT (Expansion Settler Branch Only)
  // -------------------------------------------------------------------------
  if (type === COMMAND_TYPES.CANCEL_RECRUITMENT) {
    const targetCityId = (scope && scope.cityId) || (payload && payload.cityId) || null;
    if (!targetCityId) {
      return reject(COMMAND_ERROR_CODES.INVALID_SCOPE, 'scope.cityId is required for CMD_CANCEL_RECRUITMENT.');
    }
    const cityRow = workingCities.find((c) => c.city_id === targetCityId);
    if (!cityRow) {
      return reject(COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH, `Actor does not own city "${targetCityId}".`);
    }
    const rq = Array.isArray(cityRow.recruitment_queue) ? cityRow.recruitment_queue.slice() : [];
    if (rq.length === 0) {
      return reject(COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'No queued recruitment item to cancel.');
    }

    const qId = payload && payload.queueItemId ? String(payload.queueItemId) : null;
    const idx = qId
      ? rq.findIndex((q) => q && q.queueItemId === qId)
      : rq.length - 1;
    if (idx === -1) {
      return reject(COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'Recruitment item not found.');
    }

    const targetItem = rq[idx];
    if (!isExpansionRecruitmentJob(targetItem)) {
      const removedHero = rq.splice(idx, 1)[0];
      cityRow.recruitment_queue = rq;
      const cancelHeroRes = await cancelHeroRecruitmentItemInTx(client, {
        campaignId,
        playerId,
        cityRow,
        removed: removedHero,
        simTimeMs,
        nextEventSeqRef
      });
      const actRes = await _activateNextSettlerRecruitInTx(client, {
        campaignRow,
        playerRow,
        cityRow,
        allCityRows: workingCities,
        unitRows: ownedUnits,
        simTimeMs,
        nextJobSeqRef,
        nextEventSeqRef
      });
      if (actRes && actRes.changed) {
        await client.query(
          `UPDATE cities
           SET stockpile = $3::jsonb,
               population = $4::jsonb,
               recruitment_queue = $5::jsonb,
               version = version + 1
           WHERE campaign_id = $1 AND city_id = $2`,
          [
            campaignId,
            cityRow.city_id,
            JSON.stringify(cityRow.stockpile || {}),
            JSON.stringify(cityRow.population || {}),
            JSON.stringify(cityRow.recruitment_queue || [])
          ]
        );
      }
      const hasBlockedNext = _computePlayerHasBlockedQueueHeadFromRows(playerRow, workingCities);
      const updHeroCancel = await client.query(
        `UPDATE campaign_players
         SET next_event_seq = $3, next_job_seq = $4, has_blocked_queue_head = $5, version = version + 1
         WHERE campaign_id = $1 AND player_id = $2
         RETURNING version`,
        [campaignId, playerId, nextEventSeqRef.value, nextJobSeqRef.value, hasBlockedNext]
      );
      if (updHeroCancel.rowCount > 0) playerRow.version = Number(updHeroCancel.rows[0].version);
      playerRow.next_event_seq = nextEventSeqRef.value;
      playerRow.next_job_seq = nextJobSeqRef.value;
      return {
        ok: true,
        code: COMMAND_ERROR_CODES.OK,
        data: {
          cityId: cityRow.city_id,
          cancelled: removedHero,
          refundRatio: cancelHeroRes.refundRatio,
          refundGold: cancelHeroRes.refundGold,
          refundFood: cancelHeroRes.refundFood,
          stockpile: cityRow.stockpile
        },
        events: cancelHeroRes.events || []
      };
    }

    const removed = rq.splice(idx, 1)[0];
    cityRow.recruitment_queue = rq;

    let refundRatio = 0;
    const eligibleResources = {};
    const refundedResources = {};
    const discardedResources = {};
    let accountingEntry = null;
    if (removed.status === 'training') {
      if (removed.jobId) {
        await client.query(
          `UPDATE scheduled_jobs
           SET status = 'cancelled', completed_at_sim_ms = $2
           WHERE job_id = $1 AND campaign_id = $3 AND owner_player_id = $4 AND status = 'pending'`,
          [removed.jobId, Math.floor(simTimeMs), campaignId, playerId]
        );
      }
      if (removed.paid && removed.lockedCost) {
        const elapsed = Math.max(0, simTimeMs - Number(removed.startSimTimeMs || simTimeMs));
        const totalDur = Math.max(1, Number(removed.lockedDurationMs || removed.durationMs || SETTLER_RECRUIT_DURATION_MS || 14400000));
        refundRatio = Math.max(0, Math.min(1, 1.0 - (elapsed / totalDur)));

        const caps = computeCityStorageCaps({
          buildings: cityRow.buildings || {},
          plots: cityRow.plots || []
        });
        const stock = Object.assign({}, cityRow.stockpile || {});
        const cKeys = Object.keys(removed.lockedCost);
        for (let i = 0; i < cKeys.length; i++) {
          const rk = cKeys[i];
          const rawAmt = Math.floor(Number(removed.lockedCost[rk] || 0) * refundRatio);
          if (rawAmt <= 0) continue;
          eligibleResources[rk] = rawAmt;
          const cap = Number(caps[rk] !== undefined ? caps[rk] : 1000000);
          const cur = Number(stock[rk] || 0);
          const room = Math.max(0, cap - cur);
          const credited = Math.min(rawAmt, room);
          const discarded = rawAmt - credited;
          if (credited > 0) {
            stock[rk] = cur + credited;
            refundedResources[rk] = credited;
          }
          if (discarded > 0) {
            discardedResources[rk] = discarded;
          }
        }
        cityRow.stockpile = stock;

        if (Object.keys(eligibleResources).length > 0) {
          const cityForAccounting = {
            id: cityRow.city_id,
            accountingLog: Array.isArray(cityRow.accounting_log) ? cityRow.accounting_log.slice() : []
          };
          accountingEntry = recordResourceAccounting(cityForAccounting, {
            reason: 'settler_recruit_cancel_refund',
            credited: refundedResources,
            discarded: discardedResources,
            jobId: removed.queueItemId,
            facilityId: 'meeting_hall'
          }, null, Math.floor(simTimeMs));
          cityRow.accounting_log = cityForAccounting.accountingLog;
        }
      }
    }
    // Population consumed at start (2 pop) is NOT refunded per MC-D1.3 rules.

    await _activateNextSettlerRecruitInTx(client, {
      campaignRow,
      playerRow,
      cityRow,
      allCityRows: workingCities,
      unitRows: ownedUnits,
      simTimeMs,
      nextJobSeqRef,
      nextEventSeqRef
    });

    await client.query(
      `UPDATE cities
       SET stockpile = $3::jsonb,
           population = $4::jsonb,
           recruitment_queue = $5::jsonb,
           accounting_log = $6::jsonb,
           version = version + 1
       WHERE campaign_id = $1 AND city_id = $2`,
      [
        campaignId,
        cityRow.city_id,
        JSON.stringify(cityRow.stockpile),
        JSON.stringify(cityRow.population),
        JSON.stringify(cityRow.recruitment_queue),
        JSON.stringify(Array.isArray(cityRow.accounting_log) ? cityRow.accounting_log : [])
      ]
    );
    cityRow.version = Number(cityRow.version || 1) + 1;

    if (accountingEntry) {
      await _appendPlayerEvent(client, {
        campaignId,
        playerId,
        nextEventSeqRef,
        topic: STREAM_TOPICS.RESOURCE_ACCOUNTING,
        simTimeMs,
        payload: {
          cityId: cityRow.city_id,
          reason: accountingEntry.reason,
          jobId: accountingEntry.jobId,
          facilityId: accountingEntry.facilityId,
          credited: accountingEntry.credited,
          discarded: accountingEntry.discarded
        }
      });
    }

    await _appendPlayerEvent(client, {
      campaignId,
      playerId,
      nextEventSeqRef,
      topic: STREAM_TOPICS.SETTLER_RECRUIT_CANCELLED,
      simTimeMs,
      payload: {
        cityId: cityRow.city_id,
        queueItemId: removed.queueItemId,
        unitName: removed.unitName,
        wasPaid: Boolean(removed.paid),
        refundRatio,
        eligible: eligibleResources,
        refunded: refundedResources,
        discarded: discardedResources
      }
    });

    const hasBlockedAfterCancel = _computePlayerHasBlockedQueueHeadFromRows(playerRow, workingCities);
    await client.query(
      `UPDATE campaign_players
       SET next_event_seq = $3,
           next_job_seq = $4,
           has_blocked_queue_head = $5,
           version = version + 1
       WHERE campaign_id = $1 AND player_id = $2`,
      [campaignId, playerId, nextEventSeqRef.value, nextJobSeqRef.value, hasBlockedAfterCancel]
    );
    playerRow.next_event_seq = nextEventSeqRef.value;
    playerRow.next_job_seq = nextJobSeqRef.value;
    playerRow.has_blocked_queue_head = hasBlockedAfterCancel;
    playerRow.version = Number(playerRow.version || 1) + 1;

    return {
      ok: true,
      code: 'OK',
      reason: null,
      cityId: cityRow.city_id,
      data: {
        cancelled: true,
        cityId: cityRow.city_id,
        queueItemId: removed.queueItemId,
        refundRatio,
        eligible: eligibleResources,
        refunded: refundedResources,
        discarded: discardedResources,
        populationRefunded: 0
      }
    };
  }

  // -------------------------------------------------------------------------
  // C. CMD_FOUND_CITY (Starter First-City & Scheduled Expansion Establishment)
  // -------------------------------------------------------------------------
  if (type === COMMAND_TYPES.FOUND_CITY) {
    const reqUnitId = payload && payload.unitId ? String(payload.unitId) : null;
    const unit = reqUnitId
      ? ownedUnits.find((u) => u && u.unit_id === reqUnitId && u.alive)
      : ownedUnits.find((u) => u && u.unit_type === 'settler' && u.alive);

    if (!unit || unit.unit_type !== 'settler') {
      return reject(COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'Selected unit cannot found a city.');
    }

    const isExpansionFounding = Boolean(unit.is_expansion_unit === true || workingCities.length >= 1);

    if (isExpansionFounding) {
      if (unit.status === 'marching' || unit.status === 'returning') {
        return reject(COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'Settler must arrive at destination before initiating city establishment.');
      }
      if (unit.status === 'establishing') {
        return reject(COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'Settler is already establishing a city on this footprint.');
      }

      const fpCheck = await _validateFootprintInDb(client, {
        campaignId,
        worldRow,
        x: Number(unit.x),
        y: Number(unit.y),
        playerId,
        claimingUnitId: unit.unit_id
      });
      if (!fpCheck.ok) {
        return reject(COMMAND_ERROR_CODES.PRECONDITION_FAILED, fpCheck.reason);
      }

      const requestedCityName = _sanitizeDisplayName(payload && payload.cityName, 'Bastion ' + (workingCities.length + 1));
      const dur = CITY_ESTABLISHMENT_DURATION_MS || 3600000;
      const dueMs = Math.floor(simTimeMs + dur);
      const claimId = 'claim_est_' + unit.unit_id;
      const estJobId = 'establish_' + crypto.randomBytes(6).toString('hex');

      // Atomic territory reservation via world_footprint_tiles PK (campaign_id, x, y)
      await client.query('SAVEPOINT sp_claim_est');
      await client.query(
        `INSERT INTO world_footprint_claims (
           campaign_id, claim_id, claim_kind, owner_player_id, unit_id,
           center_x, center_y, footprint_radius, city_name, job_id, start_sim_time_ms, due_sim_time_ms
         ) VALUES ($1, $2, 'establishment', $3, $4, $5, $6, 0, $7, $8, $9, $10)
         ON CONFLICT (campaign_id, claim_id) DO NOTHING`,
        [campaignId, claimId, playerId, unit.unit_id, fpCheck.x, fpCheck.y, requestedCityName, estJobId, Math.floor(simTimeMs), dueMs]
      );
      const tileClaimRes = await client.query(
        `INSERT INTO world_footprint_tiles (campaign_id, x, y, claim_id, owner_player_id)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (campaign_id, x, y) DO NOTHING
         RETURNING claim_id`,
        [campaignId, fpCheck.x, fpCheck.y, claimId, playerId]
      );
      if (tileClaimRes.rowCount === 0) {
        await client.query('ROLLBACK TO SAVEPOINT sp_claim_est');
        await client.query('RELEASE SAVEPOINT sp_claim_est');
        return reject(COMMAND_ERROR_CODES.PRECONDITION_FAILED, `Footprint (${fpCheck.x}, ${fpCheck.y}) is already claimed by another city or active establishment.`);
      }
      await client.query('RELEASE SAVEPOINT sp_claim_est');

      const jobSeq = nextJobSeqRef.value;
      nextJobSeqRef.value += 1;
      await client.query(
        `INSERT INTO scheduled_jobs (
           job_id, campaign_id, owner_player_id, city_id, job_type, queue_item_id,
           due_sim_time_ms, seq, status, payload
         ) VALUES ($1, $2, $3, '', $4, $5, $6, $7, 'pending', $8::jsonb)`,
        [
          estJobId,
          campaignId,
          playerId,
          CITY_ESTABLISHMENT_JOB_TYPE,
          unit.unit_id,
          dueMs,
          jobSeq,
          JSON.stringify({
            unitId: unit.unit_id,
            ownerPlayerId: playerId,
            x: fpCheck.x,
            y: fpCheck.y,
            claimId,
            claimKey: fpCheck.claimKey,
            cityName: requestedCityName,
            startSimTimeMs: Math.floor(simTimeMs)
          })
        ]
      );

      const estPlan = {
        x: fpCheck.x,
        y: fpCheck.y,
        claimId,
        claimKey: fpCheck.claimKey,
        cityName: requestedCityName,
        jobId: estJobId,
        startSimTimeMs: Math.floor(simTimeMs),
        dueSimTimeMs: dueMs,
        durationMs: dur
      };
      await client.query(
        `UPDATE world_units
         SET status = 'establishing', march_plan = NULL, establishment_plan = $3::jsonb, version = version + 1
         WHERE campaign_id = $1 AND unit_id = $2`,
        [campaignId, unit.unit_id, JSON.stringify(estPlan)]
      );

      await _appendPlayerEvent(client, {
        campaignId,
        playerId,
        nextEventSeqRef,
        topic: STREAM_TOPICS.CITY_ESTABLISHMENT_STARTED,
        simTimeMs,
        payload: {
          unitId: unit.unit_id,
          ownerPlayerId: playerId,
          cityName: requestedCityName,
          x: fpCheck.x,
          y: fpCheck.y,
          claimKey: fpCheck.claimKey,
          durationMs: dur,
          dueSimTimeMs: dueMs
        }
      });

      await client.query(
        `UPDATE campaign_players
         SET next_event_seq = $3, next_job_seq = $4, version = version + 1
         WHERE campaign_id = $1 AND player_id = $2`,
        [campaignId, playerId, nextEventSeqRef.value, nextJobSeqRef.value]
      );
      playerRow.next_event_seq = nextEventSeqRef.value;
      playerRow.next_job_seq = nextJobSeqRef.value;
      playerRow.version = Number(playerRow.version || 1) + 1;

      return {
        ok: true,
        code: 'OK',
        reason: null,
        data: {
          establishing: true,
          unitId: unit.unit_id,
          x: fpCheck.x,
          y: fpCheck.y,
          claimId,
          claimKey: fpCheck.claimKey,
          cityName: requestedCityName,
          durationMs: dur,
          dueSimTimeMs: dueMs
        }
      };
    }

    // Starter First-City Founding (0 cities owned, non-expansion starter settler)
    const fpFirst = await _validateFootprintInDb(client, {
      campaignId,
      worldRow,
      x: Number(unit.x),
      y: Number(unit.y),
      playerId,
      claimingUnitId: null
    });
    if (!fpFirst.ok) {
      return reject(COMMAND_ERROR_CODES.PRECONDITION_FAILED, fpFirst.reason);
    }

    const newCityId = 'city_' + crypto.randomBytes(6).toString('hex');
    const claimId = 'claim_city_' + newCityId;
    const requestedName = _sanitizeDisplayName(payload && payload.cityName, 'Oakhaven Bastion');

    // Atomic territory reservation via world_footprint_tiles PK
    await client.query('SAVEPOINT sp_claim_first');
    await client.query(
      `INSERT INTO world_footprint_claims (
         campaign_id, claim_id, claim_kind, owner_player_id, city_id,
         center_x, center_y, footprint_radius, city_name, start_sim_time_ms
       ) VALUES ($1, $2, 'city', $3, $4, $5, $6, 0, $7, $8)`,
      [campaignId, claimId, playerId, newCityId, fpFirst.x, fpFirst.y, requestedName, Math.floor(simTimeMs)]
    );
    const tileRes = await client.query(
      `INSERT INTO world_footprint_tiles (campaign_id, x, y, claim_id, owner_player_id)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (campaign_id, x, y) DO NOTHING
       RETURNING claim_id`,
      [campaignId, fpFirst.x, fpFirst.y, claimId, playerId]
    );
    if (tileRes.rowCount === 0) {
      await client.query('ROLLBACK TO SAVEPOINT sp_claim_first');
      await client.query('RELEASE SAVEPOINT sp_claim_first');
      return reject(COMMAND_ERROR_CODES.PRECONDITION_FAILED, `Footprint (${fpFirst.x}, ${fpFirst.y}) is already claimed by another city or establishment.`);
    }
    await client.query('RELEASE SAVEPOINT sp_claim_first');

    // Cancel any active march job on the starter settler
    if (unit.march_plan && unit.march_plan.activeJobId) {
      await client.query(
        `UPDATE scheduled_jobs SET status = 'cancelled', completed_at_sim_ms = $2
         WHERE job_id = $1 AND campaign_id = $3 AND owner_player_id = $4 AND status = 'pending'`,
        [unit.march_plan.activeJobId, Math.floor(simTimeMs), campaignId, playerId]
      );
    }

    // Consume starter settler
    await client.query(
      `UPDATE world_units
       SET alive = FALSE, status = 'settled', march_plan = NULL, establishment_plan = NULL, version = version + 1
       WHERE campaign_id = $1 AND unit_id = $2`,
      [campaignId, unit.unit_id]
    );
    const remainingUnits = ownedUnits.filter((u) => u.unit_id !== unit.unit_id);

    // First-city starting conditions (matches commandBus.js:613-664 exactly)
    const baseStock = playerRow.realm_stockpile || { wood: 50, stone: 50, food: 100, gold: 50, water: 30, ore: 0, ingots: 0 };
    const firstStockpile = {
      wood: Number(baseStock.wood || 0) + 40,
      stone: Number(baseStock.stone || 0) + 40,
      food: Number(baseStock.food || 0) + 50,
      gold: Number(baseStock.gold || 0) + 25,
      water: Number(baseStock.water || 0) + 30,
      ore: Number(baseStock.ore || 0) + 15,
      ingots: Number(baseStock.ingots || 0)
    };
    const firstPlots = createDefaultCityPlots(newCityId);
    const firstPop = { current: 5, max: 10, growthProgress: 0, starving: false, starveTicks: 0 };
    const firstStorageMeta = {
      storage: { id: 'city_storage_' + newCityId, name: requestedName + ' Vault Storage', capacity: 200, items: [] },
      provisions: { potions: 2, recalls: 1 },
      gems: { ruby: 1, emerald: 1, sapphire: 0, topaz: 0, void_diamond: 0 }
    };

    const insCityRes = await client.query(
      `INSERT INTO cities (
         city_id, campaign_id, owner_player_id, name, x, y, level, founded_at_sim_ms,
         stockpile, buildings, plots, population, economy_carry, crafting_queue,
         recruitment_queue, troop_training_queue, troop_groups, accounting_log, storage_meta,
         vault_storage, provisions, gems
       ) VALUES (
         $1, $2, $3, $4, $5, $6, 1, $7,
         $8::jsonb, '{"meeting_hall":1}'::jsonb, $9::jsonb, $10::jsonb, $11::jsonb, '[]'::jsonb,
         '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, $12::jsonb,
         $13::jsonb, $14::jsonb, $15::jsonb
       )
       RETURNING *`,
      [
        newCityId,
        campaignId,
        playerId,
        requestedName,
        fpFirst.x,
        fpFirst.y,
        Math.floor(simTimeMs),
        JSON.stringify(firstStockpile),
        JSON.stringify(firstPlots),
        JSON.stringify(firstPop),
        JSON.stringify({
          productionCarry: { wood: 0, stone: 0, food: 0, gold: 0, water: 0, ore: 0 },
          sustenanceCarry: { food: 0, water: 0 }
        }),
        JSON.stringify(firstStorageMeta),
        JSON.stringify(firstStorageMeta.storage),
        JSON.stringify(firstStorageMeta.provisions),
        JSON.stringify(firstStorageMeta.gems)
      ]
    );
    workingCities.push(insCityRes.rows[0]);

    // Grant one-time ACC-01 initial accelerator package if not already granted
    const accRes = await _grantInitialAcceleratorEntitlementIfEligible(client, {
      campaignId,
      playerId,
      simTimeMs,
      nextEventSeqRef
    });

    // Reveal radius-5 city vision
    await refreshPlayerVisibilityInTx(client, {
      campaignRow,
      playerId,
      worldRow,
      ownedCities: workingCities,
      ownedUnits: remainingUnits,
      simTimeMs
    });

    await _appendPlayerEvent(client, {
      campaignId,
      playerId,
      nextEventSeqRef,
      topic: STREAM_TOPICS.CITY_FOUNDED,
      simTimeMs,
      payload: {
        cityId: newCityId,
        cityName: requestedName,
        x: fpFirst.x,
        y: fpFirst.y,
        foundedByUnitId: unit.unit_id,
        isExpansionCity: false
      }
    });

    // Zero out transferred realm_stockpile and advance version
    await client.query(
      `UPDATE campaign_players
       SET realm_stockpile = '{"wood":0,"stone":0,"food":0,"gold":0,"water":0,"ore":0,"ingots":0}'::jsonb,
           next_event_seq = $3,
           version = version + 1
       WHERE campaign_id = $1 AND player_id = $2`,
      [campaignId, playerId, nextEventSeqRef.value]
    );
    playerRow.next_event_seq = nextEventSeqRef.value;
    playerRow.version = Number(playerRow.version || 1) + 1;

    return {
      ok: true,
      code: 'OK',
      reason: null,
      cityId: newCityId,
      data: {
        establishing: false,
        cityId: newCityId,
        cityName: requestedName,
        x: fpFirst.x,
        y: fpFirst.y,
        initialAcceleratorGranted: Boolean(accRes.granted)
      }
    };
  }

  // -------------------------------------------------------------------------
  // D. CMD_CANCEL_CITY_ESTABLISHMENT
  // -------------------------------------------------------------------------
  if (type === COMMAND_TYPES.CANCEL_CITY_ESTABLISHMENT) {
    const reqUnitId = payload && payload.unitId ? String(payload.unitId) : null;
    const unit = reqUnitId
      ? ownedUnits.find((u) => u && u.unit_id === reqUnitId && u.alive)
      : ownedUnits.find((u) => u && u.status === 'establishing' && u.alive);

    if (!unit) {
      return reject(COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'Settler unit not found.');
    }
    if (unit.status !== 'establishing' || !unit.establishment_plan) {
      return reject(COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'Settler is not currently establishing a city.');
    }

    const plan = unit.establishment_plan;
    if (plan.jobId) {
      await client.query(
        `UPDATE scheduled_jobs
         SET status = 'cancelled', completed_at_sim_ms = $2
         WHERE job_id = $1 AND campaign_id = $3 AND owner_player_id = $4 AND status = 'pending'`,
        [plan.jobId, Math.floor(simTimeMs), campaignId, playerId]
      );
    }

    await client.query(
      `DELETE FROM world_footprint_claims
       WHERE campaign_id = $1 AND claim_kind = 'establishment' AND unit_id = $2`,
      [campaignId, unit.unit_id]
    );

    await client.query(
      `UPDATE world_units
       SET status = 'idle', establishment_plan = NULL, version = version + 1
       WHERE campaign_id = $1 AND unit_id = $2`,
      [campaignId, unit.unit_id]
    );

    await _appendPlayerEvent(client, {
      campaignId,
      playerId,
      nextEventSeqRef,
      topic: STREAM_TOPICS.CITY_ESTABLISHMENT_CANCELLED,
      simTimeMs,
      payload: {
        unitId: unit.unit_id,
        ownerPlayerId: playerId,
        x: Number(unit.x),
        y: Number(unit.y),
        claimKey: plan.claimKey || null
      }
    });

    await client.query(
      `UPDATE campaign_players
       SET next_event_seq = $3, version = version + 1
       WHERE campaign_id = $1 AND player_id = $2`,
      [campaignId, playerId, nextEventSeqRef.value]
    );
    playerRow.next_event_seq = nextEventSeqRef.value;
    playerRow.version = Number(playerRow.version || 1) + 1;

    return {
      ok: true,
      code: 'OK',
      reason: null,
      data: {
        cancelled: true,
        unitId: unit.unit_id,
        x: Number(unit.x),
        y: Number(unit.y)
      }
    };
  }

  // -------------------------------------------------------------------------
  // E. CMD_RESPAWN_SETTLER (Zero-City Pioneer Recovery Only)
  // -------------------------------------------------------------------------
  if (type === COMMAND_TYPES.RESPAWN_SETTLER) {
    if (workingCities.length > 0) {
      return reject(COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'Cannot respawn starter settler after a city has been established.');
    }
    const existingAlive = ownedUnits.find((u) => u && u.unit_type === 'settler' && u.alive);
    if (existingAlive) {
      return reject(COMMAND_ERROR_CODES.PRECONDITION_FAILED, 'Pioneer Settler is still active on the Overworld.');
    }

    const width = Number(worldRow.width);
    const height = Number(worldRow.height);
    const tiles = worldRow.terrain_grid;
    let spawnX = Number(worldRow.spawn_x);
    let spawnY = Number(worldRow.spawn_y);
    if (!isOverworldTilePassable({ width, height, tiles }, spawnX, spawnY)) {
      outer: for (let r = 1; r <= 8; r++) {
        for (let dy = -r; dy <= r; dy++) {
          for (let dx = -r; dx <= r; dx++) {
            const nx = spawnX + dx;
            const ny = spawnY + dy;
            if (isInOverworldBounds({ width, height }, nx, ny) && isOverworldTilePassable({ width, height, tiles }, nx, ny)) {
              spawnX = nx;
              spawnY = ny;
              break outer;
            }
          }
        }
      }
    }

    const settlerArch = UNIT_ARCHETYPES.settler || { name: 'Pioneer Settler Caravan', shortName: 'Settler', maxHp: 100, visionRadius: 4 };
    const unitSeq = nextUnitSeq;
    nextUnitSeq += 1;
    const unitId = 'unit_settler_' + playerId + '_' + unitSeq + '_' + crypto.randomBytes(3).toString('hex');

    const insRes = await client.query(
      `INSERT INTO world_units (
         campaign_id, unit_id, owner_player_id, origin_city_id, unit_type, is_expansion_unit,
         name, short_name, x, y, hp, max_hp, vision_radius, speed_multiplier, status, alive
       ) VALUES ($1, $2, $3, NULL, 'settler', FALSE, $4, $5, $6, $7, $8, $9, $10, 1.0, 'idle', TRUE)
       RETURNING *`,
      [
        campaignId,
        unitId,
        playerId,
        settlerArch.name || 'Pioneer Settler Caravan',
        settlerArch.shortName || 'Settler',
        spawnX,
        spawnY,
        settlerArch.maxHp || 100,
        settlerArch.maxHp || 100,
        settlerArch.visionRadius || 4
      ]
    );
    ownedUnits.push(insRes.rows[0]);

    await refreshPlayerVisibilityInTx(client, {
      campaignRow,
      playerId,
      worldRow,
      ownedCities: workingCities,
      ownedUnits,
      simTimeMs
    });

    await client.query(
      `UPDATE campaign_players
       SET next_unit_seq = $3, next_event_seq = $4, version = version + 1
       WHERE campaign_id = $1 AND player_id = $2`,
      [campaignId, playerId, nextUnitSeq, nextEventSeqRef.value]
    );
    playerRow.next_unit_seq = nextUnitSeq;
    playerRow.next_event_seq = nextEventSeqRef.value;
    playerRow.version = Number(playerRow.version || 1) + 1;

    return {
      ok: true,
      code: 'OK',
      reason: null,
      data: {
        respawned: true,
        unitId,
        x: spawnX,
        y: spawnY
      }
    };
  }

  return reject(COMMAND_ERROR_CODES.PRIVILEGE_DENIED, 'Unsupported expansion command: ' + type);
}
