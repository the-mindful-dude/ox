-- Keep the lifetime attempt sequence distinct from the per-replay retry budget.
-- attempt_number is monotonic for one delivery; budget_attempt_number resets when
-- an operator explicitly replays a dead-lettered delivery.
ALTER TABLE workspace_notification_delivery_attempts
  ADD COLUMN budget_attempt_number INTEGER NOT NULL DEFAULT 1;
ALTER TABLE workspace_notification_delivery_attempts
  ALTER COLUMN budget_attempt_number DROP DEFAULT;
