// Authoritative Server Simulation Clock (MCF-03 / AT-F04.1)
// Computes monotonic campaign simulation time from persisted anchors (wall_anchor, sim_anchor, high_water_wall)
// without writing to the campaigns table on every ordinary command.
// Guards against backward OS wall-clock jumps and honors explicit administrative pause.

export function createServerClock(nowFnOrOpts) {
  const getWallNow = typeof nowFnOrOpts === 'function'
    ? nowFnOrOpts
    : (nowFnOrOpts && typeof nowFnOrOpts.nowWallMs === 'function' ? nowFnOrOpts.nowWallMs : () => Date.now());
  let lastObservedWallMs = getWallNow();

  function nowWallMs() {
    const raw = getWallNow();
    if (typeof raw === 'number' && isFinite(raw) && raw > lastObservedWallMs) {
      lastObservedWallMs = raw;
    }
    return lastObservedWallMs;
  }

  function computeCampaignSimTimeMs(campaignRow, explicitWallNowMs) {
    if (!campaignRow) return 0;
    const simAnchor = Number(campaignRow.clock_sim_anchor_ms ?? campaignRow.clockSimAnchorMs ?? 0);
    const paused = Boolean(campaignRow.clock_paused ?? campaignRow.clockPaused);
    if (paused) {
      return simAnchor;
    }
    const wallAnchor = Number(campaignRow.clock_wall_anchor_ms ?? campaignRow.clockWallAnchorMs ?? 0);
    const highWater = Number(campaignRow.clock_high_water_wall_ms ?? campaignRow.clockHighWaterWallMs ?? wallAnchor);
    const speedMult = Number(campaignRow.clock_speed_multiplier ?? campaignRow.clockSpeedMultiplier ?? 1.0);
    const safeMult = (isFinite(speedMult) && speedMult > 0) ? speedMult : 1.0;

    const currentWall = typeof explicitWallNowMs === 'number' && isFinite(explicitWallNowMs)
      ? explicitWallNowMs
      : nowWallMs();

    // Backward OS clock jump guard: never allow effective wall time below durable high-water mark
    const effectiveWall = Math.max(currentWall, highWater, wallAnchor);
    const elapsedWallMs = Math.max(0, effectiveWall - wallAnchor);
    return Math.max(simAnchor, simAnchor + Math.round(elapsedWallMs * safeMult));
  }

  return {
    nowWallMs,
    computeCampaignSimTimeMs
  };
}

// Explicit administrative pause / resume SQL helper (updates durable anchors atomically)
export async function setCampaignClockPaused(clientOrPool, campaignId, paused, currentWallMs) {
  const isPool = Boolean(
    clientOrPool &&
    typeof clientOrPool.connect === 'function' &&
    typeof clientOrPool.release !== 'function' &&
    typeof clientOrPool.totalCount === 'number'
  );
  const client = isPool ? await clientOrPool.connect() : clientOrPool;
  const wallMs = (typeof currentWallMs === 'number' && Number.isFinite(currentWallMs)) ? Math.floor(currentWallMs) : Date.now();
  try {
    if (isPool) await client.query('BEGIN');
    const res = await client.query(
      'SELECT * FROM campaigns WHERE campaign_id = $1 FOR UPDATE',
      [campaignId]
    );
    if (res.rowCount === 0) {
      if (isPool) await client.query('ROLLBACK');
      return null;
    }
    const row = res.rows[0];
    const clock = createServerClock(() => wallMs);
    const effectiveSim = clock.computeCampaignSimTimeMs(row, wallMs);
    const newHighWater = Math.max(
      Number(row.clock_high_water_wall_ms || 0),
      Number(row.clock_wall_anchor_ms || 0),
      wallMs
    );
    const upd = await client.query(
      `UPDATE campaigns
       SET clock_wall_anchor_ms = $2,
           clock_sim_anchor_ms = $3,
           clock_high_water_wall_ms = $4,
           clock_paused = $5,
           version = version + 1
       WHERE campaign_id = $1
       RETURNING *`,
      [campaignId, newHighWater, effectiveSim, newHighWater, Boolean(paused)]
    );
    if (isPool) await client.query('COMMIT');
    return upd.rows[0];
  } catch (err) {
    if (isPool) {
      try { await client.query('ROLLBACK'); } catch (_rb) {}
    }
    throw err;
  } finally {
    if (isPool) client.release();
  }
}
