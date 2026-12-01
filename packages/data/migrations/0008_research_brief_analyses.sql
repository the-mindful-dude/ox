-- Persist model-assisted research synthesis with immutable model and source snapshots.
CREATE TABLE research_brief_analyses (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  brief_id BIGINT NOT NULL REFERENCES research_briefs(id) ON DELETE CASCADE,
  requested_by TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  model_gateway TEXT NOT NULL CHECK (model_gateway IN ('vercel', 'cloudflare')),
  model_provider TEXT NOT NULL,
  model_id TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  synthesis TEXT NOT NULL,
  findings JSONB NOT NULL DEFAULT '[]'::jsonb,
  limitations JSONB NOT NULL DEFAULT '[]'::jsonb,
  source_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
  request_id TEXT,
  usage JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX research_brief_analyses_workspace_brief_recent_idx
  ON research_brief_analyses(workspace_id, brief_id, created_at DESC);
