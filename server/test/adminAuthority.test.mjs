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
import { setCampaignPauseState } from '../services/campaignAdminService.js';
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

      // Normal player cookie rejected at channel boundary (401 UNAUTHENTICATED — player cookie never accepted on /api/admin/*)
      const playerLogin = await signIn(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA.email, SEED_FIXTURE_ACCOUNTS.accountA.password);
      assert.equal(playerLogin.status, 200);
      const playerAdmin = await httpReq(baseUrl, 'GET', '/api/admin/accounts', { cookie: playerLogin.cookie });
      assert.equal(playerAdmin.status, 401);
      assert.equal(playerAdmin.json.code, 'UNAUTHENTICATED');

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
      assert.ok(adminCookie.includes('aethelgard-admin.session_token='), 'Must mint isolated aethelgard-admin HttpOnly session cookie');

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

    // 11. ADM-01C: Auth, Read Privacy, Allowlisted Job Metadata & Zero Job-Mutation Endpoints
    await runTest('11. ADM-01C: campaign/job/diagnostics auth boundaries, read privacy, and no job-mutation endpoints', async () => {
      const adm = await signInAdmin(baseUrl, ADMIN1_USER, ADMIN1_PASS);
      assert.equal(adm.status, 200);
      const playerA = await signIn(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA.email, SEED_FIXTURE_ACCOUNTS.accountA.password);
      assert.equal(playerA.status, 200);

      // Anonymous denied (401)
      for (const ep of [
        '/api/admin/campaigns',
        `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}`,
        `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/jobs`,
        '/api/admin/diagnostics'
      ]) {
        const anon = await httpReq(baseUrl, 'GET', ep);
        assert.equal(anon.status, 401, `Anonymous must get 401 on ${ep}`);
        const plr = await httpReq(baseUrl, 'GET', ep, { cookie: playerA.cookie });
        assert.equal(plr.status, 401, `Player cookie must be rejected at channel boundary (401) on ${ep}`);
      }

      // Unknown campaign -> 404
      const missing = await httpReq(baseUrl, 'GET', '/api/admin/campaigns/nonexistent_camp_999', { cookie: adm.cookie });
      assert.equal(missing.status, 404);

      // Admin reads campaign list & detail
      const listRes = await httpReq(baseUrl, 'GET', '/api/admin/campaigns', { cookie: adm.cookie });
      assert.equal(listRes.status, 200);
      assert.ok(listRes.json.campaigns.length >= 2, 'Should list seeded campaigns');
      const alphaRow = listRes.json.campaigns.find((c) => c.campaignId === SEED_CAMPAIGNS.alpha);
      assert.ok(alphaRow, 'camp_alpha_1 must appear in list');
      assert.equal(typeof alphaRow.simTimeMs, 'number');
      assert.equal(typeof alphaRow.wallTimeMs, 'number');
      assert.equal(alphaRow.clockPaused, false);

      // Queue one construction job in camp_alpha_1 so jobs inspection has a real row
      const cmdRes = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: playerA.cookie,
        body: {
          idempotencyKey: uid('adm1c_q'),
          type: COMMAND_TYPES.QUEUE_BUILDING,
          scope: { cityId: 'city_a1' },
          payload: { cityId: 'city_a1', plotIndex: 2, buildingId: 'hut' }
        }
      });
      assert.equal(cmdRes.status, 200);

      // Read-only jobs list: allowlisted columns only, ZERO raw payload
      const jobsRes = await httpReq(baseUrl, 'GET', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/jobs`, { cookie: adm.cookie });
      assert.equal(jobsRes.status, 200);
      assert.ok(jobsRes.json.jobs.length >= 1);
      const job0 = jobsRes.json.jobs[0];
      assert.equal('payload' in job0, false, 'Raw payload JSONB must NEVER be exposed');
      assert.equal(typeof job0.jobId, 'string');
      assert.equal(typeof job0.jobType, 'string');
      assert.equal(typeof job0.dueSimTimeMs, 'number');
      assert.equal(typeof job0.stateLabel, 'string');

      // No job mutation endpoints exist (404)
      const cancelTry = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/jobs/${job0.jobId}/cancel`, {
        cookie: adm.cookie, body: {}
      });
      assert.equal(cancelTry.status, 404);
      const delTry = await httpReq(baseUrl, 'DELETE', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/jobs/${job0.jobId}`, {
        cookie: adm.cookie,
        headers: { 'X-Aethelgard-CSRF': '1' }
      });
      assert.equal(delTry.status, 404);
    });

    // 12. ADM-01C: Pause/Resume Durability, Restart Persistence & Cross-Campaign Isolation
    await runTest('12. ADM-01C: pause freezes clock across restart without affecting other campaigns; resume completes job exactly once', async () => {
      // Fresh seed so both camp_alpha_1 and camp_beta_2 have clean known states
      await seedFixtures({ pool, auth, reset: true, nowMs: virtualWallNow });
      await bootstrapAdminAccount({
        pool, auth, username: ADMIN1_USER, name: 'Sys Admin One', password: ADMIN1_PASS, recover: true
      });
      const adm = await signInAdmin(baseUrl, ADMIN1_USER, ADMIN1_PASS);
      assert.equal(adm.status, 200);

      const playerA = await signIn(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA.email, SEED_FIXTURE_ACCOUNTS.accountA.password);
      const playerB = await signIn(baseUrl, SEED_FIXTURE_ACCOUNTS.accountB.email, SEED_FIXTURE_ACCOUNTS.accountB.password);
      assert.equal(playerA.status, 200);
      assert.equal(playerB.status, 200);

      // Queue construction in both alpha and beta using each player's owned city
      const citiesAInit = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/cities`, { cookie: playerA.cookie });
      const citiesBInit = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.beta}/cities`, { cookie: playerB.cookie });
      assert.equal(citiesAInit.status, 200);
      assert.equal(citiesBInit.status, 200);
      const cityAId = citiesAInit.json.cities[0].id;
      const cityBId = citiesBInit.json.cities[0].id;

      const qA = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: playerA.cookie,
        body: {
          idempotencyKey: uid('qa'),
          type: COMMAND_TYPES.QUEUE_BUILDING,
          scope: { cityId: cityAId },
          payload: { cityId: cityAId, plotIndex: 1, buildingId: 'hut' }
        }
      });
      assert.equal(qA.status, 200);
      const qB = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.beta}/commands`, {
        cookie: playerB.cookie,
        body: {
          idempotencyKey: uid('qb'),
          type: COMMAND_TYPES.QUEUE_BUILDING,
          scope: { cityId: cityBId },
          payload: { cityId: cityBId, plotIndex: 1, buildingId: 'hut' }
        }
      });
      assert.equal(qB.status, 200);

      // Pause ONLY camp_alpha_1
      const detBefore = await httpReq(baseUrl, 'GET', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}`, { cookie: adm.cookie });
      assert.equal(detBefore.status, 200);
      const pauseRes = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/pause`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': uid('pause_alpha') },
        body: { expectedVersion: detBefore.json.campaign.version, reason: 'Maintenance window' }
      });
      assert.equal(pauseRes.status, 200);
      assert.equal(pauseRes.json.campaign.clockPaused, true);
      const frozenSimTime = pauseRes.json.campaign.simTimeMs;

      // Advance wall clock by 15 minutes (far past hut build duration) and run scheduler tick
      virtualWallNow += 15 * 60 * 1000;
      await scheduler.processDueJobsOnce();

      // Verify camp_alpha_1 is STILL frozen & job is pending, while camp_beta_2 completed normally!
      const detPaused = await httpReq(baseUrl, 'GET', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}`, { cookie: adm.cookie });
      assert.equal(detPaused.json.campaign.clockPaused, true);
      assert.equal(detPaused.json.campaign.simTimeMs, frozenSimTime, 'Paused campaign sim time must remain frozen');
      const alphaJobsPaused = await httpReq(baseUrl, 'GET', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/jobs`, { cookie: adm.cookie });
      assert.equal(alphaJobsPaused.json.jobs[0].status, 'pending');
      assert.equal(alphaJobsPaused.json.jobs[0].stateLabel, 'paused_pending');

      const cityBAfter = await httpReq(baseUrl, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.beta}/cities/${cityBId}`, { cookie: playerB.cookie });
      assert.equal(cityBAfter.status, 200);
      assert.equal(cityBAfter.json.city.buildings.hut, 1, 'Other running campaign must complete normally');

      // Simulate server restart: boot a fresh server instance against the same DB
      const server2 = await createAethelgardServer({
        useTestDb: true,
        port: testPort + 25,
        serverClock: clock,
        startScheduler: false,
        logger: { level: 'error' }
      });
      const baseUrl2 = await server2.start();
      try {
        virtualWallNow += 10 * 60 * 1000;
        await server2.scheduler.processDueJobsOnce();

        const detRestart = await httpReq(baseUrl2, 'GET', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}`, { cookie: adm.cookie });
        assert.equal(detRestart.status, 200);
        assert.equal(detRestart.json.campaign.clockPaused, true, 'Paused state must persist across server restart');
        assert.equal(detRestart.json.campaign.simTimeMs, frozenSimTime, 'Sim time must stay frozen across restart');

        // Resume camp_alpha_1 on restarted server
        const resumeRes = await httpReq(baseUrl2, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/resume`, {
          cookie: adm.cookie,
          headers: { 'X-Idempotency-Key': uid('resume_alpha') },
          body: { expectedVersion: detRestart.json.campaign.version, reason: 'Window closed' }
        });
        assert.equal(resumeRes.status, 200);
        assert.equal(resumeRes.json.campaign.clockPaused, false);
        assert.equal(resumeRes.json.campaign.simTimeMs, frozenSimTime, 'Paused wall time must NOT be credited on resume');

        // Immediate tick after resume: job still has remaining duration so must NOT complete yet
        await server2.scheduler.processDueJobsOnce();
        const cityAMid = await httpReq(baseUrl2, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/cities/${cityAId}`, { cookie: playerA.cookie });
        assert.equal(cityAMid.status, 200);
        assert.equal(cityAMid.json.city.buildings.hut || 0, 0, 'Job must not complete prematurely right after resume');

        // Advance wall clock by 10 minutes of actual running time -> job completes exactly once
        virtualWallNow += 10 * 60 * 1000;
        await server2.scheduler.processDueJobsOnce();
        await server2.scheduler.processDueJobsOnce(); // second tick must be a no-op (exactly-once)

        const cityADone = await httpReq(baseUrl2, 'GET', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/cities/${cityAId}`, { cookie: playerA.cookie });
        assert.equal(cityADone.status, 200);
        assert.equal(cityADone.json.city.buildings.hut, 1, 'Job must complete exactly once after resumed time elapses');
      } finally {
        await server2.close();
      }
    });

    // 13. ADM-01C: Idempotency, Conflicts, Concurrent Scheduler Race & Atomic Rollback
    await runTest('13. ADM-01C: pause/resume idempotency, conflict guards, concurrent tick race, and atomic rollback', async () => {
      const adm = await signInAdmin(baseUrl, ADMIN1_USER, ADMIN1_PASS);
      assert.equal(adm.status, 200);

      const det0 = await httpReq(baseUrl, 'GET', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}`, { cookie: adm.cookie });
      const ver0 = det0.json.campaign.version;
      assert.equal(det0.json.campaign.clockPaused, false);

      // Stale expectedVersion -> 409 VERSION_CONFLICT
      const stale = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/pause`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': uid('stale_p') },
        body: { expectedVersion: ver0 + 99, reason: 'Stale' }
      });
      assert.equal(stale.status, 409);
      assert.equal(stale.json.code, 'VERSION_CONFLICT');

      // Pause with idempotency key
      const idemKey = uid('idem_p');
      const p1 = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/pause`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': idemKey },
        body: { expectedVersion: ver0, reason: 'Idem test' }
      });
      assert.equal(p1.status, 200);
      assert.equal(p1.json.campaign.clockPaused, true);

      // Identical replay -> 200 idempotentReplay: true
      const pReplay = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/pause`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': idemKey },
        body: { expectedVersion: ver0, reason: 'Idem test' }
      });
      assert.equal(pReplay.status, 200);
      assert.equal(pReplay.json.idempotentReplay, true);

      // Conflicting payload with same key -> 409 IDEMPOTENCY_CONFLICT
      const pConflict = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/pause`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': idemKey },
        body: { expectedVersion: ver0, reason: 'Different reason' }
      });
      assert.equal(pConflict.status, 409);
      assert.equal(pConflict.json.code, 'IDEMPOTENCY_CONFLICT');

      // Repeated pause with new key -> 409 ALREADY_PAUSED
      const pAgain = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/pause`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': uid('again_p') },
        body: { expectedVersion: p1.json.campaign.version }
      });
      assert.equal(pAgain.status, 409);
      assert.equal(pAgain.json.code, 'ALREADY_PAUSED');

      // Atomic rollback on injected pre-commit failure: state & audit must remain untouched
      const auditCountBefore = Number((await pool.query(`SELECT COUNT(*)::int AS c FROM admin_audit_log WHERE operation = 'admin.campaign.resume'`)).rows[0].c);
      await assert.rejects(
        () => setCampaignPauseState({
          pool,
          serverClock: clock,
          auth,
          admin: { accountId: admin1Id, username: ADMIN1_USER, sessionId: 'test_sess' },
          correlationId: 'corr_rollback_test',
          campaignId: SEED_CAMPAIGNS.alpha,
          targetPaused: false,
          expectedVersion: p1.json.campaign.version,
          reason: 'Should roll back',
          reauthPassword: ADMIN1_PASS,
          idempotencyKey: uid('rb_key'),
          injectFailureBeforeCommit: () => { throw new Error('INJECTED_PRE_COMMIT_FAILURE'); }
        }),
        /INJECTED_PRE_COMMIT_FAILURE/
      );
      const afterRb = await httpReq(baseUrl, 'GET', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}`, { cookie: adm.cookie });
      assert.equal(afterRb.json.campaign.clockPaused, true, 'Rolled-back resume must leave campaign paused');
      const auditCountAfter = Number((await pool.query(`SELECT COUNT(*)::int AS c FROM admin_audit_log WHERE operation = 'admin.campaign.resume'`)).rows[0].c);
      assert.equal(auditCountAfter, auditCountBefore, 'Rolled-back resume must NOT leave orphan audit row');

      // Resume cleanly, then race concurrent pause + scheduler.processDueJobsOnce()
      const resOk = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/resume`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': uid('res_race') },
        body: { expectedVersion: p1.json.campaign.version }
      });
      assert.equal(resOk.status, 200);
      const verRunning = resOk.json.campaign.version;

      virtualWallNow += 1000;
      const [racePause] = await Promise.all([
        httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/pause`, {
          cookie: adm.cookie,
          headers: { 'X-Idempotency-Key': uid('race_p') },
          body: { expectedVersion: verRunning }
        }),
        scheduler.processDueJobsOnce()
      ]);
      assert.equal(racePause.status, 200, 'Concurrent pause + scheduler tick must serialize without deadlock');
      // Restore alpha to running for clean subsequent test
      await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/resume`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': uid('res_clean') },
        body: { expectedVersion: racePause.json.campaign.version }
      });
    });

    // 14. ADM-01C: Service Health Diagnostics, Process-Local Labeling & Zero Secret Exposure
    await runTest('14. ADM-01C: diagnostics reports DB/worker/posture states accurately and exposes zero secrets', async () => {
      const adm = await signInAdmin(baseUrl, ADMIN1_USER, ADMIN1_PASS);
      assert.equal(adm.status, 200);

      // Scheduler is stopped on this test server -> workerState === 'stopped', overallStatus === 'degraded'
      const dStopped = await httpReq(baseUrl, 'GET', '/api/admin/diagnostics', { cookie: adm.cookie });
      assert.equal(dStopped.status, 200);
      assert.equal(dStopped.json.database.status, 'connected');
      assert.equal(dStopped.json.scheduler.processLocal, true);
      assert.equal(dStopped.json.scheduler.workerState, 'stopped');
      assert.equal(dStopped.json.overallStatus, 'degraded');

      // Start scheduler briefly and verify healthy posture
      scheduler.start();
      await scheduler.processDueJobsOnce();
      try {
        const dHealthy = await httpReq(baseUrl, 'GET', '/api/admin/diagnostics', { cookie: adm.cookie });
        assert.equal(dHealthy.status, 200);
        assert.equal(dHealthy.json.scheduler.workerState, 'healthy');
        assert.ok(['healthy', 'healthy_idle'].includes(dHealthy.json.overallStatus));
        assert.ok(dHealthy.json.scheduler.ticks >= 1);

        // Zero secrets, connection strings, or filesystem paths
        const raw = JSON.stringify(dHealthy.json);
        assert.equal(/postgres(ql)?:\/\//i.test(raw), false, 'Must never expose connection string');
        assert.equal(/G:\\Projects|C:\\Users/i.test(raw), false, 'Must never expose local filesystem paths');
        assert.equal(/password|secret|cookie|bearer/i.test(raw), false, 'Must never expose secret keys');
      } finally {
        scheduler.stop();
      }
    });

    // 15. AT-F04.2D.2: Independent Player vs Admin Session Channels, Token Substitution Denial & Stale-Tab Guard
    await runTest('15. AT-F04.2D.2: independent player/admin cookie channels, cross-channel token substitution rejected, logout isolation & 409 stale-tab guard', async () => {
      const pA = await signIn(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA.email, SEED_FIXTURE_ACCOUNTS.accountA.password);
      assert.equal(pA.status, 200);
      assert.ok(pA.cookie.includes('better-auth.session_token='), 'Player login must set better-auth.session_token');

      const adm = await signInAdmin(baseUrl, ADMIN1_USER, ADMIN1_PASS);
      assert.equal(adm.status, 200);
      assert.ok(adm.cookie.includes('aethelgard-admin.session_token='), 'Admin login must set isolated aethelgard-admin.session_token');

      // Cross-channel token substitution (renaming player cookie to admin cookie name or vice versa) MUST FAIL (401)!
      const renamedPlayerToAdmin = pA.cookie.replace('better-auth.session_token=', 'aethelgard-admin.session_token=');
      const sub1 = await httpReq(baseUrl, 'GET', '/api/admin/me', { cookie: renamedPlayerToAdmin });
      assert.equal(sub1.status, 401, 'Renamed player token must fail HMAC verification on admin channel');

      const renamedAdminToPlayer = adm.cookie.replace('aethelgard-admin.session_token=', 'better-auth.session_token=');
      const sub2 = await httpReq(baseUrl, 'GET', '/api/me/campaigns', { cookie: renamedAdminToPlayer });
      assert.equal(sub2.status, 401, 'Renamed admin token must fail HMAC verification on player channel');

      // Admin cookie alone cannot access player routes
      assert.equal((await httpReq(baseUrl, 'GET', '/api/me/campaigns', { cookie: adm.cookie })).status, 401);

      // Both cookies present concurrently in same browser jar -> both channels resolve their own distinct identities!
      const combinedJar = `${pA.cookie}; ${adm.cookie}`;
      const meBoth = await httpReq(baseUrl, 'GET', '/api/me/campaigns', { cookie: combinedJar });
      assert.equal(meBoth.status, 200);
      assert.equal(meBoth.json.user.email, SEED_FIXTURE_ACCOUNTS.accountA.email);
      const admBoth = await httpReq(baseUrl, 'GET', '/api/admin/me', { cookie: combinedJar });
      assert.equal(admBoth.status, 200);
      assert.equal(admBoth.json.admin.username, ADMIN1_USER);

      // Admin logout clears ONLY admin session; player session remains 200 OK!
      const admOut = await httpReq(baseUrl, 'POST', '/api/admin/auth/logout', { cookie: combinedJar, body: {} });
      assert.equal(admOut.status, 200);
      assert.equal((await httpReq(baseUrl, 'GET', '/api/admin/me', { cookie: adm.cookie })).status, 401, 'Revoked admin session must be 401');
      assert.equal((await httpReq(baseUrl, 'GET', '/api/me/campaigns', { cookie: pA.cookie })).status, 200, 'Player session must survive admin logout');

      // Stale-tab optimistic guard: wrong X-Aethelgard-Expected-Account -> 409 ACCOUNT_SESSION_MISMATCH
      const staleCmd = await httpReq(baseUrl, 'POST', `/api/campaigns/${SEED_CAMPAIGNS.alpha}/commands`, {
        cookie: pA.cookie,
        headers: { 'X-Aethelgard-Expected-Account': 'stale_other_account_id' },
        body: { idempotencyKey: 'stale_tab_k1', type: COMMAND_TYPES.QUEUE_BUILDING, scope: { cityId: 'city_a1' }, payload: { cityId: 'city_a1', plotIndex: 1, buildingId: 'hut' } }
      });
      assert.equal(staleCmd.status, 409, `Expected 409 ACCOUNT_SESSION_MISMATCH, got ${staleCmd.status}`);
      assert.equal(staleCmd.json.code, 'ACCOUNT_SESSION_MISMATCH');
    });

  } finally {
    await server.close();
  }

  console.log(`\n=== ADM-01B + ADM-01C Administration Authority Test Summary: ${passed}/${passed + failed} PASSED ===\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal ADM-01B test error:', err);
  process.exit(1);
});
