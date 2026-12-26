// Authoritative Fastify HTTP Routes (MCF-03 / AT-F04.1)
// Mounts Better Auth (/api/auth/*), strict CSRF/Origin checks, health/readiness,
// scoped owned-city projections, allowlisted construction command dispatch, and recipient-scoped event polling.

import { resolveAuthenticatedSession } from '../auth/auth.js';
import {
  executeAuthoritativeCommand,
  reconcileOverduePlayerJobsInUnitOfWork,
  persistUnitOfWorkChanges
} from '../services/commandExecutor.js';
import { hydrateScopedUnitOfWork } from '../services/hydration.js';
import { projectCityView, projectOwnedCitiesSummary, projectPlayerInventory, projectPlayerProgressionSummary } from '../../src/core/stateProjection.js';
import { computePlayerAcademyRpPerSec } from '../../src/wargame/data/buildings.js';
import { PROTOTYPE_RESEARCH_ITEMS } from '../../src/progression/researchCatalog.js';
import { ACTOR_ROLES, createTrustedExecutionContext } from '../../src/core/commandContract.js';
import { registerAdminRoutes } from './adminApi.js';
import { buildAuthoritativeOverworldProjection } from '../services/worldService.js';
import { evaluatePlayerTasksInTx } from '../services/taskService.js';
import { reconcileDueMarchJobsInTx, UNIT_MARCH_STEP_JOB_TYPE } from '../services/overworldMovementService.js';
import { ARMY_OBJECTIVE_JOB_TYPE } from '../services/armyService.js';
import {
  reconcileDueExpansionJobsInTx,
  buildPlayerExpansionSummaryFromRows,
  SETTLER_RECRUIT_JOB_TYPE,
  CITY_ESTABLISHMENT_JOB_TYPE
} from '../services/expansionService.js';
import {
  HERO_RECRUIT_JOB_TYPE,
  hydrateHeroRow,
  hydratePartyRow
} from '../services/heroService.js';
import {
  listActivePracticeSessions,
  executePracticeAction
} from '../services/practiceSessionService.js';

const ALLOWED_PUBLIC_AUTH_ROUTES = new Set([
  'POST /api/auth/sign-in/email',
  'POST /api/auth/sign-out',
  'GET /api/auth/get-session'
]);

function _extractRequestOrigin(req) {
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.trim()) return origin.trim();
  const referer = req.headers.referer;
  if (typeof referer === 'string' && referer.trim()) {
    try {
      return new URL(referer).origin;
    } catch (_e) {
      return '';
    }
  }
  return '';
}

function _createSimpleRateLimiter(windowMs, maxRequests) {
  const buckets = new Map();
  return function checkRateLimit(key) {
    const now = Date.now();
    let entry = buckets.get(key);
    if (!entry || now - entry.windowStart >= windowMs) {
      entry = { windowStart: now, count: 0 };
      buckets.set(key, entry);
    }
    entry.count += 1;
    if (buckets.size > 2000) {
      for (const [k, v] of buckets.entries()) {
        if (now - v.windowStart >= windowMs) buckets.delete(k);
      }
    }
    return entry.count <= maxRequests;
  };
}

