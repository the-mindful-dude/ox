-- Keep the retention sweep index limited to completed rows; active invocations
-- are deliberately excluded from cleanup eligibility.
CREATE INDEX automation_worker_runs_retention_idx
  ON automation_worker_runs (started_at ASC, id ASC)
  WHERE status <> 'running';
