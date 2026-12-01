-- Website article metadata and extraction provenance for normalized research evidence.
ALTER TABLE research_items
  ADD COLUMN canonical_url TEXT,
  ADD COLUMN description TEXT NOT NULL DEFAULT '',
  ADD COLUMN content_hash TEXT,
  ADD COLUMN extraction_status TEXT NOT NULL DEFAULT 'feed_excerpt'
    CHECK (extraction_status IN ('feed_excerpt', 'extracted', 'failed')),
  ADD COLUMN extraction_error TEXT;

CREATE INDEX research_items_workspace_canonical_idx
  ON research_items(workspace_id, canonical_url)
  WHERE canonical_url IS NOT NULL;
CREATE INDEX research_items_content_hash_idx
  ON research_items(workspace_id, content_hash)
  WHERE content_hash IS NOT NULL;
