-- Normalize legacy duplicate status checks on research_runs. Some installations
-- retain the original pre-queue check alongside the expanded lifecycle check,
-- which silently rejects the queued state required by the durable scheduler.
ALTER TABLE research_runs
  DROP CONSTRAINT IF EXISTS research_runs_status_check1;
ALTER TABLE research_runs
  DROP CONSTRAINT IF EXISTS research_runs_status_check;

ALTER TABLE research_runs
  ADD CONSTRAINT research_runs_status_check
  CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled'));
ALTER TABLE research_runs
  ALTER COLUMN status SET DEFAULT 'queued';
