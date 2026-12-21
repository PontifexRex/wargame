#!/usr/bin/env node
// Sanctioned Fail-Closed Migration Verification CLI (MIG-TD-01)
// Validates runMigrations() option guards, fresh install (0001..latest),
// pg_dump backup + isolated restore + upgrade + idempotent rerun.
// Never mutates aethelgard_dev.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { getServerConfig } from '../server/config.js';
import { runMigrations } from '../server/db/migrate.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const MIGRATIONS_DIR = path.join(ROOT_DIR, 'server', 'db', 'migrations');

function parseArgs(argv) {
  const opts = {
    backupDevOut: null,
    pgBin: process.env.AETHELGARD_PG_BIN || 'G:\\aethelgard-pg\\pgsql\\bin',
    adminUrl: process.env.AETHELGARD_PG_ADMIN_URL || 'postgres://postgres:pg_local_bootstrap_only@127.0.0.1:5432/postgres'
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--backup-dev-out' && argv[i + 1]) {
      opts.backupDevOut = path.resolve(argv[++i]);
    } else if (arg === '--pg-bin' && argv[i + 1]) {
      opts.pgBin = path.resolve(argv[++i]);
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/verify-migration.mjs [--backup-dev-out <path.sql>] [--pg-bin <dir>]');
      console.log('  Default: validates runMigrations() guards, fresh install, and backup/restore/idempotent rerun on isolated temp DBs.');
      console.log('  --backup-dev-out <path>: dumps aethelgard_dev (read-only) to <path>, restores into isolated DB, and tests upgrade + rerun.');
      process.exit(0);
    } else {
      console.error('Unknown argument: ' + arg);
      process.exit(2);
    }
  }
  return opts;
}

function replaceDbInUrl(connStr, newDbName) {
  const parsed = new URL(connStr);
  parsed.pathname = '/' + newDbName;
  return parsed.toString();
}

