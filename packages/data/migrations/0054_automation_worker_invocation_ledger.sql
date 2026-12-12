CREATE TABLE automation_worker_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoked_by TEXT NOT NULL CHECK (invoked_by IN ('vercel_cron', 'external_scheduler')),
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'succeeded', 'partial_failure', 'failed')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
  stage_results JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(stage_results) = 'array' AND jsonb_array_length(stage_results) <= 32),
  failed_stages JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(failed_stages) = 'array' AND jsonb_array_length(failed_stages) <= 32),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT automation_worker_runs_completion_consistency CHECK (
    (status = 'running' AND completed_at IS NULL AND duration_ms IS NULL)
    OR (status <> 'running' AND completed_at IS NOT NULL AND duration_ms IS NOT NULL)
  )
);
CREATE INDEX automation_worker_runs_recent_idx ON automation_worker_runs (started_at DESC);
CREATE INDEX automation_worker_runs_status_started_idx ON automation_worker_runs (status, started_at DESC);
CREATE INDEX automation_worker_runs_stale_idx ON automation_worker_runs (started_at) WHERE status = 'running';
