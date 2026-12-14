// Real-PostgreSQL Administration Governance & Security Test Suite (ADM-01B)
// Runs against real PostgreSQL (aethelgard_test), real Better Auth, and real Fastify.
// Never touches aethelgard_dev or owner data.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createAethelgardServer } from '../index.js';
import { getServerConfig } from '../config.js';
import pg from 'pg';
import { seedFixtures, SEED_FIXTURE_ACCOUNTS, SEED_CAMPAIGNS } from '../fixtures/seed.js';
import { bootstrapAdminAccount } from '../cli/adminBootstrap.js';
import { createAccount, resetAccountPassword } from '../services/adminService.js';
import { resolveAdminCredentialPolicy, resolvePlayerCredentialPolicy } from '../auth/credentialPolicy.js';
import { createServerClock } from '../services/clock.js';
import { COMMAND_TYPES } from '../../src/wargame/constants.js';

const ORIGIN_OK = 'http://127.0.0.1:5173';
const ORIGIN_EVIL = 'http://evil.example.com';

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

async function httpReq(baseUrl, method, urlPath, { cookie = '', origin = ORIGIN_OK, body = undefined, headers = {} } = {}) {
  const hdrs = Object.assign({ Accept: 'application/json' }, headers);
  if (cookie) hdrs.Cookie = cookie;
  if (origin !== null) hdrs.Origin = origin;
  const init = { method, headers: hdrs };
  if (body !== undefined) {
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
    hdrs['Content-Type'] = 'application/json';
    if (!hdrs['X-Aethelgard-CSRF']) hdrs['X-Aethelgard-CSRF'] = '1';
  }
  const res = await fetch(baseUrl + urlPath, init);
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  const rawText = await res.text();
  let json = null;
  try { json = rawText ? JSON.parse(rawText) : null; } catch (_e) {}
  return { status: res.status, setCookies, json, rawText };
}

function cookieFrom(setCookies) {
  return (setCookies || []).map((c) => String(c).split(';')[0].trim()).filter(Boolean).join('; ');
}

async function signIn(baseUrl, email, password) {
  const r = await httpReq(baseUrl, 'POST', '/api/auth/sign-in/email', { body: { email, password } });
  return { status: r.status, cookie: cookieFrom(r.setCookies), json: r.json, rawText: r.rawText };
}

async function signInAdmin(baseUrl, username, password) {
  const r = await httpReq(baseUrl, 'POST', '/api/admin/auth/login', { body: { username, password } });
  return { status: r.status, cookie: cookieFrom(r.setCookies), json: r.json, rawText: r.rawText };
}

