-- Support efficient daily source refresh sweeps without changing source history.
CREATE INDEX research_sources_refresh_due_idx
  ON research_sources (is_enabled, last_checked_at, id)
  WHERE source_type IN ('rss', 'website');
