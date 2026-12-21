-- Persist consecutive observations so transient probe failures do not flap monitor incidents.
ALTER TABLE workspace_http_monitor_states
  ADD COLUMN consecutive_failure_count integer NOT NULL DEFAULT 0,
  ADD COLUMN consecutive_recovery_count integer NOT NULL DEFAULT 0;
ALTER TABLE workspace_http_monitor_states
  ADD CONSTRAINT workspace_http_monitor_failure_streak_check CHECK (consecutive_failure_count BETWEEN 0 AND 10),
  ADD CONSTRAINT workspace_http_monitor_recovery_streak_check CHECK (consecutive_recovery_count BETWEEN 0 AND 10);
