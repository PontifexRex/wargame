// Durable Server-Side Construction Scheduler Worker (MCF-03 / AT-F04.1)
// Polls PostgreSQL for overdue BUILD_COMPLETE jobs independently of connected browsers.
// Strict lock order matches commandExecutor (campaign_players -> cities sorted ASC -> scheduled_jobs)
// so concurrent commands & accidental multiple worker processes never deadlock or double-complete.

import { hydrateScopedUnitOfWork } from './hydration.js';
import { reconcileOverduePlayerJobsInUnitOfWork, persistUnitOfWorkChanges } from './commandExecutor.js';

export function createDurableSchedulerWorker({ pool, serverClock, pollMs = 500, batchSize = 25, logger = null }) {
  let timer = null;
  let running = false;
  let inFlight = false;
  const metrics = {
    ticks: 0,
    jobsCompleted: 0,
    lastLagMs: 0,
    maxLagMs: 0,
    errors: 0,
    lastError: null
  };

  async function processDueJobsOnce(explicitWallNowMs) {
    if (inFlight) return { processed: 0, skippedOverlap: true };
    inFlight = true;
    let totalCompleted = 0;
    try {
      metrics.ticks += 1;
      const wallNowMs = typeof explicitWallNowMs === 'number' ? explicitWallNowMs : serverClock.nowWallMs();

      // 1. Discover non-paused campaigns (read-only, no locks held)
      const campRes = await pool.query('SELECT * FROM campaigns WHERE clock_paused = FALSE');
      for (let ci = 0; ci < campRes.rows.length; ci++) {
        const campaignRow = campRes.rows[ci];
        const campaignId = campaignRow.campaign_id;

        // Durably advance persisted clock_high_water_wall_ms so backward OS clock jumps cannot regress across restarts
        const persistedHighWater = Number(campaignRow.clock_high_water_wall_ms || campaignRow.clock_wall_anchor_ms || 0);
        if (wallNowMs - persistedHighWater >= 5000) {
          await pool.query(
            `UPDATE campaigns
             SET clock_high_water_wall_ms = GREATEST(clock_high_water_wall_ms, $2)
             WHERE campaign_id = $1 AND clock_paused = FALSE`,
            [campaignId, Math.floor(wallNowMs)]
          );
          campaignRow.clock_high_water_wall_ms = Math.max(persistedHighWater, Math.floor(wallNowMs));
        }

        const simTimeMs = serverClock.computeCampaignSimTimeMs(campaignRow, wallNowMs);

        // 2. Discover distinct players with due pending jobs (no job lock held while finding candidates!)
        const duePlayersRes = await pool.query(
          `SELECT owner_player_id, MIN(due_sim_time_ms) AS earliest_due
           FROM scheduled_jobs
           WHERE campaign_id = $1 AND status = 'pending' AND due_sim_time_ms <= $2
           GROUP BY owner_player_id
           ORDER BY earliest_due ASC
           LIMIT $3`,
          [campaignId, simTimeMs, batchSize]
        );

        for (let pi = 0; pi < duePlayersRes.rows.length; pi++) {
          const ownerPlayerId = duePlayersRes.rows[pi].owner_player_id;
          const earliestDue = Number(duePlayersRes.rows[pi].earliest_due || simTimeMs);
          const lagMs = Math.max(0, simTimeMs - earliestDue);
          metrics.lastLagMs = lagMs;
          if (lagMs > metrics.maxLagMs) metrics.maxLagMs = lagMs;

          const client = await pool.connect();
          try {
            await client.query('BEGIN');

            // Exact same lock order as commandExecutor: player -> cities ASC -> pending jobs
            const pRes = await client.query(
              `SELECT * FROM campaign_players WHERE campaign_id = $1 AND player_id = $2 FOR UPDATE`,
              [campaignId, ownerPlayerId]
            );
            if (pRes.rowCount === 0) {
              await client.query('ROLLBACK');
              continue;
            }
            const playerRow = pRes.rows[0];

            // Re-read campaign pause state so administrative pause halts completions atomically
            const freshCamp = await client.query('SELECT * FROM campaigns WHERE campaign_id = $1', [campaignId]);
            if (freshCamp.rowCount === 0 || freshCamp.rows[0].clock_paused) {
              await client.query('ROLLBACK');
              continue;
            }
            const freshSimMs = serverClock.computeCampaignSimTimeMs(freshCamp.rows[0], wallNowMs);

            const citiesRes = await client.query(
              `SELECT * FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC FOR UPDATE`,
              [campaignId, ownerPlayerId]
            );
            const jobsRes = await client.query(
              `SELECT * FROM scheduled_jobs
               WHERE campaign_id = $1 AND owner_player_id = $2 AND status = 'pending'
               ORDER BY due_sim_time_ms ASC, seq ASC
               FOR UPDATE`,
              [campaignId, ownerPlayerId]
            );

            // Revalidate: if another worker/command already processed all due jobs, skip cleanly!
            const hasDue = jobsRes.rows.some((j) => Number(j.due_sim_time_ms) <= freshSimMs);
            if (!hasDue) {
              await client.query('ROLLBACK');
              continue;
            }

            const uow = hydrateScopedUnitOfWork({
              campaignRow: freshCamp.rows[0],
              playerRow,
              cityRows: citiesRes.rows,
              pendingJobRows: jobsRes.rows,
              simTimeMs: freshSimMs,
              wallNowMs
            });

            const reconciled = reconcileOverduePlayerJobsInUnitOfWork(uow, freshSimMs);
            if (reconciled.completedCount > 0) {
              await persistUnitOfWorkChanges(client, {
                campaignId,
                playerRow,
                cityRows: citiesRes.rows,
                uow,
                completedJobIds: reconciled.completedJobIds
              });
              await client.query('COMMIT');
              totalCompleted += reconciled.completedCount;
              metrics.jobsCompleted += reconciled.completedCount;
            } else {
              await client.query('ROLLBACK');
            }
          } catch (err) {
            try { await client.query('ROLLBACK'); } catch (_rbErr) {}
            metrics.errors += 1;
            metrics.lastError = err ? String(err.message || err) : 'unknown_error';
            if (logger && typeof logger.error === 'function') {
              logger.error({ err: err.message, campaignId, ownerPlayerId }, 'scheduler_worker_tx_error');
            }
          } finally {
            client.release();
          }
        }
      }
      return { processed: totalCompleted, skippedOverlap: false };
    } finally {
      inFlight = false;
    }
  }

  function start() {
    if (running) return;
    running = true;
    const scheduleNext = () => {
      if (!running) return;
      timer = setTimeout(async () => {
        try {
          await processDueJobsOnce();
        } catch (err) {
          metrics.errors += 1;
          metrics.lastError = err ? String(err.message || err) : 'unknown_error';
        }
        scheduleNext();
      }, pollMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
    };
    scheduleNext();
  }

  async function stop() {
    running = false;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    // Wait briefly if an in-flight tick is finishing for graceful shutdown
    let waited = 0;
    while (inFlight && waited < 3000) {
      await new Promise((r) => setTimeout(r, 25));
      waited += 25;
    }
  }

  function getMetrics() {
    return Object.assign({ running, inFlight }, metrics);
  }

  return {
    start,
    stop,
    processDueJobsOnce,
    getMetrics
  };
}
