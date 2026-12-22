#!/usr/bin/env node
// Sanctioned Fail-Closed Migration Verification CLI (MIG-TD-01)
// Validates runMigrations() option/CLI/identity guardrails, isolated fresh install (0001..latest),
// current-schema backup/restore + idempotent rerun, and earlier-schema upgrade rehearsal.
// Never mutates aethelgard_dev and never drops pre-existing databases.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { getServerConfig } from '../server/config.js';
import {
  runMigrations,
  redactConnectionCredentials,
  TEST_DATABASE_NAME,
  DEV_DATABASE_NAME
} from '../server/db/migrate.js';
import { runMigrationGuardrailSuite } from '../server/test/migrationGuardrails.test.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const MIGRATIONS_DIR = path.join(ROOT_DIR, 'server', 'db', 'migrations');
const SCRATCH_DB_PATTERN = /^aethelgard_mig_(?:fresh|restore|upgsrc|upgrst)_[a-z0-9_]+$/;

function parseArgs(argv) {
  const opts = {
    backupDevOut: null,
    pgBin: process.env.AETHELGARD_PG_BIN || 'G:\\aethelgard-pg\\pgsql\\bin',
    adminUrl: process.env.AETHELGARD_PG_ADMIN_URL || 'postgres://postgres:pg_local_bootstrap_only@127.0.0.1:5432/postgres'
  };
  const seen = new Set();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--backup-dev-out') {
      if (seen.has(arg)) throw new Error('Duplicate argument: --backup-dev-out');
      const val = argv[++i];
      if (!val || val.startsWith('--')) throw new Error('Missing value for --backup-dev-out');
      seen.add(arg);
      opts.backupDevOut = path.resolve(val);
    } else if (arg === '--pg-bin') {
      if (seen.has(arg)) throw new Error('Duplicate argument: --pg-bin');
      const val = argv[++i];
      if (!val || val.startsWith('--')) throw new Error('Missing value for --pg-bin');
      seen.add(arg);
      opts.pgBin = path.resolve(val);
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/verify-migration.mjs [--backup-dev-out <path.sql>] [--pg-bin <dir>]');
      console.log('  Default: validates runMigrations() guardrails, fresh install, current-schema restore, earlier-schema upgrade, and idempotent rerun on isolated scratch DBs.');
      console.log('  --backup-dev-out <path>: dumps aethelgard_dev (read-only) to <path>, restores into an isolated scratch DB, and validates upgrade + idempotent rerun.');
      process.exit(0);
    } else {
      throw new Error('Unknown argument: ' + arg);
    }
  }
  return opts;
}

function parseUrlTarget(connStr) {
  const parsed = new URL(connStr);
  const dbName = decodeURIComponent(String(parsed.pathname || '').replace(/^\/+/, ''));
  const port = parsed.port ? Number(parsed.port) : 5432;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid PostgreSQL port in connection string.');
  }
  const hostParam = parsed.searchParams.get('host');
  const isUnixSocket = typeof hostParam === 'string' && hostParam.startsWith('/');
  const host = parsed.hostname || (hostParam || '127.0.0.1');
  const isTcp = !isUnixSocket && Boolean(host);
  return { dbName, port, host, isTcp };
}

export function verifyServerIdentityRow(row, expectedDb, target, contextLabel = 'connection') {
  assert.ok(
    row && typeof row.db === 'string' && row.db === expectedDb,
    `${contextLabel} identity mismatch: connected to "${row && row.db}", expected "${expectedDb}"`
  );
  if (target && target.isTcp) {
    const rawPort = row.server_port;
    const portStr = rawPort === null || rawPort === undefined ? '' : String(rawPort).trim();
    const actualPort = /^\d+$/.test(portStr) ? Number(portStr) : NaN;
    if (!Number.isInteger(actualPort) || actualPort < 1 || actualPort > 65535) {
      throw new Error(`${contextLabel} missing or invalid server port identity ("${portStr || 'null'}") on TCP connection (expected ${target.port})`);
    }
    if (actualPort !== target.port) {
      throw new Error(`${contextLabel} instance port mismatch: connected to ${actualPort}, expected ${target.port}`);
    }
  }
}

