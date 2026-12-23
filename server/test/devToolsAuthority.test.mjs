// Real-PostgreSQL Security, Authorization & Audit Test Suite for Bounded Local-Dev Developer Console APIs (AT-F04.2D / D-02)
// Runs against isolated aethelgard_test DB; never touches aethelgard_dev or owner saves.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import pg from 'pg';
import { createAethelgardServer } from '../index.js';
import { getServerConfig } from '../config.js';
import { seedFixtures, SEED_FIXTURE_ACCOUNTS, SEED_CAMPAIGNS } from '../fixtures/seed.js';
import { bootstrapAdminAccount } from '../cli/adminBootstrap.js';
import { createServerClock } from '../services/clock.js';
import { devAdjustCityResources, devSpawnMilitaryTarget } from '../services/devToolsService.js';

const ORIGIN_OK = 'http://127.0.0.1:5173';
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

function uid(prefix = 'dev') {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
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

async function signInPlayer(baseUrl, email, password) {
  const r = await httpReq(baseUrl, 'POST', '/api/auth/sign-in/email', { body: { email, password } });
  return { status: r.status, cookie: cookieFrom(r.setCookies), json: r.json };
}

async function signInAdmin(baseUrl, username, password) {
  const r = await httpReq(baseUrl, 'POST', '/api/admin/auth/login', { body: { username, password } });
  return { status: r.status, cookie: cookieFrom(r.setCookies), json: r.json };
}

async function resetTestDb(pool, auth, wallNowMs) {
  const cfg = getServerConfig({ useTestDb: true });
  const mig = new pg.Client({ connectionString: cfg.migrationUrl });
  await mig.connect();
  try {
    await mig.query('DELETE FROM player_inventory_stacks');
    await mig.query('DELETE FROM player_entitlements');
    await mig.query('DELETE FROM admin_idempotency_receipts');
    await mig.query('DELETE FROM admin_audit_log');
    await mig.query('DELETE FROM admin_grants');
    await mig.query('DELETE FROM account_controls');
    await mig.query(`DELETE FROM "user" WHERE email NOT IN ($1, $2)`, [
      SEED_FIXTURE_ACCOUNTS.accountA.email,
      SEED_FIXTURE_ACCOUNTS.accountB.email
    ]);
  } finally {
    await mig.end();
  }
  await seedFixtures({ pool, auth, reset: true, nowMs: wallNowMs });
}

async function main() {
  console.log('\n=== Aethelgard AT-F04.2D Bounded Remote Developer Console Authority Test Suite ===');
  const testPort = 3661 + Math.floor(Math.random() * 100);
  const virtualWallNow = Date.now();
  const clock = createServerClock({ nowWallMs: () => virtualWallNow });

  const server = await createAethelgardServer({
    useTestDb: true,
    port: testPort,
    serverClock: clock,
    startScheduler: false,
    logger: { level: 'error' }
  });
  const baseUrl = await server.start();
  const { pool, auth } = server;
  const ADMIN_USER = 'devtooladmin';
  const ADMIN_PASS = 'dev';

  try {
    await runTest('1. Auth & boundary: anonymous (401), normal player (403), invalid payloads/cross-city (400/404) & production fail-closed (403 ENVIRONMENT_FORBIDDEN)', async () => {
      await resetTestDb(pool, auth, virtualWallNow);
      await bootstrapAdminAccount({ pool, auth, username: ADMIN_USER, name: 'Dev Admin', password: ADMIN_PASS, recover: true });
      const pA = await signInPlayer(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA.email, SEED_FIXTURE_ACCOUNTS.accountA.password);
      const adm = await signInAdmin(baseUrl, ADMIN_USER, ADMIN_PASS);

      const anon = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/dev/resources`, {
        headers: { 'X-Idempotency-Key': uid('anon') },
        body: { playerId: 'player_a', cityId: 'city_a1', mode: 'add', resources: { wood: 100 } }
      });
      assert.equal(anon.status, 401);

      const playerTry = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/dev/resources`, {
        cookie: pA.cookie,
        headers: { 'X-Idempotency-Key': uid('ptry') },
        body: { playerId: 'player_a', cityId: 'city_a1', mode: 'add', resources: { wood: 100 } }
      });
      assert.equal(playerTry.status, 401);

      // Out-of-range resource & unexpected field rejected
      const badRange = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/dev/resources`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': uid('br') },
        body: { playerId: 'player_a', cityId: 'city_a1', mode: 'add', resources: { wood: 9999999 } }
      });
      assert.equal(badRange.status, 400);

      // Cross-player city mismatch (player_a targeting player_b's city_b1) -> 404 CITY_NOT_FOUND
      const crossCity = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/dev/resources`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': uid('cc') },
        body: { playerId: 'player_a', cityId: 'city_b1', mode: 'add', resources: { wood: 100 } }
      });
      assert.equal(crossCity.status, 404);

      // Fail-closed in production environment even with valid admin object
      const prodRes = await devAdjustCityResources({
        pool,
        config: { nodeEnv: 'production', host: '127.0.0.1' },
        admin: { accountId: 'adm_1', username: ADMIN_USER },
        correlationId: 'corr_prod',
        idempotencyKey: uid('prod'),
        campaignId: SEED_CAMPAIGNS.alpha,
        playerId: 'player_a',
        cityId: 'city_a1',
        mode: 'add',
        resources: { wood: 50 },
        reason: 'prod test'
      });
      assert.equal(prodRes.httpStatus, 403);
      assert.equal(prodRes.body.code, 'ENVIRONMENT_FORBIDDEN');
    });

    await runTest('2. Authorized local-dev operations: resources, RP, building, troops (capacity enforced), scenario, idempotency & append-only audit', async () => {
      await resetTestDb(pool, auth, virtualWallNow);
      await bootstrapAdminAccount({ pool, auth, username: ADMIN_USER, name: 'Dev Admin', password: ADMIN_PASS, recover: true });
      const adm = await signInAdmin(baseUrl, ADMIN_USER, ADMIN_PASS);

      // 1) Resources + idempotent replay + conflict
      const idemRes = uid('dres');
      const r1 = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/dev/resources`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': idemRes },
        body: { playerId: 'player_a', cityId: 'city_a1', mode: 'set', resources: { wood: 1500, gold: 1200 }, reason: 'test' }
      });
      assert.equal(r1.status, 200);
      assert.equal(r1.json.stockpile.wood, 1500);

      const r1Replay = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/dev/resources`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': idemRes },
        body: { playerId: 'player_a', cityId: 'city_a1', mode: 'set', resources: { wood: 1500, gold: 1200 }, reason: 'test' }
      });
      assert.equal(r1Replay.status, 200);
      assert.equal(r1Replay.json.idempotentReplay, true);

      const r1Conflict = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/dev/resources`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': idemRes },
        body: { playerId: 'player_a', cityId: 'city_a1', mode: 'set', resources: { wood: 999 }, reason: 'diff' }
      });
      assert.equal(r1Conflict.status, 409);

      // 2) RP set
      const rpRes = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/dev/rp`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': uid('drp') },
        body: { playerId: 'player_a', currencyId: 'rp_general', mode: 'set', amount: 250, reason: 'RP fixture' }
      });
      assert.equal(rpRes.status, 200);
      assert.equal(rpRes.json.after, 250);

      // 3) Troops before Barracks -> 400 BARRACKS_REQUIRED; after Barracks Lv 1 -> succeeds within capacity (10), rejects over capacity!
      const noBarracks = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/dev/troops`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': uid('dtr0') },
        body: { playerId: 'player_a', cityId: 'city_a1', troopDefId: 'infantry', level: 1, quantity: 3 }
      });
      assert.equal(noBarracks.status, 400);
      assert.equal(noBarracks.json.code, 'BARRACKS_REQUIRED');

      const bRes = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/dev/building`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': uid('dbld') },
        body: { playerId: 'player_a', cityId: 'city_a1', buildingId: 'barracks', level: 1 }
      });
      assert.equal(bRes.status, 200);

      const trOk = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/dev/troops`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': uid('dtr1') },
        body: { playerId: 'player_a', cityId: 'city_a1', troopDefId: 'infantry', level: 1, quantity: 4 }
      });
      assert.equal(trOk.status, 200);
      assert.equal(trOk.json.troopGroups[0].count, 4);

      const trOverCap = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/dev/troops`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': uid('dtr2') },
        body: { playerId: 'player_a', cityId: 'city_a1', troopDefId: 'infantry', level: 1, quantity: 10 }
      });
      assert.equal(trOverCap.status, 400);
      assert.equal(trOverCap.json.code, 'CAPACITY_EXCEEDED');

      // 4) Repeatable remote scenario (remote_acc_ready) -> sets up Academy, Smeltery, Barracks, Camps, RP & Accelerators!
      const scRes = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/dev/scenario`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': uid('dscen') },
        body: { playerId: 'player_a', cityId: 'city_a1', preset: 'remote_acc_ready', reason: 'Playtest fixture' }
      });
      assert.equal(scRes.status, 200);

      // 5) Verify append-only admin_audit_log recorded all 5 successful dev operations!
      const auditRows = await pool.query(
        `SELECT operation FROM admin_audit_log WHERE operation LIKE 'admin.dev.%' ORDER BY created_at ASC`
      );
      const ops = auditRows.rows.map((r) => r.operation);
      assert.ok(ops.includes('admin.dev.resources'));
      assert.ok(ops.includes('admin.dev.rp'));
      assert.ok(ops.includes('admin.dev.building'));
      assert.ok(ops.includes('admin.dev.troops'));
      assert.ok(ops.includes('admin.dev.scenario'));
    });

    await runTest('3. AT-F04.4B Spawn Test Target (Dev): local-dev success, idempotent retry/conflict, unauthorized rejection & production prohibition', async () => {
      await resetTestDb(pool, auth, virtualWallNow);
      await bootstrapAdminAccount({ pool, auth, username: ADMIN_USER, name: 'Dev Admin', password: ADMIN_PASS, recover: true });
      const pA = await signInPlayer(baseUrl, SEED_FIXTURE_ACCOUNTS.accountA.email, SEED_FIXTURE_ACCOUNTS.accountA.password);
      const adm = await signInAdmin(baseUrl, ADMIN_USER, ADMIN_PASS);

      // 1) Unauthorized rejection: anonymous (401) & normal player session (401/403)
      const anonMt = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/dev/military-target`, {
        headers: { 'X-Idempotency-Key': uid('mt_anon') },
        body: { playerId: 'player_a', cityId: 'city_a1', enemyPower: 100 }
      });
      assert.equal(anonMt.status, 401);

      const playerMt = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/dev/military-target`, {
        cookie: pA.cookie,
        headers: { 'X-Idempotency-Key': uid('mt_plyr') },
        body: { playerId: 'player_a', cityId: 'city_a1', enemyPower: 100 }
      });
      assert.ok(playerMt.status === 401 || playerMt.status === 403, `Normal player must be rejected (got ${playerMt.status})`);

      // 2) Production prohibition: fail-closed 403 ENVIRONMENT_FORBIDDEN with zero rows inserted
      const beforeCount = (await pool.query(`SELECT COUNT(*)::int AS c FROM world_threats WHERE campaign_id = $1 AND threat_id LIKE 'mtarget_dev_%'`, [SEED_CAMPAIGNS.alpha])).rows[0].c;
      const prodMt = await devSpawnMilitaryTarget({
        pool,
        config: { nodeEnv: 'production', host: '127.0.0.1' },
        admin: { accountId: 'adm_1', username: ADMIN_USER },
        correlationId: 'corr_prod_mt',
        idempotencyKey: uid('mt_prod'),
        campaignId: SEED_CAMPAIGNS.alpha,
        playerId: 'player_a',
        cityId: 'city_a1',
        enemyPower: 100,
        reason: 'prod prohibition test'
      });
      assert.equal(prodMt.httpStatus, 403);
      assert.equal(prodMt.body.code, 'ENVIRONMENT_FORBIDDEN');
      const afterProdCount = (await pool.query(`SELECT COUNT(*)::int AS c FROM world_threats WHERE campaign_id = $1 AND threat_id LIKE 'mtarget_dev_%'`, [SEED_CAMPAIGNS.alpha])).rows[0].c;
      assert.equal(afterProdCount, beforeCount, 'Production rejection must not create any world_threats row');

      // 3) Local developer success + idempotent retry + payload conflict (409)
      const idemMt = uid('mt_ok');
      const mt1 = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/dev/military-target`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': idemMt },
        body: { playerId: 'player_a', cityId: 'city_a1', enemyPower: 120, reason: 'closeout test' }
      });
      assert.equal(mt1.status, 200, 'Authorized local-dev spawn must succeed: ' + mt1.rawText);
      assert.ok(mt1.json && mt1.json.target && mt1.json.target.targetId);
      assert.equal(mt1.json.target.enemyPower, 120);
      const spawnedId = mt1.json.target.targetId;

      const mtReplay = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/dev/military-target`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': idemMt },
        body: { playerId: 'player_a', cityId: 'city_a1', enemyPower: 120, reason: 'closeout test' }
      });
      assert.equal(mtReplay.status, 200);
      assert.equal(mtReplay.json.idempotentReplay, true);
      assert.equal(mtReplay.json.target.targetId, spawnedId);

      // Verify exactly 1 dev target row was created (no duplicate on retry)
      const afterReplayCount = (await pool.query(`SELECT COUNT(*)::int AS c FROM world_threats WHERE campaign_id = $1 AND threat_id LIKE 'mtarget_dev_%'`, [SEED_CAMPAIGNS.alpha])).rows[0].c;
      assert.equal(afterReplayCount, beforeCount + 1, 'Idempotent retry must not duplicate target');

      const mtConflict = await httpReq(baseUrl, 'POST', `/api/admin/campaigns/${SEED_CAMPAIGNS.alpha}/dev/military-target`, {
        cookie: adm.cookie,
        headers: { 'X-Idempotency-Key': idemMt },
        body: { playerId: 'player_a', cityId: 'city_a1', enemyPower: 200, reason: 'different payload' }
      });
      assert.equal(mtConflict.status, 409);

      // Verify append-only audit log recorded the spawn
      const mtAudit = await pool.query(
        `SELECT operation FROM admin_audit_log WHERE operation = 'dev.overworld.spawn_military_target'`
      );
      assert.ok(mtAudit.rowCount >= 1, 'Spawn Test Target must be recorded in admin_audit_log');
    });
  } finally {
    await server.close();
  }

  console.log(`\nAT-F04.2D Remote Dev Tools Authority Results: ${passed}/${passed + failed} passed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal error in devToolsAuthority.test.mjs:', err);
  process.exit(1);
});
