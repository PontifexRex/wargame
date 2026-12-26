// Authoritative Transactional Command Executor (MCF-03 / AT-F04.1)
// Executes explicitly allowlisted construction commands via shared appCommandRouter & engine rules
// inside a PostgreSQL transaction with deterministic lock ordering, idempotency receipts,
// overdue job reconciliation, bounded deadlock/serialization retries, and recipient-scoped outbox events.

import crypto from 'node:crypto';
import { COMMAND_TYPES } from '../../src/wargame/constants.js';
import {
  COMMAND_DOMAINS,
  ACTOR_ROLES,
  COMMAND_ERROR_CODES,
  REMOTE_HTTP_AUTHORITATIVE_COMMANDS,
  createTrustedExecutionContext
} from '../../src/core/commandContract.js';
import { createAppCommandRouter } from '../../src/core/appCommandRouter.js';
import { projectCityView, projectOwnedCitiesSummary, projectPlayerInventory, projectPlayerProgressionSummary } from '../../src/core/stateProjection.js';
import { dispatchWargameCommand } from '../../src/wargame/engine/commandBus.js';
import { syncAllCityBuildQueueMirrors } from '../../src/wargame/engine/state.js';
import { hydrateScopedUnitOfWork, diffScheduledJobs, syncResearchScheduledJobs, syncTrainingScheduledJobs } from './hydration.js';
import {
  reconcilePlayerEconomyAndJobs,
  computeHasBlockedConstructionHead,
  computeHasBlockedQueueHead
} from './economyReconciler.js';
import {
  OVERWORLD_MOVEMENT_COMMANDS,
  UNIT_MARCH_STEP_JOB_TYPE,
  reconcileDueMarchJobsInTx,
  executeAuthoritativeMovementCommandInTx
} from './overworldMovementService.js';
import {
  EXPANSION_COMMANDS,
  SETTLER_RECRUIT_JOB_TYPE,
  CITY_ESTABLISHMENT_JOB_TYPE,
  reconcileDueExpansionJobsInTx,
  executeAuthoritativeExpansionCommandInTx,
  buildPlayerExpansionSummaryFromRows
} from './expansionService.js';
import {
  ARMY_COMMAND_TYPES,
  ARMY_OBJECTIVE_JOB_TYPE,
  executeArmyCommandInTx
} from './armyService.js';
import {
  HERO_RECRUIT_JOB_TYPE,
  HERO_LIFECYCLE_COMMANDS,
  executeHeroLifecycleCommandInTx,
  hydrateHeroRow,
  dehydrateHeroObj,
  hydratePartyRow,
  getCityVaultFromRow,
  getCityProvisionsFromRow,
  getCityGemsFromRow
} from './heroService.js';
import { isHeroPresentAtCity } from '../../src/wargame/data/buildings.js';
import { computeHeroDerivedStats } from '../../src/core/heroStats.js';
import { buildAuthoritativeOverworldProjection } from './worldService.js';
import { evaluatePlayerTasksInTx, executeClaimTaskRewardInTx } from './taskService.js';
import { executeStrategicAbilityCommandInTx } from './strategicAbilityService.js';
import {
  enterPracticeHallInTx,
  resetPracticeHallInTx,
  exitPracticeHallInTx
} from './practiceSessionService.js';

const PRACTICE_HALL_COMMANDS = new Set([
  COMMAND_TYPES.ENTER_PRACTICE_HALL,
  COMMAND_TYPES.EXIT_PRACTICE_HALL,
  COMMAND_TYPES.RESET_PRACTICE_HALL
]);

const HERO_TRAINING_COMMANDS = new Set([
  COMMAND_TYPES.START_HERO_TRAINING,
  COMMAND_TYPES.CANCEL_HERO_TRAINING,
  COMMAND_TYPES.REMOVE_QUEUED_HERO_TRAINING,
  COMMAND_TYPES.REORDER_HERO_TRAINING_QUEUE
]);

const HERO_SERVICE_UOW_COMMANDS = new Set([
  COMMAND_TYPES.EQUIP_HERO_ITEM,
  COMMAND_TYPES.UNEQUIP_HERO_ITEM,
  COMMAND_TYPES.AUTO_EQUIP_HERO,
  COMMAND_TYPES.ASSIGN_HERO_QUICK_SLOT,
  COMMAND_TYPES.CLEAR_HERO_QUICK_SLOT,
  COMMAND_TYPES.SWAP_HERO_QUICK_SLOTS,
  COMMAND_TYPES.DEPOSIT_TO_CITY_STORAGE,
  COMMAND_TYPES.WITHDRAW_FROM_CITY_STORAGE,
  COMMAND_TYPES.DUMP_HERO_BAG_TO_CITY,
  COMMAND_TYPES.BREW_PROVISION,
  COMMAND_TYPES.TRANSFER_CITY_PROVISION,
  COMMAND_TYPES.FORGE_EQUIPMENT,
  COMMAND_TYPES.TEMPER_EQUIPMENT,
  COMMAND_TYPES.PUNCH_SOCKET,
  COMMAND_TYPES.SOCKET_CITY_GEM,
  COMMAND_TYPES.UNSOCKET_CITY_GEM,
  COMMAND_TYPES.MARKET_BUY_EQUIPMENT,
  COMMAND_TYPES.MARKET_LIQUIDATE_ITEM,
  COMMAND_TYPES.TOGGLE_ITEM_LOCK
]);

function _buildHeroesProjectionFromState(world) {
  return {
    heroes: Array.isArray(world && world.heroes) ? world.heroes : [],
    parties: Array.isArray(world && world.parties) ? world.parties : [],
    roster: (world && world.roster) ? world.roster : { maxHeroes: 3, overallLeaderHeroId: null }
  };
}

function _buildHeroesProjectionFromRows(playerRow, heroRows, partyRows) {
  const heroes = (Array.isArray(heroRows) ? heroRows : []).map(hydrateHeroRow).filter(Boolean);
  const parties = (Array.isArray(partyRows) ? partyRows : []).map(hydratePartyRow).filter(Boolean);
  const rm = (playerRow && playerRow.roster_meta && typeof playerRow.roster_meta === 'object') ? playerRow.roster_meta : {};
  return {
    heroes,
    parties,
    roster: {
      maxHeroes: Math.max(1, Number(rm.maxHeroes || 3)),
      overallLeaderHeroId: rm.overallLeaderHeroId || (heroes.length > 0 ? heroes[0].id : null)
    }
  };
}

export const REMOTE_HTTP_CONSTRUCTION_ALLOWLIST = REMOTE_HTTP_AUTHORITATIVE_COMMANDS;

const FORBIDDEN_AUTHORITY_KEYS = new Set([
  'actor', 'accountId', 'memberships', '_auth', 'role', 'actorRole',
  'trustedContext', 'allowPrivilegedCommands', 'permissions', 'capabilities',
  'isDevOperator', 'isAdmin',
  'simTimeMs', 'timestamp', 'clock', 'seed', 'rng', 'storage'
]);

const ALLOWED_TOP_KEYS = new Set(['idempotencyKey', 'type', 'scope', 'payload']);
const ALLOWED_SCOPE_KEYS = new Set(['cityId', 'heroId']);
const ALLOWED_PAYLOAD_KEYS_BY_TYPE = {
  [COMMAND_TYPES.QUEUE_BUILDING]: new Set(['plotIndex', 'buildingId', 'cityId']),
  [COMMAND_TYPES.CANCEL_BUILDING]: new Set(['queueItemId', 'cityId']),
  [COMMAND_TYPES.REORDER_BUILDING_QUEUE]: new Set(['queueItemId', 'direction', 'targetIndex']),
  [COMMAND_TYPES.DEMOLISH_BUILDING]: new Set(['plotIndex', 'cityId', 'confirmDemolition', 'confirmedSnapshot']),
  [COMMAND_TYPES.CONFIRM_DEMOLISH_COMPLETION]: new Set(['queueItemId', 'plotIndex', 'cityId', 'confirmedSnapshot']),
  [COMMAND_TYPES.MOVE_BUILDING]: new Set(['fromPlotIndex', 'toPlotIndex', 'cityId']),
  [COMMAND_TYPES.USE_ACCELERATOR]: new Set(['targetType', 'targetJobId', 'items', 'allowExcess', 'cityId']),
  [COMMAND_TYPES.ACADEMY_STUDY_SESSION]: new Set(['cityId']),
  [COMMAND_TYPES.START_RESEARCH]: new Set(['researchItemId', 'cityId']),
  [COMMAND_TYPES.PAUSE_RESEARCH]: new Set(['researchItemId']),
  [COMMAND_TYPES.RESUME_RESEARCH]: new Set(['researchItemId']),
  [COMMAND_TYPES.CANCEL_RESEARCH]: new Set(['researchItemId']),
  [COMMAND_TYPES.REORDER_RESEARCH_QUEUE]: new Set(['fromIdx', 'toIdx']),
  [COMMAND_TYPES.QUEUE_CRAFTING]: new Set(['recipeId', 'batches', 'quantity', 'cityId']),
  [COMMAND_TYPES.CANCEL_CRAFTING]: new Set(['queueItemId', 'cityId']),
  [COMMAND_TYPES.REORDER_CRAFTING_QUEUE]: new Set(['queueItemId', 'direction', 'targetIndex', 'cityId']),
  [COMMAND_TYPES.TRAIN_TROOPS]: new Set(['troopDefId', 'quantity', 'level', 'cityId']),
  [COMMAND_TYPES.CANCEL_TROOP_TRAINING]: new Set(['queueItemId', 'cityId']),
  [COMMAND_TYPES.UPGRADE_TROOPS]: new Set(['troopDefId', 'fromLevel', 'toLevel', 'quantity', 'cityId']),
  [COMMAND_TYPES.CANCEL_TROOP_UPGRADE]: new Set(['queueItemId', 'cityId']),
  [COMMAND_TYPES.DISBAND_TROOPS]: new Set(['troopDefId', 'level', 'quantity', 'troopGroupId', 'cityId']),
  [COMMAND_TYPES.ORDER_UNIT_MARCH]: new Set(['unitId', 'targetX', 'targetY', 'intent']),
  [COMMAND_TYPES.STEP_UNIT_ADJACENT]: new Set(['unitId', 'hexDir', 'dx', 'dy']),
  [COMMAND_TYPES.CANCEL_UNIT_MARCH]: new Set(['unitId']),
  [COMMAND_TYPES.RECRUIT_SETTLER]: new Set(['cityId', 'unitName']),
  [COMMAND_TYPES.CANCEL_RECRUITMENT]: new Set(['cityId', 'queueItemId']),
  [COMMAND_TYPES.FOUND_CITY]: new Set(['unitId', 'cityName']),
  [COMMAND_TYPES.CANCEL_CITY_ESTABLISHMENT]: new Set(['unitId']),
  [COMMAND_TYPES.RESPAWN_SETTLER]: new Set([]),
  [COMMAND_TYPES.DEPLOY_ARMY]: new Set(['homeCityId', 'targetX', 'targetY', 'stayDeployed', 'troops', 'targetId']),
  [COMMAND_TYPES.REDIRECT_ARMY]: new Set(['armyId', 'targetX', 'targetY', 'stayDeployed', 'targetId']),
  [COMMAND_TYPES.RETURN_ARMY_HOME]: new Set(['armyId']),
  [COMMAND_TYPES.SET_ARMY_RETURN_POLICY]: new Set(['armyId', 'stayDeployed']),
  // AT-F04.5A: Heroes, Parties, Equipment, Quick Slots, Vault, Blacksmith, Apothecary & Merchant
  [COMMAND_TYPES.RECRUIT_HERO]: new Set(['cityId', 'classId', 'heroName']),
  [COMMAND_TYPES.DISMISS_HERO]: new Set(['cityId', 'heroId', 'confirmCancelTraining']),
  [COMMAND_TYPES.SET_OVERALL_LEADER]: new Set(['heroId']),
  [COMMAND_TYPES.ASSIGN_HERO_TO_PARTY]: new Set(['heroId', 'partyId', 'cityId']),
  [COMMAND_TYPES.EQUIP_HERO_ITEM]: new Set(['heroId', 'itemUid']),
  [COMMAND_TYPES.UNEQUIP_HERO_ITEM]: new Set(['heroId', 'slot']),
  [COMMAND_TYPES.AUTO_EQUIP_HERO]: new Set(['heroId']),
  [COMMAND_TYPES.ASSIGN_HERO_QUICK_SLOT]: new Set(['heroId', 'contextId', 'slotIndex', 'kind', 'id', 'itemId', 'abilityId']),
  [COMMAND_TYPES.CLEAR_HERO_QUICK_SLOT]: new Set(['heroId', 'contextId', 'slotIndex']),
  [COMMAND_TYPES.SWAP_HERO_QUICK_SLOTS]: new Set(['heroId', 'contextId', 'idxA', 'idxB']),
  [COMMAND_TYPES.DEPOSIT_TO_CITY_STORAGE]: new Set(['cityId', 'heroId', 'itemUid']),
  [COMMAND_TYPES.WITHDRAW_FROM_CITY_STORAGE]: new Set(['cityId', 'heroId', 'itemUid']),
  [COMMAND_TYPES.DUMP_HERO_BAG_TO_CITY]: new Set(['cityId', 'heroId']),
  [COMMAND_TYPES.BREW_PROVISION]: new Set(['cityId', 'kind']),
  [COMMAND_TYPES.TRANSFER_CITY_PROVISION]: new Set(['cityId', 'heroId', 'kind', 'quantity', 'direction']),
  [COMMAND_TYPES.FORGE_EQUIPMENT]: new Set(['cityId', 'slot']),
  [COMMAND_TYPES.TEMPER_EQUIPMENT]: new Set(['cityId', 'source', 'itemUid', 'heroId']),
  [COMMAND_TYPES.PUNCH_SOCKET]: new Set(['cityId', 'itemUid']),
  [COMMAND_TYPES.SOCKET_CITY_GEM]: new Set(['cityId', 'itemUid', 'gemId']),
  [COMMAND_TYPES.UNSOCKET_CITY_GEM]: new Set(['cityId', 'itemUid']),
  [COMMAND_TYPES.MARKET_BUY_EQUIPMENT]: new Set(['cityId', 'merchantId', 'itemId', 'inventoryTarget', 'heroId']),
  [COMMAND_TYPES.MARKET_LIQUIDATE_ITEM]: new Set(['cityId', 'merchantId', 'itemUid', 'inventoryTarget', 'heroId']),
  [COMMAND_TYPES.TOGGLE_ITEM_LOCK]: new Set(['cityId', 'inventoryTarget', 'heroId', 'itemUid']),
  // AT-F04.5B: Guided Tasks & Overworld Strategic Abilities
  [COMMAND_TYPES.CLAIM_TASK_REWARD]: new Set(['taskId', 'cityId']),
  [COMMAND_TYPES.USE_STRATEGIC_ABILITY]: new Set(['abilityId', 'unitId', 'targetItemUid']),
  // AT-F04.6A: Authoritative Hero Training & Practice Hall (progress is intentionally excluded from EXIT_PRACTICE_HALL)
  [COMMAND_TYPES.START_HERO_TRAINING]: new Set(['heroId', 'trainingDefinitionId', 'courseId', 'cityId', 'allowPending']),
  [COMMAND_TYPES.CANCEL_HERO_TRAINING]: new Set(['heroId', 'trainingDefinitionId', 'courseId', 'queueEntryId', 'cityId']),
  [COMMAND_TYPES.REMOVE_QUEUED_HERO_TRAINING]: new Set(['heroId', 'trainingDefinitionId', 'courseId', 'queueEntryId']),
  [COMMAND_TYPES.REORDER_HERO_TRAINING_QUEUE]: new Set(['fromIdx', 'toIdx']),
  [COMMAND_TYPES.ENTER_PRACTICE_HALL]: new Set(['heroId', 'courseId', 'cityId', 'returnFacilityId', 'returnPlotIndex']),
  [COMMAND_TYPES.EXIT_PRACTICE_HALL]: new Set(['sessionId', 'heroId', 'courseId', 'expectedVersion']),
  [COMMAND_TYPES.RESET_PRACTICE_HALL]: new Set(['sessionId', 'heroId', 'courseId', 'expectedVersion'])
};

