-- Extend the immutable effect ledger to cover the approved internal content-draft action.
-- Keep the allowlist explicit: external publishing and arbitrary workspace writes remain excluded.
ALTER TABLE workspace_automation_step_effects
  DROP CONSTRAINT workspace_automation_step_effects_action_id_check;

ALTER TABLE workspace_automation_step_effects
  ADD CONSTRAINT workspace_automation_step_effects_action_id_check
  CHECK (action_id IN ('research.create_brief', 'content.create_draft'));
