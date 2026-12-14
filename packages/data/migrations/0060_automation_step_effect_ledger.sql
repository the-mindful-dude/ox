CREATE TABLE workspace_automation_step_effects (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  automation_run_id BIGINT NOT NULL,
  step_id TEXT NOT NULL,
  action_id TEXT NOT NULL CHECK (action_id = 'research.create_brief'),
  action_version INTEGER NOT NULL CHECK (action_version = 1),
  input_hash TEXT NOT NULL CHECK (input_hash ~ '^[a-f0-9]{64}$'),
  idempotency_key TEXT NOT NULL CHECK (char_length(idempotency_key) BETWEEN 1 AND 256),
  claim_token UUID NOT NULL,
  lease_expires_at TIMESTAMPTZ NOT NULL,
  output JSONB NOT NULL CHECK (jsonb_typeof(output) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT workspace_automation_step_effects_step_workspace_fk
    FOREIGN KEY (workspace_id, automation_run_id, step_id)
    REFERENCES workspace_automation_steps(workspace_id, automation_run_id, step_id) ON DELETE CASCADE,
  CONSTRAINT workspace_automation_step_effects_step_unique
    UNIQUE (workspace_id, automation_run_id, step_id),
  CONSTRAINT workspace_automation_step_effects_key_unique
    UNIQUE (workspace_id, idempotency_key),
  CONSTRAINT workspace_automation_step_effects_lease_bound
    CHECK (created_at <= lease_expires_at)
);

CREATE INDEX workspace_automation_step_effects_workspace_recent_idx
  ON workspace_automation_step_effects (workspace_id, created_at DESC);

CREATE FUNCTION prevent_workspace_automation_step_effect_mutation() RETURNS trigger AS $fn$
BEGIN
  RAISE EXCEPTION 'automation step effects are immutable';
END;
$fn$ LANGUAGE plpgsql;

CREATE TRIGGER workspace_automation_step_effects_immutable
  BEFORE UPDATE ON workspace_automation_step_effects
  FOR EACH ROW EXECUTE FUNCTION prevent_workspace_automation_step_effect_mutation();
