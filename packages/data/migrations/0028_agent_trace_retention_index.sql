CREATE INDEX workspace_agent_trace_spans_retention_idx
  ON workspace_agent_trace_spans (started_at, span_id)
  WHERE status <> 'running';
