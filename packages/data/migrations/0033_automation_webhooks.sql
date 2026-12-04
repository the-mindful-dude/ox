CREATE TABLE automation_webhook_endpoints (
  id bigserial PRIMARY KEY,
  endpoint_id text NOT NULL UNIQUE CHECK (endpoint_id ~ '^[a-f0-9]{64}$'),
  workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  automation_id uuid NOT NULL REFERENCES workspace_automations(id) ON DELETE CASCADE,
  encrypted_secret bytea NOT NULL,
  key_version text NOT NULL,
  revoked_at timestamptz,
  last_received_at timestamptz,
  created_by text REFERENCES "user"(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT automation_webhook_endpoint_workspace_automation_unique UNIQUE (workspace_id, automation_id),
  CONSTRAINT automation_webhook_endpoint_automation_workspace_fk FOREIGN KEY (workspace_id, automation_id) REFERENCES workspace_automations(workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX automation_webhook_endpoint_workspace_idx ON automation_webhook_endpoints(workspace_id, created_at);
CREATE TABLE automation_webhook_deliveries (
  id bigserial PRIMARY KEY,
  workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  endpoint_id text NOT NULL REFERENCES automation_webhook_endpoints(endpoint_id) ON DELETE CASCADE,
  delivery_key text NOT NULL,
  signal_id uuid REFERENCES workspace_automation_signals(id) ON DELETE SET NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT automation_webhook_delivery_replay_unique UNIQUE (endpoint_id, delivery_key)
);
CREATE INDEX automation_webhook_delivery_workspace_recent_idx ON automation_webhook_deliveries(workspace_id, received_at DESC);