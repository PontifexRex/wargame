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

export async function runMigrations(options) {
  const cfg = getServerConfig(options);
  const connStr = (options && options.migrationUrl) || cfg.migrationUrl;
  const appRole = (options && options.appRole) || 'aethelgard_app';
  const { pool } = createDbPool(connStr, { max: 2 });

  const applied = [];
  try {
    const files = fs.readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    const client = await pool.connect();
    try {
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
  return { ok: true, applied };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isCli) {
  const useTestDb = process.argv.includes('--test');
  runMigrations({ useTestDb })
    .then((res) => {
      console.log('Migrations complete (' + (useTestDb ? 'test' : 'dev') + '):', res.applied.length > 0 ? res.applied.join(', ') : 'up to date');
    })
    .catch((err) => {
      console.error('Migration failed:', err.message);
      process.exit(1);
    });
}
