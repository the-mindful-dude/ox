-- Keep the personal inbox bounded without deleting the append-only audit stream.
CREATE INDEX workspace_notifications_read_retention_idx
  ON workspace_notifications (read_at, id)
  WHERE read_at IS NOT NULL;
