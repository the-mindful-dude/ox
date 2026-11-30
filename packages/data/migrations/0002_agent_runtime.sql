-- OX durable agent runtime schema.
-- Tenant-facing conversations must carry a principal and workspace context.
-- Legacy owner-only threads may keep workspace_id NULL during migration.

CREATE TABLE IF NOT EXISTS agent_conversations (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT REFERENCES workspaces(id) ON DELETE CASCADE,
  principal_kind TEXT,
  principal_key TEXT,
  surface TEXT NOT NULL DEFAULT 'owner' CHECK (surface IN ('owner','staff','external')),
  title TEXT,
  status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle','processing','error')),
  is_main_thread BOOLEAN NOT NULL DEFAULT false,
  error_message TEXT,
  context_snapshot TEXT,
  snapshot_compaction_id BIGINT NOT NULL DEFAULT 0,
  handoff_status TEXT NOT NULL DEFAULT 'ai' CHECK (handoff_status IN ('ai','human','closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE agent_conversations ADD COLUMN IF NOT EXISTS workspace_id BIGINT REFERENCES workspaces(id) ON DELETE CASCADE;
ALTER TABLE agent_conversations ADD COLUMN IF NOT EXISTS principal_kind TEXT;
ALTER TABLE agent_conversations ADD COLUMN IF NOT EXISTS principal_key TEXT;
ALTER TABLE agent_conversations ADD COLUMN IF NOT EXISTS surface TEXT NOT NULL DEFAULT 'owner';
ALTER TABLE agent_conversations ADD COLUMN IF NOT EXISTS handoff_status TEXT NOT NULL DEFAULT 'ai';
CREATE INDEX IF NOT EXISTS idx_agent_conversations_principal ON agent_conversations(principal_kind, principal_key, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_conversations_workspace ON agent_conversations(workspace_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS agent_messages (
  id BIGSERIAL PRIMARY KEY,
  conversation_id BIGINT NOT NULL REFERENCES agent_conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  text TEXT,
  thinking TEXT,
  tool_calls JSONB,
  tool_results JSONB,
  history_items JSONB,
  image_urls JSONB,
  metadata JSONB,
  has_compaction BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_agent_messages_conversation ON agent_messages(conversation_id, id);

CREATE TABLE IF NOT EXISTS agent_message_queue (
  id BIGSERIAL PRIMARY KEY,
  conversation_id BIGINT NOT NULL REFERENCES agent_conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'user',
  text TEXT NOT NULL,
  history_items JSONB,
  image_urls JSONB,
  metadata JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_agent_message_queue_conversation ON agent_message_queue(conversation_id, id);

CREATE TABLE IF NOT EXISTS agent_memories (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT REFERENCES workspaces(id) ON DELETE CASCADE,
  principal_kind TEXT,
  principal_key TEXT,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  parent_memory_id BIGINT REFERENCES agent_memories(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE agent_memories ADD COLUMN IF NOT EXISTS workspace_id BIGINT REFERENCES workspaces(id) ON DELETE CASCADE;\nALTER TABLE agent_memories ADD COLUMN IF NOT EXISTS principal_kind TEXT;\nALTER TABLE agent_memories ADD COLUMN IF NOT EXISTS principal_key TEXT;\nCREATE INDEX IF NOT EXISTS idx_agent_memories_workspace ON agent_memories(workspace_id, principal_kind, principal_key);
CREATE INDEX IF NOT EXISTS idx_agent_memories_parent ON agent_memories(parent_memory_id);

CREATE TABLE IF NOT EXISTS conversation_memory_reads (
  conversation_id BIGINT NOT NULL REFERENCES agent_conversations(id) ON DELETE CASCADE,
  memory_id BIGINT NOT NULL REFERENCES agent_memories(id) ON DELETE CASCADE,
  read_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (conversation_id, memory_id)
);

CREATE TABLE IF NOT EXISTS standing_instructions (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT REFERENCES workspaces(id) ON DELETE CASCADE,
  principal_kind TEXT,
  principal_key TEXT,
  conversation_id BIGINT REFERENCES agent_conversations(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE standing_instructions ADD COLUMN IF NOT EXISTS workspace_id BIGINT REFERENCES workspaces(id) ON DELETE CASCADE;\nALTER TABLE standing_instructions ADD COLUMN IF NOT EXISTS principal_kind TEXT;\nALTER TABLE standing_instructions ADD COLUMN IF NOT EXISTS principal_key TEXT;\nCREATE INDEX IF NOT EXISTS idx_standing_instructions_workspace ON standing_instructions(workspace_id, principal_kind, principal_key);

CREATE TABLE IF NOT EXISTS agent_pending_approvals (
  id BIGSERIAL PRIMARY KEY,
  conversation_id BIGINT NOT NULL REFERENCES agent_conversations(id) ON DELETE CASCADE,
  parent_message_id BIGINT NOT NULL,
  call_id TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  tool_args JSONB,
  status TEXT NOT NULL DEFAULT 'pending',
  source TEXT DEFAULT 'agent',
  telegram_chat_id TEXT,
  telegram_message_id TEXT,
  result TEXT,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_agent_pending_approvals_parent ON agent_pending_approvals(parent_message_id, status);
CREATE INDEX IF NOT EXISTS idx_agent_pending_approvals_conversation ON agent_pending_approvals(conversation_id, status);

CREATE TABLE IF NOT EXISTS agent_recurring_jobs (
  id BIGSERIAL PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  workspace_id BIGINT REFERENCES workspaces(id) ON DELETE CASCADE,
  principal_kind TEXT NOT NULL,
  principal_key TEXT NOT NULL,
  conversation_id BIGINT REFERENCES agent_conversations(id) ON DELETE CASCADE,
  message TEXT NOT NULL,
  cron TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  description TEXT,
  thread_key TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE agent_recurring_jobs ADD COLUMN IF NOT EXISTS workspace_id BIGINT REFERENCES workspaces(id) ON DELETE CASCADE;\nALTER TABLE agent_recurring_jobs ADD COLUMN IF NOT EXISTS principal_kind TEXT;\nALTER TABLE agent_recurring_jobs ADD COLUMN IF NOT EXISTS principal_key TEXT;\nCREATE INDEX IF NOT EXISTS idx_agent_recurring_jobs_principal ON agent_recurring_jobs(principal_kind, principal_key, is_active);

CREATE TABLE IF NOT EXISTS agent_scheduled_followups (
  id BIGSERIAL PRIMARY KEY,
  conversation_id BIGINT NOT NULL REFERENCES agent_conversations(id) ON DELETE CASCADE,
  message TEXT NOT NULL,
  run_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  fired_at TIMESTAMPTZ,
  queue_handle_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_agent_scheduled_followups_due ON agent_scheduled_followups(status, run_at);
