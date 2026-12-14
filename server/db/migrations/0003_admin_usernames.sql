-- Aethelgard Administrator Username Identity Migration (ADM-01B.2)
-- Non-destructive additive migration: adds optional case-insensitive unique username to Better Auth "user"
-- and safely backfills usernames for any existing administrator accounts without losing data or sessions.

ALTER TABLE "user"
  ADD COLUMN IF NOT EXISTS username TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_username_lower
  ON "user"(LOWER(username))
  WHERE username IS NOT NULL;

-- Safely backfill username for existing administrator identities that only had an email
-- Uses email local-part (e.g. admin@aethelgard.local -> admin), appending short id suffix only on collision.
WITH admins_missing_username AS (
  SELECT u.id,
         regexp_replace(split_part(LOWER(u.email), '@', 1), '[^a-z0-9._-]', '_', 'g') AS base_name,
         ROW_NUMBER() OVER (
           PARTITION BY regexp_replace(split_part(LOWER(u.email), '@', 1), '[^a-z0-9._-]', '_', 'g')
           ORDER BY u."createdAt" ASC, u.id ASC
         ) AS rn
  FROM "user" u
  JOIN admin_grants g ON g.account_id = u.id
  WHERE u.username IS NULL
)
UPDATE "user" u
SET username = CASE
  WHEN a.rn = 1 AND NOT EXISTS (SELECT 1 FROM "user" u2 WHERE LOWER(u2.username) = LOWER(a.base_name))
    THEN a.base_name
  ELSE a.base_name || '_' || substr(u.id, 1, 6)
END
FROM admins_missing_username a
WHERE u.id = a.id;
