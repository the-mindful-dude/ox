ALTER TABLE workspace_agent_runs
  ADD COLUMN workflow_run_linked_at TIMESTAMPTZ;

COMMENT ON COLUMN workspace_agent_runs.workflow_run_linked_at IS
  'Timestamp when workflow_run_id was first persisted; immutable after the first write.';

CREATE OR REPLACE FUNCTION guard_workspace_agent_run_workflow_link()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.workflow_run_id IS NOT NULL
      AND NEW.workflow_run_id IS DISTINCT FROM OLD.workflow_run_id THEN
      RAISE EXCEPTION 'workflow_run_id_immutable';
    END IF;
    IF OLD.workflow_run_linked_at IS NOT NULL
      AND NEW.workflow_run_linked_at IS DISTINCT FROM OLD.workflow_run_linked_at THEN
      RAISE EXCEPTION 'workflow_run_linked_at_immutable';
    END IF;
  END IF;

  IF NEW.workflow_run_id IS NULL AND NEW.workflow_run_linked_at IS NOT NULL THEN
    RAISE EXCEPTION 'workflow_run_link_timestamp_requires_workflow_id';
  END IF;

  IF NEW.workflow_run_id IS NOT NULL AND NEW.workflow_run_linked_at IS NULL THEN
    IF TG_OP = 'INSERT' THEN
      NEW.workflow_run_linked_at := now();
    ELSIF OLD.workflow_run_id IS NULL THEN
      NEW.workflow_run_linked_at := now();
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER workspace_agent_run_workflow_link_guard
BEFORE INSERT OR UPDATE ON workspace_agent_runs
FOR EACH ROW
EXECUTE FUNCTION guard_workspace_agent_run_workflow_link();
