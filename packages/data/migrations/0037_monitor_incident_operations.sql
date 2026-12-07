ALTER TABLE workspace_monitor_incidents
  ADD COLUMN assigned_to text REFERENCES "user"(id) ON DELETE SET NULL,
  ADD COLUMN assigned_at timestamptz,
  ADD COLUMN acknowledgement_due_at timestamptz,
  ADD COLUMN acknowledgement_overdue_at timestamptz,
  ADD COLUMN escalated_at timestamptz;

ALTER TABLE workspace_monitor_incident_events
  DROP CONSTRAINT workspace_monitor_incident_events_event_type_check;
ALTER TABLE workspace_monitor_incident_events
  ADD CONSTRAINT workspace_monitor_incident_events_event_type_check
  CHECK (event_type IN ('opened','occurrence','acknowledged','resolved','reopened','severity_changed','assigned','escalated','acknowledgement_overdue'));

CREATE INDEX workspace_monitor_incidents_ack_deadline_idx
  ON workspace_monitor_incidents(workspace_id, acknowledgement_due_at)
  WHERE status = 'open' AND escalated_at IS NULL;

CREATE TABLE workspace_monitor_policies (
  workspace_id bigint PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  acknowledgement_sla_minutes integer NOT NULL DEFAULT 60 CHECK (acknowledgement_sla_minutes BETWEEN 5 AND 10080),
  escalation_after_minutes integer NOT NULL DEFAULT 240 CHECK (escalation_after_minutes BETWEEN 5 AND 10080),
  minimum_escalation_severity text NOT NULL DEFAULT 'warning' CHECK (minimum_escalation_severity IN ('info','warning','critical')),
  escalation_enabled boolean NOT NULL DEFAULT true,
  updated_by text REFERENCES "user"(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX workspace_monitor_incidents_ack_overdue_idx
  ON workspace_monitor_incidents(workspace_id, acknowledgement_due_at)
  WHERE status = 'open' AND acknowledgement_overdue_at IS NULL;
