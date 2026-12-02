CREATE INDEX workspace_agent_model_attempts_retention_idx
  ON workspace_agent_model_attempts (started_at, id)
  WHERE status IN ('succeeded', 'failed');
