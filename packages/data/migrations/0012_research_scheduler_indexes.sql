-- Support fair, bounded daily refresh sweeps without repeatedly starving
-- sources that fail before a successful check.
ALTER TABLE research_sources
  ADD COLUMN last_attempt_at TIMESTAMPTZ;

CREATE INDEX research_sources_refresh_due_idx
  ON research_sources (is_enabled, last_attempt_at, id)
  WHERE source_type IN ('rss', 'website');
