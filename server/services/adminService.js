// Authoritative Administrative Domain Services (ADM-01B)
// Explicit, transactional, fail-closed service contracts for account lifecycle,
// session management, campaign membership access controls, audit log, and overview.
// Zero raw table CRUD, zero password/token exposure, atomic audit logging, last-admin protection.

import crypto from 'node:crypto';
import { writeAuditRecord, verifyRecentAuthOrReauth } from '../auth/adminAuth.js';
import {
  resolveAdminCredentialPolicy,
  resolvePlayerCredentialPolicy,
  validateAdminUsername,
  validatePasswordAgainstPolicy,
  isSyntheticAdminEmail
} from '../auth/credentialPolicy.js';

function _displayEmail(email) {
  return isSyntheticAdminEmail(email) ? null : email;
}

function _actorLabel(admin) {
  return (admin && (admin.actorIdentifier || admin.username || admin.email || admin.accountId)) || 'admin';
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function _canonicalStringify(val) {
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return '[' + val.map(_canonicalStringify).join(',') + ']';
  const keys = Object.keys(val).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + _canonicalStringify(val[k])).join(',') + '}';
}

function _hashPayload(obj) {
  return crypto.createHash('sha256').update(_canonicalStringify(obj || {})).digest('hex');
}

function _validateAllowedKeys(body, allowedKeys) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, reason: 'Request body must be a JSON object.' };
  }
  const allow = new Set(allowedKeys);
  for (const k of Object.keys(body)) {
    if (!allow.has(k)) {
      return { ok: false, reason: `Disallowed or unknown field: "${k}".` };
    }
  }
  return { ok: true };
}

function _clampPagination(pageRaw, pageSizeRaw, maxPageSize = 50) {
  const pNum = Number(pageRaw);
  const psNum = Number(pageSizeRaw);
  const page = Number.isFinite(pNum) ? Math.max(1, Math.min(1_000_000, Math.floor(pNum))) : 1;
  const pageSize = Number.isFinite(psNum) ? Math.max(1, Math.min(maxPageSize, Math.floor(psNum))) : 20;
  return { page, pageSize, offset: (page - 1) * pageSize };
}

