CREATE INDEX workspace_notification_deliveries_workspace_fair_claim_idx
  ON workspace_notification_deliveries(workspace_id, available_at, id)
  WHERE status IN ('queued','retrying');

CREATE INDEX workspace_notification_deliveries_expired_claim_idx
  ON workspace_notification_deliveries(claimed_at, id)
  WHERE status = 'claimed';
