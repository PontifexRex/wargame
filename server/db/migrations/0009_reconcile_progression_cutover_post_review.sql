-- AT-F04.2D.1: Additive, repeat-safe post-review reconciliation of progression RP accrual cutover
-- and blocked-queue-head wakeup flags for databases that applied pre-review 0008.
-- Preserves 0007 and 0008 unchanged. Uses IS DISTINCT FROM to handle SQL NULL / missing JSON keys.
-- Never regresses valid advanced cursors, never replays credited intervals, and never drops data.

-- 1. Reconcile progression.lastAccrualAtMsByPlayer[player_id] and scalar progression.lastAccrualAtMs
--    when missing, NULL, non-object, malformed (non-number), or behind last_accrual_sim_ms.
UPDATE campaign_players cp
SET progression = jsonb_set(
  jsonb_set(
    CASE
      WHEN cp.progression IS NULL OR jsonb_typeof(cp.progression) IS DISTINCT FROM 'object' THEN '{}'::jsonb
      ELSE cp.progression
    END,
    ARRAY['lastAccrualAtMsByPlayer'],
    (CASE
      WHEN jsonb_typeof(cp.progression->'lastAccrualAtMsByPlayer') = 'object' THEN cp.progression->'lastAccrualAtMsByPlayer'
      ELSE '{}'::jsonb
    END) || jsonb_build_object(
      cp.player_id,
      GREATEST(
        cp.last_accrual_sim_ms,
        CASE
          WHEN jsonb_typeof(cp.progression->'lastAccrualAtMsByPlayer') = 'object'
           AND jsonb_typeof((cp.progression->'lastAccrualAtMsByPlayer')->cp.player_id) = 'number'
            THEN FLOOR(((cp.progression->'lastAccrualAtMsByPlayer')->>cp.player_id)::numeric)::bigint
          ELSE 0
        END
      )
    ),
    TRUE
  ),
  ARRAY['lastAccrualAtMs'],
  to_jsonb(GREATEST(
    cp.last_accrual_sim_ms,
    CASE
      WHEN jsonb_typeof(cp.progression->'lastAccrualAtMs') = 'number'
        THEN FLOOR((cp.progression->>'lastAccrualAtMs')::numeric)::bigint
      ELSE 0
    END,
    CASE
      WHEN jsonb_typeof(cp.progression->'lastAccrualAtMsByPlayer') = 'object'
       AND jsonb_typeof((cp.progression->'lastAccrualAtMsByPlayer')->cp.player_id) = 'number'
        THEN FLOOR(((cp.progression->'lastAccrualAtMsByPlayer')->>cp.player_id)::numeric)::bigint
      ELSE 0
    END
  )),
  TRUE
)
WHERE cp.last_accrual_sim_ms > 0
  AND (
    cp.progression IS NULL
    OR jsonb_typeof(cp.progression) IS DISTINCT FROM 'object'
    OR jsonb_typeof(cp.progression->'lastAccrualAtMsByPlayer') IS DISTINCT FROM 'object'
    OR NOT ((cp.progression->'lastAccrualAtMsByPlayer') ? cp.player_id)
    OR jsonb_typeof((cp.progression->'lastAccrualAtMsByPlayer')->cp.player_id) IS DISTINCT FROM 'number'
    OR FLOOR(((cp.progression->'lastAccrualAtMsByPlayer')->>cp.player_id)::numeric)::bigint < cp.last_accrual_sim_ms
    OR NOT (cp.progression ? 'lastAccrualAtMs')
    OR jsonb_typeof(cp.progression->'lastAccrualAtMs') IS DISTINCT FROM 'number'
    OR FLOOR((cp.progression->>'lastAccrualAtMs')::numeric)::bigint < GREATEST(
         cp.last_accrual_sim_ms,
         CASE
           WHEN jsonb_typeof(cp.progression->'lastAccrualAtMsByPlayer') = 'object'
            AND jsonb_typeof((cp.progression->'lastAccrualAtMsByPlayer')->cp.player_id) = 'number'
             THEN FLOOR(((cp.progression->'lastAccrualAtMsByPlayer')->>cp.player_id)::numeric)::bigint
           ELSE 0
         END
       )
  );

-- 2. Reconcile has_blocked_queue_head across construction, crafting, military, and research queues
UPDATE campaign_players cp
SET has_blocked_queue_head = TRUE
WHERE cp.status = 'active'
  AND cp.has_blocked_queue_head = FALSE
  AND (
    cp.has_blocked_construction_head = TRUE
    OR EXISTS (
      SELECT 1
      FROM cities c
      WHERE c.campaign_id = cp.campaign_id
        AND c.owner_player_id = cp.player_id
        AND (
          (jsonb_typeof(c.crafting_queue) = 'array' AND EXISTS (
            SELECT 1 FROM jsonb_array_elements(c.crafting_queue) AS elem
            WHERE elem->>'status' = 'blocked'
          ))
          OR
          (jsonb_typeof(c.troop_training_queue) = 'array' AND EXISTS (
            SELECT 1 FROM jsonb_array_elements(c.troop_training_queue) AS elem
            WHERE elem->>'status' = 'blocked'
          ))
        )
    )
    OR (
      jsonb_typeof(cp.progression->'researchQueues') = 'object'
      AND jsonb_typeof(cp.progression->'researchQueues'->cp.player_id->'pendingItems') = 'array'
      AND EXISTS (
        SELECT 1
        FROM jsonb_array_elements(cp.progression->'researchQueues'->cp.player_id->'pendingItems') AS elem
        WHERE elem->>'status' = 'blocked'
      )
    )
    OR (
      jsonb_typeof(cp.progression->'researchQueue') = 'object'
      AND jsonb_typeof(cp.progression->'researchQueue'->'pendingItems') = 'array'
      AND EXISTS (
        SELECT 1
        FROM jsonb_array_elements(cp.progression->'researchQueue'->'pendingItems') AS elem
        WHERE elem->>'status' = 'blocked'
      )
    )
  );
