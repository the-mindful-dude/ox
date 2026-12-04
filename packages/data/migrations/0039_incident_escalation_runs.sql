INSERT INTO workspace_monitor_escalation_steps
  (workspace_id, step_order, after_minutes, minimum_severity, recipient_type)
SELECT workspace_id, 1, 240, 'warning', 'workspace_admins'
FROM workspace_monitor_policies
ON CONFLICT (workspace_id, step_order) DO NOTHING;
INSERT INTO workspace_monitor_escalation_steps
  (workspace_id, step_order, after_minutes, minimum_severity, recipient_type)
SELECT workspace_id, 2, 720, 'critical', 'workspace_owners'
FROM workspace_monitor_policies
ON CONFLICT (workspace_id, step_order) DO NOTHING;

CREATE TABLE workspace_monitor_incident_escalation_runs (
  id bigserial PRIMARY KEY,
  workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  incident_id uuid NOT NULL,
  step_id uuid NOT NULL REFERENCES workspace_monitor_escalation_steps(id) ON DELETE CASCADE,
  recipient_type text NOT NULL CHECK (recipient_type IN ('assignee','workspace_admins','workspace_owners','member')),
  recipient_user_id text REFERENCES "user"(id) ON DELETE SET NULL,
  executed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, incident_id, step_id),
  FOREIGN KEY (workspace_id, incident_id)
    REFERENCES workspace_monitor_incidents(workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX workspace_monitor_escalation_runs_recent_idx
  ON workspace_monitor_incident_escalation_runs(workspace_id, executed_at DESC);
