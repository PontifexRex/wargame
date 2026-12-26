-- AT-F04.6A: Authoritative Hero Training, Field Qualification & Practice Hall Sessions
-- Additive, repeat-safe migration. Applied migrations 0001..0015 remain immutable.
-- Scopes sessions, action receipts, versions, and active-participant locks to the session
-- and its participants (D-02 revised: NO player-wide active-session uniqueness constraint).

-- 1. Durable Tactical Sessions (Practice Hall in 4.6A; Integrated Dungeon Expeditions in 4.6B)
CREATE TABLE IF NOT EXISTS dungeon_sessions (
  session_id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
  owner_player_id TEXT NOT NULL,
  session_kind TEXT NOT NULL CHECK (session_kind IN ('practice_hall', 'dungeon')),
  hero_id TEXT NOT NULL,
  party_unit_id TEXT,
  city_id TEXT,
  dungeon_id TEXT,
  course_id TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'exited', 'extracted', 'defeated', 'abandoned')),
  turn INTEGER NOT NULL DEFAULT 0,
  version BIGINT NOT NULL DEFAULT 1,
  rng_state JSONB,
  session_state JSONB NOT NULL DEFAULT '{}'::jsonb,
  outcome_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ,
  CONSTRAINT fk_dungeon_sessions_owner_player
    FOREIGN KEY (campaign_id, owner_player_id)
    REFERENCES campaign_players(campaign_id, player_id)
    ON DELETE CASCADE,
  CONSTRAINT fk_dungeon_sessions_hero
    FOREIGN KEY (campaign_id, hero_id)
    REFERENCES player_heroes(campaign_id, hero_id)
    ON DELETE CASCADE
);

-- D-02 Revised Active Participant Exclusivity (NO player-wide active-session cap!)
-- Each hero can participate in at most one active tactical session (practice or dungeon) at a time.
CREATE UNIQUE INDEX IF NOT EXISTS idx_dungeon_sessions_active_hero
  ON dungeon_sessions (campaign_id, hero_id)
  WHERE status = 'active';

-- Each party unit can participate in at most one active expedition at a time (4.6B readiness).
CREATE UNIQUE INDEX IF NOT EXISTS idx_dungeon_sessions_active_party
  ON dungeon_sessions (campaign_id, party_unit_id)
  WHERE status = 'active' AND party_unit_id IS NOT NULL;

-- Limit active dungeon expeditions to one per (campaign, player, dungeon) across all floors (4.6B readiness).
CREATE UNIQUE INDEX IF NOT EXISTS idx_dungeon_sessions_active_player_dungeon
  ON dungeon_sessions (campaign_id, owner_player_id, dungeon_id)
  WHERE status = 'active' AND session_kind = 'dungeon' AND dungeon_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_dungeon_sessions_player_status
  ON dungeon_sessions (campaign_id, owner_player_id, session_kind, status);

-- 2. Session-Scoped Idempotency Receipts for Practice / Dungeon Actions
-- Checked BEFORE expectedVersion so duplicate retries return the cached receipt cleanly.
CREATE TABLE IF NOT EXISTS dungeon_action_receipts (
  campaign_id TEXT NOT NULL REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES dungeon_sessions(session_id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  command_id TEXT NOT NULL UNIQUE,
  action_type TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  status TEXT NOT NULL,
  outcome_code TEXT NOT NULL,
  response_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (campaign_id, session_id, account_id, player_id, idempotency_key)
);

-- 3. Durable Exact-Once Hero Field Activity Deduplication Beyond Bounded Ring Buffer
-- Ensures march jobs, strategic ability commands, and future dungeon events qualify each hero at most once.
CREATE TABLE IF NOT EXISTS hero_field_activity_receipts (
  campaign_id TEXT NOT NULL REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
  hero_id TEXT NOT NULL,
  source_key TEXT NOT NULL,
  activity_type TEXT NOT NULL,
  sim_time_ms BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (campaign_id, hero_id, source_key),
  CONSTRAINT fk_hero_field_activity_hero
    FOREIGN KEY (campaign_id, hero_id)
    REFERENCES player_heroes(campaign_id, hero_id)
    ON DELETE CASCADE
);
