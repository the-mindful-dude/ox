CREATE TABLE workspace_monitor_incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  automation_id uuid NOT NULL,
  fingerprint text NOT NULL,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  severity text NOT NULL DEFAULT 'warning' CHECK (severity IN ('info','warning','critical')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','acknowledged','resolved')),
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  occurrence_count integer NOT NULL DEFAULT 1 CHECK (occurrence_count >= 1),
  acknowledged_by text REFERENCES "user"(id) ON DELETE SET NULL,
  acknowledged_at timestamptz,
  resolved_by text REFERENCES "user"(id) ON DELETE SET NULL,
  resolved_at timestamptz,
  resolution_reason text,
  latest_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT workspace_monitor_incident_automation_fk
    FOREIGN KEY (workspace_id, automation_id)
    REFERENCES workspace_automations(workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT workspace_monitor_incident_workspace_id_unique UNIQUE (workspace_id, id),
  CONSTRAINT workspace_monitor_incident_ack_state_ck
    CHECK ((status <> 'acknowledged') OR (acknowledged_by IS NOT NULL AND acknowledged_at IS NOT NULL)),
  CONSTRAINT workspace_monitor_incident_resolve_state_ck
    CHECK ((status <> 'resolved') OR resolved_at IS NOT NULL)
);

CREATE UNIQUE INDEX workspace_monitor_incidents_active_dedup_idx
  ON workspace_monitor_incidents(workspace_id, automation_id, fingerprint)
  WHERE status IN ('open','acknowledged');
CREATE INDEX workspace_monitor_incidents_workspace_status_idx
  ON workspace_monitor_incidents(workspace_id, status, last_seen_at DESC);
CREATE INDEX workspace_monitor_incidents_automation_recent_idx
  ON workspace_monitor_incidents(workspace_id, automation_id, first_seen_at DESC);

CREATE TABLE workspace_monitor_incident_events (
  id bigserial PRIMARY KEY,
  workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  incident_id uuid NOT NULL REFERENCES workspace_monitor_incidents(id) ON DELETE CASCADE,
  event_type text NOT NULL CHECK (event_type IN ('opened','occurrence','acknowledged','resolved','reopened','severity_changed')),
  actor_user_id text REFERENCES "user"(id) ON DELETE SET NULL,
  summary text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT workspace_monitor_incident_event_workspace_fk
    FOREIGN KEY (workspace_id, incident_id)
    REFERENCES workspace_monitor_incidents(workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX workspace_monitor_incident_events_timeline_idx
  ON workspace_monitor_incident_events(workspace_id, incident_id, created_at DESC);

ALTER TABLE workspace_notification_preferences
  ADD COLUMN monitoring boolean NOT NULL DEFAULT true;
