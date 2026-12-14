-- Aethelgard Administration Console & Account Governance Migration (ADM-01B)
-- Non-destructive additive migration preserving all AT-F04.1 auth, campaign, city, job, and event data.
-- Least-privilege compatible: executed by aethelgard_migrator; DML granted to aethelgard_app by migrate.js.

-- 1. Account Status Controls (1:1 extension of Better Auth "user" table)
-- Existing users without a row default to 'active' via COALESCE(ac.status, 'active').
CREATE TABLE IF NOT EXISTS account_controls (
  account_id TEXT PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  disabled_at TIMESTAMPTZ,
  disabled_by_account_id TEXT,
  disabled_reason TEXT,
  version BIGINT NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Explicit Server-Controlled Administrative Capability Grants
-- Distinct from campaign_players and player account profiles. Deny by default.
CREATE TABLE IF NOT EXISTS admin_grants (
  grant_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  capability_set TEXT NOT NULL DEFAULT 'system_admin' CHECK (capability_set IN ('system_admin')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  granted_by TEXT NOT NULL,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ,
  version BIGINT NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_grants_account_cap
  ON admin_grants(account_id, capability_set);
CREATE INDEX IF NOT EXISTS idx_admin_grants_active
  ON admin_grants(status)
  WHERE status = 'active';

-- 3. Append-Only Durable Administrative Audit Log
-- Deliberately NO ON DELETE CASCADE from "user" so audit records survive eligible account deletion.
CREATE TABLE IF NOT EXISTS admin_audit_log (
  audit_seq BIGSERIAL PRIMARY KEY,
  action_id TEXT NOT NULL UNIQUE,
  correlation_id TEXT NOT NULL,
  actor_account_id TEXT,
  actor_email TEXT,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('succeeded', 'denied', 'failed')),
  summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_created
  ON admin_audit_log(created_at DESC, audit_seq DESC);
CREATE INDEX IF NOT EXISTS idx_admin_audit_operation
  ON admin_audit_log(operation);
CREATE INDEX IF NOT EXISTS idx_admin_audit_target
  ON admin_audit_log(target_type, target_id);

-- 4. Administrative Idempotency Receipts (prevents duplicate create/reset/delete/revoke side effects)
CREATE TABLE IF NOT EXISTS admin_idempotency_receipts (
  actor_account_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  operation TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  http_status INTEGER NOT NULL,
  response_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (actor_account_id, idempotency_key)
);
