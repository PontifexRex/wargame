// Isolated Unit & Subprocess Guardrail Tests for MIG-TD-01
// Proves fail-closed option validation, zero DB connection on invalid inputs,
// zero writes on failed identity checks, CLI misuse rejection, credential redaction,
// dev targeting via isolated doubles (NEVER real dev credentials or data),
// and scratch-DB collision/cleanup safety.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import {
  runMigrationsWithDeps,
  parseMigrationCliArgs,
  redactConnectionCredentials
} from '../db/migrate.js';
import {
  verifyServerIdentityRow,
  reserveBackupFilePath
} from '../../scripts/verify-migration.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..', '..');
const MIGRATE_CLI = path.join(ROOT_DIR, 'server', 'db', 'migrate.js');
const VERIFY_MIGRATION_CLI = path.join(ROOT_DIR, 'scripts', 'verify-migration.mjs');

function createMockDouble({
  configuredTestUrl = 'postgres://fake_test:secret_test_pw@127.0.0.1:5432/aethelgard_test',
  configuredDevUrl = 'postgres://fake_dev:secret_dev_pw@127.0.0.1:5432/aethelgard_dev',
  isTestEnvOverride = false,
  identityHandler = null,
  migrationFiles = ['0001_initial.sql'],
  alreadyApplied = true
} = {}) {
  const calls = {
    createDbPool: 0,
    connect: 0,
    queries: [],
    poolEnded: 0,
    clientReleased: 0
  };

  const getServerConfig = (ov = {}) => {
    const isTest = ov.useTestDb === true || isTestEnvOverride;
    return {
      isTest,
      migrationUrl: isTest ? configuredTestUrl : configuredDevUrl
    };
  };

  const createDbPool = (_connStr) => {
    calls.createDbPool++;
    const client = {
      async query(sql, params) {
        const sqlText = String(sql).trim();
        calls.queries.push({ sql: sqlText, params: params || [] });
        if (sqlText.startsWith('SELECT current_database()')) {
          if (typeof identityHandler === 'function') {
            return identityHandler(sqlText);
          }
          return { rows: [{ db: 'aethelgard_dev', server_port: 5432 }] };
        }
        if (sqlText.startsWith('CREATE TABLE IF NOT EXISTS schema_migrations')) {
          return { rows: [], rowCount: 0 };
        }
        if (sqlText.startsWith('SELECT 1 FROM schema_migrations')) {
          return { rows: alreadyApplied ? [{ '?column?': 1 }] : [], rowCount: alreadyApplied ? 1 : 0 };
        }
        return { rows: [], rowCount: 0 };
      },
      release() {
        calls.clientReleased++;
      }
    };
    const pool = {
      async connect() {
        calls.connect++;
        return client;
      },
      async end() {
        calls.poolEnded++;
      }
    };
    return { pool, db: {} };
  };

  const fakeFs = {
    readdirSync() {
      return migrationFiles.slice();
    },
    readFileSync() {
      return 'SELECT 1;';
    }
  };

  return {
    deps: { createDbPool, getServerConfig, fs: fakeFs },
    calls
  };
}

