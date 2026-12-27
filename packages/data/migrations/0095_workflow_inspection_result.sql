ALTER TABLE workspace_agent_runs
  ADD COLUMN workflow_status_check_result TEXT;

COMMENT ON COLUMN workspace_agent_runs.workflow_status_check_result IS
  'Last read-only provider workflow inspection result; does not represent agent execution status.';
