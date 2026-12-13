ALTER TABLE automation_worker_alert_sweep_state
  ADD COLUMN last_sweep_status TEXT NOT NULL DEFAULT 'unobserved'
    CHECK (last_sweep_status IN ('unobserved', 'running', 'succeeded', 'failed')),
  ADD COLUMN last_started_at TIMESTAMPTZ,
  ADD COLUMN last_finished_at TIMESTAMPTZ,
  ADD COLUMN last_success_at TIMESTAMPTZ,
  ADD COLUMN last_workspace_count INTEGER NOT NULL DEFAULT 0 CHECK (last_workspace_count >= 0),
  ADD COLUMN last_opened_count INTEGER NOT NULL DEFAULT 0 CHECK (last_opened_count >= 0),
  ADD COLUMN last_recovered_count INTEGER NOT NULL DEFAULT 0 CHECK (last_recovered_count >= 0),
  ADD COLUMN last_updated_count INTEGER NOT NULL DEFAULT 0 CHECK (last_updated_count >= 0),
  ADD COLUMN last_failed_workspace_count INTEGER NOT NULL DEFAULT 0 CHECK (last_failed_workspace_count >= 0),
  ADD COLUMN consecutive_failures INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  ADD COLUMN lease_expirations_total INTEGER NOT NULL DEFAULT 0 CHECK (lease_expirations_total >= 0),
  ADD COLUMN last_lease_expired_at TIMESTAMPTZ,
  ADD COLUMN last_error_code TEXT CHECK (last_error_code IS NULL OR length(last_error_code) BETWEEN 1 AND 120);

-- Preserve the observable state of a sweep that was already holding a lease
-- when this additive migration is applied.
UPDATE automation_worker_alert_sweep_state
SET last_sweep_status = 'running',
    last_started_at = updated_at
WHERE lease_token IS NOT NULL;
