ALTER TABLE workspace_agent_runs
  ADD COLUMN resume_generation INTEGER NOT NULL DEFAULT 0
  CHECK (resume_generation >= 0);

CREATE TABLE workspace_agent_tool_approvals (
  id BIGSERIAL PRIMARY KEY,
  approval_id UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  run_id BIGINT NOT NULL,
  tool_call_id TEXT NOT NULL CHECK (tool_call_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  tool_name TEXT NOT NULL CHECK (char_length(tool_name) BETWEEN 1 AND 128),
  action_id TEXT NOT NULL CHECK (char_length(action_id) BETWEEN 1 AND 128),
  action_version INTEGER NOT NULL CHECK (action_version > 0),
  input_hash TEXT NOT NULL CHECK (input_hash ~ '^[a-f0-9]{64}$'),
  input_snapshot JSONB NOT NULL CHECK (
    jsonb_typeof(input_snapshot) = 'object'
    AND octet_length(input_snapshot::text) <= 8192
  ),
  requested_by_user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'expired')),
  decided_by_user_id TEXT REFERENCES "user"(id) ON DELETE RESTRICT,
  decision_comment TEXT NOT NULL DEFAULT '' CHECK (char_length(decision_comment) <= 2000),
  expires_at TIMESTAMPTZ NOT NULL,
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT workspace_agent_tool_approvals_expiry_check
    CHECK (expires_at > created_at AND expires_at <= created_at + interval '30 days'),
  CONSTRAINT workspace_agent_tool_approvals_decision_check CHECK (
    (status = 'pending' AND decided_by_user_id IS NULL AND decided_at IS NULL)
    OR (status IN ('approved', 'rejected') AND decided_by_user_id IS NOT NULL AND decided_at IS NOT NULL)
    OR (status = 'expired' AND decided_by_user_id IS NULL AND decided_at IS NOT NULL)
  ),
  CONSTRAINT workspace_agent_tool_approvals_run_workspace_fk
    FOREIGN KEY (workspace_id, run_id)
    REFERENCES workspace_agent_runs(workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT workspace_agent_tool_approvals_decider_member_fk
    FOREIGN KEY (workspace_id, decided_by_user_id)
    REFERENCES workspace_members(workspace_id, user_id)
);

CREATE UNIQUE INDEX workspace_agent_tool_approvals_run_call_unique
  ON workspace_agent_tool_approvals(workspace_id, run_id, tool_call_id);
CREATE UNIQUE INDEX workspace_agent_tool_approvals_workspace_id_unique
  ON workspace_agent_tool_approvals(workspace_id, id);
CREATE INDEX workspace_agent_tool_approvals_workspace_status_idx
  ON workspace_agent_tool_approvals(workspace_id, status, created_at DESC);
CREATE INDEX workspace_agent_tool_approvals_run_idx
  ON workspace_agent_tool_approvals(workspace_id, run_id, created_at DESC);

CREATE FUNCTION guard_workspace_agent_tool_approval_transition() RETURNS trigger AS $fn$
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
  RETURN NEW;
END;
$fn$ LANGUAGE plpgsql;

CREATE TRIGGER workspace_agent_tool_approvals_transition_guard
  BEFORE UPDATE ON workspace_agent_tool_approvals
  FOR EACH ROW EXECUTE FUNCTION guard_workspace_agent_tool_approval_transition();
