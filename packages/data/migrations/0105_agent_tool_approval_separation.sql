ALTER TABLE workspace_agent_tool_approvals
  ADD CONSTRAINT workspace_agent_tool_approvals_separation_check
  CHECK (decided_by_user_id IS NULL OR decided_by_user_id <> requested_by_user_id);

CREATE OR REPLACE FUNCTION guard_workspace_agent_tool_approval_transition() RETURNS trigger AS $fn$
BEGIN
  IF ROW(
    NEW.approval_id, NEW.workspace_id, NEW.run_id, NEW.tool_call_id,
    NEW.tool_name, NEW.action_id, NEW.action_version, NEW.input_hash,
    NEW.input_snapshot, NEW.requested_by_user_id, NEW.expires_at, NEW.created_at
  ) IS DISTINCT FROM ROW(
    OLD.approval_id, OLD.workspace_id, OLD.run_id, OLD.tool_call_id,
    OLD.tool_name, OLD.action_id, OLD.action_version, OLD.input_hash,
    OLD.input_snapshot, OLD.requested_by_user_id, OLD.expires_at, OLD.created_at
  ) THEN
    RAISE EXCEPTION 'agent tool approval binding is immutable';
  END IF;

  IF OLD.status <> 'pending'
    OR NEW.status NOT IN ('approved', 'rejected', 'expired')
    OR NEW.status = OLD.status THEN
    RAISE EXCEPTION 'agent tool approval decision is immutable';
  END IF;

  IF NEW.status IN ('approved', 'rejected') AND OLD.expires_at <= now() THEN
    RAISE EXCEPTION 'agent tool approval has expired';
  END IF;

  RETURN NEW;
END;
$fn$ LANGUAGE plpgsql;
