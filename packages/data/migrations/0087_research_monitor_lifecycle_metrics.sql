ALTER TABLE workspace_automation_monitor_cursors
  ADD COLUMN observed_entry_count integer NOT NULL DEFAULT 0,
  ADD COLUMN baseline_entry_count integer NOT NULL DEFAULT 0,
  ADD COLUMN quiet_period_suppressed_count integer NOT NULL DEFAULT 0,
  ADD COLUMN last_observed_at timestamptz,
  ADD COLUMN last_suppressed_at timestamptz;

ALTER TABLE workspace_automation_monitor_cursors
  ADD CONSTRAINT workspace_automation_monitor_cursors_observed_count_check CHECK (observed_entry_count >= 0),
  ADD CONSTRAINT workspace_automation_monitor_cursors_baseline_count_check CHECK (baseline_entry_count >= 0),
  ADD CONSTRAINT workspace_automation_monitor_cursors_suppressed_count_check CHECK (quiet_period_suppressed_count >= 0);
