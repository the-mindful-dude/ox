-- Durable, workspace-scoped agent conversations and dispatch queue.
-- The legacy agent_* tables remain available for compatibility; new application
-- traffic uses the workspace_agent_* tables with explicit tenant ownership.

CREATE TABLE IF NOT EXISTS workspace_agent_conversations (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  created_by TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  title TEXT NOT NULL DEFAULT 'New conversation',
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'archived')),
  last_message_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS workspace_agent_conversations_recent_idx
  ON workspace_agent_conversations(workspace_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS workspace_agent_messages (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  conversation_id BIGINT NOT NULL REFERENCES workspace_agent_conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('system', 'user', 'assistant', 'tool')),
  content TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS workspace_agent_messages_timeline_idx
  ON workspace_agent_messages(workspace_id, conversation_id, id);

CREATE TABLE IF NOT EXISTS workspace_agent_runs (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  conversation_id BIGINT NOT NULL REFERENCES workspace_agent_conversations(id) ON DELETE CASCADE,
  requested_by TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'waiting_for_approval', 'succeeded', 'failed', 'cancelled')),
  input_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  result_summary TEXT,
  error_code TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 10),
  lease_owner TEXT,
  lease_expires_at TIMESTAMPTZ,
  cancel_requested_at TIMESTAMPTZ,
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS workspace_agent_runs_idempotency_unique
  ON workspace_agent_runs(workspace_id, conversation_id, idempotency_key);
CREATE INDEX IF NOT EXISTS workspace_agent_runs_queue_idx
  ON workspace_agent_runs(status, created_at)
  WHERE status IN ('queued', 'running');
CREATE INDEX IF NOT EXISTS workspace_agent_runs_conversation_idx
  ON workspace_agent_runs(workspace_id, conversation_id, created_at DESC);

CREATE TABLE IF NOT EXISTS workspace_agent_run_events (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  run_id BIGINT NOT NULL REFERENCES workspace_agent_runs(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL CHECK (sequence > 0),
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS workspace_agent_run_events_sequence_unique
  ON workspace_agent_run_events(run_id, sequence);
CREATE INDEX IF NOT EXISTS workspace_agent_run_events_timeline_idx
  ON workspace_agent_run_events(workspace_id, run_id, sequence);

CREATE TABLE IF NOT EXISTS workspace_agent_outbox (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  run_id BIGINT NOT NULL REFERENCES workspace_agent_runs(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL DEFAULT 'agent.run.requested',
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  available_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  claimed_at TIMESTAMPTZ,
  claim_token TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  completed_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS workspace_agent_outbox_run_event_unique
  ON workspace_agent_outbox(run_id, event_type);
CREATE INDEX IF NOT EXISTS workspace_agent_outbox_due_idx
  ON workspace_agent_outbox(available_at, id)
  WHERE completed_at IS NULL;