function _hasNestedForbiddenKey(obj, depth) {
  if (!obj || typeof obj !== 'object' || depth > 8) return null;
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) {
      const f = _hasNestedForbiddenKey(obj[i], depth + 1);
      if (f) return f;
    }
    return null;
  }
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i++) {
    if (FORBIDDEN_AUTHORITY_KEYS.has(keys[i])) return keys[i];
    const nested = _hasNestedForbiddenKey(obj[keys[i]], depth + 1);
    if (nested) return nested;
  }
  return null;
}

function _canonicalStringify(val) {
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return '[' + val.map(_canonicalStringify).join(',') + ']';
  const keys = Object.keys(val).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + _canonicalStringify(val[k])).join(',') + '}';
}

export function computeCanonicalPayloadHash(type, scope, payload) {
  return crypto.createHash('sha256').update(_canonicalStringify({ type, scope: scope || {}, payload: payload || {} })).digest('hex');
}

export function validateRemoteCommandEnvelope(rawBody) {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return { ok: false, httpStatus: 400, code: COMMAND_ERROR_CODES.MALFORMED_REQUEST, reason: 'Request body must be a JSON object.' };
  }
  const forbidden = _hasNestedForbiddenKey(rawBody, 0);
  if (forbidden) {
    return { ok: false, httpStatus: 403, code: COMMAND_ERROR_CODES.FORGED_AUTHORITY_IN_REQUEST, reason: 'Forbidden authority or host-owned field in request: "' + forbidden + '".' };
  }
  const topKeys = Object.keys(rawBody);
  for (let i = 0; i < topKeys.length; i++) {
    if (!ALLOWED_TOP_KEYS.has(topKeys[i])) {
      return { ok: false, httpStatus: 400, code: COMMAND_ERROR_CODES.MALFORMED_REQUEST, reason: 'Unknown request field: "' + topKeys[i] + '".' };
    }
  }
  const idempotencyKey = typeof rawBody.idempotencyKey === 'string' ? rawBody.idempotencyKey.trim() : '';
  if (!idempotencyKey || idempotencyKey.length < 8 || idempotencyKey.length > 128) {
    return { ok: false, httpStatus: 400, code: COMMAND_ERROR_CODES.MALFORMED_REQUEST, reason: 'idempotencyKey must be a string between 8 and 128 characters.' };
  }
  const type = typeof rawBody.type === 'string' ? rawBody.type.trim() : '';
  if (!type) {
    return { ok: false, httpStatus: 400, code: COMMAND_ERROR_CODES.MALFORMED_REQUEST, reason: 'Command type is required.' };
  }
  if (!REMOTE_HTTP_CONSTRUCTION_ALLOWLIST.has(type)) {
    return { ok: false, httpStatus: 403, code: COMMAND_ERROR_CODES.PRIVILEGE_DENIED, reason: 'Command "' + type + '" is not enabled on the remote construction endpoint.' };
  }
  const scope = rawBody.scope !== undefined ? rawBody.scope : {};
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) {
    return { ok: false, httpStatus: 400, code: COMMAND_ERROR_CODES.INVALID_SCOPE, reason: 'scope must be an object.' };
  }
  for (const sk of Object.keys(scope)) {
    if (!ALLOWED_SCOPE_KEYS.has(sk)) {
      return { ok: false, httpStatus: 400, code: COMMAND_ERROR_CODES.INVALID_SCOPE, reason: 'Unknown scope field: "' + sk + '".' };
    }
    if (scope[sk] !== undefined && (typeof scope[sk] !== 'string' || !scope[sk].trim() || scope[sk].length > 128)) {
      return { ok: false, httpStatus: 400, code: COMMAND_ERROR_CODES.INVALID_SCOPE, reason: 'Invalid scope.' + sk + ' value.' };
    }
  }
  const payload = rawBody.payload !== undefined ? rawBody.payload : {};
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, httpStatus: 400, code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'payload must be an object.' };
  }
  const allowedPayload = ALLOWED_PAYLOAD_KEYS_BY_TYPE[type];
  for (const pk of Object.keys(payload)) {
    if (!allowedPayload.has(pk)) {
      return { ok: false, httpStatus: 400, code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'Unknown payload field "' + pk + '" for ' + type + '.' };
    }
  }
  if (type === COMMAND_TYPES.QUEUE_BUILDING) {
    if (!scope.cityId) {
      return { ok: false, httpStatus: 400, code: COMMAND_ERROR_CODES.INVALID_SCOPE, reason: 'scope.cityId is required for CMD_QUEUE_BUILDING.' };
    }
    if (typeof payload.plotIndex !== 'number' || !Number.isInteger(payload.plotIndex) || payload.plotIndex < 0 || payload.plotIndex >= 64) {
      return { ok: false, httpStatus: 400, code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'payload.plotIndex must be an integer in [0, 63].' };
    }
    if (typeof payload.buildingId !== 'string' || !payload.buildingId.trim() || payload.buildingId.length > 64) {
      return { ok: false, httpStatus: 400, code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'payload.buildingId must be a non-empty string.' };
    }
  }
  if (type === COMMAND_TYPES.CANCEL_BUILDING) {
    if (typeof payload.queueItemId !== 'string' || !payload.queueItemId.trim()) {
      return { ok: false, httpStatus: 400, code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'payload.queueItemId is required for CMD_CANCEL_BUILDING.' };
    }
  }
  if (type === COMMAND_TYPES.REORDER_BUILDING_QUEUE) {
    if (typeof payload.queueItemId !== 'string' || !payload.queueItemId.trim()) {
      return { ok: false, httpStatus: 400, code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'payload.queueItemId is required for CMD_REORDER_BUILDING_QUEUE.' };
    }
  }
  if (type === COMMAND_TYPES.DEMOLISH_BUILDING) {
    if (!scope.cityId) {
      return { ok: false, httpStatus: 400, code: COMMAND_ERROR_CODES.INVALID_SCOPE, reason: 'scope.cityId is required for CMD_DEMOLISH_BUILDING.' };
    }
    if (typeof payload.plotIndex !== 'number' || !Number.isInteger(payload.plotIndex) || payload.plotIndex < 0 || payload.plotIndex >= 64) {
      return { ok: false, httpStatus: 400, code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'payload.plotIndex must be an integer in [0, 63].' };
    }
  }
  if (type === COMMAND_TYPES.CONFIRM_DEMOLISH_COMPLETION) {
    if (!scope.cityId) {
      return { ok: false, httpStatus: 400, code: COMMAND_ERROR_CODES.INVALID_SCOPE, reason: 'scope.cityId is required for CMD_CONFIRM_DEMOLISH_COMPLETION.' };
    }
  }
  if (type === COMMAND_TYPES.MOVE_BUILDING) {
    if (!scope.cityId) {
      return { ok: false, httpStatus: 400, code: COMMAND_ERROR_CODES.INVALID_SCOPE, reason: 'scope.cityId is required for CMD_MOVE_BUILDING.' };
    }
    if (typeof payload.fromPlotIndex !== 'number' || !Number.isInteger(payload.fromPlotIndex) || payload.fromPlotIndex < 0 || payload.fromPlotIndex >= 64 ||
        typeof payload.toPlotIndex !== 'number' || !Number.isInteger(payload.toPlotIndex) || payload.toPlotIndex < 0 || payload.toPlotIndex >= 64) {
      return { ok: false, httpStatus: 400, code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'fromPlotIndex and toPlotIndex must be integers in [0, 63].' };
    }
  }
  if (type === COMMAND_TYPES.USE_ACCELERATOR) {
    if (typeof payload.targetType !== 'string' || !payload.targetType.trim()) {
      return { ok: false, httpStatus: 400, code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'payload.targetType is required for CMD_USE_ACCELERATOR.' };
    }
    if (typeof payload.targetJobId !== 'string' || !payload.targetJobId.trim()) {
      return { ok: false, httpStatus: 400, code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'payload.targetJobId is required for CMD_USE_ACCELERATOR.' };
    }
    if (!Array.isArray(payload.items) || payload.items.length === 0 || payload.items.length > 32) {
      return { ok: false, httpStatus: 400, code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'payload.items must be a non-empty array (max 32).' };
    }
    if (payload.allowExcess !== undefined && typeof payload.allowExcess !== 'boolean') {
      return { ok: false, httpStatus: 400, code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'payload.allowExcess must be a boolean.' };
    }
  }
  if (type === COMMAND_TYPES.TRANSFER_CITY_PROVISION) {
    if (payload.direction !== 'to_hero' && payload.direction !== 'to_city') {
      return { ok: false, httpStatus: 400, code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'payload.direction must be explicitly "to_hero" or "to_city".' };
    }
  }
  return { ok: true, idempotencyKey, type, scope, payload };
}

// Reconcile overdue economy ticks + scheduled jobs for the already-locked player & cities
// inside the current transaction at their true effective timestamps (deterministic order).
export function reconcileOverduePlayerJobsInUnitOfWork(uow, currentSimTimeMs, options = {}) {
  return reconcilePlayerEconomyAndJobs(uow, currentSimTimeMs, options);
}

