// Independent Administrative Authorization Boundary (ADM-01B)
// Fresh server-side Better Auth session + account_controls + admin_grants capability checks on every request.
// Never relies on cached client claims, emails, dev flags, query params, or campaign roles.

import crypto from 'node:crypto';
import { resolveAuthenticatedSession } from './auth.js';
import { isSyntheticAdminEmail } from './credentialPolicy.js';

export const ADMIN_CAPABILITIES = Object.freeze({
  OVERVIEW_READ: 'admin.overview.read',
  ACCOUNTS_READ: 'admin.accounts.read',
  ACCOUNTS_CREATE: 'admin.accounts.create',
  ACCOUNTS_UPDATE: 'admin.accounts.update',
  ACCOUNTS_RESET_PASSWORD: 'admin.accounts.reset_password',
  ACCOUNTS_STATUS: 'admin.accounts.status',
  ACCOUNTS_DELETE: 'admin.accounts.delete',
  SESSIONS_READ: 'admin.sessions.read',
  SESSIONS_REVOKE: 'admin.sessions.revoke',
  MEMBERSHIPS_READ: 'admin.memberships.read',
  MEMBERSHIPS_MANAGE: 'admin.memberships.manage',
  AUDIT_READ: 'admin.audit.read',
  CAMPAIGNS_READ: 'admin.campaigns.read',
  CAMPAIGNS_CLOCK: 'admin.campaigns.clock',
  JOBS_READ: 'admin.jobs.read',
  DIAGNOSTICS_READ: 'admin.diagnostics.read',
  ACCELERATORS_GRANT: 'admin.accelerators.grant',
  DEV_TOOLS: 'admin.dev.tools'
});

const SYSTEM_ADMIN_CAPABILITIES = new Set(Object.values(ADMIN_CAPABILITIES));

export const CAPABILITY_SETS = Object.freeze({
  system_admin: SYSTEM_ADMIN_CAPABILITIES
});

const SENSITIVE_SUMMARY_KEY_RE = /(password|passwd|secret|token|cookie|hash|authorization|credential)/i;

export function sanitizeAuditSummary(obj, depth = 0) {
  if (obj === null || obj === undefined || depth > 4) return {};
  if (typeof obj !== 'object') return { value: String(obj).slice(0, 200) };
  if (Array.isArray(obj)) {
    return obj.slice(0, 25).map((v) => (typeof v === 'object' && v !== null ? sanitizeAuditSummary(v, depth + 1) : v));
  }
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (SENSITIVE_SUMMARY_KEY_RE.test(k)) continue;
    if (v === null || typeof v === 'boolean' || typeof v === 'number') {
      out[k] = v;
    } else if (typeof v === 'string') {
      out[k] = v.slice(0, 300);
    } else if (typeof v === 'object') {
      out[k] = sanitizeAuditSummary(v, depth + 1);
    }
  }
  return out;
}

