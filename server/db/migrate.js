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

function extractDatabaseNameFromUrl(connStr) {
  try {
    const parsed = new URL(connStr);
    const dbName = decodeURIComponent(String(parsed.pathname || '').replace(/^\/+/, ''));
    return dbName || null;
  } catch (_err) {
    return null;
  }
}

function validateMigrationOptions(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new Error('runMigrations() requires a plain options object with an explicit target ({ useTestDb: true }, { migrationUrl }, or { allowDevDb: true }).');
  }
  const proto = Object.getPrototypeOf(options);
  if (proto !== Object.prototype && proto !== null) {
    throw new Error('runMigrations() rejected non-plain options object (do not pass a pg.Pool or pg.Client instance).');
  }
  if (typeof options.query === 'function' || typeof options.connect === 'function') {
    throw new Error('runMigrations() rejected pool/client-like object; pass { useTestDb: true } or { migrationUrl }.');
  }
  for (const key of Object.keys(options)) {
    if (!ALLOWED_MIGRATION_OPTION_KEYS.has(key)) {
      throw new Error(`runMigrations() received unrecognized option key "${key}". Allowed keys: ${Array.from(ALLOWED_MIGRATION_OPTION_KEYS).join(', ')}`);
    }
  }
  const hasExplicitUrl = typeof options.migrationUrl === 'string' && options.migrationUrl.trim().length > 0;
  const hasExplicitTest = options.useTestDb === true;
  const hasExplicitDev = options.allowDevDb === true;
  if (!hasExplicitUrl && !hasExplicitTest && !hasExplicitDev) {
    throw new Error('runMigrations() requires an explicit target: { useTestDb: true }, { migrationUrl: "..." }, or { allowDevDb: true }.');
  }
  if (hasExplicitTest && hasExplicitDev && !hasExplicitUrl) {
    throw new Error('runMigrations() cannot set both useTestDb: true and allowDevDb: true.');
  }
}

export async function runMigrations(options) {
  validateMigrationOptions(options);
  const cfg = getServerConfig(options.useTestDb === true ? { useTestDb: true } : {});
  const connStr = (options.migrationUrl && options.migrationUrl.trim()) || cfg.migrationUrl;
  if (!connStr) {
    throw new Error('runMigrations() could not resolve a PostgreSQL migration connection string.');
  }
  const urlDbName = extractDatabaseNameFromUrl(connStr);
  if (!urlDbName) {
    throw new Error('runMigrations() could not parse target database name from connection string.');
  }
  const expectedDb = options.expectedDatabase ? String(options.expectedDatabase).trim() : urlDbName;
  if (expectedDb !== urlDbName) {
    throw new Error(`runMigrations() expectedDatabase "${expectedDb}" does not match URL database "${urlDbName}".`);
  }
  if (options.useTestDb === true && expectedDb === 'aethelgard_dev') {
    throw new Error('runMigrations() refused to run against aethelgard_dev when useTestDb: true was requested.');
  }

  const appRole = (options && options.appRole) || 'aethelgard_app';
  const { pool } = createDbPool(connStr, { max: 2 });

  const applied = [];
  let actualDb = null;
  try {
    const files = fs.readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    const client = await pool.connect();
    try {
      const dbRes = await client.query('SELECT current_database() AS db');
      actualDb = dbRes.rows[0] && dbRes.rows[0].db ? String(dbRes.rows[0].db) : null;
      if (actualDb !== expectedDb) {
        throw new Error(`runMigrations() target mismatch: connected to "${actualDb}", expected "${expectedDb}". Aborting before DDL.`);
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

        const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
        await client.query('BEGIN');
        try {
          await client.query(sql);
          await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
          // Ensure non-superuser app role has least-privilege DML permissions on all tables
          if (!/^[a-z_][a-z0-9_]*$/i.test(appRole)) {
            throw new Error('Invalid PostgreSQL app role identifier: ' + appRole);
          }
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
  } finally {
    await pool.end();
  }
  return { ok: true, database: actualDb, applied };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isCli) {
  const useTestDb = process.argv.includes('--test');
  runMigrations(useTestDb ? { useTestDb: true } : { allowDevDb: true })
    .then((res) => {
      console.log('Migrations complete (' + res.database + '):', res.applied.length > 0 ? res.applied.join(', ') : 'up to date');
    })
    .catch((err) => {
      console.error('Migration failed:', err.message);
      process.exit(1);
    });
}
