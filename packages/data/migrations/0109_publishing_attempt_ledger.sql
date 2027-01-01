ALTER TABLE publishing_jobs
  ADD COLUMN total_attempt_count INTEGER NOT NULL DEFAULT 0;

UPDATE publishing_jobs
SET total_attempt_count = attempt_count
WHERE total_attempt_count = 0 AND attempt_count > 0;

CREATE TABLE publishing_job_attempts (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  publishing_job_id BIGINT NOT NULL,
  attempt_number INTEGER NOT NULL CHECK (attempt_number > 0),
  lease_token UUID NOT NULL UNIQUE,
  state TEXT NOT NULL CHECK (state IN (
    'started',
    'retry_scheduled',
    'failed',
    'uncertain',
    'succeeded',
    'reconciled_not_published',
    'reconciled_published'
  )),
  error_code TEXT,
  provider_post_id TEXT,
  canonical_url TEXT,
  actor_user_id TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  CONSTRAINT publishing_job_attempts_job_number_unique UNIQUE (publishing_job_id, attempt_number),
  CONSTRAINT publishing_job_attempts_job_workspace_fk
    FOREIGN KEY (workspace_id, publishing_job_id)
    REFERENCES publishing_jobs(workspace_id, id) ON DELETE CASCADE
);

CREATE INDEX publishing_job_attempts_workspace_job_idx
  ON publishing_job_attempts (workspace_id, publishing_job_id, attempt_number DESC);
