-- Aethelgard AT-F04.2A / ACC-01 Additive Migration:
-- Authoritative City Economy Cursors/Carry & Player-Scoped Accelerator Inventory / Lifetime Entitlements.
-- Strictly additive, repeat-safe, and non-destructive. Preserves all existing dev/test data.

-- 1. Durable per-player economy accrual cursor, tick phase, and blocked-head wakeup flag
ALTER TABLE campaign_players
  ADD COLUMN IF NOT EXISTS last_accrual_sim_ms BIGINT NOT NULL DEFAULT 0;

ALTER TABLE campaign_players
  ADD COLUMN IF NOT EXISTS next_resource_tick_ms BIGINT NOT NULL DEFAULT 5000;

ALTER TABLE campaign_players
  ADD COLUMN IF NOT EXISTS has_blocked_construction_head BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_campaign_players_blocked_head
  ON campaign_players(campaign_id, player_id)
  WHERE status = 'active' AND has_blocked_construction_head = TRUE;

-- 2. Durable per-city fractional production & sustenance carry-over (5s tick equivalence)
ALTER TABLE cities
  ADD COLUMN IF NOT EXISTS economy_carry JSONB NOT NULL DEFAULT '{"productionCarry":{},"sustenanceCarry":{}}'::jsonb;

-- 3. Extensible player-scoped inventory stacks (ACC-01: keyed by canonical item_key e.g. acc:<category>:<durationSec>)
CREATE TABLE IF NOT EXISTS player_inventory_stacks (
  campaign_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  item_key TEXT NOT NULL,
  item_type TEXT NOT NULL DEFAULT 'accelerator' CHECK (item_type IN ('accelerator')),
  category TEXT NOT NULL CHECK (category IN ('construction', 'research', 'military_training', 'universal')),
  duration_sec INTEGER NOT NULL CHECK (duration_sec >= 1 AND duration_sec <= 2592000),
  quantity INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (campaign_id, player_id, item_key),
  CONSTRAINT fk_player_inventory_stacks_player
    FOREIGN KEY (campaign_id, player_id)
    REFERENCES campaign_players(campaign_id, player_id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_player_inventory_stacks_lookup
  ON player_inventory_stacks(campaign_id, player_id, category, duration_sec);

-- 4. Durable lifetime player entitlement markers (independent of stack balances & config versions)
CREATE TABLE IF NOT EXISTS player_entitlements (
  campaign_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  entitlement_key TEXT NOT NULL,
  config_version TEXT NOT NULL,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (campaign_id, player_id, entitlement_key),
  CONSTRAINT fk_player_entitlements_player
    FOREIGN KEY (campaign_id, player_id)
    REFERENCES campaign_players(campaign_id, player_id)
    ON DELETE CASCADE
);

-- 5. Safe cutover initialization for pre-existing campaign_players rows:
--    Anchor existing players' accrual cursor to their campaign's current authoritative simulation instant
--    so upgrading does NOT create a retroactive production windfall or skip pending construction jobs.
--    Does NOT insert player_entitlements (existing players receive explicit admin grants only per ACC-R06).
UPDATE campaign_players cp
SET
  last_accrual_sim_ms = sub.cutover_sim_ms,
  next_resource_tick_ms = ((sub.cutover_sim_ms / 5000) + 1) * 5000
FROM (
  SELECT
    c.campaign_id,
    CASE
      WHEN c.clock_paused THEN GREATEST(0, c.clock_sim_anchor_ms)
      ELSE GREATEST(
        0,
        c.clock_sim_anchor_ms + FLOOR(
          GREATEST(
            0,
            GREATEST(
              (EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT,
              c.clock_high_water_wall_ms,
              c.clock_wall_anchor_ms
            ) - c.clock_wall_anchor_ms
          ) * GREATEST(0.0, c.clock_speed_multiplier)
        )::BIGINT
      )
    END AS cutover_sim_ms
  FROM campaigns c
) sub
WHERE cp.campaign_id = sub.campaign_id
  AND cp.last_accrual_sim_ms = 0
  AND sub.cutover_sim_ms > 0;

-- 6. Backfill has_blocked_construction_head for any pre-existing blocked construction queues
UPDATE campaign_players cp
SET has_blocked_construction_head = TRUE
WHERE cp.status = 'active'
  AND cp.has_blocked_construction_head = FALSE
  AND jsonb_typeof(cp.construction_queue) = 'array'
  AND EXISTS (
    SELECT 1
    FROM jsonb_array_elements(cp.construction_queue) AS elem
    WHERE elem->>'status' = 'blocked'
  );
