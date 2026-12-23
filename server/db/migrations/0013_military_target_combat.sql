-- AT-F04.4B: Authoritative Hostile Military Target Combat, Scoped Battle Reports & Metadata Backfill
-- Additive, repeat-safe migration. Applied migrations 0001..0012 remain immutable.

-- 1. Persist last combat result on active/retired armies for reload continuity
ALTER TABLE world_units
  ADD COLUMN IF NOT EXISTS last_combat_result JSONB;

-- 2. Persist authoritative campaign-wide target clear metadata on world_threats (D-01)
ALTER TABLE world_threats
  ADD COLUMN IF NOT EXISTS cleared_at_sim_ms BIGINT,
  ADD COLUMN IF NOT EXISTS cleared_by_player_id TEXT,
  ADD COLUMN IF NOT EXISTS cleared_by_army_id TEXT;

CREATE INDEX IF NOT EXISTS idx_world_threats_campaign_kind
  ON world_threats (campaign_id, threat_kind, threat_id);

-- 3. Repeat-safe metadata backfill for pre-0013 military targets (blocksAccess, desc, clearedColor)
--    Uses (defaults || existing) so existing keys are preserved and reruns are strictly idempotent.
UPDATE world_threats
SET metadata = jsonb_build_object(
  'desc', 'Nearby fortified raider blockade barring Hero access to the Sunken Copper Quarry.',
  'clearedColor', '#34d399',
  'blocksAccess', '[{"accessType":"overworld_poi","targetRef":"poi_dungeon_quarry","label":"Sunken Copper Quarry"}]'::jsonb
) || COALESCE(metadata, '{}'::jsonb)
WHERE threat_kind = 'military_target'
  AND threat_id = 'mtarget_quarry_blockade'
  AND (
    metadata IS NULL
    OR NOT (metadata ? 'blocksAccess')
    OR NOT (metadata ? 'desc')
    OR NOT (metadata ? 'clearedColor')
  );

UPDATE world_threats
SET metadata = jsonb_build_object(
  'desc', 'Entrenched frontier war-camp blocking safe Hero approaches to the Whispering Mycelium Labyrinth.',
  'clearedColor', '#34d399',
  'blocksAccess', '[{"accessType":"overworld_poi","targetRef":"poi_dungeon_mycelium","label":"Whispering Mycelium Labyrinth"}]'::jsonb
) || COALESCE(metadata, '{}'::jsonb)
WHERE threat_kind = 'military_target'
  AND threat_id = 'mtarget_mycelium_war_camp'
  AND (
    metadata IS NULL
    OR NOT (metadata ? 'blocksAccess')
    OR NOT (metadata ? 'desc')
    OR NOT (metadata ? 'clearedColor')
  );

UPDATE world_threats
SET metadata = jsonb_build_object(
  'desc', '',
  'clearedColor', '#34d399',
  'blocksAccess', '[]'::jsonb
) || COALESCE(metadata, '{}'::jsonb)
WHERE threat_kind = 'military_target'
  AND (
    metadata IS NULL
    OR NOT (metadata ? 'blocksAccess')
    OR NOT (metadata ? 'clearedColor')
  );

-- 4. Strictly player-scoped durable battle history & reports (D-01 / D-02)
CREATE TABLE IF NOT EXISTS battle_reports (
  campaign_id TEXT NOT NULL,
  battle_id TEXT NOT NULL,
  owner_player_id TEXT NOT NULL,
  army_id TEXT NOT NULL,
  army_name TEXT NOT NULL,
  home_city_id TEXT,
  target_id TEXT NOT NULL,
  target_name TEXT NOT NULL,
  target_x INTEGER NOT NULL,
  target_y INTEGER NOT NULL,
  outcome TEXT NOT NULL,
  victory BOOLEAN NOT NULL,
  round_count INTEGER NOT NULL,
  started_at_sim_ms BIGINT NOT NULL,
  ended_at_sim_ms BIGINT NOT NULL,
  report_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (campaign_id, battle_id),
  CONSTRAINT fk_battle_reports_owner_player
    FOREIGN KEY (campaign_id, owner_player_id)
    REFERENCES campaign_players (campaign_id, player_id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_battle_reports_owner_recent
  ON battle_reports (campaign_id, owner_player_id, ended_at_sim_ms DESC, battle_id DESC);
