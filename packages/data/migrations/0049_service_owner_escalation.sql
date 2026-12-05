-- Allow escalation stages to notify the owners of every service linked to the incident monitor.
ALTER TABLE workspace_monitor_escalation_steps
  DROP CONSTRAINT workspace_monitor_escalation_steps_recipient_check;
ALTER TABLE workspace_monitor_escalation_steps
  ADD CONSTRAINT workspace_monitor_escalation_steps_recipient_check
  CHECK (
    (recipient_type = 'member' AND recipient_user_id IS NOT NULL AND recipient_rotation_id IS NULL)
    OR (recipient_type = 'on_call_rotation' AND recipient_user_id IS NULL AND recipient_rotation_id IS NOT NULL)
    OR (recipient_type IN ('assignee','workspace_admins','workspace_owners','service_owners') AND recipient_user_id IS NULL AND recipient_rotation_id IS NULL)
  );
ALTER TABLE workspace_monitor_escalation_steps
  DROP CONSTRAINT workspace_monitor_escalation_steps_recipient_type_check;
ALTER TABLE workspace_monitor_escalation_steps
  ADD CONSTRAINT workspace_monitor_escalation_steps_recipient_type_check
  CHECK (recipient_type IN ('assignee','workspace_admins','workspace_owners','member','on_call_rotation','service_owners'));

ALTER TABLE workspace_monitor_incident_escalation_runs
  DROP CONSTRAINT workspace_monitor_incident_escalation_runs_recipient_type_check;
ALTER TABLE workspace_monitor_incident_escalation_runs
  ADD CONSTRAINT workspace_monitor_incident_escalation_runs_recipient_type_check
  CHECK (recipient_type IN ('assignee','workspace_admins','workspace_owners','member','on_call_rotation','service_owners'));

ALTER TABLE workspace_monitor_incident_escalation_runs
  ADD COLUMN recipient_user_ids text[] NOT NULL DEFAULT ARRAY[]::text[];