// Persist all mutated aggregates, scheduled_jobs diff, and recipient-scoped player_events atomically
export async function persistUnitOfWorkChanges(client, {
  campaignId,
  playerRow,
  cityRows,
  heroRows = [],
  uow,
  completedJobIds,
  preserveAccrualCursor = false
}) {
  const playerId = playerRow.player_id;
  const events = uow.eventStream.getEventsSince(0);
  let nextEventSeq = Number(playerRow.next_event_seq || 1);
  let lastEventSeq = nextEventSeq - 1;

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const seq = nextEventSeq++;
    lastEventSeq = seq;
    await client.query(
      `INSERT INTO player_events (campaign_id, recipient_player_id, event_seq, topic, sim_time_ms, payload)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [campaignId, playerId, seq, ev.topic, Number(ev.simTimeMs || 0), JSON.stringify(ev.payload || {})]
    );
  }

  // Diff scheduled_jobs (exclude jobs completed in this tx from being marked cancelled)
  const completedSet = new Set((completedJobIds || []).map((c) => c.jobId));
  for (let i = 0; i < (completedJobIds || []).length; i++) {
    const cj = completedJobIds[i];
    await client.query(
      `UPDATE scheduled_jobs SET status = 'completed', completed_at_sim_ms = $2 WHERE job_id = $1 AND status = 'pending'`,
      [cj.jobId, cj.completedAtSimMs]
    );
  }

  const jobDiff = diffScheduledJobs(uow.initialJobIds, uow.scheduler, campaignId, playerId, Number(playerRow.next_job_seq || 1));
  for (let i = 0; i < jobDiff.cancelledJobIds.length; i++) {
    const cid = jobDiff.cancelledJobIds[i];
    if (completedSet.has(cid)) continue;
    await client.query(
      `UPDATE scheduled_jobs SET status = 'cancelled' WHERE job_id = $1 AND status = 'pending'`,
      [cid]
    );
  }
  for (let i = 0; i < jobDiff.upsertJobs.length; i++) {
    const uj = jobDiff.upsertJobs[i];
    await client.query(
      `INSERT INTO scheduled_jobs (job_id, campaign_id, owner_player_id, city_id, job_type, queue_item_id, due_sim_time_ms, seq, status, payload)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', $9::jsonb)
       ON CONFLICT (job_id) DO UPDATE
         SET status = 'pending',
             seq = EXCLUDED.seq,
             completed_at_sim_ms = NULL,
             due_sim_time_ms = EXCLUDED.due_sim_time_ms,
             payload = EXCLUDED.payload`,
      [uj.jobId, uj.campaignId, uj.ownerPlayerId, uj.cityId, uj.jobType, uj.queueItemId, uj.dueSimTimeMs, uj.seq, JSON.stringify(uj.payload)]
    );
  }

  // Persist player aggregate (construction queue, progression, tasks, economy cursors, blocked-head flag, event/job seqs, version)
  const nextPlayerQueue = (uow.state.world.constructionQueues && uow.state.world.constructionQueues[playerId]) || [];
  const nextLastAccrual = preserveAccrualCursor
    ? Number(playerRow.last_accrual_sim_ms || 0)
    : Math.max(Number(playerRow.last_accrual_sim_ms || 0), Number(uow.state.world.clock.simTimeMs || 0));
  const nextResTick = preserveAccrualCursor
    ? Number(playerRow.next_resource_tick_ms || 5000)
    : Number(uow.state.world.clock.nextResourceTickMs || (((Math.floor(nextLastAccrual / 5000) + 1) * 5000)));
  const hasBlockedHead = computeHasBlockedConstructionHead(uow, playerId);
  const hasBlockedQueueHead = computeHasBlockedQueueHead(uow, playerId);
  const nextPlayerStats = Object.assign(
    { skirmishesWon: 0, expeditionsBanked: 0, troopsTrained: 0, heroesRecruited: 0, totalUnitSteps: 0 },
    playerRow.player_stats || {},
    (uow.state.world && uow.state.world.stats) ? uow.state.world.stats : {}
  );
  playerRow.player_stats = nextPlayerStats;

  const pUpd = await client.query(
    `UPDATE campaign_players
     SET construction_queue = $3::jsonb,
         progression = $4::jsonb,
         tasks = $5::jsonb,
         next_event_seq = $6,
         next_job_seq = $7,
         last_accrual_sim_ms = $8,
         next_resource_tick_ms = $9,
         has_blocked_construction_head = $10,
         has_blocked_queue_head = $11,
         player_stats = $12::jsonb,
         version = version + 1
     WHERE campaign_id = $1 AND player_id = $2
     RETURNING version`,
    [
      campaignId,
      playerId,
      JSON.stringify(nextPlayerQueue),
      JSON.stringify(uow.state.world.progression || {}),
      JSON.stringify(uow.state.world.tasks || {}),
      nextEventSeq,
      jobDiff.nextJobSeq,
      nextLastAccrual,
      nextResTick,
      hasBlockedHead,
      hasBlockedQueueHead,
      JSON.stringify(nextPlayerStats)
    ]
  );

  // Keep in-memory playerRow cursors synchronized so post-UoW same-tx evaluators never reuse stale event/job seqs
  playerRow.next_event_seq = nextEventSeq;
  playerRow.next_job_seq = jobDiff.nextJobSeq;
  if (pUpd.rowCount > 0 && pUpd.rows[0].version !== undefined) {
    playerRow.version = Number(pUpd.rows[0].version);
  }

  // Persist player_inventory_stacks changes (all-or-nothing, CHECK quantity >= 0)
  const liveStacks = (uow.state.world.player && uow.state.world.player.inventoryStacks) || {};
  const stackKeys = Object.keys(liveStacks);
  for (let i = 0; i < stackKeys.length; i++) {
    const sk = liveStacks[stackKeys[i]];
    if (!sk || !sk.itemKey) continue;
    await client.query(
      `INSERT INTO player_inventory_stacks (campaign_id, player_id, item_key, item_type, category, duration_sec, quantity, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
       ON CONFLICT (campaign_id, player_id, item_key)
       DO UPDATE SET quantity = EXCLUDED.quantity, updated_at = NOW()
       WHERE player_inventory_stacks.quantity <> EXCLUDED.quantity`,
      [campaignId, playerId, sk.itemKey, sk.itemType || 'accelerator', sk.category, Number(sk.durationSec), Number(sk.quantity || 0)]
    );
  }

  // Persist each locked city owned by this player (only bump version for cities that actually changed)
  const allLiveTroopGroups = Array.isArray(uow.state.world.troopGroups) ? uow.state.world.troopGroups : [];
  const updatedCityVersions = {};
  for (let i = 0; i < cityRows.length; i++) {
    const orig = cityRows[i];
    const live = uow.state.world.cities[orig.city_id];
    if (!live) continue;
    const boundedLog = Array.isArray(live.accountingLog) ? live.accountingLog.slice(-50) : [];
    const nextStockpile = JSON.stringify(live.stockpile || {});
    const nextBuildings = JSON.stringify(live.buildings || {});
    const nextPlots = JSON.stringify(live.plots || []);
    const nextPop = JSON.stringify(live.population || {});
    const nextCraftQ = JSON.stringify(Array.isArray(live.craftingQueue) ? live.craftingQueue : []);
    const nextTroopQ = JSON.stringify(Array.isArray(live.troopTrainingQueue) ? live.troopTrainingQueue : []);
    const cityTroops = allLiveTroopGroups.filter((g) => g && g.locationId === orig.city_id && (!g.locationType || g.locationType === 'barracks') && (g.count || 0) > 0);
    const nextTroopGroups = JSON.stringify(cityTroops);
    const nextLog = JSON.stringify(boundedLog);
    const nextVault = JSON.stringify(live.storage || getCityVaultFromRow(orig));
    const nextProvisions = JSON.stringify(live.provisions || getCityProvisionsFromRow(orig));
    const nextGems = JSON.stringify(live.gems || getCityGemsFromRow(orig));
    const origVault = JSON.stringify(getCityVaultFromRow(orig));
    const origProvisions = JSON.stringify(getCityProvisionsFromRow(orig));
    const origGems = JSON.stringify(getCityGemsFromRow(orig));
    const nextCarry = JSON.stringify({
      productionCarry: live.productionCarry || {},
      sustenanceCarry: live.sustenanceCarry || {}
    });
    const origCarry = JSON.stringify(orig.economy_carry || { productionCarry: {}, sustenanceCarry: {} });
    const changed =
      nextStockpile !== JSON.stringify(orig.stockpile || {}) ||
      nextBuildings !== JSON.stringify(orig.buildings || {}) ||
      nextPlots !== JSON.stringify(orig.plots || []) ||
      nextPop !== JSON.stringify(orig.population || {}) ||
      nextCraftQ !== JSON.stringify(orig.crafting_queue || []) ||
      nextTroopQ !== JSON.stringify(orig.troop_training_queue || []) ||
      nextTroopGroups !== JSON.stringify(orig.troop_groups || []) ||
      nextLog !== JSON.stringify(orig.accounting_log || []) ||
      nextVault !== origVault ||
      nextProvisions !== origProvisions ||
      nextGems !== origGems ||
      nextCarry !== origCarry ||
      Number(live.level || 1) !== Number(orig.level || 1);

    if (changed) {
      const cUpd = await client.query(
        `UPDATE cities
         SET level = $3,
             stockpile = $4::jsonb,
             buildings = $5::jsonb,
             plots = $6::jsonb,
             population = $7::jsonb,
             crafting_queue = $8::jsonb,
             troop_training_queue = $9::jsonb,
             troop_groups = $10::jsonb,
             accounting_log = $11::jsonb,
             economy_carry = $12::jsonb,
             vault_storage = $13::jsonb,
             provisions = $14::jsonb,
             gems = $15::jsonb,
             version = version + 1
         WHERE campaign_id = $1 AND city_id = $2
         RETURNING version`,
        [
          campaignId,
          orig.city_id,
          Number(live.level || 1),
          nextStockpile,
          nextBuildings,
          nextPlots,
          nextPop,
          nextCraftQ,
          nextTroopQ,
          nextTroopGroups,
          nextLog,
          nextCarry,
          nextVault,
          nextProvisions,
          nextGems
        ]
      );
      updatedCityVersions[orig.city_id] = Number(cUpd.rows[0].version);
    } else {
      updatedCityVersions[orig.city_id] = Number(orig.version);
    }
  }

  // Persist mutated player_heroes rows (equipment, bagGear, carriedPack, quickSlots, level/xp, etc.)
  const liveHeroes = Array.isArray(uow.state.world.heroes) ? uow.state.world.heroes : [];
  const origHeroById = new Map();
  for (let hi = 0; hi < (heroRows || []).length; hi++) {
    if (heroRows[hi] && heroRows[hi].hero_id) origHeroById.set(heroRows[hi].hero_id, heroRows[hi]);
  }
  for (let hi = 0; hi < liveHeroes.length; hi++) {
    const lh = liveHeroes[hi];
    if (!lh || !lh.id) continue;
    const origH = origHeroById.get(lh.id);
    if (!origH) continue;
    const deh = dehydrateHeroObj(lh);
    const nextHeroData = JSON.stringify(deh.hero_data);
    const origHeroData = JSON.stringify(origH.hero_data || {});
    if (
      nextHeroData !== origHeroData ||
      deh.level !== Number(origH.level || 1) ||
      deh.xp !== Number(origH.xp || 0) ||
      deh.bag_capacity !== Number(origH.bag_capacity || 16)
    ) {
      await client.query(
        `UPDATE player_heroes
         SET level = $3,
             xp = $4,
             bag_capacity = $5,
             hero_data = $6::jsonb,
             version = version + 1
         WHERE campaign_id = $1 AND hero_id = $2`,
        [campaignId, lh.id, deh.level, deh.xp, deh.bag_capacity, nextHeroData]
      );
      // Sync leader hero's derived maxHp onto active hero_party world_unit without granting free healing (hp clamped <= max_hp)
      const derivedStats = computeHeroDerivedStats(lh);
      const nextMaxHp = Math.max(1, Math.floor(Number((derivedStats && derivedStats.maxHp) || (lh.stats && lh.stats.maxHp) || 100)));
      await client.query(
        `UPDATE world_units
         SET max_hp = $3,
             hp = LEAST(hp, $3),
             version = version + 1
         WHERE campaign_id = $1 AND owner_player_id = $2
           AND unit_type = 'hero_party' AND alive = TRUE AND leader_hero_id = $4
           AND (max_hp <> $3 OR hp > $3)`,
        [campaignId, playerId, nextMaxHp, lh.id]
      );
    }
  }

  return {
    playerVersion: Number(pUpd.rows[0].version),
    cityVersions: updatedCityVersions,
    lastEventSeq: lastEventSeq
  };
}

function _isRetryablePgError(err) {
  return Boolean(err && (err.code === '40001' || err.code === '40P01'));
}

export async function executeAuthoritativeCommand({
  pool,
  serverClock,
  accountId,
  campaignId,
  rawBody,
  maxRetries = 3,
  injectFailureBeforeCommit = null
}) {
  const val = validateRemoteCommandEnvelope(rawBody);
  if (!val.ok) {
    return {
      httpStatus: val.httpStatus,
      body: { ok: false, code: val.code, reason: val.reason, data: null }
    };
  }

  const payloadHash = computeCanonicalPayloadHash(val.type, val.scope, val.payload);

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // 1. Lock actor's campaign_players row FIRST (Lock Order Step 1: player row)
      const playerRes = await client.query(
        `SELECT * FROM campaign_players
         WHERE campaign_id = $1 AND account_id = $2 AND status = 'active'
         FOR UPDATE`,
        [campaignId, accountId]
      );
      if (playerRes.rowCount === 0) {
        await client.query('ROLLBACK');
        return { httpStatus: 403, body: { ok: false, code: COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH, reason: 'Account does not have active membership in this campaign.', data: null } };
      }
      const playerRow = playerRes.rows[0];
      const playerId = playerRow.player_id;

      // 2. Load campaign with FOR SHARE after player lock (prevents stale pause/clock race)
      const campRes = await client.query('SELECT * FROM campaigns WHERE campaign_id = $1 FOR SHARE', [campaignId]);
      if (campRes.rowCount === 0) {
        await client.query('ROLLBACK');
        return { httpStatus: 403, body: { ok: false, code: COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH, reason: 'Campaign not found or access denied.', data: null } };
      }
      const campaignRow = campRes.rows[0];

      // 3. Check durable idempotency receipt (serialized under player row lock!)
      const recRes = await client.query(
        `SELECT * FROM command_receipts
         WHERE campaign_id = $1 AND account_id = $2 AND player_id = $3 AND idempotency_key = $4`,
        [campaignId, accountId, playerId, val.idempotencyKey]
      );

      // Lock actor's owned cities in deterministic city_id ASC order (Lock Order Step 3)
      const citiesRes = await client.query(
        `SELECT * FROM cities
         WHERE campaign_id = $1 AND owner_player_id = $2
         ORDER BY city_id ASC
         FOR UPDATE`,
        [campaignId, playerId]
      );
      const cityRows = citiesRes.rows;

      // Lock actor's owned heroes & parties in canonical order (cities -> player_heroes -> player_parties -> world_units)
      const heroesRes = await client.query(
        `SELECT * FROM player_heroes
         WHERE campaign_id = $1 AND owner_player_id = $2
         ORDER BY hero_id ASC
         FOR UPDATE`,
        [campaignId, playerId]
      );
      const heroRows = heroesRes.rows;
      const partiesRes = await client.query(
        `SELECT * FROM player_parties
         WHERE campaign_id = $1 AND owner_player_id = $2
         ORDER BY party_id ASC
         FOR UPDATE`,
        [campaignId, playerId]
      );
      const partyRows = partiesRes.rows;

      // Lock actor's active deployed field armies & hero parties in deterministic unit_id ASC order
      const activeUnitsRes = await client.query(
        `SELECT * FROM world_units
         WHERE campaign_id = $1 AND owner_player_id = $2
           AND alive = TRUE
           AND ((unit_type = 'army' AND reintegrated = FALSE) OR unit_type = 'hero_party')
         ORDER BY unit_id ASC
         FOR UPDATE`,
        [campaignId, playerId]
      );
      const activeArmyRows = activeUnitsRes.rows.filter((u) => u && u.unit_type === 'army');
      const activeHeroPartyRows = activeUnitsRes.rows.filter((u) => u && u.unit_type === 'hero_party');

      // Lock actor's inventory stacks in deterministic item_key ASC order (Lock Order Step 4)
      const invRes = await client.query(
        `SELECT * FROM player_inventory_stacks
         WHERE campaign_id = $1 AND player_id = $2
         ORDER BY item_key ASC
         FOR UPDATE`,
        [campaignId, playerId]
      );
      const entRes = await client.query(
        `SELECT * FROM player_entitlements
         WHERE campaign_id = $1 AND player_id = $2`,
        [campaignId, playerId]
      );

      // Lock actor's pending scheduled_jobs in deterministic order (Lock Order Step 5)
      // Exclude overworld, army, expansion, and hero recruitment jobs from city/progression UoW hydration
      const jobsRes = await client.query(
        `SELECT * FROM scheduled_jobs
         WHERE campaign_id = $1 AND owner_player_id = $2 AND status = 'pending'
           AND job_type NOT IN ($3, $4, $5, $6, $7)
         ORDER BY due_sim_time_ms ASC, seq ASC
         FOR UPDATE`,
        [campaignId, playerId, UNIT_MARCH_STEP_JOB_TYPE, ARMY_OBJECTIVE_JOB_TYPE, SETTLER_RECRUIT_JOB_TYPE, CITY_ESTABLISHMENT_JOB_TYPE, HERO_RECRUIT_JOB_TYPE]
      );
      const pendingJobRows = jobsRes.rows;

      const wallNowMs = serverClock.nowWallMs();
      const simTimeMs = serverClock.computeCampaignSimTimeMs(campaignRow, wallNowMs);
      const uow = hydrateScopedUnitOfWork({
        campaignRow,
        playerRow,
        cityRows,
        pendingJobRows,
        inventoryRows: invRes.rows,
        entitlementRows: entRes.rows,
        activeArmyRows,
        heroRows,
        partyRows,
        activeHeroPartyRows,
        simTimeMs,
        wallNowMs
      });

      const trustedCtx = createTrustedExecutionContext({
        accountId: accountId,
        playerId: playerId,
        role: ACTOR_ROLES.PLAYER,
        campaignId: campaignId,
        memberships: [playerId],
        allowPrivilegedCommands: false,
        remoteHost: true,
        allowLocalSinglePlayerFallback: false
      });

      // Handle idempotent replay / conflict BEFORE executing command
      if (recRes.rowCount > 0) {
        const existing = recRes.rows[0];
        if (existing.payload_sha256 !== payloadHash) {
          await client.query('ROLLBACK');
          return {
            httpStatus: 409,
            body: {
              ok: false,
              code: 'IDEMPOTENCY_CONFLICT',
              reason: 'Idempotency key was already used with a different command payload.',
              data: null
            }
          };
        }
        if (
          OVERWORLD_MOVEMENT_COMMANDS.has(val.type) ||
          EXPANSION_COMMANDS.has(val.type) ||
          ARMY_COMMAND_TYPES.has(val.type) ||
          HERO_LIFECYCLE_COMMANDS.has(val.type) ||
          val.type === COMMAND_TYPES.CLAIM_TASK_REWARD ||
          val.type === COMMAND_TYPES.USE_STRATEGIC_ABILITY
        ) {
          const freshOw = await buildAuthoritativeOverworldProjection(client, { campaignRow, playerId, simTimeMs });
          const freshUnitsRes = await client.query(
            'SELECT * FROM world_units WHERE campaign_id = $1 AND owner_player_id = $2 AND alive = TRUE ORDER BY unit_id ASC',
            [campaignId, playerId]
          );
          const freshCitiesProj = projectOwnedCitiesSummary(uow.state, trustedCtx);
          const freshInvProj = projectPlayerInventory(uow.state, trustedCtx);
          const targetCityId = val.scope.cityId || (existing.response_json && existing.response_json.cityId) || null;
          const freshCityProj = targetCityId ? projectCityView(uow.state, targetCityId, trustedCtx) : null;
          const expansionSummary = buildPlayerExpansionSummaryFromRows({
            campaignRow,
            playerRow,
            cityRows,
            unitRows: freshUnitsRes.rows,
            simTimeMs
          });
          await client.query('COMMIT');
          return {
            httpStatus: existing.status === 'accepted' ? 200 : 400,
            body: Object.assign({}, existing.response_json, {
              idempotentReplay: true,
              playerVersion: Number(playerRow.version || 1),
              simTimeMs,
              overworldProjection: freshOw,
              expansionSummary,
              heroesProjection: _buildHeroesProjectionFromState(uow.state.world),
              cityProjection: (freshCityProj && freshCityProj.ok) ? freshCityProj.data : null,
              ownedCitiesProjection: (freshCitiesProj && freshCitiesProj.ok) ? freshCitiesProj.data : null,
              inventoryProjection: (freshInvProj && freshInvProj.ok) ? freshInvProj.data : null,
              lastEventSeq: Number(playerRow.next_event_seq || 1) - 1
            })
          };
        }
        // Re-authorized identical replay: return stored outcome + fresh authorized projection
        const freshCitiesProj = projectOwnedCitiesSummary(uow.state, trustedCtx);
        const freshInvProj = projectPlayerInventory(uow.state, trustedCtx);
        const targetCityId = val.scope.cityId || (existing.response_json && existing.response_json.cityId) || null;
        const freshCityProj = targetCityId ? projectCityView(uow.state, targetCityId, trustedCtx) : null;
        const freshQueue = (uow.state.world.constructionQueues && uow.state.world.constructionQueues[playerId]) || [];
        const freshCityObj = (freshCityProj && freshCityProj.ok && freshCityProj.data && freshCityProj.data.city)
          ? Object.assign({}, freshCityProj.data.city, { buildings: Object.assign({}, (uow.state.world.cities[targetCityId] && uow.state.world.cities[targetCityId].buildings) || {}) })
          : null;
        const freshCitiesArr = (freshCitiesProj && freshCitiesProj.ok && freshCitiesProj.data && Array.isArray(freshCitiesProj.data.ownedCities))
          ? freshCitiesProj.data.ownedCities
          : [];
        const freshCityVersions = {};
        for (let ci = 0; ci < cityRows.length; ci++) {
          freshCityVersions[cityRows[ci].city_id] = Number(cityRows[ci].version || 1);
        }
        await client.query('COMMIT');
        return {
          httpStatus: existing.status === 'accepted' ? 200 : 400,
          body: Object.assign({}, existing.response_json, {
            idempotentReplay: true,
            playerVersion: Number(playerRow.version),
            cityVersions: freshCityVersions,
            simTimeMs: Number(uow.state.world.clock.simTimeMs || 0),
            cityProjection: (freshCityProj && freshCityProj.ok) ? freshCityProj.data : null,
            ownedCitiesProjection: (freshCitiesProj && freshCitiesProj.ok) ? freshCitiesProj.data : null,
            inventoryProjection: (freshInvProj && freshInvProj.ok) ? freshInvProj.data : null,
            heroesProjection: _buildHeroesProjectionFromState(uow.state.world),
            projection: {
              city: freshCityObj,
              cities: freshCitiesArr,
              playerBuildQueue: freshQueue,
              accelerators: (freshInvProj && freshInvProj.ok && freshInvProj.data) ? freshInvProj.data.accelerators : []
            },
            lastEventSeq: Number(playerRow.next_event_seq || 1) - 1
          })
        };
      }

      // Branch: Authoritative Field Army Commands (AT-F04.4A: Deploy, Redirect, Return Home, Return Policy)
      if (ARMY_COMMAND_TYPES.has(val.type)) {
        if (val.scope.cityId && !cityRows.some(c => c && c.city_id === val.scope.cityId)) {
          await client.query('ROLLBACK');
          return {
            httpStatus: 403,
            body: {
              ok: false,
              code: COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH,
              reason: 'Target city does not exist or is not owned by the authenticated player in this campaign.',
              data: null
            }
          };
        }
        if (!campaignRow.clock_paused) {
          const catchRes = await reconcileDueMarchJobsInTx(client, {
            campaignRow,
            playerRow,
            cityRows,
            simTimeMs
          });
          if (catchRes && catchRes.reachedTarget === false) {
            await client.query('COMMIT');
            return {
              httpStatus: 409,
              body: {
                ok: false,
                code: 'CATCHUP_IN_PROGRESS',
                reason: 'Multi-step army/movement catch-up batch persisted; retry command to complete reconciliation.',
                data: { completedSteps: catchRes.completedCount }
              }
            };
          }
        }
        const armyRes = await executeArmyCommandInTx(client, {
          campaignRow,
          playerRow,
          cityRows,
          cmdType: val.type,
          payload: val.payload,
          simTimeMs
        });
        if (!armyRes.ok) {
          const errCode = armyRes.code || COMMAND_ERROR_CODES.EXECUTION_REJECTED;
          const errReason = armyRes.reason || 'Field army command rejected.';
          const status = (errCode === COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH || errCode === COMMAND_ERROR_CODES.PRIVILEGE_DENIED) ? 403 : 400;
          if (armyRes.commitOnReject) {
            const rejCmdId = 'cmd_' + crypto.randomBytes(6).toString('hex');
            const rejResponseBase = {
              ok: false,
              code: errCode,
              reason: errReason,
              commandId: rejCmdId,
              type: val.type,
              data: null,
              events: armyRes.events || []
            };
            await client.query(
              `INSERT INTO command_receipts (
                 campaign_id, account_id, player_id, idempotency_key, command_id, command_type,
                 payload_sha256, status, outcome_code, response_json
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'rejected', $8, $9::jsonb)`,
              [campaignId, accountId, playerId, val.idempotencyKey, rejCmdId, val.type, payloadHash, errCode, JSON.stringify(rejResponseBase)]
            );
            await client.query('COMMIT');
            return {
              httpStatus: status,
              body: Object.assign({}, rejResponseBase, {
                idempotentReplay: false,
                playerVersion: Number(playerRow.version || 1),
                simTimeMs,
                lastEventSeq: Number(playerRow.next_event_seq || 1) - 1
              })
            };
          }
          await client.query('ROLLBACK');
          return {
            httpStatus: status,
            body: {
              ok: false,
              code: errCode,
              reason: errReason,
              data: null
            }
          };
        }
        if (typeof injectFailureBeforeCommit === 'function') {
          injectFailureBeforeCommit();
        }
        const commandId = 'cmd_' + crypto.randomBytes(6).toString('hex');
        const overworldProjection = await buildAuthoritativeOverworldProjection(client, {
          campaignRow,
          playerId,
          simTimeMs
        });
        const reloadedCitiesRes = await client.query(
          `SELECT * FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC`,
          [campaignId, playerId]
        );
        const reloadedArmiesRes = await client.query(
          `SELECT * FROM world_units
           WHERE campaign_id = $1 AND owner_player_id = $2 AND unit_type = 'army' AND alive = TRUE AND reintegrated = FALSE
           ORDER BY unit_id ASC`,
          [campaignId, playerId]
        );
        const postUow = hydrateScopedUnitOfWork({
          campaignRow,
          playerRow,
          cityRows: reloadedCitiesRes.rows,
          pendingJobRows,
          inventoryRows: invRes.rows,
          entitlementRows: entRes.rows,
          activeArmyRows: reloadedArmiesRes.rows,
          simTimeMs,
          wallNowMs
        });
        const affectedCityId = (armyRes.result && armyRes.result.homeCityId) || val.payload.homeCityId || val.scope.cityId || null;
        const freshCitiesProj = projectOwnedCitiesSummary(postUow.state, trustedCtx);
        const freshCityProj = affectedCityId ? projectCityView(postUow.state, affectedCityId, trustedCtx) : null;
        const responseBase = {
          ok: true,
          code: COMMAND_ERROR_CODES.OK,
          reason: null,
          commandId,
          type: val.type,
          cityId: affectedCityId,
          data: armyRes.result || null,
          events: armyRes.events || []
        };
        await client.query(
          `INSERT INTO command_receipts (
             campaign_id, account_id, player_id, idempotency_key, command_id, command_type,
             payload_sha256, status, outcome_code, response_json
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'accepted', $8, $9::jsonb)`,
          [campaignId, accountId, playerId, val.idempotencyKey, commandId, val.type, payloadHash, COMMAND_ERROR_CODES.OK, JSON.stringify(responseBase)]
        );
        await client.query('COMMIT');
        return {
          httpStatus: 200,
          body: Object.assign({}, responseBase, {
            idempotentReplay: false,
            playerVersion: Number(playerRow.version || 1),
            simTimeMs,
            clockPaused: Boolean(campaignRow.clock_paused),
            clockSpeedMultiplier: Number(campaignRow.clock_speed_multiplier || 1),
            overworldProjection,
            cityProjection: (freshCityProj && freshCityProj.ok) ? freshCityProj.data : null,
            ownedCitiesProjection: (freshCitiesProj && freshCitiesProj.ok) ? freshCitiesProj.data : null,
            lastEventSeq: Number(playerRow.next_event_seq || 1) - 1
          })
        };
      }

      // Branch: Authoritative Overworld Settler Movement Commands (AT-F04.3A)
      if (OVERWORLD_MOVEMENT_COMMANDS.has(val.type)) {
        if (val.payload.unitId !== undefined && (typeof val.payload.unitId !== 'string' || val.payload.unitId.length > 128)) {
          await client.query('ROLLBACK');
          return { httpStatus: 400, body: { ok: false, code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'unitId must be a string <= 128 chars.', data: null } };
        }
        if (val.payload.intent !== undefined && val.payload.intent !== 'move') {
          await client.query('ROLLBACK');
          return { httpStatus: 400, body: { ok: false, code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'Only intent "move" is supported.', data: null } };
        }
        if (val.type === COMMAND_TYPES.ORDER_UNIT_MARCH) {
          if (typeof val.payload.targetX !== 'number' || !Number.isInteger(val.payload.targetX) || typeof val.payload.targetY !== 'number' || !Number.isInteger(val.payload.targetY)) {
            await client.query('ROLLBACK');
            return { httpStatus: 400, body: { ok: false, code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'targetX and targetY must be integers.', data: null } };
          }
        }
        if (val.type === COMMAND_TYPES.STEP_UNIT_ADJACENT && val.payload.hexDir === undefined) {
          if (typeof val.payload.dx !== 'number' || !Number.isInteger(val.payload.dx) || typeof val.payload.dy !== 'number' || !Number.isInteger(val.payload.dy)) {
            await client.query('ROLLBACK');
            return { httpStatus: 400, body: { ok: false, code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'dx and dy must be integers when hexDir is omitted.', data: null } };
          }
        }
        if (!campaignRow.clock_paused) {
          const catchRes = await reconcileDueMarchJobsInTx(client, {
            campaignRow,
            playerRow,
            cityRows,
            simTimeMs
          });
          if (catchRes && catchRes.reachedTarget === false) {
            await client.query('COMMIT');
            return {
              httpStatus: 409,
              body: {
                ok: false,
                code: 'CATCHUP_IN_PROGRESS',
                reason: 'Multi-step movement catch-up batch persisted; retry command to complete reconciliation.',
                data: { completedSteps: catchRes.completedCount }
              }
            };
          }
        }
        const mvRes = await executeAuthoritativeMovementCommandInTx(client, {
          campaignRow,
          playerRow,
          cityRows,
          commandType: val.type,
          payload: val.payload,
          simTimeMs
        });
        if (!mvRes.ok) {
          await client.query('ROLLBACK');
          const status = (mvRes.code === COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH || mvRes.code === COMMAND_ERROR_CODES.PRIVILEGE_DENIED) ? 403 : 400;
          return {
            httpStatus: status,
            body: {
              ok: false,
              code: mvRes.code || COMMAND_ERROR_CODES.EXECUTION_REJECTED,
              reason: mvRes.reason || 'Movement command rejected.',
              data: null
            }
          };
        }
        if (typeof injectFailureBeforeCommit === 'function') {
          injectFailureBeforeCommit();
        }
        const commandId = 'cmd_' + crypto.randomBytes(6).toString('hex');
        const overworldProjection = await buildAuthoritativeOverworldProjection(client, {
          campaignRow,
          playerId,
          simTimeMs
        });
        const postMvHeroesRes = await client.query(
          'SELECT * FROM player_heroes WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY hero_id ASC',
          [campaignId, playerId]
        );
        const postMvPartiesRes = await client.query(
          'SELECT * FROM player_parties WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY party_id ASC',
          [campaignId, playerId]
        );
        const postMvCitiesRes = await client.query(
          'SELECT * FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC',
          [campaignId, playerId]
        );
        const postMvUow = hydrateScopedUnitOfWork({
          campaignRow,
          playerRow,
          cityRows: postMvCitiesRes.rows,
          pendingJobRows: [],
          inventoryRows: invRes.rows,
          entitlementRows: entRes.rows,
          heroRows: postMvHeroesRes.rows,
          partyRows: postMvPartiesRes.rows,
          simTimeMs,
          wallNowMs
        });
        const postMvOwnedCitiesProj = projectOwnedCitiesSummary(postMvUow.state, trustedCtx);
        const responseBase = {
          ok: true,
          code: COMMAND_ERROR_CODES.OK,
          reason: null,
          commandId,
          type: val.type,
          data: mvRes.data || null,
          events: mvRes.events || []
        };
        await client.query(
          `INSERT INTO command_receipts (
             campaign_id, account_id, player_id, idempotency_key, command_id, command_type,
             payload_sha256, status, outcome_code, response_json
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'accepted', $8, $9::jsonb)`,
          [campaignId, accountId, playerId, val.idempotencyKey, commandId, val.type, payloadHash, COMMAND_ERROR_CODES.OK, JSON.stringify(responseBase)]
        );
        await client.query('COMMIT');
        return {
          httpStatus: 200,
          body: Object.assign({}, responseBase, {
            idempotentReplay: false,
            playerVersion: Number(playerRow.version || 1),
            simTimeMs,
            clockPaused: Boolean(campaignRow.clock_paused),
            clockSpeedMultiplier: Number(campaignRow.clock_speed_multiplier || 1),
            overworldProjection,
            heroesProjection: _buildHeroesProjectionFromRows(playerRow, postMvHeroesRes.rows, postMvPartiesRes.rows),
            ownedCitiesProjection: (postMvOwnedCitiesProj && postMvOwnedCitiesProj.ok) ? postMvOwnedCitiesProj.data : null,
            lastEventSeq: Number(playerRow.next_event_seq || 1) - 1
          })
        };
      }

      // Branch: Authoritative Hero Lifecycle Commands (AT-F04.5A: Recruit, Dismiss, Set Leader, Assign Party)
      if (HERO_LIFECYCLE_COMMANDS.has(val.type)) {
        let workingCityRows = cityRows;
        if (!campaignRow.clock_paused) {
          const dueEco = reconcileOverduePlayerJobsInUnitOfWork(uow, simTimeMs);
          if (dueEco.didMutate) {
            await persistUnitOfWorkChanges(client, {
              campaignId,
              playerRow,
              cityRows: workingCityRows,
              heroRows,
              uow,
              completedJobIds: dueEco.completedJobIds
            });
            const reloadedCities = await client.query(
              'SELECT * FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC FOR UPDATE',
              [campaignId, playerId]
            );
            workingCityRows = reloadedCities.rows;
            const reloadedPlayer = await client.query(
              'SELECT * FROM campaign_players WHERE campaign_id = $1 AND player_id = $2 FOR UPDATE',
              [campaignId, playerId]
            );
            if (reloadedPlayer.rowCount > 0) Object.assign(playerRow, reloadedPlayer.rows[0]);
          }
          if (dueEco.reachedTarget === false) {
            await client.query('COMMIT');
            return {
              httpStatus: 409,
              body: {
                ok: false,
                code: 'CATCHUP_IN_PROGRESS',
                reason: 'Campaign economy catch-up batch persisted; retry command to complete reconciliation.',
                data: { reconciledUpToSimMs: dueEco.finalSimTimeMs, targetSimTimeMs: simTimeMs }
              }
            };
          }
          const marchCatch = await reconcileDueMarchJobsInTx(client, {
            campaignRow,
            playerRow,
            cityRows: workingCityRows,
            simTimeMs
          });
          if (marchCatch && marchCatch.reachedTarget === false) {
            await client.query('COMMIT');
            return {
              httpStatus: 409,
              body: {
                ok: false,
                code: 'CATCHUP_IN_PROGRESS',
                reason: 'Multi-step movement catch-up batch persisted; retry command to complete reconciliation.',
                data: { completedSteps: marchCatch.completedCount }
              }
            };
          }
          const expCatch = await reconcileDueExpansionJobsInTx(client, {
            campaignRow,
            playerRow,
            cityRows: workingCityRows,
            simTimeMs
          });
          if (expCatch && Array.isArray(expCatch.cityRows)) {
            workingCityRows = expCatch.cityRows;
          }
        }

        const heroRes = await executeHeroLifecycleCommandInTx(client, {
          campaignRow,
          playerRow,
          cityRows: workingCityRows,
          cmdType: val.type,
          scope: val.scope,
          payload: val.payload,
          simTimeMs
        });
        if (!heroRes.ok) {
          await client.query('ROLLBACK');
          const status = (heroRes.code === COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH || heroRes.code === COMMAND_ERROR_CODES.PRIVILEGE_DENIED) ? 403 : 400;
          return {
            httpStatus: status,
            body: {
              ok: false,
              code: heroRes.code || COMMAND_ERROR_CODES.EXECUTION_REJECTED,
              reason: heroRes.reason || 'Hero lifecycle command rejected.',
              data: null
            }
          };
        }
        if (typeof injectFailureBeforeCommit === 'function') {
          injectFailureBeforeCommit();
        }

        const freshPlayerRes = await client.query(
          'SELECT * FROM campaign_players WHERE campaign_id = $1 AND player_id = $2',
          [campaignId, playerId]
        );
        if (freshPlayerRes.rowCount > 0) Object.assign(playerRow, freshPlayerRes.rows[0]);
        const freshCitiesRes = await client.query(
          'SELECT * FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC',
          [campaignId, playerId]
        );
        const freshHeroesRes = await client.query(
          'SELECT * FROM player_heroes WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY hero_id ASC',
          [campaignId, playerId]
        );
        const freshPartiesRes = await client.query(
          'SELECT * FROM player_parties WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY party_id ASC',
          [campaignId, playerId]
        );
        const freshUnitsRes = await client.query(
          'SELECT * FROM world_units WHERE campaign_id = $1 AND owner_player_id = $2 AND alive = TRUE ORDER BY unit_id ASC',
          [campaignId, playerId]
        );
        const postHeroTaskEval = await evaluatePlayerTasksInTx(client, {
          campaignId,
          playerRow,
          cityRows: freshCitiesRes.rows,
          heroRows: freshHeroesRes.rows,
          simTimeMs,
          persistIfDirty: true,
          emitEvents: true
        });
        const freshUow = hydrateScopedUnitOfWork({
          campaignRow,
          playerRow,
          cityRows: freshCitiesRes.rows,
          pendingJobRows: [],
          inventoryRows: invRes.rows,
          entitlementRows: entRes.rows,
          activeArmyRows: freshUnitsRes.rows.filter((u) => u && u.unit_type === 'army' && !u.reintegrated),
          heroRows: freshHeroesRes.rows,
          partyRows: freshPartiesRes.rows,
          activeHeroPartyRows: freshUnitsRes.rows.filter((u) => u && u.unit_type === 'hero_party'),
          simTimeMs,
          wallNowMs
        });
        const freshCitiesProj = projectOwnedCitiesSummary(freshUow.state, trustedCtx);
        const freshInvProj = projectPlayerInventory(freshUow.state, trustedCtx);
        const targetCityId = heroRes.cityId || val.scope.cityId || val.payload.cityId || null;
        const freshCityProj = targetCityId ? projectCityView(freshUow.state, targetCityId, trustedCtx) : null;
        const overworldProjection = await buildAuthoritativeOverworldProjection(client, {
          campaignRow,
          playerId,
          simTimeMs
        });
        const expansionSummary = buildPlayerExpansionSummaryFromRows({
          campaignRow,
          playerRow,
          cityRows: freshCitiesRes.rows,
          unitRows: freshUnitsRes.rows,
          simTimeMs
        });

        const commandId = 'cmd_' + crypto.randomBytes(6).toString('hex');
        const responseBase = {
          ok: true,
          code: COMMAND_ERROR_CODES.OK,
          reason: null,
          commandId,
          type: val.type,
          cityId: targetCityId,
          data: heroRes.result || heroRes.data || null,
          events: heroRes.events || []
        };
        await client.query(
          `INSERT INTO command_receipts (
             campaign_id, account_id, player_id, idempotency_key, command_id, command_type,
             payload_sha256, status, outcome_code, response_json
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'accepted', $8, $9::jsonb)`,
          [campaignId, accountId, playerId, val.idempotencyKey, commandId, val.type, payloadHash, COMMAND_ERROR_CODES.OK, JSON.stringify(responseBase)]
        );
        await client.query('COMMIT');
        return {
          httpStatus: 200,
          body: Object.assign({}, responseBase, {
            idempotentReplay: false,
            playerVersion: Number(playerRow.version || 1),
            simTimeMs,
            clockPaused: Boolean(campaignRow.clock_paused),
            clockSpeedMultiplier: Number(campaignRow.clock_speed_multiplier || 1),
            overworldProjection,
            expansionSummary,
            heroesProjection: _buildHeroesProjectionFromRows(playerRow, freshHeroesRes.rows, freshPartiesRes.rows),
            tasks: postHeroTaskEval.tasksMap,
            playerStats: playerRow.player_stats || {},
            realmStockpile: playerRow.realm_stockpile || {},
            cityProjection: (freshCityProj && freshCityProj.ok) ? freshCityProj.data : null,
            ownedCitiesProjection: (freshCitiesProj && freshCitiesProj.ok) ? freshCitiesProj.data : null,
            inventoryProjection: (freshInvProj && freshInvProj.ok) ? freshInvProj.data : null,
            lastEventSeq: Number(playerRow.next_event_seq || 1) - 1
          })
        };
      }

      // Branch: Authoritative Guided Task Reward Claim (AT-F04.5B / D-03)
      if (val.type === COMMAND_TYPES.CLAIM_TASK_REWARD) {
        let workingCityRows = cityRows;
        if (!campaignRow.clock_paused) {
          const dueEco = reconcileOverduePlayerJobsInUnitOfWork(uow, simTimeMs);
          if (dueEco.didMutate) {
            await persistUnitOfWorkChanges(client, {
              campaignId,
              playerRow,
              cityRows: workingCityRows,
              heroRows,
              uow,
              completedJobIds: dueEco.completedJobIds
            });
            const reloadedCities = await client.query(
              'SELECT * FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC FOR UPDATE',
              [campaignId, playerId]
            );
            workingCityRows = reloadedCities.rows;
            const reloadedPlayer = await client.query(
              'SELECT * FROM campaign_players WHERE campaign_id = $1 AND player_id = $2 FOR UPDATE',
              [campaignId, playerId]
            );
            if (reloadedPlayer.rowCount > 0) Object.assign(playerRow, reloadedPlayer.rows[0]);
          }
          if (dueEco.reachedTarget === false) {
            await client.query('COMMIT');
            return {
              httpStatus: 409,
              body: {
                ok: false,
                code: 'CATCHUP_IN_PROGRESS',
                reason: 'Campaign economy catch-up batch persisted; retry command to complete reconciliation.',
                data: { reconciledUpToSimMs: dueEco.finalSimTimeMs, targetSimTimeMs: simTimeMs }
              }
            };
          }
          const marchCatch = await reconcileDueMarchJobsInTx(client, {
            campaignRow,
            playerRow,
            cityRows: workingCityRows,
            simTimeMs
          });
          if (marchCatch && marchCatch.reachedTarget === false) {
            await client.query('COMMIT');
            return {
              httpStatus: 409,
              body: {
                ok: false,
                code: 'CATCHUP_IN_PROGRESS',
                reason: 'Multi-step movement catch-up batch persisted; retry command to complete reconciliation.',
                data: { completedSteps: marchCatch.completedCount }
              }
            };
          }
          const expCatch = await reconcileDueExpansionJobsInTx(client, {
            campaignRow,
            playerRow,
            cityRows: workingCityRows,
            simTimeMs
          });
          if (expCatch && Array.isArray(expCatch.cityRows)) {
            workingCityRows = expCatch.cityRows;
          }
        }

        const taskRes = await executeClaimTaskRewardInTx(client, {
          campaignId,
          playerRow,
          cityRows: workingCityRows,
          heroRows,
          scope: val.scope,
          payload: val.payload,
          simTimeMs
        });
        if (!taskRes.ok) {
          await client.query('ROLLBACK');
          const status = (taskRes.code === COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH || taskRes.code === COMMAND_ERROR_CODES.PRIVILEGE_DENIED) ? 403 : 400;
          return {
            httpStatus: status,
            body: {
              ok: false,
              code: taskRes.code || COMMAND_ERROR_CODES.EXECUTION_REJECTED,
              reason: taskRes.reason || 'Task reward claim rejected.',
              data: null
            }
          };
        }
        if (typeof injectFailureBeforeCommit === 'function') {
          injectFailureBeforeCommit();
        }

        const freshPlayerRes = await client.query(
          'SELECT * FROM campaign_players WHERE campaign_id = $1 AND player_id = $2',
          [campaignId, playerId]
        );
        if (freshPlayerRes.rowCount > 0) Object.assign(playerRow, freshPlayerRes.rows[0]);
        const freshCitiesRes = await client.query(
          'SELECT * FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC',
          [campaignId, playerId]
        );
        const freshUnitsRes = await client.query(
          'SELECT * FROM world_units WHERE campaign_id = $1 AND owner_player_id = $2 AND alive = TRUE ORDER BY unit_id ASC',
          [campaignId, playerId]
        );
        const freshUow = hydrateScopedUnitOfWork({
          campaignRow,
          playerRow,
          cityRows: freshCitiesRes.rows,
          pendingJobRows: [],
          inventoryRows: invRes.rows,
          entitlementRows: entRes.rows,
          activeArmyRows: freshUnitsRes.rows.filter((u) => u && u.unit_type === 'army' && !u.reintegrated),
          heroRows,
          partyRows,
          activeHeroPartyRows: freshUnitsRes.rows.filter((u) => u && u.unit_type === 'hero_party'),
          simTimeMs,
          wallNowMs
        });
        const freshCitiesProj = projectOwnedCitiesSummary(freshUow.state, trustedCtx);
        const targetCityId = taskRes.mutatedCityId || val.scope.cityId || val.payload.cityId || null;
        const freshCityProj = targetCityId ? projectCityView(freshUow.state, targetCityId, trustedCtx) : null;
        const commandId = 'cmd_' + crypto.randomBytes(6).toString('hex');
        const responseBase = {
          ok: true,
          code: COMMAND_ERROR_CODES.OK,
          reason: null,
          commandId,
          type: val.type,
          cityId: targetCityId,
          data: taskRes.data,
          events: taskRes.events || []
        };
        await client.query(
          `INSERT INTO command_receipts (
             campaign_id, account_id, player_id, idempotency_key, command_id, command_type,
             payload_sha256, status, outcome_code, response_json
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'accepted', $8, $9::jsonb)`,
          [campaignId, accountId, playerId, val.idempotencyKey, commandId, val.type, payloadHash, COMMAND_ERROR_CODES.OK, JSON.stringify(responseBase)]
        );
        await client.query('COMMIT');
        return {
          httpStatus: 200,
          body: Object.assign({}, responseBase, {
            idempotentReplay: false,
            playerVersion: Number(playerRow.version || 1),
            simTimeMs,
            clockPaused: Boolean(campaignRow.clock_paused),
            clockSpeedMultiplier: Number(campaignRow.clock_speed_multiplier || 1),
            tasks: playerRow.tasks || {},
            playerStats: playerRow.player_stats || {},
            realmStockpile: playerRow.realm_stockpile || {},
            cityProjection: (freshCityProj && freshCityProj.ok) ? freshCityProj.data : null,
            ownedCitiesProjection: (freshCitiesProj && freshCitiesProj.ok) ? freshCitiesProj.data : null,
            lastEventSeq: Number(playerRow.next_event_seq || 1) - 1
          })
        };
      }

      // Branch: Authoritative Overworld Strategic Abilities (AT-F04.5B / D-04)
      if (val.type === COMMAND_TYPES.USE_STRATEGIC_ABILITY) {
        let workingCityRows = cityRows;
        if (!campaignRow.clock_paused) {
          const dueEco = reconcileOverduePlayerJobsInUnitOfWork(uow, simTimeMs);
          if (dueEco.didMutate) {
            await persistUnitOfWorkChanges(client, {
              campaignId,
              playerRow,
              cityRows: workingCityRows,
              heroRows,
              uow,
              completedJobIds: dueEco.completedJobIds
            });
            const reloadedCities = await client.query(
              'SELECT * FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC FOR UPDATE',
              [campaignId, playerId]
            );
            workingCityRows = reloadedCities.rows;
            const reloadedPlayer = await client.query(
              'SELECT * FROM campaign_players WHERE campaign_id = $1 AND player_id = $2 FOR UPDATE',
              [campaignId, playerId]
            );
            if (reloadedPlayer.rowCount > 0) Object.assign(playerRow, reloadedPlayer.rows[0]);
          }
          if (dueEco.reachedTarget === false) {
            await client.query('COMMIT');
            return {
              httpStatus: 409,
              body: {
                ok: false,
                code: 'CATCHUP_IN_PROGRESS',
                reason: 'Campaign economy catch-up batch persisted; retry command to complete reconciliation.',
                data: { reconciledUpToSimMs: dueEco.finalSimTimeMs, targetSimTimeMs: simTimeMs }
              }
            };
          }
          const marchCatch = await reconcileDueMarchJobsInTx(client, {
            campaignRow,
            playerRow,
            cityRows: workingCityRows,
            simTimeMs
          });
          if (marchCatch && marchCatch.reachedTarget === false) {
            await client.query('COMMIT');
            return {
              httpStatus: 409,
              body: {
                ok: false,
                code: 'CATCHUP_IN_PROGRESS',
                reason: 'Multi-step movement catch-up batch persisted; retry command to complete reconciliation.',
                data: { completedSteps: marchCatch.completedCount }
              }
            };
          }
        }

        const abRes = await executeStrategicAbilityCommandInTx(client, {
          campaignRow,
          playerRow,
          cityRows: workingCityRows,
          payload: val.payload,
          simTimeMs,
          idempotencyKey: val.idempotencyKey
        });
        if (!abRes.ok) {
          await client.query('ROLLBACK');
          const status = (abRes.code === COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH || abRes.code === COMMAND_ERROR_CODES.PRIVILEGE_DENIED) ? 403 : 400;
          return {
            httpStatus: status,
            body: {
              ok: false,
              code: abRes.code || COMMAND_ERROR_CODES.EXECUTION_REJECTED,
              reason: abRes.reason || 'Strategic ability command rejected.',
              data: null
            }
          };
        }
        if (typeof injectFailureBeforeCommit === 'function') {
          injectFailureBeforeCommit();
        }

        const freshPlayerRes = await client.query(
          'SELECT * FROM campaign_players WHERE campaign_id = $1 AND player_id = $2',
          [campaignId, playerId]
        );
        if (freshPlayerRes.rowCount > 0) Object.assign(playerRow, freshPlayerRes.rows[0]);
        const freshCitiesRes = await client.query(
          'SELECT * FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC',
          [campaignId, playerId]
        );
        const freshHeroesRes = await client.query(
          'SELECT * FROM player_heroes WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY hero_id ASC',
          [campaignId, playerId]
        );
        const freshPartiesRes = await client.query(
          'SELECT * FROM player_parties WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY party_id ASC',
          [campaignId, playerId]
        );
        const freshUnitsRes = await client.query(
          'SELECT * FROM world_units WHERE campaign_id = $1 AND owner_player_id = $2 AND alive = TRUE ORDER BY unit_id ASC',
          [campaignId, playerId]
        );
        const freshUow = hydrateScopedUnitOfWork({
          campaignRow,
          playerRow,
          cityRows: freshCitiesRes.rows,
          pendingJobRows: [],
          inventoryRows: invRes.rows,
          entitlementRows: entRes.rows,
          activeArmyRows: freshUnitsRes.rows.filter((u) => u && u.unit_type === 'army' && !u.reintegrated),
          heroRows: freshHeroesRes.rows,
          partyRows: freshPartiesRes.rows,
          activeHeroPartyRows: freshUnitsRes.rows.filter((u) => u && u.unit_type === 'hero_party'),
          simTimeMs,
          wallNowMs
        });
        const freshCitiesProj = projectOwnedCitiesSummary(freshUow.state, trustedCtx);
        const targetCityId = abRes.mutatedCityId || val.scope.cityId || null;
        const freshCityProj = targetCityId ? projectCityView(freshUow.state, targetCityId, trustedCtx) : null;
        const overworldProjection = await buildAuthoritativeOverworldProjection(client, {
          campaignRow,
          playerId,
          simTimeMs
        });
        const commandId = 'cmd_' + crypto.randomBytes(6).toString('hex');
        const responseBase = {
          ok: true,
          code: COMMAND_ERROR_CODES.OK,
          reason: null,
          commandId,
          type: val.type,
          cityId: targetCityId,
          data: abRes.data,
          events: abRes.events || []
        };
        await client.query(
          `INSERT INTO command_receipts (
             campaign_id, account_id, player_id, idempotency_key, command_id, command_type,
             payload_sha256, status, outcome_code, response_json
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'accepted', $8, $9::jsonb)`,
          [campaignId, accountId, playerId, val.idempotencyKey, commandId, val.type, payloadHash, COMMAND_ERROR_CODES.OK, JSON.stringify(responseBase)]
        );
        await client.query('COMMIT');
        return {
          httpStatus: 200,
          body: Object.assign({}, responseBase, {
            idempotentReplay: false,
            playerVersion: Number(playerRow.version || 1),
            simTimeMs,
            clockPaused: Boolean(campaignRow.clock_paused),
            clockSpeedMultiplier: Number(campaignRow.clock_speed_multiplier || 1),
            overworldProjection,
            heroesProjection: _buildHeroesProjectionFromRows(playerRow, freshHeroesRes.rows, freshPartiesRes.rows),
            tasks: playerRow.tasks || {},
            playerStats: playerRow.player_stats || {},
            cityProjection: (freshCityProj && freshCityProj.ok) ? freshCityProj.data : null,
            ownedCitiesProjection: (freshCitiesProj && freshCitiesProj.ok) ? freshCitiesProj.data : null,
            lastEventSeq: Number(playerRow.next_event_seq || 1) - 1
          })
        };
      }

      // Branch: Authoritative Guild Practice Hall Commands (AT-F04.6A)
      if (PRACTICE_HALL_COMMANDS.has(val.type)) {
        if (campaignRow.clock_paused) {
          await client.query('ROLLBACK');
          return {
            httpStatus: 409,
            body: { ok: false, code: 'CAMPAIGN_PAUSED', reason: 'Campaign is currently paused.', data: null }
          };
        }

        let workingCityRows = cityRows;
        let workingHeroRows = heroRows;
        const dueEco = reconcileOverduePlayerJobsInUnitOfWork(uow, simTimeMs);
        if (dueEco.didMutate) {
          await persistUnitOfWorkChanges(client, {
            campaignId,
            playerRow,
            cityRows: workingCityRows,
            heroRows: workingHeroRows,
            uow,
            completedJobIds: dueEco.completedJobIds
          });
          const reloadedCities = await client.query(
            'SELECT * FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC FOR UPDATE',
            [campaignId, playerId]
          );
          workingCityRows = reloadedCities.rows;
          const reloadedHeroes = await client.query(
            'SELECT * FROM player_heroes WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY hero_id ASC FOR UPDATE',
            [campaignId, playerId]
          );
          workingHeroRows = reloadedHeroes.rows;
          const reloadedPlayer = await client.query(
            'SELECT * FROM campaign_players WHERE campaign_id = $1 AND player_id = $2 FOR UPDATE',
            [campaignId, playerId]
          );
          if (reloadedPlayer.rowCount > 0) Object.assign(playerRow, reloadedPlayer.rows[0]);
        }
        if (dueEco.reachedTarget === false) {
          await client.query('COMMIT');
          return {
            httpStatus: 409,
            body: {
              ok: false,
              code: 'CATCHUP_IN_PROGRESS',
              reason: 'Campaign economy catch-up batch persisted; retry command to complete reconciliation.',
              data: { reconciledUpToSimMs: dueEco.finalSimTimeMs, targetSimTimeMs: simTimeMs }
            }
          };
        }

        let prRes = null;
        if (val.type === COMMAND_TYPES.ENTER_PRACTICE_HALL) {
          prRes = await enterPracticeHallInTx(client, {
            campaignRow,
            playerRow,
            cityRows: workingCityRows,
            heroRows: workingHeroRows,
            uow,
            scope: val.scope,
            payload: val.payload,
            simTimeMs
          });
        } else if (val.type === COMMAND_TYPES.RESET_PRACTICE_HALL) {
          prRes = await resetPracticeHallInTx(client, {
            campaignRow,
            playerRow,
            payload: val.payload,
            simTimeMs
          });
        } else if (val.type === COMMAND_TYPES.EXIT_PRACTICE_HALL) {
          prRes = await exitPracticeHallInTx(client, {
            campaignRow,
            playerRow,
            heroRows: workingHeroRows,
            uow,
            payload: val.payload,
            simTimeMs
          });
        }

        if (!prRes || !prRes.ok) {
          await client.query('ROLLBACK');
          const pCode = (prRes && prRes.code) || COMMAND_ERROR_CODES.EXECUTION_REJECTED;
          const is403 = pCode === COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH || pCode === COMMAND_ERROR_CODES.PRIVILEGE_DENIED;
          const is409 = pCode === 'STALE_SESSION_VERSION' || pCode === 'SESSION_NOT_ACTIVE' || pCode === 'CAMPAIGN_PAUSED';
          return {
            httpStatus: is403 ? 403 : (is409 ? 409 : 400),
            body: {
              ok: false,
              code: pCode,
              reason: (prRes && prRes.reason) || 'Practice Hall command rejected.',
              data: (prRes && prRes.data !== undefined) ? prRes.data : null
            }
          };
        }

        if (typeof injectFailureBeforeCommit === 'function') {
          injectFailureBeforeCommit();
        }

        const freshHeroesRes = await client.query(
          'SELECT * FROM player_heroes WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY hero_id ASC',
          [campaignId, playerId]
        );
        const freshPartiesRes = await client.query(
          'SELECT * FROM player_parties WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY party_id ASC',
          [campaignId, playerId]
        );
        const commandId = 'cmd_' + crypto.randomBytes(8).toString('hex');
        const responseBody = {
          ok: true,
          code: COMMAND_ERROR_CODES.OK,
          reason: null,
          commandId,
          idempotentReplay: false,
          type: val.type,
          simTimeMs,
          playerVersion: Number(playerRow.version || 1),
          data: prRes.data || null,
          events: prRes.events || [],
          heroesProjection: _buildHeroesProjectionFromRows(playerRow, freshHeroesRes.rows, freshPartiesRes.rows),
          lastEventSeq: Math.max(0, Number(playerRow.next_event_seq || 1) - 1)
        };
        await client.query(
          `INSERT INTO command_receipts (
             campaign_id, account_id, player_id, idempotency_key, command_id, command_type,
             payload_sha256, status, outcome_code, response_json
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'accepted', $8, $9::jsonb)`,
          [campaignId, accountId, playerId, val.idempotencyKey, commandId, val.type, payloadHash, COMMAND_ERROR_CODES.OK, JSON.stringify(responseBody)]
        );
        await client.query('COMMIT');
        return { httpStatus: 200, body: responseBody };
      }

      // Branch: Authoritative Settler Recruitment, City Founding & Expansion Commands (AT-F04.3B)
      if (EXPANSION_COMMANDS.has(val.type)) {
        if (val.payload.unitId !== undefined && (typeof val.payload.unitId !== 'string' || val.payload.unitId.length > 128)) {
          await client.query('ROLLBACK');
          return { httpStatus: 400, body: { ok: false, code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'unitId must be a string <= 128 chars.', data: null } };
        }
        if (val.payload.cityName !== undefined && (typeof val.payload.cityName !== 'string' || val.payload.cityName.length > 64)) {
          await client.query('ROLLBACK');
          return { httpStatus: 400, body: { ok: false, code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'cityName must be a string <= 64 chars.', data: null } };
        }
        if (val.payload.unitName !== undefined && (typeof val.payload.unitName !== 'string' || val.payload.unitName.length > 64)) {
          await client.query('ROLLBACK');
          return { httpStatus: 400, body: { ok: false, code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'unitName must be a string <= 64 chars.', data: null } };
        }
        if (val.payload.queueItemId !== undefined && (typeof val.payload.queueItemId !== 'string' || val.payload.queueItemId.length > 128)) {
          await client.query('ROLLBACK');
          return { httpStatus: 400, body: { ok: false, code: COMMAND_ERROR_CODES.INVALID_PAYLOAD, reason: 'queueItemId must be a string <= 128 chars.', data: null } };
        }

        let workingCityRows = cityRows;
        if (!campaignRow.clock_paused) {
          // Bring city economy/construction/research up to simTimeMs before evaluating settler prerequisites/costs
          const dueEco = reconcileOverduePlayerJobsInUnitOfWork(uow, simTimeMs);
          if (dueEco.didMutate) {
            await persistUnitOfWorkChanges(client, {
              campaignId,
              playerRow,
              cityRows: workingCityRows,
              heroRows,
              uow,
              completedJobIds: dueEco.completedJobIds
            });
            const reloadedCities = await client.query(
              'SELECT * FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC FOR UPDATE',
              [campaignId, playerId]
            );
            workingCityRows = reloadedCities.rows;
            const reloadedPlayer = await client.query(
              'SELECT * FROM campaign_players WHERE campaign_id = $1 AND player_id = $2 FOR UPDATE',
              [campaignId, playerId]
            );
            if (reloadedPlayer.rowCount > 0) Object.assign(playerRow, reloadedPlayer.rows[0]);
          }
          if (dueEco.reachedTarget === false) {
            await client.query('COMMIT');
            return {
              httpStatus: 409,
              body: {
                ok: false,
                code: 'CATCHUP_IN_PROGRESS',
                reason: 'Campaign economy catch-up batch persisted; retry command to complete reconciliation.',
                data: { reconciledUpToSimMs: dueEco.finalSimTimeMs, targetSimTimeMs: simTimeMs }
              }
            };
          }
          const marchCatch = await reconcileDueMarchJobsInTx(client, {
            campaignRow,
            playerRow,
            cityRows: workingCityRows,
            simTimeMs
          });
          if (marchCatch && marchCatch.reachedTarget === false) {
            await client.query('COMMIT');
            return {
              httpStatus: 409,
              body: {
                ok: false,
                code: 'CATCHUP_IN_PROGRESS',
                reason: 'Multi-step movement catch-up batch persisted; retry command to complete reconciliation.',
                data: { completedSteps: marchCatch.completedCount }
              }
            };
          }
          const expCatch = await reconcileDueExpansionJobsInTx(client, {
            campaignRow,
            playerRow,
            cityRows: workingCityRows,
            simTimeMs
          });
          if (expCatch && Array.isArray(expCatch.cityRows)) {
            workingCityRows = expCatch.cityRows;
          }
        }

        const expRes = await executeAuthoritativeExpansionCommandInTx(client, {
          campaignRow,
          playerRow,
          cityRows: workingCityRows,
          type: val.type,
          scope: val.scope,
          payload: val.payload,
          simTimeMs
        });
        if (!expRes.ok) {
          await client.query('ROLLBACK');
          const status = (expRes.code === COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH || expRes.code === COMMAND_ERROR_CODES.PRIVILEGE_DENIED) ? 403 : 400;
          return {
            httpStatus: status,
            body: {
              ok: false,
              code: expRes.code || COMMAND_ERROR_CODES.EXECUTION_REJECTED,
              reason: expRes.reason || 'Expansion command rejected.',
              data: null
            }
          };
        }
        if (typeof injectFailureBeforeCommit === 'function') {
          injectFailureBeforeCommit();
        }

        const freshCitiesRes = await client.query(
          'SELECT * FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC',
          [campaignId, playerId]
        );
        const freshUnitsRes = await client.query(
          'SELECT * FROM world_units WHERE campaign_id = $1 AND owner_player_id = $2 AND alive = TRUE ORDER BY unit_id ASC',
          [campaignId, playerId]
        );
        const freshInvRes = await client.query(
          'SELECT * FROM player_inventory_stacks WHERE campaign_id = $1 AND player_id = $2 ORDER BY item_key ASC',
          [campaignId, playerId]
        );
        const freshEntRes = await client.query(
          'SELECT * FROM player_entitlements WHERE campaign_id = $1 AND player_id = $2',
          [campaignId, playerId]
        );
        const freshUow = hydrateScopedUnitOfWork({
          campaignRow,
          playerRow,
          cityRows: freshCitiesRes.rows,
          pendingJobRows: [],
          inventoryRows: freshInvRes.rows,
          entitlementRows: freshEntRes.rows,
          simTimeMs,
          wallNowMs
        });
        const freshCitiesProj = projectOwnedCitiesSummary(freshUow.state, trustedCtx);
        const freshInvProj = projectPlayerInventory(freshUow.state, trustedCtx);
        const targetCityId = expRes.cityId || val.scope.cityId || val.payload.cityId || null;
        const freshCityProj = targetCityId ? projectCityView(freshUow.state, targetCityId, trustedCtx) : null;
        const overworldProjection = await buildAuthoritativeOverworldProjection(client, {
          campaignRow,
          playerId,
          simTimeMs
        });
        const expansionSummary = buildPlayerExpansionSummaryFromRows({
          campaignRow,
          playerRow,
          cityRows: freshCitiesRes.rows,
          unitRows: freshUnitsRes.rows,
          simTimeMs
        });

        const commandId = 'cmd_' + crypto.randomBytes(6).toString('hex');
        const responseBase = {
          ok: true,
          code: COMMAND_ERROR_CODES.OK,
          reason: null,
          commandId,
          type: val.type,
          cityId: targetCityId,
          data: expRes.data || null
        };
        await client.query(
          `INSERT INTO command_receipts (
             campaign_id, account_id, player_id, idempotency_key, command_id, command_type,
             payload_sha256, status, outcome_code, response_json
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'accepted', $8, $9::jsonb)`,
          [campaignId, accountId, playerId, val.idempotencyKey, commandId, val.type, payloadHash, COMMAND_ERROR_CODES.OK, JSON.stringify(responseBase)]
        );
        await client.query('COMMIT');
        return {
          httpStatus: 200,
          body: Object.assign({}, responseBase, {
            idempotentReplay: false,
            playerVersion: Number(playerRow.version || 1),
            simTimeMs,
            clockPaused: Boolean(campaignRow.clock_paused),
            clockSpeedMultiplier: Number(campaignRow.clock_speed_multiplier || 1),
            overworldProjection,
            expansionSummary,
            cityProjection: (freshCityProj && freshCityProj.ok) ? freshCityProj.data : null,
            ownedCitiesProjection: (freshCitiesProj && freshCitiesProj.ok) ? freshCitiesProj.data : null,
            inventoryProjection: (freshInvProj && freshInvProj.ok) ? freshInvProj.data : null,
            lastEventSeq: Number(playerRow.next_event_seq || 1) - 1
          })
        };
      }

      // Fail closed 403 if command targets a city not owned by this player in this campaign
      const scopedCityId = val.scope.cityId || (val.payload && typeof val.payload.cityId === 'string' ? val.payload.cityId : null);
      if (scopedCityId && !uow.state.world.cities[scopedCityId]) {
        await client.query('ROLLBACK');
        return {
          httpStatus: 403,
          body: {
            ok: false,
            code: COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH,
            reason: 'Target city does not exist or is not owned by the authenticated player in this campaign.',
            data: null
          }
        };
      }

      // If military Barracks or Hero/Equipment/Service command, reconcile due march & expansion/hero recruitment jobs first
      if (!campaignRow.clock_paused && (
        val.type === COMMAND_TYPES.TRAIN_TROOPS ||
        val.type === COMMAND_TYPES.UPGRADE_TROOPS ||
        val.type === COMMAND_TYPES.DISBAND_TROOPS ||
        HERO_SERVICE_UOW_COMMANDS.has(val.type)
      )) {
        const milMarchRes = await reconcileDueMarchJobsInTx(client, {
          campaignRow,
          playerRow,
          cityRows,
          simTimeMs
        });
        if (milMarchRes && milMarchRes.reachedTarget === false) {
          await client.query('COMMIT');
          return {
            httpStatus: 409,
            body: {
              ok: false,
              code: 'CATCHUP_IN_PROGRESS',
              reason: 'Multi-step army/movement catch-up batch persisted; retry command to complete reconciliation.',
              data: { completedSteps: milMarchRes.completedCount }
            }
          };
        }
        let expRecMutated = false;
        if (HERO_SERVICE_UOW_COMMANDS.has(val.type)) {
          const expRec = await reconcileDueExpansionJobsInTx(client, {
            campaignRow,
            playerRow,
            cityRows,
            simTimeMs
          });
          expRecMutated = Boolean(expRec && expRec.didMutate);
        }
        if ((milMarchRes && milMarchRes.didMutate) || expRecMutated) {
          const reCities = await client.query(
            `SELECT * FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC FOR UPDATE`,
            [campaignId, playerId]
          );
          cityRows.splice(0, cityRows.length, ...reCities.rows);
          const reHeroes = await client.query(
            `SELECT * FROM player_heroes WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY hero_id ASC FOR UPDATE`,
            [campaignId, playerId]
          );
          heroRows.splice(0, heroRows.length, ...reHeroes.rows);
          const reParties = await client.query(
            `SELECT * FROM player_parties WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY party_id ASC FOR UPDATE`,
            [campaignId, playerId]
          );
          partyRows.splice(0, partyRows.length, ...reParties.rows);
          const reUnits = await client.query(
            `SELECT * FROM world_units
             WHERE campaign_id = $1 AND owner_player_id = $2 AND alive = TRUE
               AND ((unit_type = 'army' AND reintegrated = FALSE) OR unit_type = 'hero_party')
             ORDER BY unit_id ASC FOR UPDATE`,
            [campaignId, playerId]
          );
          const freshUow = hydrateScopedUnitOfWork({
            campaignRow,
            playerRow,
            cityRows,
            pendingJobRows,
            inventoryRows: invRes.rows,
            entitlementRows: entRes.rows,
            activeArmyRows: reUnits.rows.filter((u) => u && u.unit_type === 'army'),
            heroRows,
            partyRows,
            activeHeroPartyRows: reUnits.rows.filter((u) => u && u.unit_type === 'hero_party'),
            simTimeMs,
            wallNowMs
          });
          Object.assign(uow, freshUow);
        }
      }

      // Remote-mode strict physical presence & bag limit guards for Vault operations (AT-F04.5A: zero remote banking)
      if (
        val.type === COMMAND_TYPES.DEPOSIT_TO_CITY_STORAGE ||
        val.type === COMMAND_TYPES.WITHDRAW_FROM_CITY_STORAGE ||
        val.type === COMMAND_TYPES.DUMP_HERO_BAG_TO_CITY
      ) {
        const vaultCity = scopedCityId ? uow.state.world.cities[scopedCityId] : null;
        const vaultHero = (uow.state.world.heroes || []).find((h) => h && h.id === val.payload.heroId) || null;
        if (vaultCity && vaultHero && !isHeroPresentAtCity(uow.state.world, vaultCity, vaultHero)) {
          await client.query('ROLLBACK');
          return {
            httpStatus: 400,
            body: {
              ok: false,
              code: COMMAND_ERROR_CODES.EXECUTION_REJECTED,
              reason: vaultHero.name + ' must be physically present at ' + vaultCity.name + ' to access its Vault.',
              data: null
            }
          };
        }
        if (val.type === COMMAND_TYPES.WITHDRAW_FROM_CITY_STORAGE && vaultHero) {
          const bagCap = (typeof vaultHero.bagCapacity === 'number' && vaultHero.bagCapacity > 0) ? vaultHero.bagCapacity : 16;
          const bagLen = Array.isArray(vaultHero.bagGear) ? vaultHero.bagGear.length : 0;
          if (bagLen >= bagCap) {
            await client.query('ROLLBACK');
            return {
              httpStatus: 400,
              body: {
                ok: false,
                code: COMMAND_ERROR_CODES.EXECUTION_REJECTED,
                reason: vaultHero.name + '\'s pack is full (' + bagLen + '/' + bagCap + ').',
                data: null
              }
            };
          }
        }
      }

      // 4. Reconcile overdue economy ticks & pending jobs for this player before applying new command (respect pause!)
      const reconciled = campaignRow.clock_paused
        ? { completedCount: 0, completedJobIds: [], reachedTarget: true, didMutate: false, finalSimTimeMs: simTimeMs }
        : reconcileOverduePlayerJobsInUnitOfWork(uow, simTimeMs);

      if (!reconciled.reachedTarget) {
        // Bounded catch-up batch did not reach current simTimeMs yet: persist cursor progress and return 409 CATCHUP_IN_PROGRESS
        // without recording a permanent receipt so client retries safely with the exact same idempotencyKey!
        if (reconciled.didMutate) {
          await persistUnitOfWorkChanges(client, {
            campaignId,
            playerRow,
            cityRows,
            heroRows,
            uow,
            completedJobIds: reconciled.completedJobIds
          });
        }
        await client.query('COMMIT');
        return {
          httpStatus: 409,
          body: {
            ok: false,
            code: 'CATCHUP_IN_PROGRESS',
            reason: 'Campaign economy catch-up batch persisted; retry command to complete reconciliation.',
            data: { reconciledUpToSimMs: reconciled.finalSimTimeMs, targetSimTimeMs: simTimeMs }
          }
        };
      }

      // 5. Execute command through shared appCommandRouter + executeWargameCommand
      const simHostShim = {
        state: uow.state,
        runtime: uow.runtime,
        scheduler: uow.scheduler,
        eventStream: uow.eventStream,
        dispatch: (cmd) => dispatchWargameCommand(cmd, uow.state, uow.scheduler, uow.eventStream, uow.runtime)
      };
      // AT-F04.6A: Fail closed if a command targets a hero currently in an active Practice Hall / Dungeon session
      const targetedHeroId = (typeof val.scope.heroId === 'string' && val.scope.heroId.trim())
        ? val.scope.heroId.trim()
        : ((typeof val.payload.heroId === 'string' && val.payload.heroId.trim()) ? val.payload.heroId.trim() : null);
      if (targetedHeroId) {
        const activeHeroSessCheck = await client.query(
          `SELECT session_id, session_kind FROM dungeon_sessions
           WHERE campaign_id = $1 AND hero_id = $2 AND status = 'active'
           LIMIT 1`,
          [campaignId, targetedHeroId]
        );
        if (activeHeroSessCheck.rowCount > 0) {
          await client.query('ROLLBACK');
          return {
            httpStatus: 400,
            body: {
              ok: false,
              code: 'HERO_IN_ACTIVE_SESSION',
              reason: 'Hero is currently in an active ' + activeHeroSessCheck.rows[0].session_kind + ' session and cannot perform this action.',
              data: null
            }
          };
        }
      }

      const router = createAppCommandRouter({
        simHost: simHostShim,
        allowPrivilegedCommands: false,
        remoteHost: true
      });
      const outcome = router.dispatch({
        domain: COMMAND_DOMAINS.STRATEGY,
        type: val.type,
        scope: val.scope,
        payload: val.payload
      }, trustedCtx);

      if (!outcome || !outcome.ok) {
        // Rejected command: ZERO domain mutation! (Roll back cleanly so rejection leaves zero domain mutation from this call)
        await client.query('ROLLBACK');
        const outCode = (outcome && outcome.code) || COMMAND_ERROR_CODES.EXECUTION_REJECTED;
        const is403 = (
          outCode === COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH ||
          outCode === COMMAND_ERROR_CODES.PRIVILEGE_DENIED ||
          outCode === COMMAND_ERROR_CODES.FORGED_AUTHORITY_IN_REQUEST ||
          outCode === 'UNAUTHORIZED_SCOPE'
        );
        const is409 = (
          outCode === 'EXCESS_CONFIRMATION_REQUIRED' ||
          outCode === 'CAMPAIGN_PAUSED' ||
          outCode === 'JOB_NOT_ACTIVE' ||
          outCode === 'CONFIRMATION_REQUIRED' ||
          outCode === 'STALE_CONFIRMATION'
        );
        const status = is403 ? 403 : (is409 ? 409 : 400);
        return {
          httpStatus: status,
          body: {
            ok: false,
            code: outCode,
            reason: (outcome && outcome.reason) || 'Command rejected.',
            data: (outcome && outcome.data !== undefined) ? outcome.data : null
          }
        };
      }

      // Keep durable RESEARCH_COMPLETE & HERO_TRAINING_COMPLETE scheduled_jobs in sync after progression commands
      syncResearchScheduledJobs(uow);
      syncTrainingScheduledJobs(uow);

      // If an accelerator completed an active scheduled job immediately at simTimeMs, mark it 'completed' (not 'cancelled')
      const allCompletedJobIds = reconciled.completedJobIds.slice();
      if (val.type === COMMAND_TYPES.USE_ACCELERATOR && outcome.data && outcome.data.completedNow && outcome.data.completedJobId) {
        allCompletedJobIds.push({ jobId: outcome.data.completedJobId, completedAtSimMs: simTimeMs });
      }

      // Optional test-only failure injection right before commit to verify atomic rollback
      if (typeof injectFailureBeforeCommit === 'function') {
        injectFailureBeforeCommit();
      }

      // 6. Persist mutated aggregates, scheduled jobs, recipient events, and idempotency receipt atomically
      const persisted = await persistUnitOfWorkChanges(client, {
        campaignId,
        playerRow,
        cityRows,
        heroRows,
        uow,
        completedJobIds: allCompletedJobIds,
        preserveAccrualCursor: Boolean(campaignRow.clock_paused)
      });

      const refreshedCitiesForTasks = await client.query(
        'SELECT * FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC',
        [campaignId, playerId]
      );
      const postUowTaskEval = await evaluatePlayerTasksInTx(client, {
        campaignId,
        playerRow,
        cityRows: refreshedCitiesForTasks.rows,
        heroRows,
        simTimeMs,
        persistIfDirty: true,
        emitEvents: true
      });
      if (postUowTaskEval.dirty) {
        persisted.playerVersion = Number(persisted.playerVersion || 1) + 1;
        persisted.lastEventSeq = Math.max(Number(persisted.lastEventSeq || 0), Number(playerRow.next_event_seq || 1) - 1);
      }

      const targetCityId = val.scope.cityId || (outcome.data && outcome.data.cityId) || (outcome.data && outcome.data.queueItem && outcome.data.queueItem.cityId) || null;
      const cityProj = targetCityId ? projectCityView(uow.state, targetCityId, trustedCtx) : null;
      const ownedProj = projectOwnedCitiesSummary(uow.state, trustedCtx);
      const invProj = projectPlayerInventory(uow.state, trustedCtx);
      const liveQueue = (uow.state.world.constructionQueues && uow.state.world.constructionQueues[playerId]) || [];
      const cityObj = (cityProj && cityProj.ok && cityProj.data && cityProj.data.city)
        ? Object.assign({}, cityProj.data.city, { buildings: Object.assign({}, (uow.state.world.cities[targetCityId] && uow.state.world.cities[targetCityId].buildings) || {}) })
        : null;
      const citiesArr = (ownedProj && ownedProj.ok && ownedProj.data && Array.isArray(ownedProj.data.ownedCities))
        ? ownedProj.data.ownedCities
        : [];
      const commandId = 'cmd_' + crypto.randomBytes(8).toString('hex');
      const needsOwRefresh = (
        val.type === COMMAND_TYPES.EQUIP_HERO_ITEM ||
        val.type === COMMAND_TYPES.UNEQUIP_HERO_ITEM ||
        val.type === COMMAND_TYPES.AUTO_EQUIP_HERO ||
        val.type === COMMAND_TYPES.TEMPER_EQUIPMENT
      );
      const postEquipOverworldProj = needsOwRefresh
        ? await buildAuthoritativeOverworldProjection(client, { campaignRow, playerId, simTimeMs })
        : undefined;

      const needsProgProj = HERO_TRAINING_COMMANDS.has(val.type) ||
        val.type === COMMAND_TYPES.START_RESEARCH ||
        val.type === COMMAND_TYPES.PAUSE_RESEARCH ||
        val.type === COMMAND_TYPES.RESUME_RESEARCH ||
        val.type === COMMAND_TYPES.CANCEL_RESEARCH ||
        val.type === COMMAND_TYPES.REORDER_RESEARCH_QUEUE ||
        val.type === COMMAND_TYPES.ACADEMY_STUDY_SESSION;
      const progProj = needsProgProj ? projectPlayerProgressionSummary(uow.state, trustedCtx) : null;

      const responseBody = {
        ok: true,
        code: COMMAND_ERROR_CODES.OK,
        commandId: commandId,
        idempotentReplay: false,
        cityId: targetCityId,
        data: outcome.data || null,
        simTimeMs: simTimeMs,
        playerVersion: persisted.playerVersion,
        cityVersions: persisted.cityVersions,
        cityProjection: (cityProj && cityProj.ok) ? cityProj.data : null,
        ownedCitiesProjection: (ownedProj && ownedProj.ok) ? ownedProj.data : null,
        inventoryProjection: (invProj && invProj.ok) ? invProj.data : null,
        progressionProjection: (progProj && progProj.ok) ? progProj.data : undefined,
        heroesProjection: _buildHeroesProjectionFromState(uow.state.world),
        tasks: postUowTaskEval.tasksMap,
        playerStats: playerRow.player_stats || {},
        realmStockpile: playerRow.realm_stockpile || {},
        overworldProjection: postEquipOverworldProj,
        projection: {
          city: cityObj,
          cities: citiesArr,
          playerBuildQueue: liveQueue,
          accelerators: (invProj && invProj.ok && invProj.data) ? invProj.data.accelerators : []
        },
        lastEventSeq: persisted.lastEventSeq
      };

      await client.query(
        `INSERT INTO command_receipts (campaign_id, account_id, player_id, idempotency_key, command_id, command_type, payload_sha256, status, outcome_code, response_json)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'accepted', $8, $9::jsonb)`,
        [campaignId, accountId, playerId, val.idempotencyKey, commandId, val.type, payloadHash, COMMAND_ERROR_CODES.OK, JSON.stringify(responseBody)]
      );

      await client.query('COMMIT');
      return { httpStatus: 200, body: responseBody };
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch (_rbErr) {}
      if (_isRetryablePgError(err) && attempt < maxRetries) {
        const jitterMs = 15 + Math.floor(Math.random() * 35) * (attempt + 1);
        await new Promise((r) => setTimeout(r, jitterMs));
        continue;
      }
      throw err;
    } finally {
      client.release();
    }
  }
}
