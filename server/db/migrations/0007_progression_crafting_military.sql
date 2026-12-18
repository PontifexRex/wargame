-- Aethelgard AT-F04.2B Additive Migration:
-- City-scoped garrison troop_groups persistence and unified blocked-queue wakeup flag
-- for authoritative Academy RP/research, Smeltery crafting, and GD09-11 atomic military batches.
-- Strictly additive, repeat-safe, and non-destructive.

-- 1. Persist city-owned garrison troop groups (replacing synthetic empty hydration)
ALTER TABLE cities
  ADD COLUMN IF NOT EXISTS troop_groups JSONB NOT NULL DEFAULT '[]'::jsonb;

-- 2. Unified blocked-head wakeup flag (covers construction, crafting, and research queues)
ALTER TABLE campaign_players
  ADD COLUMN IF NOT EXISTS has_blocked_queue_head BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_campaign_players_blocked_queue
  ON campaign_players(campaign_id, player_id)
  WHERE status = 'active' AND (has_blocked_construction_head = TRUE OR has_blocked_queue_head = TRUE);

-- 3. Safe backfill for pre-existing blocked heads (construction or crafting)
UPDATE campaign_players cp
SET has_blocked_queue_head = TRUE
WHERE cp.status = 'active'
  AND cp.has_blocked_queue_head = FALSE
  AND (
    cp.has_blocked_construction_head = TRUE
    OR (
      jsonb_typeof(cp.construction_queue) = 'array'
      AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(cp.construction_queue) AS elem
        WHERE elem->>'status' = 'blocked'
      )
    )
    OR EXISTS (
      SELECT 1 FROM cities ct
      WHERE ct.campaign_id = cp.campaign_id
        AND ct.owner_player_id = cp.player_id
        AND jsonb_typeof(ct.crafting_queue) = 'array'
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(ct.crafting_queue) AS ce
          WHERE ce->>'status' = 'blocked'
        )
    )
  );

-- 4. Safe RP accrual cutover: anchor missing lastAccrualAtMsByPlayer[player_id] to last_accrual_sim_ms
--    so existing players with Academies never receive retroactive RP from epoch 0.
UPDATE campaign_players cp
SET progression = jsonb_set(
  jsonb_set(
    CASE
      WHEN cp.progression IS NULL OR jsonb_typeof(cp.progression) <> 'object' THEN '{}'::jsonb
      ELSE cp.progression
    END,
    ARRAY['lastAccrualAtMsByPlayer'],
    (CASE
      WHEN jsonb_typeof(cp.progression->'lastAccrualAtMsByPlayer') = 'object' THEN cp.progression->'lastAccrualAtMsByPlayer'
      ELSE '{}'::jsonb
    END) || jsonb_build_object(cp.player_id, cp.last_accrual_sim_ms),
    TRUE
  ),
  ARRAY['lastAccrualAtMs'],
  to_jsonb(GREATEST(
    cp.last_accrual_sim_ms,
    CASE
      WHEN jsonb_typeof(cp.progression->'lastAccrualAtMs') = 'number' THEN (cp.progression->>'lastAccrualAtMs')::bigint
      ELSE 0
    END
  )),
  TRUE
)
WHERE cp.last_accrual_sim_ms > 0
  AND (
    cp.progression IS NULL
    OR jsonb_typeof(cp.progression) <> 'object'
    OR jsonb_typeof(cp.progression->'lastAccrualAtMsByPlayer') <> 'object'
    OR NOT ((cp.progression->'lastAccrualAtMsByPlayer') ? cp.player_id)
    OR (jsonb_typeof(cp.progression->'lastAccrualAtMs') = 'number' AND (cp.progression->>'lastAccrualAtMs')::bigint < cp.last_accrual_sim_ms)
  );
