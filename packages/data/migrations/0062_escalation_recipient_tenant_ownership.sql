-- Keep explicitly configured escalation recipients inside their workspace.
ALTER TABLE workspace_monitor_escalation_steps
  ADD CONSTRAINT workspace_monitor_escalation_steps_member_fk
  FOREIGN KEY (workspace_id, recipient_user_id)
  REFERENCES workspace_members(workspace_id, user_id)
  ON DELETE CASCADE;

ALTER TABLE workspace_monitor_incident_escalation_runs
  ADD CONSTRAINT workspace_monitor_escalation_runs_member_fk
  FOREIGN KEY (workspace_id, recipient_user_id)
  REFERENCES workspace_members(workspace_id, user_id)
  ON DELETE SET NULL (recipient_user_id);

CREATE INDEX workspace_monitor_escalation_steps_member_idx
  ON workspace_monitor_escalation_steps(workspace_id, recipient_user_id)
  WHERE recipient_user_id IS NOT NULL;

CREATE INDEX workspace_monitor_incident_escalation_runs_member_idx
  ON workspace_monitor_incident_escalation_runs(workspace_id, recipient_user_id)
  WHERE recipient_user_id IS NOT NULL;
