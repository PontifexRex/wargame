-- Aethelgard AT-F04.2A Reconciliation Migration:
-- Backfill has_blocked_construction_head = TRUE for any pre-existing active campaign_players
-- whose construction_queue already contains a blocked entry so zero-client scheduler wakeups
-- activate them automatically without requiring a player read/command first.
-- Strictly additive, idempotent, and repeat-safe.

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
