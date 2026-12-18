-- Scope monitoring-resource human attribution to the owning workspace.
-- Preserve operational records and snapshots by clearing only stale actor references.
UPDATE workspace_monitor_runbooks r SET created_by=NULL WHERE created_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id=r.workspace_id AND m.user_id=r.created_by);
UPDATE workspace_monitor_runbooks r SET updated_by=NULL WHERE updated_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id=r.workspace_id AND m.user_id=r.updated_by);
UPDATE workspace_monitor_maintenance_windows r SET created_by=NULL WHERE created_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id=r.workspace_id AND m.user_id=r.created_by);
UPDATE workspace_monitor_maintenance_schedules r SET created_by=NULL WHERE created_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id=r.workspace_id AND m.user_id=r.created_by);
UPDATE workspace_monitor_alert_suppressions r SET created_by=NULL WHERE created_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id=r.workspace_id AND m.user_id=r.created_by);
UPDATE workspace_notification_destinations r SET created_by=NULL WHERE created_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id=r.workspace_id AND m.user_id=r.created_by);
UPDATE workspace_monitor_on_call_rotations r SET created_by=NULL WHERE created_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id=r.workspace_id AND m.user_id=r.created_by);
UPDATE workspace_monitor_incident_events r SET actor_user_id=NULL WHERE actor_user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id=r.workspace_id AND m.user_id=r.actor_user_id);
UPDATE workspace_monitor_incident_escalation_runs r SET recipient_user_id=NULL WHERE recipient_user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id=r.workspace_id AND m.user_id=r.recipient_user_id);

ALTER TABLE workspace_monitor_runbooks ADD CONSTRAINT workspace_monitor_runbooks_created_member_fk FOREIGN KEY (workspace_id,created_by) REFERENCES workspace_members(workspace_id,user_id) ON DELETE SET NULL (created_by);
ALTER TABLE workspace_monitor_runbooks ADD CONSTRAINT workspace_monitor_runbooks_updated_member_fk FOREIGN KEY (workspace_id,updated_by) REFERENCES workspace_members(workspace_id,user_id) ON DELETE SET NULL (updated_by);
ALTER TABLE workspace_monitor_maintenance_windows ADD CONSTRAINT workspace_monitor_maintenance_windows_created_member_fk FOREIGN KEY (workspace_id,created_by) REFERENCES workspace_members(workspace_id,user_id) ON DELETE SET NULL (created_by);
ALTER TABLE workspace_monitor_maintenance_schedules ADD CONSTRAINT workspace_monitor_maintenance_schedules_created_member_fk FOREIGN KEY (workspace_id,created_by) REFERENCES workspace_members(workspace_id,user_id) ON DELETE SET NULL (created_by);
ALTER TABLE workspace_monitor_alert_suppressions ADD CONSTRAINT workspace_monitor_alert_suppressions_created_member_fk FOREIGN KEY (workspace_id,created_by) REFERENCES workspace_members(workspace_id,user_id) ON DELETE SET NULL (created_by);
ALTER TABLE workspace_notification_destinations ADD CONSTRAINT workspace_notification_destinations_created_member_fk FOREIGN KEY (workspace_id,created_by) REFERENCES workspace_members(workspace_id,user_id) ON DELETE SET NULL (created_by);
ALTER TABLE workspace_monitor_on_call_rotations ADD CONSTRAINT workspace_monitor_on_call_rotations_created_member_fk FOREIGN KEY (workspace_id,created_by) REFERENCES workspace_members(workspace_id,user_id) ON DELETE SET NULL (created_by);
ALTER TABLE workspace_monitor_incident_events ADD CONSTRAINT workspace_monitor_incident_events_actor_member_fk FOREIGN KEY (workspace_id,actor_user_id) REFERENCES workspace_members(workspace_id,user_id) ON DELETE SET NULL (actor_user_id);
ALTER TABLE workspace_monitor_incident_escalation_runs ADD CONSTRAINT workspace_monitor_incident_escalation_run_recipient_member_fk FOREIGN KEY (workspace_id,recipient_user_id) REFERENCES workspace_members(workspace_id,user_id) ON DELETE SET NULL (recipient_user_id);

CREATE INDEX workspace_monitor_runbooks_created_member_idx ON workspace_monitor_runbooks(workspace_id,created_by) WHERE created_by IS NOT NULL;
CREATE INDEX workspace_monitor_runbooks_updated_member_idx ON workspace_monitor_runbooks(workspace_id,updated_by) WHERE updated_by IS NOT NULL;
CREATE INDEX workspace_monitor_maintenance_windows_created_member_idx ON workspace_monitor_maintenance_windows(workspace_id,created_by) WHERE created_by IS NOT NULL;
CREATE INDEX workspace_monitor_maintenance_schedules_created_member_idx ON workspace_monitor_maintenance_schedules(workspace_id,created_by) WHERE created_by IS NOT NULL;
CREATE INDEX workspace_monitor_alert_suppressions_created_member_idx ON workspace_monitor_alert_suppressions(workspace_id,created_by) WHERE created_by IS NOT NULL;
CREATE INDEX workspace_notification_destinations_created_member_idx ON workspace_notification_destinations(workspace_id,created_by) WHERE created_by IS NOT NULL;
CREATE INDEX workspace_monitor_on_call_rotations_created_member_idx ON workspace_monitor_on_call_rotations(workspace_id,created_by) WHERE created_by IS NOT NULL;
CREATE INDEX workspace_monitor_incident_events_actor_member_idx ON workspace_monitor_incident_events(workspace_id,actor_user_id) WHERE actor_user_id IS NOT NULL;
CREATE INDEX workspace_monitor_incident_escalation_runs_recipient_member_idx ON workspace_monitor_incident_escalation_runs(workspace_id,recipient_user_id) WHERE recipient_user_id IS NOT NULL;
