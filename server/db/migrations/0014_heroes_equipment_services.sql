-- AT-F04.5A: Authoritative Heroes, Field Parties, Equipment, City Vault/Provisions & Services
-- Additive, repeat-safe migration. Applied migrations 0001..0013 remain immutable.

-- 1. Authoritative player-scoped Heroes table (one record & one party membership per hero)
CREATE TABLE IF NOT EXISTS player_heroes (
  campaign_id TEXT NOT NULL,
  hero_id TEXT NOT NULL,
  owner_player_id TEXT NOT NULL,
  home_city_id TEXT,
  party_id TEXT,
  class_id TEXT NOT NULL,
  name TEXT NOT NULL,
  level INTEGER NOT NULL DEFAULT 1,
  xp INTEGER NOT NULL DEFAULT 0,
  bag_capacity INTEGER NOT NULL DEFAULT 16,
  hero_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (campaign_id, hero_id),
  CONSTRAINT fk_player_heroes_owner_player
    FOREIGN KEY (campaign_id, owner_player_id)
    REFERENCES campaign_players (campaign_id, player_id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_player_heroes_owner
  ON player_heroes (campaign_id, owner_player_id, hero_id);

-- 2. Authoritative player-scoped Parties table (stable party_id -> world_units.unit_id association)
CREATE TABLE IF NOT EXISTS player_parties (
  campaign_id TEXT NOT NULL,
  party_id TEXT NOT NULL,
  owner_player_id TEXT NOT NULL,
  leader_hero_id TEXT NOT NULL,
  member_hero_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  city_id TEXT,
  version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (campaign_id, party_id),
  CONSTRAINT fk_player_parties_owner_player
    FOREIGN KEY (campaign_id, owner_player_id)
    REFERENCES campaign_players (campaign_id, player_id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_player_parties_owner
  ON player_parties (campaign_id, owner_player_id, party_id);

-- 3. Player roster metadata & durable stats (preserving evidence needed by 4.5B tasks)
ALTER TABLE campaign_players
  ADD COLUMN IF NOT EXISTS roster_meta JSONB NOT NULL DEFAULT '{"maxHeroes":3,"overallLeaderHeroId":null}'::jsonb,
  ADD COLUMN IF NOT EXISTS player_stats JSONB NOT NULL DEFAULT '{"skirmishesWon":0,"expeditionsBanked":0,"troopsTrained":0,"heroesRecruited":0,"totalUnitSteps":0}'::jsonb;

-- 4. Dedicated City Vault storage, Apothecary provisions & Lapidary gems (backfilled repeat-safely from storage_meta)
ALTER TABLE cities
  ADD COLUMN IF NOT EXISTS vault_storage JSONB,
  ADD COLUMN IF NOT EXISTS provisions JSONB NOT NULL DEFAULT '{"potions":0,"recalls":0}'::jsonb,
  ADD COLUMN IF NOT EXISTS gems JSONB NOT NULL DEFAULT '{"ruby":0,"emerald":0,"sapphire":0,"topaz":0,"void_diamond":0}'::jsonb;

UPDATE cities
SET vault_storage = COALESCE(
  storage_meta->'storage',
  jsonb_build_object(
    'id', 'city_storage_' || city_id,
    'name', name || ' Vault Storage',
    'capacity', 200,
    'items', '[]'::jsonb
  )
)
WHERE vault_storage IS NULL;

UPDATE cities
SET provisions = storage_meta->'provisions'
WHERE storage_meta ? 'provisions'
  AND provisions = '{"potions":0,"recalls":0}'::jsonb;

UPDATE cities
SET gems = storage_meta->'gems'
WHERE storage_meta ? 'gems'
  AND gems = '{"ruby":0,"emerald":0,"sapphire":0,"topaz":0,"void_diamond":0}'::jsonb;

-- 5. Hero Vanguard party unit fields on world_units (D-01 / D-02)
ALTER TABLE world_units
  ADD COLUMN IF NOT EXISTS leader_hero_id TEXT,
  ADD COLUMN IF NOT EXISTS hero_class_id TEXT,
  ADD COLUMN IF NOT EXISTS cargo JSONB,
  ADD COLUMN IF NOT EXISTS skirmish_stranded BOOLEAN NOT NULL DEFAULT FALSE;

-- Prevent any hero from ever having two active Vanguard units concurrently
CREATE UNIQUE INDEX IF NOT EXISTS idx_world_units_active_hero_party_leader
  ON world_units (campaign_id, leader_hero_id)
  WHERE unit_type = 'hero_party' AND alive = TRUE AND leader_hero_id IS NOT NULL;
