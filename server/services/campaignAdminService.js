// Campaign Administration, Authoritative Clock Controls & Operational Monitoring Services (ADM-01C)
// Read paths perform ZERO database writes. Clock pause/resume reuses server/services/clock.js
// inside a single ACID transaction with idempotency, optimistic versioning, and append-only audit logging.

import crypto from 'node:crypto';
import { setCampaignClockPaused } from './clock.js';
import { writeAuditRecord, verifyRecentAuthOrReauth } from '../auth/adminAuth.js';

function _canonicalStringify(val) {
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return '[' + val.map(_canonicalStringify).join(',') + ']';
  const keys = Object.keys(val).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + _canonicalStringify(val[k])).join(',') + '}';
}

function _hashPayload(obj) {
  return crypto.createHash('sha256').update(_canonicalStringify(obj || {})).digest('hex');
}

function _clampPagination(pageRaw, pageSizeRaw, maxPageSize = 50) {
  const pNum = Number(pageRaw);
  const psNum = Number(pageSizeRaw);
  const page = Number.isFinite(pNum) ? Math.max(1, Math.min(1_000_000, Math.floor(pNum))) : 1;
  const pageSize = Number.isFinite(psNum) ? Math.max(1, Math.min(maxPageSize, Math.floor(psNum))) : 20;
  return { page, pageSize, offset: (page - 1) * pageSize };
}

function _actorLabel(admin) {
  return (admin && (admin.actorIdentifier || admin.username || admin.email || admin.accountId)) || 'admin';
}

function _isRetryablePgError(err) {
  return Boolean(err && (err.code === '40001' || err.code === '40P01'));
}

async function _checkAdminIdempotency(client, actorAccountId, idempotencyKey, operation, payloadHash) {
  if (!idempotencyKey) return { hit: false };
  await client.query(`SELECT pg_advisory_xact_lock(hashtext('adm_idem:' || $1 || ':' || $2))`, [actorAccountId, idempotencyKey]);
  const res = await client.query(
    `SELECT operation, payload_sha256, http_status, response_json
     FROM admin_idempotency_receipts
     WHERE actor_account_id = $1 AND idempotency_key = $2`,
    [actorAccountId, idempotencyKey]
  );
  if (res.rowCount === 0) return { hit: false };
  const row = res.rows[0];
  if (row.operation !== operation || row.payload_sha256 !== payloadHash) {
    return {
      hit: true,
      httpStatus: 409,
      body: { ok: false, code: 'IDEMPOTENCY_CONFLICT', reason: 'Idempotency key already used with different operation or payload.' }
    };
  }
  return {
    hit: true,
    httpStatus: Number(row.http_status || 200),
    body: Object.assign({}, row.response_json, { idempotentReplay: true })
  };
}

async function _saveAdminIdempotency(client, actorAccountId, idempotencyKey, operation, payloadHash, httpStatus, body) {
  if (!idempotencyKey) return;
  await client.query(
    `INSERT INTO admin_idempotency_receipts (actor_account_id, idempotency_key, operation, payload_sha256, http_status, response_json)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)
     ON CONFLICT (actor_account_id, idempotency_key) DO NOTHING`,
    [actorAccountId, idempotencyKey, operation, payloadHash, httpStatus, JSON.stringify(body)]
  );
}

function _projectCampaignSummaryRow(r, serverClock, wallNowMs) {
  const simTimeMs = serverClock.computeCampaignSimTimeMs(r, wallNowMs);
  const paused = Boolean(r.clock_paused);
  const earliestDue = r.earliest_due_sim_time_ms !== null && r.earliest_due_sim_time_ms !== undefined
    ? Number(r.earliest_due_sim_time_ms)
    : null;
  const dueCount = Number(r.due_job_count || 0);
  const overdueLagMs = (!paused && earliestDue !== null && earliestDue <= simTimeMs)
    ? Math.max(0, simTimeMs - earliestDue)
    : 0;

  return {
    campaignId: r.campaign_id,
    name: r.name,
    seedCode: r.seed_code,
    clockPaused: paused,
    clockStatus: paused ? 'paused' : 'running',
    simTimeMs,
    wallTimeMs: wallNowMs,
    clockSpeedMultiplier: Number(r.clock_speed_multiplier || 1.0),
    clockSimAnchorMs: Number(r.clock_sim_anchor_ms || 0),
    clockWallAnchorMs: Number(r.clock_wall_anchor_ms || 0),
    clockHighWaterWallMs: Number(r.clock_high_water_wall_ms || 0),
    version: Number(r.version || 1),
    createdAt: r.created_at,
    counts: {
      members: Number(r.member_count || 0),
      activeMembers: Number(r.active_member_count || 0),
      cities: Number(r.city_count || 0),
      pendingJobs: Number(r.pending_job_count || 0),
      dueJobs: dueCount,
      completedJobs: Number(r.completed_job_count || 0),
      cancelledJobs: Number(r.cancelled_job_count || 0)
    },
    earliestDueSimTimeMs: earliestDue,
    overdueLagMs,
    lastActivityAt: r.last_activity_at || null
  };
}

