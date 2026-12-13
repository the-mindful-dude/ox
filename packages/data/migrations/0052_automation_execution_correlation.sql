-- Persist the originating signal trace on immutable workflow steps and their
-- append-only approval/checkpoint records. Existing records inherit the parent
-- automation run's trace, falling back to the authoritative signal ledger.

ALTER TABLE workspace_automation_steps
  ADD COLUMN correlation_id UUID,
  ADD COLUMN causation_id UUID;

UPDATE workspace_automation_steps AS step
SET correlation_id = COALESCE(
      CASE
        WHEN agent_run.input_snapshot #>> '{automationExecution,correlationId}'
          ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        THEN (agent_run.input_snapshot #>> '{automationExecution,correlationId}')::uuid
      END,
      signal.correlation_id,
      gen_random_uuid()
    ),
    causation_id = COALESCE(
      CASE
        WHEN agent_run.input_snapshot #>> '{automationExecution,causationId}'
          ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        THEN (agent_run.input_snapshot #>> '{automationExecution,causationId}')::uuid
      END,
      signal.causation_id
    )
FROM workspace_automation_runs AS automation_run
JOIN workspace_agent_runs AS agent_run
  ON agent_run.workspace_id = automation_run.workspace_id
 AND agent_run.id = automation_run.agent_run_id
LEFT JOIN workspace_automation_signals AS signal
  ON signal.workspace_id = automation_run.workspace_id
 AND signal.id = automation_run.signal_id
WHERE step.workspace_id = automation_run.workspace_id
  AND step.automation_run_id = automation_run.id;

ALTER TABLE workspace_automation_steps
  ALTER COLUMN correlation_id SET NOT NULL;

ALTER TABLE workspace_automation_step_approvals
  ADD COLUMN correlation_id UUID,
  ADD COLUMN causation_id UUID;

UPDATE workspace_automation_step_approvals AS approval
SET correlation_id = step.correlation_id,
    causation_id = step.causation_id
FROM workspace_automation_steps AS step
WHERE step.workspace_id = approval.workspace_id
  AND step.automation_run_id = approval.automation_run_id
  AND step.step_id = approval.step_id;

ALTER TABLE workspace_automation_step_approvals
  ALTER COLUMN correlation_id SET NOT NULL;

ALTER TABLE workspace_automation_step_checkpoints
  ADD COLUMN correlation_id UUID,
  ADD COLUMN causation_id UUID;

UPDATE workspace_automation_step_checkpoints AS checkpoint
SET correlation_id = step.correlation_id,
    causation_id = step.causation_id
FROM workspace_automation_steps AS step
WHERE step.workspace_id = checkpoint.workspace_id
  AND step.automation_run_id = checkpoint.automation_run_id
  AND step.step_id = checkpoint.step_id;

ALTER TABLE workspace_automation_step_checkpoints
  ALTER COLUMN correlation_id SET NOT NULL;

CREATE INDEX workspace_automation_steps_correlation_idx
  ON workspace_automation_steps (workspace_id, correlation_id, created_at);

CREATE INDEX workspace_automation_step_approvals_correlation_idx
  ON workspace_automation_step_approvals (workspace_id, correlation_id, created_at);

CREATE INDEX workspace_automation_step_checkpoints_correlation_idx
  ON workspace_automation_step_checkpoints (workspace_id, correlation_id, created_at);

CREATE FUNCTION prevent_automation_step_correlation_update() RETURNS trigger AS $fn$
BEGIN
  IF NEW.correlation_id IS DISTINCT FROM OLD.correlation_id
    OR NEW.causation_id IS DISTINCT FROM OLD.causation_id THEN
    RAISE EXCEPTION 'automation step correlation identity is immutable';
  END IF;
  RETURN NEW;
END;
$fn$ LANGUAGE plpgsql;

CREATE TRIGGER workspace_automation_steps_correlation_immutable
  BEFORE UPDATE ON workspace_automation_steps
  FOR EACH ROW EXECUTE FUNCTION prevent_automation_step_correlation_update();

CREATE FUNCTION validate_automation_step_approval_correlation() RETURNS trigger AS $fn$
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
    OR NEW.correlation_id IS DISTINCT FROM target.correlation_id
    OR NEW.causation_id IS DISTINCT FROM target.causation_id THEN
    RAISE EXCEPTION 'automation approval correlation does not match its step';
  END IF;
  RETURN NEW;
END;
$fn$ LANGUAGE plpgsql;

CREATE TRIGGER workspace_automation_step_approval_correlation_binding
  BEFORE INSERT ON workspace_automation_step_approvals
  FOR EACH ROW EXECUTE FUNCTION validate_automation_step_approval_correlation();

CREATE FUNCTION validate_automation_step_checkpoint_correlation() RETURNS trigger AS $fn$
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
    OR NEW.correlation_id IS DISTINCT FROM target.correlation_id
    OR NEW.causation_id IS DISTINCT FROM target.causation_id THEN
    RAISE EXCEPTION 'automation checkpoint correlation does not match its step';
  END IF;
  RETURN NEW;
END;
$fn$ LANGUAGE plpgsql;

CREATE TRIGGER workspace_automation_step_checkpoint_correlation_binding
  BEFORE INSERT ON workspace_automation_step_checkpoints
  FOR EACH ROW EXECUTE FUNCTION validate_automation_step_checkpoint_correlation();
