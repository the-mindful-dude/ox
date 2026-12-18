-- Notification preferences are durable user choices, not membership-owned
-- records. Removing and later re-adding a workspace member must not reset their
-- opt-outs. Application write paths authorize preference changes against current
-- membership; the database still scopes the preference key by workspace/user.
ALTER TABLE workspace_notification_preferences
  DROP CONSTRAINT IF EXISTS workspace_notification_preferences_member_fk;