// ---------------------------------------------------------------------------
// 1. Campaign List (Paginated, Searchable, Zero DB Writes)
// ---------------------------------------------------------------------------
export async function listCampaigns({ pool, serverClock, search = '', status = '', page = 1, pageSize = 20 }) {
  const pag = _clampPagination(page, pageSize, 50);
  const wallNowMs = serverClock.nowWallMs();
  const where = [];
  const params = [];

  const cleanSearch = String(search || '').trim();
  if (cleanSearch) {
    params.push('%' + cleanSearch.slice(0, 120) + '%');
    where.push(`(c.campaign_id ILIKE $${params.length} OR c.name ILIKE $${params.length} OR c.seed_code ILIKE $${params.length})`);
  }
  const cleanStatus = String(status || '').trim().toLowerCase();
  if (cleanStatus === 'paused') {
    where.push('c.clock_paused = TRUE');
  } else if (cleanStatus === 'running') {
    where.push('c.clock_paused = FALSE');
  }

  const whereSql = where.length > 0 ? ('WHERE ' + where.join(' AND ')) : '';
  const countRes = await pool.query(`SELECT COUNT(*)::int AS total FROM campaigns c ${whereSql}`, params);

  const listParams = params.concat([pag.pageSize, pag.offset]);
  const rowsRes = await pool.query(
    `SELECT c.*,
            (SELECT COUNT(*)::int FROM campaign_players cp WHERE cp.campaign_id = c.campaign_id) AS member_count,
            (SELECT COUNT(*)::int FROM campaign_players cp WHERE cp.campaign_id = c.campaign_id AND cp.status = 'active') AS active_member_count,
            (SELECT COUNT(*)::int FROM cities ct WHERE ct.campaign_id = c.campaign_id) AS city_count,
            (SELECT COUNT(*)::int FROM scheduled_jobs sj WHERE sj.campaign_id = c.campaign_id AND sj.status = 'pending') AS pending_job_count,
            (SELECT COUNT(*)::int FROM scheduled_jobs sj WHERE sj.campaign_id = c.campaign_id AND sj.status = 'completed') AS completed_job_count,
            (SELECT COUNT(*)::int FROM scheduled_jobs sj WHERE sj.campaign_id = c.campaign_id AND sj.status = 'cancelled') AS cancelled_job_count,
            (SELECT MIN(sj.due_sim_time_ms) FROM scheduled_jobs sj WHERE sj.campaign_id = c.campaign_id AND sj.status = 'pending') AS earliest_due_sim_time_ms,
            GREATEST(
              (SELECT MAX(pe.created_at) FROM player_events pe WHERE pe.campaign_id = c.campaign_id),
              (SELECT MAX(cr.created_at) FROM command_receipts cr WHERE cr.campaign_id = c.campaign_id)
            ) AS last_activity_at
     FROM campaigns c
     ${whereSql}
     ORDER BY c.campaign_id ASC
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams
  );

  // Compute exact due_job_count per campaign using each campaign's authoritative simTimeMs
  const campaigns = [];
  for (const r of rowsRes.rows) {
    const simTimeMs = serverClock.computeCampaignSimTimeMs(r, wallNowMs);
    const dueRes = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM scheduled_jobs
       WHERE campaign_id = $1 AND status = 'pending' AND due_sim_time_ms <= $2`,
      [r.campaign_id, simTimeMs]
    );
    r.due_job_count = dueRes.rows[0].cnt;
    campaigns.push(_projectCampaignSummaryRow(r, serverClock, wallNowMs));
  }

  return {
    ok: true,
    wallTimeMs: wallNowMs,
    page: pag.page,
    pageSize: pag.pageSize,
    total: countRes.rows[0].total,
    campaigns
  };
}

