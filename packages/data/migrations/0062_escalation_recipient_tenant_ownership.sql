-- Keep explicitly configured escalation recipients inside their workspace.
ALTER TABLE workspace_monitor_escalation_steps
  ADD CONSTRAINT workspace_monitor_escalation_steps_member_fk
  FOREIGN KEY (workspace_id, recipient_user_id)
  REFERENCES workspace_members(workspace_id, user_id)
  ON DELETE CASCADE;

CREATE INDEX workspace_monitor_escalation_steps_member_idx
  ON workspace_monitor_escalation_steps(workspace_id, recipient_user_id)
  WHERE recipient_user_id IS NOT NULL;

CREATE INDEX workspace_monitor_incident_escalation_runs_member_idx
  ON workspace_monitor_incident_escalation_runs(workspace_id, recipient_user_id)
  WHERE recipient_user_id IS NOT NULL;

CREATE FUNCTION enforce_incident_escalation_run_recipient_membership()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.recipient_user_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM workspace_members membership
    WHERE membership.workspace_id = NEW.workspace_id
      AND membership.user_id = NEW.recipient_user_id
  ) THEN
    RAISE EXCEPTION 'Incident escalation recipient must belong to the workspace'
      USING ERRCODE = '23503',
            CONSTRAINT = 'workspace_monitor_escalation_run_member_fk';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER workspace_monitor_escalation_run_member_guard
  BEFORE INSERT OR UPDATE OF workspace_id, recipient_user_id
  ON workspace_monitor_incident_escalation_runs
  FOR EACH ROW
  EXECUTE FUNCTION enforce_incident_escalation_run_recipient_membership();

CREATE FUNCTION clear_incident_escalation_run_recipient_on_membership_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE workspace_monitor_incident_escalation_runs
  SET recipient_user_id = NULL
  WHERE workspace_id = OLD.workspace_id
    AND recipient_user_id = OLD.user_id;
  RETURN OLD;
END;
$$;

CREATE TRIGGER workspace_monitor_escalation_run_member_cleanup
  AFTER DELETE ON workspace_members
  FOR EACH ROW
  EXECUTE FUNCTION clear_incident_escalation_run_recipient_on_membership_delete();
