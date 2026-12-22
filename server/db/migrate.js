// Versioned SQL Migration Runner (MCF-03 / AT-F04.1)
// Applies server/db/migrations/*.sql in lexicographic order using DATABASE_MIGRATION_URL,
// and grants least-privilege DML access to the non-superuser app role (aethelgard_app).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDbPool } from './pool.js';
import { getServerConfig } from '../config.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

const ALLOWED_MIGRATION_OPTION_KEYS = new Set([
  'useTestDb',
  'migrationUrl',
  'allowDevDb',
  'expectedDatabase',
  'appRole'
]);

export const TEST_DATABASE_NAME = 'aethelgard_test';
export const DEV_DATABASE_NAME = 'aethelgard_dev';
export const APPROVED_CUSTOM_DB_PATTERN = /^aethelgard_(?:test(?:_[a-z0-9_]+)?|(?:mig|verify|scratch|ci)_[a-z0-9_]+)$/;
const VALID_PG_IDENT = /^[a-z_][a-z0-9_]*$/i;

export function redactConnectionCredentials(text) {
  return String(text || '').replace(/postgres(?:ql)?:\/\/[^\s@'"]+@/gi, 'postgres://***@');
}

function parsePostgresUrl(connStr) {
  if (typeof connStr !== 'string' || connStr.trim().length === 0) {
    throw new Error('runMigrations() requires a non-empty PostgreSQL connection string.');
  }
  let parsed;
  try {
    parsed = new URL(connStr.trim());
  } catch (_err) {
    throw new Error('runMigrations() received a malformed PostgreSQL connection string.');
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('runMigrations() requires a postgres:// or postgresql:// connection string.');
  }
  const rawPath = String(parsed.pathname || '').replace(/^\/+/, '');
  if (!rawPath || rawPath.includes('/')) {
    throw new Error('runMigrations() could not parse a valid target database name from connection string.');
  }
  let dbName;
  try {
    dbName = decodeURIComponent(rawPath);
  } catch (_err) {
    throw new Error('runMigrations() could not decode target database name from connection string.');
  }
  if (!VALID_PG_IDENT.test(dbName)) {
    throw new Error('runMigrations() rejected invalid target database identifier from connection string.');
  }
  const port = parsed.port ? Number(parsed.port) : 5432;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('runMigrations() received an invalid PostgreSQL port in connection string.');
  }
  const hostParam = parsed.searchParams.get('host');
  const isUnixSocket = typeof hostParam === 'string' && hostParam.startsWith('/');
  const host = parsed.hostname || (hostParam || '127.0.0.1');
  const isTcp = !isUnixSocket && Boolean(host);
  return {
    host,
    port,
    dbName,
    isTcp
  };
}

function validateMigrationOptions(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new Error('runMigrations() requires a plain options object with exactly one explicit target mode.');
  }
  const proto = Object.getPrototypeOf(options);
  if (proto !== Object.prototype && proto !== null) {
    throw new Error('runMigrations() rejected non-plain options object (do not pass a pg.Pool or pg.Client instance).');
  }
  if (
    typeof options.query === 'function' ||
    typeof options.connect === 'function' ||
    typeof options.end === 'function'
  ) {
    throw new Error('runMigrations() rejected pool/client-like object; pass an explicit target options object.');
  }
  for (const key of Object.keys(options)) {
    if (!ALLOWED_MIGRATION_OPTION_KEYS.has(key)) {
      throw new Error(`runMigrations() received unrecognized option key "${key}". Allowed keys: ${Array.from(ALLOWED_MIGRATION_OPTION_KEYS).join(', ')}`);
    }
  }

  const hasTestKey = Object.prototype.hasOwnProperty.call(options, 'useTestDb');
  const hasDevKey = Object.prototype.hasOwnProperty.call(options, 'allowDevDb');
  const hasUrlKey = Object.prototype.hasOwnProperty.call(options, 'migrationUrl');
  const hasExpectedKey = Object.prototype.hasOwnProperty.call(options, 'expectedDatabase');
  const hasAppRoleKey = Object.prototype.hasOwnProperty.call(options, 'appRole');

  if (hasTestKey && options.useTestDb !== true) {
    throw new Error('runMigrations() option "useTestDb" must be strictly true when provided.');
  }
  if (hasDevKey && options.allowDevDb !== true) {
    throw new Error('runMigrations() option "allowDevDb" must be strictly true when provided.');
  }
  if (hasUrlKey && (typeof options.migrationUrl !== 'string' || options.migrationUrl.trim().length === 0)) {
    throw new Error('runMigrations() option "migrationUrl" must be a non-empty string when provided.');
  }
  if (hasExpectedKey && (typeof options.expectedDatabase !== 'string' || options.expectedDatabase.trim().length === 0)) {
    throw new Error('runMigrations() option "expectedDatabase" must be a non-empty string when provided.');
  }

  const appRole = hasAppRoleKey ? options.appRole : 'aethelgard_app';
  if (typeof appRole !== 'string' || !VALID_PG_IDENT.test(appRole)) {
    throw new Error('runMigrations() received an invalid PostgreSQL appRole identifier.');
  }

  const modeCount = (hasTestKey ? 1 : 0) + (hasDevKey ? 1 : 0) + (hasUrlKey ? 1 : 0);
  if (modeCount === 0) {
    throw new Error('runMigrations() requires exactly one target mode: { useTestDb: true }, { allowDevDb: true, expectedDatabase: "aethelgard_dev" }, or { migrationUrl, expectedDatabase }.');
  }
  if (modeCount > 1) {
    throw new Error('runMigrations() target modes are mutually exclusive; do not combine useTestDb, allowDevDb, or migrationUrl.');
  }

  const expectedOpt = hasExpectedKey ? options.expectedDatabase.trim() : null;

  if (hasTestKey) {
    if (expectedOpt !== null && expectedOpt !== TEST_DATABASE_NAME) {
      throw new Error(`runMigrations() refused useTestDb: true with expectedDatabase "${expectedOpt}"; test mode only permits "${TEST_DATABASE_NAME}".`);
    }
    return { mode: 'test', expectedDb: TEST_DATABASE_NAME, appRole };
  }

  if (hasDevKey) {
    if (expectedOpt !== DEV_DATABASE_NAME) {
      throw new Error(`runMigrations() dev mode requires explicit expectedDatabase: "${DEV_DATABASE_NAME}".`);
    }
    return { mode: 'dev', expectedDb: DEV_DATABASE_NAME, appRole };
  }

  // Custom URL mode
  if (!expectedOpt) {
    throw new Error('runMigrations() custom migrationUrl mode requires an independently supplied expectedDatabase.');
  }
  if (expectedOpt === DEV_DATABASE_NAME || !APPROVED_CUSTOM_DB_PATTERN.test(expectedOpt)) {
    throw new Error(`runMigrations() custom migrationUrl mode rejected unapproved target database "${expectedOpt}".`);
  }
  const parsedUrl = parsePostgresUrl(options.migrationUrl);
  if (parsedUrl.dbName === DEV_DATABASE_NAME || !APPROVED_CUSTOM_DB_PATTERN.test(parsedUrl.dbName)) {
    throw new Error(`runMigrations() custom migrationUrl mode rejected unapproved URL database "${parsedUrl.dbName}".`);
  }
  if (parsedUrl.dbName !== expectedOpt) {
    throw new Error(`runMigrations() expectedDatabase "${expectedOpt}" does not match URL database "${parsedUrl.dbName}".`);
  }
  return {
    mode: 'custom',
    expectedDb: expectedOpt,
    connStr: options.migrationUrl.trim(),
    parsedUrl,
    appRole
  };
}

