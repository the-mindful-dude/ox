ALTER TABLE integration_credentials
  ADD COLUMN provider_revocation_status TEXT NOT NULL DEFAULT 'not_requested',
  ADD COLUMN provider_revocation_attempted_at TIMESTAMPTZ,
  ADD COLUMN provider_revocation_error_code TEXT,
  ADD COLUMN provider_revocation_lease_token UUID,
  ADD COLUMN provider_revocation_lease_expires_at TIMESTAMPTZ;

ALTER TABLE integration_credentials
  ADD CONSTRAINT integration_credentials_provider_revocation_status_check
  CHECK (provider_revocation_status IN ('not_requested','pending','succeeded','unsupported','failed'));

ALTER TABLE integration_credentials
  ADD CONSTRAINT integration_credentials_provider_revocation_lease_pair_check
  CHECK (
    (provider_revocation_lease_token IS NULL AND provider_revocation_lease_expires_at IS NULL)
    OR
    (provider_revocation_lease_token IS NOT NULL AND provider_revocation_lease_expires_at IS NOT NULL)
  );

ALTER TABLE integration_credentials
  ADD CONSTRAINT integration_credentials_provider_revocation_error_code_length_check
  CHECK (provider_revocation_error_code IS NULL OR length(provider_revocation_error_code) <= 96);

CREATE INDEX integration_credentials_provider_revocation_idx
  ON integration_credentials(provider_revocation_status, provider_revocation_lease_expires_at, id)
  WHERE revoked_at IS NOT NULL
    AND provider_revocation_status IN ('not_requested','pending','failed');
