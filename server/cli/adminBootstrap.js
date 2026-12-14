// Explicit Local CLI Administrator Bootstrap & Recovery (ADM-01B / ADM-01B.2)
// Uses administrator USERNAMES (e.g. "admin") rather than requiring an email address.
// Credential policy is environment-configurable via credentialPolicy.js and FAILS CLOSED outside local dev.
// NEVER exposed over HTTP. No default password, no CLI password arguments, no plaintext secret echo.

import crypto from 'node:crypto';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { getServerConfig } from '../config.js';
import { createDbPool } from '../db/pool.js';
import { createAuthInstance } from '../auth/auth.js';
import { writeAuditRecord } from '../auth/adminAuth.js';
import {
  resolveAdminCredentialPolicy,
  validateAdminUsername,
  validatePasswordAgainstPolicy,
  makeSyntheticAdminEmail
} from '../auth/credentialPolicy.js';
import { SEED_FIXTURE_ACCOUNTS } from '../fixtures/seed.js';

const RESERVED_FIXTURE_IDENTIFIERS = new Set([
  SEED_FIXTURE_ACCOUNTS.accountA.email.toLowerCase(),
  SEED_FIXTURE_ACCOUNTS.accountB.email.toLowerCase(),
  'account_a',
  'account_b'
]);

export function validateAdminBootstrapInputs({
  username,
  email, // legacy optional fallback only when explicitly recovering a pre-ADM-01B.2 email admin
  name,
  password,
  allowExisting = false,
  recover = false,
  config = {},
  env = process.env
}) {
  const policy = resolveAdminCredentialPolicy(config, env);
  const rawIdent = String(username || '').trim();
  const legacyEmail = String(email || '').trim().toLowerCase();

  if (!rawIdent && !legacyEmail) {
    return { ok: false, code: 'INVALID_USERNAME', reason: 'Administrator username is required (e.g. admin).' };
  }

  let cleanUsername = rawIdent;
  if (!cleanUsername && legacyEmail) {
    // Allow legacy email fallback in tests/recovery by deriving username local-part
    cleanUsername = legacyEmail.split('@')[0].replace(/[^a-zA-Z0-9._-]/g, '_');
  }

  if (RESERVED_FIXTURE_IDENTIFIERS.has(cleanUsername.toLowerCase()) || (legacyEmail && RESERVED_FIXTURE_IDENTIFIERS.has(legacyEmail))) {
    if (!allowExisting) {
      return {
        ok: false,
        code: 'RESERVED_FIXTURE_ACCOUNT',
        reason: 'Refusing to promote a seeded player fixture account. Use a dedicated administrator username (e.g. admin).'
      };
    }
  }

  const uCheck = validateAdminUsername(cleanUsername, policy);
  if (!uCheck.ok) return uCheck;

  const cleanName = String(name || '').trim() || uCheck.username;
  if (cleanName.length > 100) {
    return { ok: false, code: 'INVALID_NAME', reason: 'Administrator display name must be at most 100 characters.' };
  }

  const pwCheck = validatePasswordAgainstPolicy(password, policy);
  if (!pwCheck.ok) return pwCheck;

  return {
    ok: true,
    username: uCheck.username,
    legacyEmail: legacyEmail || null,
    name: cleanName,
    password: pwCheck.password,
    policy
  };
}

