-- Workspace notification recipients must remain members of the workspace
-- whose activity generated the notification. Remove stale inbox rows for users
-- who have already left; these are personal delivery records, not audit events.
DELETE FROM workspace_notifications AS notification
WHERE NOT EXISTS (
  SELECT 1 FROM workspace_members AS member
  WHERE member.workspace_id = notification.workspace_id
    AND member.user_id = notification.user_id
);

DELETE FROM workspace_notification_preferences AS preference
WHERE NOT EXISTS (
  SELECT 1 FROM workspace_members AS member
  WHERE member.workspace_id = preference.workspace_id
    AND member.user_id = preference.user_id
);

-- Also prevent a notification from linking an event owned by another workspace.
DELETE FROM workspace_notifications AS notification
WHERE NOT EXISTS (
  SELECT 1 FROM activity_events AS event
  WHERE event.workspace_id = notification.workspace_id
    AND event.id = notification.activity_event_id
);

CREATE UNIQUE INDEX activity_events_workspace_id_unique
  ON activity_events (workspace_id, id);

ALTER TABLE workspace_notifications
  ADD CONSTRAINT workspace_notifications_recipient_member_fk NOT VALID;
  FOREIGN KEY (workspace_id, user_id)
  REFERENCES workspace_members (workspace_id, user_id)
  ON DELETE CASCADE;

ALTER TABLE workspace_notifications
  ADD CONSTRAINT workspace_notifications_activity_workspace_fk NOT VALID;
  FOREIGN KEY (workspace_id, activity_event_id)
  REFERENCES activity_events (workspace_id, id)
  ON DELETE CASCADE;

ALTER TABLE workspace_notification_preferences
  ADD CONSTRAINT workspace_notification_preferences_member_fk NOT VALID;
  FOREIGN KEY (workspace_id, user_id)
  REFERENCES workspace_members (workspace_id, user_id)
  ON DELETE CASCADE;

CREATE INDEX workspace_notifications_recipient_member_idx
  ON workspace_notifications (workspace_id, user_id);

