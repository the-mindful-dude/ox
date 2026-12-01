-- Saved, workspace-scoped research briefs with explicit evidence provenance.
CREATE TABLE research_briefs (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  research_question TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'ready', 'archived')),
  created_by TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  updated_by TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX research_briefs_workspace_recent_idx
  ON research_briefs(workspace_id, updated_at DESC);

CREATE TABLE research_brief_items (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  brief_id BIGINT NOT NULL REFERENCES research_briefs(id) ON DELETE CASCADE,
  research_item_id BIGINT NOT NULL REFERENCES research_items(id) ON DELETE CASCADE,
  note TEXT NOT NULL DEFAULT '',
  added_by TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (brief_id, research_item_id)
);
CREATE INDEX research_brief_items_workspace_brief_idx
  ON research_brief_items(workspace_id, brief_id, created_at);
CREATE INDEX research_brief_items_item_idx
  ON research_brief_items(workspace_id, research_item_id);
