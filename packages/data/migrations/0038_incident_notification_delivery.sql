ALTER TABLE workspace_monitor_policies
  ADD COLUMN escalation_steps jsonb NOT NULL DEFAULT '[{"afterMinutes":240,"minimumSeverity":"warning","recipient":"workspace_admins"},{"afterMinutes":720,"minimumSeverity":"critical","recipient":"workspace_owners"}]'::jsonb;

CREATE TABLE workspace_notification_destinations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  provider text NOT NULL CHECK (provider IN ('webhook','slack','discord','custom_http')),
  endpoint_url text NOT NULL CHECK (length(endpoint_url) BETWEEN 8 AND 2048),
  encrypted_secret bytea NOT NULL,
  key_version text NOT NULL,
  event_types text[] NOT NULL DEFAULT ARRAY['monitor.incident.opened','monitor.incident.acknowledgement_overdue','monitor.incident.escalated','monitor.incident.resolved']::text[],
  enabled boolean NOT NULL DEFAULT true,
  created_by text REFERENCES "user"(id) ON DELETE SET NULL,
  last_delivery_at timestamptz,
  last_delivery_status text CHECK (last_delivery_status IS NULL OR last_delivery_status IN ('succeeded','failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);
CREATE INDEX workspace_notification_destinations_active_idx
  ON workspace_notification_destinations(workspace_id, enabled, created_at);

CREATE TABLE workspace_notification_deliveries (
  id bigserial PRIMARY KEY,
  workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  destination_id uuid NOT NULL,
  event_type text NOT NULL,
  incident_id uuid,
  idempotency_key text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','claimed','succeeded','retrying','dead_lettered','cancelled')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 20),
  max_attempts integer NOT NULL DEFAULT 8 CHECK (max_attempts BETWEEN 1 AND 20),
  available_at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz,
  claim_token uuid,
  last_status_code integer,
  last_error_code text,
  response_excerpt text,
  delivered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, destination_id)
    REFERENCES workspace_notification_destinations(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, incident_id)
    REFERENCES workspace_monitor_incidents(workspace_id, id) ON DELETE SET NULL (incident_id),
  UNIQUE (destination_id, idempotency_key)
);
CREATE INDEX workspace_notification_deliveries_due_idx
  ON workspace_notification_deliveries(status, available_at, id)
  WHERE status IN ('queued','retrying','claimed');
CREATE INDEX workspace_notification_deliveries_workspace_recent_idx
  ON workspace_notification_deliveries(workspace_id, created_at DESC);

CREATE TABLE workspace_monitor_escalation_steps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  step_order integer NOT NULL CHECK (step_order BETWEEN 1 AND 10),
  after_minutes integer NOT NULL CHECK (after_minutes BETWEEN 5 AND 10080),
  minimum_severity text NOT NULL CHECK (minimum_severity IN ('info','warning','critical')),
  recipient_type text NOT NULL CHECK (recipient_type IN ('assignee','workspace_admins','workspace_owners','member')),
  recipient_user_id text REFERENCES "user"(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((recipient_type = 'member' AND recipient_user_id IS NOT NULL) OR (recipient_type <> 'member' AND recipient_user_id IS NULL)),
  UNIQUE (workspace_id, step_order)
);
CREATE INDEX workspace_monitor_escalation_steps_workspace_idx
  ON workspace_monitor_escalation_steps(workspace_id, step_order);
