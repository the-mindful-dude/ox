-- Preserve millisecond durations for long-lived dispatch attempts without int32 overflow.
ALTER TABLE workspace_automation_dispatch_attempts
  ALTER COLUMN duration_ms TYPE BIGINT;