export async function writeAuditRecord(clientOrPool, {
  correlationId,
  actorAccountId = null,
  actorEmail = null,
  targetType,
  targetId,
  operation,
  outcome,
  summary = {}
}) {
  const actionId = 'act_' + crypto.randomBytes(8).toString('hex');
  const corr = String(correlationId || ('corr_' + crypto.randomBytes(6).toString('hex'))).slice(0, 64);
  const safeSummary = sanitizeAuditSummary(summary);
  await clientOrPool.query(
    `INSERT INTO admin_audit_log (
       action_id, correlation_id, actor_account_id, actor_email,
       target_type, target_id, operation, outcome, summary_json
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
    [
      actionId,
      corr,
      actorAccountId || null,
      actorEmail ? String(actorEmail).slice(0, 255) : null,
      String(targetType || 'unknown').slice(0, 64),
      String(targetId || 'unknown').slice(0, 128),
      String(operation || 'unknown').slice(0, 128),
      outcome === 'succeeded' || outcome === 'denied' ? outcome : 'failed',
      JSON.stringify(safeSummary)
    ]
  );
  return { actionId, correlationId: corr };
}

export async function resolveAdminSession({ auth, pool, headers, requiredCapability, correlationId }) {
  const session = await resolveAuthenticatedSession(auth, headers, pool);
  if (!session) {
    return {
      ok: false,
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      reason: 'Valid active session required.'
    };
  }

  // Fresh DB check on admin_grants + account_controls (never rely on cached claims)
  const grantRes = await pool.query(
    `SELECT g.grant_id, g.capability_set, g.status AS grant_status,
            COALESCE(ac.status, 'active') AS account_status
     FROM admin_grants g
     LEFT JOIN account_controls ac ON ac.account_id = g.account_id
     WHERE g.account_id = $1 AND g.status = 'active'`,
    [session.accountId]
  );

  const capabilities = new Set();
  const grantIds = [];
  for (const row of grantRes.rows) {
    if (row.account_status !== 'active') continue;
    const capSet = CAPABILITY_SETS[row.capability_set];
    if (capSet) {
      grantIds.push(row.grant_id);
      for (const c of capSet) capabilities.add(c);
    }
  }

  const displayActor = session.username || (isSyntheticAdminEmail(session.email) ? session.accountId : session.email);

  if (capabilities.size === 0 || (requiredCapability && !capabilities.has(requiredCapability))) {
    try {
      await writeAuditRecord(pool, {
        correlationId,
        actorAccountId: session.accountId,
        actorEmail: displayActor,
        targetType: 'auth',
        targetId: requiredCapability || 'admin_console',
        operation: 'admin.auth.denied',
        outcome: 'denied',
        summary: { reason: 'missing_admin_capability', requiredCapability: requiredCapability || null }
      });
    } catch (_e) {}
    return {
      ok: false,
      httpStatus: 403,
      code: 'ADMIN_FORBIDDEN',
      reason: 'Administrator authorization required.'
    };
  }

  return {
    ok: true,
    admin: {
      accountId: session.accountId,
      username: session.username || null,
      email: isSyntheticAdminEmail(session.email) ? null : session.email,
      actorIdentifier: displayActor,
      name: session.name,
      sessionId: session.sessionId,
      sessionCreatedAt: session.sessionCreatedAt,
      grantIds,
      capabilities: Array.from(capabilities)
    }
  };
}

export async function verifyRecentAuthOrReauth({
  auth,
  pool,
  adminSession,
  reauthPassword,
  maxAgeMs = 15 * 60 * 1000
}) {
  // 1. If explicit reauthPassword was supplied, always verify it via Better Auth's password.verify
  if (typeof reauthPassword === 'string' && reauthPassword.length > 0) {
    const accRes = await pool.query(
      `SELECT password FROM "account" WHERE "userId" = $1 AND "providerId" = 'credential' LIMIT 1`,
      [adminSession.accountId]
    );
    if (accRes.rowCount === 0 || !accRes.rows[0].password) {
      return { ok: false, code: 'REAUTH_FAILED', reason: 'Administrator credential verification failed.' };
    }
    const ctx = await auth.$context;
    const valid = await ctx.password.verify({
      hash: accRes.rows[0].password,
      password: reauthPassword
    });
    if (!valid) {
      return { ok: false, code: 'REAUTH_FAILED', reason: 'Reauthentication password is incorrect.' };
    }
    return { ok: true, method: 'reauth_password' };
  }

  // 2. Otherwise check whether current session was authenticated recently (fresh session creation timestamp in DB)
  const sessRes = await pool.query(
    `SELECT "createdAt" FROM "session" WHERE id = $1 AND "userId" = $2`,
    [adminSession.sessionId, adminSession.accountId]
  );
  if (sessRes.rowCount > 0 && sessRes.rows[0].createdAt) {
    const ageMs = Date.now() - new Date(sessRes.rows[0].createdAt).getTime();
    if (ageMs >= 0 && ageMs <= maxAgeMs) {
      return { ok: true, method: 'recent_session' };
    }
  }

  return {
    ok: false,
    code: 'REAUTH_REQUIRED',
    reason: 'Recent authentication or explicit reauthentication password is required for this sensitive operation.'
  };
}
