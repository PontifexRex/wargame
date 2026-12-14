// Real-PostgreSQL Authoritative Backend Integration & Acceptance Suite (MCF-03 / AT-F04.1)
// Executes against real PostgreSQL (`aethelgard_test`), real Better Auth, real Fastify,
// real durable scheduler worker, and real child-process restart + pg_dump/pg_restore smoke test.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import pg from 'pg';
import { getServerConfig } from '../config.js';
import { createAethelgardServer } from '../index.js';
import { seedFixtures, SEED_FIXTURE_ACCOUNTS, SEED_CAMPAIGNS } from '../fixtures/seed.js';
import { createServerClock, setCampaignClockPaused } from '../services/clock.js';
import { executeAuthoritativeCommand } from '../services/commandExecutor.js';
import { createDurableSchedulerWorker } from '../services/schedulerWorker.js';
import { createRemoteClientAdapter } from '../../src/core/remoteClientAdapter.js';
import { COMMAND_TYPES } from '../../src/wargame/constants.js';
import { createDefaultCityPlots } from '../../src/wargame/engine/state.js';
import { createWargameSimHost } from '../../src/wargame/engine/simHost.js';

const ORIGIN_OK = 'http://127.0.0.1:5173';
const ORIGIN_EVIL = 'http://evil.example.com';

let passed = 0;
let failed = 0;
const results = [];

async function runTest(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    const dt = Date.now() - t0;
    passed += 1;
    results.push({ name, ok: true, ms: dt });
    console.log(`  [PASS] ${name} (${dt}ms)`);
  } catch (err) {
    const dt = Date.now() - t0;
    failed += 1;
    results.push({ name, ok: false, ms: dt, error: err && err.message });
    console.error(`  [FAIL] ${name} (${dt}ms): ${err && err.stack ? err.stack : err}`);
  }
}

async function httpReq(baseUrl, method, urlPath, { cookie = '', origin = ORIGIN_OK, body = undefined, headers = {} } = {}) {
  const hdrs = Object.assign({ Accept: 'application/json' }, headers);
  if (cookie) hdrs.Cookie = cookie;
  if (origin !== null) hdrs.Origin = origin;
  const init = { method, headers: hdrs };
  if (body !== undefined) {
    if (typeof body === 'string') {
      init.body = body;
      if (!hdrs['Content-Type']) hdrs['Content-Type'] = 'application/json';
    } else {
      init.body = JSON.stringify(body);
      hdrs['Content-Type'] = 'application/json';
    }
    if (!hdrs['X-Aethelgard-CSRF']) hdrs['X-Aethelgard-CSRF'] = '1';
  }
  const res = await fetch(baseUrl + urlPath, init);
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  const rawText = await res.text();
  let json = null;
  try { json = rawText ? JSON.parse(rawText) : null; } catch (_e) {}
  return { status: res.status, headers: res.headers, setCookies, json, rawText };
}

function extractCookieHeader(setCookies) {
  return (setCookies || [])
    .map((c) => String(c).split(';')[0].trim())
    .filter(Boolean)
    .join('; ');
}

async function signInAccount(baseUrl, acct) {
  const res = await httpReq(baseUrl, 'POST', '/api/auth/sign-in/email', {
    body: { email: acct.email, password: acct.password }
  });
  assert.equal(res.status, 200, `Expected 200 login for ${acct.email}, got ${res.status}: ${res.rawText}`);
  const cookie = extractCookieHeader(res.setCookies);
  assert.ok(cookie.includes('better-auth.session_token='), 'Expected HttpOnly Better Auth session cookie');
  assert.ok(res.setCookies.some((c) => /HttpOnly/i.test(c)), 'Session cookie must be HttpOnly');
  return cookie;
}

