-- Keep audit history intelligible after a workspace member leaves.
-- Historical actor IDs already nulled by earlier migrations cannot be recovered;
-- backfill only events whose live actor reference is still present.
ALTER TABLE activity_events
  ADD COLUMN actor_name_snapshot TEXT;

UPDATE activity_events AS event
SET actor_name_snapshot = actor.name
FROM "user" AS actor
WHERE event.actor_user_id = actor.id
  AND event.actor_name_snapshot IS NULL;

CREATE OR REPLACE FUNCTION snapshot_activity_event_actor_name()
RETURNS trigger AS $$
BEGIN
  IF NEW.actor_user_id IS NOT NULL AND NEW.actor_name_snapshot IS NULL THEN
    SELECT name
      INTO NEW.actor_name_snapshot
      FROM "user"
      WHERE id = NEW.actor_user_id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER activity_events_actor_name_snapshot_insert
BEFORE INSERT ON activity_events
FOR EACH ROW
EXECUTE FUNCTION snapshot_activity_event_actor_name();

CREATE OR REPLACE FUNCTION snapshot_workspace_member_activity_actor()
RETURNS trigger AS $$
BEGIN
  UPDATE activity_events AS event
  SET actor_name_snapshot = COALESCE(event.actor_name_snapshot, actor.name)
  FROM "user" AS actor
  WHERE event.workspace_id = OLD.workspace_id
    AND event.actor_user_id = OLD.user_id
    AND actor.id = OLD.user_id
    AND event.actor_name_snapshot IS NULL;

  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

-- Run before the composite membership FK's ON DELETE SET NULL action.
CREATE TRIGGER workspace_members_snapshot_activity_actor
BEFORE DELETE ON workspace_members
FOR EACH ROW
EXECUTE FUNCTION snapshot_workspace_member_activity_actor();
