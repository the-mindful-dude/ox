-- Track when an automation most recently entered the active state independently of definition edits.
ALTER TABLE workspace_automations
  ADD COLUMN activated_at TIMESTAMPTZ;

-- Existing active monitors use their creation time as the conservative activation
-- reference; never-checked monitors must not receive a fresh grace period merely
-- because an unrelated definition edit changed updated_at.
UPDATE workspace_automations
SET activated_at = created_at
WHERE status = 'active';

CREATE INDEX workspace_automations_active_monitor_freshness_idx
  ON workspace_automations (workspace_id, activated_at)
  WHERE status = 'active' AND trigger_type = 'monitor_condition';
