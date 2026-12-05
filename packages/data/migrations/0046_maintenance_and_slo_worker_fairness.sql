-- Fairly rotate recurring maintenance materialization across all workspaces.
ALTER TABLE workspace_monitor_maintenance_schedules
  ADD COLUMN last_materialized_at timestamptz;
CREATE INDEX workspace_monitor_maintenance_schedules_materialize_idx
  ON workspace_monitor_maintenance_schedules(enabled, last_materialized_at, created_at)
  WHERE enabled = true;