export function reserveBackupFilePath(filePath) {
  const resolved = path.resolve(filePath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  let fd;
  try {
    fd = fs.openSync(resolved, 'wx');
  } catch (err) {
    if (err && (err.code === 'EEXIST' || err.code === 'EISDIR')) {
      const collisionErr = new Error(`Refused to overwrite existing backup file: ${resolved}`);
      collisionErr.code = 'EEXIST';
      throw collisionErr;
    }
    throw err;
  }
  fs.closeSync(fd);
  return resolved;
}

function replaceDbInUrl(connStr, newDbName) {
  const parsed = new URL(connStr);
  parsed.pathname = '/' + newDbName;
  return parsed.toString();
}

export function assertScratchDbName(dbName) {
  assert.ok(
    typeof dbName === 'string' && SCRATCH_DB_PATTERN.test(dbName),
    `Refused non-scratch database name "${dbName}"`
  );
  assert.notEqual(dbName, DEV_DATABASE_NAME, 'Scratch DB must never be aethelgard_dev');
  assert.notEqual(dbName, TEST_DATABASE_NAME, 'Scratch DB must never be aethelgard_test');
}

export async function createScratchDatabase(adminClient, dbName, createdSet) {
  assertScratchDbName(dbName);
  // Fail closed on collision: NEVER drop a pre-existing database.
  await adminClient.query(`CREATE DATABASE "${dbName}" OWNER aethelgard_migrator`);
  createdSet.add(dbName);
}

export async function cleanupScratchDatabases(adminClient, createdSet) {
  for (const dbName of Array.from(createdSet)) {
    assertScratchDbName(dbName);
    try {
      await adminClient.query(`DROP DATABASE IF EXISTS "${dbName}"`);
    } catch (_err) {
      // Best-effort cleanup of DBs created by this invocation only.
    }
  }
}

async function verifyConnectionIdentity(connStr, expectedDb, { requireEmptySchemaMigrations = false } = {}) {
  const target = parseUrlTarget(connStr);
  assert.equal(target.dbName, expectedDb, `URL database "${target.dbName}" does not match expected "${expectedDb}"`);
  const client = new pg.Client({ connectionString: connStr });
  await client.connect();
  try {
    const res = await client.query('SELECT current_database() AS db, inet_server_port() AS server_port');
    const row = res.rows && res.rows[0];
    verifyServerIdentityRow(row, expectedDb, target, 'Restore destination');
    if (requireEmptySchemaMigrations) {
      const tbl = await client.query(`SELECT to_regclass('public.schema_migrations') AS tbl`);
      assert.equal(tbl.rows[0] && tbl.rows[0].tbl, null, `Restore destination "${expectedDb}" is not empty (schema_migrations already exists)`);
    }
  } finally {
    await client.end();
  }
}

async function seedEarlierSchemaInScratchDb(connStr, expectedDb, earlierFiles) {
  assertScratchDbName(expectedDb);
  const target = parseUrlTarget(connStr);
  assert.equal(target.dbName, expectedDb, `URL database "${target.dbName}" does not match expected "${expectedDb}"`);
  const client = new pg.Client({ connectionString: connStr });
  await client.connect();
  try {
    const idRes = await client.query('SELECT current_database() AS db, inet_server_port() AS server_port');
    verifyServerIdentityRow(idRes.rows && idRes.rows[0], expectedDb, target, 'Earlier-schema scratch DB');
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    for (const file of earlierFiles) {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }
  } finally {
    await client.end();
  }
}

function runPgTool(exe, args, label) {
  try {
    execFileSync(exe, args, { stdio: 'pipe', encoding: 'utf8' });
  } catch (err) {
    const stderr = err && err.stderr ? redactConnectionCredentials(err.stderr) : '';
    const msg = redactConnectionCredentials(err && err.message ? err.message : String(err));
    throw new Error(`${label} failed: ${msg}${stderr ? '\n' + stderr.trim() : ''}`);
  }
}

async function verifyScratchCollisionSafety(adminClient) {
  const createdSet = new Set();
  const collisionDb = `aethelgard_mig_fresh_coll_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;
  await createScratchDatabase(adminClient, collisionDb, createdSet);
  try {
    const secondSet = new Set();
    let collided = false;
    try {
      await createScratchDatabase(adminClient, collisionDb, secondSet);
    } catch (err) {
      collided = true;
      assert.equal(err && err.code, '42P04', `Expected duplicate_database (42P04), got ${err && err.code}`);
    }
    assert.equal(collided, true, 'Duplicate scratch database name must fail on collision');
    assert.equal(secondSet.size, 0, 'Failed collision must not record pre-existing DB for cleanup');
    await cleanupScratchDatabases(adminClient, secondSet);
    const stillExists = await adminClient.query('SELECT 1 FROM pg_database WHERE datname = $1', [collisionDb]);
    assert.equal(stillExists.rowCount, 1, 'Cleanup after collision must NEVER drop pre-existing database');
  } finally {
    await cleanupScratchDatabases(adminClient, createdSet);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const usingDevBackup = Boolean(opts.backupDevOut);

  // Fail closed immediately if the requested --backup-dev-out path already exists (never overwrite).
  let reservedDevDump = false;
  let devBackupSucceeded = false;
  if (usingDevBackup) {
    reserveBackupFilePath(opts.backupDevOut);
    reservedDevDump = true;
  }

  try {
    const pgDump = path.join(opts.pgBin, process.platform === 'win32' ? 'pg_dump.exe' : 'pg_dump');
    const psqlExe = path.join(opts.pgBin, process.platform === 'win32' ? 'psql.exe' : 'psql');
    assert.ok(fs.existsSync(pgDump), `pg_dump not found at ${pgDump}`);
    assert.ok(fs.existsSync(psqlExe), `psql not found at ${psqlExe}`);

    const sqlFiles = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
    assert.ok(sqlFiles.length > 0, 'No SQL migration files found');
    const firstTag = sqlFiles[0].split('_')[0];
    const lastTag = sqlFiles[sqlFiles.length - 1].split('_')[0];
    const prevTag = sqlFiles.length >= 2 ? sqlFiles[sqlFiles.length - 2].split('_')[0] : null;

    // 1. Fail-closed option, CLI, identity & isolated dev double guardrails
    const guardRes = await runMigrationGuardrailSuite();
    console.log(`[verify:migration] Guardrails: PASS (${guardRes.passed}/${guardRes.total} isolated checks passed)`);

    const testCfg = getServerConfig({ useTestDb: true });
    assert.ok(testCfg.migrationUrl, 'DATABASE_TEST_MIGRATION_URL must be configured');
    const testTarget = parseUrlTarget(testCfg.migrationUrl);
    assert.equal(testTarget.dbName, TEST_DATABASE_NAME, `Test migration URL must target ${TEST_DATABASE_NAME}`);

    const uniqueTag = `${process.pid}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const freshDb = `aethelgard_mig_fresh_${uniqueTag}`;
    const restoreDb = `aethelgard_mig_restore_${uniqueTag}`;
    const upgradeSrcDb = `aethelgard_mig_upgsrc_${uniqueTag}`;
    const upgradeRstDb = `aethelgard_mig_upgrst_${uniqueTag}`;

    const freshUrl = replaceDbInUrl(testCfg.migrationUrl, freshDb);
    const restoreUrl = replaceDbInUrl(testCfg.migrationUrl, restoreDb);
    const upgradeSrcUrl = replaceDbInUrl(testCfg.migrationUrl, upgradeSrcDb);
    const upgradeRstUrl = replaceDbInUrl(testCfg.migrationUrl, upgradeRstDb);

    const dumpFile = usingDevBackup
      ? opts.backupDevOut
      : path.join(os.tmpdir(), `aethelgard_mig_current_${uniqueTag}.sql`);
    const earlierDumpFile = path.join(os.tmpdir(), `aethelgard_mig_earlier_${uniqueTag}.sql`);

    const createdTempFiles = new Set();
    const createdScratchDbs = new Set();
    const adminTarget = parseUrlTarget(opts.adminUrl);
    assert.equal(adminTarget.dbName, 'postgres', 'Admin URL must target the postgres maintenance database');
    const adminClient = new pg.Client({ connectionString: opts.adminUrl });
    try {
    await adminClient.connect();
    const adminId = await adminClient.query('SELECT current_database() AS db, inet_server_port() AS server_port');
    verifyServerIdentityRow(adminId.rows && adminId.rows[0], 'postgres', adminTarget, 'Admin connection');

    // 1b. Scratch DB collision & pre-existing DB protection check
    await verifyScratchCollisionSafety(adminClient);
    console.log('[verify:migration] Scratch collision safety: PASS (fails on collision; never drops pre-existing DB)');

    // 2. Fresh install on isolated scratch DB (0001..latest)
    await createScratchDatabase(adminClient, freshDb, createdScratchDbs);
    const freshRes = await runMigrations({ migrationUrl: freshUrl, expectedDatabase: freshDb });
    assert.equal(freshRes.database, freshDb);
    assert.equal(freshRes.applied.length, sqlFiles.length, `Expected ${sqlFiles.length} fresh migrations applied, got ${freshRes.applied.length}`);
    console.log(`[verify:migration] Fresh install (${firstTag}..${lastTag}): PASS (${freshRes.applied.length}/${sqlFiles.length} applied on ${freshDb})`);

    // 3. Current-schema backup + guarded restore + idempotent rerun (0012 -> 0012, or dev backup if explicitly requested)
    let sourceUrl;
    let sourceLabel;
    if (usingDevBackup) {
      const devCfg = getServerConfig({ useTestDb: false });
      assert.ok(devCfg.migrationUrl, 'DATABASE_MIGRATION_URL must be configured for --backup-dev-out');
      const devTarget = parseUrlTarget(devCfg.migrationUrl);
      assert.equal(devTarget.dbName, DEV_DATABASE_NAME, `Dev migration URL must target ${DEV_DATABASE_NAME}`);
      sourceUrl = devCfg.migrationUrl;
      sourceLabel = 'aethelgard_dev (read-only dump)';
    } else {
      await runMigrations({ useTestDb: true });
      sourceUrl = testCfg.migrationUrl;
      sourceLabel = 'aethelgard_test';
    }

    if (!usingDevBackup) {
      reserveBackupFilePath(dumpFile);
      createdTempFiles.add(dumpFile);
    }
    runPgTool(pgDump, [sourceUrl, '--no-owner', '--no-acl', '-f', dumpFile], 'pg_dump (current-schema)');
    assert.ok(fs.existsSync(dumpFile) && fs.statSync(dumpFile).size > 0, 'Backup dump file is missing or empty');
    if (usingDevBackup) {
      devBackupSucceeded = true;
    }

    await createScratchDatabase(adminClient, restoreDb, createdScratchDbs);
    assert.ok(createdScratchDbs.has(restoreDb), 'Restore target must be created by this invocation');
    await verifyConnectionIdentity(restoreUrl, restoreDb, { requireEmptySchemaMigrations: true });
    runPgTool(psqlExe, [restoreUrl, '-v', 'ON_ERROR_STOP=1', '-f', dumpFile], 'psql restore (current-schema)');

    const restoreMigRes = await runMigrations({ migrationUrl: restoreUrl, expectedDatabase: restoreDb });
    assert.equal(restoreMigRes.database, restoreDb);
    const restoreKind = restoreMigRes.applied.length === 0 ? 'Current-schema restore' : 'Earlier-schema upgrade from backup';
    console.log(`[verify:migration] ${restoreKind} (${sourceLabel} -> ${restoreDb}): PASS (${restoreMigRes.applied.length} newly applied)`);

    const rerunRes = await runMigrations({ migrationUrl: restoreUrl, expectedDatabase: restoreDb });
    assert.equal(rerunRes.database, restoreDb);
    assert.equal(rerunRes.applied.length, 0, 'Idempotent rerun must apply 0 migrations');
    console.log('[verify:migration] Idempotent rerun (current-schema restore): PASS (0 re-applied)');

    // 4. Earlier-schema upgrade rehearsal (0001..prev -> latest)
    if (sqlFiles.length >= 2) {
      const earlierFiles = sqlFiles.slice(0, -1);
      const latestFile = sqlFiles[sqlFiles.length - 1];
      await createScratchDatabase(adminClient, upgradeSrcDb, createdScratchDbs);
      await seedEarlierSchemaInScratchDb(upgradeSrcUrl, upgradeSrcDb, earlierFiles);

      reserveBackupFilePath(earlierDumpFile);
      createdTempFiles.add(earlierDumpFile);
      runPgTool(pgDump, [upgradeSrcUrl, '--no-owner', '--no-acl', '-f', earlierDumpFile], 'pg_dump (earlier-schema)');
      assert.ok(fs.existsSync(earlierDumpFile) && fs.statSync(earlierDumpFile).size > 0, 'Earlier-schema dump file is missing or empty');

      await createScratchDatabase(adminClient, upgradeRstDb, createdScratchDbs);
      assert.ok(createdScratchDbs.has(upgradeRstDb), 'Upgrade restore target must be created by this invocation');
      await verifyConnectionIdentity(upgradeRstUrl, upgradeRstDb, { requireEmptySchemaMigrations: true });
      runPgTool(psqlExe, [upgradeRstUrl, '-v', 'ON_ERROR_STOP=1', '-f', earlierDumpFile], 'psql restore (earlier-schema)');

      const upgradeRes = await runMigrations({ migrationUrl: upgradeRstUrl, expectedDatabase: upgradeRstDb });
      assert.equal(upgradeRes.database, upgradeRstDb);
      assert.deepEqual(upgradeRes.applied, [latestFile], `Expected earlier-schema upgrade to apply [${latestFile}], got ${JSON.stringify(upgradeRes.applied)}`);
      console.log(`[verify:migration] Earlier-schema upgrade (${firstTag}..${prevTag} -> ${lastTag} on ${upgradeRstDb}): PASS (applied ${latestFile})`);

      const upgradeRerunRes = await runMigrations({ migrationUrl: upgradeRstUrl, expectedDatabase: upgradeRstDb });
      assert.equal(upgradeRerunRes.applied.length, 0, 'Idempotent rerun after upgrade must apply 0 migrations');
      console.log('[verify:migration] Idempotent rerun (earlier-schema upgrade): PASS (0 re-applied)');
    }

    console.log(`[verify:migration] OVERALL: PASS (aethelgard_dev untouched${usingDevBackup ? '; backup saved to ' + dumpFile : ''})`);
    } finally {
      await cleanupScratchDatabases(adminClient, createdScratchDbs);
      try { await adminClient.end(); } catch (_e) {}
      for (const f of createdTempFiles) {
        try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (_e) {}
      }
    }
  } finally {
    if (reservedDevDump && !devBackupSucceeded) {
      try { if (fs.existsSync(opts.backupDevOut)) fs.unlinkSync(opts.backupDevOut); } catch (_e) {}
    }
  }
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isCli) {
  main().catch((err) => {
    const msg = redactConnectionCredentials(err && err.stack ? err.stack : String(err));
    console.error('[verify:migration] FAIL:', msg);
    process.exit(1);
  });
}