function uid(prefix = 'adm') {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

async function main() {
  console.log('\n=== Aethelgard ADM-01B Administration Authority & Security Test Suite ===');
  const testPort = 3251 + Math.floor(Math.random() * 100);
  let virtualWallNow = Date.now();
  const clock = createServerClock({ nowWallMs: () => virtualWallNow });

  const server = await createAethelgardServer({
    useTestDb: true,
    port: testPort,
    serverClock: clock,
    startScheduler: false,
    logger: { level: 'error' }
  });
  const baseUrl = await server.start();
  const { pool, auth, scheduler } = server;

  const ADMIN1_USER = 'sysadmin1';
  const ADMIN1_PASS = 'AdminPassOne!2026';
  const ADMIN2_USER = 'sysadmin2';
  const ADMIN2_PASS = 'AdminPassTwo!2026';

  try {
    // Clean admin tables via migrator connection (runtime aethelgard_app role has UPDATE/DELETE revoked on admin_audit_log)
    const testCfg = getServerConfig({ useTestDb: true });
    const migClient = new pg.Client({ connectionString: testCfg.migrationUrl });
    await migClient.connect();
    try {
      await migClient.query('DELETE FROM admin_idempotency_receipts');
      await migClient.query('DELETE FROM admin_audit_log');
      await migClient.query('DELETE FROM admin_grants');
      await migClient.query('DELETE FROM account_controls');
      await migClient.query(`DELETE FROM "user" WHERE email NOT IN ($1, $2)`, [
        SEED_FIXTURE_ACCOUNTS.accountA.email,
        SEED_FIXTURE_ACCOUNTS.accountB.email
      ]);
      // Ensure append-only role enforcement on aethelgard_test
      await migClient.query('REVOKE UPDATE, DELETE ON TABLE public.admin_audit_log FROM aethelgard_app');
    } finally {
      await migClient.end();
    }
    await seedFixtures({ pool, auth, reset: true, nowMs: virtualWallNow });

    let admin1Id = null;

    // 1. CLI Bootstrap, Repeat-Safety, Player Protection & Recovery
    await runTest('1. CLI bootstrap creates first admin, is repeat-safe, blocks fixture promotion, and recovers access', async () => {
      // Reject promoting seeded player fixture without --allow-existing
      const badFix = await bootstrapAdminAccount({
        pool, auth,
        email: SEED_FIXTURE_ACCOUNTS.accountA.email,
        name: 'Fixture',
        password: 'ValidLongPassword!2026'
      });
      assert.equal(badFix.ok, false);
      assert.equal(badFix.code, 'RESERVED_FIXTURE_ACCOUNT');

      // Bootstrap first admin cleanly (username-based)
      const b1 = await bootstrapAdminAccount({
        pool, auth, username: ADMIN1_USER, name: 'Primary System Admin', password: ADMIN1_PASS
      });
      assert.equal(b1.ok, true);
      assert.equal(b1.mode, 'created');
      admin1Id = b1.accountId;

      // Repeat-safe re-run
      const b2 = await bootstrapAdminAccount({
        pool, auth, username: ADMIN1_USER, name: 'Primary System Admin', password: ADMIN1_PASS
      });
      assert.equal(b2.ok, true);
      assert.equal(b2.mode, 'already_bootstrapped');

      // Login works -> simulate lockout -> --recover restores access and revokes old session
      const s1 = await signInAdmin(baseUrl, ADMIN1_USER, ADMIN1_PASS);
      assert.equal(s1.status, 200);
      await pool.query(`UPDATE account_controls SET status = 'disabled' WHERE account_id = $1`, [admin1Id]);
      const lockedMe = await httpReq(baseUrl, 'GET', '/api/admin/me', { cookie: s1.cookie });
      assert.equal(lockedMe.status, 401);

      const rec = await bootstrapAdminAccount({
        pool, auth, username: ADMIN1_USER, password: 'RecoveredPass!2026', recover: true
      });
      assert.equal(rec.ok, true);
      assert.equal(rec.mode, 'recovered');

      // Old session revoked, old password fails, recovered password works
      const oldSessAfterRec = await httpReq(baseUrl, 'GET', '/api/admin/me', { cookie: s1.cookie });
      assert.equal(oldSessAfterRec.status, 401);
      const oldPwLogin = await signInAdmin(baseUrl, ADMIN1_USER, ADMIN1_PASS);
      assert.notEqual(oldPwLogin.status, 200);
      const newPwLogin = await signInAdmin(baseUrl, ADMIN1_USER, 'RecoveredPass!2026');
      assert.equal(newPwLogin.status, 200);

      // Restore ADMIN1_PASS via recover for subsequent tests
      await bootstrapAdminAccount({ pool, auth, username: ADMIN1_USER, password: ADMIN1_PASS, recover: true });
    });

    // 2. Independent Admin Boundary, Disabled Public Auth Routes, CSRF, Mass Assignment & SQLi Safety
    await runTest('2. Admin boundary denies anonymous/player/forged/CSRF, disables unsafe /api/auth/* routes, blocks mass assignment & SQLi', async () => {
      // Anonymous -> 401
      const anon = await httpReq(baseUrl, 'GET', '/api/admin/overview');
      assert.equal(anon.status, 401);

      // Normal player -> 403 ADMIN_FORBIDDEN (+ denied audit entry)
      const playerLogin = await signIn(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA.email, SEED_FIXTURE_ACCOUNTS.accountA.password);
      assert.equal(playerLogin.status, 200);
      const playerAdmin = await httpReq(baseUrl, 'GET', '/api/admin/accounts', { cookie: playerLogin.cookie });
      assert.equal(playerAdmin.status, 403);
      assert.equal(playerAdmin.json.code, 'ADMIN_FORBIDDEN');

      // Disabled public auth routes -> 403 AUTH_ROUTE_DISABLED
      for (const p of ['/api/auth/sign-up/email', '/api/auth/update-user', '/api/auth/delete-user', '/api/auth/change-password']) {
        const dis = await httpReq(baseUrl, 'POST', p, { cookie: playerLogin.cookie, body: { email: 'x@y.local', password: 'Password1234!', name: 'X' } });
        assert.equal(dis.status, 403, `Expected 403 on disabled auth route ${p}, got ${dis.status}`);
        assert.equal(dis.json.code, 'AUTH_ROUTE_DISABLED');
      }

      // Admin login + CSRF evil origin -> 403
      const adm = await signInAdmin(baseUrl, ADMIN1_USER, ADMIN1_PASS);
      assert.equal(adm.status, 200);
      const evilCsrf = await httpReq(baseUrl, 'POST', '/api/admin/accounts', {
        cookie: adm.cookie,
        origin: ORIGIN_EVIL,
        body: { name: 'Bad', email: 'bad@aethelgard.local', password: 'ValidPassword123!' }
      });
      assert.equal(evilCsrf.status, 403);

      // Mass assignment attempt (role/admin/passwordHash) -> 400 INVALID_PAYLOAD
      const massAssign = await httpReq(baseUrl, 'POST', '/api/admin/accounts', {
        cookie: adm.cookie,
        body: { name: 'Hacker', email: 'hack@aethelgard.local', password: 'ValidPassword123!', role: 'system_admin' }
      });
      assert.equal(massAssign.status, 400);
      assert.equal(massAssign.json.code, 'INVALID_PAYLOAD');

      // SQL injection-like search string -> safe 200 empty result
      const sqli = await httpReq(baseUrl, 'GET', `/api/admin/accounts?search=${encodeURIComponent("' OR 1=1; DROP TABLE admin_grants;--")}`, {
        cookie: adm.cookie
      });
      assert.equal(sqli.status, 200);
      assert.equal(sqli.json.accounts.length, 0);

      // Zero password hashes or session tokens in responses
      const listAll = await httpReq(baseUrl, 'GET', '/api/admin/accounts', { cookie: adm.cookie });
      assert.equal(listAll.status, 200);
      assert.ok(!listAll.rawText.includes('"password"') && !listAll.rawText.includes('"token"'));
    });

    // 3. Create, Idempotency, Duplicate Email, Edit & Optimistic Version Conflict
    await runTest('3. Create account (idempotent), duplicate email 409, edit name/email & version conflict 409', async () => {
      const adm = await signInAdmin(baseUrl, ADMIN1_USER, ADMIN1_PASS);
      const createKey = uid('create');
      const dispEmail = `disposable_${Date.now()}@aethelgard.local`;

      const c1 = await httpReq(baseUrl, 'POST', '/api/admin/accounts', {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': createKey },
        body: { name: 'Disposable User', email: dispEmail, password: 'InitialUserPass!1' }
      });
      assert.equal(c1.status, 201);
      const newId = c1.json.account.id;
      assert.ok(!c1.rawText.includes('InitialUserPass!1'), 'Create response must never echo password');

      // Identical idempotent replay returns same account without duplicate
      const cReplay = await httpReq(baseUrl, 'POST', '/api/admin/accounts', {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': createKey },
        body: { name: 'Disposable User', email: dispEmail, password: 'InitialUserPass!1' }
      });
      assert.equal(cReplay.status, 201);
      assert.equal(cReplay.json.idempotentReplay, true);
      assert.equal(cReplay.json.account.id, newId);

      // Duplicate email with new idempotency key -> 409 EMAIL_EXISTS
      const cDup = await httpReq(baseUrl, 'POST', '/api/admin/accounts', {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': uid('dup') },
        body: { name: 'Dup User', email: dispEmail, password: 'InitialUserPass!1' }
      });
      assert.equal(cDup.status, 409);
      assert.equal(cDup.json.code, 'EMAIL_EXISTS');

      // Edit profile with valid expectedVersion -> 200; stale expectedVersion -> 409
      const updatedEmail = `renamed_${Date.now()}@aethelgard.local`;
      const upd = await httpReq(baseUrl, 'PATCH', `/api/admin/accounts/${newId}`, {
        cookie: adm.cookie,
        body: { name: 'Renamed User', email: updatedEmail, expectedVersion: 1 }
      });
      assert.equal(upd.status, 200);
      assert.equal(upd.json.account.name, 'Renamed User');
      assert.equal(upd.json.account.emailVerified, false);

      const staleUpd = await httpReq(baseUrl, 'PATCH', `/api/admin/accounts/${newId}`, {
        cookie: adm.cookie,
        body: { name: 'Stale Edit', expectedVersion: 1 }
      });
      assert.equal(staleUpd.status, 409);
      assert.equal(staleUpd.json.code, 'VERSION_CONFLICT');
    });

    // 4. Password Reset, Session Revocation & Reauthentication Guard
    await runTest('4. Password reset invalidates old password & all sessions; aged session requires reauth; single & all session revoke work', async () => {
      const adm = await signInAdmin(baseUrl, ADMIN1_USER, ADMIN1_PASS);
      const targetEmail = `pwtarget_${Date.now()}@aethelgard.local`;
      const c = await httpReq(baseUrl, 'POST', '/api/admin/accounts', {
        cookie: adm.cookie,
        body: { name: 'PW Target', email: targetEmail, password: 'OldTargetPass!123' }
      });
      assert.equal(c.status, 201);
      const targetId = c.json.account.id;

      // Target signs in twice (2 sessions)
      const tSess1 = await signIn(baseUrl, targetEmail, 'OldTargetPass!123');
      const tSess2 = await signIn(baseUrl, targetEmail, 'OldTargetPass!123');
      assert.equal(tSess1.status, 200);
      assert.equal(tSess2.status, 200);

      // List sessions -> opaque IDs only, ZERO raw session tokens
      const sList = await httpReq(baseUrl, 'GET', `/api/admin/accounts/${targetId}/sessions`, { cookie: adm.cookie });
      assert.equal(sList.status, 200);
      assert.equal(sList.json.sessions.length, 2);
      assert.ok(!sList.rawText.includes('"token"'));

      // Revoke 1 selected session
      const revOne = await httpReq(baseUrl, 'POST', `/api/admin/accounts/${targetId}/sessions/${sList.json.sessions[0].sessionId}/revoke`, {
        cookie: adm.cookie,
        body: {}
      });
      assert.equal(revOne.status, 200);
      assert.equal(revOne.json.revoked, true);

      // Age admin session to 30m ago -> reset password without reauthPassword must fail 403 REAUTH_REQUIRED
      await pool.query(`UPDATE "session" SET "createdAt" = NOW() - INTERVAL '30 minutes' WHERE "userId" = $1`, [admin1Id]);
      const noReauth = await httpReq(baseUrl, 'POST', `/api/admin/accounts/${targetId}/reset-password`, {
        cookie: adm.cookie,
        body: { newPassword: 'NewTargetPass!456' }
      });
      assert.equal(noReauth.status, 403);
      assert.equal(noReauth.json.code, 'REAUTH_REQUIRED');

      // Provide valid reauthPassword -> succeeds & revokes ALL remaining target sessions
      const withReauth = await httpReq(baseUrl, 'POST', `/api/admin/accounts/${targetId}/reset-password`, {
        cookie: adm.cookie,
        body: { newPassword: 'NewTargetPass!456', reauthPassword: ADMIN1_PASS }
      });
      assert.equal(withReauth.status, 200);
      assert.ok(withReauth.json.revokedSessions >= 1);

      // Old target sessions invalid, old password fails, new password succeeds
      const dead1 = await httpReq(baseUrl, 'GET', '/api/me/campaigns', { cookie: tSess1.cookie });
      const dead2 = await httpReq(baseUrl, 'GET', '/api/me/campaigns', { cookie: tSess2.cookie });
      assert.equal(dead1.status, 401);
      assert.equal(dead2.status, 401);
      assert.notEqual((await signIn(baseUrl, targetEmail, 'OldTargetPass!123')).status, 200);
      assert.equal((await signIn(baseUrl, targetEmail, 'NewTargetPass!456')).status, 200);
    });

    // 5. Disable / Reactivate Account vs Player API & Background Scheduler Continuity
    await runTest('5. Disable blocks login & player API/replays while background scheduler still completes queued construction; reactivate allows fresh login', async () => {
      const adm = await signInAdmin(baseUrl, ADMIN1_USER, ADMIN1_PASS);
      const pLogin = await signIn(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA.email, SEED_FIXTURE_ACCOUNTS.accountA.password);
      assert.equal(pLogin.status, 200);

      // Player A queues a Hut in city_a1
      const idemKey = uid('q_dis');
      const qRes = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pLogin.cookie,
        body: { idempotencyKey: idemKey, type: COMMAND_TYPES.QUEUE_BUILDING, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', plotIndex: 1, buildingId: 'hut' } }
      });
      assert.equal(qRes.status, 200);

      // Find Account A's ID and disable it
      const acctARow = await pool.query(`SELECT id FROM "user" WHERE email = $1`, [SEED_FIXTURE_ACCOUNTS.accountA.email]);
      const acctAId = acctARow.rows[0].id;
      const disRes = await httpReq(baseUrl, 'POST', `/api/admin/accounts/${acctAId}/disable`, {
        cookie: adm.cookie,
        body: { reason: 'Temporary test disable' }
      });
      assert.equal(disRes.status, 200);

      // Disabled account: login rejected 403 ACCOUNT_DISABLED; existing cookie rejected 401 on cities, events, and idempotent replay!
      const badLogin = await signIn(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA.email, SEED_FIXTURE_ACCOUNTS.accountA.password);
      assert.equal(badLogin.status, 403);
      assert.equal(badLogin.json.code, 'ACCOUNT_DISABLED');
      assert.equal((await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/cities`, { cookie: pLogin.cookie })).status, 401);
      assert.equal((await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/events?since=0`, { cookie: pLogin.cookie })).status, 401);
      assert.equal((await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pLogin.cookie,
        body: { idempotencyKey: idemKey, type: COMMAND_TYPES.QUEUE_BUILDING, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', plotIndex: 1, buildingId: 'hut' } }
      })).status, 401);

      // Background scheduler STILL completes Account A's queued Hut while disabled!
      virtualWallNow += 700_000;
      const tick = await scheduler.processDueJobsOnce(virtualWallNow);
      assert.ok(tick.processed >= 1, 'Scheduler must complete existing construction job for disabled account');

      // Reactivate -> old cookie STILL dead, fresh login succeeds and sees completed Hut Lv.1!
      const reac = await httpReq(baseUrl, 'POST', `/api/admin/accounts/${acctAId}/reactivate`, { cookie: adm.cookie, body: {} });
      assert.equal(reac.status, 200);
      assert.equal((await httpReq(baseUrl, 'GET', '/api/me/campaigns', { cookie: pLogin.cookie })).status, 401);
      const freshLogin = await signIn(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA.email, SEED_FIXTURE_ACCOUNTS.accountA.password);
      assert.equal(freshLogin.status, 200);
      const c1 = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/cities/city_a1`, { cookie: freshLogin.cookie });
      assert.equal(c1.status, 200);
      assert.equal(c1.json.city.buildings.hut, 1, 'Completed building must be preserved after disable/reactivate');
    });

    // 6. Last-Admin & Self-Action Protection Under Concurrency
    await runTest('6. Self-disable/delete blocked and concurrent last-admin disable always preserves at least 1 active admin', async () => {
      const adm1 = await signInAdmin(baseUrl, ADMIN1_USER, ADMIN1_PASS);

      // Self-disable & self-delete -> 409 SELF_ACTION_FORBIDDEN
      assert.equal((await httpReq(baseUrl, 'POST', `/api/admin/accounts/${admin1Id}/disable`, { cookie: adm1.cookie, body: {} })).status, 409);
      assert.equal((await httpReq(baseUrl, 'POST', `/api/admin/accounts/${admin1Id}/delete`, { cookie: adm1.cookie, body: { confirmEmail: ADMIN1_USER } })).status, 409);

      // Bootstrap 2nd admin -> concurrently try to disable each other -> exactly 1 succeeds, 1 is blocked!
      const b2 = await bootstrapAdminAccount({ pool, auth, username: ADMIN2_USER, name: 'Second Admin', password: ADMIN2_PASS });
      assert.equal(b2.ok, true);
      const adm2 = await signInAdmin(baseUrl, ADMIN2_USER, ADMIN2_PASS);
      assert.equal(adm2.status, 200);

      const [r1, r2] = await Promise.all([
        httpReq(baseUrl, 'POST', `/api/admin/accounts/${b2.accountId}/disable`, { cookie: adm1.cookie, body: {} }),
        httpReq(baseUrl, 'POST', `/api/admin/accounts/${admin1Id}/disable`, { cookie: adm2.cookie, body: {} })
      ]);
      const statuses = [r1.status, r2.status].sort();
      // Winner returns 200; loser is blocked by either 409 LAST_ADMIN_PROTECTED (advisory lock) or 401 (already disabled/revoked)
      assert.equal(statuses[0], 200, `Expected one request to succeed with 200, got ${JSON.stringify(statuses)}`);
      assert.ok(statuses[1] === 409 || statuses[1] === 401, `Expected second request blocked with 409 or 401, got ${statuses[1]}`);

      // Verify DB invariant: at least 1 active usable admin ALWAYS survives!
      const surviving = await pool.query(
        `SELECT COUNT(DISTINCT g.account_id)::int AS cnt
         FROM admin_grants g
         LEFT JOIN account_controls ac ON ac.account_id = g.account_id
         WHERE g.status = 'active' AND COALESCE(ac.status, 'active') = 'active'`
      );
      assert.ok(surviving.rows[0].cnt >= 1, 'At least 1 active usable administrator must always survive concurrent disable');

      // Recover admin1 cleanly for remaining tests
      await bootstrapAdminAccount({ pool, auth, username: ADMIN1_USER, password: ADMIN1_PASS, recover: true });
    });

    // 7. Permanent Deletion Eligibility & Audit Retention
    await runTest('7. Populated account deletion is blocked (409); eligible zero-dependency account deletes cleanly with audit retained', async () => {
      const adm = await signInAdmin(baseUrl, ADMIN1_USER, ADMIN1_PASS);
      const acctARow = await pool.query(`SELECT id FROM "user" WHERE email = $1`, [SEED_FIXTURE_ACCOUNTS.accountA.email]);
      const acctAId = acctARow.rows[0].id;

      // Populated account -> 409 DELETE_BLOCKED_DEPENDENCIES
      const delPop = await httpReq(baseUrl, 'POST', `/api/admin/accounts/${acctAId}/delete`, {
        cookie: adm.cookie,
        body: { confirmEmail: SEED_FIXTURE_ACCOUNTS.accountA.email }
      });
      assert.equal(delPop.status, 409);
      assert.equal(delPop.json.code, 'DELETE_BLOCKED_DEPENDENCIES');

      // Eligible disposable account -> 200 delete, user gone, audit retained!
      const delEmail = `eligible_del_${Date.now()}@aethelgard.local`;
      const created = await httpReq(baseUrl, 'POST', '/api/admin/accounts', {
        cookie: adm.cookie,
        body: { name: 'Eligible Delete', email: delEmail, password: 'DeletePass!2026' }
      });
      const delId = created.json.account.id;
      const delOk = await httpReq(baseUrl, 'POST', `/api/admin/accounts/${delId}/delete`, {
        cookie: adm.cookie,
        body: { confirmEmail: delEmail }
      });
      assert.equal(delOk.status, 200);
      assert.equal((await httpReq(baseUrl, 'GET', `/api/admin/accounts/${delId}`, { cookie: adm.cookie })).status, 404);

      const auditRes = await httpReq(baseUrl, 'GET', `/api/admin/audit?targetId=${encodeURIComponent(delId)}`, { cookie: adm.cookie });
      assert.equal(auditRes.status, 200);
      assert.ok(auditRes.json.entries.some((e) => e.operation === 'admin.account.delete' && e.outcome === 'succeeded'));
    });

    // 8. Campaign Membership Revoke / Reactivate & Asset Preservation
    await runTest('8. Membership revoke blocks campaign access/events without deleting cities; reactivate restores access', async () => {
      const adm = await signInAdmin(baseUrl, ADMIN1_USER, ADMIN1_PASS);
      const pLogin = await signIn(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA.email, SEED_FIXTURE_ACCOUNTS.accountA.password);

      const rev = await httpReq(baseUrl, 'POST', `/api/admin/memberships/${SEED_CAMPAIGNS.alpha}/player_a/revoke`, {
        cookie: adm.cookie,
        body: {}
      });
      assert.equal(rev.status, 200);
      assert.equal(rev.json.status, 'revoked');

      // Account A still sees Beta, blocked 403 on Alpha cities/events
      const meCamps = await httpReq(baseUrl, 'GET', '/api/me/campaigns', { cookie: pLogin.cookie });
      assert.equal(meCamps.status, 200);
      assert.equal(meCamps.json.campaigns.some((c) => c.campaignId === SEED_CAMPAIGNS.alpha), false);
      assert.equal((await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/cities`, { cookie: pLogin.cookie })).status, 403);
      assert.equal((await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/events?since=0`, { cookie: pLogin.cookie })).status, 403);

      // Reactivate membership -> cities & buildings completely intact!
      const reac = await httpReq(baseUrl, 'POST', `/api/admin/memberships/${SEED_CAMPAIGNS.alpha}/player_a/reactivate`, {
        cookie: adm.cookie,
        body: {}
      });
      assert.equal(reac.status, 200);
      const c1 = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/cities/city_a1`, { cookie: pLogin.cookie });
      assert.equal(c1.status, 200);
      assert.equal(c1.json.city.buildings.hut, 1);
    });

    // 9. Atomic Audit Rollback on Injected Failure & Append-Only Audit Enforcement
    await runTest('9. Injected failure rolls back account + audit atomically; audit log has no edit/delete endpoints', async () => {
      const beforeCnt = (await pool.query('SELECT COUNT(*)::int AS cnt FROM admin_audit_log')).rows[0].cnt;
      let threw = false;
      try {
        await createAccount({
          pool, auth,
          admin: { accountId: admin1Id, username: ADMIN1_USER },
          correlationId: 'corr_fail_test',
          idempotencyKey: uid('fail'),
          body: { name: 'Rollback User', email: `rb_${Date.now()}@aethelgard.local`, password: 'RollbackPass!2026' },
          injectFailureBeforeCommit: () => { throw new Error('INJECTED_ADMIN_TX_FAIL'); }
        });
      } catch (e) {
        threw = String(e.message).includes('INJECTED_ADMIN_TX_FAIL');
      }
      assert.equal(threw, true);
      const afterCnt = (await pool.query('SELECT COUNT(*)::int AS cnt FROM admin_audit_log')).rows[0].cnt;
      assert.equal(afterCnt, beforeCnt, 'Rolled-back admin tx must write ZERO audit entries');

      const adm = await signInAdmin(baseUrl, ADMIN1_USER, ADMIN1_PASS);
      const delAudit = await httpReq(baseUrl, 'POST', '/api/admin/audit/delete', { cookie: adm.cookie, body: {} });
      assert.equal(delAudit.status, 404);
    });

    // 10. ADM-01B.2: Username-only admin (short username "admin" + short local dev password), independent player policy & production fail-closed
    await runTest('10. ADM-01B.2: Username-only admin login ("admin" + short dev password), player policy independence, and production fail-closed enforcement', async () => {
      // 10a. Bootstrap short username "admin" with short local dev password "dev" (no email!)
      const bShort = await bootstrapAdminAccount({
        pool, auth, username: 'admin', name: 'Local Admin', password: 'dev', recover: true
      });
      assert.equal(bShort.ok, true, `Expected short local dev admin bootstrap to succeed: ${JSON.stringify(bShort)}`);
      assert.equal(bShort.username, 'admin');

      // Empty password MUST still be rejected even in local dev
      const bEmpty = await bootstrapAdminAccount({
        pool, auth, username: 'admin_empty', name: 'Empty', password: ''
      });
      assert.equal(bEmpty.ok, false);
      assert.equal(bEmpty.code, 'WEAK_PASSWORD');

      // Login via POST /api/admin/auth/login using username "admin" + "dev"
      const loginRes = await httpReq(baseUrl, 'POST', '/api/admin/auth/login', {
        body: { username: 'admin', password: 'dev' }
      });
      assert.equal(loginRes.status, 200, `Username login failed: ${loginRes.rawText}`);
      assert.equal(loginRes.json.admin.username, 'admin');
      assert.equal(loginRes.json.admin.email, null, 'Synthetic internal email must never be exposed');
      const adminCookie = cookieFrom(loginRes.setCookies);
      assert.ok(adminCookie.includes('better-auth.session_token='), 'Must mint real Better Auth HttpOnly session cookie');

      // Persistent session works on /api/admin/me
      const meRes = await httpReq(baseUrl, 'GET', '/api/admin/me', { cookie: adminCookie });
      assert.equal(meRes.status, 200);
      assert.equal(meRes.json.admin.username, 'admin');
      assert.equal(meRes.json.credentialPolicies.admin.isLocalDev, true);
      assert.equal(meRes.json.credentialPolicies.admin.minPasswordLength, 1);

      // Non-admin player rejected at /api/admin/auth/login (403 ADMIN_FORBIDDEN)
      const playerTry = await httpReq(baseUrl, 'POST', '/api/admin/auth/login', {
        body: { username: SEED_FIXTURE_ACCOUNTS.accountA.email, password: SEED_FIXTURE_ACCOUNTS.accountA.password }
      });
      assert.equal(playerTry.status, 403);
      assert.equal(playerTry.json.code, 'ADMIN_FORBIDDEN');

      // Consumer/player account creation remains independent (rejects short password "dev")
      const shortPlayer = await httpReq(baseUrl, 'POST', '/api/admin/accounts', {
        cookie: adminCookie,
        body: { name: 'Short PW Player', email: `shortpw_${Date.now()}@aethelgard.local`, password: 'dev' }
      });
      assert.equal(shortPlayer.status, 400);
      assert.equal(shortPlayer.json.code, 'WEAK_PASSWORD');

      // PRODUCTION FAIL-CLOSED VERIFICATION:
      // Even when relaxed env vars are explicitly set, NODE_ENV=production / AETHELGARD_ENV=production / non-loopback host MUST fail closed!
      const prodEnv = {
        NODE_ENV: 'production',
        AETHELGARD_ADMIN_MIN_PASSWORD_LENGTH: '1',
        AETHELGARD_ADMIN_MIN_USERNAME_LENGTH: '1',
        AETHELGARD_ADMIN_REQUIRE_COMPLEXITY: 'false'
      };
      const prodPolicy = resolveAdminCredentialPolicy({ host: '127.0.0.1', isProduction: true }, prodEnv);
      assert.equal(prodPolicy.isLocalDev, false);
      assert.equal(prodPolicy.relaxedAllowed, false);
      assert.ok(prodPolicy.minPasswordLength >= 12, 'Production must force minPasswordLength >= 12');
      assert.equal(prodPolicy.requireComplexity, true, 'Production must force password complexity');
      assert.ok(prodPolicy.minUsernameLength >= 3);

      const nonLoopbackPolicy = resolveAdminCredentialPolicy({ host: '0.0.0.0', isProduction: false }, { AETHELGARD_ADMIN_MIN_PASSWORD_LENGTH: '1' });
      assert.equal(nonLoopbackPolicy.isLocalDev, false, 'Non-loopback host must fail closed');
      assert.equal(nonLoopbackPolicy.requireComplexity, true);

      // Bootstrap & password reset with production env MUST reject short or non-complex passwords!
      const prodShortBoot = await bootstrapAdminAccount({
        pool, auth, username: 'prodadmin', name: 'Prod Admin', password: 'dev',
        config: { host: '127.0.0.1', isProduction: true }, env: prodEnv
      });
      assert.equal(prodShortBoot.ok, false);
      assert.equal(prodShortBoot.code, 'WEAK_PASSWORD');

      const prodSimpleLong = await bootstrapAdminAccount({
        pool, auth, username: 'prodadmin', name: 'Prod Admin', password: 'alllowercasepassword',
        config: { host: '127.0.0.1', isProduction: true }, env: prodEnv
      });
      assert.equal(prodSimpleLong.ok, false, 'Production must reject long password lacking complexity');
      assert.equal(prodSimpleLong.code, 'WEAK_PASSWORD');

      const prodResetReject = await resetAccountPassword({
        pool, auth,
        config: { host: '127.0.0.1', isProduction: true },
        env: prodEnv,
        admin: { accountId: bShort.accountId, username: 'admin', sessionId: 'na' },
        correlationId: 'corr_prod_failclosed',
        accountId: bShort.accountId,
        body: { newPassword: 'dev' }
      });
      assert.equal(prodResetReject.httpStatus, 400);
      assert.equal(prodResetReject.body.code, 'WEAK_PASSWORD');
    });

  } finally {
    await server.close();
  }

  console.log(`\n=== ADM-01B Administration Authority Test Summary: ${passed}/${passed + failed} PASSED ===\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal ADM-01B test error:', err);
  process.exit(1);
});
