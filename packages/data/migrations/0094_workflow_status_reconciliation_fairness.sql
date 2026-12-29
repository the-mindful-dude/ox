ALTER TABLE workspace_agent_runs
  ADD COLUMN workflow_status_checked_at TIMESTAMPTZ;

CREATE INDEX workspace_agent_runs_workflow_reconciliation_idx
  ON workspace_agent_runs (workflow_status_checked_at ASC NULLS FIRST, updated_at ASC, id ASC)
  WHERE workflow_run_id IS NOT NULL
    AND status IN ('queued', 'running');
