-- Close remaining workspace ownership gaps in agent telemetry, research brief
-- membership, trace correlation, and inbound webhook delivery history.
-- Required historical relationships fail closed; optional associations are
-- detached rather than allowing a cross-tenant reference to survive.

CREATE UNIQUE INDEX IF NOT EXISTS research_items_workspace_id_unique
  ON research_items (workspace_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS publishing_jobs_workspace_id_unique
  ON publishing_jobs (workspace_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS automation_webhook_endpoints_workspace_endpoint_unique
  ON automation_webhook_endpoints (workspace_id, endpoint_id);
CREATE UNIQUE INDEX IF NOT EXISTS workspace_agent_trace_spans_workspace_span_unique
  ON workspace_agent_trace_spans (workspace_id, span_id);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM workspace_agent_usage child
    LEFT JOIN workspace_agent_runs parent
      ON parent.workspace_id = child.workspace_id AND parent.id = child.run_id
    WHERE parent.id IS NULL
  ) THEN
    RAISE EXCEPTION '0078 blocked: workspace_agent_usage contains cross-workspace or missing runs';
  END IF;
  IF EXISTS (
    SELECT 1 FROM workspace_agent_model_attempts child
    LEFT JOIN workspace_agent_runs parent
      ON parent.workspace_id = child.workspace_id AND parent.id = child.run_id
    WHERE parent.id IS NULL
  ) THEN
    RAISE EXCEPTION '0078 blocked: workspace_agent_model_attempts contains cross-workspace or missing runs';
  END IF;
  IF EXISTS (
    SELECT 1 FROM workspace_agent_run_events child
    LEFT JOIN workspace_agent_runs parent
      ON parent.workspace_id = child.workspace_id AND parent.id = child.run_id
    WHERE parent.id IS NULL
  ) THEN
    RAISE EXCEPTION '0078 blocked: workspace_agent_run_events contains cross-workspace or missing runs';
  END IF;
  IF EXISTS (
    SELECT 1 FROM workspace_agent_outbox child
    LEFT JOIN workspace_agent_runs parent
      ON parent.workspace_id = child.workspace_id AND parent.id = child.run_id
    WHERE parent.id IS NULL
  ) THEN
    RAISE EXCEPTION '0078 blocked: workspace_agent_outbox contains cross-workspace or missing runs';
  END IF;
  IF EXISTS (
    SELECT 1 FROM research_brief_items child
    LEFT JOIN research_briefs brief
      ON brief.workspace_id = child.workspace_id AND brief.id = child.brief_id
    LEFT JOIN research_items item
      ON item.workspace_id = child.workspace_id AND item.id = child.research_item_id
    WHERE brief.id IS NULL OR item.id IS NULL
  ) THEN
    RAISE EXCEPTION '0078 blocked: research_brief_items contains cross-workspace or missing briefs/items';
  END IF;
  IF EXISTS (
    SELECT 1 FROM automation_webhook_deliveries child
    LEFT JOIN automation_webhook_endpoints endpoint
      ON endpoint.workspace_id = child.workspace_id AND endpoint.endpoint_id = child.endpoint_id
    WHERE endpoint.endpoint_id IS NULL
  ) THEN
    RAISE EXCEPTION '0078 blocked: automation_webhook_deliveries contains cross-workspace or missing endpoints';
  END IF;
END;
$$;

-- Nullable links can be safely detached without deleting operational history.
UPDATE research_brief_items AS child SET added_by = NULL
WHERE added_by IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM workspace_members member
  WHERE member.workspace_id = child.workspace_id AND member.user_id = child.added_by
);
UPDATE automation_webhook_deliveries AS child SET signal_id = NULL
WHERE signal_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM workspace_automation_signals signal
  WHERE signal.workspace_id = child.workspace_id AND signal.id = child.signal_id
);
UPDATE workspace_agent_trace_spans AS child SET run_id = NULL
WHERE run_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM workspace_agent_runs parent
  WHERE parent.workspace_id = child.workspace_id AND parent.id = child.run_id
);
UPDATE workspace_agent_trace_spans AS child SET publishing_job_id = NULL
WHERE publishing_job_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM publishing_jobs parent
  WHERE parent.workspace_id = child.workspace_id AND parent.id = child.publishing_job_id
);
UPDATE workspace_agent_trace_spans AS child SET parent_span_id = NULL
WHERE parent_span_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM workspace_agent_trace_spans parent
  WHERE parent.workspace_id = child.workspace_id AND parent.span_id = child.parent_span_id
);

ALTER TABLE workspace_agent_usage
  DROP CONSTRAINT IF EXISTS workspace_agent_usage_run_id_fkey,
  ADD CONSTRAINT workspace_agent_usage_run_workspace_fk
    FOREIGN KEY (workspace_id, run_id)
    REFERENCES workspace_agent_runs (workspace_id, id) ON DELETE CASCADE;
ALTER TABLE workspace_agent_model_attempts
  DROP CONSTRAINT IF EXISTS workspace_agent_model_attempts_run_id_fkey,
  ADD CONSTRAINT workspace_agent_model_attempts_run_workspace_fk
    FOREIGN KEY (workspace_id, run_id)
    REFERENCES workspace_agent_runs (workspace_id, id) ON DELETE CASCADE;
