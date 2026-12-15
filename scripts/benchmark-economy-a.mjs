// AT-F04.2A Early Economy Reconciliation & Concurrency Benchmark (Isolated aethelgard_test)
// Measures actual CPU/wall time, exact 5s reference vs steady-state fast-forward parity,
// bounded catch-up cost, and real PostgreSQL concurrent read/command latency.

import { performance } from 'node:perf_hooks';
import { createAethelgardServer } from '../server/index.js';
import { seedFixtures, SEED_FIXTURE_ACCOUNTS, SEED_CAMPAIGNS } from '../server/fixtures/seed.js';
import { createServerClock } from '../server/services/clock.js';
import { hydrateScopedUnitOfWork } from '../server/services/hydration.js';
import { reconcilePlayerEconomyAndJobs } from '../server/services/economyReconciler.js';

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function main() {
  let virtualWallNow = Date.now();
  const clock = createServerClock({ nowWallMs: () => virtualWallNow });
  const server = await createAethelgardServer({
    useTestDb: true,
    port: 3589,
    serverClock: clock,
    startScheduler: false,
    logger: { level: 'error' }
  });
  const baseUrl = await server.start();
  const { pool, auth } = server;

  try {
    await seedFixtures({ pool, auth, reset: true, nowMs: virtualWallNow });
    await pool.query('UPDATE campaign_players SET last_accrual_sim_ms = 0, next_resource_tick_ms = 5000');

    const campRes = await pool.query('SELECT * FROM campaigns WHERE campaign_id = $1', [SEED_CAMPAIGNS.alpha]);
    const playerRes = await pool.query('SELECT * FROM campaign_players WHERE campaign_id = $1 AND player_id = $2', [SEED_CAMPAIGNS.alpha, 'player_a']);
    const citiesRes = await pool.query('SELECT * FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC', [SEED_CAMPAIGNS.alpha, 'player_a']);

    console.log('\n=== AT-F04.2A Early Economy Reconciliation Benchmark (Measured) ===');
    for (const hours of [8, 24, 72]) {
      const targetSimMs = hours * 3600 * 1000;
      const maxSteps = Math.ceil(targetSimMs / 5000) + 100;

      const uowRef = hydrateScopedUnitOfWork({
        campaignRow: campRes.rows[0],
        playerRow: playerRes.rows[0],
        cityRows: JSON.parse(JSON.stringify(citiesRes.rows)),
        pendingJobRows: [],
        simTimeMs: 0,
        wallNowMs: virtualWallNow
      });
      const t0Ref = performance.now();
      const resRef = reconcilePlayerEconomyAndJobs(uowRef, targetSimMs, { maxSteps, enableFastForward: false });
      const msRef = performance.now() - t0Ref;

      const uowOpt = hydrateScopedUnitOfWork({
        campaignRow: campRes.rows[0],
        playerRow: playerRes.rows[0],
        cityRows: JSON.parse(JSON.stringify(citiesRes.rows)),
        pendingJobRows: [],
        simTimeMs: 0,
        wallNowMs: virtualWallNow
      });
      const t0Opt = performance.now();
      const resOpt = reconcilePlayerEconomyAndJobs(uowOpt, targetSimMs, { maxSteps, enableFastForward: true });
      const msOpt = performance.now() - t0Opt;

      const parityOk = JSON.stringify(uowRef.state.world.cities) === JSON.stringify(uowOpt.state.world.cities);
      console.log(
        `  [${hours}h / ${citiesRes.rows.length} cities / ${resRef.ticksProcessed} ticks] ` +
        `exactRef=${msRef.toFixed(2)}ms | fastForward=${msOpt.toFixed(2)}ms (jumped=${resOpt.fastForwardedTicks}) | parity=${parityOk ? 'EXACT' : 'DRIFT'}`
      );
    }

    // Real PostgreSQL HTTP concurrent read + 1h catch-up burst (N=20 requests)
    const loginRes = await fetch(baseUrl + '/api/auth/sign-in/email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173', 'X-Aethelgard-CSRF': '1' },
      body: JSON.stringify({ email: SEED_FIXTURE_ACCOUNTS.accountA.email, password: SEED_FIXTURE_ACCOUNTS.accountA.password })
    });
    const cookie = (loginRes.headers.getSetCookie ? loginRes.headers.getSetCookie() : []).map((c) => c.split(';')[0]).join('; ');

    virtualWallNow += 3600 * 1000; // 1 hour elapsed
    const latencies = [];
    const tBurst0 = performance.now();
    await Promise.all(Array.from({ length: 20 }, async () => {
      const t0 = performance.now();
      const r = await fetch(`${baseUrl}/api/campaigns/${SEED_CAMPAIGNS.alpha}/cities`, {
        headers: { Cookie: cookie, Origin: 'http://127.0.0.1:5173' }
      });
      await r.text();
      latencies.push(performance.now() - t0);
    }));
    const burstWall = performance.now() - tBurst0;
    latencies.sort((a, b) => a - b);
    console.log(
      `  [PG Concurrent 1h Catch-Up Burst N=20] wall=${burstWall.toFixed(1)}ms | ` +
      `p50=${percentile(latencies, 50).toFixed(1)}ms | p95=${percentile(latencies, 95).toFixed(1)}ms | max=${latencies[latencies.length - 1].toFixed(1)}ms`
    );
  } finally {
    await server.close();
  }
}

main().catch((err) => {
  console.error('Benchmark error:', err);
  process.exit(1);
});
