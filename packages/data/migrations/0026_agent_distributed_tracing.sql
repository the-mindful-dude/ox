ALTER TABLE workspace_agent_runs
  ADD COLUMN trace_id UUID NOT NULL DEFAULT gen_random_uuid();
CREATE INDEX workspace_agent_runs_trace_idx
  ON workspace_agent_runs (workspace_id, trace_id);

CREATE TABLE workspace_agent_trace_spans (
  span_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  trace_id UUID NOT NULL,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  run_id BIGINT REFERENCES workspace_agent_runs(id) ON DELETE CASCADE,
  parent_span_id UUID REFERENCES workspace_agent_trace_spans(span_id) ON DELETE SET NULL,
  span_name TEXT NOT NULL CHECK (length(span_name) BETWEEN 1 AND 120),
  span_kind TEXT NOT NULL CHECK (span_kind IN ('run', 'model', 'tool', 'database', 'workflow')),
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'succeeded', 'failed', 'cancelled')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  duration_ms BIGINT CHECK (duration_ms IS NULL OR duration_ms >= 0),
  attributes JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(attributes) = 'object'),
  CONSTRAINT workspace_agent_trace_spans_terminal_check CHECK (
    (status = 'running' AND finished_at IS NULL AND duration_ms IS NULL)
    OR (status <> 'running' AND finished_at IS NOT NULL AND duration_ms IS NOT NULL)
  )
);
CREATE INDEX workspace_agent_trace_spans_trace_idx
  ON workspace_agent_trace_spans (workspace_id, trace_id, started_at);
CREATE INDEX workspace_agent_trace_spans_run_idx
  ON workspace_agent_trace_spans (workspace_id, run_id, started_at DESC);