// ---------------------------------------------------------------------------
// 2. Campaign Detail (Read-Only, Authoritative Clock + Job Posture)
// ---------------------------------------------------------------------------
export async function getCampaignDetail({ pool, serverClock, campaignId }) {
  const wallNowMs = serverClock.nowWallMs();
  const res = await pool.query(
    `SELECT c.*,
            (SELECT COUNT(*)::int FROM campaign_players cp WHERE cp.campaign_id = c.campaign_id) AS member_count,
            (SELECT COUNT(*)::int FROM campaign_players cp WHERE cp.campaign_id = c.campaign_id AND cp.status = 'active') AS active_member_count,
            (SELECT COUNT(*)::int FROM cities ct WHERE ct.campaign_id = c.campaign_id) AS city_count,
            (SELECT COUNT(*)::int FROM scheduled_jobs sj WHERE sj.campaign_id = c.campaign_id AND sj.status = 'pending') AS pending_job_count,
            (SELECT COUNT(*)::int FROM scheduled_jobs sj WHERE sj.campaign_id = c.campaign_id AND sj.status = 'completed') AS completed_job_count,
            (SELECT COUNT(*)::int FROM scheduled_jobs sj WHERE sj.campaign_id = c.campaign_id AND sj.status = 'cancelled') AS cancelled_job_count,
            (SELECT MIN(sj.due_sim_time_ms) FROM scheduled_jobs sj WHERE sj.campaign_id = c.campaign_id AND sj.status = 'pending') AS earliest_due_sim_time_ms,
            GREATEST(
              (SELECT MAX(pe.created_at) FROM player_events pe WHERE pe.campaign_id = c.campaign_id),
              (SELECT MAX(cr.created_at) FROM command_receipts cr WHERE cr.campaign_id = c.campaign_id)
            ) AS last_activity_at
     FROM campaigns c
     WHERE c.campaign_id = $1`,
    [campaignId]
  );
  if (res.rowCount === 0) {
    return { httpStatus: 404, body: { ok: false, code: 'NOT_FOUND', reason: 'Campaign not found.' } };
  }
  const row = res.rows[0];
  const simTimeMs = serverClock.computeCampaignSimTimeMs(row, wallNowMs);
  const dueRes = await pool.query(
    `SELECT COUNT(*)::int AS cnt FROM scheduled_jobs
     WHERE campaign_id = $1 AND status = 'pending' AND due_sim_time_ms <= $2`,
    [campaignId, simTimeMs]
  );
  row.due_job_count = dueRes.rows[0].cnt;

  return {
    httpStatus: 200,
    body: {
      ok: true,
      campaign: _projectCampaignSummaryRow(row, serverClock, wallNowMs)
    }
  };
}

