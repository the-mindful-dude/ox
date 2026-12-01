-- Workspace notification inbox backed by the existing immutable activity stream.
CREATE TABLE IF NOT EXISTS workspace_notifications (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  activity_event_id BIGINT NOT NULL REFERENCES activity_events(id) ON DELETE CASCADE,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT workspace_notifications_user_event_unique UNIQUE (user_id, activity_event_id)
);
CREATE INDEX IF NOT EXISTS workspace_notifications_inbox_idx
  ON workspace_notifications(workspace_id, user_id, read_at, created_at DESC);

CREATE OR REPLACE FUNCTION notify_workspace_activity_event()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.event_type NOT IN (
    'content.approved', 'content.rejected', 'content.revision_requested',
    'content.scheduled', 'content.published', 'publishing.failed',
    'publishing.uncertain', 'publishing.reconciled_published',
    'publishing.reconciled_not_published', 'agent.run.succeeded', 'agent.run.failed',
    'agent.run.cancelled', 'research.run.succeeded', 'research.run.failed'
  ) THEN
    RETURN NEW;
  END IF;

  INSERT INTO workspace_notifications (workspace_id, user_id, activity_event_id)
  SELECT NEW.workspace_id, member.user_id, NEW.id
  FROM workspace_members AS member
  WHERE member.workspace_id = NEW.workspace_id
    AND (
      NEW.actor_user_id IS NULL
      OR member.user_id <> NEW.actor_user_id
      OR NEW.event_type LIKE 'agent.run.%'
      OR NEW.event_type LIKE 'research.run.%'
    )
  ON CONFLICT (user_id, activity_event_id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS activity_event_notification_trigger ON activity_events;
CREATE TRIGGER activity_event_notification_trigger
AFTER INSERT ON activity_events
FOR EACH ROW EXECUTE FUNCTION notify_workspace_activity_event();
