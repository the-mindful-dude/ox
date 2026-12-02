ALTER TABLE publishing_jobs
  ADD COLUMN trace_id UUID NOT NULL DEFAULT gen_random_uuid();
CREATE INDEX publishing_jobs_trace_idx
  ON publishing_jobs (workspace_id, trace_id);

ALTER TABLE workspace_agent_trace_spans
  ADD COLUMN publishing_job_id BIGINT REFERENCES publishing_jobs(id) ON DELETE CASCADE;
CREATE INDEX workspace_agent_trace_spans_publishing_idx
  ON workspace_agent_trace_spans (workspace_id, publishing_job_id, started_at DESC)
  WHERE publishing_job_id IS NOT NULL;
