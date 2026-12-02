ALTER TABLE workspace_agent_model_attempts
  DROP CONSTRAINT workspace_agent_model_attempts_status_check;
ALTER TABLE workspace_agent_model_attempts
  ADD CONSTRAINT workspace_agent_model_attempts_status_check
  CHECK (status IN ('running', 'succeeded', 'failed', 'abandoned'));

ALTER TABLE workspace_agent_model_attempts
  DROP CONSTRAINT workspace_agent_model_attempt_terminal_check;
ALTER TABLE workspace_agent_model_attempts
  ADD CONSTRAINT workspace_agent_model_attempt_terminal_check CHECK (
    (status = 'running' AND completed_at IS NULL AND duration_ms IS NULL AND error_code IS NULL)
    OR (status = 'succeeded' AND completed_at IS NOT NULL AND duration_ms IS NOT NULL AND error_code IS NULL)
    OR (status IN ('failed', 'abandoned') AND completed_at IS NOT NULL AND duration_ms IS NOT NULL AND error_code IS NOT NULL)
  );

DROP INDEX workspace_agent_model_attempts_retention_idx;
CREATE INDEX workspace_agent_model_attempts_retention_idx
  ON workspace_agent_model_attempts (started_at, id)
  WHERE status IN ('succeeded', 'failed', 'abandoned');
