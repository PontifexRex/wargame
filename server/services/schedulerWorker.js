// Durable Server-Side Construction Scheduler Worker (MCF-03 / AT-F04.1)
// Polls PostgreSQL for overdue BUILD_COMPLETE jobs independently of connected browsers.
// Strict lock order matches commandExecutor (campaign_players -> cities sorted ASC -> scheduled_jobs)
// so concurrent commands & accidental multiple worker processes never deadlock or double-complete.

import { hydrateScopedUnitOfWork } from './hydration.js';
import { reconcileOverduePlayerJobsInUnitOfWork, persistUnitOfWorkChanges } from './commandExecutor.js';
import { reconcileDueMarchJobsInTx, UNIT_MARCH_STEP_JOB_TYPE } from './overworldMovementService.js';
import { ARMY_OBJECTIVE_JOB_TYPE } from './armyService.js';
import {
  reconcileDueExpansionJobsInTx,
  SETTLER_RECRUIT_JOB_TYPE,
  CITY_ESTABLISHMENT_JOB_TYPE
} from './expansionService.js';
import { HERO_RECRUIT_JOB_TYPE } from './heroService.js';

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
    lastError: null,
    startedAt: null,
    lastPollAt: null,
    lastSuccessAt: null,
    recentErrors: []
  };

  function _recordSanitizedError(err, campaignId = null) {
    metrics.errors += 1;
    const pgCode = err && typeof err.code === 'string' ? err.code : null;
    let classification = 'worker_error';
    if (pgCode === '40001' || pgCode === '40P01') classification = 'tx_conflict';
    else if (pgCode && pgCode.startsWith('08')) classification = 'database_connection_error';
    else if (pgCode) classification = 'database_error';
    metrics.lastError = classification;
    metrics.recentErrors.push({
      at: new Date().toISOString(),
      classification,
      code: pgCode,
      campaignId: campaignId || null
    });
    if (metrics.recentErrors.length > 10) {
      metrics.recentErrors.shift();
    }
  }

  async function processDueJobsOnce(explicitWallNowMs) {
    if (inFlight) return { processed: 0, skippedOverlap: true };
    inFlight = true;
    let totalCompleted = 0;
    let tickHadError = false;
    try {
      metrics.ticks += 1;
      metrics.lastPollAt = new Date().toISOString();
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

        // 1b. Global chronological reconciliation for ALL due Overworld jobs (UNIT_MARCH_STEP / ARMY_OBJECTIVE_COMPLETE)
        // Step 1b is the SOLE scheduler reconciler for overworld jobs so multi-player combat rounds & victories
        // ALWAYS resolve in strict global order: ORDER BY due_sim_time_ms ASC, owner_player_id ASC, seq ASC, job_id ASC.
        // Overflow beyond maxGlobalOverworldSteps defers cleanly to the next poll tick rather than falling back to per-player batches.
        const maxGlobalOverworldSteps = Math.max(64, batchSize * 4);
        let noopRetries = 0;
        for (let stepIdx = 0; stepIdx < maxGlobalOverworldSteps; stepIdx++) {
          const nextOwRes = await pool.query(
            `SELECT job_id, owner_player_id, due_sim_time_ms
             FROM scheduled_jobs
             WHERE campaign_id = $1
               AND status = 'pending'
               AND job_type IN ($2, $3)
               AND due_sim_time_ms <= $4
             ORDER BY due_sim_time_ms ASC, owner_player_id ASC, seq ASC, job_id ASC
             LIMIT 1`,
            [campaignId, UNIT_MARCH_STEP_JOB_TYPE, ARMY_OBJECTIVE_JOB_TYPE, Math.floor(simTimeMs)]
          );
          if (nextOwRes.rowCount === 0) break;

          const owOwnerId = nextOwRes.rows[0].owner_player_id;
          const owDueMs = Number(nextOwRes.rows[0].due_sim_time_ms || simTimeMs);
          const owLagMs = Math.max(0, simTimeMs - owDueMs);
          metrics.lastLagMs = owLagMs;
          if (owLagMs > metrics.maxLagMs) metrics.maxLagMs = owLagMs;

          const owClient = await pool.connect();
          let stepDidMutate = false;
          try {
            await owClient.query('BEGIN');
            const pRes = await owClient.query(
              `SELECT * FROM campaign_players WHERE campaign_id = $1 AND player_id = $2 FOR UPDATE`,
              [campaignId, owOwnerId]
            );
            if (pRes.rowCount === 0) {
              await owClient.query('ROLLBACK');
              break;
            }
            const playerRow = pRes.rows[0];
            const freshCamp = await owClient.query('SELECT * FROM campaigns WHERE campaign_id = $1 FOR SHARE', [campaignId]);
            if (freshCamp.rowCount === 0 || freshCamp.rows[0].clock_paused) {
              await owClient.query('ROLLBACK');
              break;
            }
            const freshSimMs = serverClock.computeCampaignSimTimeMs(freshCamp.rows[0], wallNowMs);
            const citiesRes = await owClient.query(
              `SELECT * FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC FOR UPDATE`,
              [campaignId, owOwnerId]
            );
            const marchRes = await reconcileDueMarchJobsInTx(owClient, {
              campaignRow: freshCamp.rows[0],
              playerRow,
              cityRows: citiesRes.rows,
              simTimeMs: freshSimMs,
              maxStepsPerPass: 1
            });
            if (marchRes && marchRes.completedCount > 0) {
              await owClient.query('COMMIT');
              totalCompleted += marchRes.completedCount;
              metrics.jobsCompleted += marchRes.completedCount;
              stepDidMutate = true;
              noopRetries = 0;
            } else {
              await owClient.query('ROLLBACK');
              noopRetries += 1;
            }
          } catch (err) {
            try { await owClient.query('ROLLBACK'); } catch (_rbErr) {}
            tickHadError = true;
            _recordSanitizedError(err, campaignId);
            if (logger && typeof logger.error === 'function') {
              logger.error({ err: err.message, campaignId, ownerPlayerId: owOwnerId }, 'scheduler_worker_overworld_tx_error');
            }
            break;
          } finally {
            owClient.release();
          }
          if (!stepDidMutate) {
            if (noopRetries >= 3) break;
            continue;
          }
        }

        // 2. Discover distinct players with due non-overworld pending jobs OR blocked construction heads needing zero-client wakeup
        const duePlayersRes = await pool.query(
          `SELECT owner_player_id, MIN(earliest_due) AS earliest_due, BOOL_OR(has_blocked) AS has_blocked
           FROM (
             SELECT owner_player_id, MIN(due_sim_time_ms) AS earliest_due, FALSE AS has_blocked
             FROM scheduled_jobs
             WHERE campaign_id = $1
               AND status = 'pending'
               AND job_type NOT IN ($4, $5)
               AND due_sim_time_ms <= $2
             GROUP BY owner_player_id
             UNION ALL
             SELECT player_id AS owner_player_id, next_resource_tick_ms AS earliest_due, TRUE AS has_blocked
             FROM campaign_players
             WHERE campaign_id = $1
               AND status = 'active'
               AND (has_blocked_construction_head = TRUE OR has_blocked_queue_head = TRUE)
               AND next_resource_tick_ms <= $2
           ) candidates
           GROUP BY owner_player_id
           ORDER BY earliest_due ASC, owner_player_id ASC
           LIMIT $3`,
          [campaignId, simTimeMs, batchSize, UNIT_MARCH_STEP_JOB_TYPE, ARMY_OBJECTIVE_JOB_TYPE]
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

            // Re-read campaign pause state with FOR SHARE so administrative pause (campaigns FOR UPDATE)
            // serializes strictly with job completion (preserving lock order: campaign_players -> campaigns -> cities -> scheduled_jobs)
            const freshCamp = await client.query('SELECT * FROM campaigns WHERE campaign_id = $1 FOR SHARE', [campaignId]);
            if (freshCamp.rowCount === 0 || freshCamp.rows[0].clock_paused) {
              await client.query('ROLLBACK');
              continue;
            }
            const freshSimMs = serverClock.computeCampaignSimTimeMs(freshCamp.rows[0], wallNowMs);

            const citiesRes = await client.query(
              `SELECT * FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC FOR UPDATE`,
              [campaignId, ownerPlayerId]
            );
            // Canonical lock order matching commandExecutor:
            // campaign_players -> campaigns FOR SHARE -> cities -> player_heroes -> player_parties -> world_units -> player_inventory_stacks -> scheduled_jobs
            const heroesRes = await client.query(
              `SELECT * FROM player_heroes WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY hero_id ASC FOR UPDATE`,
              [campaignId, ownerPlayerId]
            );
            const partiesRes = await client.query(
              `SELECT * FROM player_parties WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY party_id ASC FOR UPDATE`,
              [campaignId, ownerPlayerId]
            );
            const activeUnitsRes = await client.query(
              `SELECT * FROM world_units
               WHERE campaign_id = $1 AND owner_player_id = $2
                 AND alive = TRUE
                 AND ((unit_type = 'army' AND reintegrated = FALSE) OR unit_type = 'hero_party')
               ORDER BY unit_id ASC
               FOR UPDATE`,
              [campaignId, ownerPlayerId]
            );
            const invRes = await client.query(
              `SELECT * FROM player_inventory_stacks WHERE campaign_id = $1 AND player_id = $2 ORDER BY item_key ASC FOR UPDATE`,
              [campaignId, ownerPlayerId]
            );
            const jobsRes = await client.query(
              `SELECT * FROM scheduled_jobs
               WHERE campaign_id = $1 AND owner_player_id = $2 AND status = 'pending'
               ORDER BY due_sim_time_ms ASC, seq ASC
               FOR UPDATE`,
              [campaignId, ownerPlayerId]
            );

            // Revalidate: if another worker/command already processed all due jobs and no blocked head needs wakeup, skip cleanly!
            const hasDue = jobsRes.rows.some((j) => Number(j.due_sim_time_ms) <= freshSimMs);
            const needsBlockedWakeup = Boolean((playerRow.has_blocked_construction_head || playerRow.has_blocked_queue_head) && Number(playerRow.next_resource_tick_ms || 0) <= freshSimMs);
            if (!hasDue && !needsBlockedWakeup) {
              await client.query('ROLLBACK');
              continue;
            }

            // 1. Overworld jobs (UNIT_MARCH_STEP / ARMY_OBJECTIVE_COMPLETE) are reconciled strictly in Step 1b
            // above in global simulation-time order; Step 2 handles city/progression/crafting/military/training/expansion jobs.
            const nonOverworldJobs = jobsRes.rows.filter(
              (j) => j.job_type !== UNIT_MARCH_STEP_JOB_TYPE &&
                j.job_type !== ARMY_OBJECTIVE_JOB_TYPE &&
                j.job_type !== SETTLER_RECRUIT_JOB_TYPE &&
                j.job_type !== CITY_ESTABLISHMENT_JOB_TYPE &&
                j.job_type !== HERO_RECRUIT_JOB_TYPE
            );
            const hasDueNonOverworld = nonOverworldJobs.some((j) => Number(j.due_sim_time_ms) <= freshSimMs);
            let uowMutated = false;
            let uowCompletedCount = 0;
            if (hasDueNonOverworld || needsBlockedWakeup) {
              const activeArmyRows = activeUnitsRes.rows.filter((u) => u && u.unit_type === 'army');
              const activeHeroPartyRows = activeUnitsRes.rows.filter((u) => u && u.unit_type === 'hero_party');
              const uow = hydrateScopedUnitOfWork({
                campaignRow: freshCamp.rows[0],
                playerRow,
                cityRows: citiesRes.rows,
                pendingJobRows: nonOverworldJobs,
                inventoryRows: invRes.rows,
                activeArmyRows,
                heroRows: heroesRes.rows,
                partyRows: partiesRes.rows,
                activeHeroPartyRows,
                simTimeMs: freshSimMs,
                wallNowMs
              });

              const reconciled = reconcileOverduePlayerJobsInUnitOfWork(uow, freshSimMs);
              if (reconciled.didMutate) {
                await persistUnitOfWorkChanges(client, {
                  campaignId,
                  playerRow,
                  cityRows: citiesRes.rows,
                  heroRows: heroesRes.rows,
                  uow,
                  completedJobIds: reconciled.completedJobIds
                });
                const refreshedPlayer = await client.query(
                  'SELECT * FROM campaign_players WHERE campaign_id = $1 AND player_id = $2 FOR UPDATE',
                  [campaignId, ownerPlayerId]
                );
                if (refreshedPlayer.rowCount > 0) Object.assign(playerRow, refreshedPlayer.rows[0]);
                uowMutated = true;
                uowCompletedCount = reconciled.completedCount;
              }
            }

            // 3. Reconcile due expansion jobs (SETTLER_RECRUIT_COMPLETE, CITY_ESTABLISHMENT_COMPLETE) & blocked settler heads (AT-F04.3B)
            const freshCitiesForExp = uowMutated
              ? (await client.query(`SELECT * FROM cities WHERE campaign_id = $1 AND owner_player_id = $2 ORDER BY city_id ASC FOR UPDATE`, [campaignId, ownerPlayerId])).rows
              : citiesRes.rows;
            const hasDueExp = jobsRes.rows.some(
              (j) => (j.job_type === SETTLER_RECRUIT_JOB_TYPE ||
                j.job_type === CITY_ESTABLISHMENT_JOB_TYPE ||
                j.job_type === HERO_RECRUIT_JOB_TYPE) &&
                Number(j.due_sim_time_ms) <= freshSimMs
            );
            const hasBlockedSettler = freshCitiesForExp.some((c) => Array.isArray(c.recruitment_queue) && c.recruitment_queue.length > 0 && c.recruitment_queue[0] && c.recruitment_queue[0].status !== 'training');
            let expCompletedCount = 0;
            let expMutated = false;
            if (hasDueExp || hasBlockedSettler) {
              const expRes = await reconcileDueExpansionJobsInTx(client, {
                campaignRow: freshCamp.rows[0],
                playerRow,
                cityRows: freshCitiesForExp,
                simTimeMs: freshSimMs
              });
              expCompletedCount = expRes.completedCount || 0;
              expMutated = Boolean(expRes.didMutate);
            }

            if (uowMutated || expMutated) {
              await client.query('COMMIT');
              const doneCount = uowCompletedCount + expCompletedCount;
              totalCompleted += doneCount;
              metrics.jobsCompleted += doneCount;
            } else {
              await client.query('ROLLBACK');
            }
          } catch (err) {
            try { await client.query('ROLLBACK'); } catch (_rbErr) {}
            tickHadError = true;
            _recordSanitizedError(err, campaignId);
            if (logger && typeof logger.error === 'function') {
              logger.error({ err: err.message, campaignId, ownerPlayerId }, 'scheduler_worker_tx_error');
            }
          } finally {
            client.release();
          }
        }
      }
      if (!tickHadError) {
        metrics.lastSuccessAt = new Date().toISOString();
      }
      return { processed: totalCompleted, skippedOverlap: false };
    } catch (err) {
      _recordSanitizedError(err, null);
      throw err;
    } finally {
      inFlight = false;
    }
  }

  function start() {
    if (running) return;
    running = true;
    metrics.startedAt = new Date().toISOString();
    const scheduleNext = () => {
      if (!running) return;
      timer = setTimeout(async () => {
        try {
          await processDueJobsOnce();
        } catch (_err) {
          // Outer errors are already sanitized and recorded inside processDueJobsOnce()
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
    const nowMs = Date.now();
    const lastPollMs = metrics.lastPollAt ? new Date(metrics.lastPollAt).getTime() : null;
    const staleThresholdMs = Math.max(10_000, pollMs * 10);
    let workerState = 'stopped';
    if (running) {
      if (lastPollMs !== null && (nowMs - lastPollMs) > staleThresholdMs) {
        workerState = 'stale';
      } else if (metrics.recentErrors.length > 0 && (!metrics.lastSuccessAt || new Date(metrics.recentErrors[metrics.recentErrors.length - 1].at).getTime() > new Date(metrics.lastSuccessAt).getTime())) {
        workerState = 'degraded';
      } else {
        workerState = 'healthy';
      }
    }
    return {
      running,
      inFlight,
      workerState,
      pollMs,
      processLocal: true,
      startedAt: metrics.startedAt,
      lastPollAt: metrics.lastPollAt,
      lastSuccessAt: metrics.lastSuccessAt,
      ticks: metrics.ticks,
      jobsCompleted: metrics.jobsCompleted,
      lastLagMs: metrics.lastLagMs,
      maxLagMs: metrics.maxLagMs,
      errors: metrics.errors,
      lastError: metrics.lastError,
      recentErrors: metrics.recentErrors.slice()
    };
  }

  return {
    start,
    stop,
    processDueJobsOnce,
    getMetrics
  };
}
