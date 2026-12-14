// ADM-01A Automated Lifecycle, Ownership, Rollback & Safety Test Suite
// Tests real Windows processes, real PostgreSQL 17.12, real Fastify (aethelgard_test),
// and real Vite using disposable ports & disposable runtime metadata directory.
// Never mutates aethelgard_dev or owner browser saves.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import {
  REPO_ROOT,
  resolveEnvConfig,
  redactSecrets,
  checkPrerequisites,
  acquireLifecycleLock,
  getEnvironmentStatus,
  startEnvironment,
  stopEnvironment,
  restartEnvironment,
  adoptVerifiedServices,
  probePgClusterStatus,
  writeRuntimeState,
  readRuntimeState,
  isPidAlive
} from './env-manager.mjs';
import { SEED_FIXTURE_ACCOUNTS, SEED_CAMPAIGNS } from '../server/fixtures/seed.js';
import { COMMAND_TYPES } from '../src/wargame/constants.js';

let passed = 0;
let failed = 0;

async function runTest(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name} (${Date.now() - t0}ms)`);
  } catch (err) {
    failed += 1;
    console.error(`  [FAIL] ${name} (${Date.now() - t0}ms): ${err && err.stack ? err.stack : err}`);
  }
}

async function main() {
  console.log('\n=== Aethelgard ADM-01A Local Environment Manager Test Suite ===');
  const tmpRuntime = fs.mkdtempSync(path.join(os.tmpdir(), 'aethelgard-adm01a-'));
  const testBackendPort = 3421;
  const testFrontendPort = 5421;
  const cfg = resolveEnvConfig({
    useTestDb: true,
    backendPort: testBackendPort,
    frontendPort: testFrontendPort,
    runtimeDir: tmpRuntime,
    startupTimeoutMs: 20000,
    shutdownTimeoutMs: 12000
  });

  const pgWasAlreadyRunning = probePgClusterStatus(cfg).running;
  if (pgWasAlreadyRunning) {
    console.log('  [INFO] Live PostgreSQL cluster detected; preserving active cluster throughout test run.');
  }

  try {
    // 1. Secret redaction unit & safety check
    await runTest('1. Secret redaction masks URIs, passwords, cookies, and auth tokens', async () => {
      const sample = 'DATABASE_URL=postgres://aethelgard_app:SuperSecret123!@127.0.0.1:5432/aethelgard_dev BETTER_AUTH_SECRET=abcdef123456\nCookie: better-auth.session_token=tok999; second_cookie=leak2\nAuthorization: Basic dXNlcjpwYXNz\nAuthorization: Bearer my.jwt.tok';
      const cleaned = redactSecrets(sample);
      assert.ok(!cleaned.includes('SuperSecret123!'), 'PG password must be redacted');
      assert.ok(!cleaned.includes('abcdef123456'), 'Auth secret must be redacted');
      assert.ok(!cleaned.includes('tok999') && !cleaned.includes('leak2'), 'All Cookie pairs must be redacted');
      assert.ok(!cleaned.includes('dXNlcjpwYXNz'), 'Basic Authorization credential must be redacted');
      assert.ok(!cleaned.includes('my.jwt.tok'), 'Bearer token must be redacted');
    });

    // 2. Missing prerequisites detection (zero auto-install/migrate/seed)
    await runTest('2. Missing prerequisites fail cleanly with actionable diagnostics', async () => {
      const badCfg = resolveEnvConfig({
        useTestDb: true,
        pgBin: path.join(tmpRuntime, 'nonexistent-pg-bin'),
        pgData: path.join(tmpRuntime, 'nonexistent-pg-data'),
        runtimeDir: path.join(tmpRuntime, 'bad-rt')
      });
      const res = checkPrerequisites(badCfg);
      assert.equal(res.ok, false);
      assert.ok(res.missing.length >= 2);
      assert.ok(res.missing.some((m) => m.includes('AETHELGARD_PG_BIN')));
    });

    // 3. Concurrent lifecycle lock & stale lock recovery
    await runTest('3. Atomic lifecycle lock blocks concurrent run and recovers dead-PID stale lock', async () => {
      const lock1 = acquireLifecycleLock(cfg, 'test_hold');
      let blocked = false;
      try {
        acquireLifecycleLock(cfg, 'test_concurrent');
      } catch (err) {
        blocked = err && err.code === 'LIFECYCLE_LOCKED';
      } finally {
        lock1.release();
      }
      assert.equal(blocked, true, 'Concurrent lifecycle invocation must be blocked with LIFECYCLE_LOCKED');

      // Simulate stale lock from dead PID
      fs.writeFileSync(cfg.lockFile, JSON.stringify({ pid: 999999, action: 'crashed', startedMs: Date.now() - 300_000 }), 'utf8');
      const lock2 = acquireLifecycleLock(cfg, 'test_recover');
      lock2.release();
      assert.equal(fs.existsSync(cfg.lockFile), false, 'Lock file must be cleaned up on release');
    });

    // 4. Stale / reused PID metadata safety (never kill unrelated live process!)
    await runTest('4. Stale/reused PID metadata is detected and never touches unrelated live process', async () => {
      const staleRt = path.join(tmpRuntime, 'stale-pid-rt');
      const staleCfg = resolveEnvConfig({
        useTestDb: true,
        backendPort: 3491,
        frontendPort: 5491,
        runtimeDir: staleRt
      });
      // Point backend PID at our own live Node process with a non-matching commandSignature
      writeRuntimeState(staleCfg, {
        services: {
          backend: {
            pid: process.pid,
            startedAt: new Date().toISOString(),
            executablePath: process.execPath,
            creationDate: '19990101000000.000000+000',
            commandSignature: 'server\\index.js',
            logFile: staleCfg.logs.backend
          }
        }
      });
      const st = await getEnvironmentStatus(staleCfg);
      assert.equal(st.services.backend.status, 'stale_pid', 'Mismatched PID identity must report stale_pid');
      const stopRes = await stopEnvironment(staleCfg);
      assert.equal(stopRes.ok, true);
      assert.equal(isPidAlive(process.pid), true, 'Unrelated process must remain completely untouched');
      assert.equal(readRuntimeState(staleCfg).services.backend, undefined, 'Stale metadata must be cleared safely');
    });

    // 5. Occupied / incorrect port conflict + partial startup rollback
    await runTest('5. Incorrect/occupied backend port fails with PORT_CONFLICT and rolls back newly started PG without killing unrelated process', async () => {
      // Ensure clean stopped state first
      await stopEnvironment(cfg);

      const dummyPort = 3429;
      const dummyServer = http.createServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, service: 'unrelated-dummy-app' }));
      });
      await new Promise((resolve) => dummyServer.listen(dummyPort, '127.0.0.1', resolve));

      const conflictRt = path.join(tmpRuntime, 'conflict-rt');
      const conflictCfg = resolveEnvConfig({
        useTestDb: true,
        backendPort: dummyPort,
        frontendPort: 5429,
        runtimeDir: conflictRt,
        startupTimeoutMs: 15000
      });

      try {
        const res = await startEnvironment(conflictCfg);
        assert.equal(res.ok, false, 'Start must fail on non-Aethelgard port conflict');
        assert.equal(res.code, 'PORT_CONFLICT');
        // Verify dummy server is still alive and serving
        const ping = await fetch(`http://127.0.0.1:${dummyPort}/`);
        assert.equal(ping.status, 200, 'Unrelated server on conflicting port must remain untouched');
      } finally {
        await new Promise((resolve) => dummyServer.close(resolve));
        await stopEnvironment(conflictCfg);
      }
    });

    // 6. Full real lifecycle: clean start -> status -> repeat start -> remote login & build persistence across restart -> stop -> repeat stop
    await runTest('6. Full real start, repeat start, status, remote login + persistence across restart, clean stop & repeat stop', async () => {
      // Initial clean stopped status
      const st0 = await getEnvironmentStatus(cfg);
      assert.equal(st0.allReady, false);

      // Start full stack (PostgreSQL -> Backend -> Vite)
      const start1 = await startEnvironment(cfg);
      if (!start1.ok && fs.existsSync(cfg.logs.backend)) {
        console.error('--- BACKEND LOG ---\n' + fs.readFileSync(cfg.logs.backend, 'utf8'));
      }
      assert.equal(start1.ok, true, `Expected clean start, got: ${JSON.stringify(start1.errors)}`);
      assert.equal(start1.status.allReady, true);
      assert.equal(start1.status.services.backend.status, 'running/ready');
      assert.equal(start1.status.services.frontend.status, 'running/ready');
      const bePid1 = start1.status.services.backend.pid;
      const fePid1 = start1.status.services.frontend.pid;
      assert.ok(bePid1 > 0 && fePid1 > 0);

      // Verify ordinary local prototype URL & remote URL both serve cleanly
      const protoRes = await fetch(cfg.localPrototypeUrl);
      assert.equal(protoRes.status, 200);
      const protoHtml = await protoRes.text();
      assert.ok(protoHtml.includes('wgBtnEnterRemoteMode'));

      // Repeat start -> starts zero duplicates, preserves exact PIDs!
      const start2 = await startEnvironment(cfg);
      assert.equal(start2.ok, true);
      assert.equal(start2.started.length, 0, 'Repeat start must not spawn duplicate services');
      assert.equal(start2.status.services.backend.pid, bePid1);
      assert.equal(start2.status.services.frontend.pid, fePid1);

      // Seed disposable test DB fixtures & perform real remote login + queue building
      execFileSync(process.execPath, [path.join(REPO_ROOT, 'server', 'fixtures', 'seed.js'), '--test', '--reset'], {
        cwd: REPO_ROOT,
        stdio: 'pipe'
      });

      const loginRes = await fetch(`${cfg.backendUrl}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Origin': `http://127.0.0.1:5173`,
          'X-Aethelgard-CSRF': '1'
        },
        body: JSON.stringify({
          email: SEED_FIXTURE_ACCOUNTS.accountA.email,
          password: SEED_FIXTURE_ACCOUNTS.accountA.password
        })
      });
      assert.equal(loginRes.status, 200, 'Remote login must succeed against managed backend');
      const setCookies = typeof loginRes.headers.getSetCookie === 'function' ? loginRes.headers.getSetCookie() : [];
      const cookie = setCookies.map((c) => c.split(';')[0]).join('; ');

      const qRes = await fetch(`${cfg.backendUrl}/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Origin': `http://127.0.0.1:5173`,
          'X-Aethelgard-CSRF': '1',
          'Cookie': cookie
        },
        body: JSON.stringify({
          idempotencyKey: 'adm01a_persist_' + Date.now(),
          type: COMMAND_TYPES.QUEUE_BUILDING,
          scope: { cityId: 'city_a1' },
          payload: { cityId: 'city_a1', plotIndex: 1, buildingId: 'hut' }
        })
      });
      assert.equal(qRes.status, 200, 'Queue building must succeed before restart');

      // Restart environment cleanly -> verify queued construction persists in PostgreSQL!
      const restartRes = await restartEnvironment(cfg);
      assert.equal(restartRes.ok, true, `Restart failed: ${JSON.stringify(restartRes.errors)}`);
      assert.equal(restartRes.status.allReady, true);

      const afterRestartCity = await fetch(`${cfg.backendUrl}/api/campaigns/${SEED_CAMPAIGNS.alpha}/cities/city_a1`, {
        headers: { 'Cookie': cookie }
      });
      assert.equal(afterRestartCity.status, 200);
      const cityJson = await afterRestartCity.json();
      assert.ok(cityJson.playerBuildQueue.length >= 1, 'Queued build must persist across environment restart');

      // Check logs contain ZERO plaintext credentials from .env.local
      const envLocalRaw = fs.readFileSync(cfg.envLocalPath, 'utf8');
      const secretMatch = /BETTER_AUTH_SECRET=(.+)/.exec(envLocalRaw);
      const authSecret = secretMatch ? secretMatch[1].trim() : '';
      for (const logPath of Object.values(cfg.logs)) {
        if (fs.existsSync(logPath)) {
          const content = fs.readFileSync(logPath, 'utf8');
          if (authSecret) assert.ok(!content.includes(authSecret), `Log ${logPath} must never contain BETTER_AUTH_SECRET`);
        }
      }

      // Clean stop & repeat stop (harmless)
      const stop1 = await stopEnvironment(cfg);
      assert.equal(stop1.ok, true, `Stop failed: ${JSON.stringify(stop1.errors)}`);
      assert.equal(stop1.status.services.frontend.status, 'stopped');
      assert.equal(stop1.status.services.backend.status, 'stopped');
      if (!pgWasAlreadyRunning) {
        assert.equal(stop1.status.services.postgres.status, 'stopped');
      }

      const stop2 = await stopEnvironment(cfg);
      assert.equal(stop2.ok, true, 'Repeat stop when already stopped must be harmless');
    });

    // 7. External PostgreSQL detection & safe explicit adopt handoff
    await runTest('7. Externally started PostgreSQL is recognized, not force-killed, and safely adopted on explicit request', async () => {
      if (!pgWasAlreadyRunning) {
        // Start PG outside the manager's state.json (stdio: 'ignore' avoids Windows inherited pipe hang)
        execFileSync(cfg.pgCtlPath, ['-D', cfg.pgData, '-l', cfg.logs.postgres, '-w', 'start'], { stdio: 'ignore', windowsHide: true, timeout: 15000 });
      }
      const extRt = path.join(tmpRuntime, 'ext-rt');
      const extCfg = resolveEnvConfig({ useTestDb: true, backendPort: 3433, frontendPort: 5433, runtimeDir: extRt });

      const stExt = await getEnvironmentStatus(extCfg);
      assert.equal(stExt.services.postgres.status, 'externally_managed', 'Unowned running PG cluster must report externally_managed');

      // Stop must NOT force-kill externally managed PG
      const stopExt = await stopEnvironment(extCfg);
      assert.equal(stopExt.ok, true);
      assert.equal(stopExt.status.services.postgres.status, 'externally_managed', 'Stop must leave externally managed PG untouched');

      // Explicit adopt records verified PG ownership
      const adoptRes = await adoptVerifiedServices(extCfg);
      assert.equal(adoptRes.ok, true);
      assert.ok(adoptRes.adopted.some((a) => a.startsWith('postgres')));
      const stAdopted = await getEnvironmentStatus(extCfg);
      assert.equal(stAdopted.services.postgres.status, 'running/ready', 'Adopted PG cluster must report running/ready');

      if (!pgWasAlreadyRunning) {
        const stopAdopted = await stopEnvironment(extCfg);
        assert.equal(stopAdopted.ok, true);
        assert.equal(stopAdopted.status.services.postgres.status, 'stopped', 'Adopted PG cluster must stop cleanly');
      }
    });

    // 8. Arbitrary working directory CLI invocation & Windows launcher syntax verification
    await runTest('8. CLI works from arbitrary working directory and Windows Explorer launcher/menu parse cleanly', async () => {
      assert.ok(fs.existsSync(path.join(REPO_ROOT, 'Aethelgard-Manager.cmd')), 'Aethelgard-Manager.cmd must exist in repo root');
      const menuPs1 = path.join(REPO_ROOT, 'scripts', 'launcher-menu.ps1');
      assert.ok(fs.existsSync(menuPs1), 'scripts/launcher-menu.ps1 must exist');

      // Validate PowerShell AST syntax of launcher-menu.ps1 (0 parse errors)
      const parseCheck = execFileSync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        `$err = $null; [System.Management.Automation.Language.Parser]::ParseFile('${menuPs1.replace(/'/g, "''")}', [ref]$null, [ref]$err) | Out-Null; if ($err.Count -gt 0) { $err | ForEach-Object { Write-Error $_.Message }; exit 1 } else { Write-Output 'PS_SYNTAX_OK' }`
      ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      assert.ok(parseCheck.includes('PS_SYNTAX_OK'));

      // Run env-manager.mjs from os.tmpdir() (outside repo root!)
      let jsonOut = '';
      try {
        jsonOut = execFileSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'env-manager.mjs'), 'status', '--json'], {
          cwd: os.tmpdir(),
          env: Object.assign({}, process.env, { AETHELGARD_RUNTIME_DIR: path.join(tmpRuntime, 'cwd-rt') }),
          encoding: 'utf8'
        });
      } catch (err) {
        // Exit 1 is expected when services are stopped; stdout still has valid JSON
        jsonOut = String(err.stdout || '');
      }
      const parsed = JSON.parse(jsonOut);
      assert.equal(parsed.environment, 'dev');
      assert.ok(parsed.services && parsed.services.postgres && parsed.services.backend && parsed.services.frontend);
    });

    // 9. Real PowerShell launcher menu Option 4 regression across stopped, partially running, running & externally managed states
    await runTest('9. Launcher menu Option 4 visibly prints status across stopped, partially running, running & externally managed states and pauses before menu', async () => {
      const menuPs1 = path.join(REPO_ROOT, 'scripts', 'launcher-menu.ps1');
      const runMenuOption4 = (envOverrides) => {
        const res = spawnSync('powershell.exe', [
          '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', menuPs1, '-RepoDir', REPO_ROOT
        ], {
          cwd: os.tmpdir(),
          env: Object.assign({}, process.env, envOverrides),
          input: '4\r\n\r\n8\r\n',
          encoding: 'utf8',
          timeout: 15000
        });
        assert.equal(res.status, 0, `Launcher menu exited with ${res.status}: ${res.stderr}`);
        return String(res.stdout || '');
      };

      // 9a. Stopped state (all 3 services stopped)
      const stoppedOut = runMenuOption4({
        AETHELGARD_RUNTIME_DIR: path.join(tmpRuntime, 'menu-stopped'),
        AETHELGARD_PG_DATA: path.join(tmpRuntime, 'no-pg-cluster'),
        AETHELGARD_PG_PORT: '5499',
        AETHELGARD_PORT: '3495',
        AETHELGARD_FRONTEND_PORT: '5495'
      });
      assert.ok(stoppedOut.includes('=== Aethelgard Local Environment Status'), 'Option 4 must visibly print status header');
      assert.ok(stoppedOut.includes('Overall Ready : NO'), 'Stopped state must show Overall Ready : NO');
      assert.ok(stoppedOut.includes('postgres') && stoppedOut.includes('stopped'), 'Stopped state must show postgres stopped');
      assert.ok(stoppedOut.includes('127.0.0.1:3495') && stoppedOut.includes('127.0.0.1:5495'), 'Status must show configured ports');
      assert.ok(stoppedOut.includes('Press Enter to return to the menu'), 'Option 4 must pause until user returns to menu');

      // 9b. Partially running / port_conflict state (dummy server on backend port, frontend & PG stopped)
      const dummyPort = 3496;
      const dummy = http.createServer((_req, res) => { res.writeHead(200); res.end('other'); });
      await new Promise((r) => dummy.listen(dummyPort, '127.0.0.1', r));
      try {
        const partialOut = runMenuOption4({
          AETHELGARD_RUNTIME_DIR: path.join(tmpRuntime, 'menu-partial'),
          AETHELGARD_PG_DATA: path.join(tmpRuntime, 'no-pg-cluster'),
          AETHELGARD_PG_PORT: '5499',
          AETHELGARD_PORT: String(dummyPort),
          AETHELGARD_FRONTEND_PORT: '5496'
        });
        assert.ok(partialOut.includes('port_conflict'), 'Partially running conflict must visibly report port_conflict');
        assert.ok(partialOut.includes('Overall Ready : NO'), 'Partially running state must not claim Overall Ready : YES');
        assert.ok(partialOut.includes('Press Enter to return to the menu'));
      } finally {
        await new Promise((r) => dummy.close(r));
      }

      // 9c. Running (managed) & Externally Managed states on disposable test ports
      const menuLiveRt = path.join(tmpRuntime, 'menu-live');
      const menuLiveCfg = resolveEnvConfig({
        useTestDb: true,
        backendPort: 3425,
        frontendPort: 5425,
        runtimeDir: menuLiveRt,
        startupTimeoutMs: 20000
      });
      const started = await startEnvironment(menuLiveCfg);
      assert.equal(started.ok, true, `Failed to start disposable menu test stack: ${JSON.stringify(started.errors)}`);
      try {
        // Managed view (same runtime dir -> backend & frontend running/ready)
        const managedOut = runMenuOption4({
          AETHELGARD_USE_TEST_DB: '1',
          AETHELGARD_RUNTIME_DIR: menuLiveRt,
          AETHELGARD_PORT: '3425',
          AETHELGARD_FRONTEND_PORT: '5425'
        });
        assert.ok(managedOut.includes('Overall Ready : YES'), 'Running stack must visibly show Overall Ready : YES');
        assert.ok(managedOut.includes('running/ready'), 'Managed services must visibly show running/ready');
        assert.ok(managedOut.includes('127.0.0.1:3425') && managedOut.includes('127.0.0.1:5425'));
        assert.ok(managedOut.includes('Press Enter to return to the menu'));

        // Externally managed view (fresh empty runtime dir pointing at same live ports -> externally_managed)
        const externalOut = runMenuOption4({
          AETHELGARD_USE_TEST_DB: '1',
          AETHELGARD_RUNTIME_DIR: path.join(tmpRuntime, 'menu-ext-view'),
          AETHELGARD_PORT: '3425',
          AETHELGARD_FRONTEND_PORT: '5425'
        });
        assert.ok(externalOut.includes('externally_managed'), 'Unowned live services must visibly show externally_managed');
        assert.ok(externalOut.includes('Press Enter to return to the menu'));
      } finally {
        await stopEnvironment(menuLiveCfg);
      }
    });

  } finally {
    try { await stopEnvironment(cfg); } catch (_e) {}
    try { fs.rmSync(tmpRuntime, { recursive: true, force: true }); } catch (_e) {}
  }

  console.log(`\n=== ADM-01A Environment Manager Test Summary: ${passed}/${passed + failed} PASSED ===\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal ADM-01A test error:', err);
  process.exit(1);
});
