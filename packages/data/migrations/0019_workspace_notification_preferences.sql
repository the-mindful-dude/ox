CREATE TABLE workspace_notification_preferences (
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  content BOOLEAN NOT NULL DEFAULT TRUE,
  publishing BOOLEAN NOT NULL DEFAULT TRUE,
  agent BOOLEAN NOT NULL DEFAULT TRUE,
  research BOOLEAN NOT NULL DEFAULT TRUE,
  system BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (workspace_id, user_id)
);

CREATE INDEX workspace_notification_preferences_user_idx
  ON workspace_notification_preferences (user_id, workspace_id);

-- The inbox fan-out trigger may continue to record every audit event. This
-- BEFORE INSERT guard prevents opted-out categories from entering user inboxes.
CREATE OR REPLACE FUNCTION enforce_workspace_notification_preferences()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  event_category TEXT;
  preference_enabled BOOLEAN;
BEGIN
  SELECT CASE
    WHEN event_type LIKE 'content.%' THEN 'content'
    WHEN event_type LIKE 'publishing.%' THEN 'publishing'
    WHEN event_type LIKE 'agent.run.%' THEN 'agent'
    WHEN event_type LIKE 'research.%' THEN 'research'
    ELSE 'system'
  END
  INTO event_category
  FROM activity_events
  WHERE id = NEW.activity_event_id
    AND workspace_id = NEW.workspace_id;

  IF event_category IS NULL THEN
    RETURN NEW;
  END IF;

  EXECUTE format(
    'SELECT %I FROM workspace_notification_preferences WHERE workspace_id = $1 AND user_id = $2',
    event_category
  )
  INTO preference_enabled
  USING NEW.workspace_id, NEW.user_id;

  IF preference_enabled IS FALSE THEN
    RETURN NULL;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS workspace_notification_preferences_guard ON workspace_notifications;
CREATE TRIGGER workspace_notification_preferences_guard
  BEFORE INSERT ON workspace_notifications
  FOR EACH ROW
  EXECUTE FUNCTION enforce_workspace_notification_preferences();
