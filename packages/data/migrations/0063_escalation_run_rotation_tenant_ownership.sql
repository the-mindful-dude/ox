-- Keep persisted escalation rotation references within the incident workspace.
-- Preserve the resolved recipient_user_ids snapshot when a rotation is removed.
UPDATE workspace_monitor_incident_escalation_runs run
SET recipient_rotation_id = NULL
WHERE run.recipient_rotation_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM workspace_monitor_on_call_rotations rotation
    WHERE rotation.workspace_id = run.workspace_id
      AND rotation.id = run.recipient_rotation_id
  );

ALTER TABLE workspace_monitor_incident_escalation_runs
  ADD CONSTRAINT workspace_monitor_escalation_runs_rotation_fk
  FOREIGN KEY (workspace_id, recipient_rotation_id)
  REFERENCES workspace_monitor_on_call_rotations(workspace_id, id)
  ON DELETE SET NULL (recipient_rotation_id);

CREATE INDEX workspace_monitor_incident_escalation_runs_rotation_idx
  ON workspace_monitor_incident_escalation_runs(workspace_id, recipient_rotation_id)
  WHERE recipient_rotation_id IS NOT NULL;
