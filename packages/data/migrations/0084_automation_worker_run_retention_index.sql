-- Keep bounded retention cleanup on completed worker history out of the hot invocation path.
-- Running invocations are intentionally excluded so a live worker can never be pruned.
CREATE INDEX automation_worker_runs_completed_retention_idx
  ON automation_worker_runs (started_at ASC, id ASC)
  WHERE status <> 'running';