export async function runMigrationsWithDeps(options, deps = {}) {
  const createPoolFn = deps.createDbPool || createDbPool;
  const getConfigFn = deps.getServerConfig || getServerConfig;
  const fsMod = deps.fs || fs;

  const validated = validateMigrationOptions(options);
  let connStr = validated.connStr || '';
  let parsedUrl = validated.parsedUrl || null;

  if (validated.mode === 'test') {
    const cfg = getConfigFn({ useTestDb: true });
    connStr = cfg && typeof cfg.migrationUrl === 'string' ? cfg.migrationUrl.trim() : '';
    if (!connStr) {
      throw new Error('runMigrations() could not resolve configured test migration connection string.');
    }
    parsedUrl = parsePostgresUrl(connStr);
    if (parsedUrl.dbName !== TEST_DATABASE_NAME) {
      throw new Error(`runMigrations() refused test mode because configured URL targets "${parsedUrl.dbName}" instead of "${TEST_DATABASE_NAME}".`);
    }
  } else if (validated.mode === 'dev') {
    const cfg = getConfigFn({ useTestDb: false });
    if (cfg && cfg.isTest === true) {
      throw new Error('runMigrations() refused dev mode while test DB environment override is active.');
    }
    connStr = cfg && typeof cfg.migrationUrl === 'string' ? cfg.migrationUrl.trim() : '';
    if (!connStr) {
      throw new Error('runMigrations() could not resolve configured dev migration connection string.');
    }
    parsedUrl = parsePostgresUrl(connStr);
    if (parsedUrl.dbName !== DEV_DATABASE_NAME) {
      throw new Error(`runMigrations() refused dev mode because configured URL targets "${parsedUrl.dbName}" instead of "${DEV_DATABASE_NAME}".`);
    }
  }

  const expectedDb = validated.expectedDb;
  const appRole = validated.appRole;
  const { pool } = createPoolFn(connStr, { max: 2 });

  const applied = [];
  let actualDb = null;
  try {
    const files = fsMod.readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    const client = await pool.connect();
    try {
      let dbRes;
      try {
        dbRes = await client.query('SELECT current_database() AS db, inet_server_port() AS server_port');
      } catch (err) {
        throw new Error('runMigrations() failed target identity check before DDL: ' + redactConnectionCredentials(err && err.message ? err.message : err));
      }
      const row = dbRes && Array.isArray(dbRes.rows) && dbRes.rows.length === 1 ? dbRes.rows[0] : null;
      actualDb = row && typeof row.db === 'string' && row.db.length > 0 ? row.db : null;
      if (!actualDb || actualDb !== expectedDb) {
        throw new Error(`runMigrations() target mismatch: connected to "${actualDb}", expected "${expectedDb}". Aborting before DDL.`);
      }
      if (parsedUrl.isTcp) {
        const rawPort = row ? row.server_port : undefined;
        const portStr = rawPort === null || rawPort === undefined ? '' : String(rawPort).trim();
        const actualPort = /^\d+$/.test(portStr) ? Number(portStr) : NaN;
        if (!Number.isInteger(actualPort) || actualPort < 1 || actualPort > 65535) {
          throw new Error(`runMigrations() missing or invalid server port identity ("${portStr || 'null'}") on TCP connection (expected ${parsedUrl.port}). Aborting before DDL.`);
        }
        if (actualPort !== parsedUrl.port) {
          throw new Error(`runMigrations() instance port mismatch: connected to port ${actualPort}, expected ${parsedUrl.port}. Aborting before DDL.`);
        }
      }

      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version TEXT PRIMARY KEY,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);

      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const exists = await client.query('SELECT 1 FROM schema_migrations WHERE version = $1', [file]);
        if (exists.rowCount > 0) continue;

        const sql = fsMod.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
        await client.query('BEGIN');
        try {
          await client.query(sql);
          await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
          // Ensure non-superuser app role has least-privilege DML permissions on all tables
          const roleCheck = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [appRole]);
          if (roleCheck.rowCount > 0) {
            await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${appRole}"`);
            await client.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${appRole}"`);
            // Enforce append-only audit log at the PostgreSQL role level for the runtime app role
            const auditTbl = await client.query(`SELECT to_regclass('public.admin_audit_log') AS tbl`);
            if (auditTbl.rows[0] && auditTbl.rows[0].tbl) {
              await client.query(`REVOKE UPDATE, DELETE ON TABLE public.admin_audit_log FROM "${appRole}"`);
            }
          }
          await client.query('COMMIT');
          applied.push(file);
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        }
      }
    } finally {
      client.release();
    }
  } catch (err) {
    if (err && typeof err.message === 'string') {
      const sanitized = redactConnectionCredentials(err.message);
      if (sanitized !== err.message) {
        const wrapped = new Error(sanitized);
        throw wrapped;
      }
    }
    throw err;
  } finally {
    await pool.end();
  }
  return { ok: true, database: actualDb, applied };
}

