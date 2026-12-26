CREATE INDEX workspace_automation_signals_monitor_activity_idx
  ON workspace_automation_signals (workspace_id, automation_id, trigger_type, received_at, id);
