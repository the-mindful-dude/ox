-- Workspace/time ordered index for bounded incident analytics queries.
CREATE INDEX workspace_monitor_incidents_analytics_idx
  ON workspace_monitor_incidents(workspace_id, first_seen_at DESC);
