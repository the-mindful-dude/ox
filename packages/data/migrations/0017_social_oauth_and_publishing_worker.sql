CREATE TABLE IF NOT EXISTS integration_oauth_states (
 id BIGSERIAL PRIMARY KEY, state_hash CHAR(64) NOT NULL UNIQUE,
 workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
 provider TEXT NOT NULL CHECK (provider IN ('x','linkedin')),
 redirect_uri TEXT NOT NULL, encrypted_code_verifier BYTEA NOT NULL, key_version TEXT NOT NULL,
 expires_at TIMESTAMPTZ NOT NULL, consumed_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), CHECK (length(state_hash)=64)
);
CREATE INDEX IF NOT EXISTS integration_oauth_states_expiry_idx ON integration_oauth_states(expires_at) WHERE consumed_at IS NULL;
WITH ranked AS (
 SELECT id,row_number() OVER(PARTITION BY workspace_id,social_account_id,provider ORDER BY updated_at DESC,id DESC) AS position
 FROM integration_credentials WHERE revoked_at IS NULL AND social_account_id IS NOT NULL
)
UPDATE integration_credentials c SET revoked_at=now(),updated_at=now()
FROM ranked r WHERE c.id=r.id AND r.position>1;
CREATE UNIQUE INDEX IF NOT EXISTS integration_credentials_active_account_unique
 ON integration_credentials(workspace_id,social_account_id,provider)
 WHERE revoked_at IS NULL AND social_account_id IS NOT NULL;
ALTER TABLE publishing_jobs
 ADD COLUMN IF NOT EXISTS available_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 ADD COLUMN IF NOT EXISTS lease_token TEXT,
 ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ,
 ADD COLUMN IF NOT EXISTS max_attempts INTEGER NOT NULL DEFAULT 5;
UPDATE publishing_jobs SET available_at=COALESCE(scheduled_at,created_at) WHERE available_at IS NULL OR available_at<created_at;
CREATE INDEX IF NOT EXISTS publishing_jobs_due_claim_idx ON publishing_jobs(status,available_at,id) WHERE status='queued';
CREATE INDEX IF NOT EXISTS publishing_jobs_expired_lease_idx ON publishing_jobs(lease_expires_at) WHERE status='publishing';
