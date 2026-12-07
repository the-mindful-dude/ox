CREATE INDEX workspace_automation_steps_queue_idx
  ON workspace_automation_steps (status, lease_expires_at, created_at, workspace_id)
  WHERE status IN ('pending', 'running');
