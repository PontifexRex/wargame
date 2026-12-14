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
  createTrustedExecutionContext
} from '../../src/core/commandContract.js';
import { createAppCommandRouter } from '../../src/core/appCommandRouter.js';
import { projectCityView, projectOwnedCitiesSummary } from '../../src/core/stateProjection.js';
import { dispatchWargameCommand } from '../../src/wargame/engine/commandBus.js';
import { resolveBuildingCompleteJob, resolveBuildingDemolishJob, resolveBuildingMoveJob } from '../../src/wargame/engine/queues.js';
import { syncAllCityBuildQueueMirrors } from '../../src/wargame/engine/state.js';
import { hydrateScopedUnitOfWork, diffScheduledJobs } from './hydration.js';

export const REMOTE_HTTP_CONSTRUCTION_ALLOWLIST = new Set([
  COMMAND_TYPES.QUEUE_BUILDING,
  COMMAND_TYPES.CANCEL_BUILDING,
  COMMAND_TYPES.REORDER_BUILDING_QUEUE
]);

const FORBIDDEN_AUTHORITY_KEYS = new Set([
  'actor', 'accountId', 'memberships', '_auth', 'role', 'actorRole',
  'trustedContext', 'allowPrivilegedCommands', 'permissions', 'capabilities',
  'isDevOperator', 'isAdmin',
  'simTimeMs', 'timestamp', 'clock', 'seed', 'rng', 'storage'
]);

const ALLOWED_TOP_KEYS = new Set(['idempotencyKey', 'type', 'scope', 'payload']);
const ALLOWED_SCOPE_KEYS = new Set(['cityId']);
const ALLOWED_PAYLOAD_KEYS_BY_TYPE = {
  [COMMAND_TYPES.QUEUE_BUILDING]: new Set(['plotIndex', 'buildingId', 'cityId']),
  [COMMAND_TYPES.CANCEL_BUILDING]: new Set(['queueItemId', 'cityId']),
  [COMMAND_TYPES.REORDER_BUILDING_QUEUE]: new Set(['queueItemId', 'direction', 'targetIndex'])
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
  return { ok: true, idempotencyKey, type, scope, payload };
}

// Reconcile any overdue pending BUILD_COMPLETE jobs for the already-locked player & cities
// inside the current transaction at their true effective due_sim_time_ms (deterministic order).
export function reconcileOverduePlayerJobsInUnitOfWork(uow, currentSimTimeMs) {
  let completedCount = 0;
  const completedJobIds = [];
  const savedSim = uow.state.world.clock.simTimeMs;

  while (true) {
    const nextJob = uow.scheduler.peekNextJob();
    if (!nextJob || nextJob.dueSimTimeMs > currentSimTimeMs) break;
    const dueJob = uow.scheduler.popNextDueJob(currentSimTimeMs);
    if (!dueJob) break;
    if (dueJob.jobType === 'CITY_BUILDING_COMPLETE' || dueJob.jobType === 'BUILD_COMPLETE') {
      uow.state.world.clock.simTimeMs = Number(dueJob.dueSimTimeMs);
      resolveBuildingCompleteJob(dueJob, uow.state, uow.scheduler, uow.eventStream);
      completedJobIds.push({ jobId: dueJob.jobId, completedAtSimMs: Number(dueJob.dueSimTimeMs) });
      completedCount += 1;
    } else if (dueJob.jobType === 'CITY_BUILDING_DEMOLISH_COMPLETE') {
      uow.state.world.clock.simTimeMs = Number(dueJob.dueSimTimeMs);
      resolveBuildingDemolishJob(dueJob, uow.state, uow.scheduler, uow.eventStream);
      completedJobIds.push({ jobId: dueJob.jobId, completedAtSimMs: Number(dueJob.dueSimTimeMs) });
      completedCount += 1;
    } else if (dueJob.jobType === 'CITY_BUILDING_MOVE_COMPLETE') {
      uow.state.world.clock.simTimeMs = Number(dueJob.dueSimTimeMs);
      resolveBuildingMoveJob(dueJob, uow.state, uow.scheduler, uow.eventStream);
      completedJobIds.push({ jobId: dueJob.jobId, completedAtSimMs: Number(dueJob.dueSimTimeMs) });
      completedCount += 1;
    }
  }

  uow.state.world.clock.simTimeMs = Math.max(savedSim, currentSimTimeMs);
  syncAllCityBuildQueueMirrors(uow.state);
  return { completedCount, completedJobIds };
}

