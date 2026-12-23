// Namespaced Administration API Routes (/api/admin/*) (ADM-01B)
// Every route performs fresh server-side Better Auth + account_controls + admin_grants capability checks.
// Strict response allowlists, bounded pagination, rate limiting on sensitive ops, zero secret exposure.

import crypto from 'node:crypto';
import { toWebHeaders } from '../auth/auth.js';
import { ADMIN_CAPABILITIES, resolveAdminSession, writeAuditRecord } from '../auth/adminAuth.js';
import { resolveAdminCredentialPolicy, resolvePlayerCredentialPolicy, isSyntheticAdminEmail } from '../auth/credentialPolicy.js';
import {
  getAdminOverview,
  listAccounts,
  getAccountDetail,
  createAccount,
  updateAccount,
  resetAccountPassword,
  setAccountStatus,
  listAccountSessions,
  revokeAccountSession,
  revokeAllAccountSessions,
  deleteEligibleAccount,
  listMemberships,
  setMembershipStatus,
  listAuditLog
} from '../services/adminService.js';
import {
  listCampaigns,
  getCampaignDetail,
  setCampaignPauseState,
  listCampaignJobs,
  getServiceDiagnostics,
  grantPlayerAccelerators
} from '../services/campaignAdminService.js';
import {
  devAdjustCityResources,
  devAdjustPlayerRp,
  devSetupCityBuilding,
  devGrantCityTroops,
  devApplyRemoteScenario,
  inspectAdminCampaignOverworld,
  devSetupOverworldSettler,
  devSpawnMilitaryTarget
} from '../services/devToolsService.js';

function _createRateLimiter(windowMs, maxRequests) {
  const buckets = new Map();
  return function check(key) {
    const now = Date.now();
    let entry = buckets.get(key);
    if (!entry || now - entry.windowStart >= windowMs) {
      entry = { windowStart: now, count: 0 };
      buckets.set(key, entry);
    }
    entry.count += 1;
    if (buckets.size > 1000) {
      for (const [k, v] of buckets.entries()) {
        if (now - v.windowStart >= windowMs) buckets.delete(k);
      }
    }
    return entry.count <= maxRequests;
  };
}

function _getCorrelationId(req) {
  const hdr = req.headers['x-correlation-id'];
  if (typeof hdr === 'string' && hdr.trim() && hdr.trim().length <= 64) {
    return hdr.trim();
  }
  return 'corr_' + crypto.randomBytes(6).toString('hex');
}

function _getIdempotencyKey(req) {
  const hdr = req.headers['x-idempotency-key'];
  if (typeof hdr === 'string' && hdr.trim()) return hdr.trim().slice(0, 128);
  if (req.body && typeof req.body === 'object' && typeof req.body.idempotencyKey === 'string') {
    return req.body.idempotencyKey.trim().slice(0, 128);
  }
  return '';
}

