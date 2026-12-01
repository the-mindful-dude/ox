CREATE TABLE workspace_agent_budgets (
  workspace_id BIGINT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  daily_run_limit INTEGER NOT NULL DEFAULT 50 CHECK (daily_run_limit BETWEEN 1 AND 10000),
  concurrent_run_limit INTEGER NOT NULL DEFAULT 3 CHECK (concurrent_run_limit BETWEEN 1 AND 100),
  updated_by TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE workspace_agent_usage (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  run_id BIGINT NOT NULL REFERENCES workspace_agent_runs(id) ON DELETE CASCADE,
  model_round INTEGER NOT NULL CHECK (model_round >= 0),
  gateway_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  input_tokens BIGINT NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens BIGINT NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  total_tokens BIGINT NOT NULL DEFAULT 0 CHECK (total_tokens >= 0),
  usage_reported BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT workspace_agent_usage_round_unique UNIQUE (run_id, model_round)
);
CREATE INDEX workspace_agent_usage_workspace_recent_idx
  ON workspace_agent_usage (workspace_id, created_at DESC);
CREATE INDEX workspace_agent_runs_active_budget_idx
  ON workspace_agent_runs (workspace_id, status, created_at)
  WHERE status IN ('queued', 'running');
