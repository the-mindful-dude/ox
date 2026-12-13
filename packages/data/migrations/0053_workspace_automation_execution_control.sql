ALTER TABLE workspaces
  ADD COLUMN automation_execution_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN automation_execution_updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN automation_execution_updated_by TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  ADD COLUMN automation_execution_reason TEXT;

ALTER TABLE workspaces
  ADD CONSTRAINT workspaces_automation_execution_reason_length
  CHECK (automation_execution_reason IS NULL OR length(automation_execution_reason) <= 300);
