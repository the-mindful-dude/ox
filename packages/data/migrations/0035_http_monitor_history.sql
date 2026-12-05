CREATE TABLE workspace_http_monitor_history (
 id bigserial PRIMARY KEY,
 workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
 automation_id uuid NOT NULL,
 checked_at timestamptz NOT NULL DEFAULT now(),
 condition_met boolean NOT NULL,
 status_code integer CHECK(status_code IS NULL OR status_code BETWEEN 100 AND 599),
 latency_ms integer NOT NULL CHECK(latency_ms>=0),
 error_code text,
 CONSTRAINT workspace_http_monitor_history_automation_fk FOREIGN KEY(workspace_id,automation_id)
  REFERENCES workspace_automations(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX workspace_http_monitor_history_recent_idx ON workspace_http_monitor_history(workspace_id,automation_id,checked_at DESC);
CREATE INDEX workspace_http_monitor_history_retention_idx ON workspace_http_monitor_history(checked_at);