export async function bootstrapAdminAccount({
  pool,
  auth,
  username,
  email,
  name,
  password,
  allowExisting = false,
  recover = false,
  config = {},
  env = process.env
}) {
  const v = validateAdminBootstrapInputs({ username, email, name, password, allowExisting, recover, config, env });
  if (!v.ok) return v;

  const ctx = await auth.$context;
  const hashedPassword = await ctx.password.hash(v.password);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('aethelgard_admin_grants_guard'))`);

    // Match by username first, or legacy email if provided
    let existingUserRes = await client.query(
      'SELECT id, username, email, name FROM "user" WHERE LOWER(username) = LOWER($1) FOR UPDATE',
      [v.username]
    );
    if (existingUserRes.rowCount === 0 && v.legacyEmail) {
      existingUserRes = await client.query(
        'SELECT id, username, email, name FROM "user" WHERE LOWER(email) = LOWER($1) FOR UPDATE',
        [v.legacyEmail]
      );
    }

    let accountId;
    let mode;

    if (existingUserRes.rowCount > 0) {
      accountId = existingUserRes.rows[0].id;
      const grantRes = await client.query(
        `SELECT grant_id, status FROM admin_grants WHERE account_id = $1 AND capability_set = 'system_admin'`,
        [accountId]
      );
      const hasAdminGrant = grantRes.rowCount > 0;
      const playerRes = await client.query(
        'SELECT campaign_id, player_id FROM campaign_players WHERE account_id = $1 LIMIT 1',
        [accountId]
      );

      if (playerRes.rowCount > 0 && !allowExisting && !hasAdminGrant) {
        await client.query('ROLLBACK');
        return {
          ok: false,
          code: 'EXISTING_PLAYER_ACCOUNT',
          reason: 'Account already has campaign player membership. Use a separate administrator username or explicitly pass --allow-existing.'
        };
      }

      // Ensure username is populated if migrating an older admin identity
      if (!existingUserRes.rows[0].username) {
        await client.query('UPDATE "user" SET username = $2, "updatedAt" = NOW() WHERE id = $1', [accountId, v.username]);
      }

      if (hasAdminGrant && grantRes.rows[0].status === 'active' && !recover) {
        await client.query(
          `INSERT INTO account_controls (account_id, status, version, updated_at)
           VALUES ($1, 'active', 1, NOW())
           ON CONFLICT (account_id) DO NOTHING`,
          [accountId]
        );
        await client.query('COMMIT');
        return { ok: true, accountId, username: existingUserRes.rows[0].username || v.username, mode: 'already_bootstrapped' };
      }

      if (recover) {
        const credRes = await client.query(
          `UPDATE "account" SET password = $2, "updatedAt" = NOW()
           WHERE "userId" = $1 AND "providerId" = 'credential'`,
          [accountId, hashedPassword]
        );
        if (credRes.rowCount === 0) {
          const accRowId = 'acc_' + crypto.randomBytes(12).toString('hex');
          await client.query(
            `INSERT INTO "account" (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
             VALUES ($1, $2, 'credential', $2, $3, NOW(), NOW())`,
            [accRowId, accountId, hashedPassword]
          );
        }
        await client.query(
          `INSERT INTO account_controls (account_id, status, disabled_at, disabled_by_account_id, disabled_reason, version, updated_at)
           VALUES ($1, 'active', NULL, NULL, NULL, 1, NOW())
           ON CONFLICT (account_id) DO UPDATE
             SET status = 'active', disabled_at = NULL, disabled_by_account_id = NULL, disabled_reason = NULL,
                 version = account_controls.version + 1, updated_at = NOW()`,
          [accountId]
        );
        await client.query('DELETE FROM "session" WHERE "userId" = $1', [accountId]);
        mode = 'recovered';
      } else {
        mode = 'promoted_existing';
      }

      const grantId = 'grant_' + crypto.randomBytes(8).toString('hex');
      await client.query(
        `INSERT INTO admin_grants (grant_id, account_id, capability_set, status, granted_by, granted_at, revoked_at, version)
         VALUES ($1, $2, 'system_admin', 'active', 'cli_bootstrap', NOW(), NULL, 1)
         ON CONFLICT (account_id, capability_set) DO UPDATE
           SET status = 'active', revoked_at = NULL, version = admin_grants.version + 1`,
        [grantId, accountId]
      );
    } else {
      // Create fresh dedicated username-only administrator identity (no fabricated email required from user!)
      accountId = 'adm_' + crypto.randomBytes(12).toString('hex');
      const credId = 'acc_' + crypto.randomBytes(12).toString('hex');
      const grantId = 'grant_' + crypto.randomBytes(8).toString('hex');
      const internalEmail = makeSyntheticAdminEmail(accountId);

      await client.query(
        `INSERT INTO "user" (id, name, username, email, "emailVerified", "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4, FALSE, NOW(), NOW())`,
        [accountId, v.name, v.username, internalEmail]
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
      await client.query(
        `INSERT INTO admin_grants (grant_id, account_id, capability_set, status, granted_by, granted_at, version)
         VALUES ($1, $2, 'system_admin', 'active', 'cli_bootstrap', NOW(), 1)`,
        [grantId, accountId]
      );
      mode = 'created';
    }

    await writeAuditRecord(client, {
      actorAccountId: 'cli_bootstrap',
      actorEmail: 'cli_bootstrap',
      targetType: 'admin_grant',
      targetId: accountId,
      operation: recover ? 'admin.bootstrap.recover' : 'admin.bootstrap',
      outcome: 'succeeded',
      summary: { username: v.username, mode, capabilitySet: 'system_admin', isLocalDevPolicy: v.policy.isLocalDev }
    });

    await client.query('COMMIT');
    return { ok: true, accountId, username: v.username, mode };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_e) {}
    throw err;
  } finally {
    client.release();
  }
}

