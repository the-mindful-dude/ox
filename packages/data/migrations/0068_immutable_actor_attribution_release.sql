-- Immutable automation snapshots may release live actor attribution when a workspace
-- member is removed. No execution identity, definition, or snapshot data may change.
CREATE OR REPLACE FUNCTION prevent_automation_run_update() RETURNS trigger AS $$
BEGIN
  IF OLD.requested_by IS NOT NULL
     AND NEW.requested_by IS NULL
     AND (to_jsonb(NEW) - 'requested_by') = (to_jsonb(OLD) - 'requested_by') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'automation execution snapshots are immutable';
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION prevent_automation_version_update() RETURNS trigger AS $$
BEGIN
  IF OLD.created_by IS NOT NULL
     AND NEW.created_by IS NULL
     AND (to_jsonb(NEW) - 'created_by') = (to_jsonb(OLD) - 'created_by') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'automation version snapshots are immutable';
END;
$$ LANGUAGE plpgsql;