// Persist all mutated aggregates, scheduled_jobs diff, and recipient-scoped player_events atomically
export async function persistUnitOfWorkChanges(client, {
  campaignId,
  playerRow,
  cityRows,
  uow,
  completedJobIds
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
       ON CONFLICT (job_id) DO UPDATE SET due_sim_time_ms = EXCLUDED.due_sim_time_ms, payload = EXCLUDED.payload`,
      [uj.jobId, uj.campaignId, uj.ownerPlayerId, uj.cityId, uj.jobType, uj.queueItemId, uj.dueSimTimeMs, uj.seq, JSON.stringify(uj.payload)]
    );
  }

  // Persist player aggregate (construction queue, progression, tasks, event/job seqs, version)
  const nextPlayerQueue = (uow.state.world.constructionQueues && uow.state.world.constructionQueues[playerId]) || [];
  const pUpd = await client.query(
    `UPDATE campaign_players
     SET construction_queue = $3::jsonb,
         progression = $4::jsonb,
         tasks = $5::jsonb,
         next_event_seq = $6,
         next_job_seq = $7,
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
      jobDiff.nextJobSeq
    ]
  );

  // Persist each locked city owned by this player (only bump version for cities that actually changed)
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
    const nextLog = JSON.stringify(boundedLog);
    const changed =
      nextStockpile !== JSON.stringify(orig.stockpile || {}) ||
      nextBuildings !== JSON.stringify(orig.buildings || {}) ||
      nextPlots !== JSON.stringify(orig.plots || []) ||
      nextPop !== JSON.stringify(orig.population || {}) ||
      nextLog !== JSON.stringify(orig.accounting_log || []) ||
      Number(live.level || 1) !== Number(orig.level || 1);

    if (changed) {
      const cUpd = await client.query(
        `UPDATE cities
         SET level = $3,
             stockpile = $4::jsonb,
             buildings = $5::jsonb,
             plots = $6::jsonb,
             population = $7::jsonb,
             accounting_log = $8::jsonb,
             version = version + 1
         WHERE campaign_id = $1 AND city_id = $2
         RETURNING version`,
        [campaignId, orig.city_id, Number(live.level || 1), nextStockpile, nextBuildings, nextPlots, nextPop, nextLog]
      );
      updatedCityVersions[orig.city_id] = Number(cUpd.rows[0].version);
    } else {
      updatedCityVersions[orig.city_id] = Number(orig.version);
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

      // Lock actor's owned cities in deterministic city_id ASC order (Lock Order Step 2)
      const citiesRes = await client.query(
        `SELECT * FROM cities
         WHERE campaign_id = $1 AND owner_player_id = $2
         ORDER BY city_id ASC
         FOR UPDATE`,
        [campaignId, playerId]
      );
      const cityRows = citiesRes.rows;

      // Lock actor's pending scheduled_jobs in deterministic order (Lock Order Step 3)
      const jobsRes = await client.query(
        `SELECT * FROM scheduled_jobs
         WHERE campaign_id = $1 AND owner_player_id = $2 AND status = 'pending'
         ORDER BY due_sim_time_ms ASC, seq ASC
         FOR UPDATE`,
        [campaignId, playerId]
      );
      const pendingJobRows = jobsRes.rows;

      const wallNowMs = serverClock.nowWallMs();
      const simTimeMs = serverClock.computeCampaignSimTimeMs(campaignRow, wallNowMs);
      const uow = hydrateScopedUnitOfWork({
        campaignRow,
        playerRow,
        cityRows,
        pendingJobRows,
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
        // Re-authorized identical replay: return stored outcome + fresh authorized projection
        const freshCitiesProj = projectOwnedCitiesSummary(uow.state, trustedCtx);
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
            simTimeMs: simTimeMs,
            cityProjection: (freshCityProj && freshCityProj.ok) ? freshCityProj.data : null,
            ownedCitiesProjection: (freshCitiesProj && freshCitiesProj.ok) ? freshCitiesProj.data : null,
            projection: {
              city: freshCityObj,
              cities: freshCitiesArr,
              playerBuildQueue: freshQueue
            },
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

      // 4. Reconcile overdue pending jobs for this player before applying new command (respect pause!)
      const reconciled = campaignRow.clock_paused
        ? { completedCount: 0, completedJobIds: [] }
        : reconcileOverduePlayerJobsInUnitOfWork(uow, simTimeMs);

      // 5. Execute command through shared appCommandRouter + executeWargameCommand
      const simHostShim = {
        state: uow.state,
        runtime: uow.runtime,
        scheduler: uow.scheduler,
        eventStream: uow.eventStream,
        dispatch: (cmd) => dispatchWargameCommand(cmd, uow.state, uow.scheduler, uow.eventStream, uow.runtime)
      };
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
        // Rejected command: ZERO domain mutation! (If overdue jobs completed, roll back cleanly so rejection leaves zero domain mutation from this call)
        await client.query('ROLLBACK');
        const status = (outcome && (outcome.code === COMMAND_ERROR_CODES.OWNERSHIP_MISMATCH || outcome.code === COMMAND_ERROR_CODES.PRIVILEGE_DENIED || outcome.code === COMMAND_ERROR_CODES.FORGED_AUTHORITY_IN_REQUEST))
          ? 403
          : 400;
        return {
          httpStatus: status,
          body: {
            ok: false,
            code: (outcome && outcome.code) || COMMAND_ERROR_CODES.EXECUTION_REJECTED,
            reason: (outcome && outcome.reason) || 'Command rejected.',
            data: null
          }
        };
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
        uow,
        completedJobIds: reconciled.completedJobIds
      });

      const targetCityId = val.scope.cityId || (outcome.data && outcome.data.queueItem && outcome.data.queueItem.cityId) || null;
      const cityProj = targetCityId ? projectCityView(uow.state, targetCityId, trustedCtx) : null;
      const ownedProj = projectOwnedCitiesSummary(uow.state, trustedCtx);
      const liveQueue = (uow.state.world.constructionQueues && uow.state.world.constructionQueues[playerId]) || [];
      const cityObj = (cityProj && cityProj.ok && cityProj.data && cityProj.data.city)
        ? Object.assign({}, cityProj.data.city, { buildings: Object.assign({}, (uow.state.world.cities[targetCityId] && uow.state.world.cities[targetCityId].buildings) || {}) })
        : null;
      const citiesArr = (ownedProj && ownedProj.ok && ownedProj.data && Array.isArray(ownedProj.data.ownedCities))
        ? ownedProj.data.ownedCities
        : [];
      const commandId = 'cmd_' + crypto.randomBytes(8).toString('hex');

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
        projection: {
          city: cityObj,
          cities: citiesArr,
          playerBuildQueue: liveQueue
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
