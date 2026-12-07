CREATE UNIQUE INDEX workspace_automation_runs_workspace_id_unique
  ON workspace_automation_runs (workspace_id, id);

CREATE TABLE workspace_automation_steps (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  automation_run_id BIGINT NOT NULL,
  automation_id UUID NOT NULL,
  automation_version INTEGER NOT NULL CHECK (automation_version > 0),
  definition_digest TEXT NOT NULL CHECK (definition_digest ~ '^[a-f0-9]{64}$'),
  step_id TEXT NOT NULL CHECK (step_id ~ '^[a-zA-Z0-9_-]{1,64}$'),
  step_order INTEGER NOT NULL CHECK (step_order >= 0),
  action_id TEXT NOT NULL,
  action_version INTEGER NOT NULL CHECK (action_version > 0),
  action_class TEXT NOT NULL CHECK (action_class IN ('read', 'workspace_write', 'external_write', 'restricted')),
  input_hash TEXT NOT NULL CHECK (input_hash ~ '^[a-f0-9]{64}$'),
  input_snapshot JSONB NOT NULL CHECK (jsonb_typeof(input_snapshot) = 'object'),
  approval_required BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'awaiting_approval', 'running', 'succeeded', 'failed', 'blocked', 'cancelled')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  claim_token UUID,
  claimed_at TIMESTAMPTZ,
  lease_expires_at TIMESTAMPTZ,
  output JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(output) = 'object'),
  error_code TEXT,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT workspace_automation_steps_run_workspace_fk
    FOREIGN KEY (workspace_id, automation_run_id)
    REFERENCES workspace_automation_runs(workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT workspace_automation_steps_automation_workspace_fk
    FOREIGN KEY (workspace_id, automation_id)
    REFERENCES workspace_automations(workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT workspace_automation_steps_workspace_run_step_unique
    UNIQUE (workspace_id, automation_run_id, step_id)
);

CREATE INDEX workspace_automation_steps_workspace_status_idx
  ON workspace_automation_steps (workspace_id, status, created_at);

CREATE FUNCTION prevent_automation_step_definition_update() RETURNS trigger AS $fn$
BEGIN
  IF NEW.workspace_id <> OLD.workspace_id
    OR NEW.automation_run_id <> OLD.automation_run_id
    OR NEW.automation_id <> OLD.automation_id
    OR NEW.automation_version <> OLD.automation_version
    OR NEW.definition_digest <> OLD.definition_digest
    OR NEW.step_id <> OLD.step_id
    OR NEW.step_order <> OLD.step_order
    OR NEW.action_id <> OLD.action_id
    OR NEW.action_version <> OLD.action_version
    OR NEW.action_class <> OLD.action_class
    OR NEW.input_hash <> OLD.input_hash
    OR NEW.input_snapshot <> OLD.input_snapshot
    OR NEW.approval_required <> OLD.approval_required THEN
    RAISE EXCEPTION 'automation step identity and input snapshot are immutable';
  END IF;
  RETURN NEW;
END;
$fn$ LANGUAGE plpgsql;

CREATE TRIGGER workspace_automation_steps_definition_immutable
  BEFORE UPDATE ON workspace_automation_steps
  FOR EACH ROW EXECUTE FUNCTION prevent_automation_step_definition_update();

CREATE TABLE workspace_automation_step_approvals (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  automation_run_id BIGINT NOT NULL,
  step_id TEXT NOT NULL,
  automation_id UUID NOT NULL,
  automation_version INTEGER NOT NULL CHECK (automation_version > 0),
  definition_digest TEXT NOT NULL CHECK (definition_digest ~ '^[a-f0-9]{64}$'),
  action_id TEXT NOT NULL,
  action_version INTEGER NOT NULL CHECK (action_version > 0),
  input_hash TEXT NOT NULL CHECK (input_hash ~ '^[a-f0-9]{64}$'),
  decision TEXT NOT NULL CHECK (decision IN ('approved', 'rejected')),
  actor_user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE RESTRICT,
  comment TEXT NOT NULL DEFAULT '',
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT workspace_automation_step_approvals_step_workspace_fk
    FOREIGN KEY (workspace_id, automation_run_id, step_id)
    REFERENCES workspace_automation_steps(workspace_id, automation_run_id, step_id) ON DELETE CASCADE,
  CONSTRAINT workspace_automation_step_approvals_automation_workspace_fk
    FOREIGN KEY (workspace_id, automation_id)
    REFERENCES workspace_automations(workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT workspace_automation_step_approvals_binding_unique
    UNIQUE (workspace_id, automation_run_id, step_id)
);

CREATE INDEX workspace_automation_step_approvals_workspace_recent_idx
  ON workspace_automation_step_approvals (workspace_id, created_at);

CREATE FUNCTION validate_automation_step_approval_binding() RETURNS trigger AS $fn$
DECLARE
  target workspace_automation_steps%ROWTYPE;
BEGIN
  SELECT * INTO target
  FROM workspace_automation_steps
  WHERE workspace_id = NEW.workspace_id
    AND automation_run_id = NEW.automation_run_id
    AND step_id = NEW.step_id
  FOR UPDATE;

  IF NOT FOUND
    OR target.automation_id <> NEW.automation_id
    OR target.automation_version <> NEW.automation_version
    OR target.definition_digest <> NEW.definition_digest
    OR target.action_id <> NEW.action_id
    OR target.action_version <> NEW.action_version
    OR target.input_hash <> NEW.input_hash
    OR target.approval_required IS NOT TRUE
    OR target.status <> 'awaiting_approval' THEN
    RAISE EXCEPTION 'automation approval does not match an awaiting immutable step';
  END IF;
  RETURN NEW;
END;
$fn$ LANGUAGE plpgsql;

CREATE TRIGGER workspace_automation_step_approval_binding
  BEFORE INSERT ON workspace_automation_step_approvals
  FOR EACH ROW EXECUTE FUNCTION validate_automation_step_approval_binding();

CREATE FUNCTION prevent_automation_step_approval_mutation() RETURNS trigger AS $fn$
BEGIN
  RAISE EXCEPTION 'automation step approval decisions are append-only';
END;
$fn$ LANGUAGE plpgsql;

CREATE TRIGGER workspace_automation_step_approvals_immutable
  BEFORE UPDATE ON workspace_automation_step_approvals
  FOR EACH ROW EXECUTE FUNCTION prevent_automation_step_approval_mutation();

CREATE TABLE workspace_automation_step_checkpoints (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  automation_run_id BIGINT NOT NULL,
  step_id TEXT NOT NULL,
  input_hash TEXT NOT NULL CHECK (input_hash ~ '^[a-f0-9]{64}$'),
  outcome TEXT NOT NULL CHECK (outcome IN ('succeeded', 'failed')),
  output JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(output) = 'object'),
  error_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT workspace_automation_step_checkpoints_step_workspace_fk
    FOREIGN KEY (workspace_id, automation_run_id, step_id)
    REFERENCES workspace_automation_steps(workspace_id, automation_run_id, step_id) ON DELETE CASCADE,
  CONSTRAINT workspace_automation_step_checkpoints_replay_unique
    UNIQUE (workspace_id, automation_run_id, step_id)
);

CREATE INDEX workspace_automation_step_checkpoints_workspace_recent_idx
  ON workspace_automation_step_checkpoints (workspace_id, created_at);

CREATE FUNCTION validate_automation_step_checkpoint_binding() RETURNS trigger AS $fn$
DECLARE
  target workspace_automation_steps%ROWTYPE;
BEGIN
  SELECT * INTO target
  FROM workspace_automation_steps
  WHERE workspace_id = NEW.workspace_id
    AND automation_run_id = NEW.automation_run_id
    AND step_id = NEW.step_id
  FOR UPDATE;

  IF NOT FOUND OR target.input_hash <> NEW.input_hash OR target.status <> 'running' THEN
    RAISE EXCEPTION 'automation step checkpoint does not match a running immutable step';
  END IF;
  RETURN NEW;
END;
$fn$ LANGUAGE plpgsql;

CREATE TRIGGER workspace_automation_step_checkpoint_binding
  BEFORE INSERT ON workspace_automation_step_checkpoints
  FOR EACH ROW EXECUTE FUNCTION validate_automation_step_checkpoint_binding();

CREATE FUNCTION prevent_automation_step_checkpoint_mutation() RETURNS trigger AS $fn$
BEGIN
  RAISE EXCEPTION 'automation step checkpoints are immutable';
END;
$fn$ LANGUAGE plpgsql;

CREATE TRIGGER workspace_automation_step_checkpoints_immutable
  BEFORE UPDATE ON workspace_automation_step_checkpoints
  FOR EACH ROW EXECUTE FUNCTION prevent_automation_step_checkpoint_mutation();
