-- Persist one row for every worker claim so operators can reconstruct delivery
-- attempts and identify requests abandoned after a worker lease expires.
CREATE UNIQUE INDEX workspace_notification_deliveries_workspace_id_unique
  ON workspace_notification_deliveries (workspace_id, id);

CREATE TABLE workspace_notification_delivery_attempts (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL,
  delivery_id BIGINT NOT NULL,
  attempt_number INTEGER NOT NULL,
  claim_token UUID NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('started', 'succeeded', 'retrying', 'dead_lettered', 'abandoned')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  duration_ms INTEGER,
  status_code INTEGER,
  error_code TEXT,
  CONSTRAINT workspace_notification_delivery_attempt_number_unique
    UNIQUE (delivery_id, attempt_number),
  CONSTRAINT workspace_notification_delivery_attempt_claim_unique
    UNIQUE (delivery_id, claim_token),
  CONSTRAINT workspace_notification_delivery_attempt_delivery_workspace_fk
    FOREIGN KEY (workspace_id, delivery_id)
    REFERENCES workspace_notification_deliveries (workspace_id, id)
    ON DELETE CASCADE,
  CONSTRAINT workspace_notification_delivery_attempt_duration_check
    CHECK (duration_ms IS NULL OR duration_ms >= 0),
  CONSTRAINT workspace_notification_delivery_attempt_completion_check
    CHECK (
      (status = 'started' AND completed_at IS NULL AND duration_ms IS NULL)
      OR (status <> 'started' AND completed_at IS NOT NULL AND duration_ms IS NOT NULL)
    )
);

CREATE INDEX workspace_notification_delivery_attempts_workspace_delivery_idx
  ON workspace_notification_delivery_attempts (workspace_id, delivery_id, attempt_number DESC);
CREATE INDEX workspace_notification_delivery_attempts_started_idx
  ON workspace_notification_delivery_attempts (started_at, id)
  WHERE status = 'started';
