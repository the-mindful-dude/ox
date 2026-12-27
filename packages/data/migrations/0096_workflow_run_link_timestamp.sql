ALTER TABLE workspace_agent_runs
  ADD COLUMN workflow_run_linked_at TIMESTAMPTZ;

COMMENT ON COLUMN workspace_agent_runs.workflow_run_linked_at IS
  'Timestamp when workflow_run_id was first persisted; immutable after the first write.';
