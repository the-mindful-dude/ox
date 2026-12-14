CREATE INDEX IF NOT EXISTS workspace_agent_run_events_workspace_cursor_idx
  ON workspace_agent_run_events (workspace_id, id);
