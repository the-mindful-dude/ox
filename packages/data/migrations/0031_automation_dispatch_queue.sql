CREATE TABLE workspace_automation_dispatches (
  id bigserial PRIMARY KEY,
  workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  signal_id uuid NOT NULL REFERENCES workspace_automation_signals(id) ON DELETE CASCADE,
  automation_id uuid NOT NULL REFERENCES workspace_automations(id) ON DELETE CASCADE,
  automation_version integer NOT NULL CHECK (automation_version > 0),
  idempotency_key text NOT NULL,
  definition_snapshot jsonb NOT NULL CHECK (jsonb_typeof(definition_snapshot) = 'object'),
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'claimed', 'dispatched', 'dead_lettered', 'cancelled')),
  available_at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz,
  claim_token uuid,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts integer NOT NULL DEFAULT 8 CHECK (max_attempts BETWEEN 1 AND 20),
  last_error_code text,
  dispatched_at timestamptz,
  dead_lettered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, automation_id, idempotency_key),
  CONSTRAINT workspace_automation_dispatch_signal_workspace_fk
    FOREIGN KEY (workspace_id, signal_id)
    REFERENCES workspace_automation_signals(workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT workspace_automation_dispatch_automation_workspace_fk
    FOREIGN KEY (workspace_id, automation_id)
    REFERENCES workspace_automations(workspace_id, id) ON DELETE CASCADE
);

CREATE INDEX workspace_automation_dispatch_due_idx
  ON workspace_automation_dispatches (available_at, id)
  WHERE status IN ('queued', 'claimed');

CREATE INDEX workspace_automation_dispatch_workspace_recent_idx
  ON workspace_automation_dispatches (workspace_id, created_at DESC);

CREATE FUNCTION prevent_automation_dispatch_snapshot_update() RETURNS trigger AS $$
BEGIN
  IF NEW.workspace_id <> OLD.workspace_id
    OR NEW.signal_id <> OLD.signal_id
    OR NEW.automation_id <> OLD.automation_id
    OR NEW.automation_version <> OLD.automation_version
    OR NEW.idempotency_key <> OLD.idempotency_key
    OR NEW.definition_snapshot <> OLD.definition_snapshot THEN
    RAISE EXCEPTION 'automation dispatch identity and snapshot are immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER workspace_automation_dispatch_snapshot_immutable
  BEFORE UPDATE ON workspace_automation_dispatches
  FOR EACH ROW EXECUTE FUNCTION prevent_automation_dispatch_snapshot_update();
