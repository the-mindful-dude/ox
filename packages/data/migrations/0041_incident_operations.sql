-- Runbooks, maintenance windows, alert suppression and incident correlation.
CREATE TABLE workspace_monitor_runbooks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  automation_id uuid,
  title text NOT NULL CHECK (length(title) BETWEEN 2 AND 120),
  body_markdown text NOT NULL CHECK (length(body_markdown) BETWEEN 1 AND 20000),
  severity text NOT NULL DEFAULT 'warning' CHECK (severity IN ('info','warning','critical')),
  enabled boolean NOT NULL DEFAULT true,
  created_by text REFERENCES "user"(id) ON DELETE SET NULL,
  updated_by text REFERENCES "user"(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, automation_id)
    REFERENCES workspace_automations(workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX workspace_monitor_runbooks_match_idx
  ON workspace_monitor_runbooks(workspace_id, enabled, severity, automation_id);

ALTER TABLE workspace_monitor_incidents
  ADD COLUMN correlation_key text NOT NULL DEFAULT '',
  ADD COLUMN correlation_group_id uuid,
  ADD COLUMN runbook_id uuid,
  ADD COLUMN runbook_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD CONSTRAINT workspace_monitor_incident_runbook_fk
    FOREIGN KEY (workspace_id, runbook_id)
    REFERENCES workspace_monitor_runbooks(workspace_id, id) ON DELETE SET NULL (runbook_id);
CREATE INDEX workspace_monitor_incidents_correlation_idx
  ON workspace_monitor_incidents(workspace_id, correlation_key, first_seen_at DESC)
  WHERE status IN ('open','acknowledged');

CREATE TABLE workspace_monitor_maintenance_windows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  automation_id uuid,
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 120),
  reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 500),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  suppress_notifications boolean NOT NULL DEFAULT true,
  suppress_escalations boolean NOT NULL DEFAULT true,
  enabled boolean NOT NULL DEFAULT true,
  created_by text REFERENCES "user"(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, automation_id)
    REFERENCES workspace_automations(workspace_id, id) ON DELETE CASCADE,
  CHECK (ends_at > starts_at),
  CHECK (ends_at - starts_at <= interval '30 days')
);
CREATE INDEX workspace_monitor_maintenance_windows_active_idx
  ON workspace_monitor_maintenance_windows(workspace_id, starts_at, ends_at)
  WHERE enabled = true;

CREATE TABLE workspace_monitor_alert_suppressions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  automation_id uuid,
  severity text CHECK (severity IS NULL OR severity IN ('info','warning','critical')),
  reason text NOT NULL CHECK (length(reason) BETWEEN 2 AND 500),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  created_by text REFERENCES "user"(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, automation_id)
    REFERENCES workspace_automations(workspace_id, id) ON DELETE CASCADE,
  CHECK (ends_at > starts_at),
  CHECK (ends_at - starts_at <= interval '30 days')
);
CREATE INDEX workspace_monitor_alert_suppressions_active_idx
  ON workspace_monitor_alert_suppressions(workspace_id, starts_at, ends_at)
  WHERE enabled = true;
