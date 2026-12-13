CREATE TABLE automation_worker_alerts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  alert_key TEXT NOT NULL CHECK (length(alert_key) BETWEEN 1 AND 100),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  summary TEXT NOT NULL CHECK (length(summary) BETWEEN 1 AND 1000),
  severity TEXT NOT NULL CHECK (severity IN ('warning','critical')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','resolved')),
  observed_value BIGINT,
  threshold_value BIGINT,
  occurrence_count INTEGER NOT NULL DEFAULT 1 CHECK (occurrence_count >= 1),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  opened_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT automation_worker_alerts_workspace_key_unique UNIQUE (workspace_id, alert_key),
  CONSTRAINT automation_worker_alerts_state_consistency CHECK (
    (status = 'active' AND resolved_at IS NULL)
    OR (status = 'resolved' AND resolved_at IS NOT NULL)
  )
);

CREATE INDEX automation_worker_alerts_workspace_active_idx
  ON automation_worker_alerts (workspace_id, severity, last_seen_at DESC)
  WHERE status = 'active';

CREATE TABLE automation_worker_alert_sweep_state (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  last_workspace_id BIGINT NOT NULL DEFAULT 0,
  lease_token UUID,
  lease_expires_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT automation_worker_alert_sweep_lease_consistency CHECK (
    (lease_token IS NULL AND lease_expires_at IS NULL)
    OR (lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
  )
);
INSERT INTO automation_worker_alert_sweep_state (id, last_workspace_id)
VALUES (1, 0)
ON CONFLICT (id) DO NOTHING;