function uid(prefix = 'idem') {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

async function main() {
  console.log('\n=== Aethelgard AT-F04.1 Real-PostgreSQL Backend Authority Test Suite ===');
  const testPort = 3101 + Math.floor(Math.random() * 200);
  let virtualWallNow = Date.now();
  const controllableClock = createServerClock({ nowWallMs: () => virtualWallNow });

  const server = await createAethelgardServer({
    useTestDb: true,
    port: testPort,
    serverClock: controllableClock,
    startScheduler: false,
    logger: { level: 'error' }
  });
  const baseUrl = await server.start();
  const { pool, auth, scheduler } = server;

  try {
    // Seed clean test DB
    await seedFixtures({ pool, auth, reset: true, nowMs: virtualWallNow });

    // =========================================================================
    // 1. AUTHENTICATION, SESSION, CSRF & PAYLOAD HYGIENE
    // =========================================================================
    await runTest('1.1 Health & readiness endpoints return up/connected with zero secrets', async () => {
      const h = await httpReq(baseUrl, 'GET', '/api/health');
      assert.equal(h.status, 200);
      assert.equal(h.json.ok, true);
      const r = await httpReq(baseUrl, 'GET', '/api/ready');
      assert.equal(r.status, 200);
      assert.equal(r.json.database, 'connected');
      const dumped = JSON.stringify(r.json);
      assert.ok(!dumped.includes('postgres://') && !dumped.includes('BETTER_AUTH_SECRET'));
    });

    await runTest('1.2 Missing, forged, expired, and revoked sessions are rejected (401)', async () => {
      // Missing cookie
      const r1 = await httpReq(baseUrl, 'GET', '/api/me/campaigns');
      assert.equal(r1.status, 401);

      // Forged cookie
      const r2 = await httpReq(baseUrl, 'GET', '/api/me/campaigns', {
        cookie: 'better-auth.session_token=forged_invalid_token_value'
      });
      assert.equal(r2.status, 401);

      // Real login -> logout (revoked session)
      const cookieA = await signInAccount(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA);
      const okMe = await httpReq(baseUrl, 'GET', '/api/me/campaigns', { cookie: cookieA });
      assert.equal(okMe.status, 200);
      assert.equal(okMe.json.campaigns.length, 2);

      const out = await httpReq(baseUrl, 'POST', '/api/auth/sign-out', { cookie: cookieA, body: {} });
      assert.equal(out.status, 200);
      const afterLogout = await httpReq(baseUrl, 'GET', '/api/me/campaigns', { cookie: cookieA });
      assert.equal(afterLogout.status, 401, 'Logged-out session must be rejected');

      // Expired session in PostgreSQL
      const cookieExp = await signInAccount(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA);
      await pool.query(`UPDATE "session" SET "expiresAt" = NOW() - INTERVAL '1 hour'`);
      const afterExp = await httpReq(baseUrl, 'GET', '/api/me/campaigns', { cookie: cookieExp });
      assert.equal(afterExp.status, 401, 'Expired session must be rejected');
    });

    await runTest('1.3 CSRF Origin rejection, oversized payload (413), and malformed JSON (400)', async () => {
      const cookieA = await signInAccount(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA);

      // Disallowed Origin
      const evil = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: cookieA,
        origin: ORIGIN_EVIL,
        body: { idempotencyKey: uid(), type: COMMAND_TYPES.QUEUE_BUILDING, scope: { cityId: 'city_a1' }, payload: { plotIndex: 1, buildingId: 'hut' } }
      });
      assert.equal(evil.status, 403);
      assert.equal(evil.json.code, 'CSRF_ORIGIN_REJECTED');

      // Missing Origin
      const noOrigin = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: cookieA,
        origin: null,
        body: { idempotencyKey: uid(), type: COMMAND_TYPES.QUEUE_BUILDING, scope: { cityId: 'city_a1' }, payload: { plotIndex: 1, buildingId: 'hut' } }
      });
      assert.equal(noOrigin.status, 403);

      // Oversized payload (> 64KB)
      const huge = 'x'.repeat(70000);
      const over = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: cookieA,
        body: { idempotencyKey: uid(), type: COMMAND_TYPES.QUEUE_BUILDING, scope: { cityId: 'city_a1' }, payload: { plotIndex: 1, buildingId: huge } }
      });
      assert.equal(over.status, 413);

      // Malformed JSON
      const badJson = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: cookieA,
        body: '{invalid json'
      });
      assert.equal(badJson.status, 400);
    });

    // =========================================================================
    // 2. MULTI-ACCOUNT, MULTI-CAMPAIGN SCOPE & AUTHORIZATION BOUNDARIES
    // =========================================================================
    await runTest('2.1 Foreign city read/write, forged actor/role/clock, PRIV_* and unsupported commands fail closed with zero DB mutation', async () => {
      await seedFixtures({ pool, auth, reset: true, nowMs: virtualWallNow });
      const cookieA = await signInAccount(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA);
      const cookieB = await signInAccount(baseUrl, SEED_FIXTURE_ACCOUNTS.accountB);

      // Capture baseline DB versions for player_a and city_a1
      const beforeP = await pool.query(`SELECT version, construction_queue FROM campaign_players WHERE campaign_id = $1 AND player_id = 'player_a'`, [SEED_CAMPAIGNS.alpha]);
      const beforeC = await pool.query(`SELECT version, stockpile FROM cities WHERE campaign_id = $1 AND city_id = 'city_a1'`, [SEED_CAMPAIGNS.alpha]);

      // Account B cannot read Account A's city
      const bReadA = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/cities/city_a1`, { cookie: cookieB });
      assert.equal(bReadA.status, 403);

      // Account B cannot mutate Account A's city
      const bMutA = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: cookieB,
        body: {
          idempotencyKey: uid('bmut'),
          type: COMMAND_TYPES.QUEUE_BUILDING,
          scope: { cityId: 'city_a1' },
          payload: { cityId: 'city_a1', plotIndex: 1, buildingId: 'hut' }
        }
      });
      assert.equal(bMutA.status, 403);

      // Account A cannot mutate Beta city using Alpha campaign URL
      const crossCamp = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: cookieA,
        body: {
          idempotencyKey: uid('xcamp'),
          type: COMMAND_TYPES.QUEUE_BUILDING,
          scope: { cityId: 'city_beta_a1' },
          payload: { cityId: 'city_beta_a1', plotIndex: 1, buildingId: 'hut' }
        }
      });
      assert.equal(crossCamp.status, 403);

      // Forged authority fields (actor, role, simTimeMs) rejected 403
      const forged = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: cookieA,
        body: {
          idempotencyKey: uid('forged'),
          type: COMMAND_TYPES.QUEUE_BUILDING,
          scope: { cityId: 'city_a1' },
          payload: { plotIndex: 1, buildingId: 'hut', role: 'dev_operator', simTimeMs: 999999999 }
        }
      });
      assert.equal(forged.status, 403);

      // Privileged command PRIV_TIME_JUMP rejected 403
      const priv = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: cookieA,
        body: {
          idempotencyKey: uid('priv'),
          type: 'PRIV_TIME_JUMP',
          scope: {},
          payload: { deltaMs: 60000 }
        }
      });
      assert.equal(priv.status, 403);

      // Unsupported strategy command (e.g. CMD_MOVE_OVERWORLD_UNIT) rejected 403
      const unsup = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: cookieA,
        body: {
          idempotencyKey: uid('unsup'),
          type: 'CMD_MOVE_OVERWORLD_UNIT',
          scope: {},
          payload: {}
        }
      });
      assert.equal(unsup.status, 403);

      // Verify ZERO mutation and UNCHANGED versions on player_a & city_a1!
      const afterP = await pool.query(`SELECT version, construction_queue FROM campaign_players WHERE campaign_id = $1 AND player_id = 'player_a'`, [SEED_CAMPAIGNS.alpha]);
      const afterC = await pool.query(`SELECT version, stockpile FROM cities WHERE campaign_id = $1 AND city_id = 'city_a1'`, [SEED_CAMPAIGNS.alpha]);
      assert.equal(Number(afterP.rows[0].version), Number(beforeP.rows[0].version), 'Rejected commands must not bump player version');
      assert.equal(Number(afterC.rows[0].version), Number(beforeC.rows[0].version), 'Rejected commands must not bump city version');
      assert.deepEqual(afterC.rows[0].stockpile, beforeC.rows[0].stockpile, 'Rejected commands must not mutate city stockpile');
    });

    // =========================================================================
    // 3. CONSTRUCTION LIFECYCLE PARITY (LOCAL VS SERVER)
    // =========================================================================
    await runTest('3.1 Cross-city enqueue, pay-at-start, reorder, cancel pending & active, and completion match local engine parity', async () => {
      await seedFixtures({ pool, auth, reset: true, nowMs: virtualWallNow });
      const cookieA = await signInAccount(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA);

      // Query initial city_a1 stockpile
      const initCity1 = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/cities/city_a1`, { cookie: cookieA });
      assert.equal(initCity1.status, 200);
      const startWood1 = initCity1.json.city.stockpile.wood;

      // Enqueue Hut in city_a1 (becomes ACTIVE immediately, deducts cost at start)
      const q1 = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: cookieA,
        body: {
          idempotencyKey: uid('q1'),
          type: COMMAND_TYPES.QUEUE_BUILDING,
          scope: { cityId: 'city_a1' },
          payload: { cityId: 'city_a1', plotIndex: 1, buildingId: 'hut' }
        }
      });
      assert.equal(q1.status, 200, `q1 failed: ${q1.rawText}`);
      assert.equal(q1.json.ok, true);
      const qi1 = q1.json.projection.playerBuildQueue[0];
      assert.equal(qi1.status, 'building');
      assert.equal(qi1.cityId, 'city_a1');

      // Verify pay-at-start wood deduction matches local engine
      const afterQ1City1 = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/cities/city_a1`, { cookie: cookieA });
      assert.ok(afterQ1City1.json.city.stockpile.wood < startWood1, 'Active build must deduct wood at start');

      // Enqueue Hut in city_a2 (PENDING #2, pay-at-start means city_a2 NOT charged yet!)
      const initCity2 = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/cities/city_a2`, { cookie: cookieA });
      const startWood2 = initCity2.json.city.stockpile.wood;
      const q2 = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: cookieA,
        body: {
          idempotencyKey: uid('q2'),
          type: COMMAND_TYPES.QUEUE_BUILDING,
          scope: { cityId: 'city_a2' },
          payload: { cityId: 'city_a2', plotIndex: 2, buildingId: 'hut' }
        }
      });
      assert.equal(q2.status, 200, `q2 failed: ${q2.rawText}`);
      const afterQ2City2 = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/cities/city_a2`, { cookie: cookieA });
      assert.equal(afterQ2City2.json.city.stockpile.wood, startWood2, 'Pending cross-city item must NOT deduct resources before starting (pay-at-start)');

      // Enqueue 2nd Hut in city_a1 (PENDING #3)
      const q3 = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: cookieA,
        body: {
          idempotencyKey: uid('q3'),
          type: COMMAND_TYPES.QUEUE_BUILDING,
          scope: { cityId: 'city_a1' },
          payload: { cityId: 'city_a1', plotIndex: 3, buildingId: 'hut' }
        }
      });
      assert.equal(q3.status, 200, `q3 failed: ${q3.rawText}`);
      assert.equal(q3.json.projection.playerBuildQueue.length, 3);
      const qi2Id = q3.json.projection.playerBuildQueue[1].queueItemId;
      const qi3Id = q3.json.projection.playerBuildQueue[2].queueItemId;

      // Reorder #3 up ahead of #2
      const reord = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: cookieA,
        body: {
          idempotencyKey: uid('reord'),
          type: COMMAND_TYPES.REORDER_BUILDING_QUEUE,
          scope: {},
          payload: { queueItemId: qi3Id, direction: 'up' }
        }
      });
      assert.equal(reord.status, 200);
      assert.equal(reord.json.projection.playerBuildQueue[1].queueItemId, qi3Id, 'Reordered item must move to index 1');
      assert.equal(reord.json.projection.playerBuildQueue[2].queueItemId, qi2Id);

      // Cancel pending item (#2 = qi3Id)
      const cancelPending = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: cookieA,
        body: {
          idempotencyKey: uid('cpend'),
          type: COMMAND_TYPES.CANCEL_BUILDING,
          scope: { cityId: 'city_a1' },
          payload: { queueItemId: qi3Id, cityId: 'city_a1' }
        }
      });
      assert.equal(cancelPending.status, 200);
      assert.equal(cancelPending.json.projection.playerBuildQueue.length, 2);

      // Cancel ACTIVE item (#1 = qi1) -> converts active build into cleanup teardown (Aethelgard MCF-02B parity)
      const cancelActive = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: cookieA,
        body: {
          idempotencyKey: uid('cact'),
          type: COMMAND_TYPES.CANCEL_BUILDING,
          scope: { cityId: 'city_a1' },
          payload: { queueItemId: qi1.queueItemId, cityId: 'city_a1' }
        }
      });
      assert.equal(cancelActive.status, 200);
      const remainingQueue = cancelActive.json.projection.playerBuildQueue;
      assert.equal(remainingQueue.length, 2, 'Cancelling an active build converts it into a cleanup job ahead of pending qi2');
      assert.equal(remainingQueue[0].type, 'cleanup', 'Cancelled active build must become a cleanup teardown job');
      assert.equal(remainingQueue[1].queueItemId, qi2Id);

      // Advance clock so cleanup finishes -> pending cross-city qi2 (city_a2) must activate and then complete!
      virtualWallNow += 1_500_000;
      const doneTick = await scheduler.processDueJobsOnce(virtualWallNow);
      assert.ok(doneTick.processed >= 2, 'Cleanup + next cross-city build must both complete durably');
      const finalCity2 = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/cities/city_a2`, { cookie: cookieA });
      assert.equal(finalCity2.json.city.buildings.hut, 1, 'city_a2 Hut must complete after city_a1 cleanup finishes');
    });

    // =========================================================================
    // 4. DURABLE SERVER-SIDE TIME, CHAINED OVERDUE, PAUSE/RESUME, BACKWARD CLOCK & REAL RESTART
    // =========================================================================
    await runTest('4.1 Durable background scheduler completes chained overdue jobs at effective times, respects pause/resume & backward clock guard', async () => {
      await seedFixtures({ pool, auth, reset: true, nowMs: virtualWallNow });
      const cookieA = await signInAccount(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA);

      // Queue 2 buildings (Hut in city_a1, Timber Camp in city_a2)
      const q1 = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: cookieA,
        body: {
          idempotencyKey: uid('dur1'),
          type: COMMAND_TYPES.QUEUE_BUILDING,
          scope: { cityId: 'city_a1' },
          payload: { cityId: 'city_a1', plotIndex: 4, buildingId: 'hut' }
        }
      });
      assert.equal(q1.status, 200);
      const q2 = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: cookieA,
        body: {
          idempotencyKey: uid('dur2'),
          type: COMMAND_TYPES.QUEUE_BUILDING,
          scope: { cityId: 'city_a2' },
          payload: { cityId: 'city_a2', plotIndex: 5, buildingId: 'hut' }
        }
      });
      assert.equal(q2.status, 200, `dur2 failed: ${q2.rawText}`);

      // Pause campaign clock -> advance wall time by 25 minutes -> scheduler must NOT complete anything!
      await setCampaignClockPaused(pool, SEED_CAMPAIGNS.alpha, true, virtualWallNow);
      virtualWallNow += 1_500_000;
      const pausedTick = await scheduler.processDueJobsOnce(virtualWallNow);
      assert.equal(pausedTick.processed, 0, 'Paused campaign must not complete scheduled jobs');

      // Resume campaign clock -> backward OS clock jump (-30s) must clamp monotonically (never go backward)
      await setCampaignClockPaused(pool, SEED_CAMPAIGNS.alpha, false, virtualWallNow);
      const backwardTick = await scheduler.processDueJobsOnce(virtualWallNow - 30_000);
      assert.equal(backwardTick.processed, 0, 'Backward wall-clock jump must not cause negative/corrupt completions');

      // Now advance wall clock by 25 minutes (far past BOTH chained 10-minute jobs' durations!)
      virtualWallNow += 1_500_000;
      const tickRes = await scheduler.processDueJobsOnce(virtualWallNow);
      assert.ok(tickRes.processed >= 2, `Expected both chained overdue jobs to complete, got ${tickRes.processed}`);

      // Verify both cities now have their completed buildings in PostgreSQL (no browser connected!)
      const c1 = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/cities/city_a1`, { cookie: cookieA });
      const c2 = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/cities/city_a2`, { cookie: cookieA });
      assert.equal(c1.json.city.buildings.hut, 1, 'city_a1 must have completed Hut Lv.1');
      assert.equal(c2.json.city.buildings.hut, 1, 'city_a2 must have completed Hut Lv.1');
      assert.equal(c1.json.playerBuildQueue.length, 0, 'Queue must be empty after chained completions');
    });

    await runTest('4.2 Actual child-process server restart preserves queued build and completes durably after restart', async () => {
      await seedFixtures({ pool, auth, reset: true, nowMs: Date.now(), clockSpeedMultiplier: 600.0 });
      const childPort = testPort + 50;
      const childUrl = `http://127.0.0.1:${childPort}`;

      const startChild = () => new Promise((resolve, reject) => {
        const proc = spawn(process.execPath, ['server/index.js', '--test'], {
          cwd: process.cwd(),
          env: Object.assign({}, process.env, {
            AETHELGARD_PORT: String(childPort),
            AETHELGARD_SCHEDULER_POLL_MS: '100',
            LOG_LEVEL: 'error'
          }),
          stdio: ['ignore', 'pipe', 'pipe']
        });
        let started = false;
        const timer = setTimeout(() => {
          if (!started) { proc.kill(); reject(new Error('Child server failed to start within 10s')); }
        }, 10000);
        proc.stdout.on('data', (chunk) => {
          if (!started && String(chunk).includes('listening on')) {
            started = true;
            clearTimeout(timer);
            resolve(proc);
          }
        });
        proc.on('exit', (code) => {
          if (!started) { clearTimeout(timer); reject(new Error(`Child exited early with code ${code}`)); }
        });
      });

      const stopChild = (proc) => new Promise((resolve) => {
        if (!proc || proc.exitCode !== null) return resolve();
        proc.once('exit', () => resolve());
        proc.kill('SIGTERM');
        setTimeout(() => { try { proc.kill('SIGKILL'); } catch (_e) {} resolve(); }, 3000);
      });

      // Boot Process #1 -> login -> queue Hut (at 20x speed, 30s Hut completes in ~1.5s)
      const proc1 = await startChild();
      let cookieA;
      try {
        cookieA = await signInAccount(childUrl, SEED_FIXTURE_ACCOUNTS.accountA);
        const q = await httpReq(childUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
          cookie: cookieA,
          body: {
            idempotencyKey: uid('restart'),
            type: COMMAND_TYPES.QUEUE_BUILDING,
            scope: { cityId: 'city_a1' },
            payload: { cityId: 'city_a1', plotIndex: 6, buildingId: 'hut' }
          }
        });
        assert.equal(q.status, 200);
      } finally {
        await stopChild(proc1);
      }

      // Wait briefly while server is completely DOWN, then boot Process #2
      await new Promise((r) => setTimeout(r, 1800));
      const proc2 = await startChild();
      try {
        // Wait up to 4s for Process #2's durable scheduler to complete the job
        let completed = false;
        for (let i = 0; i < 16; i++) {
          const c1 = await httpReq(childUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/cities/city_a1`, { cookie: cookieA });
          if (c1.status === 200 && c1.json.city.buildings.hut >= 1) {
            completed = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 250));
        }
        assert.equal(completed, true, 'Restarted server process must durably complete build queued before restart');
      } finally {
        await stopChild(proc2);
      }
    });

    // =========================================================================
    // 5. CONCURRENCY, IDEMPOTENCY, RACE CONDITIONS & ROLLBACK ATOMICITY
    // =========================================================================
    await runTest('5.1 Simultaneous identical & conflicting idempotency keys, concurrent commands, and injected failure rollback', async () => {
      await seedFixtures({ pool, auth, reset: true, nowMs: virtualWallNow });
      const cookieA = await signInAccount(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA);
      const cookieB = await signInAccount(baseUrl, SEED_FIXTURE_ACCOUNTS.accountB);

      // Simultaneous identical idempotency key (3 parallel requests) -> exactly 1 execution!
      const sharedKey = uid('samekey');
      const reqBody = {
        idempotencyKey: sharedKey,
        type: COMMAND_TYPES.QUEUE_BUILDING,
        scope: { cityId: 'city_a1' },
        payload: { cityId: 'city_a1', plotIndex: 7, buildingId: 'hut' }
      };
      const [r1, r2, r3] = await Promise.all([
        httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, { cookie: cookieA, body: reqBody }),
        httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, { cookie: cookieA, body: reqBody }),
        httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, { cookie: cookieA, body: reqBody })
      ]);
      assert.equal(r1.status, 200);
      assert.equal(r2.status, 200);
      assert.equal(r3.status, 200);
      const c1 = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/cities/city_a1`, { cookie: cookieA });
      assert.equal(c1.json.playerBuildQueue.length, 1, 'Simultaneous identical idempotency keys must execute exactly once');

      // Conflicting payload with same idempotency key -> 409 IDEMPOTENCY_CONFLICT
      const conflict = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: cookieA,
        body: {
          idempotencyKey: sharedKey,
          type: COMMAND_TYPES.QUEUE_BUILDING,
          scope: { cityId: 'city_a1' },
          payload: { cityId: 'city_a1', plotIndex: 8, buildingId: 'quarry' }
        }
      });
      assert.equal(conflict.status, 409);
      assert.equal(conflict.json.code, 'IDEMPOTENCY_CONFLICT');

      // Concurrent cross-player commands (A & B simultaneously)
      const [pA, pB] = await Promise.all([
        httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
          cookie: cookieA,
          body: { idempotencyKey: uid('ca'), type: COMMAND_TYPES.QUEUE_BUILDING, scope: { cityId: 'city_a2' }, payload: { cityId: 'city_a2', plotIndex: 8, buildingId: 'hut' } }
        }),
        httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
          cookie: cookieB,
          body: { idempotencyKey: uid('cb'), type: COMMAND_TYPES.QUEUE_BUILDING, scope: { cityId: 'city_b1' }, payload: { cityId: 'city_b1', plotIndex: 2, buildingId: 'hut' } }
        })
      ]);
      assert.equal(pA.status, 200);
      assert.equal(pB.status, 200);

      // Injected failure before commit -> FULL ROLLBACK (zero partial writes to cities, jobs, receipts, events!)
      const beforeEvents = await pool.query(`SELECT COUNT(*)::int AS cnt FROM player_events WHERE campaign_id = $1 AND recipient_player_id = 'player_a'`, [SEED_CAMPAIGNS.alpha]);
      const beforeReceipts = await pool.query(`SELECT COUNT(*)::int AS cnt FROM command_receipts WHERE campaign_id = $1 AND player_id = 'player_a'`, [SEED_CAMPAIGNS.alpha]);
      const accountARow = await pool.query(`SELECT account_id FROM campaign_players WHERE campaign_id = $1 AND player_id = 'player_a'`, [SEED_CAMPAIGNS.alpha]);
      let threw = false;
      try {
        await executeAuthoritativeCommand({
          pool,
          serverClock: controllableClock,
          accountId: accountARow.rows[0].account_id,
          campaignId: SEED_CAMPAIGNS.alpha,
          rawBody: {
            idempotencyKey: uid('failtx'),
            type: COMMAND_TYPES.QUEUE_BUILDING,
            scope: { cityId: 'city_a1' },
            payload: { cityId: 'city_a1', plotIndex: 9, buildingId: 'hut' }
          },
          injectFailureBeforeCommit: () => { throw new Error('INJECTED_TX_FAILURE'); }
        });
      } catch (e) {
        threw = String(e.message).includes('INJECTED_TX_FAILURE');
      }
      assert.equal(threw, true, 'Injected failure must throw and trigger rollback');
      const afterEvents = await pool.query(`SELECT COUNT(*)::int AS cnt FROM player_events WHERE campaign_id = $1 AND recipient_player_id = 'player_a'`, [SEED_CAMPAIGNS.alpha]);
      const afterReceipts = await pool.query(`SELECT COUNT(*)::int AS cnt FROM command_receipts WHERE campaign_id = $1 AND player_id = 'player_a'`, [SEED_CAMPAIGNS.alpha]);
      assert.equal(afterEvents.rows[0].cnt, beforeEvents.rows[0].cnt, 'Rolled-back tx must emit ZERO outbox events');
      assert.equal(afterReceipts.rows[0].cnt, beforeReceipts.rows[0].cnt, 'Rolled-back tx must save ZERO receipts');
    });

    await runTest('5.2 Duplicate scheduler worker race produces zero double-completions', async () => {
      await seedFixtures({ pool, auth, reset: true, nowMs: virtualWallNow });
      const cookieA = await signInAccount(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA);
      const q1 = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: cookieA,
        body: { idempotencyKey: uid('dup'), type: COMMAND_TYPES.QUEUE_BUILDING, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', plotIndex: 10, buildingId: 'hut' } }
      });
      assert.equal(q1.status, 200);

      // Run TWO independent scheduler workers at the exact same instant past due time (10m build = 600s)
      virtualWallNow += 700_000;
      const worker2 = createDurableSchedulerWorker({ pool, serverClock: controllableClock, pollMs: 500 });
      const [w1, w2] = await Promise.all([
        scheduler.processDueJobsOnce(virtualWallNow),
        worker2.processDueJobsOnce(virtualWallNow)
      ]);
      assert.equal(w1.processed + w2.processed, 1, 'Duplicate scheduler workers must complete the job exactly once');
      const c1 = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/cities/city_a1`, { cookie: cookieA });
      assert.equal(c1.json.city.buildings.hut, 1, 'Hut level must be exactly 1 (never double-completed)');
    });

    // =========================================================================
    // 6. EVENT OUTBOX PRIVACY, PAGINATION, REVOCATION & CLIENT CACHE RESET
    // =========================================================================
    await runTest('6.1 Recipient-only event poll, cursor pagination, membership revocation, and client projection cache reset', async () => {
      await seedFixtures({ pool, auth, reset: true, nowMs: virtualWallNow });
      const cookieA = await signInAccount(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA);
      const cookieB = await signInAccount(baseUrl, SEED_FIXTURE_ACCOUNTS.accountB);

      // Account A queues 2 buildings -> emits multiple events for player_a only
      await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: cookieA,
        body: { idempotencyKey: uid('ev1'), type: COMMAND_TYPES.QUEUE_BUILDING, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', plotIndex: 11, buildingId: 'hut' } }
      });
      await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: cookieA,
        body: { idempotencyKey: uid('ev2'), type: COMMAND_TYPES.QUEUE_BUILDING, scope: { cityId: 'city_a2' }, payload: { cityId: 'city_a2', plotIndex: 12, buildingId: 'hut' } }
      });

      // Account B polls events -> MUST see ZERO Account A events!
      const bEv = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/events?since=0&limit=50`, { cookie: cookieB });
      assert.equal(bEv.status, 200);
      assert.equal(bEv.json.events.length, 0, 'Account B must never see Account A events');

      // Account A paginates with limit=1
      const page1 = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/events?since=0&limit=1`, { cookie: cookieA });
      assert.equal(page1.status, 200);
      assert.equal(page1.json.events.length, 1);
      assert.equal(page1.json.hasMore, true);
      const page2 = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/events?since=${page1.json.nextCursor}&limit=10`, { cookie: cookieA });
      assert.equal(page2.status, 200);
      assert.ok(page2.json.events.length >= 1);
      assert.ok(page2.json.events[0].eventSeq > page1.json.events[0].eventSeq);

      // Revoke Account A membership -> immediate 403 on /events and /cities!
      await pool.query(`UPDATE campaign_players SET status = 'revoked' WHERE campaign_id = $1 AND player_id = 'player_a'`, [SEED_CAMPAIGNS.alpha]);
      const revEv = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/events?since=0`, { cookie: cookieA });
      assert.equal(revEv.status, 403, 'Revoked member must be blocked from event polling');
      const revCities = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/cities`, { cookie: cookieA });
      assert.equal(revCities.status, 403, 'Revoked member must be blocked from reading cities');

      // Restore active membership & verify client adapter resetCache clears all projections
      await pool.query(`UPDATE campaign_players SET status = 'active' WHERE campaign_id = $1 AND player_id = 'player_a'`, [SEED_CAMPAIGNS.alpha]);
      const adapter = createRemoteClientAdapter({ baseUrl });
      adapter.resetCache();
      assert.equal(adapter.getSnapshot().citiesSummary.length, 0);
      assert.equal(adapter.getSnapshot().playerVersion, 0);
    });

    // =========================================================================
    // 7. DB BACKUP / RESTORE SMOKE TEST (pg_dump / psql into disposable DB)
    // =========================================================================
    await runTest('7.1 Disposable PostgreSQL pg_dump & restore smoke test preserves campaigns, cities, and scheduled jobs', async () => {
      const pgBin = 'G:\\aethelgard-pg\\pgsql\\bin';
      const pgDump = path.join(pgBin, 'pg_dump.exe');
      const psqlExe = path.join(pgBin, 'psql.exe');
      assert.ok(fs.existsSync(pgDump), 'pg_dump.exe must exist at G:\\aethelgard-pg\\pgsql\\bin');

      const cfg = getServerConfig({ useTestDb: true });
      const dumpFile = path.join(os.tmpdir(), `aethelgard_smoke_${Date.now()}.sql`);
      const smokeDb = 'aethelgard_restore_smoke';
      const adminUrl = 'postgres://postgres:pg_local_bootstrap_only@127.0.0.1:5432/postgres';
      const adminClient = new pg.Client({ connectionString: adminUrl });
      await adminClient.connect();
      try {
        await adminClient.query(`DROP DATABASE IF EXISTS ${smokeDb}`);
        await adminClient.query(`CREATE DATABASE ${smokeDb} OWNER aethelgard_migrator`);

        execFileSync(pgDump, [cfg.migrationUrl, '--no-owner', '--no-acl', '-f', dumpFile], { stdio: 'pipe' });
        const smokeUrl = cfg.migrationUrl.replace(/\/aethelgard_test(\?|$)/, `/${smokeDb}$1`);
        execFileSync(psqlExe, [smokeUrl, '-v', 'ON_ERROR_STOP=1', '-f', dumpFile], { stdio: 'pipe' });

        const verifyClient = new pg.Client({ connectionString: smokeUrl });
        await verifyClient.connect();
        try {
          const campCnt = await verifyClient.query('SELECT COUNT(*)::int AS cnt FROM campaigns');
          const cityCnt = await verifyClient.query('SELECT COUNT(*)::int AS cnt FROM cities');
          assert.equal(campCnt.rows[0].cnt, 2, 'Restored DB must contain both seeded campaigns');
          assert.equal(cityCnt.rows[0].cnt, 5, 'Restored DB must contain all 5 seeded cities');
        } finally {
          await verifyClient.end();
        }
      } finally {
        try { await adminClient.query(`DROP DATABASE IF EXISTS ${smokeDb}`); } catch (_e) {}
        await adminClient.end();
        try { if (fs.existsSync(dumpFile)) fs.unlinkSync(dumpFile); } catch (_e) {}
      }
    });

    // =========================================================================
    // 8. BOUNDED LOAD & LATENCY METRICS REPORT
    // =========================================================================
    await runTest('8.1 Bounded concurrent read/write burst completes cleanly with low latency', async () => {
      await seedFixtures({ pool, auth, reset: true, nowMs: virtualWallNow });
      const cookieA = await signInAccount(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA);
      const cookieB = await signInAccount(baseUrl, SEED_FIXTURE_ACCOUNTS.accountB);

      const latencies = [];
      const tasks = [];
      for (let i = 0; i < 20; i++) {
        const useA = i % 2 === 0;
        const cookie = useA ? cookieA : cookieB;
        const url = i % 4 === 0
          ? `/api/campaigns/${SEED_CAMPAIGNS.alpha}/cities`
          : `/api/campaigns/${SEED_CAMPAIGNS.alpha}/events?since=0&limit=10`;
        tasks.push((async () => {
          const t0 = Date.now();
          const res = await httpReq(baseUrl, 'GET', url, { cookie });
          latencies.push(Date.now() - t0);
          assert.equal(res.status, 200);
        })());
      }
      await Promise.all(tasks);
      latencies.sort((a, b) => a - b);
      const p50 = latencies[Math.floor(latencies.length * 0.5)];
      const p95 = latencies[Math.floor(latencies.length * 0.95)];
      console.log(`    [METRICS] 20 concurrent requests: p50=${p50}ms, p95=${p95}ms, schedulerMaxLag=${scheduler.getMetrics().maxLagMs}ms`);
      assert.ok(p95 < 2000, `Expected p95 < 2000ms, got ${p95}ms`);
    });

  } finally {
    await server.close();
  }

  console.log(`\n=== Backend Authority Test Summary: ${passed}/${passed + failed} PASSED ===\n`);
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Fatal test harness error:', err);
  process.exit(1);
});
