CREATE INDEX workspace_automation_dispatch_workspace_due_idx
  ON workspace_automation_dispatches (workspace_id, available_at)
  WHERE status = 'queued';

CREATE INDEX workspace_automation_dispatch_workspace_claimed_idx
  ON workspace_automation_dispatches (workspace_id, claimed_at)
  WHERE status = 'claimed';

CREATE INDEX workspace_automation_steps_workspace_lease_idx
  ON workspace_automation_steps (workspace_id, lease_expires_at)
  WHERE status = 'running';
