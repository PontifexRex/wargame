// Shared Real-PostgreSQL Authority Test Harness
// Eliminates boilerplate & signature drift across server/test/*Authority.test.mjs suites.
// Always targets isolated aethelgard_test (never aethelgard_dev).

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { getServerConfig } from '../../config.js';
import { createDbPool } from '../../db/pool.js';
import { runMigrations } from '../../db/migrate.js';
import { createAuthInstance } from '../../auth/auth.js';
import { seedFixtures, SEED_FIXTURE_ACCOUNTS, SEED_CAMPAIGNS } from '../../fixtures/seed.js';
import { bootstrapAdminAccount } from '../../cli/adminBootstrap.js';
import { createAethelgardServer } from '../../index.js';
import { createServerClock } from '../../services/clock.js';
import { createDurableSchedulerWorker } from '../../services/schedulerWorker.js';
import { OVERWORLD_TERRAIN_DEFS } from '../../../src/wargame/data/terrain.js';
import { getHexDistance } from '../../../src/wargame/engine/hexSpatial.js';

export { SEED_FIXTURE_ACCOUNTS, SEED_CAMPAIGNS };

export function extractCookie(setCookieHeader, namePrefix) {
  const arr = Array.isArray(setCookieHeader) ? setCookieHeader : (setCookieHeader ? [setCookieHeader] : []);
  for (const c of arr) {
    const part = String(c).split(';')[0].trim();
    if (part.startsWith(namePrefix + '=')) return part;
  }
  return null;
}

export function findPassableHexNear(ow, cx, cy, minDist, maxDist, avoidSet) {
  const avoid = avoidSet || new Set();
  for (let r = minDist; r <= maxDist; r++) {
    for (let y = 1; y < ow.height - 1; y++) {
      for (let x = 1; x < ow.width - 1; x++) {
        if (getHexDistance(cx, cy, x, y) !== r) continue;
        if (avoid.has(x + ',' + y)) continue;
        const tId = ow.tiles[y] && ow.tiles[y][x];
        const tDef = OVERWORLD_TERRAIN_DEFS[tId];
        if (tDef && tDef.passable) return { x, y };
      }
    }
  }
  return null;
}

export function sumTroops(groups, troopDefId, level) {
  let s = 0;
  for (const g of (groups || [])) {
    if (!g) continue;
    if (troopDefId && g.troopDefId !== troopDefId) continue;
    if (level !== undefined && Number(g.level || 1) !== level) continue;
    s += Math.max(0, Number(g.count || 0));
  }
  return s;
}

export async function bootAuthorityTestEnv(opts = {}) {
  const maxPool = Number(opts.maxPool || 8);
  const pollMs = Number(opts.pollMs || 1000);
  const origin = opts.origin || 'http://127.0.0.1:5173';
  const adminUsername = opts.adminUsername || 'harness_test_admin';
  const adminPassword = opts.adminPassword || 'AdminTestPassword123!';
  const adminName = opts.adminName || 'Harness Test Admin';

  const cfg = getServerConfig({ useTestDb: true });
  await runMigrations({ useTestDb: true });

  const { pool } = createDbPool(cfg.databaseUrl, { max: maxPool });
  const auth = createAuthInstance({ pool, config: cfg });

  let virtualWallMs = typeof opts.initialWallMs === 'number' ? opts.initialWallMs : (Date.now() + 60_000);
  const clock = Object.assign(createServerClock(() => virtualWallMs), {
    getWallMs() { return virtualWallMs; },
    setWallMs(ms) { virtualWallMs = Number(ms); return virtualWallMs; },
    advanceWallMs(deltaMs) { virtualWallMs += Number(deltaMs || 0); return virtualWallMs; }
  });

  if (opts.seed !== false) {
    await seedFixtures({ pool, auth, reset: true });
  }

  if (opts.bootstrapAdmin !== false) {
    await bootstrapAdminAccount({
      pool,
      auth,
      config: cfg,
      username: adminUsername,
      password: adminPassword,
      name: adminName
    });
  }

  const serverBundle = await createAethelgardServer({
    config: cfg,
    pool,
    auth,
    serverClock: clock,
    enableScheduler: false,
    logger: false
  });
  const server = serverBundle.fastify;
  const worker = createDurableSchedulerWorker({ pool, serverClock: clock, pollMs });

  async function signInPlayer(emailOrAccount, maybePassword) {
    const email = typeof emailOrAccount === 'object' && emailOrAccount ? emailOrAccount.email : emailOrAccount;
    const password = typeof emailOrAccount === 'object' && emailOrAccount ? emailOrAccount.password : maybePassword;
    const res = await server.inject({
      method: 'POST',
      url: '/api/auth/sign-in/email',
      headers: { 'content-type': 'application/json', origin },
      payload: { email, password }
    });
    assert.equal(res.statusCode, 200, `Player sign-in failed for ${email}: ${res.body}`);
    const cookie = extractCookie(res.headers['set-cookie'], 'better-auth.session_token');
    assert.ok(cookie, 'Session cookie missing');
    return cookie;
  }

  async function signInAdmin(username = adminUsername, password = adminPassword) {
    const res = await server.inject({
      method: 'POST',
      url: '/api/admin/auth/login',
      headers: { 'content-type': 'application/json', origin },
      payload: { username, password }
    });
    assert.equal(res.statusCode, 200, `Admin sign-in failed: ${res.body}`);
    const cookie = extractCookie(res.headers['set-cookie'], 'aethelgard-admin.session_token');
    assert.ok(cookie, 'Admin cookie missing');
    return cookie;
  }

  async function sendCmd(cookie, campaignId, { type, scope = {}, payload = {}, idempotencyKey }) {
    const res = await server.inject({
      method: 'POST',
      url: `/api/campaigns/${campaignId}/commands`,
      headers: {
        'content-type': 'application/json',
        cookie,
        origin
      },
      payload: {
        idempotencyKey: idempotencyKey || ('key_' + crypto.randomBytes(6).toString('hex')),
        type,
        scope,
        payload
      }
    });
    return { status: res.statusCode, body: JSON.parse(res.body) };
  }

  async function close() {
    await serverBundle.close();
    await pool.end();
  }

  return {
    cfg,
    pool,
    auth,
    serverBundle,
    server,
    worker,
    clock,
    signInPlayer,
    signInAdmin,
    sendCmd,
    findPassableHexNear,
    sumTroops,
    extractCookie,
    close
  };
}
