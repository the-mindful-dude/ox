-- Workspace-scoped RSS ingestion with provenance and run history.
-- 0001 created a legacy research_runs table for the earlier job-based workflow.
-- Preserve that data under an explicit legacy name before creating the source-scoped
-- run table used by the current ingestion runtime.
DO $$
BEGIN
  IF to_regclass('public.research_runs') IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'research_runs'
        AND column_name = 'source_id'
    )
    AND to_regclass('public.legacy_research_runs') IS NULL
  THEN
    ALTER TABLE research_runs RENAME TO legacy_research_runs;
    IF to_regclass('public.research_runs_id_seq') IS NOT NULL
      AND to_regclass('public.legacy_research_runs_id_seq') IS NULL
    THEN
      ALTER SEQUENCE research_runs_id_seq RENAME TO legacy_research_runs_id_seq;
    END IF;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS research_runs (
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
CREATE INDEX IF NOT EXISTS research_runs_workspace_recent_idx
  ON research_runs(workspace_id, started_at DESC);

CREATE TABLE IF NOT EXISTS research_items (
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
CREATE INDEX IF NOT EXISTS research_items_workspace_recent_idx
  ON research_items(workspace_id, published_at DESC NULLS LAST, fetched_at DESC);
CREATE INDEX IF NOT EXISTS research_items_source_idx
  ON research_items(workspace_id, source_id, fetched_at DESC);
