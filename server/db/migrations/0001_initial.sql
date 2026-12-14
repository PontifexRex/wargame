-- Aethelgard Authoritative Backend Initial Migration (MCF-03 / AT-F04.1)
-- Compatible with PostgreSQL 17. Idempotent CREATE IF NOT EXISTS for clean bootstrap.

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 1. Better Auth Core Tables (exact Better Auth PG column names)
CREATE TABLE IF NOT EXISTS "user" (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  "emailVerified" BOOLEAN NOT NULL DEFAULT FALSE,
  image TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS "session" (
  id TEXT PRIMARY KEY,
  "expiresAt" TIMESTAMPTZ NOT NULL,
  token TEXT NOT NULL UNIQUE,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "ipAddress" TEXT,
  "userAgent" TEXT,
  "userId" TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_session_user_id ON "session"("userId");

CREATE TABLE IF NOT EXISTS "account" (
  id TEXT PRIMARY KEY,
  "accountId" TEXT NOT NULL,
  "providerId" TEXT NOT NULL,
  "userId" TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  "accessToken" TEXT,
  "refreshToken" TEXT,
  "idToken" TEXT,
  "accessTokenExpiresAt" TIMESTAMPTZ,
  "refreshTokenExpiresAt" TIMESTAMPTZ,
  scope TEXT,
  password TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_account_user_id ON "account"("userId");

CREATE TABLE IF NOT EXISTS "verification" (
  id TEXT PRIMARY KEY,
  identifier TEXT NOT NULL,
  value TEXT NOT NULL,
  "expiresAt" TIMESTAMPTZ NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Scoped Authoritative Domain Aggregates
CREATE TABLE IF NOT EXISTS campaigns (
  campaign_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  seed_code TEXT NOT NULL,
  schema_version TEXT NOT NULL DEFAULT 'v1.0.0-wargame-sim',
  world_config JSONB NOT NULL DEFAULT '{}'::jsonb,
  clock_wall_anchor_ms BIGINT NOT NULL,
  clock_sim_anchor_ms BIGINT NOT NULL DEFAULT 0,
  clock_high_water_wall_ms BIGINT NOT NULL,
  clock_speed_multiplier DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  clock_paused BOOLEAN NOT NULL DEFAULT FALSE,
  version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS campaign_players (
  campaign_id TEXT NOT NULL REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
  player_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  house_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  construction_queue JSONB NOT NULL DEFAULT '[]'::jsonb,
  progression JSONB NOT NULL DEFAULT '{}'::jsonb,
  tasks JSONB NOT NULL DEFAULT '{}'::jsonb,
  next_event_seq BIGINT NOT NULL DEFAULT 1,
  next_job_seq BIGINT NOT NULL DEFAULT 1,
  version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (campaign_id, player_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_campaign_players_account_unique ON campaign_players(campaign_id, account_id);

CREATE TABLE IF NOT EXISTS cities (
  campaign_id TEXT NOT NULL,
  city_id TEXT NOT NULL,
  owner_player_id TEXT NOT NULL,
  name TEXT NOT NULL,
  x INTEGER NOT NULL,
  y INTEGER NOT NULL,
  level INTEGER NOT NULL DEFAULT 1,
  founded_at_sim_ms BIGINT NOT NULL DEFAULT 0,
  civic_instance_id TEXT,
  stockpile JSONB NOT NULL,
  buildings JSONB NOT NULL,
  plots JSONB NOT NULL,
  population JSONB NOT NULL,
  crafting_queue JSONB NOT NULL DEFAULT '[]'::jsonb,
  recruitment_queue JSONB NOT NULL DEFAULT '[]'::jsonb,
  troop_training_queue JSONB NOT NULL DEFAULT '[]'::jsonb,
  accounting_log JSONB NOT NULL DEFAULT '[]'::jsonb,
  storage_meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (campaign_id, city_id),
  CONSTRAINT fk_cities_owner_player
    FOREIGN KEY (campaign_id, owner_player_id)
    REFERENCES campaign_players(campaign_id, player_id)
    ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_cities_owner ON cities(campaign_id, owner_player_id);

-- 3. Durable Idempotency Receipts (Tombstones retained; never TTL-deleted into re-executability)
CREATE TABLE IF NOT EXISTS command_receipts (
  campaign_id TEXT NOT NULL REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  command_id TEXT NOT NULL UNIQUE,
  command_type TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('accepted', 'rejected')),
  outcome_code TEXT NOT NULL,
  response_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (campaign_id, account_id, player_id, idempotency_key)
);

-- 4. Durable Scheduled Jobs (Authoritative server-side construction completion queue)
CREATE TABLE IF NOT EXISTS scheduled_jobs (
  job_id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
  owner_player_id TEXT NOT NULL,
  city_id TEXT NOT NULL,
  job_type TEXT NOT NULL,
  queue_item_id TEXT,
  due_sim_time_ms BIGINT NOT NULL,
  seq BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'cancelled')),
  payload JSONB NOT NULL,
  completed_at_sim_ms BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_due
  ON scheduled_jobs(due_sim_time_ms ASC, seq ASC)
  WHERE status = 'pending';
CREATE UNIQUE INDEX IF NOT EXISTS idx_scheduled_jobs_active_qi
  ON scheduled_jobs(campaign_id, queue_item_id)
  WHERE status = 'pending' AND queue_item_id IS NOT NULL;

-- 5. Commit-Safe Recipient-Scoped Event Outbox
CREATE TABLE IF NOT EXISTS player_events (
  campaign_id TEXT NOT NULL,
  recipient_player_id TEXT NOT NULL,
  event_seq BIGINT NOT NULL,
  topic TEXT NOT NULL,
  sim_time_ms BIGINT NOT NULL,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (campaign_id, recipient_player_id, event_seq),
  CONSTRAINT fk_player_events_recipient
    FOREIGN KEY (campaign_id, recipient_player_id)
    REFERENCES campaign_players(campaign_id, player_id)
    ON DELETE CASCADE
);
