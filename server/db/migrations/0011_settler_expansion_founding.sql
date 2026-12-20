-- AT-F04.3B: Authoritative Settler Recruitment, City Founding & AT-F04.3A Integrity Reconciliation
-- Additive, repeat-safe migration. Applied migrations 0001..0010 remain immutable.

-- 1. Reconcile AT-F04.3A Finding #1: Composite ownership FK on world_locations for player_consumable cascade
--    Standard PostgreSQL MATCH SIMPLE permits NULL owner_player_id for world_consumable/persistent_shared rows
--    while enforcing referential integrity and ON DELETE CASCADE whenever owner_player_id IS NOT NULL.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_world_locations_owner_player'
  ) THEN
    ALTER TABLE world_locations
      ADD CONSTRAINT fk_world_locations_owner_player
      FOREIGN KEY (campaign_id, owner_player_id)
      REFERENCES campaign_players (campaign_id, player_id)
      ON DELETE CASCADE;
  END IF;
END
$$;

-- 2. Reconcile AT-F04.3A Finding #3: Partial unique indexes on world_footprint_claims + repeat-safe city claim backfill
CREATE UNIQUE INDEX IF NOT EXISTS idx_world_footprint_claims_city_unique
  ON world_footprint_claims (campaign_id, city_id)
  WHERE claim_kind = 'city' AND city_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_world_footprint_claims_unit_unique
  ON world_footprint_claims (campaign_id, unit_id)
  WHERE claim_kind = 'establishment' AND unit_id IS NOT NULL;

INSERT INTO world_footprint_claims (
  campaign_id, claim_id, claim_kind, owner_player_id, city_id,
  center_x, center_y, footprint_radius, city_name, start_sim_time_ms
)
SELECT
  c.campaign_id,
  'claim_city_' || c.city_id,
  'city',
  c.owner_player_id,
  c.city_id,
  c.x,
  c.y,
  0,
  c.name,
  COALESCE(c.founded_at_sim_ms, 0)
FROM cities c
WHERE NOT EXISTS (
  SELECT 1 FROM world_footprint_claims wfc
  WHERE wfc.campaign_id = c.campaign_id
    AND wfc.claim_kind = 'city'
    AND wfc.city_id = c.city_id
)
ON CONFLICT DO NOTHING;

INSERT INTO world_footprint_tiles (
  campaign_id, x, y, claim_id, owner_player_id
)
SELECT
  c.campaign_id,
  c.x,
  c.y,
  wfc.claim_id,
  c.owner_player_id
FROM cities c
JOIN world_footprint_claims wfc
  ON wfc.campaign_id = c.campaign_id
 AND wfc.claim_kind = 'city'
 AND wfc.city_id = c.city_id
ON CONFLICT (campaign_id, x, y) DO NOTHING;

-- 3. Stable per-campaign city sequence counter for concurrent authoritative city founding
ALTER TABLE campaigns
  ADD COLUMN IF NOT EXISTS next_city_seq BIGINT NOT NULL DEFAULT 1;

UPDATE campaigns cam
SET next_city_seq = GREATEST(
  cam.next_city_seq,
  COALESCE((SELECT COUNT(*)::bigint + 1 FROM cities c WHERE c.campaign_id = cam.campaign_id), 1)
);
