-- Persist the Workflow SDK run reference and expose an explicit queued/cancelled lifecycle.
ALTER TABLE research_runs
  DROP CONSTRAINT IF EXISTS research_runs_status_check;

ALTER TABLE research_runs
  ADD CONSTRAINT research_runs_status_check
  CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled'));

ALTER TABLE research_runs
  ALTER COLUMN status SET DEFAULT 'queued';

ALTER TABLE research_runs
  ADD COLUMN workflow_run_id TEXT;

CREATE UNIQUE INDEX research_runs_workflow_run_unique
  ON research_runs(workflow_run_id)
  WHERE workflow_run_id IS NOT NULL;

CREATE INDEX research_runs_active_idx
  ON research_runs(status, started_at)
  WHERE status IN ('queued', 'running');