ALTER TABLE workspace_agent_run_events
  DROP CONSTRAINT IF EXISTS workspace_agent_run_events_run_id_fkey,
  ADD CONSTRAINT workspace_agent_run_events_run_workspace_fk
    FOREIGN KEY (workspace_id, run_id)
    REFERENCES workspace_agent_runs (workspace_id, id) ON DELETE CASCADE;
ALTER TABLE workspace_agent_outbox
  DROP CONSTRAINT IF EXISTS workspace_agent_outbox_run_id_fkey,
  ADD CONSTRAINT workspace_agent_outbox_run_workspace_fk
    FOREIGN KEY (workspace_id, run_id)
    REFERENCES workspace_agent_runs (workspace_id, id) ON DELETE CASCADE;

ALTER TABLE research_brief_items
  DROP CONSTRAINT IF EXISTS research_brief_items_brief_id_fkey,
  DROP CONSTRAINT IF EXISTS research_brief_items_research_item_id_fkey,
  DROP CONSTRAINT IF EXISTS research_brief_items_added_by_fkey,
  ADD CONSTRAINT research_brief_items_brief_workspace_fk
    FOREIGN KEY (workspace_id, brief_id)
    REFERENCES research_briefs (workspace_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT research_brief_items_item_workspace_fk
    FOREIGN KEY (workspace_id, research_item_id)
    REFERENCES research_items (workspace_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT research_brief_items_added_by_member_fk
    FOREIGN KEY (workspace_id, added_by)
    REFERENCES workspace_members (workspace_id, user_id) ON DELETE SET NULL (added_by);

ALTER TABLE workspace_agent_trace_spans
  DROP CONSTRAINT IF EXISTS workspace_agent_trace_spans_run_id_fkey,
  DROP CONSTRAINT IF EXISTS workspace_agent_trace_spans_publishing_job_id_fkey,
  ADD CONSTRAINT workspace_agent_trace_spans_run_workspace_fk
    FOREIGN KEY (workspace_id, run_id)
    REFERENCES workspace_agent_runs (workspace_id, id) ON DELETE SET NULL (run_id),
  ADD CONSTRAINT workspace_agent_trace_spans_publishing_job_workspace_fk
    FOREIGN KEY (workspace_id, publishing_job_id)
    REFERENCES publishing_jobs (workspace_id, id) ON DELETE SET NULL (publishing_job_id),
  ADD CONSTRAINT workspace_agent_trace_spans_parent_workspace_fk
    FOREIGN KEY (workspace_id, parent_span_id)
    REFERENCES workspace_agent_trace_spans (workspace_id, span_id) ON DELETE SET NULL (parent_span_id);

ALTER TABLE automation_webhook_deliveries
  DROP CONSTRAINT IF EXISTS automation_webhook_deliveries_endpoint_id_fkey,
  DROP CONSTRAINT IF EXISTS automation_webhook_deliveries_signal_id_fkey,
  ADD CONSTRAINT automation_webhook_deliveries_endpoint_workspace_fk
    FOREIGN KEY (workspace_id, endpoint_id)
    REFERENCES automation_webhook_endpoints (workspace_id, endpoint_id) ON DELETE CASCADE,
  ADD CONSTRAINT automation_webhook_deliveries_signal_workspace_fk
    FOREIGN KEY (workspace_id, signal_id)
    REFERENCES workspace_automation_signals (workspace_id, id) ON DELETE SET NULL (signal_id);

CREATE INDEX IF NOT EXISTS workspace_agent_usage_run_workspace_fk_idx
  ON workspace_agent_usage (workspace_id, run_id);
CREATE INDEX IF NOT EXISTS workspace_agent_model_attempts_run_workspace_fk_idx
  ON workspace_agent_model_attempts (workspace_id, run_id);
CREATE INDEX IF NOT EXISTS workspace_agent_run_events_run_workspace_fk_idx
  ON workspace_agent_run_events (workspace_id, run_id);
CREATE INDEX IF NOT EXISTS workspace_agent_outbox_run_workspace_fk_idx
  ON workspace_agent_outbox (workspace_id, run_id);
CREATE INDEX IF NOT EXISTS research_brief_items_brief_workspace_fk_idx
  ON research_brief_items (workspace_id, brief_id);
CREATE INDEX IF NOT EXISTS research_brief_items_item_workspace_fk_idx
  ON research_brief_items (workspace_id, research_item_id);
CREATE INDEX IF NOT EXISTS workspace_agent_trace_spans_run_workspace_fk_idx
  ON workspace_agent_trace_spans (workspace_id, run_id) WHERE run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS workspace_agent_trace_spans_publishing_job_workspace_fk_idx
  ON workspace_agent_trace_spans (workspace_id, publishing_job_id) WHERE publishing_job_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS workspace_agent_trace_spans_parent_workspace_fk_idx
  ON workspace_agent_trace_spans (workspace_id, parent_span_id) WHERE parent_span_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS automation_webhook_deliveries_endpoint_workspace_fk_idx
  ON automation_webhook_deliveries (workspace_id, endpoint_id);
CREATE INDEX IF NOT EXISTS automation_webhook_deliveries_signal_workspace_fk_idx
  ON automation_webhook_deliveries (workspace_id, signal_id) WHERE signal_id IS NOT NULL;
