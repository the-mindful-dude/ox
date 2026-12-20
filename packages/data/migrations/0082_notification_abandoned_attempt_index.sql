-- Keep recent abandoned-attempt health checks bounded by workspace and completion time.
CREATE INDEX workspace_notification_delivery_attempts_abandoned_workspace_completed_idx
  ON workspace_notification_delivery_attempts (workspace_id, completed_at DESC)
  WHERE status = 'abandoned';
