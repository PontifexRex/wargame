-- AT-F04.4A: Authoritative Field Army Deployment, Patrol, Redirect, Return & Barracks Reintegration
-- Additive, repeat-safe migration. Applied migrations 0001..0011 remain immutable.

-- 1. Field army lifecycle fields on existing world_units table
--    origin_city_id maps consistently to homeCityId.
ALTER TABLE world_units
  ADD COLUMN IF NOT EXISTS display_number INTEGER,
  ADD COLUMN IF NOT EXISTS stay_deployed BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS troop_groups JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS objective JSONB,
  ADD COLUMN IF NOT EXISTS reintegrated BOOLEAN NOT NULL DEFAULT FALSE;

-- 2. Partial index for active deployed field armies (capacity conservation & player queries)
CREATE INDEX IF NOT EXISTS idx_world_units_active_armies_owner
  ON world_units (campaign_id, owner_player_id, origin_city_id)
  WHERE unit_type = 'army' AND alive = TRUE AND reintegrated = FALSE;

-- 3. Monotonic per-campaign army sequence counter (never reused)
ALTER TABLE campaigns
  ADD COLUMN IF NOT EXISTS next_army_seq BIGINT NOT NULL DEFAULT 1;
