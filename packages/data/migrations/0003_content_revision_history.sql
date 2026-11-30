-- Revision history is immutable once written. Draft edits create a new revision.
CREATE UNIQUE INDEX IF NOT EXISTS brand_profiles_default_workspace_unique
  ON brand_profiles(workspace_id) WHERE is_default = true;

CREATE TABLE IF NOT EXISTS content_revisions (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  draft_id BIGINT NOT NULL REFERENCES content_drafts(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  platform TEXT NOT NULL,
  body TEXT NOT NULL,
  change_summary TEXT NOT NULL DEFAULT '',
  created_by TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (draft_id, revision)
);
CREATE INDEX IF NOT EXISTS content_revisions_workspace_draft_idx
  ON content_revisions(workspace_id, draft_id, revision);
