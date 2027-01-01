-- Support stable workspace-scoped keyset pagination for chat history.
DROP INDEX IF EXISTS workspace_agent_conversations_recent_idx;
CREATE INDEX workspace_agent_conversations_recent_idx
  ON workspace_agent_conversations (workspace_id, updated_at DESC, id DESC);
