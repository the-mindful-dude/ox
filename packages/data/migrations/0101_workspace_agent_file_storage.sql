-- Durable, workspace-scoped binary files for chat attachments.
-- PostgreSQL BYTEA is the initial storage adapter; the metadata contract is
-- intentionally independent of the eventual object-storage backend.
CREATE UNIQUE INDEX workspace_agent_messages_workspace_id_unique
  ON workspace_agent_messages (workspace_id, id);

CREATE TABLE workspace_agent_files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  uploaded_by TEXT NOT NULL,
  file_name TEXT NOT NULL,
  content_type TEXT NOT NULL,
  byte_size BIGINT NOT NULL,
  sha256 TEXT NOT NULL,
  content BYTEA NOT NULL,
  conversation_id BIGINT,
  message_id BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  attached_at TIMESTAMPTZ,
  CONSTRAINT workspace_agent_files_size_check
    CHECK (byte_size BETWEEN 1 AND 5242880),
  CONSTRAINT workspace_agent_files_content_size_check
    CHECK (octet_length(content) = byte_size),
  CONSTRAINT workspace_agent_files_message_link_check
    CHECK ((conversation_id IS NULL) = (message_id IS NULL)),
  CONSTRAINT workspace_agent_files_uploader_member_fk
    FOREIGN KEY (workspace_id, uploaded_by)
    REFERENCES workspace_members(workspace_id, user_id) ON DELETE CASCADE,
  CONSTRAINT workspace_agent_files_conversation_workspace_fk
    FOREIGN KEY (workspace_id, conversation_id)
    REFERENCES workspace_agent_conversations(workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT workspace_agent_files_message_workspace_fk
    FOREIGN KEY (workspace_id, message_id)
    REFERENCES workspace_agent_messages(workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT workspace_agent_files_workspace_id_unique
    UNIQUE (workspace_id, id)
);

CREATE INDEX workspace_agent_files_workspace_recent_idx
  ON workspace_agent_files (workspace_id, created_at DESC);
CREATE INDEX workspace_agent_files_unattached_idx
  ON workspace_agent_files (created_at, id)
  WHERE message_id IS NULL;