async function _loadAndReconcilePlayerSnapshot({ pool, serverClock, campaignId, accountId, maxRetries = 3 }) {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Lock player row first (matches commandExecutor & schedulerWorker lock order)
      const pRes = await client.query(
        `SELECT * FROM campaign_players WHERE campaign_id = $1 AND account_id = $2 FOR UPDATE`,
        [campaignId, accountId]
      );
      if (pRes.rowCount === 0 || pRes.rows[0].status !== 'active') {
        await client.query('ROLLBACK');
        return { ok: false, httpStatus: 403, code: 'UNAUTHORIZED_SCOPE', reason: 'No active campaign membership.' };
      }
      const playerRow = pRes.rows[0];
      const campRes = await client.query('SELECT * FROM campaigns WHERE campaign_id = $1 FOR SHARE', [campaignId]);
      if (campRes.rowCount === 0) {
        await client.query('ROLLBACK');
        return { ok: false, httpStatus: 403, code: 'UNAUTHORIZED_SCOPE', reason: 'Campaign not accessible.' };
      }
      const campaignRow = campRes.rows[0];
      const citiesRes = await client.query(
        `SELECT * FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC FOR UPDATE`,
        [campaignId, playerRow.player_id]
      );
      const heroesRes = await client.query(
        `SELECT * FROM player_heroes WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY hero_id ASC FOR UPDATE`,
        [campaignId, playerRow.player_id]
      );
      const partiesRes = await client.query(
        `SELECT * FROM player_parties WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY party_id ASC FOR UPDATE`,
        [campaignId, playerRow.player_id]
      );
      const invRes = await client.query(
        `SELECT * FROM player_inventory_stacks WHERE campaign_id = $1 AND player_id = $2 ORDER BY item_key ASC FOR UPDATE`,
        [campaignId, playerRow.player_id]
      );
      const entRes = await client.query(
        `SELECT * FROM player_entitlements WHERE campaign_id = $1 AND player_id = $2`,
        [campaignId, playerRow.player_id]
      );
      const jobsRes = await client.query(
        `SELECT * FROM scheduled_jobs
         WHERE campaign_id = $1 AND owner_player_id = $2 AND status = 'pending'
           AND job_type NOT IN ($3, $4, $5, $6, $7)
         ORDER BY due_sim_time_ms ASC, seq ASC
         FOR UPDATE`,
        [campaignId, playerRow.player_id, UNIT_MARCH_STEP_JOB_TYPE, ARMY_OBJECTIVE_JOB_TYPE, SETTLER_RECRUIT_JOB_TYPE, CITY_ESTABLISHMENT_JOB_TYPE, HERO_RECRUIT_JOB_TYPE]
      );

      const wallNowMs = serverClock.nowWallMs();
      const simTimeMs = serverClock.computeCampaignSimTimeMs(campaignRow, wallNowMs);
      if (!campaignRow.clock_paused) {
        await reconcileDueMarchJobsInTx(client, {
          campaignRow,
          playerRow,
          cityRows: citiesRes.rows,
          simTimeMs
        });
      }
      const activeUnitsRes = await client.query(
        `SELECT * FROM world_units
         WHERE campaign_id = $1 AND owner_player_id = $2
           AND alive = TRUE
           AND ((unit_type = 'army' AND reintegrated = FALSE) OR unit_type = 'hero_party')
         ORDER BY unit_id ASC`,
        [campaignId, playerRow.player_id]
      );
      const activeArmyRows = activeUnitsRes.rows.filter((u) => u && u.unit_type === 'army');
      const activeHeroPartyRows = activeUnitsRes.rows.filter((u) => u && u.unit_type === 'hero_party');
      const uow = hydrateScopedUnitOfWork({
        campaignRow,
        playerRow,
        cityRows: citiesRes.rows,
        pendingJobRows: jobsRes.rows,
        inventoryRows: invRes.rows,
        entitlementRows: entRes.rows,
        activeArmyRows,
        heroRows: heroesRes.rows,
        partyRows: partiesRes.rows,
        activeHeroPartyRows,
        simTimeMs,
        wallNowMs
      });

      let playerVersion = Number(playerRow.version || 1);
      let lastEventSeq = Math.max(0, Number(playerRow.next_event_seq || 1) - 1);
      let catchUpPending = false;
      let effectiveSimTimeMs = simTimeMs;
      const cityVersions = {};
      for (let i = 0; i < citiesRes.rows.length; i++) {
        cityVersions[citiesRes.rows[i].city_id] = Number(citiesRes.rows[i].version || 1);
      }

      if (!campaignRow.clock_paused) {
        const dueRes = reconcileOverduePlayerJobsInUnitOfWork(uow, simTimeMs);
        catchUpPending = !dueRes.reachedTarget;
        effectiveSimTimeMs = dueRes.finalSimTimeMs;
        if (dueRes.didMutate) {
          const persisted = await persistUnitOfWorkChanges(client, {
            campaignId,
            playerRow,
            cityRows: citiesRes.rows,
            heroRows: heroesRes.rows,
            uow,
            completedJobIds: dueRes.completedJobIds
          });
          playerVersion = persisted.playerVersion;
          lastEventSeq = persisted.lastEventSeq;
          Object.assign(cityVersions, persisted.cityVersions);
          const refreshedPlayer = await client.query(
            'SELECT * FROM campaign_players WHERE campaign_id = $1 AND player_id = $2 FOR UPDATE',
            [campaignId, playerRow.player_id]
          );
          if (refreshedPlayer.rowCount > 0) Object.assign(playerRow, refreshedPlayer.rows[0]);
        }
        if (catchUpPending) {
          await client.query('COMMIT');
          return {
            ok: false,
            httpStatus: 409,
            code: 'CATCHUP_IN_PROGRESS',
            reason: 'Campaign economy catch-up batch persisted; retry request to complete reconciliation.',
            data: { reconciledUpToSimMs: effectiveSimTimeMs, targetSimTimeMs: simTimeMs }
          };
        }
        // Reconcile any due settler recruitment / city establishment jobs on read too
        const freshCitiesForExp = dueRes.didMutate
          ? (await client.query('SELECT * FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC FOR UPDATE', [campaignId, playerRow.player_id])).rows
          : citiesRes.rows;
        const expDueRes = await reconcileDueExpansionJobsInTx(client, {
          campaignRow,
          playerRow,
          cityRows: freshCitiesForExp,
          simTimeMs
        });
        if (expDueRes && expDueRes.didMutate) {
          const reloadedCities = await client.query('SELECT * FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC', [campaignId, playerRow.player_id]);
          const reloadedPlayer = await client.query('SELECT * FROM campaign_players WHERE campaign_id = $1 AND player_id = $2', [campaignId, playerRow.player_id]);
          const reloadedHeroes = await client.query('SELECT * FROM player_heroes WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY hero_id ASC', [campaignId, playerRow.player_id]);
          const reloadedParties = await client.query('SELECT * FROM player_parties WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY party_id ASC', [campaignId, playerRow.player_id]);
          const reloadedUnits = await client.query(
            `SELECT * FROM world_units
             WHERE campaign_id = $1 AND owner_player_id = $2 AND alive = TRUE
               AND ((unit_type = 'army' AND reintegrated = FALSE) OR unit_type = 'hero_party')
             ORDER BY unit_id ASC`,
            [campaignId, playerRow.player_id]
          );
          const reloadedJobs = await client.query(
            `SELECT * FROM scheduled_jobs
             WHERE campaign_id = $1 AND owner_player_id = $2 AND status = 'pending'
               AND job_type NOT IN ($3, $4, $5, $6, $7)
             ORDER BY due_sim_time_ms ASC, seq ASC`,
            [campaignId, playerRow.player_id, UNIT_MARCH_STEP_JOB_TYPE, ARMY_OBJECTIVE_JOB_TYPE, SETTLER_RECRUIT_JOB_TYPE, CITY_ESTABLISHMENT_JOB_TYPE, HERO_RECRUIT_JOB_TYPE]
          );
          const pLatest = reloadedPlayer.rows[0] || playerRow;
          Object.assign(playerRow, pLatest);
          const freshUow = hydrateScopedUnitOfWork({
            campaignRow,
            playerRow: pLatest,
            cityRows: reloadedCities.rows,
            pendingJobRows: reloadedJobs.rows,
            inventoryRows: invRes.rows,
            entitlementRows: entRes.rows,
            activeArmyRows: reloadedUnits.rows.filter((u) => u && u.unit_type === 'army'),
            heroRows: reloadedHeroes.rows,
            partyRows: reloadedParties.rows,
            activeHeroPartyRows: reloadedUnits.rows.filter((u) => u && u.unit_type === 'hero_party'),
            simTimeMs,
            wallNowMs
          });
          Object.assign(uow, freshUow);
          playerVersion = Number(pLatest.version || playerVersion);
          lastEventSeq = Math.max(0, Number(pLatest.next_event_seq || 1) - 1);
          for (const rc of reloadedCities.rows) {
            cityVersions[rc.city_id] = Number(rc.version || 1);
          }
        }
      }

      const finalCitiesRes = await client.query('SELECT * FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC', [campaignId, playerRow.player_id]);
      const finalUnitsRes = await client.query('SELECT * FROM world_units WHERE campaign_id = $1 AND owner_player_id = $2 AND alive = TRUE ORDER BY unit_id ASC', [campaignId, playerRow.player_id]);
      const taskEval = await evaluatePlayerTasksInTx(client, {
        campaignId,
        playerRow,
        cityRows: finalCitiesRes.rows,
        simTimeMs: effectiveSimTimeMs,
        persistIfDirty: true,
        emitEvents: false
      });
      if (taskEval.dirty) {
        playerVersion += 1;
      }
      const expansionSummary = buildPlayerExpansionSummaryFromRows({
        campaignRow,
        playerRow,
        cityRows: finalCitiesRes.rows,
        unitRows: finalUnitsRes.rows,
        simTimeMs: effectiveSimTimeMs
      });

      await client.query('COMMIT');
      return {
        ok: true,
        uow,
        playerId: playerRow.player_id,
        simTimeMs: effectiveSimTimeMs,
        targetSimTimeMs: simTimeMs,
        catchUpPending,
        clockPaused: Boolean(campaignRow.clock_paused),
        playerVersion,
        cityVersions,
        lastEventSeq,
        expansionSummary,
        tasks: taskEval.tasksMap,
        playerStats: playerRow.player_stats || {},
        realmStockpile: playerRow.realm_stockpile || {},
        heroes: Array.isArray(uow.state.world.heroes) ? uow.state.world.heroes : [],
        parties: Array.isArray(uow.state.world.parties) ? uow.state.world.parties : [],
        roster: uow.state.world.roster || { maxHeroes: 3, overallLeaderHeroId: null }
      };
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch (_rb) {}
      if (err && (err.code === '40001' || err.code === '40P01') && attempt < maxRetries) {
        const jitterMs = 15 + Math.floor(Math.random() * 35) * (attempt + 1);
        await new Promise((r) => setTimeout(r, jitterMs));
        continue;
      }
      throw err;
    } finally {
      client.release();
    }
  }
}

