-- Aethelgard Campaign Administration & Scheduled-Job Monitoring Index (ADM-01C)
-- Additive non-destructive index supporting bounded campaign-scoped job summaries and pagination.

CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_campaign_status_due
  ON scheduled_jobs(campaign_id, status, due_sim_time_ms ASC, seq ASC);
