CREATE TABLE workspace_http_monitor_states (
  workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  automation_id uuid NOT NULL REFERENCES workspace_automations(id) ON DELETE CASCADE,
  last_checked_at timestamptz NOT NULL,
  last_condition_met boolean NOT NULL DEFAULT false,
  last_status_code integer,
  last_latency_ms integer,
  last_content_hash text,
  last_error_code text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, automation_id),
  CONSTRAINT workspace_http_monitor_state_automation_fk FOREIGN KEY (workspace_id, automation_id)
    REFERENCES workspace_automations(workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT workspace_http_monitor_state_status_check CHECK (last_status_code IS NULL OR last_status_code BETWEEN 100 AND 599),
  CONSTRAINT workspace_http_monitor_state_latency_check CHECK (last_latency_ms IS NULL OR last_latency_ms >= 0)
);
CREATE INDEX workspace_http_monitor_due_idx ON workspace_automations (updated_at, id)
  WHERE status = 'active' AND trigger_type = 'monitor_condition';
