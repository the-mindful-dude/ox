-- Support workspace-scoped claim/attempt consistency checks and abandoned-lease age diagnostics.
CREATE INDEX IF NOT EXISTS workspace_automation_dispatch_attempts_workspace_started_idx
  ON workspace_automation_dispatch_attempts (workspace_id, dispatch_id, claim_token)
  WHERE status = 'started';

CREATE INDEX IF NOT EXISTS workspace_automation_dispatch_attempts_workspace_abandoned_idx
  ON workspace_automation_dispatch_attempts (workspace_id, completed_at)
  WHERE status = 'abandoned';
