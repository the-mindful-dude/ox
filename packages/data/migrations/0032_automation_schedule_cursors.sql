CREATE TABLE workspace_automation_schedule_cursors (
  workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  automation_id uuid NOT NULL REFERENCES workspace_automations(id) ON DELETE CASCADE,
  last_evaluated_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, automation_id),
  CONSTRAINT workspace_automation_schedule_cursor_workspace_fk
    FOREIGN KEY (workspace_id, automation_id)
    REFERENCES workspace_automations(workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX workspace_automation_schedule_due_idx
  ON workspace_automations (updated_at, id)
  WHERE status = 'active' AND trigger_type = 'schedule';