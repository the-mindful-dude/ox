-- Persist bounded workspace operating instructions and a restrictive autonomy mode.
-- Prepare preserves current draft/brief behavior; observe is read-only.
ALTER TABLE workspace_agent_preferences
  ADD COLUMN IF NOT EXISTS operating_instructions TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS autonomy_mode TEXT NOT NULL DEFAULT 'prepare';

ALTER TABLE workspace_agent_preferences
  DROP CONSTRAINT IF EXISTS workspace_agent_preferences_operating_instructions_length_check,
  ADD CONSTRAINT workspace_agent_preferences_operating_instructions_length_check
    CHECK (char_length(operating_instructions) <= 4000),
  DROP CONSTRAINT IF EXISTS workspace_agent_preferences_autonomy_mode_check,
  ADD CONSTRAINT workspace_agent_preferences_autonomy_mode_check
    CHECK (autonomy_mode IN ('observe', 'prepare'));