async function _checkAdminIdempotency(client, actorAccountId, idempotencyKey, operation, payloadHash) {
  if (!idempotencyKey) return { hit: false };
  // Serialize concurrent duplicate submissions sharing the same (actor, idempotencyKey)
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

async function _countActiveUsableAdmins(client) {
  const res = await client.query(
    `SELECT COUNT(DISTINCT g.account_id)::int AS cnt
     FROM admin_grants g
     JOIN "user" u ON u.id = g.account_id
     LEFT JOIN account_controls ac ON ac.account_id = g.account_id
     WHERE g.status = 'active' AND COALESCE(ac.status, 'active') = 'active'`
  );
  return Number(res.rows[0].cnt || 0);
}

async function _hasActiveAdminGrant(client, accountId) {
  const res = await client.query(
    `SELECT 1 FROM admin_grants WHERE account_id = $1 AND status = 'active' LIMIT 1`,
    [accountId]
  );
  return res.rowCount > 0;
}

// ---------------------------------------------------------------------------
// 1. Read-Only Overview (Navigation Context)
// ---------------------------------------------------------------------------
export async function getAdminOverview({ pool, scheduler, config }) {
  const [acctRes, activeSessRes, campRes, adminRes, auditRes] = await Promise.all([
    pool.query(
      `SELECT
         COUNT(*)::int AS total_accounts,
         COUNT(*) FILTER (WHERE COALESCE(ac.status, 'active') = 'active')::int AS active_accounts,
         COUNT(*) FILTER (WHERE COALESCE(ac.status, 'active') = 'disabled')::int AS disabled_accounts
       FROM "user" u
       LEFT JOIN account_controls ac ON ac.account_id = u.id`
    ),
    pool.query(`SELECT COUNT(*)::int AS active_sessions FROM "session" WHERE "expiresAt" > NOW()`),
    pool.query(
      `SELECT c.campaign_id, c.name, c.clock_paused,
              COUNT(cp.player_id)::int AS member_count,
              COUNT(cp.player_id) FILTER (WHERE cp.status = 'active')::int AS active_member_count
       FROM campaigns c
       LEFT JOIN campaign_players cp ON cp.campaign_id = c.campaign_id
       GROUP BY c.campaign_id, c.name, c.clock_paused
       ORDER BY c.campaign_id ASC`
    ),
    pool.query(
      `SELECT COUNT(DISTINCT g.account_id)::int AS active_admins
       FROM admin_grants g
       LEFT JOIN account_controls ac ON ac.account_id = g.account_id
       WHERE g.status = 'active' AND COALESCE(ac.status, 'active') = 'active'`
    ),
    pool.query(`SELECT COUNT(*)::int AS total_audit_entries FROM admin_audit_log`)
  ]);

  const m = scheduler ? scheduler.getMetrics() : null;
  return {
    ok: true,
    environment: config && config.isTest ? 'test' : 'dev',
    database: 'connected',
    scheduler: m ? {
      running: Boolean(m.running),
      ticks: Number(m.ticks || 0),
      jobsCompleted: Number(m.jobsCompleted || 0),
      lastLagMs: Number(m.lastLagMs || 0),
      hasErrors: Number(m.errors || 0) > 0
    } : { running: false },
    counts: {
      totalAccounts: acctRes.rows[0].total_accounts,
      activeAccounts: acctRes.rows[0].active_accounts,
      disabledAccounts: acctRes.rows[0].disabled_accounts,
      activeAdmins: adminRes.rows[0].active_admins,
      activeSessions: activeSessRes.rows[0].active_sessions,
      totalAuditEntries: auditRes.rows[0].total_audit_entries
    },
    campaigns: campRes.rows.map((r) => ({
      campaignId: r.campaign_id,
      name: r.name,
      clockPaused: Boolean(r.clock_paused),
      memberCount: r.member_count,
      activeMemberCount: r.active_member_count
    }))
  };
}

// ---------------------------------------------------------------------------
// 2. Account List / Search / Detail
// ---------------------------------------------------------------------------
export async function listAccounts({ pool, search = '', status = '', page = 1, pageSize = 20 }) {
  const pag = _clampPagination(page, pageSize, 50);
  const where = [];
  const params = [];

  const cleanSearch = String(search || '').trim();
  if (cleanSearch) {
    params.push('%' + cleanSearch.slice(0, 120) + '%');
    where.push(`(u.username ILIKE $${params.length} OR u.email ILIKE $${params.length} OR u.name ILIKE $${params.length} OR u.id ILIKE $${params.length})`);
  }
  const cleanStatus = String(status || '').trim().toLowerCase();
  if (cleanStatus === 'active' || cleanStatus === 'disabled') {
    params.push(cleanStatus);
    where.push(`COALESCE(ac.status, 'active') = $${params.length}`);
  }

  const whereSql = where.length > 0 ? ('WHERE ' + where.join(' AND ')) : '';

  const countRes = await pool.query(
    `SELECT COUNT(*)::int AS total
     FROM "user" u
     LEFT JOIN account_controls ac ON ac.account_id = u.id
     ${whereSql}`,
    params
  );

  const listParams = params.concat([pag.pageSize, pag.offset]);
  const rowsRes = await pool.query(
    `SELECT u.id, u.username, u.email, u.name, u."emailVerified", u."createdAt", u."updatedAt",
            COALESCE(ac.status, 'active') AS status,
            ac.disabled_at,
            COALESCE(ac.version, 1) AS version,
            (SELECT COUNT(*)::int FROM "session" s WHERE s."userId" = u.id AND s."expiresAt" > NOW()) AS active_session_count,
            (SELECT COUNT(*)::int FROM campaign_players cp WHERE cp.account_id = u.id) AS membership_count,
            EXISTS(SELECT 1 FROM admin_grants g WHERE g.account_id = u.id AND g.status = 'active') AS has_admin_grant
     FROM "user" u
     LEFT JOIN account_controls ac ON ac.account_id = u.id
     ${whereSql}
     ORDER BY u."createdAt" DESC, u.id ASC
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams
  );

  return {
    ok: true,
    page: pag.page,
    pageSize: pag.pageSize,
    total: countRes.rows[0].total,
    accounts: rowsRes.rows.map((r) => ({
      id: r.id,
      username: r.username || null,
      email: _displayEmail(r.email),
      name: r.name,
      emailVerified: Boolean(r.emailVerified),
      status: r.status,
      disabledAt: r.disabled_at || null,
      version: Number(r.version || 1),
      activeSessionCount: Number(r.active_session_count || 0),
      membershipCount: Number(r.membership_count || 0),
      hasAdminGrant: Boolean(r.has_admin_grant),
      createdAt: r.createdAt,
      updatedAt: r.updatedAt
    }))
  };
}

export async function checkDeleteEligibility(clientOrPool, accountId) {
  const cpRes = await clientOrPool.query('SELECT COUNT(*)::int AS cnt FROM campaign_players WHERE account_id = $1', [accountId]);
  const recRes = await clientOrPool.query('SELECT COUNT(*)::int AS cnt FROM command_receipts WHERE account_id = $1', [accountId]);
  const grantRes = await clientOrPool.query(`SELECT COUNT(*)::int AS cnt FROM admin_grants WHERE account_id = $1 AND status = 'active'`, [accountId]);
  const memberships = Number(cpRes.rows[0].cnt || 0);
  const commandReceipts = Number(recRes.rows[0].cnt || 0);
  const activeAdminGrants = Number(grantRes.rows[0].cnt || 0);
  const eligible = memberships === 0 && commandReceipts === 0 && activeAdminGrants === 0;
  const reasons = [];
  if (memberships > 0) reasons.push(`Has ${memberships} campaign player membership(s) (disable instead of deleting).`);
  if (commandReceipts > 0) reasons.push(`Has ${commandReceipts} historical command receipt(s).`);
  if (activeAdminGrants > 0) reasons.push('Has active administrator grant(s).');
  return { eligible, dependencies: { memberships, commandReceipts, activeAdminGrants }, reasons };
}

export async function getAccountDetail({ pool, accountId }) {
  const uRes = await pool.query(
    `SELECT u.id, u.username, u.email, u.name, u."emailVerified", u."createdAt", u."updatedAt",
            COALESCE(ac.status, 'active') AS status,
            ac.disabled_at, ac.disabled_reason, COALESCE(ac.version, 1) AS version
     FROM "user" u
     LEFT JOIN account_controls ac ON ac.account_id = u.id
     WHERE u.id = $1`,
    [accountId]
  );
  if (uRes.rowCount === 0) {
    return { ok: false, httpStatus: 404, code: 'NOT_FOUND', reason: 'Account not found.' };
  }
  const u = uRes.rows[0];
  const [sessRes, memRes, grantRes, delElig] = await Promise.all([
    pool.query(
      `SELECT id, "createdAt", "updatedAt", "expiresAt", "ipAddress", "userAgent"
       FROM "session"
       WHERE "userId" = $1
       ORDER BY "createdAt" DESC
       LIMIT 50`,
      [accountId]
    ),
    pool.query(
      `SELECT cp.campaign_id, c.name AS campaign_name, cp.player_id, cp.house_name, cp.status, cp.version,
              (SELECT COUNT(*)::int FROM cities ct WHERE ct.campaign_id = cp.campaign_id AND ct.owner_player_id = cp.player_id) AS city_count
       FROM campaign_players cp
       JOIN campaigns c ON c.campaign_id = cp.campaign_id
       WHERE cp.account_id = $1
       ORDER BY cp.campaign_id ASC, cp.player_id ASC`,
      [accountId]
    ),
    pool.query(
      `SELECT grant_id, capability_set, status, granted_by, granted_at, revoked_at
       FROM admin_grants
       WHERE account_id = $1
       ORDER BY granted_at DESC`,
      [accountId]
    ),
    checkDeleteEligibility(pool, accountId)
  ]);

  return {
    ok: true,
    account: {
      id: u.id,
      username: u.username || null,
      email: _displayEmail(u.email),
      name: u.name,
      emailVerified: Boolean(u.emailVerified),
      status: u.status,
      disabledAt: u.disabled_at || null,
      disabledReason: u.disabled_reason || null,
      version: Number(u.version || 1),
      createdAt: u.createdAt,
      updatedAt: u.updatedAt,
      hasAdminGrant: grantRes.rows.some((g) => g.status === 'active'),
      adminGrants: grantRes.rows.map((g) => ({
        grantId: g.grant_id,
        capabilitySet: g.capability_set,
        status: g.status,
        grantedBy: g.granted_by,
        grantedAt: g.granted_at,
        revokedAt: g.revoked_at || null
      })),
      sessions: sessRes.rows.map((s) => ({
        sessionId: s.id,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
        expiresAt: s.expiresAt,
        active: new Date(s.expiresAt).getTime() > Date.now(),
        ipAddress: s.ipAddress || null,
        userAgent: s.userAgent || null
      })),
      memberships: memRes.rows.map((m) => ({
        campaignId: m.campaign_id,
        campaignName: m.campaign_name,
        playerId: m.player_id,
        houseName: m.house_name,
        status: m.status,
        version: Number(m.version || 1),
        cityCount: Number(m.city_count || 0)
      })),
      deleteEligibility: delElig
    }
  };
}

// ---------------------------------------------------------------------------
// 3. Create Account (Better Auth scrypt hashing, zero default grants/memberships)
// ---------------------------------------------------------------------------
export async function createAccount({ pool, auth, config = {}, admin, correlationId, idempotencyKey, body, injectFailureBeforeCommit = null }) {
  const keyCheck = _validateAllowedKeys(body, ['email', 'name', 'password', 'idempotencyKey']);
  if (!keyCheck.ok) {
    return { httpStatus: 400, body: { ok: false, code: 'INVALID_PAYLOAD', reason: keyCheck.reason } };
  }
  const email = String(body.email || '').trim().toLowerCase();
  const name = String(body.name || '').trim();
  const password = String(body.password || '');
  const idemKey = String(idempotencyKey || body.idempotencyKey || '').trim().slice(0, 128);

  if (!email || email.length > 255 || !EMAIL_RE.test(email)) {
    return { httpStatus: 400, body: { ok: false, code: 'INVALID_EMAIL', reason: 'Valid email address is required.' } };
  }
  if (!name || name.length < 2 || name.length > 100) {
    return { httpStatus: 400, body: { ok: false, code: 'INVALID_NAME', reason: 'Display name must be 2–100 characters.' } };
  }
  const playerPolicy = resolvePlayerCredentialPolicy(config);
  const pwCheck = validatePasswordAgainstPolicy(password, playerPolicy);
  if (!pwCheck.ok) {
    return { httpStatus: 400, body: { ok: false, code: pwCheck.code, reason: pwCheck.reason } };
  }

  // Hash outside tx (CPU-bound scrypt via official Better Auth password helper)
  const ctx = await auth.$context;
  const hashedPassword = await ctx.password.hash(password);
  const payloadHash = _hashPayload({ email, name });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const idem = await _checkAdminIdempotency(client, admin.accountId, idemKey, 'admin.account.create', payloadHash);
    if (idem.hit) {
      await client.query('COMMIT');
      return { httpStatus: idem.httpStatus, body: idem.body };
    }

    const dup = await client.query('SELECT id FROM "user" WHERE LOWER(email) = LOWER($1)', [email]);
    if (dup.rowCount > 0) {
      await client.query('ROLLBACK');
      return { httpStatus: 409, body: { ok: false, code: 'EMAIL_EXISTS', reason: 'An account with this email already exists.' } };
    }

    const accountId = 'usr_' + crypto.randomBytes(12).toString('hex');
    const credId = 'acc_' + crypto.randomBytes(12).toString('hex');

    await client.query(
      `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, FALSE, NOW(), NOW())`,
      [accountId, name, email]
    );
    await client.query(
      `INSERT INTO "account" (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
       VALUES ($1, $2, 'credential', $2, $3, NOW(), NOW())`,
      [credId, accountId, hashedPassword]
    );
    await client.query(
      `INSERT INTO account_controls (account_id, status, version, updated_at)
       VALUES ($1, 'active', 1, NOW())`,
      [accountId]
    );

    const audit = await writeAuditRecord(client, {
      correlationId,
      actorAccountId: admin.accountId,
      actorEmail: _actorLabel(admin),
      targetType: 'account',
      targetId: accountId,
      operation: 'admin.account.create',
      outcome: 'succeeded',
      summary: { email, name, emailVerified: false, status: 'active' }
    });

    const respBody = {
      ok: true,
      code: 'OK',
      actionId: audit.actionId,
      account: { id: accountId, email, name, emailVerified: false, status: 'active', version: 1 }
    };
    await _saveAdminIdempotency(client, admin.accountId, idemKey, 'admin.account.create', payloadHash, 201, respBody);

    if (typeof injectFailureBeforeCommit === 'function') injectFailureBeforeCommit();
    await client.query('COMMIT');
    return { httpStatus: 201, body: respBody };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_e) {}
    if (err && err.code === '23505') {
      return { httpStatus: 409, body: { ok: false, code: 'EMAIL_EXISTS', reason: 'An account with this email already exists.' } };
    }
    throw err;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------
// 4. Modify Account (Allowed profile fields only: name, email + optimistic version)
// ---------------------------------------------------------------------------
export async function updateAccount({ pool, admin, correlationId, accountId, body }) {
  const keyCheck = _validateAllowedKeys(body, ['name', 'email', 'expectedVersion']);
  if (!keyCheck.ok) {
    return { httpStatus: 400, body: { ok: false, code: 'INVALID_PAYLOAD', reason: keyCheck.reason } };
  }
  const hasName = body.name !== undefined;
  const hasEmail = body.email !== undefined;
  if (!hasName && !hasEmail) {
    return { httpStatus: 400, body: { ok: false, code: 'INVALID_PAYLOAD', reason: 'Provide at least one allowed field (name or email).' } };
  }

  const nextName = hasName ? String(body.name || '').trim() : null;
  const nextEmail = hasEmail ? String(body.email || '').trim().toLowerCase() : null;
  if (hasName && (!nextName || nextName.length < 2 || nextName.length > 100)) {
    return { httpStatus: 400, body: { ok: false, code: 'INVALID_NAME', reason: 'Display name must be 2–100 characters.' } };
  }
  if (hasEmail && (!nextEmail || nextEmail.length > 255 || !EMAIL_RE.test(nextEmail))) {
    return { httpStatus: 400, body: { ok: false, code: 'INVALID_EMAIL', reason: 'Valid email address is required.' } };
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const uRes = await client.query('SELECT id, email, name, "emailVerified" FROM "user" WHERE id = $1 FOR UPDATE', [accountId]);
    if (uRes.rowCount === 0) {
      await client.query('ROLLBACK');
      return { httpStatus: 404, body: { ok: false, code: 'NOT_FOUND', reason: 'Account not found.' } };
    }
    await client.query(
      `INSERT INTO account_controls (account_id, status, version, updated_at)
       VALUES ($1, 'active', 1, NOW()) ON CONFLICT (account_id) DO NOTHING`,
      [accountId]
    );
    const acRes = await client.query('SELECT status, version FROM account_controls WHERE account_id = $1 FOR UPDATE', [accountId]);
    const currentVersion = Number(acRes.rows[0].version || 1);
    if (body.expectedVersion !== undefined && Number(body.expectedVersion) !== currentVersion) {
      await client.query('ROLLBACK');
      return { httpStatus: 409, body: { ok: false, code: 'VERSION_CONFLICT', reason: 'Account was modified concurrently; refresh and retry.' } };
    }

    const oldRow = uRes.rows[0];
    const finalName = hasName ? nextName : oldRow.name;
    const finalEmail = hasEmail ? nextEmail : oldRow.email;
    const emailChanged = finalEmail.toLowerCase() !== String(oldRow.email).toLowerCase();

    if (emailChanged) {
      const dup = await client.query('SELECT id FROM "user" WHERE LOWER(email) = LOWER($1) AND id <> $2', [finalEmail, accountId]);
      if (dup.rowCount > 0) {
        await client.query('ROLLBACK');
        return { httpStatus: 409, body: { ok: false, code: 'EMAIL_EXISTS', reason: 'Another account already uses this email.' } };
      }
    }

    const finalVerified = emailChanged ? false : Boolean(oldRow.emailVerified);
    await client.query(
      `UPDATE "user" SET name = $2, email = $3, "emailVerified" = $4, "updatedAt" = NOW() WHERE id = $1`,
      [accountId, finalName, finalEmail, finalVerified]
    );
    const newVerRes = await client.query(
      `UPDATE account_controls SET version = version + 1, updated_at = NOW() WHERE account_id = $1 RETURNING version`,
      [accountId]
    );

    let revokedSessions = 0;
    if (emailChanged && accountId !== admin.accountId) {
      const delSess = await client.query('DELETE FROM "session" WHERE "userId" = $1', [accountId]);
      revokedSessions = delSess.rowCount || 0;
    }

    const audit = await writeAuditRecord(client, {
      correlationId,
      actorAccountId: admin.accountId,
      actorEmail: _actorLabel(admin),
      targetType: 'account',
      targetId: accountId,
      operation: 'admin.account.update',
      outcome: 'succeeded',
      summary: {
        nameChanged: finalName !== oldRow.name,
        emailChanged,
        emailVerified: finalVerified,
        revokedSessions
      }
    });

    await client.query('COMMIT');
    return {
      httpStatus: 200,
      body: {
        ok: true,
        code: 'OK',
        actionId: audit.actionId,
        account: {
          id: accountId,
          email: finalEmail,
          name: finalName,
          emailVerified: finalVerified,
          status: acRes.rows[0].status,
          version: Number(newVerRes.rows[0].version)
        },
        revokedSessions
      }
    };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_e) {}
    if (err && err.code === '23505') {
      return { httpStatus: 409, body: { ok: false, code: 'EMAIL_EXISTS', reason: 'Another account already uses this email.' } };
    }
    throw err;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------
// 5. Reset Password (Requires recent-auth/reauth, Better Auth scrypt, revokes ALL target sessions)
// ---------------------------------------------------------------------------
export async function resetAccountPassword({ pool, auth, config = {}, env = process.env, admin, correlationId, idempotencyKey, accountId, body }) {
  const keyCheck = _validateAllowedKeys(body, ['newPassword', 'reauthPassword', 'idempotencyKey']);
  if (!keyCheck.ok) {
    return { httpStatus: 400, body: { ok: false, code: 'INVALID_PAYLOAD', reason: keyCheck.reason } };
  }
  const newPassword = String(body.newPassword === undefined || body.newPassword === null ? '' : body.newPassword);
  const idemKey = String(idempotencyKey || body.idempotencyKey || '').trim().slice(0, 128);

  // Apply administrator policy if target is an admin, otherwise consumer/player policy!
  const targetAdminGrant = await pool.query(
    `SELECT 1 FROM admin_grants WHERE account_id = $1 AND status = 'active' LIMIT 1`,
    [accountId]
  );
  const policy = targetAdminGrant.rowCount > 0
    ? resolveAdminCredentialPolicy(config, env)
    : resolvePlayerCredentialPolicy(config, env);
  const pwCheck = validatePasswordAgainstPolicy(newPassword, policy);
  if (!pwCheck.ok) {
    return { httpStatus: 400, body: { ok: false, code: pwCheck.code, reason: pwCheck.reason } };
  }

  const reauth = await verifyRecentAuthOrReauth({
    auth,
    pool,
    adminSession: admin,
    reauthPassword: body.reauthPassword
  });
  if (!reauth.ok) {
    return { httpStatus: 403, body: { ok: false, code: reauth.code, reason: reauth.reason } };
  }

  const ctx = await auth.$context;
  const hashedPassword = await ctx.password.hash(newPassword);
  // Keyed HMAC prevents storing unsalted password hashes while detecting different-password idempotency conflicts
  const hmacKey = String((config && config.betterAuthSecret) || process.env.BETTER_AUTH_SECRET || 'aethelgard_local_hmac');
  const pwFingerprint = crypto.createHmac('sha256', hmacKey).update(accountId + ':' + newPassword).digest('hex');
  const payloadHash = _hashPayload({ accountId, op: 'reset_password', fp: pwFingerprint });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const idem = await _checkAdminIdempotency(client, admin.accountId, idemKey, 'admin.account.reset_password', payloadHash);
    if (idem.hit) {
      await client.query('COMMIT');
      return { httpStatus: idem.httpStatus, body: idem.body };
    }

    const uRes = await client.query('SELECT id, email FROM "user" WHERE id = $1 FOR UPDATE', [accountId]);
    if (uRes.rowCount === 0) {
      await client.query('ROLLBACK');
      return { httpStatus: 404, body: { ok: false, code: 'NOT_FOUND', reason: 'Account not found.' } };
    }

    const credUpd = await client.query(
      `UPDATE "account" SET password = $2, "updatedAt" = NOW()
       WHERE "userId" = $1 AND "providerId" = 'credential'`,
      [accountId, hashedPassword]
    );
    if (credUpd.rowCount === 0) {
      const credId = 'acc_' + crypto.randomBytes(12).toString('hex');
      await client.query(
        `INSERT INTO "account" (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
         VALUES ($1, $2, 'credential', $2, $3, NOW(), NOW())`,
        [credId, accountId, hashedPassword]
      );
    }

    // Revoke ALL target sessions immediately
    const delSess = await client.query('DELETE FROM "session" WHERE "userId" = $1', [accountId]);
    const revokedSessions = delSess.rowCount || 0;

    await client.query(
      `INSERT INTO account_controls (account_id, status, version, updated_at)
       VALUES ($1, 'active', 1, NOW())
       ON CONFLICT (account_id) DO UPDATE SET version = account_controls.version + 1, updated_at = NOW()`,
      [accountId]
    );

    const audit = await writeAuditRecord(client, {
      correlationId,
      actorAccountId: admin.accountId,
      actorEmail: _actorLabel(admin),
      targetType: 'account',
      targetId: accountId,
      operation: 'admin.account.reset_password',
      outcome: 'succeeded',
      summary: { targetEmail: uRes.rows[0].email, revokedSessions, reauthMethod: reauth.method }
    });

    const respBody = { ok: true, code: 'OK', actionId: audit.actionId, accountId, revokedSessions };
    await _saveAdminIdempotency(client, admin.accountId, idemKey, 'admin.account.reset_password', payloadHash, 200, respBody);
    await client.query('COMMIT');
    return { httpStatus: 200, body: respBody };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_e) {}
    throw err;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------
// 6. Disable / Reactivate Account (Last-admin & self-disable protected!)
// ---------------------------------------------------------------------------
export async function setAccountStatus({ pool, admin, correlationId, idempotencyKey, accountId, targetStatus, reason = '' }) {
  if (targetStatus !== 'disabled' && targetStatus !== 'active') {
    return { httpStatus: 400, body: { ok: false, code: 'INVALID_STATUS', reason: 'Status must be "disabled" or "active".' } };
  }
  if (targetStatus === 'disabled' && accountId === admin.accountId) {
    return { httpStatus: 409, body: { ok: false, code: 'SELF_ACTION_FORBIDDEN', reason: 'Administrators cannot disable their own active account.' } };
  }

  const idemKey = String(idempotencyKey || '').trim().slice(0, 128);
  const cleanReason = String(reason || '').trim().slice(0, 240) || null;
  const op = targetStatus === 'disabled' ? 'admin.account.disable' : 'admin.account.reactivate';
  const payloadHash = _hashPayload({ accountId, targetStatus, reason: cleanReason });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const idem = await _checkAdminIdempotency(client, admin.accountId, idemKey, op, payloadHash);
    if (idem.hit) {
      await client.query('COMMIT');
      return { httpStatus: idem.httpStatus, body: idem.body };
    }

    if (targetStatus === 'disabled') {
      // Serialize concurrent last-admin modifications
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('aethelgard_admin_grants_guard'))`);
    }

    const uRes = await client.query('SELECT id, email FROM "user" WHERE id = $1 FOR UPDATE', [accountId]);
    if (uRes.rowCount === 0) {
      await client.query('ROLLBACK');
      return { httpStatus: 404, body: { ok: false, code: 'NOT_FOUND', reason: 'Account not found.' } };
    }

    await client.query(
      `INSERT INTO account_controls (account_id, status, version, updated_at)
       VALUES ($1, 'active', 1, NOW()) ON CONFLICT (account_id) DO NOTHING`,
      [accountId]
    );
    const acRes = await client.query('SELECT status, version FROM account_controls WHERE account_id = $1 FOR UPDATE', [accountId]);

    if (targetStatus === 'disabled') {
      const isAdminTarget = await _hasActiveAdminGrant(client, accountId);
      if (isAdminTarget) {
        const activeAdmins = await _countActiveUsableAdmins(client);
        if (activeAdmins <= 1 && acRes.rows[0].status === 'active') {
          await client.query('ROLLBACK');
          return {
            httpStatus: 409,
            body: { ok: false, code: 'LAST_ADMIN_PROTECTED', reason: 'Cannot disable the final active system administrator.' }
          };
        }
      }
    }

    let revokedSessions = 0;
    if (targetStatus === 'disabled') {
      await client.query(
        `UPDATE account_controls
         SET status = 'disabled', disabled_at = NOW(), disabled_by_account_id = $2, disabled_reason = $3,
             version = version + 1, updated_at = NOW()
         WHERE account_id = $1`,
        [accountId, admin.accountId, cleanReason]
      );
      const delSess = await client.query('DELETE FROM "session" WHERE "userId" = $1', [accountId]);
      revokedSessions = delSess.rowCount || 0;
    } else {
      await client.query(
        `UPDATE account_controls
         SET status = 'active', disabled_at = NULL, disabled_by_account_id = NULL, disabled_reason = NULL,
             version = version + 1, updated_at = NOW()
         WHERE account_id = $1`,
        [accountId]
      );
    }

    const verRes = await client.query('SELECT version FROM account_controls WHERE account_id = $1', [accountId]);
    const audit = await writeAuditRecord(client, {
      correlationId,
      actorAccountId: admin.accountId,
      actorEmail: _actorLabel(admin),
      targetType: 'account',
      targetId: accountId,
      operation: op,
      outcome: 'succeeded',
      summary: { targetEmail: uRes.rows[0].email, previousStatus: acRes.rows[0].status, status: targetStatus, revokedSessions, reason: cleanReason }
    });

    const respBody = {
      ok: true,
      code: 'OK',
      actionId: audit.actionId,
      accountId,
      status: targetStatus,
      version: Number(verRes.rows[0].version),
      revokedSessions
    };
    await _saveAdminIdempotency(client, admin.accountId, idemKey, op, payloadHash, 200, respBody);
    await client.query('COMMIT');
    return { httpStatus: 200, body: respBody };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_e) {}
    throw err;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------
// 7. Session Listing & Revocation (Opaque IDs only; NEVER expose session token)
// ---------------------------------------------------------------------------
export async function listAccountSessions({ pool, accountId }) {
  const uRes = await pool.query('SELECT id FROM "user" WHERE id = $1', [accountId]);
  if (uRes.rowCount === 0) {
    return { httpStatus: 404, body: { ok: false, code: 'NOT_FOUND', reason: 'Account not found.' } };
  }
  const sessRes = await pool.query(
    `SELECT id, "createdAt", "updatedAt", "expiresAt", "ipAddress", "userAgent"
     FROM "session"
     WHERE "userId" = $1
     ORDER BY "createdAt" DESC
     LIMIT 50`,
    [accountId]
  );
  return {
    httpStatus: 200,
    body: {
      ok: true,
      accountId,
      sessions: sessRes.rows.map((s) => ({
        sessionId: s.id,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
        expiresAt: s.expiresAt,
        active: new Date(s.expiresAt).getTime() > Date.now(),
        ipAddress: s.ipAddress || null,
        userAgent: s.userAgent || null
      }))
    }
  };
}

export async function revokeAccountSession({ pool, admin, correlationId, accountId, sessionId }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const uRes = await client.query('SELECT id FROM "user" WHERE id = $1', [accountId]);
    if (uRes.rowCount === 0) {
      await client.query('ROLLBACK');
      return { httpStatus: 404, body: { ok: false, code: 'NOT_FOUND', reason: 'Account not found.' } };
    }
    const delRes = await client.query(
      'DELETE FROM "session" WHERE id = $1 AND "userId" = $2 RETURNING id',
      [sessionId, accountId]
    );
    const audit = await writeAuditRecord(client, {
      correlationId,
      actorAccountId: admin.accountId,
      actorEmail: _actorLabel(admin),
      targetType: 'session',
      targetId: sessionId,
      operation: 'admin.session.revoke',
      outcome: 'succeeded',
      summary: { targetAccountId: accountId, revokedCount: delRes.rowCount || 0 }
    });
    await client.query('COMMIT');
    return {
      httpStatus: 200,
      body: { ok: true, code: 'OK', actionId: audit.actionId, accountId, sessionId, revoked: (delRes.rowCount || 0) > 0 }
    };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_e) {}
    throw err;
  } finally {
    client.release();
  }
}

