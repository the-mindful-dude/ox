CREATE TABLE workspace_agent_model_attempts (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  run_id BIGINT NOT NULL REFERENCES workspace_agent_runs(id) ON DELETE CASCADE,
  model_round INTEGER NOT NULL CHECK (model_round >= 0),
  gateway_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'succeeded', 'failed')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  duration_ms BIGINT CHECK (duration_ms IS NULL OR duration_ms >= 0),
  error_code TEXT CHECK (error_code IS NULL OR length(error_code) <= 100),
  CONSTRAINT workspace_agent_model_attempt_terminal_check CHECK (
    (status = 'running' AND completed_at IS NULL AND duration_ms IS NULL AND error_code IS NULL)
    OR (status = 'succeeded' AND completed_at IS NOT NULL AND duration_ms IS NOT NULL AND error_code IS NULL)
    OR (status = 'failed' AND completed_at IS NOT NULL AND duration_ms IS NOT NULL AND error_code IS NOT NULL)
  )
);
CREATE INDEX workspace_agent_model_attempts_workspace_recent_idx
  ON workspace_agent_model_attempts (workspace_id, started_at DESC);
CREATE INDEX workspace_agent_model_attempts_run_round_idx
  ON workspace_agent_model_attempts (run_id, model_round, started_at DESC);
