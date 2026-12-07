CREATE TABLE workspace_monitor_on_call_rotations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  rotation_interval_minutes integer NOT NULL CHECK (rotation_interval_minutes BETWEEN 60 AND 10080),
  starts_at timestamptz NOT NULL DEFAULT now(),
  enabled boolean NOT NULL DEFAULT true,
  created_by text REFERENCES "user"(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);
CREATE INDEX workspace_monitor_on_call_rotations_active_idx
  ON workspace_monitor_on_call_rotations(workspace_id, enabled, created_at);

CREATE TABLE workspace_monitor_on_call_rotation_members (
  workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  rotation_id uuid NOT NULL,
  user_id text NOT NULL,
  position integer NOT NULL CHECK (position BETWEEN 1 AND 50),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, rotation_id, user_id),
  UNIQUE (workspace_id, rotation_id, position),
  FOREIGN KEY (workspace_id, rotation_id)
    REFERENCES workspace_monitor_on_call_rotations(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, user_id)
    REFERENCES workspace_members(workspace_id, user_id) ON DELETE CASCADE
);
CREATE INDEX workspace_monitor_on_call_rotation_members_order_idx
  ON workspace_monitor_on_call_rotation_members(workspace_id, rotation_id, position);

ALTER TABLE workspace_monitor_escalation_steps
  ADD COLUMN recipient_rotation_id uuid;
ALTER TABLE workspace_monitor_escalation_steps
  DROP CONSTRAINT workspace_monitor_escalation_steps_check;
ALTER TABLE workspace_monitor_escalation_steps
  ADD CONSTRAINT workspace_monitor_escalation_steps_recipient_check
  CHECK (
    (recipient_type = 'member' AND recipient_user_id IS NOT NULL AND recipient_rotation_id IS NULL)
    OR (recipient_type = 'on_call_rotation' AND recipient_user_id IS NULL AND recipient_rotation_id IS NOT NULL)
    OR (recipient_type IN ('assignee','workspace_admins','workspace_owners') AND recipient_user_id IS NULL AND recipient_rotation_id IS NULL)
  );
ALTER TABLE workspace_monitor_escalation_steps
  DROP CONSTRAINT workspace_monitor_escalation_steps_recipient_type_check;
ALTER TABLE workspace_monitor_escalation_steps
  ADD CONSTRAINT workspace_monitor_escalation_steps_recipient_type_check
  CHECK (recipient_type IN ('assignee','workspace_admins','workspace_owners','member','on_call_rotation'));
ALTER TABLE workspace_monitor_escalation_steps
  ADD CONSTRAINT workspace_monitor_escalation_steps_rotation_fk
  FOREIGN KEY (workspace_id, recipient_rotation_id)
  REFERENCES workspace_monitor_on_call_rotations(workspace_id, id) ON DELETE CASCADE;

ALTER TABLE workspace_monitor_incident_escalation_runs
  DROP CONSTRAINT workspace_monitor_incident_escalation_runs_recipient_type_check;
ALTER TABLE workspace_monitor_incident_escalation_runs
  ADD CONSTRAINT workspace_monitor_incident_escalation_runs_recipient_type_check
  CHECK (recipient_type IN ('assignee','workspace_admins','workspace_owners','member','on_call_rotation'));

ALTER TABLE workspace_monitor_incident_escalation_runs
  ADD COLUMN recipient_rotation_id uuid;
