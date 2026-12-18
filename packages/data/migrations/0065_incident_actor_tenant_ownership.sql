-- Incident actor references must resolve to members of the same workspace.
-- Clear historical references that predate workspace-scoped actor enforcement.
UPDATE workspace_monitor_incidents incident
SET acknowledged_by = NULL
WHERE acknowledged_by IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM workspace_members member
    WHERE member.workspace_id = incident.workspace_id
      AND member.user_id = incident.acknowledged_by
  );

UPDATE workspace_monitor_incidents incident
SET assigned_to = NULL
WHERE assigned_to IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM workspace_members member
    WHERE member.workspace_id = incident.workspace_id
      AND member.user_id = incident.assigned_to
  );

UPDATE workspace_monitor_incidents incident
SET resolved_by = NULL
WHERE resolved_by IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM workspace_members member
    WHERE member.workspace_id = incident.workspace_id
      AND member.user_id = incident.resolved_by
  );

UPDATE workspace_monitor_policies policy
SET updated_by = NULL
WHERE updated_by IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM workspace_members member
    WHERE member.workspace_id = policy.workspace_id
      AND member.user_id = policy.updated_by
  );

ALTER TABLE workspace_monitor_incidents
  ADD CONSTRAINT workspace_monitor_incident_acknowledged_member_fk
  FOREIGN KEY (workspace_id, acknowledged_by)
  REFERENCES workspace_members(workspace_id, user_id)
  ON DELETE SET NULL (acknowledged_by);

ALTER TABLE workspace_monitor_incidents
  ADD CONSTRAINT workspace_monitor_incident_assigned_member_fk
  FOREIGN KEY (workspace_id, assigned_to)
  REFERENCES workspace_members(workspace_id, user_id)
  ON DELETE SET NULL (assigned_to);

ALTER TABLE workspace_monitor_incidents
  ADD CONSTRAINT workspace_monitor_incident_resolved_member_fk
  FOREIGN KEY (workspace_id, resolved_by)
  REFERENCES workspace_members(workspace_id, user_id)
  ON DELETE SET NULL (resolved_by);

ALTER TABLE workspace_monitor_policies
  ADD CONSTRAINT workspace_monitor_policies_updated_member_fk
  FOREIGN KEY (workspace_id, updated_by)
  REFERENCES workspace_members(workspace_id, user_id)
  ON DELETE SET NULL (updated_by);

CREATE INDEX workspace_monitor_incidents_acknowledged_member_idx
  ON workspace_monitor_incidents(workspace_id, acknowledged_by)
  WHERE acknowledged_by IS NOT NULL;

CREATE INDEX workspace_monitor_incidents_assigned_member_idx
  ON workspace_monitor_incidents(workspace_id, assigned_to)
  WHERE assigned_to IS NOT NULL;

CREATE INDEX workspace_monitor_incidents_resolved_member_idx
  ON workspace_monitor_incidents(workspace_id, resolved_by)
  WHERE resolved_by IS NOT NULL;
