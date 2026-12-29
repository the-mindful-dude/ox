-- Make first-conversation creation safe to retry after an ambiguous client/network outcome.
ALTER TABLE workspace_agent_conversations
  ADD COLUMN creation_idempotency_key TEXT;

CREATE UNIQUE INDEX workspace_agent_conversations_creation_key_unique
  ON workspace_agent_conversations (workspace_id, created_by, creation_idempotency_key)
  WHERE creation_idempotency_key IS NOT NULL;
