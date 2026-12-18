-- Preserve the identity of people who requested durable work after offboarding.
-- The live membership/user references remain nullable and continue to enforce
-- current authorization; snapshots are historical attribution only.
ALTER TABLE workspace_agent_runs
  ADD COLUMN requested_by_user_id_snapshot TEXT,
  ADD COLUMN requested_by_name_snapshot TEXT;

ALTER TABLE workspace_automation_runs
  ADD COLUMN requested_by_user_id_snapshot TEXT,
  ADD COLUMN requested_by_name_snapshot TEXT;

UPDATE workspace_agent_runs AS run
SET requested_by_user_id_snapshot = requester.id,
    requested_by_name_snapshot = requester.name
FROM "user" AS requester
WHERE run.requested_by = requester.id
  AND (run.requested_by_user_id_snapshot IS NULL OR run.requested_by_name_snapshot IS NULL);

-- Automation execution snapshots are immutable. Permit only the narrow
-- maintenance transitions needed to populate requester attribution once and
-- later detach the live requester FK during membership removal.
CREATE OR REPLACE FUNCTION prevent_automation_run_update() RETURNS trigger AS $$
BEGIN
  IF (to_jsonb(NEW) - ARRAY['requested_by', 'requested_by_user_id_snapshot', 'requested_by_name_snapshot'])
       = (to_jsonb(OLD) - ARRAY['requested_by', 'requested_by_user_id_snapshot', 'requested_by_name_snapshot']) THEN
    IF NEW.requested_by IS NOT DISTINCT FROM OLD.requested_by
       AND OLD.requested_by_user_id_snapshot IS NULL
       AND OLD.requested_by_name_snapshot IS NULL
       AND NEW.requested_by_user_id_snapshot IS NOT NULL
       AND NEW.requested_by_name_snapshot IS NOT NULL
       AND NEW.requested_by_user_id_snapshot = OLD.requested_by THEN
      RETURN NEW;
    END IF;

    IF OLD.requested_by IS NOT NULL
       AND NEW.requested_by IS NULL
       AND NEW.requested_by_user_id_snapshot IS NOT DISTINCT FROM OLD.requested_by_user_id_snapshot
       AND NEW.requested_by_name_snapshot IS NOT DISTINCT FROM OLD.requested_by_name_snapshot THEN
      RETURN NEW;
    END IF;
  END IF;

  RAISE EXCEPTION 'automation execution snapshots are immutable';
END;
$$ LANGUAGE plpgsql;

UPDATE workspace_automation_runs AS run
SET requested_by_user_id_snapshot = requester.id,
    requested_by_name_snapshot = requester.name
FROM "user" AS requester
WHERE run.requested_by = requester.id
  AND (run.requested_by_user_id_snapshot IS NULL OR run.requested_by_name_snapshot IS NULL);

-- Automation runs were missing the same tenant-membership attribution
-- constraint used by agent runs. Repair stale references, then make live
-- requester detachment follow the workspace membership lifecycle.
UPDATE workspace_automation_runs AS run
SET requested_by = NULL
WHERE requested_by IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM workspace_members AS member
    WHERE member.workspace_id = run.workspace_id
      AND member.user_id = run.requested_by
  );

ALTER TABLE workspace_automation_runs
  ADD CONSTRAINT workspace_automation_runs_requested_by_member_fk
  FOREIGN KEY (workspace_id, requested_by)
  REFERENCES workspace_members (workspace_id, user_id)
  ON DELETE SET NULL (requested_by);

CREATE INDEX workspace_automation_runs_requested_by_member_idx
  ON workspace_automation_runs(workspace_id, requested_by)
  WHERE requested_by IS NOT NULL;

CREATE OR REPLACE FUNCTION snapshot_agent_run_requester()
RETURNS trigger AS $$
BEGIN
  IF NEW.requested_by IS NOT NULL
     AND (NEW.requested_by_user_id_snapshot IS NULL OR NEW.requested_by_name_snapshot IS NULL) THEN
    SELECT requester.id, requester.name
      INTO NEW.requested_by_user_id_snapshot, NEW.requested_by_name_snapshot
      FROM "user" AS requester
      WHERE requester.id = NEW.requested_by;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER workspace_agent_runs_requester_snapshot_insert
BEFORE INSERT ON workspace_agent_runs
FOR EACH ROW
EXECUTE FUNCTION snapshot_agent_run_requester();

CREATE OR REPLACE FUNCTION snapshot_automation_run_requester()
RETURNS trigger AS $$
BEGIN
  IF NEW.requested_by IS NOT NULL
     AND (NEW.requested_by_user_id_snapshot IS NULL OR NEW.requested_by_name_snapshot IS NULL) THEN
    SELECT requester.id, requester.name
      INTO NEW.requested_by_user_id_snapshot, NEW.requested_by_name_snapshot
      FROM "user" AS requester
      WHERE requester.id = NEW.requested_by;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER workspace_automation_runs_requester_snapshot_insert
BEFORE INSERT ON workspace_automation_runs
FOR EACH ROW
EXECUTE FUNCTION snapshot_automation_run_requester();

CREATE OR REPLACE FUNCTION snapshot_workspace_member_run_requesters()
RETURNS trigger AS $$
BEGIN
  UPDATE workspace_agent_runs AS run
  SET requested_by_user_id_snapshot = COALESCE(run.requested_by_user_id_snapshot, requester.id),
      requested_by_name_snapshot = COALESCE(run.requested_by_name_snapshot, requester.name)
  FROM "user" AS requester
  WHERE run.workspace_id = OLD.workspace_id
    AND run.requested_by = OLD.user_id
    AND requester.id = OLD.user_id
    AND (run.requested_by_user_id_snapshot IS NULL OR run.requested_by_name_snapshot IS NULL);

  UPDATE workspace_automation_runs AS run
  SET requested_by_user_id_snapshot = COALESCE(run.requested_by_user_id_snapshot, requester.id),
      requested_by_name_snapshot = COALESCE(run.requested_by_name_snapshot, requester.name)
  FROM "user" AS requester
  WHERE run.workspace_id = OLD.workspace_id
    AND run.requested_by = OLD.user_id
    AND requester.id = OLD.user_id
    AND (run.requested_by_user_id_snapshot IS NULL OR run.requested_by_name_snapshot IS NULL);

  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

-- Capture attribution before ON DELETE SET NULL clears requested_by.
CREATE TRIGGER workspace_members_snapshot_run_requesters
BEFORE DELETE ON workspace_members
FOR EACH ROW
EXECUTE FUNCTION snapshot_workspace_member_run_requesters();

CREATE INDEX workspace_agent_runs_requester_snapshot_idx
  ON workspace_agent_runs(workspace_id, requested_by_user_id_snapshot, created_at DESC)
  WHERE requested_by_user_id_snapshot IS NOT NULL;

CREATE INDEX workspace_automation_runs_requester_snapshot_idx
  ON workspace_automation_runs(workspace_id, requested_by_user_id_snapshot, created_at DESC)
  WHERE requested_by_user_id_snapshot IS NOT NULL;