export function registerAdminRoutes(fastify, { pool, auth, config, serverClock, scheduler }) {
  const checkSensitiveRate = _createRateLimiter(60_000, config.adminSensitiveRateLimitPerMin || 30);

  async function requireAdmin(req, reply, capability) {
    const correlationId = _getCorrelationId(req);
    const res = await resolveAdminSession({
      auth,
      pool,
      headers: req.headers,
      requiredCapability: capability,
      correlationId
    });
    if (!res.ok) {
      reply.code(res.httpStatus).send({ ok: false, code: res.code, reason: res.reason });
      return null;
    }
    return { admin: res.admin, correlationId };
  }

  // Username-based Administrator Sign-In (reuses Better Auth scrypt + signed HttpOnly persistent sessions)
  fastify.post('/api/admin/auth/login', async (req, reply) => {
    const clientKey = 'admin_login:' + (req.ip || 'local');
    if (!checkSensitiveRate(clientKey)) {
      return reply.code(429).send({ ok: false, code: 'RATE_LIMITED', reason: 'Too many administrator login attempts.' });
    }
    const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) ? req.body : {};
    const identifier = String(body.username || body.identifier || body.email || '').trim();
    const password = String(body.password === undefined || body.password === null ? '' : body.password);
    if (!identifier || !password) {
      return reply.code(400).send({ ok: false, code: 'INVALID_CREDENTIALS', reason: 'Username and password are required.' });
    }

    // Look up by username (primary) or legacy email
    const uRes = await pool.query(
      `SELECT u.id, u.username, u.email, u.name,
              COALESCE(ac.status, 'active') AS account_status,
              EXISTS(SELECT 1 FROM admin_grants g WHERE g.account_id = u.id AND g.status = 'active') AS has_admin_grant
       FROM "user" u
       LEFT JOIN account_controls ac ON ac.account_id = u.id
       WHERE LOWER(u.username) = LOWER($1) OR LOWER(u.email) = LOWER($1)
       LIMIT 1`,
      [identifier]
    );
    if (uRes.rowCount === 0) {
      return reply.code(401).send({ ok: false, code: 'INVALID_CREDENTIALS', reason: 'Invalid username or password.' });
    }
    const userRow = uRes.rows[0];
    if (userRow.account_status === 'disabled') {
      return reply.code(403).send({ ok: false, code: 'ACCOUNT_DISABLED', reason: 'This account has been disabled.' });
    }
    if (!userRow.has_admin_grant) {
      try {
        await writeAuditRecord(pool, {
          correlationId: _getCorrelationId(req),
          actorAccountId: userRow.id,
          actorEmail: userRow.username || userRow.email,
          targetType: 'auth',
          targetId: 'admin_login',
          operation: 'admin.auth.denied',
          outcome: 'denied',
          summary: { reason: 'non_admin_login_attempt' }
        });
      } catch (_e) {}
      return reply.code(403).send({ ok: false, code: 'ADMIN_FORBIDDEN', reason: 'Administrator authorization required.' });
    }

    // Delegate password verification + signed HttpOnly persistent session creation to Better Auth
    const baseAuthUrl = config.betterAuthUrl || `http://${config.host}:${config.port}`;
    const webReq = new Request(new URL('/api/auth/sign-in/email', baseAuthUrl).toString(), {
      method: 'POST',
      headers: new Headers({
        'content-type': 'application/json',
        'origin': String(req.headers.origin || (config.allowedOrigins && config.allowedOrigins[0]) || 'http://127.0.0.1:5173')
      }),
      body: JSON.stringify({ email: userRow.email, password })
    });
    const webRes = await auth.handler(webReq);
    if (!webRes.ok) {
      return reply.code(401).send({ ok: false, code: 'INVALID_CREDENTIALS', reason: 'Invalid username or password.' });
    }

    // Post-sign-in TOCTOU check: verify account was not disabled or grant revoked during scrypt
    const postCheck = await pool.query(
      `SELECT COALESCE(ac.status, 'active') AS account_status,
              EXISTS(SELECT 1 FROM admin_grants g WHERE g.account_id = $1 AND g.status = 'active') AS has_admin_grant
       FROM "user" u
       LEFT JOIN account_controls ac ON ac.account_id = u.id
       WHERE u.id = $1`,
      [userRow.id]
    );
    if (postCheck.rowCount === 0 || postCheck.rows[0].account_status === 'disabled' || !postCheck.rows[0].has_admin_grant) {
      await pool.query('DELETE FROM "session" WHERE "userId" = $1', [userRow.id]);
      return reply.code(403).send({ ok: false, code: 'ADMIN_FORBIDDEN', reason: 'Administrator access is not active.' });
    }

    const setCookies = typeof webRes.headers.getSetCookie === 'function' ? webRes.headers.getSetCookie() : [];
    if (setCookies.length > 0) {
      reply.header('set-cookie', setCookies);
    }
    return reply.code(200).send({
      ok: true,
      admin: {
        accountId: userRow.id,
        username: userRow.username || null,
        email: isSyntheticAdminEmail(userRow.email) ? null : userRow.email,
        name: userRow.name
      }
    });
  });

  // Independent Administrator Sign-Out (clears ONLY the isolated /api/admin cookie; never disrupts player session)
  fastify.post('/api/admin/auth/logout', async (req, reply) => {
    const baseAuthUrl = config.betterAuthUrl || `http://${config.host}:${config.port}`;
    const cleanHeaders = new Headers({
      'content-type': 'application/json',
      'origin': String(req.headers.origin || (config.allowedOrigins && config.allowedOrigins[0]) || 'http://127.0.0.1:5173')
    });
    if (req.headers.cookie) cleanHeaders.set('cookie', String(req.headers.cookie));
    if (req.headers['user-agent']) cleanHeaders.set('user-agent', String(req.headers['user-agent']));

    let setCookies = [];
    try {
      const webReq = new Request(new URL('/api/auth/sign-out', baseAuthUrl).toString(), {
        method: 'POST',
        headers: cleanHeaders,
        body: '{}'
      });
      const webRes = await auth.handler(webReq);
      setCookies = typeof webRes.headers.getSetCookie === 'function' ? webRes.headers.getSetCookie() : [];
      if (!webRes.ok) {
        const sess = await resolveAdminSession({ auth, pool, headers: req.headers, requiredCapability: null, correlationId: _getCorrelationId(req) });
        if (sess && sess.ok && sess.admin && sess.admin.sessionId) {
          await pool.query('DELETE FROM "session" WHERE id = $1', [sess.admin.sessionId]);
        }
      }
    } catch (_e) {}
    if (setCookies.length > 0) {
      reply.header('set-cookie', setCookies);
    } else {
      const secFlag = config.isProduction ? '; Secure' : '';
      reply.header('set-cookie', `aethelgard-admin.session_token=; Max-Age=0; Path=/api/admin; HttpOnly; SameSite=Lax${secFlag}`);
    }
    return reply.code(200).send({ ok: true });
  });

  // Current authenticated administrator identity & capabilities
  fastify.get('/api/admin/me', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.OVERVIEW_READ);
    if (!ctx) return;
    const adminPolicy = resolveAdminCredentialPolicy(config);
    const playerPolicy = resolvePlayerCredentialPolicy(config);
    return {
      ok: true,
      environment: config && config.isTest ? 'test' : 'dev',
      credentialPolicies: {
        admin: {
          isLocalDev: adminPolicy.isLocalDev,
          minUsernameLength: adminPolicy.minUsernameLength,
          minPasswordLength: adminPolicy.minPasswordLength,
          requireComplexity: adminPolicy.requireComplexity
        },
        player: {
          minPasswordLength: playerPolicy.minPasswordLength,
          requireComplexity: playerPolicy.requireComplexity
        }
      },
      admin: {
        accountId: ctx.admin.accountId,
        username: ctx.admin.username || null,
        email: ctx.admin.email || null,
        name: ctx.admin.name,
        capabilities: ctx.admin.capabilities
      }
    };
  });

  // Read-only overview (service readiness & counts)
  fastify.get('/api/admin/overview', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.OVERVIEW_READ);
    if (!ctx) return;
    return await getAdminOverview({ pool, scheduler, config });
  });

  // Paginated account list & search
  fastify.get('/api/admin/accounts', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.ACCOUNTS_READ);
    if (!ctx) return;
    const q = req.query || {};
    return await listAccounts({
      pool,
      search: q.search || '',
      status: q.status || '',
      page: q.page,
      pageSize: q.pageSize
    });
  });

  // Account detail (safe metadata, sessions, memberships, delete eligibility)
  fastify.get('/api/admin/accounts/:accountId', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.ACCOUNTS_READ);
    if (!ctx) return;
    const res = await getAccountDetail({ pool, accountId: String(req.params.accountId || '').trim() });
    if (!res.ok) return reply.code(res.httpStatus || 404).send({ ok: false, code: res.code, reason: res.reason });
    return res;
  });

  // Create account
  fastify.post('/api/admin/accounts', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.ACCOUNTS_CREATE);
    if (!ctx) return;
    if (!checkSensitiveRate('create:' + ctx.admin.accountId)) {
      return reply.code(429).send({ ok: false, code: 'RATE_LIMITED', reason: 'Too many account creation requests.' });
    }
    const res = await createAccount({
      pool,
      auth,
      config,
      admin: ctx.admin,
      correlationId: ctx.correlationId,
      idempotencyKey: _getIdempotencyKey(req),
      body: req.body
    });
    return reply.code(res.httpStatus).send(res.body);
  });

  // Modify account profile (name / email only)
  fastify.patch('/api/admin/accounts/:accountId', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.ACCOUNTS_UPDATE);
    if (!ctx) return;
    const res = await updateAccount({
      pool,
      admin: ctx.admin,
      correlationId: ctx.correlationId,
      accountId: String(req.params.accountId || '').trim(),
      body: req.body
    });
    return reply.code(res.httpStatus).send(res.body);
  });

  // Reset password (requires recent auth or reauthPassword, revokes all target sessions)
  fastify.post('/api/admin/accounts/:accountId/reset-password', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.ACCOUNTS_RESET_PASSWORD);
    if (!ctx) return;
    if (!checkSensitiveRate('pw:' + ctx.admin.accountId)) {
      return reply.code(429).send({ ok: false, code: 'RATE_LIMITED', reason: 'Too many password reset requests.' });
    }
    const res = await resetAccountPassword({
      pool,
      auth,
      config,
      admin: ctx.admin,
      correlationId: ctx.correlationId,
      idempotencyKey: _getIdempotencyKey(req),
      accountId: String(req.params.accountId || '').trim(),
      body: req.body
    });
    return reply.code(res.httpStatus).send(res.body);
  });

  // Disable account
  fastify.post('/api/admin/accounts/:accountId/disable', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.ACCOUNTS_STATUS);
    if (!ctx) return;
    const body = (req.body && typeof req.body === 'object') ? req.body : {};
    const res = await setAccountStatus({
      pool,
      admin: ctx.admin,
      correlationId: ctx.correlationId,
      idempotencyKey: _getIdempotencyKey(req),
      accountId: String(req.params.accountId || '').trim(),
      targetStatus: 'disabled',
      reason: body.reason || ''
    });
    return reply.code(res.httpStatus).send(res.body);
  });

  // Reactivate account
  fastify.post('/api/admin/accounts/:accountId/reactivate', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.ACCOUNTS_STATUS);
    if (!ctx) return;
    const res = await setAccountStatus({
      pool,
      admin: ctx.admin,
      correlationId: ctx.correlationId,
      idempotencyKey: _getIdempotencyKey(req),
      accountId: String(req.params.accountId || '').trim(),
      targetStatus: 'active'
    });
    return reply.code(res.httpStatus).send(res.body);
  });

  // List sessions for account (opaque IDs only, zero tokens)
  fastify.get('/api/admin/accounts/:accountId/sessions', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.SESSIONS_READ);
    if (!ctx) return;
    const res = await listAccountSessions({ pool, accountId: String(req.params.accountId || '').trim() });
    return reply.code(res.httpStatus).send(res.body);
  });

  // Revoke selected session
  fastify.post('/api/admin/accounts/:accountId/sessions/:sessionId/revoke', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.SESSIONS_REVOKE);
    if (!ctx) return;
    const res = await revokeAccountSession({
      pool,
      admin: ctx.admin,
      correlationId: ctx.correlationId,
      accountId: String(req.params.accountId || '').trim(),
      sessionId: String(req.params.sessionId || '').trim()
    });
    return reply.code(res.httpStatus).send(res.body);
  });

  // Revoke all sessions for account
  fastify.post('/api/admin/accounts/:accountId/sessions/revoke-all', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.SESSIONS_REVOKE);
    if (!ctx) return;
    const res = await revokeAllAccountSessions({
      pool,
      admin: ctx.admin,
      correlationId: ctx.correlationId,
      idempotencyKey: _getIdempotencyKey(req),
      accountId: String(req.params.accountId || '').trim()
    });
    return reply.code(res.httpStatus).send(res.body);
  });

  // Permanently delete eligible account (zero gameplay dependencies, recent-auth/reauth + confirmEmail required)
  fastify.post('/api/admin/accounts/:accountId/delete', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.ACCOUNTS_DELETE);
    if (!ctx) return;
    if (!checkSensitiveRate('del:' + ctx.admin.accountId)) {
      return reply.code(429).send({ ok: false, code: 'RATE_LIMITED', reason: 'Too many deletion requests.' });
    }
    const res = await deleteEligibleAccount({
      pool,
      auth,
      admin: ctx.admin,
      correlationId: ctx.correlationId,
      idempotencyKey: _getIdempotencyKey(req),
      accountId: String(req.params.accountId || '').trim(),
      body: req.body
    });
    return reply.code(res.httpStatus).send(res.body);
  });

  // List campaign memberships
  fastify.get('/api/admin/memberships', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.MEMBERSHIPS_READ);
    if (!ctx) return;
    const q = req.query || {};
    return await listMemberships({
      pool,
      campaignId: q.campaignId || '',
      accountId: q.accountId || '',
      page: q.page,
      pageSize: q.pageSize
    });
  });

  // Revoke campaign membership access (preserves player, cities, queues)
  fastify.post('/api/admin/memberships/:campaignId/:playerId/revoke', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.MEMBERSHIPS_MANAGE);
    if (!ctx) return;
    const res = await setMembershipStatus({
      pool,
      admin: ctx.admin,
      correlationId: ctx.correlationId,
      idempotencyKey: _getIdempotencyKey(req),
      campaignId: String(req.params.campaignId || '').trim(),
      playerId: String(req.params.playerId || '').trim(),
      targetStatus: 'revoked'
    });
    return reply.code(res.httpStatus).send(res.body);
  });

  // Reactivate existing campaign membership access
  fastify.post('/api/admin/memberships/:campaignId/:playerId/reactivate', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.MEMBERSHIPS_MANAGE);
    if (!ctx) return;
    const res = await setMembershipStatus({
      pool,
      admin: ctx.admin,
      correlationId: ctx.correlationId,
      idempotencyKey: _getIdempotencyKey(req),
      campaignId: String(req.params.campaignId || '').trim(),
      playerId: String(req.params.playerId || '').trim(),
      targetStatus: 'active'
    });
    return reply.code(res.httpStatus).send(res.body);
  });

  // Append-only audit log query (read-only; no edit/delete audit endpoints exist)
  fastify.get('/api/admin/audit', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.AUDIT_READ);
    if (!ctx) return;
    const q = req.query || {};
    return await listAuditLog({
      pool,
      operation: q.operation || '',
      targetType: q.targetType || '',
      targetId: q.targetId || '',
      outcome: q.outcome || '',
      page: q.page,
      pageSize: q.pageSize
    });
  });

  // -------------------------------------------------------------------------
  // ADM-01C: Campaign Administration, Authoritative Clock & Monitoring Routes
  // -------------------------------------------------------------------------
  fastify.get('/api/admin/campaigns', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.CAMPAIGNS_READ);
    if (!ctx) return;
    const q = req.query || {};
    return await listCampaigns({
      pool,
      serverClock,
      search: q.search || '',
      status: q.status || '',
      page: q.page,
      pageSize: q.pageSize
    });
  });

  fastify.get('/api/admin/campaigns/:campaignId', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.CAMPAIGNS_READ);
    if (!ctx) return;
    const res = await getCampaignDetail({
      pool,
      serverClock,
      campaignId: String(req.params.campaignId || '').trim()
    });
    return reply.code(res.httpStatus).send(res.body);
  });

  fastify.post('/api/admin/campaigns/:campaignId/pause', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.CAMPAIGNS_CLOCK);
    if (!ctx) return;
    if (!checkSensitiveRate('clock:' + ctx.admin.accountId)) {
      return reply.code(429).send({ ok: false, code: 'RATE_LIMITED', reason: 'Too many campaign clock control requests.' });
    }
    const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) ? req.body : {};
    const badPauseKeys = Object.keys(body).filter((k) => !['expectedVersion', 'reason', 'reauthPassword'].includes(k));
    if (badPauseKeys.length > 0) {
      return reply.code(400).send({ ok: false, code: 'INVALID_PAYLOAD', reason: 'Unexpected fields in clock control request.' });
    }
    const res = await setCampaignPauseState({
      pool,
      serverClock,
      auth,
      admin: ctx.admin,
      correlationId: ctx.correlationId,
      idempotencyKey: _getIdempotencyKey(req),
      campaignId: String(req.params.campaignId || '').trim(),
      targetPaused: true,
      expectedVersion: body.expectedVersion,
      reason: body.reason || '',
      reauthPassword: body.reauthPassword
    });
    return reply.code(res.httpStatus).send(res.body);
  });

  fastify.post('/api/admin/campaigns/:campaignId/resume', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.CAMPAIGNS_CLOCK);
    if (!ctx) return;
    if (!checkSensitiveRate('clock:' + ctx.admin.accountId)) {
      return reply.code(429).send({ ok: false, code: 'RATE_LIMITED', reason: 'Too many campaign clock control requests.' });
    }
    const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) ? req.body : {};
    const badResumeKeys = Object.keys(body).filter((k) => !['expectedVersion', 'reason', 'reauthPassword'].includes(k));
    if (badResumeKeys.length > 0) {
      return reply.code(400).send({ ok: false, code: 'INVALID_PAYLOAD', reason: 'Unexpected fields in clock control request.' });
    }
    const res = await setCampaignPauseState({
      pool,
      serverClock,
      auth,
      admin: ctx.admin,
      correlationId: ctx.correlationId,
      idempotencyKey: _getIdempotencyKey(req),
      campaignId: String(req.params.campaignId || '').trim(),
      targetPaused: false,
      expectedVersion: body.expectedVersion,
      reason: body.reason || '',
      reauthPassword: body.reauthPassword
    });
    return reply.code(res.httpStatus).send(res.body);
  });

  fastify.get('/api/admin/campaigns/:campaignId/jobs', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.JOBS_READ);
    if (!ctx) return;
    const q = req.query || {};
    const res = await listCampaignJobs({
      pool,
      serverClock,
      campaignId: String(req.params.campaignId || '').trim(),
      status: q.status || '',
      page: q.page,
      pageSize: q.pageSize
    });
    return reply.code(res.httpStatus).send(res.body);
  });

  fastify.get('/api/admin/diagnostics', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.DIAGNOSTICS_READ);
    if (!ctx) return;
    return await getServiceDiagnostics({ pool, serverClock, scheduler, config });
  });

  fastify.post('/api/admin/campaigns/:campaignId/players/:playerId/accelerators/grant', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.ACCELERATORS_GRANT);
    if (!ctx) return;
    if (!checkSensitiveRate('grant:' + ctx.admin.accountId)) {
      return reply.code(429).send({ ok: false, code: 'RATE_LIMITED', reason: 'Too many accelerator grant requests.' });
    }
    const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) ? req.body : {};
    const badKeys = Object.keys(body).filter((k) => !['mode', 'category', 'durationSec', 'quantity', 'reason', 'reauthPassword'].includes(k));
    if (badKeys.length > 0) {
      return reply.code(400).send({ ok: false, code: 'INVALID_PAYLOAD', reason: 'Unexpected fields in accelerator grant request.' });
    }
    const res = await grantPlayerAccelerators({
      pool,
      auth,
      config,
      admin: ctx.admin,
      correlationId: ctx.correlationId,
      idempotencyKey: _getIdempotencyKey(req),
      campaignId: String(req.params.campaignId || '').trim(),
      playerId: String(req.params.playerId || '').trim(),
      mode: body.mode || 'starting_package',
      category: body.category || '',
      durationSec: body.durationSec,
      quantity: body.quantity,
      reason: body.reason || '',
      reauthPassword: body.reauthPassword
    });
    return reply.code(res.httpStatus).send(res.body);
  });

  // AT-F04.2D (D-02): Bounded Local-Dev-Only Developer Console Endpoints
  fastify.post('/api/admin/campaigns/:campaignId/dev/resources', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.DEV_TOOLS);
    if (!ctx) return;
    if (!checkSensitiveRate('dev:' + ctx.admin.accountId)) {
      return reply.code(429).send({ ok: false, code: 'RATE_LIMITED', reason: 'Too many dev tool requests.' });
    }
    const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) ? req.body : {};
    const bad = Object.keys(body).filter((k) => !['playerId', 'cityId', 'mode', 'resources', 'reason'].includes(k));
    if (bad.length > 0) return reply.code(400).send({ ok: false, code: 'INVALID_PAYLOAD', reason: 'Unexpected fields in dev resources request.' });
    const res = await devAdjustCityResources({
      pool, config, admin: ctx.admin, correlationId: ctx.correlationId, idempotencyKey: _getIdempotencyKey(req),
      campaignId: String(req.params.campaignId || '').trim(),
      playerId: String(body.playerId || '').trim(),
      cityId: String(body.cityId || '').trim(),
      mode: body.mode || 'add',
      resources: body.resources,
      reason: body.reason || ''
    });
    return reply.code(res.httpStatus).send(res.body);
  });

  fastify.post('/api/admin/campaigns/:campaignId/dev/rp', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.DEV_TOOLS);
    if (!ctx) return;
    if (!checkSensitiveRate('dev:' + ctx.admin.accountId)) {
      return reply.code(429).send({ ok: false, code: 'RATE_LIMITED', reason: 'Too many dev tool requests.' });
    }
    const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) ? req.body : {};
    const bad = Object.keys(body).filter((k) => !['playerId', 'currencyId', 'mode', 'amount', 'reason'].includes(k));
    if (bad.length > 0) return reply.code(400).send({ ok: false, code: 'INVALID_PAYLOAD', reason: 'Unexpected fields in dev RP request.' });
    const res = await devAdjustPlayerRp({
      pool, config, admin: ctx.admin, correlationId: ctx.correlationId, idempotencyKey: _getIdempotencyKey(req),
      campaignId: String(req.params.campaignId || '').trim(),
      playerId: String(body.playerId || '').trim(),
      currencyId: body.currencyId || 'rp_general',
      mode: body.mode || 'add',
      amount: body.amount,
      reason: body.reason || ''
    });
    return reply.code(res.httpStatus).send(res.body);
  });

  fastify.post('/api/admin/campaigns/:campaignId/dev/building', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.DEV_TOOLS);
    if (!ctx) return;
    if (!checkSensitiveRate('dev:' + ctx.admin.accountId)) {
      return reply.code(429).send({ ok: false, code: 'RATE_LIMITED', reason: 'Too many dev tool requests.' });
    }
    const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) ? req.body : {};
    const bad = Object.keys(body).filter((k) => !['playerId', 'cityId', 'buildingId', 'level', 'plotIndex', 'reason'].includes(k));
    if (bad.length > 0) return reply.code(400).send({ ok: false, code: 'INVALID_PAYLOAD', reason: 'Unexpected fields in dev building request.' });
    const res = await devSetupCityBuilding({
      pool, config, admin: ctx.admin, correlationId: ctx.correlationId, idempotencyKey: _getIdempotencyKey(req),
      campaignId: String(req.params.campaignId || '').trim(),
      playerId: String(body.playerId || '').trim(),
      cityId: String(body.cityId || '').trim(),
      buildingId: body.buildingId,
      level: body.level,
      plotIndex: body.plotIndex,
      reason: body.reason || ''
    });
    return reply.code(res.httpStatus).send(res.body);
  });

  fastify.post('/api/admin/campaigns/:campaignId/dev/troops', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.DEV_TOOLS);
    if (!ctx) return;
    if (!checkSensitiveRate('dev:' + ctx.admin.accountId)) {
      return reply.code(429).send({ ok: false, code: 'RATE_LIMITED', reason: 'Too many dev tool requests.' });
    }
    const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) ? req.body : {};
    const bad = Object.keys(body).filter((k) => !['playerId', 'cityId', 'troopDefId', 'level', 'quantity', 'reason'].includes(k));
    if (bad.length > 0) return reply.code(400).send({ ok: false, code: 'INVALID_PAYLOAD', reason: 'Unexpected fields in dev troops request.' });
    const res = await devGrantCityTroops({
      pool, config, admin: ctx.admin, correlationId: ctx.correlationId, idempotencyKey: _getIdempotencyKey(req),
      campaignId: String(req.params.campaignId || '').trim(),
      playerId: String(body.playerId || '').trim(),
      cityId: String(body.cityId || '').trim(),
      troopDefId: body.troopDefId,
      level: body.level,
      quantity: body.quantity,
      reason: body.reason || ''
    });
    return reply.code(res.httpStatus).send(res.body);
  });

  fastify.post('/api/admin/campaigns/:campaignId/dev/scenario', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.DEV_TOOLS);
    if (!ctx) return;
    if (!checkSensitiveRate('dev:' + ctx.admin.accountId)) {
      return reply.code(429).send({ ok: false, code: 'RATE_LIMITED', reason: 'Too many dev tool requests.' });
    }
    const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) ? req.body : {};
    const bad = Object.keys(body).filter((k) => !['playerId', 'cityId', 'preset', 'reason'].includes(k));
    if (bad.length > 0) return reply.code(400).send({ ok: false, code: 'INVALID_PAYLOAD', reason: 'Unexpected fields in dev scenario request.' });
    const res = await devApplyRemoteScenario({
      pool, config, admin: ctx.admin, correlationId: ctx.correlationId, idempotencyKey: _getIdempotencyKey(req),
      campaignId: String(req.params.campaignId || '').trim(),
      playerId: String(body.playerId || '').trim(),
      cityId: String(body.cityId || '').trim(),
      preset: body.preset,
      reason: body.reason || ''
    });
    return reply.code(res.httpStatus).send(res.body);
  });

  // Read-only Overworld support inspection (allowed in BOTH dev & production with CAMPAIGNS_READ capability)
  fastify.get('/api/admin/campaigns/:campaignId/overworld', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.CAMPAIGNS_READ);
    if (!ctx) return;
    const playerId = (req.query && typeof req.query.playerId === 'string' && req.query.playerId.trim())
      ? req.query.playerId.trim()
      : null;
    const res = await inspectAdminCampaignOverworld({
      pool,
      campaignId: String(req.params.campaignId || '').trim(),
      playerId
    });
    return reply.code(res.httpStatus).send(res.body);
  });

  // Minimal local-dev/test settler setup (fail-closed 403 ENVIRONMENT_FORBIDDEN in production)
  fastify.post('/api/admin/campaigns/:campaignId/dev/settler', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.DEV_TOOLS);
    if (!ctx) return;
    if (!checkSensitiveRate('dev:' + ctx.admin.accountId)) {
      return reply.code(429).send({ ok: false, code: 'RATE_LIMITED', reason: 'Too many dev tool requests.' });
    }
    const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) ? req.body : {};
    const bad = Object.keys(body).filter((k) => !['playerId', 'x', 'y', 'isExpansionUnit', 'unitName', 'reason'].includes(k));
    if (bad.length > 0) return reply.code(400).send({ ok: false, code: 'INVALID_PAYLOAD', reason: 'Unexpected fields in dev settler request.' });
    const res = await devSetupOverworldSettler({
      pool, config, admin: ctx.admin, correlationId: ctx.correlationId, idempotencyKey: _getIdempotencyKey(req),
      campaignId: String(req.params.campaignId || '').trim(),
      playerId: String(body.playerId || '').trim(),
      x: body.x !== undefined ? body.x : null,
      y: body.y !== undefined ? body.y : null,
      isExpansionUnit: Boolean(body.isExpansionUnit),
      unitName: body.unitName || null,
      reason: body.reason || ''
    });
    return reply.code(res.httpStatus).send(res.body);
  });

  // Minimal local-dev/test military target spawn (fail-closed 403 ENVIRONMENT_FORBIDDEN in production)
  fastify.post('/api/admin/campaigns/:campaignId/dev/military-target', async (req, reply) => {
    const ctx = await requireAdmin(req, reply, ADMIN_CAPABILITIES.DEV_TOOLS);
    if (!ctx) return;
    if (!checkSensitiveRate('dev:' + ctx.admin.accountId)) {
      return reply.code(429).send({ ok: false, code: 'RATE_LIMITED', reason: 'Too many dev tool requests.' });
    }
    const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) ? req.body : {};
    const bad = Object.keys(body).filter((k) => !['playerId', 'cityId', 'enemyPower', 'targetName', 'reason'].includes(k));
    if (bad.length > 0) return reply.code(400).send({ ok: false, code: 'INVALID_PAYLOAD', reason: 'Unexpected fields in dev military-target request.' });
    const res = await devSpawnMilitaryTarget({
      pool, config, admin: ctx.admin, correlationId: ctx.correlationId, idempotencyKey: _getIdempotencyKey(req),
      campaignId: String(req.params.campaignId || '').trim(),
      playerId: String(body.playerId || '').trim(),
      cityId: body.cityId ? String(body.cityId).trim() : null,
      enemyPower: body.enemyPower !== undefined ? body.enemyPower : 100,
      targetName: body.targetName || null,
      reason: body.reason || ''
    });
    return reply.code(res.httpStatus).send(res.body);
  });
}
