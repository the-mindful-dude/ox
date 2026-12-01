-- Workspace-scoped RSS ingestion with provenance and run history.
CREATE TABLE research_runs (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  source_id BIGINT NOT NULL REFERENCES research_sources(id) ON DELETE CASCADE,
  requested_by TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'succeeded', 'failed')),
  items_found INTEGER NOT NULL DEFAULT 0 CHECK (items_found >= 0),
  error_code TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);
CREATE INDEX research_runs_workspace_recent_idx ON research_runs(workspace_id, started_at DESC);
CREATE TABLE research_items (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  source_id BIGINT NOT NULL REFERENCES research_sources(id) ON DELETE CASCADE,
  run_id BIGINT REFERENCES research_runs(id) ON DELETE SET NULL,
  external_id TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  author TEXT,
  published_at TIMESTAMPTZ,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, source_id, external_id)
);
CREATE INDEX research_items_workspace_recent_idx ON research_items(workspace_id, published_at DESC NULLS LAST, fetched_at DESC);
CREATE INDEX research_items_source_idx ON research_items(workspace_id, source_id, fetched_at DESC);