// ---------------------------------------------------------------------------
// 3. Explicit Authoritative Pause / Resume (ACID, Idempotent, Audited, Reauth-Guarded)
// ---------------------------------------------------------------------------
export async function setCampaignPauseState({
  pool,
  serverClock,
  auth,
  admin,
  correlationId,
  idempotencyKey,
  campaignId,
  targetPaused,
  expectedVersion = undefined,
  reason = '',
  reauthPassword = '',
  maxRetries = 3,
  injectFailureBeforeCommit = null
}) {
  if (typeof targetPaused !== 'boolean') {
    return { httpStatus: 400, body: { ok: false, code: 'INVALID_PAYLOAD', reason: 'Explicit pause/resume intent is required.' } };
  }
  if (expectedVersion !== undefined && (!Number.isInteger(Number(expectedVersion)) || Number(expectedVersion) < 1)) {
    return { httpStatus: 400, body: { ok: false, code: 'INVALID_PAYLOAD', reason: 'expectedVersion must be a positive integer.' } };
  }
  if (reauthPassword !== undefined && reauthPassword !== null && typeof reauthPassword !== 'string') {
    return { httpStatus: 400, body: { ok: false, code: 'INVALID_PAYLOAD', reason: 'reauthPassword must be a string.' } };
  }

  const reauth = await verifyRecentAuthOrReauth({
    auth,
    pool,
    adminSession: admin,
    reauthPassword
  });
  if (!reauth.ok) {
    return { httpStatus: 403, body: { ok: false, code: reauth.code, reason: reauth.reason } };
  }

  const idemKey = String(idempotencyKey || '').trim().slice(0, 128);
  const cleanReason = String(reason || '').trim().slice(0, 240) || null;
  const op = targetPaused ? 'admin.campaign.pause' : 'admin.campaign.resume';
  const payloadHash = _hashPayload({
    campaignId,
    targetPaused,
    expectedVersion: expectedVersion !== undefined ? Number(expectedVersion) : null,
    reason: cleanReason
  });

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const idem = await _checkAdminIdempotency(client, admin.accountId, idemKey, op, payloadHash);
      if (idem.hit) {
        await client.query('COMMIT');
        return { httpStatus: idem.httpStatus, body: idem.body };
      }

      // Lock ONLY campaigns row FOR UPDATE (no campaign_players lock -> zero deadlock with player commands/scheduler!)
      const campRes = await client.query('SELECT * FROM campaigns WHERE campaign_id = $1 FOR UPDATE', [campaignId]);
      if (campRes.rowCount === 0) {
        await client.query('ROLLBACK');
        return { httpStatus: 404, body: { ok: false, code: 'NOT_FOUND', reason: 'Campaign not found.' } };
      }
      const beforeRow = campRes.rows[0];
      const beforeVersion = Number(beforeRow.version || 1);
      const beforePaused = Boolean(beforeRow.clock_paused);

      if (expectedVersion !== undefined && Number(expectedVersion) !== beforeVersion) {
        await client.query('ROLLBACK');
        return {
          httpStatus: 409,
          body: {
            ok: false,
            code: 'VERSION_CONFLICT',
            reason: 'Campaign clock was modified concurrently; refresh and retry.',
            currentVersion: beforeVersion,
            clockPaused: beforePaused
          }
        };
      }

      if (beforePaused === targetPaused) {
        await client.query('ROLLBACK');
        return {
          httpStatus: 409,
          body: {
            ok: false,
            code: targetPaused ? 'ALREADY_PAUSED' : 'ALREADY_RUNNING',
            reason: targetPaused ? 'Campaign clock is already paused.' : 'Campaign clock is already running.',
            currentVersion: beforeVersion,
            clockPaused: beforePaused
          }
        };
      }

      const wallNowMs = serverClock.nowWallMs();
      const beforeSimMs = serverClock.computeCampaignSimTimeMs(beforeRow, wallNowMs);
      const updatedRow = await setCampaignClockPaused(client, campaignId, targetPaused, wallNowMs);
      const afterSimMs = serverClock.computeCampaignSimTimeMs(updatedRow, wallNowMs);

      const audit = await writeAuditRecord(client, {
        correlationId,
        actorAccountId: admin.accountId,
        actorEmail: _actorLabel(admin),
        targetType: 'campaign',
        targetId: campaignId,
        operation: op,
        outcome: 'succeeded',
        summary: {
          campaignId,
          beforePaused,
          afterPaused: Boolean(updatedRow.clock_paused),
          beforeSimMs,
          afterSimMs,
          beforeVersion,
          afterVersion: Number(updatedRow.version),
          reason: cleanReason,
          reauthMethod: reauth.method
        }
      });

      const respBody = {
        ok: true,
        code: 'OK',
        actionId: audit.actionId,
        idempotentReplay: false,
        campaign: {
          campaignId: updatedRow.campaign_id,
          name: updatedRow.name,
          clockPaused: Boolean(updatedRow.clock_paused),
          clockStatus: updatedRow.clock_paused ? 'paused' : 'running',
          simTimeMs: afterSimMs,
          wallTimeMs: wallNowMs,
          clockSimAnchorMs: Number(updatedRow.clock_sim_anchor_ms || 0),
          clockWallAnchorMs: Number(updatedRow.clock_wall_anchor_ms || 0),
          clockHighWaterWallMs: Number(updatedRow.clock_high_water_wall_ms || 0),
          version: Number(updatedRow.version)
        }
      };

      await _saveAdminIdempotency(client, admin.accountId, idemKey, op, payloadHash, 200, respBody);
      if (typeof injectFailureBeforeCommit === 'function') injectFailureBeforeCommit();
      await client.query('COMMIT');
      return { httpStatus: 200, body: respBody };
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch (_e) {}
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

// ---------------------------------------------------------------------------
// 4. Read-Only Scheduled Jobs Inspection (Safe Allowlisted Metadata Only)
// ---------------------------------------------------------------------------
export async function listCampaignJobs({ pool, serverClock, campaignId, status = '', page = 1, pageSize = 25 }) {
  const pag = _clampPagination(page, pageSize, 50);
  const wallNowMs = serverClock.nowWallMs();

  const campRes = await pool.query('SELECT * FROM campaigns WHERE campaign_id = $1', [campaignId]);
  if (campRes.rowCount === 0) {
    return { httpStatus: 404, body: { ok: false, code: 'NOT_FOUND', reason: 'Campaign not found.' } };
  }
  const campRow = campRes.rows[0];
  const simTimeMs = serverClock.computeCampaignSimTimeMs(campRow, wallNowMs);
  const paused = Boolean(campRow.clock_paused);

  // Summary counts (using campaign game clock for due check!)
  const sumRes = await pool.query(
    `SELECT
       COUNT(*) FILTER (WHERE status = 'pending')::int AS pending,
       COUNT(*) FILTER (WHERE status = 'pending' AND due_sim_time_ms <= $2)::int AS due,
       COUNT(*) FILTER (WHERE status = 'completed')::int AS completed,
       COUNT(*) FILTER (WHERE status = 'cancelled')::int AS cancelled,
       MIN(due_sim_time_ms) FILTER (WHERE status = 'pending') AS earliest_due_sim_time_ms
     FROM scheduled_jobs
     WHERE campaign_id = $1`,
    [campaignId, simTimeMs]
  );
  const s = sumRes.rows[0];
  const earliestDue = s.earliest_due_sim_time_ms !== null && s.earliest_due_sim_time_ms !== undefined
    ? Number(s.earliest_due_sim_time_ms)
    : null;

  const where = ['campaign_id = $1'];
  const params = [campaignId];
  const cleanStatus = String(status || '').trim().toLowerCase();
  if (cleanStatus === 'pending' || cleanStatus === 'completed' || cleanStatus === 'cancelled') {
    params.push(cleanStatus);
    where.push(`status = $${params.length}`);
  } else if (cleanStatus === 'due') {
    params.push(simTimeMs);
    where.push(`status = 'pending' AND due_sim_time_ms <= $${params.length}`);
  }

  const whereSql = 'WHERE ' + where.join(' AND ');
  const countRes = await pool.query(`SELECT COUNT(*)::int AS total FROM scheduled_jobs ${whereSql}`, params);

  const listParams = params.concat([pag.pageSize, pag.offset]);
  // Strictly select allowlisted non-payload columns (NEVER expose raw payload JSONB!)
  const rowsRes = await pool.query(
    `SELECT job_id, campaign_id, owner_player_id, city_id, job_type, queue_item_id,
            due_sim_time_ms, seq, status, completed_at_sim_ms, created_at
     FROM scheduled_jobs
     ${whereSql}
     ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END ASC,
              due_sim_time_ms ASC, seq ASC
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams
  );

  return {
    httpStatus: 200,
    body: {
      ok: true,
      campaignId,
      clockPaused: paused,
      simTimeMs,
      wallTimeMs: wallNowMs,
      summary: {
        pending: Number(s.pending || 0),
        due: Number(s.due || 0),
        completed: Number(s.completed || 0),
        cancelled: Number(s.cancelled || 0),
        earliestDueSimTimeMs: earliestDue,
        overdueLagMs: (!paused && earliestDue !== null && earliestDue <= simTimeMs)
          ? Math.max(0, simTimeMs - earliestDue)
          : 0,
        note: 'Completed/cancelled counts reflect persisted scheduled_jobs rows; failed-attempt counters are process-local in Diagnostics.'
      },
      page: pag.page,
      pageSize: pag.pageSize,
      total: countRes.rows[0].total,
      jobs: rowsRes.rows.map((j) => {
        const dueMs = Number(j.due_sim_time_ms || 0);
        const isDue = j.status === 'pending' && dueMs <= simTimeMs;
        let stateLabel = j.status;
        if (j.status === 'pending') {
          if (paused && isDue) stateLabel = 'paused_due';
          else if (paused) stateLabel = 'paused_pending';
          else if (isDue) stateLabel = 'due';
        }
        return {
          jobId: j.job_id,
          jobType: j.job_type,
          status: j.status,
          stateLabel,
          isDue,
          dueSimTimeMs: dueMs,
          remainingSimMs: j.status === 'pending' ? Math.max(0, dueMs - simTimeMs) : 0,
          completedAtSimMs: j.completed_at_sim_ms !== null ? Number(j.completed_at_sim_ms) : null,
          ownerPlayerId: j.owner_player_id,
          cityId: j.city_id,
          queueItemId: j.queue_item_id || null,
          createdAt: j.created_at
        };
      })
    }
  };
}

// ---------------------------------------------------------------------------
// 5. Service Health & Operational Diagnostics (Zero Secrets, Zero Raw Paths)
// ---------------------------------------------------------------------------
export async function getServiceDiagnostics({ pool, serverClock, scheduler, config }) {
  const checkedAt = new Date().toISOString();
  const wallNowMs = serverClock.nowWallMs();
  const workerMetrics = scheduler ? scheduler.getMetrics() : {
    running: false,
    workerState: 'stopped',
    processLocal: true,
    ticks: 0,
    jobsCompleted: 0,
    lastLagMs: 0,
    maxLagMs: 0,
    errors: 0,
    lastError: null,
    startedAt: null,
    lastPollAt: null,
    lastSuccessAt: null,
    recentErrors: []
  };

  let dbConnected = false;
  let dbLatencyMs = null;
  let dbErrorClassification = null;
  let totalCampaigns = null;
  let runningCampaigns = null;
  let pausedCampaigns = null;
  let pendingJobsTotal = null;
  let dueJobsUnpausedTotal = null;
  let dueJobsPausedTotal = null;

  const t0 = Date.now();
  try {
    await pool.query('SELECT 1');
    dbConnected = true;
    dbLatencyMs = Date.now() - t0;

    const campsRes = await pool.query('SELECT * FROM campaigns');
    totalCampaigns = campsRes.rowCount;
    runningCampaigns = 0;
    pausedCampaigns = 0;
    pendingJobsTotal = 0;
    dueJobsUnpausedTotal = 0;
    dueJobsPausedTotal = 0;

    for (const c of campsRes.rows) {
      const paused = Boolean(c.clock_paused);
      if (paused) pausedCampaigns += 1;
      else runningCampaigns += 1;
      const simMs = serverClock.computeCampaignSimTimeMs(c, wallNowMs);
      const jRes = await pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE status = 'pending')::int AS pending,
           COUNT(*) FILTER (WHERE status = 'pending' AND due_sim_time_ms <= $2)::int AS due
         FROM scheduled_jobs WHERE campaign_id = $1`,
        [c.campaign_id, simMs]
      );
      pendingJobsTotal += Number(jRes.rows[0].pending || 0);
      if (paused) dueJobsPausedTotal += Number(jRes.rows[0].due || 0);
      else dueJobsUnpausedTotal += Number(jRes.rows[0].due || 0);
    }
  } catch (err) {
    dbConnected = false;
    dbLatencyMs = Date.now() - t0;
    dbErrorClassification = (err && err.code) ? `pg_${err.code}` : 'database_unavailable';
  }

  let overallStatus = 'healthy';
  if (!dbConnected) {
    overallStatus = 'unavailable';
  } else if (workerMetrics.workerState === 'stopped' || workerMetrics.workerState === 'stale' || workerMetrics.workerState === 'degraded') {
    overallStatus = 'degraded';
  } else if (totalCampaigns > 0 && runningCampaigns === 0 && pausedCampaigns > 0) {
    overallStatus = 'paused';
  } else if (pendingJobsTotal === 0) {
    overallStatus = 'healthy_idle';
  }

  return {
    ok: true,
    checkedAt,
    wallTimeMs: wallNowMs,
    environment: (config && config.isProduction) ? 'production' : (config && config.isTest ? 'test' : 'dev'),
    milestone: 'ADM-01C',
    overallStatus,
    process: {
      uptimeSec: Math.floor(process.uptime()),
      nodeVersion: process.version,
      processLocalMetricsNote: 'Process uptime and worker tick/error counters are process-local and reset on backend restart.'
    },
    database: {
      status: dbConnected ? 'connected' : 'unavailable',
      latencyMs: dbLatencyMs,
      errorClassification: dbErrorClassification
    },
    scheduler: workerMetrics,
    posture: {
      totalCampaigns,
      runningCampaigns,
      pausedCampaigns,
      pendingJobsTotal,
      dueJobsUnpausedTotal,
      dueJobsPausedTotal
    }
  };
}
