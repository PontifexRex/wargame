-- AT-F04.5B: Authoritative Guided Tasks & Overworld Strategic Abilities
-- Additive, repeat-safe migration. Applied migrations 0001..0014 remain immutable.

-- 1. Durable server simulation-time strategic buff fields on world_units (D-04: Forced Pace & Camouflage)
ALTER TABLE world_units
  ADD COLUMN IF NOT EXISTS forced_pace_until_sim_time_ms BIGINT,
  ADD COLUMN IF NOT EXISTS forced_pace_speed_bonus DOUBLE PRECISION NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS camouflaged_until_sim_time_ms BIGINT;

-- 2. Per-player, per-campaign, per-hex forage depletion state on player_world_visibility (D-04: Forage)
ALTER TABLE player_world_visibility
  ADD COLUMN IF NOT EXISTS foraged_hexes JSONB NOT NULL DEFAULT '{}'::jsonb;
