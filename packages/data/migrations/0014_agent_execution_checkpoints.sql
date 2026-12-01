CREATE TABLE workspace_agent_checkpoints (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  run_id BIGINT NOT NULL REFERENCES workspace_agent_runs(id) ON DELETE CASCADE,
  checkpoint_key TEXT NOT NULL,
  checkpoint_type TEXT NOT NULL CHECK (checkpoint_type IN ('model_round', 'tool_result')),
  request_hash TEXT NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT workspace_agent_checkpoints_run_key_unique UNIQUE (run_id, checkpoint_key),
  CONSTRAINT workspace_agent_checkpoints_key_length CHECK (char_length(checkpoint_key) BETWEEN 1 AND 160),
  CONSTRAINT workspace_agent_checkpoints_payload_object CHECK (jsonb_typeof(payload) = 'object')
);

CREATE INDEX workspace_agent_checkpoints_workspace_run_idx
  ON workspace_agent_checkpoints (workspace_id, run_id, id);