function promptLine(question, { silent = false } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: Boolean(process.stdin.isTTY)
    });
    if (silent && process.stdin.isTTY) {
      const origWrite = rl._writeToOutput;
      rl._writeToOutput = function _maskedWrite(str) {
        if (str.includes(question) || str === '\r\n' || str === '\n') {
          origWrite.call(rl, str);
        } else {
          origWrite.call(rl, '*');
        }
      };
    }
    rl.question(question, (answer) => {
      rl.close();
      if (silent && process.stdin.isTTY) process.stdout.write('\n');
      resolve(answer);
    });
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = process.argv.slice(2);
  if (args.some((a) => a.startsWith('--password'))) {
    console.error('[ERROR] Passing passwords via command-line arguments is prohibited. Run interactively and enter the password when prompted.');
    process.exit(1);
  }
  const useTestDb = args.includes('--test');
  const allowExisting = args.includes('--allow-existing');
  const recover = args.includes('--recover');

  const config = getServerConfig({ useTestDb });
  const policy = resolveAdminCredentialPolicy(config);

  console.log(`\n=== Aethelgard CLI Administrator ${recover ? 'Recovery' : 'Bootstrap'} (${useTestDb ? 'test' : 'dev'}) ===`);
  console.log(`Policy: ${policy.isLocalDev ? 'Local Development (short username allowed, any non-empty password)' : `Production Strict (min ${policy.minPasswordLength} chars + complexity)`}`);
  const username = await promptLine('Administrator Username (e.g. admin): ');
  const name = recover ? '' : await promptLine('Display Name (optional, defaults to username): ');
  const pwHint = policy.isLocalDev ? 'non-empty, hidden' : `min ${policy.minPasswordLength} chars + upper/lower/digit/symbol, hidden`;
  const password = await promptLine(`Administrator Password (${pwHint}): `, { silent: true });
  const confirm = await promptLine('Confirm Password (hidden): ', { silent: true });

  if (password !== confirm) {
    console.error('[ERROR] Passwords do not match.');
    process.exit(1);
  }

  const { pool } = createDbPool(config.databaseUrl);
  const auth = createAuthInstance({ pool, config });
  try {
    const res = await bootstrapAdminAccount({ pool, auth, username, name, password, allowExisting, recover, config });
    if (!res.ok) {
      console.error(`[FAILED] (${res.code}): ${res.reason}`);
      process.exit(1);
    }
    console.log(`[OK] Administrator ${res.mode}: username="${res.username}" (accountId=${res.accountId})`);
  } finally {
    await pool.end();
  }
}