export async function runMigrationGuardrailSuite() {
  const results = [];
  async function check(name, fn) {
    await fn();
    results.push(name);
  }

  // 1. Invalid option shapes, raw pg.Pool, conflicting flags, unapproved URLs -> ZERO DB connection
  await check('invalid options & raw pg.Pool fail closed before connecting', async () => {
    const rawPool = new pg.Pool({ connectionString: 'postgres://fake:secret_pool_pw@127.0.0.1:5432/aethelgard_test' });
    class CustomOpts {
      constructor() {
        this.useTestDb = true;
      }
    }
    const invalidCases = [
      { label: 'undefined', arg: undefined },
      { label: 'null', arg: null },
      { label: 'number', arg: 42 },
      { label: 'string', arg: 'aethelgard_test' },
      { label: 'array', arg: ['useTestDb'] },
      { label: 'empty object', arg: {} },
      { label: 'real pg.Pool instance', arg: rawPool },
      { label: 'pool-like plain object', arg: { query: () => {}, connect: () => {} } },
      { label: 'non-plain class instance', arg: new CustomOpts() },
      { label: 'unknown option key', arg: { useTestDb: true, pool: {} } },
      { label: 'useTestDb: false', arg: { useTestDb: false } },
      { label: 'useTestDb: "true"', arg: { useTestDb: 'true' } },
      { label: 'allowDevDb: false', arg: { allowDevDb: false } },
      { label: 'empty migrationUrl', arg: { migrationUrl: '   ', expectedDatabase: 'aethelgard_mig_x' } },
      { label: 'empty expectedDatabase', arg: { useTestDb: true, expectedDatabase: '' } },
      { label: 'invalid appRole', arg: { useTestDb: true, appRole: 'bad;role' } },
      { label: 'useTestDb + allowDevDb', arg: { useTestDb: true, allowDevDb: true } },
      { label: 'useTestDb + allowDevDb + expectedDatabase', arg: { useTestDb: true, allowDevDb: true, expectedDatabase: 'aethelgard_dev' } },
      { label: 'useTestDb + migrationUrl', arg: { useTestDb: true, migrationUrl: 'postgres://u:secret_pw@127.0.0.1:5432/aethelgard_mig_x', expectedDatabase: 'aethelgard_mig_x' } },
      { label: 'allowDevDb + migrationUrl', arg: { allowDevDb: true, migrationUrl: 'postgres://u:secret_pw@127.0.0.1:5432/aethelgard_dev', expectedDatabase: 'aethelgard_dev' } },
      { label: 'all three modes', arg: { useTestDb: true, allowDevDb: true, migrationUrl: 'postgres://u:secret_pw@127.0.0.1:5432/aethelgard_mig_x', expectedDatabase: 'aethelgard_mig_x' } },
      { label: 'allowDevDb without expectedDatabase', arg: { allowDevDb: true } },
      { label: 'allowDevDb with non-dev expectedDatabase', arg: { allowDevDb: true, expectedDatabase: 'aethelgard_test' } },
      { label: 'useTestDb with dev expectedDatabase', arg: { useTestDb: true, expectedDatabase: 'aethelgard_dev' } },
      { label: 'custom migrationUrl without expectedDatabase', arg: { migrationUrl: 'postgres://u:secret_pw@127.0.0.1:5432/aethelgard_mig_x' } },
      { label: 'custom migrationUrl targeting aethelgard_dev', arg: { migrationUrl: 'postgres://u:secret_pw@127.0.0.1:5432/aethelgard_dev', expectedDatabase: 'aethelgard_dev' } },
      { label: 'custom migrationUrl targeting postgres', arg: { migrationUrl: 'postgres://u:secret_pw@127.0.0.1:5432/postgres', expectedDatabase: 'postgres' } },
      { label: 'custom migrationUrl targeting unapproved db', arg: { migrationUrl: 'postgres://u:secret_pw@127.0.0.1:5432/aethelgard_prod', expectedDatabase: 'aethelgard_prod' } },
      { label: 'custom migrationUrl name mismatch', arg: { migrationUrl: 'postgres://u:secret_pw@127.0.0.1:5432/aethelgard_mig_a', expectedDatabase: 'aethelgard_mig_b' } },
      { label: 'malformed migrationUrl', arg: { migrationUrl: 'not-a-url', expectedDatabase: 'aethelgard_mig_a' } },
      { label: 'non-postgres scheme', arg: { migrationUrl: 'http://u:secret_pw@127.0.0.1:5432/aethelgard_mig_a', expectedDatabase: 'aethelgard_mig_a' } }
    ];

    try {
      for (const tc of invalidCases) {
        const dbl = createMockDouble();
        let caught = null;
        try {
          await runMigrationsWithDeps(tc.arg, dbl.deps);
        } catch (err) {
          caught = err;
        }
        assert.ok(caught, `Expected rejection for invalid case: ${tc.label}`);
        assert.equal(dbl.calls.createDbPool, 0, `Must not create pool for invalid case: ${tc.label}`);
        assert.equal(dbl.calls.connect, 0, `Must not connect for invalid case: ${tc.label}`);
        assert.equal(dbl.calls.queries.length, 0, `Must not run queries for invalid case: ${tc.label}`);
        assert.ok(!caught.message.includes('secret_pw'), `Credentials leaked in error for ${tc.label}`);
        assert.ok(!caught.message.includes('secret_pool_pw'), `Pool credentials leaked in error for ${tc.label}`);
        assert.ok(!caught.message.includes('127.0.0.1'), `Host/URL leaked in error for ${tc.label}`);
        assert.ok(!caught.message.includes('http://'), `Non-postgres URL leaked in error for ${tc.label}`);
      }
    } finally {
      await rawPool.end();
    }
  });

  // 2. Config mismatch & env override fail closed before connecting
  await check('misconfigured env URLs and test-env override fail closed before connecting', async () => {
    const badTestCfg = createMockDouble({
      configuredTestUrl: 'postgres://fake:secret_x@127.0.0.1:5432/aethelgard_dev'
    });
    await assert.rejects(
      () => runMigrationsWithDeps({ useTestDb: true }, badTestCfg.deps),
      /refused test mode/i
    );
    assert.equal(badTestCfg.calls.createDbPool, 0, 'Must not connect when test URL points to dev');

    const badDevCfg = createMockDouble({
      configuredDevUrl: 'postgres://fake:secret_x@127.0.0.1:5432/aethelgard_test'
    });
    await assert.rejects(
      () => runMigrationsWithDeps({ allowDevDb: true, expectedDatabase: 'aethelgard_dev' }, badDevCfg.deps),
      /refused dev mode/i
    );
    assert.equal(badDevCfg.calls.createDbPool, 0, 'Must not connect when dev URL points to test');

    const envOverrideCfg = createMockDouble({ isTestEnvOverride: true });
    await assert.rejects(
      () => runMigrationsWithDeps({ allowDevDb: true, expectedDatabase: 'aethelgard_dev' }, envOverrideCfg.deps),
      /refused dev mode/i
    );
    assert.equal(envOverrideCfg.calls.createDbPool, 0, 'Must not connect in dev mode when test env override is active');
  });

  // 3. Dev targeting succeeds cleanly on isolated double (never touches real dev)
  await check('dev targeting validated via isolated double without real dev access', async () => {
    const devDbl = createMockDouble({
      identityHandler: () => ({ rows: [{ db: 'aethelgard_dev', server_port: 5432 }] }),
      alreadyApplied: true
    });
    const res = await runMigrationsWithDeps({ allowDevDb: true, expectedDatabase: 'aethelgard_dev' }, devDbl.deps);
    assert.equal(res.ok, true);
    assert.equal(res.database, 'aethelgard_dev');
    assert.equal(devDbl.calls.createDbPool, 1);
    assert.equal(devDbl.calls.connect, 1);
    assert.equal(devDbl.calls.clientReleased, 1);
    assert.equal(devDbl.calls.poolEnded, 1);
    assert.ok(devDbl.calls.queries[0].sql.startsWith('SELECT current_database()'), 'First query on write client must be identity check');
  });

  // 4. Failed same-connection identity checks abort BEFORE schema_migrations / DDL / grants
  await check('failed current_database(), port mismatch, empty row, and query error abort with zero writes', async () => {
    const failureCases = [
      {
        label: 'wrong database name',
        handler: () => ({ rows: [{ db: 'aethelgard_dev', server_port: 5432 }] }),
        pattern: /target mismatch/i
      },
      {
        label: 'wrong instance port',
        handler: () => ({ rows: [{ db: 'aethelgard_mig_iso', server_port: 5433 }] }),
        pattern: /port mismatch/i
      },
      {
        label: 'missing server_port (null) on TCP connection',
        handler: () => ({ rows: [{ db: 'aethelgard_mig_iso', server_port: null }] }),
        pattern: /missing or invalid server port identity/i
      },
      {
        label: 'missing server_port (undefined) on TCP connection',
        handler: () => ({ rows: [{ db: 'aethelgard_mig_iso' }] }),
        pattern: /missing or invalid server port identity/i
      },
      {
        label: 'blank server_port on TCP connection',
        handler: () => ({ rows: [{ db: 'aethelgard_mig_iso', server_port: '' }] }),
        pattern: /missing or invalid server port identity/i
      },
      {
        label: 'non-numeric server_port on TCP connection',
        handler: () => ({ rows: [{ db: 'aethelgard_mig_iso', server_port: 'abc' }] }),
        pattern: /missing or invalid server port identity/i
      },
      {
        label: 'out-of-range server_port (0) on TCP connection',
        handler: () => ({ rows: [{ db: 'aethelgard_mig_iso', server_port: 0 }] }),
        pattern: /missing or invalid server port identity/i
      },
      {
        label: 'empty identity rows',
        handler: () => ({ rows: [] }),
        pattern: /target mismatch/i
      },
      {
        label: 'identity query throws with credentials',
        handler: () => { throw new Error('connection lost on postgres://u:top_secret_pw@127.0.0.1:5432/aethelgard_mig_iso'); },
        pattern: /failed target identity check/i
      }
    ];

    for (const fc of failureCases) {
      const dbl = createMockDouble({ identityHandler: fc.handler });
      let caught = null;
      try {
        await runMigrationsWithDeps(
          { migrationUrl: 'postgres://u:top_secret_pw@127.0.0.1:5432/aethelgard_mig_iso', expectedDatabase: 'aethelgard_mig_iso' },
          dbl.deps
        );
      } catch (err) {
        caught = err;
      }
      assert.ok(caught && fc.pattern.test(caught.message), `Expected ${fc.label} to fail matching ${fc.pattern}, got: ${caught && caught.message}`);
      assert.equal(dbl.calls.queries.length, 1, `Must execute ONLY identity query on ${fc.label}; ran ${dbl.calls.queries.length}`);
      assert.ok(dbl.calls.queries[0].sql.startsWith('SELECT current_database()'));
      assert.equal(dbl.calls.clientReleased, 1, `Client must be released on ${fc.label}`);
      assert.equal(dbl.calls.poolEnded, 1, `Pool must be ended on ${fc.label}`);
      assert.ok(!caught.message.includes('top_secret_pw'), `Credentials leaked on ${fc.label}`);
    }
  });

  // 5. CLI argument parser and real subprocess misuse checks (zero DB connection)
  await check('CLI rejects bare invocation, duplicates, conflicts, and unknown flags without connecting', async () => {
    const badArgvs = [
      [],
      ['--test', '--test'],
      ['--dev', '--dev'],
      ['--test', '--dev'],
      ['--dev', '--test'],
      ['--unknown'],
      ['dev'],
      ['test'],
      ['--url=postgres://x:y@127.0.0.1:5432/aethelgard_test']
    ];
    for (const argv of badArgvs) {
      assert.throws(() => parseMigrationCliArgs(argv), `parseMigrationCliArgs(${JSON.stringify(argv)}) must throw`);
    }
    assert.deepEqual(parseMigrationCliArgs(['--test']), { useTestDb: true });
    assert.deepEqual(parseMigrationCliArgs(['--dev']), { allowDevDb: true, expectedDatabase: 'aethelgard_dev' });

    // Real subprocess checks with unreachable dummy URLs to prove CLI fails before any connection
    const dummyEnv = {
      ...process.env,
      DATABASE_MIGRATION_URL: 'postgres://dummy:dummy@127.0.0.1:1/aethelgard_dev',
      DATABASE_TEST_MIGRATION_URL: 'postgres://dummy:dummy@127.0.0.1:1/aethelgard_test'
    };
    for (const argv of [[], ['--test', '--dev'], ['--test', '--test'], ['--bogus']]) {
      const res = spawnSync(process.execPath, [MIGRATE_CLI, ...argv], {
        cwd: ROOT_DIR,
        env: dummyEnv,
        encoding: 'utf8',
        windowsHide: true
      });
      assert.notEqual(res.status, 0, `CLI with args ${JSON.stringify(argv)} must exit non-zero`);
      assert.match(res.stderr || '', /Migration failed:/i);
      assert.ok(!(res.stderr || '').includes('ECONNREFUSED'), `CLI with args ${JSON.stringify(argv)} must fail before connecting`);
    }

    // Bare npm run server:migrate must fail without connecting
    const npmRes = process.platform === 'win32'
      ? spawnSync('cmd.exe', ['/d', '/s', '/c', 'npm.cmd run server:migrate'], {
          cwd: ROOT_DIR,
          env: dummyEnv,
          encoding: 'utf8',
          windowsHide: true
        })
      : spawnSync('npm', ['run', 'server:migrate'], {
          cwd: ROOT_DIR,
          env: dummyEnv,
          encoding: 'utf8'
        });
    assert.notEqual(npmRes.status, 0, 'Bare `npm run server:migrate` must exit non-zero');
    assert.match((npmRes.stderr || '') + (npmRes.stdout || ''), /Explicit target flag required/i);
  });

  // 6. Credential redaction helper sanity check
  await check('credential redaction strips postgres credentials from error strings', async () => {
    const redacted = redactConnectionCredentials('failed at postgres://admin:super_secret@127.0.0.1:5432/aethelgard_dev');
    assert.ok(!redacted.includes('super_secret'));
    assert.ok(redacted.includes('postgres://***@127.0.0.1:5432/aethelgard_dev'));
  });

  // 7. Verification helper TCP port identity fails closed on missing/invalid/mismatched port
  await check('verification helper fails closed on missing, invalid, or mismatched TCP server_port', async () => {
    const tcpTarget = { dbName: 'aethelgard_mig_restore_x', port: 5432, host: '127.0.0.1', isTcp: true };
    for (const badPort of [null, undefined, '', 'not-a-port', 0, 70000]) {
      assert.throws(
        () => verifyServerIdentityRow({ db: tcpTarget.dbName, server_port: badPort }, tcpTarget.dbName, tcpTarget, 'Restore destination'),
        /missing or invalid server port identity/i,
        `Expected missing/invalid port rejection for ${String(badPort)}`
      );
    }
    assert.throws(
      () => verifyServerIdentityRow({ db: tcpTarget.dbName, server_port: 5433 }, tcpTarget.dbName, tcpTarget, 'Restore destination'),
      /instance port mismatch/i
    );
    // Valid TCP identity passes
    verifyServerIdentityRow({ db: tcpTarget.dbName, server_port: 5432 }, tcpTarget.dbName, tcpTarget, 'Restore destination');
  });

  // 8. Backup file overwrite prevention (unit + CLI subprocess collision handling)
  await check('backup output reservation refuses to overwrite existing backup files', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aethelgard_mig_backup_guard_'));
    const existingBackup = path.join(tmpDir, `existing_${crypto.randomBytes(4).toString('hex')}.sql`);
    const freshBackup = path.join(tmpDir, `fresh_${crypto.randomBytes(4).toString('hex')}.sql`);
    const sentinel = '-- EXISTING BACKUP SENTINEL DO NOT OVERWRITE\n';
    try {
      fs.writeFileSync(existingBackup, sentinel, 'utf8');

      // Direct helper collision check
      assert.throws(
        () => reserveBackupFilePath(existingBackup),
        /Refused to overwrite existing backup file/i
      );
      assert.equal(fs.readFileSync(existingBackup, 'utf8'), sentinel, 'Existing backup file must remain untouched after collision');

      // Fresh path reservation succeeds and then second reservation collides
      reserveBackupFilePath(freshBackup);
      assert.ok(fs.existsSync(freshBackup));
      assert.throws(
        () => reserveBackupFilePath(freshBackup),
        /Refused to overwrite existing backup file/i
      );

      // Real subprocess check: --backup-dev-out pointing to an existing file fails closed before any DB access
      const res = spawnSync(process.execPath, [VERIFY_MIGRATION_CLI, '--backup-dev-out', existingBackup], {
        cwd: ROOT_DIR,
        env: {
          ...process.env,
          DATABASE_MIGRATION_URL: 'postgres://dummy:dummy@127.0.0.1:1/aethelgard_dev',
          DATABASE_TEST_MIGRATION_URL: 'postgres://dummy:dummy@127.0.0.1:1/aethelgard_test',
          AETHELGARD_PG_ADMIN_URL: 'postgres://dummy:dummy@127.0.0.1:1/postgres'
        },
        encoding: 'utf8',
        windowsHide: true
      });
      assert.notEqual(res.status, 0, '--backup-dev-out collision must exit non-zero');
      assert.match(res.stderr || '', /Refused to overwrite existing backup file/i);
      assert.equal(fs.readFileSync(existingBackup, 'utf8'), sentinel, 'CLI collision must preserve existing backup file byte-for-byte');
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_e) {}
    }
  });

  return { passed: results.length, total: results.length, checks: results };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isCli) {
  runMigrationGuardrailSuite()
    .then((res) => {
      for (const name of res.checks) {
        console.log(`[PASS] ${name}`);
      }
      console.log(`Result: ${res.passed}/${res.total} passed.`);
    })
    .catch((err) => {
      console.error('[FAIL] migrationGuardrails:', err && err.stack ? err.stack : err);
      process.exit(1);
    });
}