export async function revokeAllAccountSessions({ pool, admin, correlationId, idempotencyKey, accountId }) {
  const idemKey = String(idempotencyKey || '').trim().slice(0, 128);
  const payloadHash = _hashPayload({ accountId, op: 'revoke_all_sessions' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const idem = await _checkAdminIdempotency(client, admin.accountId, idemKey, 'admin.session.revoke_all', payloadHash);
    if (idem.hit) {
      await client.query('COMMIT');
      return { httpStatus: idem.httpStatus, body: idem.body };
    }

    const uRes = await client.query('SELECT id, email FROM "user" WHERE id = $1', [accountId]);
    if (uRes.rowCount === 0) {
      await client.query('ROLLBACK');
      return { httpStatus: 404, body: { ok: false, code: 'NOT_FOUND', reason: 'Account not found.' } };
    }
    const delRes = await client.query('DELETE FROM "session" WHERE "userId" = $1', [accountId]);
    const revokedSessions = delRes.rowCount || 0;
    const audit = await writeAuditRecord(client, {
      correlationId,
      actorAccountId: admin.accountId,
      actorEmail: _actorLabel(admin),
      targetType: 'account',
      targetId: accountId,
      operation: 'admin.session.revoke_all',
      outcome: 'succeeded',
      summary: { targetEmail: uRes.rows[0].email, revokedSessions }
    });
    const respBody = { ok: true, code: 'OK', actionId: audit.actionId, accountId, revokedSessions };
    await _saveAdminIdempotency(client, admin.accountId, idemKey, 'admin.session.revoke_all', payloadHash, 200, respBody);
    await client.query('COMMIT');
    return { httpStatus: 200, body: respBody };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_e) {}
    throw err;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------
// 8. Permanent Delete (Eligible accounts with zero gameplay dependencies only!)
// ---------------------------------------------------------------------------
export async function deleteEligibleAccount({ pool, auth, admin, correlationId, idempotencyKey, accountId, body }) {
  const keyCheck = _validateAllowedKeys(body, ['confirmEmail', 'reauthPassword', 'idempotencyKey']);
  if (!keyCheck.ok) {
    return { httpStatus: 400, body: { ok: false, code: 'INVALID_PAYLOAD', reason: keyCheck.reason } };
  }
  if (accountId === admin.accountId) {
    return { httpStatus: 409, body: { ok: false, code: 'SELF_ACTION_FORBIDDEN', reason: 'Administrators cannot delete their own account.' } };
  }

  const confirmEmail = String(body.confirmEmail || '').trim().toLowerCase();
  const idemKey = String(idempotencyKey || body.idempotencyKey || '').trim().slice(0, 128);
  const payloadHash = _hashPayload({ accountId, confirmEmail });

  const reauth = await verifyRecentAuthOrReauth({
    auth,
    pool,
    adminSession: admin,
    reauthPassword: body.reauthPassword
  });
  if (!reauth.ok) {
    return { httpStatus: 403, body: { ok: false, code: reauth.code, reason: reauth.reason } };
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const idem = await _checkAdminIdempotency(client, admin.accountId, idemKey, 'admin.account.delete', payloadHash);
    if (idem.hit) {
      await client.query('COMMIT');
      return { httpStatus: idem.httpStatus, body: idem.body };
    }

    await client.query(`SELECT pg_advisory_xact_lock(hashtext('aethelgard_admin_grants_guard'))`);

    const uRes = await client.query('SELECT id, email, name FROM "user" WHERE id = $1 FOR UPDATE', [accountId]);
    if (uRes.rowCount === 0) {
      await client.query('ROLLBACK');
      return { httpStatus: 404, body: { ok: false, code: 'NOT_FOUND', reason: 'Account not found.' } };
    }
    const targetUser = uRes.rows[0];
    if (!confirmEmail || confirmEmail !== String(targetUser.email).toLowerCase()) {
      await client.query('ROLLBACK');
      return { httpStatus: 400, body: { ok: false, code: 'CONFIRMATION_MISMATCH', reason: 'confirmEmail must exactly match the target account email.' } };
    }

    // Transactional dependency preflight (guards against concurrent dependency creation!)
    const elig = await checkDeleteEligibility(client, accountId);
    if (!elig.eligible) {
      await client.query('ROLLBACK');
      return {
        httpStatus: 409,
        body: {
          ok: false,
          code: 'DELETE_BLOCKED_DEPENDENCIES',
          reason: 'Account cannot be permanently deleted because it has active dependencies. Disable the account instead.',
          dependencies: elig.dependencies,
          details: elig.reasons
        }
      };
    }

    // Delete Better Auth user (cascades "session", "account", account_controls, revoked admin_grants)
    // admin_audit_log deliberately retains stable target_id + tombstone summary!
    await client.query('DELETE FROM "user" WHERE id = $1', [accountId]);

    const audit = await writeAuditRecord(client, {
      correlationId,
      actorAccountId: admin.accountId,
      actorEmail: _actorLabel(admin),
      targetType: 'account',
      targetId: accountId,
      operation: 'admin.account.delete',
      outcome: 'succeeded',
      summary: { deletedEmail: targetUser.email, deletedName: targetUser.name, reauthMethod: reauth.method }
    });

    const respBody = { ok: true, code: 'OK', actionId: audit.actionId, deletedAccountId: accountId };
    await _saveAdminIdempotency(client, admin.accountId, idemKey, 'admin.account.delete', payloadHash, 200, respBody);
    await client.query('COMMIT');
    return { httpStatus: 200, body: respBody };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_e) {}
    throw err;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------
// 9. Campaign Membership Access Management (Revoke / Reactivate Existing Relationships)
// ---------------------------------------------------------------------------
export async function listMemberships({ pool, campaignId = '', accountId = '', page = 1, pageSize = 50 }) {
  const pag = _clampPagination(page, pageSize, 100);
  const where = [];
  const params = [];

  if (campaignId) {
    params.push(String(campaignId).trim());
    where.push(`cp.campaign_id = $${params.length}`);
  }
  if (accountId) {
    params.push(String(accountId).trim());
    where.push(`cp.account_id = $${params.length}`);
  }
  const whereSql = where.length > 0 ? ('WHERE ' + where.join(' AND ')) : '';

  const countRes = await pool.query(`SELECT COUNT(*)::int AS total FROM campaign_players cp ${whereSql}`, params);
  const listParams = params.concat([pag.pageSize, pag.offset]);
  const rowsRes = await pool.query(
    `SELECT cp.campaign_id, c.name AS campaign_name, cp.player_id, cp.account_id,
            u.email AS account_email, u.name AS account_name,
            COALESCE(ac.status, 'active') AS account_status,
            cp.house_name, cp.status, cp.version,
            (SELECT COUNT(*)::int FROM cities ct WHERE ct.campaign_id = cp.campaign_id AND ct.owner_player_id = cp.player_id) AS city_count
     FROM campaign_players cp
     JOIN campaigns c ON c.campaign_id = cp.campaign_id
     JOIN "user" u ON u.id = cp.account_id
     LEFT JOIN account_controls ac ON ac.account_id = cp.account_id
     ${whereSql}
     ORDER BY cp.campaign_id ASC, cp.player_id ASC
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams
  );

  return {
    ok: true,
    page: pag.page,
    pageSize: pag.pageSize,
    total: countRes.rows[0].total,
    provisioningNote: 'Existing campaign player relationships can be revoked or reactivated without deleting cities or queued jobs. Creating new players/cities in live campaigns is not supported in ADM-01B.',
    memberships: rowsRes.rows.map((r) => ({
      campaignId: r.campaign_id,
      campaignName: r.campaign_name,
      playerId: r.player_id,
      accountId: r.account_id,
      accountEmail: r.account_email,
      accountName: r.account_name,
      accountStatus: r.account_status,
      houseName: r.house_name,
      status: r.status,
      version: Number(r.version || 1),
      cityCount: Number(r.city_count || 0)
    }))
  };
}

export async function setMembershipStatus({ pool, admin, correlationId, idempotencyKey, campaignId, playerId, targetStatus }) {
  if (targetStatus !== 'active' && targetStatus !== 'revoked') {
    return { httpStatus: 400, body: { ok: false, code: 'INVALID_STATUS', reason: 'Membership status must be "active" or "revoked".' } };
  }
  const idemKey = String(idempotencyKey || '').trim().slice(0, 128);
  const op = targetStatus === 'revoked' ? 'admin.membership.revoke' : 'admin.membership.reactivate';
  const payloadHash = _hashPayload({ campaignId, playerId, targetStatus });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const idem = await _checkAdminIdempotency(client, admin.accountId, idemKey, op, payloadHash);
    if (idem.hit) {
      await client.query('COMMIT');
      return { httpStatus: idem.httpStatus, body: idem.body };
    }

    // Lock campaign_players row (respects exact same Lock Order Step 1 as commandExecutor & schedulerWorker!)
    const cpRes = await client.query(
      `SELECT campaign_id, player_id, account_id, house_name, status, version
       FROM campaign_players
       WHERE campaign_id = $1 AND player_id = $2
       FOR UPDATE`,
      [campaignId, playerId]
    );
    if (cpRes.rowCount === 0) {
      await client.query('ROLLBACK');
      return { httpStatus: 404, body: { ok: false, code: 'NOT_FOUND', reason: 'Campaign player membership not found.' } };
    }
    const row = cpRes.rows[0];
    const upd = await client.query(
      `UPDATE campaign_players
       SET status = $3, version = version + 1
       WHERE campaign_id = $1 AND player_id = $2
       RETURNING version`,
      [campaignId, playerId, targetStatus]
    );

    const audit = await writeAuditRecord(client, {
      correlationId,
      actorAccountId: admin.accountId,
      actorEmail: _actorLabel(admin),
      targetType: 'membership',
      targetId: `${campaignId}:${playerId}`,
      operation: op,
      outcome: 'succeeded',
      summary: {
        campaignId,
        playerId,
        accountId: row.account_id,
        previousStatus: row.status,
        status: targetStatus
      }
    });

    const respBody = {
      ok: true,
      code: 'OK',
      actionId: audit.actionId,
      campaignId,
      playerId,
      accountId: row.account_id,
      status: targetStatus,
      version: Number(upd.rows[0].version)
    };
    await _saveAdminIdempotency(client, admin.accountId, idemKey, op, payloadHash, 200, respBody);
    await client.query('COMMIT');
    return { httpStatus: 200, body: respBody };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_e) {}
    throw err;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------
// 10. Append-Only Audit Log Query (Paginated Newest-First, Filtered)
// ---------------------------------------------------------------------------
export async function listAuditLog({ pool, operation = '', targetType = '', targetId = '', outcome = '', page = 1, pageSize = 30 }) {
  const pag = _clampPagination(page, pageSize, 100);
  const where = [];
  const params = [];

  if (operation) {
    params.push(String(operation).trim());
    where.push(`operation = $${params.length}`);
  }
  if (targetType) {
    params.push(String(targetType).trim());
    where.push(`target_type = $${params.length}`);
  }
  if (targetId) {
    params.push(String(targetId).trim());
    where.push(`target_id = $${params.length}`);
  }
  if (outcome === 'succeeded' || outcome === 'denied' || outcome === 'failed') {
    params.push(outcome);
    where.push(`outcome = $${params.length}`);
  }

  const whereSql = where.length > 0 ? ('WHERE ' + where.join(' AND ')) : '';
  const countRes = await pool.query(`SELECT COUNT(*)::int AS total FROM admin_audit_log ${whereSql}`, params);
  const listParams = params.concat([pag.pageSize, pag.offset]);
  const rowsRes = await pool.query(
    `SELECT audit_seq, action_id, correlation_id, actor_account_id, actor_email,
            target_type, target_id, operation, outcome, summary_json, created_at
     FROM admin_audit_log
     ${whereSql}
     ORDER BY created_at DESC, audit_seq DESC
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams
  );

  return {
    ok: true,
    page: pag.page,
    pageSize: pag.pageSize,
    total: countRes.rows[0].total,
    entries: rowsRes.rows.map((r) => ({
      auditSeq: Number(r.audit_seq),
      actionId: r.action_id,
      correlationId: r.correlation_id,
      actorAccountId: r.actor_account_id || null,
      actorEmail: r.actor_email || null,
      targetType: r.target_type,
      targetId: r.target_id,
      operation: r.operation,
      outcome: r.outcome,
      summary: r.summary_json || {},
      createdAt: r.created_at
    }))
  };
}
