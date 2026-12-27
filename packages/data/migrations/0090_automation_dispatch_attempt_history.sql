-- Keep an immutable, workspace-scoped record for each automation dispatch claim.
CREATE UNIQUE INDEX workspace_automation_dispatches_workspace_id_unique
  ON workspace_automation_dispatches (workspace_id, id);

CREATE TABLE workspace_automation_dispatch_attempts (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL,
  dispatch_id BIGINT NOT NULL,
  attempt_number INTEGER NOT NULL,
  budget_attempt_number INTEGER NOT NULL,
  claim_token UUID NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('started', 'succeeded', 'retrying', 'dead_lettered', 'abandoned')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  duration_ms INTEGER,
  error_code TEXT,
  workflow_run_id TEXT,
  agent_run_id BIGINT,
  retry_available_at TIMESTAMPTZ,
  CONSTRAINT workspace_automation_dispatch_attempt_number_unique UNIQUE (dispatch_id, attempt_number),
  CONSTRAINT workspace_automation_dispatch_attempt_claim_unique UNIQUE (dispatch_id, claim_token),
  CONSTRAINT workspace_automation_dispatch_attempt_dispatch_workspace_fk
    FOREIGN KEY (workspace_id, dispatch_id)
    REFERENCES workspace_automation_dispatches (workspace_id, id)
    ON DELETE CASCADE,
  CONSTRAINT workspace_automation_dispatch_attempt_agent_run_workspace_fk
    FOREIGN KEY (workspace_id, agent_run_id)
    REFERENCES workspace_agent_runs (workspace_id, id),
  CONSTRAINT workspace_automation_dispatch_attempt_duration_check
    CHECK (duration_ms IS NULL OR duration_ms >= 0),
  CONSTRAINT workspace_automation_dispatch_attempt_completion_check
    CHECK (
      (status = 'started' AND completed_at IS NULL AND duration_ms IS NULL)
      OR (status <> 'started' AND completed_at IS NOT NULL AND duration_ms IS NOT NULL)
    ),
  CONSTRAINT workspace_automation_dispatch_attempt_retry_schedule_check
    CHECK (
      (status = 'retrying' AND retry_available_at IS NOT NULL)
      OR (status <> 'retrying' AND retry_available_at IS NULL)
    )
);

CREATE INDEX workspace_automation_dispatch_attempts_workspace_dispatch_idx
  ON workspace_automation_dispatch_attempts (workspace_id, dispatch_id, attempt_number DESC);
CREATE INDEX workspace_automation_dispatch_attempts_started_idx
  ON workspace_automation_dispatch_attempts (started_at, id)
  WHERE status = 'started';

CREATE INDEX workspace_automation_dispatch_attempts_agent_run_idx
  ON workspace_automation_dispatch_attempts (workspace_id, agent_run_id)
  WHERE agent_run_id IS NOT NULL;
