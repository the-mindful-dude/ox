ALTER TABLE workspace_agent_runs
  ADD COLUMN workflow_run_id TEXT;

CREATE UNIQUE INDEX workspace_agent_runs_workflow_run_unique
  ON workspace_agent_runs(workflow_run_id)
  WHERE workflow_run_id IS NOT NULL;