async function verifyGuardrails() {
  const badCalls = [
    { label: 'undefined', arg: undefined },
    { label: 'empty object', arg: {} },
    { label: 'useTestDb:false without allowDevDb', arg: { useTestDb: false } },
    { label: 'raw pool-like object', arg: { query: () => {}, connect: () => {} } },
    { label: 'unknown option key', arg: { useTestDb: true, pool: {} } }
  ];
  for (const item of badCalls) {
    let threw = false;
    try {
      await runMigrations(item.arg);
    } catch (_err) {
      threw = true;
    }
    assert.equal(threw, true, `runMigrations(${item.label}) must fail closed`);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const pgDump = path.join(opts.pgBin, process.platform === 'win32' ? 'pg_dump.exe' : 'pg_dump');
  const psqlExe = path.join(opts.pgBin, process.platform === 'win32' ? 'psql.exe' : 'psql');
  assert.ok(fs.existsSync(pgDump), `pg_dump not found at ${pgDump}`);
  assert.ok(fs.existsSync(psqlExe), `psql not found at ${psqlExe}`);

  const sqlFiles = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  assert.ok(sqlFiles.length > 0, 'No SQL migration files found');
  const firstFile = sqlFiles[0].split('_')[0];
  const lastFile = sqlFiles[sqlFiles.length - 1].split('_')[0];

  // 1. Fail-closed option guardrails
  await verifyGuardrails();
  console.log('[verify:migration] Guardrails: PASS (rejected invalid/ambiguous targets)');

  const testCfg = getServerConfig({ useTestDb: true });
  const devCfg = getServerConfig({});
  assert.ok(testCfg.migrationUrl, 'DATABASE_TEST_MIGRATION_URL must be configured');

  const suffix = String(Date.now()).slice(-7);
  const freshDb = `aethelgard_mig_fresh_${suffix}`;
  const restoreDb = `aethelgard_mig_restore_${suffix}`;
  const freshUrl = replaceDbInUrl(testCfg.migrationUrl, freshDb);
  const restoreUrl = replaceDbInUrl(testCfg.migrationUrl, restoreDb);

  const usingDevBackup = Boolean(opts.backupDevOut);
  const dumpFile = usingDevBackup
    ? opts.backupDevOut
    : path.join(os.tmpdir(), `aethelgard_mig_verify_${suffix}.sql`);

  if (usingDevBackup) {
    fs.mkdirSync(path.dirname(dumpFile), { recursive: true });
  }

  const adminClient = new pg.Client({ connectionString: opts.adminUrl });
  await adminClient.connect();
  try {
    // 2. Fresh install on isolated DB
    await adminClient.query(`DROP DATABASE IF EXISTS "${freshDb}"`);
    await adminClient.query(`CREATE DATABASE "${freshDb}" OWNER aethelgard_migrator`);
    const freshRes = await runMigrations({ migrationUrl: freshUrl, expectedDatabase: freshDb });
    assert.equal(freshRes.database, freshDb);
    assert.equal(freshRes.applied.length, sqlFiles.length, `Expected ${sqlFiles.length} fresh migrations applied, got ${freshRes.applied.length}`);
    console.log(`[verify:migration] Fresh install (${firstFile}..${lastFile}): PASS (${freshRes.applied.length}/${sqlFiles.length} applied on ${freshDb})`);

    // 3. Backup source -> restore into isolated DB -> runMigrations upgrade
    let sourceUrl;
    let sourceLabel;
    if (usingDevBackup) {
      assert.ok(devCfg.migrationUrl, 'DATABASE_MIGRATION_URL must be configured for --backup-dev-out');
      sourceUrl = devCfg.migrationUrl;
      sourceLabel = 'aethelgard_dev (read-only dump)';
    } else {
      await runMigrations({ useTestDb: true });
      sourceUrl = testCfg.migrationUrl;
      sourceLabel = 'aethelgard_test';
    }

    execFileSync(pgDump, [sourceUrl, '--no-owner', '--no-acl', '-f', dumpFile], { stdio: 'pipe' });
    assert.ok(fs.existsSync(dumpFile) && fs.statSync(dumpFile).size > 0, 'Backup dump file is missing or empty');

    await adminClient.query(`DROP DATABASE IF EXISTS "${restoreDb}"`);
    await adminClient.query(`CREATE DATABASE "${restoreDb}" OWNER aethelgard_migrator`);
    execFileSync(psqlExe, [restoreUrl, '-v', 'ON_ERROR_STOP=1', '-f', dumpFile], { stdio: 'pipe' });

    const upgradeRes = await runMigrations({ migrationUrl: restoreUrl, expectedDatabase: restoreDb });
    assert.equal(upgradeRes.database, restoreDb);
    console.log(`[verify:migration] Backup + restore + upgrade (${sourceLabel} -> ${restoreDb}): PASS (${upgradeRes.applied.length} newly applied)`);

    // 4. Idempotent rerun
    const rerunRes = await runMigrations({ migrationUrl: restoreUrl, expectedDatabase: restoreDb });
    assert.equal(rerunRes.database, restoreDb);
    assert.equal(rerunRes.applied.length, 0, 'Idempotent rerun must apply 0 migrations');
    console.log('[verify:migration] Idempotent rerun: PASS (0 re-applied)');
    console.log(`[verify:migration] OVERALL: PASS (aethelgard_dev untouched${usingDevBackup ? '; backup saved to ' + dumpFile : ''})`);
  } finally {
    try { await adminClient.query(`DROP DATABASE IF EXISTS "${freshDb}"`); } catch (_e) {}
    try { await adminClient.query(`DROP DATABASE IF EXISTS "${restoreDb}"`); } catch (_e) {}
    await adminClient.end();
    if (!usingDevBackup) {
      try { if (fs.existsSync(dumpFile)) fs.unlinkSync(dumpFile); } catch (_e) {}
    }
  }
}

main().catch((err) => {
  console.error('[verify:migration] FAIL:', err && err.stack ? err.stack : err);
  process.exit(1);
});
