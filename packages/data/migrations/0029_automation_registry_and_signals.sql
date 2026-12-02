CREATE TABLE workspace_automations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  created_by text REFERENCES "user"(id) ON DELETE SET NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'active', 'paused', 'archived')),
  trigger_type text NOT NULL
    CHECK (trigger_type IN ('manual', 'schedule', 'webhook', 'integration_event', 'monitor_condition', 'internal_event')),
  trigger_config jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(trigger_config) = 'object'),
  autonomy text NOT NULL DEFAULT 'observe'
    CHECK (autonomy IN ('observe', 'prepare', 'execute_approved', 'bounded_autonomous', 'restricted')),
  allowed_action_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  current_version integer NOT NULL DEFAULT 1 CHECK (current_version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT workspace_automations_name_length CHECK (char_length(name) BETWEEN 2 AND 100),
  CONSTRAINT workspace_automations_description_length CHECK (char_length(description) <= 2000)
);

CREATE INDEX workspace_automations_workspace_status_idx
  ON workspace_automations (workspace_id, status, updated_at DESC);

CREATE TABLE workspace_automation_versions (
  id bigserial PRIMARY KEY,
  workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  automation_id uuid NOT NULL REFERENCES workspace_automations(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 0),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  created_by text REFERENCES "user"(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (automation_id, version),
  UNIQUE (workspace_id, automation_id, version)
);

CREATE INDEX workspace_automation_versions_history_idx
  ON workspace_automation_versions (workspace_id, automation_id, version DESC);

CREATE TABLE workspace_automation_signals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  automation_id uuid REFERENCES workspace_automations(id) ON DELETE SET NULL,
  trigger_id text NOT NULL,
  trigger_type text NOT NULL
    CHECK (trigger_type IN ('manual', 'schedule', 'webhook', 'integration_event', 'monitor_condition', 'internal_event')),
  schema_version integer NOT NULL DEFAULT 1 CHECK (schema_version > 0),
  event_type text NOT NULL,
  source_id text NOT NULL,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  deduplication_key text NOT NULL,
  correlation_id uuid NOT NULL DEFAULT gen_random_uuid(),
  causation_id uuid,
  depth integer NOT NULL DEFAULT 0 CHECK (depth BETWEEN 0 AND 16),
  provenance text NOT NULL DEFAULT 'trusted_adapter',
  payload jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payload) = 'object'),
  status text NOT NULL DEFAULT 'received'
    CHECK (status IN ('received', 'matched', 'ignored', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, trigger_id, deduplication_key)
);

CREATE INDEX workspace_automation_signals_workspace_recent_idx
  ON workspace_automation_signals (workspace_id, received_at DESC);

CREATE FUNCTION prevent_automation_version_update() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'automation version snapshots are immutable';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER workspace_automation_versions_immutable
  BEFORE UPDATE ON workspace_automation_versions
  FOR EACH ROW EXECUTE FUNCTION prevent_automation_version_update();
