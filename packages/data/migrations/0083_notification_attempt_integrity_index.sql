-- Support workspace-scoped reconciliation of active notification claims and started attempts.
CREATE INDEX workspace_notification_delivery_attempts_started_workspace_delivery_claim_idx
  ON workspace_notification_delivery_attempts (workspace_id, delivery_id, claim_token)
  WHERE status = 'started';
