ALTER TABLE integration_credentials
  ADD COLUMN refresh_lease_token UUID,
  ADD COLUMN refresh_lease_expires_at TIMESTAMPTZ,
  ADD COLUMN refresh_attempted_at TIMESTAMPTZ,
  ADD COLUMN refresh_error_code TEXT;

ALTER TABLE integration_credentials
  ADD CONSTRAINT integration_credentials_refresh_lease_pair_check
  CHECK (
    (refresh_lease_token IS NULL AND refresh_lease_expires_at IS NULL)
    OR
    (refresh_lease_token IS NOT NULL AND refresh_lease_expires_at IS NOT NULL)
  );

ALTER TABLE integration_credentials
  ADD CONSTRAINT integration_credentials_refresh_error_code_length_check
  CHECK (refresh_error_code IS NULL OR length(refresh_error_code) <= 96);

CREATE INDEX integration_credentials_refresh_lease_expiry_idx
  ON integration_credentials(refresh_lease_expires_at, id)
  WHERE refresh_lease_token IS NOT NULL;
