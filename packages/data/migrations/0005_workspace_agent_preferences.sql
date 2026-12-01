-- Workspace-level model routing preferences.
-- Credentials remain deployment-managed and are never stored in this table.

CREATE TABLE IF NOT EXISTS workspace_agent_preferences (
  workspace_id BIGINT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  model_gateway TEXT NOT NULL DEFAULT 'demo'
    CHECK (model_gateway IN ('demo', 'vercel', 'cloudflare')),
  model_provider TEXT NOT NULL DEFAULT 'ox',
  model_id TEXT NOT NULL DEFAULT 'ox-deterministic-demo-v1',
  updated_by TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
