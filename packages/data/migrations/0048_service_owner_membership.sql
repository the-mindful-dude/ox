-- Enforce service ownership within the owning workspace.
CREATE OR REPLACE FUNCTION enforce_monitor_service_owner_membership()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.owner_user_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM workspace_members member
    WHERE member.workspace_id = NEW.workspace_id AND member.user_id = NEW.owner_user_id
  ) THEN
    RAISE EXCEPTION 'Service owner must be a member of the same workspace'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER workspace_monitor_services_owner_membership_guard
BEFORE INSERT OR UPDATE OF workspace_id, owner_user_id ON workspace_monitor_services
FOR EACH ROW EXECUTE FUNCTION enforce_monitor_service_owner_membership();

CREATE OR REPLACE FUNCTION clear_monitor_service_owner_on_membership_removal()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE workspace_monitor_services
  SET owner_user_id = NULL, updated_at = now()
  WHERE workspace_id = OLD.workspace_id AND owner_user_id = OLD.user_id;
  RETURN OLD;
END;
$$;

CREATE TRIGGER workspace_members_clear_monitor_service_owner
AFTER DELETE ON workspace_members
FOR EACH ROW EXECUTE FUNCTION clear_monitor_service_owner_on_membership_removal();
