-- AT-F04.3A: Authoritative Shared World, Per-Player Fog of War, Locations & Settler Movement
-- Additive, repeat-safe migration. Applied migrations 0001..0009 remain immutable.

-- 1. Extend campaign_players with realm_stockpile (0-city resource cache destination) and unit sequence
ALTER TABLE campaign_players
  ADD COLUMN IF NOT EXISTS realm_stockpile JSONB NOT NULL DEFAULT '{"wood":50,"stone":50,"food":100,"gold":50,"water":30,"ore":0,"ingots":0}'::jsonb;

ALTER TABLE campaign_players
  ADD COLUMN IF NOT EXISTS next_unit_seq BIGINT NOT NULL DEFAULT 1;

-- 2. Enforce unique city center coordinates per campaign (safe on verified non-colliding cities)
CREATE UNIQUE INDEX IF NOT EXISTS idx_cities_campaign_xy_unique
  ON cities (campaign_id, x, y);

-- 3. Immutable/slow-changing shared campaign geography
CREATE TABLE IF NOT EXISTS campaign_worlds (
  campaign_id TEXT PRIMARY KEY REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
  width INTEGER NOT NULL DEFAULT 56,
  height INTEGER NOT NULL DEFAULT 40,
  seed_code TEXT NOT NULL,
  spawn_x INTEGER NOT NULL,
  spawn_y INTEGER NOT NULL,
  terrain_grid JSONB NOT NULL,
  world_gen_version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Shared & player-specific world locations (D-01: world_consumable | player_consumable | persistent_shared)
CREATE TABLE IF NOT EXISTS world_locations (
  campaign_id TEXT NOT NULL REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
  location_id TEXT NOT NULL,
  location_scope TEXT NOT NULL CHECK (location_scope IN ('world_consumable', 'player_consumable', 'persistent_shared')),
  location_type TEXT NOT NULL,
  owner_player_id TEXT,
  name TEXT NOT NULL,
  x INTEGER NOT NULL,
  y INTEGER NOT NULL,
  depleted BOOLEAN NOT NULL DEFAULT FALSE,
  depleted_by_player_id TEXT,
  depleted_at_sim_ms BIGINT,
  reward_spec JSONB NOT NULL DEFAULT '{}'::jsonb,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (campaign_id, location_id),
  CONSTRAINT chk_world_locations_owner_scope CHECK (
    (location_scope = 'player_consumable' AND owner_player_id IS NOT NULL) OR
    (location_scope <> 'player_consumable' AND owner_player_id IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_world_locations_campaign_xy
  ON world_locations (campaign_id, x, y);

CREATE INDEX IF NOT EXISTS idx_world_locations_owner
  ON world_locations (campaign_id, owner_player_id)
  WHERE owner_player_id IS NOT NULL;

-- 5. One-time deterministic personal location seeding ledger per player (no duplicate seeding on reload/switch/founding)
CREATE TABLE IF NOT EXISTS player_location_grants (
  campaign_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  grant_key TEXT NOT NULL,
  seed_version INTEGER NOT NULL DEFAULT 1,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (campaign_id, player_id, grant_key),
  CONSTRAINT fk_player_location_grants_player
    FOREIGN KEY (campaign_id, player_id)
    REFERENCES campaign_players (campaign_id, player_id)
    ON DELETE CASCADE
);

-- 6. Shared world threats (wandering hostiles & military targets; read-only placement in AT-F04.3A for settler encounter parity)
CREATE TABLE IF NOT EXISTS world_threats (
  campaign_id TEXT NOT NULL REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
  threat_id TEXT NOT NULL,
  threat_kind TEXT NOT NULL CHECK (threat_kind IN ('hostile', 'military_target')),
  archetype_id TEXT NOT NULL,
  name TEXT NOT NULL,
  x INTEGER NOT NULL,
  y INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  alive BOOLEAN NOT NULL DEFAULT TRUE,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (campaign_id, threat_id)
);

CREATE INDEX IF NOT EXISTS idx_world_threats_campaign_xy
  ON world_threats (campaign_id, x, y);

-- 7. Independently persisted player-owned world units (Settlers in AT-F04.3A; extensible to armies/parties in .4/.5)
CREATE TABLE IF NOT EXISTS world_units (
  campaign_id TEXT NOT NULL,
  unit_id TEXT NOT NULL,
  owner_player_id TEXT NOT NULL,
  origin_city_id TEXT,
  unit_type TEXT NOT NULL,
  is_expansion_unit BOOLEAN NOT NULL DEFAULT FALSE,
  name TEXT NOT NULL,
  short_name TEXT NOT NULL,
  x INTEGER NOT NULL,
  y INTEGER NOT NULL,
  hp INTEGER NOT NULL DEFAULT 100,
  max_hp INTEGER NOT NULL DEFAULT 100,
  vision_radius INTEGER NOT NULL DEFAULT 4,
  speed_multiplier DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  status TEXT NOT NULL DEFAULT 'idle',
  alive BOOLEAN NOT NULL DEFAULT TRUE,
  march_plan JSONB,
  establishment_plan JSONB,
  version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (campaign_id, unit_id),
  CONSTRAINT fk_world_units_owner_player
    FOREIGN KEY (campaign_id, owner_player_id)
    REFERENCES campaign_players (campaign_id, player_id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_world_units_owner_alive
  ON world_units (campaign_id, owner_player_id, alive);

CREATE INDEX IF NOT EXISTS idx_world_units_campaign_xy
  ON world_units (campaign_id, x, y)
  WHERE alive = TRUE;

-- 8. City footprint & future establishment claim integrity foundation (supports multi-tile/overlapping footprints in AT-F04.3B)
CREATE TABLE IF NOT EXISTS world_footprint_claims (
  campaign_id TEXT NOT NULL REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
  claim_id TEXT NOT NULL,
  claim_kind TEXT NOT NULL CHECK (claim_kind IN ('city', 'establishment')),
  owner_player_id TEXT NOT NULL,
  city_id TEXT,
  unit_id TEXT,
  center_x INTEGER NOT NULL,
  center_y INTEGER NOT NULL,
  footprint_radius INTEGER NOT NULL DEFAULT 0 CHECK (footprint_radius >= 0),
  city_name TEXT,
  job_id TEXT,
  start_sim_time_ms BIGINT NOT NULL DEFAULT 0,
  due_sim_time_ms BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (campaign_id, claim_id),
  CONSTRAINT fk_world_footprint_claims_owner
    FOREIGN KEY (campaign_id, owner_player_id)
    REFERENCES campaign_players (campaign_id, player_id)
    ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS world_footprint_tiles (
  campaign_id TEXT NOT NULL,
  x INTEGER NOT NULL,
  y INTEGER NOT NULL,
  claim_id TEXT NOT NULL,
  owner_player_id TEXT NOT NULL,
  PRIMARY KEY (campaign_id, x, y),
  CONSTRAINT fk_world_footprint_tiles_claim
    FOREIGN KEY (campaign_id, claim_id)
    REFERENCES world_footprint_claims (campaign_id, claim_id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_world_footprint_tiles_claim
  ON world_footprint_tiles (campaign_id, claim_id);

-- 9. Per-player fog of war & persisted last-known snapshots (D-02 & D-03)
CREATE TABLE IF NOT EXISTS player_world_visibility (
  campaign_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  explored_bitmap BYTEA NOT NULL,
  last_known_cities JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_known_locations JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_known_threats JSONB NOT NULL DEFAULT '{}'::jsonb,
  version BIGINT NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (campaign_id, player_id),
  CONSTRAINT fk_player_world_visibility_player
    FOREIGN KEY (campaign_id, player_id)
    REFERENCES campaign_players (campaign_id, player_id)
    ON DELETE CASCADE
);

-- 10. Allow scheduled_jobs without a city_id (e.g., 0-city pioneer settler march jobs) while preserving existing NOT NULL default ''
ALTER TABLE scheduled_jobs
  ALTER COLUMN city_id SET DEFAULT '';