export function registerApiRoutes(fastify, { pool, auth, adminAuth, config, serverClock, scheduler }) {
  const allowedOriginSet = new Set(config.allowedOrigins || []);
  const checkCommandRate = _createSimpleRateLimiter(60_000, config.commandRateLimitPerMin || 240);
  const checkAuthRate = _createSimpleRateLimiter(60_000, config.authRateLimitPerMin || 60);

  // Optimistic stale-tab / account-switch guard (AT-F04.2D.2):
  // Server ALWAYS resolves identity from the verified session cookie; optional expected headers
  // only reject stale tabs whose active session has changed in another tab.
  function _checkExpectedAccountHeader(req, reply, authRes) {
    const expAcc = typeof req.headers['x-aethelgard-expected-account'] === 'string'
      ? req.headers['x-aethelgard-expected-account'].trim()
      : '';
    if (expAcc && expAcc !== authRes.accountId) {
      reply.code(409).send({
        ok: false,
        code: 'ACCOUNT_SESSION_MISMATCH',
        reason: 'Active browser account changed in another tab or window. Reload or re-sync before continuing.'
      });
      return false;
    }
    return true;
  }

  // Strict CORS header handling (no wildcard with credentials)
  fastify.addHook('onRequest', async (req, reply) => {
    const origin = req.headers.origin;
    if (origin && allowedOriginSet.has(origin)) {
      reply.header('Access-Control-Allow-Origin', origin);
      reply.header('Access-Control-Allow-Credentials', 'true');
      reply.header('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
      reply.header('Access-Control-Allow-Headers', 'Content-Type, X-Aethelgard-CSRF, X-Idempotency-Key, X-Correlation-Id, X-Aethelgard-Expected-Account, X-Aethelgard-Expected-Player');
      reply.header('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
      if (origin && !allowedOriginSet.has(origin)) {
        return reply.code(403).send({ ok: false, code: 'CSRF_ORIGIN_REJECTED', reason: 'Origin not allowed.' });
      }
      return reply.code(204).send();
    }
  });

  // CSRF / Origin enforcement on all state-changing API routes
  fastify.addHook('preHandler', async (req, reply) => {
    const method = req.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;
    const reqOrigin = _extractRequestOrigin(req);
    if (!reqOrigin || !allowedOriginSet.has(reqOrigin)) {
      return reply.code(403).send({
        ok: false,
        code: 'CSRF_ORIGIN_REJECTED',
        reason: 'Missing or disallowed Origin header on state-changing request.'
      });
    }
    if (req.url.startsWith('/api/campaigns/') || req.url.startsWith('/api/admin/') || req.url.startsWith('/api/auth/')) {
      const ct = String(req.headers['content-type'] || '').toLowerCase();
      const hasCsrfHeader = req.headers['x-aethelgard-csrf'] === '1';
      if (!ct.includes('application/json') && !hasCsrfHeader) {
        return reply.code(403).send({
          ok: false,
          code: 'CSRF_HEADER_REQUIRED',
          reason: 'State-changing API requests require application/json or X-Aethelgard-CSRF.'
        });
      }
    }
  });

  // Better Auth mount (/api/auth/*) — strictly allowlisted routes only (ADM-01B)
  fastify.route({
    method: ['GET', 'POST'],
    url: '/api/auth/*',
    async handler(req, reply) {
      const pathname = String(req.url || '').split('?')[0].replace(/\/+$/, '');
      const routeKey = `${req.method.toUpperCase()} ${pathname}`;
      if (!ALLOWED_PUBLIC_AUTH_ROUTES.has(routeKey)) {
        return reply.code(403).send({
          ok: false,
          code: 'AUTH_ROUTE_DISABLED',
          reason: 'This authentication endpoint is disabled in the current local increment.'
        });
      }
      const clientKey = 'auth:' + (req.ip || 'local');
      if (!checkAuthRate(clientKey)) {
        return reply.code(429).send({ ok: false, code: 'RATE_LIMITED', reason: 'Too many authentication requests.' });
      }
      // Enforce account_controls on GET /api/auth/get-session (never return disabled session metadata)
      if (routeKey === 'GET /api/auth/get-session') {
        const activeSess = await resolveAuthenticatedSession(auth, req.headers, pool);
        if (!activeSess) {
          return reply.code(200).send(null);
        }
      }
      // Reject disabled accounts BEFORE Better Auth can mint a new session cookie
      let signInEmail = '';
      if (routeKey === 'POST /api/auth/sign-in/email' && req.body && typeof req.body === 'object' && typeof req.body.email === 'string') {
        signInEmail = req.body.email.trim().toLowerCase();
        if (signInEmail) {
          const disabledCheck = await pool.query(
            `SELECT ac.status
             FROM "user" u
             JOIN account_controls ac ON ac.account_id = u.id
             WHERE LOWER(u.email) = LOWER($1) AND ac.status = 'disabled'
             LIMIT 1`,
            [signInEmail]
          );
          if (disabledCheck.rowCount > 0) {
            return reply.code(403).send({
              ok: false,
              code: 'ACCOUNT_DISABLED',
              reason: 'This account has been disabled by an administrator.'
            });
          }
        }
      }
      try {
        const baseAuthUrl = config.betterAuthUrl || `http://${config.host}:${config.port}`;
        const url = new URL(req.url, baseAuthUrl);
        const headers = new Headers();
        for (const [key, value] of Object.entries(req.headers)) {
          if (value === undefined) continue;
          if (Array.isArray(value)) {
            value.forEach((v) => headers.append(key, v));
          } else {
            headers.set(key, String(value));
          }
        }
        const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
        const body = hasBody && req.body !== undefined
          ? (typeof req.body === 'string' ? req.body : JSON.stringify(req.body))
          : undefined;
        const webReq = new Request(url.toString(), {
          method: req.method,
          headers,
          body
        });
        const webRes = await auth.handler(webReq);

        // Post-sign-in TOCTOU guard: if account was disabled concurrently during scrypt verification, delete newly minted session
        if (routeKey === 'POST /api/auth/sign-in/email' && webRes.ok && signInEmail) {
          const postCheck = await pool.query(
            `SELECT u.id
             FROM "user" u
             JOIN account_controls ac ON ac.account_id = u.id
             WHERE LOWER(u.email) = LOWER($1) AND ac.status = 'disabled'
             LIMIT 1`,
            [signInEmail]
          );
          if (postCheck.rowCount > 0) {
            await pool.query('DELETE FROM "session" WHERE "userId" = $1', [postCheck.rows[0].id]);
            return reply.code(403).send({
              ok: false,
              code: 'ACCOUNT_DISABLED',
              reason: 'This account has been disabled by an administrator.'
            });
          }
        }

        reply.status(webRes.status);

        const setCookies = typeof webRes.headers.getSetCookie === 'function'
          ? webRes.headers.getSetCookie()
          : [];
        webRes.headers.forEach((value, key) => {
          if (key.toLowerCase() === 'set-cookie') return;
          reply.header(key, value);
        });
        if (setCookies.length > 0) {
          reply.header('set-cookie', setCookies);
        }
        const text = await webRes.text();
        return reply.send(text || null);
      } catch (err) {
        req.log.error({ err: { message: err && err.message } }, 'Better Auth handler error');
        return reply.code(500).send({ ok: false, code: 'AUTH_ERROR', reason: 'Authentication service error.' });
      }
    }
  });

  // Health & Readiness (zero secrets)
  fastify.get('/api/health', async () => {
    return {
      ok: true,
      service: 'aethelgard-authoritative-backend',
      milestone: 'MCF-03/AT-F04.1',
      status: 'up'
    };
  });

  fastify.get('/api/ready', async (_req, reply) => {
    try {
      await pool.query('SELECT 1');
      const m = scheduler ? scheduler.getMetrics() : null;
      return {
        ok: true,
        database: 'connected',
        scheduler: m ? {
          running: Boolean(m.running),
          ticks: Number(m.ticks || 0),
          jobsCompleted: Number(m.jobsCompleted || 0),
          lastLagMs: Number(m.lastLagMs || 0),
          maxLagMs: Number(m.maxLagMs || 0),
          hasErrors: Number(m.errors || 0) > 0
        } : { running: false }
      };
    } catch (_err) {
      return reply.code(503).send({
        ok: false,
        database: 'unavailable'
      });
    }
  });

  // List authenticated account's active campaigns
  fastify.get('/api/me/campaigns', async (req, reply) => {
    const authRes = await resolveAuthenticatedSession(auth, req.headers, pool);
    if (!authRes) {
      return reply.code(401).send({ ok: false, code: 'UNAUTHENTICATED', reason: 'Valid session required.' });
    }
    const res = await pool.query(
      `SELECT c.campaign_id, c.name, c.clock_paused, cp.player_id, cp.house_name, cp.version AS player_version
       FROM campaign_players cp
       JOIN campaigns c ON c.campaign_id = cp.campaign_id
       WHERE cp.account_id = $1 AND cp.status = 'active'
       ORDER BY c.campaign_id ASC`,
      [authRes.accountId]
    );
    return {
      ok: true,
      user: {
        id: authRes.accountId,
        email: authRes.email,
        name: authRes.name
      },
      campaigns: res.rows.map((r) => ({
        campaignId: r.campaign_id,
        name: r.name,
        clockPaused: Boolean(r.clock_paused),
        playerId: r.player_id,
        houseName: r.house_name,
        playerVersion: Number(r.player_version || 1)
      }))
    };
  });

  // Owned cities summary for authenticated player in campaign
  fastify.get('/api/campaigns/:campaignId/cities', async (req, reply) => {
    const authRes = await resolveAuthenticatedSession(auth, req.headers, pool);
    if (!authRes) {
      return reply.code(401).send({ ok: false, code: 'UNAUTHENTICATED', reason: 'Valid session required.' });
    }
    if (!_checkExpectedAccountHeader(req, reply, authRes)) return;
    const campaignId = String(req.params.campaignId || '').trim();
    const snap = await _loadAndReconcilePlayerSnapshot({
      pool,
      serverClock,
      campaignId,
      accountId: authRes.accountId
    });
    if (!snap.ok) {
      return reply.code(snap.httpStatus).send({ ok: false, code: snap.code, reason: snap.reason });
    }
    const trustedCtx = createTrustedExecutionContext({
      accountId: authRes.accountId,
      playerId: snap.playerId,
      campaignId: campaignId,
      role: ACTOR_ROLES.PLAYER,
      memberships: [snap.playerId],
      allowPrivilegedCommands: false,
      remoteHost: true
    });
    const summaryRes = projectOwnedCitiesSummary(snap.uow.state, trustedCtx);
    const invRes = projectPlayerInventory(snap.uow.state, trustedCtx);
    return {
      ok: true,
      campaignId,
      playerId: snap.playerId,
      playerVersion: snap.playerVersion,
      cityVersions: snap.cityVersions,
      lastEventSeq: snap.lastEventSeq,
      simTimeMs: snap.simTimeMs,
      targetSimTimeMs: snap.targetSimTimeMs,
      catchUpPending: snap.catchUpPending,
      clockPaused: snap.clockPaused,
      cities: (summaryRes && summaryRes.ok && summaryRes.data && Array.isArray(summaryRes.data.ownedCities)) ? summaryRes.data.ownedCities : [],
      playerBuildQueue: (summaryRes && summaryRes.ok && summaryRes.data && Array.isArray(summaryRes.data.playerConstructionQueue))
        ? summaryRes.data.playerConstructionQueue
        : ((snap.uow.state.world.constructionQueues && snap.uow.state.world.constructionQueues[snap.playerId]) || []),
      accelerators: (invRes && invRes.ok && invRes.data) ? invRes.data.accelerators : [],
      tasks: snap.tasks || {},
      playerStats: snap.playerStats || {},
      realmStockpile: snap.realmStockpile || {},
      heroes: snap.heroes || [],
      parties: snap.parties || [],
      roster: snap.roster || { maxHeroes: 3, overallLeaderHeroId: null }
    };
  });

  // Player-scoped inventory & entitlements projection (ACC-01)
  fastify.get('/api/campaigns/:campaignId/inventory', async (req, reply) => {
    const authRes = await resolveAuthenticatedSession(auth, req.headers, pool);
    if (!authRes) {
      return reply.code(401).send({ ok: false, code: 'UNAUTHENTICATED', reason: 'Valid session required.' });
    }
    if (!_checkExpectedAccountHeader(req, reply, authRes)) return;
    const campaignId = String(req.params.campaignId || '').trim();
    const snap = await _loadAndReconcilePlayerSnapshot({
      pool,
      serverClock,
      campaignId,
      accountId: authRes.accountId
    });
    if (!snap.ok) {
      return reply.code(snap.httpStatus).send({ ok: false, code: snap.code, reason: snap.reason });
    }
    const trustedCtx = createTrustedExecutionContext({
      accountId: authRes.accountId,
      playerId: snap.playerId,
      campaignId: campaignId,
      role: ACTOR_ROLES.PLAYER,
      memberships: [snap.playerId],
      allowPrivilegedCommands: false,
      remoteHost: true
    });
    const invRes = projectPlayerInventory(snap.uow.state, trustedCtx);
    return {
      ok: true,
      campaignId,
      playerId: snap.playerId,
      playerVersion: snap.playerVersion,
      simTimeMs: snap.simTimeMs,
      catchUpPending: snap.catchUpPending,
      clockPaused: snap.clockPaused,
      accelerators: (invRes && invRes.ok && invRes.data) ? invRes.data.accelerators : [],
      entitlements: (invRes && invRes.ok && invRes.data) ? invRes.data.entitlements : {}
    };
  });

  // Player-scoped Academy RP & Civilization Research projection (AT-F04.2B)
  fastify.get('/api/campaigns/:campaignId/progression', async (req, reply) => {
    const authRes = await resolveAuthenticatedSession(auth, req.headers, pool);
    if (!authRes) {
      return reply.code(401).send({ ok: false, code: 'UNAUTHENTICATED', reason: 'Valid session required.' });
    }
    if (!_checkExpectedAccountHeader(req, reply, authRes)) return;
    const campaignId = String(req.params.campaignId || '').trim();
    const snap = await _loadAndReconcilePlayerSnapshot({
      pool,
      serverClock,
      campaignId,
      accountId: authRes.accountId
    });
    if (!snap.ok) {
      return reply.code(snap.httpStatus).send({ ok: false, code: snap.code, reason: snap.reason, data: snap.data || null });
    }
    const trustedCtx = createTrustedExecutionContext({
      accountId: authRes.accountId,
      playerId: snap.playerId,
      campaignId: campaignId,
      role: ACTOR_ROLES.PLAYER,
      memberships: [snap.playerId],
      allowPrivilegedCommands: false,
      remoteHost: true
    });
    const progRes = projectPlayerProgressionSummary(snap.uow.state, trustedCtx);
    const rpPerSec = computePlayerAcademyRpPerSec(snap.uow.state, snap.playerId);
    const catalog = Object.values(PROTOTYPE_RESEARCH_ITEMS || {})
      .filter((it) => it && it.deprecated !== true)
      .map((it) => ({
        id: it.researchItemId || it.id,
        name: it.name,
        category: it.domainId || it.category || 'general',
        maxLevel: Array.isArray(it.levelDefinitions) ? it.levelDefinitions.length : 1,
        levelDefinitions: (it.levelDefinitions || []).map((l) => ({
          level: l.level,
          durationSec: l.durationSec,
          costs: l.costs || []
        }))
      }));
    return {
      ok: true,
      campaignId,
      playerId: snap.playerId,
      playerVersion: snap.playerVersion,
      simTimeMs: snap.simTimeMs,
      clockPaused: snap.clockPaused,
      academyRpPerHour: Math.round(rpPerSec * 3600 * 100000) / 100000,
      progression: (progRes && progRes.ok) ? progRes.data : null,
      researchCatalog: catalog
    };
  });

  // AT-F04.6A: List all active server-authoritative Practice Hall sessions for this player (reload/reconnect recovery)
  fastify.get('/api/campaigns/:campaignId/practice/sessions', async (req, reply) => {
    const authRes = await resolveAuthenticatedSession(auth, req.headers, pool);
    if (!authRes) {
      return reply.code(401).send({ ok: false, code: 'UNAUTHENTICATED', reason: 'Valid session required.' });
    }
    if (!_checkExpectedAccountHeader(req, reply, authRes)) return;
    const campaignId = String(req.params.campaignId || '').trim();
    const res = await listActivePracticeSessions({
      pool,
      serverClock,
      campaignId,
      accountId: authRes.accountId
    });
    if (!res.ok) {
      return reply.code(res.httpStatus).send({ ok: false, code: res.code, reason: res.reason });
    }
    return reply.code(200).send(res.data);
  });

  // AT-F04.6A: Execute a bounded, server-validated Practice Hall trial action on a specific session
  fastify.post('/api/campaigns/:campaignId/practice/sessions/:sessionId/actions', async (req, reply) => {
    const authRes = await resolveAuthenticatedSession(auth, req.headers, pool);
    if (!authRes) {
      return reply.code(401).send({ ok: false, code: 'UNAUTHENTICATED', reason: 'Valid session required.' });
    }
    if (!_checkExpectedAccountHeader(req, reply, authRes)) return;
    const campaignId = String(req.params.campaignId || '').trim();
    const sessionId = String(req.params.sessionId || '').trim();
    const res = await executePracticeAction({
      pool,
      serverClock,
      campaignId,
      accountId: authRes.accountId,
      sessionId,
      request: req.body || {}
    });
    return reply.code(res.httpStatus).send(res.body);
  });

  // Single owned city detailed projection
  fastify.get('/api/campaigns/:campaignId/cities/:cityId', async (req, reply) => {
    const authRes = await resolveAuthenticatedSession(auth, req.headers, pool);
    if (!authRes) {
      return reply.code(401).send({ ok: false, code: 'UNAUTHENTICATED', reason: 'Valid session required.' });
    }
    if (!_checkExpectedAccountHeader(req, reply, authRes)) return;
    const campaignId = String(req.params.campaignId || '').trim();
    const cityId = String(req.params.cityId || '').trim();
    const snap = await _loadAndReconcilePlayerSnapshot({
      pool,
      serverClock,
      campaignId,
      accountId: authRes.accountId
    });
    if (!snap.ok) {
      return reply.code(snap.httpStatus).send({ ok: false, code: snap.code, reason: snap.reason });
    }
    const trustedCtx = createTrustedExecutionContext({
      accountId: authRes.accountId,
      playerId: snap.playerId,
      campaignId: campaignId,
      role: ACTOR_ROLES.PLAYER,
      memberships: [snap.playerId],
      allowPrivilegedCommands: false,
      remoteHost: true
    });
    const view = projectCityView(snap.uow.state, cityId, trustedCtx);
    if (!view || !view.ok) {
      return reply.code(403).send({
        ok: false,
        code: 'UNAUTHORIZED_SCOPE',
        reason: 'City does not exist or is not owned by the authenticated player.'
      });
    }
    const liveCity = snap.uow.state.world.cities[cityId];
    const cityProjected = Object.assign(
      {},
      (view.data && view.data.city) ? view.data.city : view.data,
      { buildings: Object.assign({}, (liveCity && liveCity.buildings) || {}) }
    );
    return {
      ok: true,
      campaignId,
      playerId: snap.playerId,
      playerVersion: snap.playerVersion,
      cityVersion: snap.cityVersions[cityId] || 1,
      lastEventSeq: snap.lastEventSeq,
      simTimeMs: snap.simTimeMs,
      targetSimTimeMs: snap.targetSimTimeMs,
      catchUpPending: snap.catchUpPending,
      clockPaused: snap.clockPaused,
      city: cityProjected,
      playerBuildQueue: (snap.uow.state.world.constructionQueues && snap.uow.state.world.constructionQueues[snap.playerId]) || [],
      expansionSummary: snap.expansionSummary || null,
      tasks: snap.tasks || {},
      playerStats: snap.playerStats || {},
      realmStockpile: snap.realmStockpile || {},
      heroes: snap.heroes || [],
      parties: snap.parties || [],
      roster: snap.roster || { maxHeroes: 3, overallLeaderHeroId: null }
    };
  });

  // Authoritative 3-tier Overworld projection for the authenticated player (AT-F04.3A)
  fastify.get('/api/campaigns/:campaignId/overworld', async (req, reply) => {
    const authRes = await resolveAuthenticatedSession(auth, req.headers, pool);
    if (!authRes) {
      return reply.code(401).send({ ok: false, code: 'UNAUTHENTICATED', reason: 'Valid session required.' });
    }
    if (!_checkExpectedAccountHeader(req, reply, authRes)) return;
    const campaignId = String(req.params.campaignId || '').trim();
    const expPlayer = typeof req.headers['x-aethelgard-expected-player'] === 'string'
      ? req.headers['x-aethelgard-expected-player'].trim()
      : '';

    for (let attempt = 0; attempt < 3; attempt++) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const pRes = await client.query(
          `SELECT * FROM campaign_players WHERE campaign_id = $1 AND account_id = $2 AND status = 'active' FOR UPDATE`,
          [campaignId, authRes.accountId]
        );
        if (pRes.rowCount === 0) {
          await client.query('ROLLBACK');
          return reply.code(403).send({ ok: false, code: 'UNAUTHORIZED_SCOPE', reason: 'No active membership in this campaign.' });
        }
        const playerRow = pRes.rows[0];
        if (expPlayer && playerRow.player_id !== expPlayer) {
          await client.query('ROLLBACK');
          return reply.code(409).send({
            ok: false,
            code: 'ACCOUNT_SESSION_MISMATCH',
            reason: 'Active campaign player identity no longer matches this tab. Reload or switch campaign.'
          });
        }
        const campRes = await client.query('SELECT * FROM campaigns WHERE campaign_id = $1 FOR SHARE', [campaignId]);
        if (campRes.rowCount === 0) {
          await client.query('ROLLBACK');
          return reply.code(404).send({ ok: false, code: 'NOT_FOUND', reason: 'Campaign not found.' });
        }
        const campaignRow = campRes.rows[0];
        const wallNowMs = serverClock.nowWallMs();
        const simTimeMs = serverClock.computeCampaignSimTimeMs(campaignRow, wallNowMs);

        const citiesRes = await client.query(
          'SELECT * FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC FOR UPDATE',
          [campaignId, playerRow.player_id]
        );

        let workingCities = citiesRes.rows;
        if (!campaignRow.clock_paused) {
          await reconcileDueMarchJobsInTx(client, {
            campaignRow,
            playerRow,
            cityRows: workingCities,
            simTimeMs
          });
          const expRes = await reconcileDueExpansionJobsInTx(client, {
            campaignRow,
            playerRow,
            cityRows: workingCities,
            simTimeMs
          });
          if (expRes && Array.isArray(expRes.cityRows)) {
            workingCities = expRes.cityRows;
          }
        }

        const overworld = await buildAuthoritativeOverworldProjection(client, {
          campaignRow,
          playerId: playerRow.player_id,
          simTimeMs
        });
        const ownedUnitsRes = await client.query(
          'SELECT * FROM world_units WHERE campaign_id = $1 AND owner_player_id = $2 AND alive = TRUE ORDER BY unit_id ASC',
          [campaignId, playerRow.player_id]
        );
        const ownedHeroesRes = await client.query(
          'SELECT * FROM player_heroes WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY hero_id ASC',
          [campaignId, playerRow.player_id]
        );
        const ownedPartiesRes = await client.query(
          'SELECT * FROM player_parties WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY party_id ASC',
          [campaignId, playerRow.player_id]
        );
        const hydratedOwHeroes = ownedHeroesRes.rows.map(hydrateHeroRow).filter(Boolean);
        const hydratedOwParties = ownedPartiesRes.rows.map(hydratePartyRow).filter(Boolean);
        const owRosterMeta = (playerRow.roster_meta && typeof playerRow.roster_meta === 'object') ? playerRow.roster_meta : {};
        const owTaskEval = await evaluatePlayerTasksInTx(client, {
          campaignId,
          playerRow,
          cityRows: workingCities,
          heroRows: ownedHeroesRes.rows,
          simTimeMs,
          persistIfDirty: true,
          emitEvents: false
        });
        const expansionSummary = buildPlayerExpansionSummaryFromRows({
          campaignRow,
          playerRow,
          cityRows: workingCities,
          unitRows: ownedUnitsRes.rows,
          simTimeMs
        });

        await client.query('COMMIT');
        return {
          ok: true,
          campaignId,
          playerId: playerRow.player_id,
          playerVersion: Number(playerRow.version || 1) + (owTaskEval.dirty ? 1 : 0),
          clockPaused: Boolean(campaignRow.clock_paused),
          clockSpeedMultiplier: Number(campaignRow.clock_speed_multiplier || 1),
          simTimeMs,
          lastEventSeq: Number(playerRow.next_event_seq || 1) - 1,
          realmStockpile: playerRow.realm_stockpile || {},
          tasks: owTaskEval.tasksMap,
          playerStats: playerRow.player_stats || {},
          expansionSummary,
          heroes: hydratedOwHeroes,
          parties: hydratedOwParties,
          roster: {
            maxHeroes: Math.max(1, Number(owRosterMeta.maxHeroes || 3)),
            overallLeaderHeroId: owRosterMeta.overallLeaderHeroId || (hydratedOwHeroes.length > 0 ? hydratedOwHeroes[0].id : null)
          },
          overworld
        };
      } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_e) {}
        if ((err && (err.code === '40001' || err.code === '40P01')) && attempt < 2) {
          continue;
        }
        throw err;
      } finally {
        client.release();
      }
    }
  });

  // Authoritative allowlisted command dispatch
  fastify.post('/api/campaigns/:campaignId/commands', async (req, reply) => {
    const authRes = await resolveAuthenticatedSession(auth, req.headers, pool);
    if (!authRes) {
      return reply.code(401).send({ ok: false, code: 'UNAUTHENTICATED', reason: 'Valid session required.' });
    }
    if (!_checkExpectedAccountHeader(req, reply, authRes)) return;
    if (!checkCommandRate('cmd:' + authRes.accountId)) {
      return reply.code(429).send({ ok: false, code: 'RATE_LIMITED', reason: 'Command rate limit exceeded.' });
    }
    const campaignId = String(req.params.campaignId || '').trim();
    const expPlayer = typeof req.headers['x-aethelgard-expected-player'] === 'string'
      ? req.headers['x-aethelgard-expected-player'].trim()
      : '';
    if (expPlayer) {
      const mRes = await pool.query(
        `SELECT player_id FROM campaign_players WHERE campaign_id = $1 AND account_id = $2 AND status = 'active' LIMIT 1`,
        [campaignId, authRes.accountId]
      );
      if (mRes.rowCount > 0 && mRes.rows[0].player_id !== expPlayer) {
        return reply.code(409).send({
          ok: false,
          code: 'ACCOUNT_SESSION_MISMATCH',
          reason: 'Active campaign player identity no longer matches this tab. Reload or switch campaign.'
        });
      }
    }
    const result = await executeAuthoritativeCommand({
      pool,
      serverClock,
      accountId: authRes.accountId,
      campaignId,
      rawBody: req.body
    });
    return reply.code(result.httpStatus || 200).send(result.body);
  });

  // Recipient-scoped outbox event polling
  fastify.get('/api/campaigns/:campaignId/events', async (req, reply) => {
    const authRes = await resolveAuthenticatedSession(auth, req.headers, pool);
    if (!authRes) {
      return reply.code(401).send({ ok: false, code: 'UNAUTHENTICATED', reason: 'Valid session required.' });
    }
    if (!_checkExpectedAccountHeader(req, reply, authRes)) return;
    const campaignId = String(req.params.campaignId || '').trim();
    const sinceRaw = Number(req.query && req.query.since !== undefined ? req.query.since : 0);
    const since = Number.isFinite(sinceRaw) && sinceRaw >= 0 ? Math.floor(sinceRaw) : 0;
    const limitRaw = Number(req.query && req.query.limit !== undefined ? req.query.limit : 50);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(100, Math.floor(limitRaw))) : 50;

    // Re-check active membership on every poll!
    const pRes = await pool.query(
      `SELECT player_id, status FROM campaign_players WHERE campaign_id = $1 AND account_id = $2`,
      [campaignId, authRes.accountId]
    );
    if (pRes.rowCount === 0 || pRes.rows[0].status !== 'active') {
      return reply.code(403).send({ ok: false, code: 'UNAUTHORIZED_SCOPE', reason: 'No active campaign membership.' });
    }
    const playerId = pRes.rows[0].player_id;

    const evRes = await pool.query(
      `SELECT event_seq, topic, sim_time_ms, payload, created_at
       FROM player_events
       WHERE campaign_id = $1 AND recipient_player_id = $2 AND event_seq > $3
       ORDER BY event_seq ASC
       LIMIT $4`,
      [campaignId, playerId, since, limit + 1]
    );

    const hasMore = evRes.rows.length > limit;
    const rows = hasMore ? evRes.rows.slice(0, limit) : evRes.rows;
    const events = rows.map((r) => ({
      eventSeq: Number(r.event_seq),
      topic: r.topic,
      simTimeMs: Number(r.sim_time_ms || 0),
      payload: r.payload || {},
      createdAt: r.created_at
    }));
    const nextCursor = events.length > 0 ? events[events.length - 1].eventSeq : since;

    return {
      ok: true,
      campaignId,
      playerId,
      events,
      nextCursor,
      hasMore
    };
  });

  // Mount ADM-01B / ADM-01C Administration API routes (/api/admin/*) with strictly isolated adminAuth channel
  if (!adminAuth) {
    throw new Error('Isolated adminAuth instance is required for registerApiRoutes.');
  }
  registerAdminRoutes(fastify, { pool, auth: adminAuth, playerAuth: auth, config, serverClock, scheduler });

  // Default-deny unknown routes
  fastify.setNotFoundHandler((_req, reply) => {
    reply.code(404).send({
      ok: false,
      code: 'NOT_FOUND',
      reason: 'Endpoint not found or not exposed in authoritative backend scope.'
    });
  });
}
