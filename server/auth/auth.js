// Better Auth Integration for PostgreSQL (MCF-03 / AT-F04.1)
// Provides real authenticated email/password sessions backed by PostgreSQL tables
// ("user", "session", "account", "verification") with HttpOnly cookies and CSRF/Origin protection.
// No homemade password hashing or custom token cryptography.

import { betterAuth } from 'better-auth';

export function createAuthInstance({ pool, config }) {
  if (!pool) throw new Error('PostgreSQL pool is required for Better Auth.');
  if (!config || !config.betterAuthSecret || config.betterAuthSecret.length < 32) {
    throw new Error('BETTER_AUTH_SECRET (>= 32 chars) is required.');
  }

  return betterAuth({
    database: pool,
    secret: config.betterAuthSecret,
    baseURL: config.betterAuthUrl,
    basePath: '/api/auth',
    trustedOrigins: config.allowedOrigins,
    emailAndPassword: {
      enabled: true,
      autoSignIn: true,
      // Policy enforcement (player >= 10, prod admin >= 12 + complexity, local dev admin >= 1) is handled by credentialPolicy.js
      minPasswordLength: 1,
      maxPasswordLength: 128
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7, // 7 days
      updateAge: 60 * 60 * 24      // 1 day sliding refresh
    },
    advanced: {
      useSecureCookies: Boolean(config.isProduction),
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: 'lax',
        secure: Boolean(config.isProduction),
        path: '/'
      }
    }
  });
}

// Convert Fastify request headers into Web Headers for Better Auth session resolution
export function toWebHeaders(rawHeaders) {
  const headers = new Headers();
  if (!rawHeaders || typeof rawHeaders !== 'object') return headers;
  const keys = Object.keys(rawHeaders);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const v = rawHeaders[k];
    if (Array.isArray(v)) {
      for (let j = 0; j < v.length; j++) headers.append(k, String(v[j]));
    } else if (v !== undefined && v !== null) {
      headers.set(k, String(v));
    }
  }
  return headers;
}

export async function resolveAuthenticatedSession(auth, rawHeaders, pool) {
  if (!pool) {
    // Fail closed: pool is required so disabled-account DB checks can never be skipped
    return null;
  }
  try {
    const sessionRes = await auth.api.getSession({
      headers: toWebHeaders(rawHeaders)
    });
    if (!sessionRes || !sessionRes.user || !sessionRes.session) {
      return null;
    }
    // Fresh DB check: disabled accounts are rejected immediately on every request
    const ctrl = await pool.query(
      `SELECT u.username, COALESCE(ac.status, 'active') AS status
       FROM "user" u
       LEFT JOIN account_controls ac ON ac.account_id = u.id
       WHERE u.id = $1`,
      [sessionRes.user.id]
    );
    if (ctrl.rowCount === 0 || ctrl.rows[0].status === 'disabled') {
      return null;
    }
    const username = ctrl.rows[0].username || null;
    return {
      accountId: sessionRes.user.id,
      username,
      email: sessionRes.user.email,
      name: sessionRes.user.name,
      sessionId: sessionRes.session.id,
      sessionCreatedAt: sessionRes.session.createdAt || null,
      expiresAt: sessionRes.session.expiresAt
    };
  } catch (_err) {
    return null;
  }
}