export async function runMigrations(options) {
  return runMigrationsWithDeps(options);
}

export function parseMigrationCliArgs(argv) {
  const args = Array.isArray(argv) ? argv : [];
  if (args.length === 0) {
    throw new Error('Explicit target flag required. Usage: node server/db/migrate.js <--test | --dev>');
  }
  const seen = new Set();
  for (const arg of args) {
    if (arg !== '--test' && arg !== '--dev') {
      throw new Error(`Unknown migration CLI argument "${arg}". Usage: node server/db/migrate.js <--test | --dev>`);
    }
    if (seen.has(arg)) {
      throw new Error(`Duplicate migration CLI argument "${arg}".`);
    }
    seen.add(arg);
  }
  if (seen.has('--test') && seen.has('--dev')) {
    throw new Error('Conflicting migration CLI arguments: cannot specify both --test and --dev.');
  }
  if (seen.has('--test')) {
    return { useTestDb: true };
  }
  return { allowDevDb: true, expectedDatabase: DEV_DATABASE_NAME };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isCli) {
  let cliOptions;
  try {
    cliOptions = parseMigrationCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error('Migration failed:', redactConnectionCredentials(err && err.message ? err.message : err));
    process.exit(1);
  }
  runMigrations(cliOptions)
    .then((res) => {
      console.log('Migrations complete (' + res.database + '):', res.applied.length > 0 ? res.applied.join(', ') : 'up to date');
    })
    .catch((err) => {
      console.error('Migration failed:', redactConnectionCredentials(err && err.message ? err.message : err));
      process.exit(1);
    });
}
