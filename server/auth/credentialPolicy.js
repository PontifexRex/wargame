// Environment-Configurable Credential Policies (ADM-01B.2)
// Separates Administrator credential policy from Consumer/Player credential policy.
// Relaxed administrator policy (short usernames like "admin", any non-empty password) is
// STRICTLY restricted to local loopback development and FAILS CLOSED in production/staging/non-loopback.

const ADMIN_USERNAME_RE = /^[a-zA-Z0-9._-]+$/;
const SYNTHETIC_ADMIN_EMAIL_DOMAIN = '@admin.local.invalid';

export function isSyntheticAdminEmail(email) {
  return typeof email === 'string' && email.toLowerCase().endsWith(SYNTHETIC_ADMIN_EMAIL_DOMAIN);
}

export function makeSyntheticAdminEmail(accountId) {
  return `internal_${String(accountId || '').replace(/[^a-zA-Z0-9_-]/g, '')}${SYNTHETIC_ADMIN_EMAIL_DOMAIN}`;
}

export function isLocalDevelopmentEnvironment(config = {}, env = process.env) {
  const nodeEnv = String((env && env.NODE_ENV) || '').trim().toLowerCase();
  const appEnv = String((env && env.AETHELGARD_ENV) || '').trim().toLowerCase();
  const host = String((config && config.host) || (env && env.AETHELGARD_HOST) || '127.0.0.1').trim().toLowerCase();

  if (config && config.isProduction === true) return false;
  if (nodeEnv === 'production' || nodeEnv === 'prod' || nodeEnv === 'staging') return false;
  if (appEnv === 'production' || appEnv === 'prod' || appEnv === 'staging') return false;
  if (host !== '127.0.0.1' && host !== 'localhost') return false;

  return true;
}

export function resolveAdminCredentialPolicy(config = {}, env = process.env) {
  const isLocalDev = isLocalDevelopmentEnvironment(config, env);

  if (!isLocalDev) {
    // FAIL CLOSED outside local development regardless of relaxed env flags!
    const rawMinPw = Number(env && env.AETHELGARD_ADMIN_MIN_PASSWORD_LENGTH);
    const minPasswordLength = Number.isFinite(rawMinPw) ? Math.max(12, Math.min(64, Math.floor(rawMinPw))) : 12;
    const rawMinUser = Number(env && env.AETHELGARD_ADMIN_MIN_USERNAME_LENGTH);
    const minUsernameLength = Number.isFinite(rawMinUser) ? Math.max(3, Math.min(32, Math.floor(rawMinUser))) : 3;
    return {
      scope: 'admin',
      isLocalDev: false,
      relaxedAllowed: false,
      minUsernameLength,
      maxUsernameLength: 64,
      minPasswordLength,
      maxPasswordLength: 128,
      requireComplexity: true
    };
  }

  // Local development: defaults to short usernames (min 1, e.g. "admin") and any non-empty password (min 1, no complexity)
  const rawMinPw = env && env.AETHELGARD_ADMIN_MIN_PASSWORD_LENGTH !== undefined && env.AETHELGARD_ADMIN_MIN_PASSWORD_LENGTH !== ''
    ? Number(env.AETHELGARD_ADMIN_MIN_PASSWORD_LENGTH)
    : 1;
  const minPasswordLength = Number.isFinite(rawMinPw) ? Math.max(1, Math.min(64, Math.floor(rawMinPw))) : 1;

  const rawMinUser = env && env.AETHELGARD_ADMIN_MIN_USERNAME_LENGTH !== undefined && env.AETHELGARD_ADMIN_MIN_USERNAME_LENGTH !== ''
    ? Number(env.AETHELGARD_ADMIN_MIN_USERNAME_LENGTH)
    : 1;
  const minUsernameLength = Number.isFinite(rawMinUser) ? Math.max(1, Math.min(32, Math.floor(rawMinUser))) : 1;

  const requireComplexity = String((env && env.AETHELGARD_ADMIN_REQUIRE_COMPLEXITY) || 'false').toLowerCase() === 'true';

  return {
    scope: 'admin',
    isLocalDev: true,
    relaxedAllowed: true,
    minUsernameLength,
    maxUsernameLength: 64,
    minPasswordLength,
    maxPasswordLength: 128,
    requireComplexity
  };
}

export function resolvePlayerCredentialPolicy(_config = {}, env = process.env) {
  const rawMinPw = env && env.AETHELGARD_PLAYER_MIN_PASSWORD_LENGTH !== undefined && env.AETHELGARD_PLAYER_MIN_PASSWORD_LENGTH !== ''
    ? Number(env.AETHELGARD_PLAYER_MIN_PASSWORD_LENGTH)
    : 10;
  const minPasswordLength = Number.isFinite(rawMinPw) ? Math.max(8, Math.min(64, Math.floor(rawMinPw))) : 10;
  return {
    scope: 'player',
    minPasswordLength,
    maxPasswordLength: 128,
    requireComplexity: false
  };
}

export function validateAdminUsername(rawUsername, policy) {
  const clean = String(rawUsername || '').trim();
  if (!clean) {
    return { ok: false, code: 'INVALID_USERNAME', reason: 'Administrator username is required.' };
  }
  if (clean.includes('@')) {
    return { ok: false, code: 'INVALID_USERNAME', reason: 'Administrator username must be a username (not an email address).' };
  }
  if (clean.length < policy.minUsernameLength || clean.length > policy.maxUsernameLength) {
    return {
      ok: false,
      code: 'INVALID_USERNAME',
      reason: `Administrator username must be between ${policy.minUsernameLength} and ${policy.maxUsernameLength} characters.`
    };
  }
  if (!ADMIN_USERNAME_RE.test(clean)) {
    return {
      ok: false,
      code: 'INVALID_USERNAME',
      reason: 'Administrator username may only contain letters, numbers, dots (.), underscores (_), and hyphens (-).'
    };
  }
  return { ok: true, username: clean };
}

export function validatePasswordAgainstPolicy(rawPassword, policy) {
  const pw = String(rawPassword === undefined || rawPassword === null ? '' : rawPassword);
  if (pw.length === 0) {
    return { ok: false, code: 'WEAK_PASSWORD', reason: 'Password cannot be empty.' };
  }
  if (pw.length < policy.minPasswordLength || pw.length > policy.maxPasswordLength) {
    return {
      ok: false,
      code: 'WEAK_PASSWORD',
      reason: `Password must be between ${policy.minPasswordLength} and ${policy.maxPasswordLength} characters.`
    };
  }
  if (policy.requireComplexity) {
    const hasUpper = /[A-Z]/.test(pw);
    const hasLower = /[a-z]/.test(pw);
    const hasDigit = /[0-9]/.test(pw);
    const hasSymbol = /[^A-Za-z0-9]/.test(pw);
    if (!hasUpper || !hasLower || !hasDigit || !hasSymbol) {
      return {
        ok: false,
        code: 'WEAK_PASSWORD',
        reason: 'Production administrator password must include uppercase, lowercase, numeric, and symbol characters.'
      };
    }
  }
  return { ok: true, password: pw };
}
