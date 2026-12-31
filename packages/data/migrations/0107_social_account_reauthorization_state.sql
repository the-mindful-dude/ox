ALTER TABLE social_accounts
  DROP CONSTRAINT IF EXISTS social_accounts_status_check;

ALTER TABLE social_accounts
  ADD CONSTRAINT social_accounts_status_check
  CHECK (status IN ('pending','connected','expired','revoked','mock','error','reauthorization_required'));
