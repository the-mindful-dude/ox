CREATE TABLE workspace_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  email text NOT NULL CHECK (
    email = lower(btrim(email))
    AND length(email) BETWEEN 3 AND 254
    AND email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
  ),
  role text NOT NULL CHECK (role IN ('admin','editor','reviewer','member')),
  token_hash text NOT NULL CHECK (length(token_hash) = 64 AND token_hash ~ '^[a-f0-9]{64}
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','revoked','expired')),
  invited_by text REFERENCES "user"(id) ON DELETE SET NULL,
  accepted_by text REFERENCES "user"(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'accepted') = (accepted_at IS NOT NULL)),
  CHECK ((status = 'revoked') = (revoked_at IS NOT NULL))
);

CREATE UNIQUE INDEX workspace_invitations_token_hash_unique
  ON workspace_invitations(token_hash);
CREATE UNIQUE INDEX workspace_invitations_pending_email_unique
  ON workspace_invitations(workspace_id, email)
  WHERE status = 'pending';
CREATE INDEX workspace_invitations_workspace_status_idx
  ON workspace_invitations(workspace_id, status, created_at DESC);
CREATE INDEX workspace_invitations_expiry_idx
  ON workspace_invitations(expires_at, id)
  WHERE status = 'pending';

CREATE INDEX workspace_members_workspace_role_idx
  ON workspace_members(workspace_id, role, joined_at);
),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','revoked','expired')),
  invited_by text REFERENCES "user"(id) ON DELETE SET NULL,
  accepted_by text REFERENCES "user"(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'accepted') = (accepted_at IS NOT NULL)),
  CHECK ((status = 'revoked') = (revoked_at IS NOT NULL))
);

CREATE UNIQUE INDEX workspace_invitations_pending_email_unique
  ON workspace_invitations(workspace_id, email)
  WHERE status = 'pending';
CREATE INDEX workspace_invitations_workspace_status_idx
  ON workspace_invitations(workspace_id, status, created_at DESC);
CREATE INDEX workspace_invitations_expiry_idx
  ON workspace_invitations(expires_at, id)
  WHERE status = 'pending';

CREATE INDEX workspace_members_workspace_role_idx
  ON workspace_members(workspace_id, role, joined_at);
