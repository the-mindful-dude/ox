-- Extend tenant ownership to research evidence, agent conversation history,
-- and automation signal links.
CREATE UNIQUE INDEX research_runs_workspace_id_source_unique
  ON research_runs (workspace_id, id, source_id);

-- A research item must belong to the same workspace as its source. If it is
-- associated with a run, that run must be for that exact source as well.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM research_items item
    LEFT JOIN research_sources source
      ON source.workspace_id = item.workspace_id AND source.id = item.source_id
    WHERE source.id IS NULL
  ) THEN
    RAISE EXCEPTION '0070 blocked: research_items contains cross-workspace or missing sources';
  END IF;
  IF EXISTS (
    SELECT 1 FROM workspace_agent_messages child
    LEFT JOIN workspace_agent_conversations parent
      ON parent.workspace_id = child.workspace_id AND parent.id = child.conversation_id
    WHERE parent.id IS NULL
  ) THEN
    RAISE EXCEPTION '0070 blocked: workspace_agent_messages contains cross-workspace or missing conversations';
  END IF;
  IF EXISTS (
    SELECT 1 FROM workspace_agent_checkpoints child
    LEFT JOIN workspace_agent_runs parent
      ON parent.workspace_id = child.workspace_id AND parent.id = child.run_id
    WHERE parent.id IS NULL
  ) THEN
    RAISE EXCEPTION '0070 blocked: workspace_agent_checkpoints contains cross-workspace or missing runs';
  END IF;
END;
$$;

UPDATE research_items AS item SET run_id = NULL
WHERE run_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM research_runs run
  WHERE run.workspace_id = item.workspace_id
    AND run.id = item.run_id
    AND run.source_id = item.source_id
);

UPDATE workspace_automation_signals AS signal SET automation_id = NULL
WHERE automation_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM workspace_automations automation
  WHERE automation.workspace_id = signal.workspace_id AND automation.id = signal.automation_id
);
UPDATE workspace_automation_runs AS run SET signal_id = NULL
WHERE signal_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM workspace_automation_signals signal
  WHERE signal.workspace_id = run.workspace_id AND signal.id = run.signal_id
);

ALTER TABLE research_items
  ADD CONSTRAINT research_items_source_workspace_fk
    FOREIGN KEY (workspace_id, source_id)
    REFERENCES research_sources (workspace_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT research_items_run_source_workspace_fk
    FOREIGN KEY (workspace_id, run_id, source_id)
    REFERENCES research_runs (workspace_id, id, source_id)
    ON DELETE SET NULL (run_id);

ALTER TABLE workspace_agent_messages
  ADD CONSTRAINT workspace_agent_messages_conversation_workspace_fk
  FOREIGN KEY (workspace_id, conversation_id)
  REFERENCES workspace_agent_conversations (workspace_id, id) ON DELETE CASCADE;
ALTER TABLE workspace_agent_checkpoints
  ADD CONSTRAINT workspace_agent_checkpoints_run_workspace_fk
  FOREIGN KEY (workspace_id, run_id)
  REFERENCES workspace_agent_runs (workspace_id, id) ON DELETE CASCADE;
ALTER TABLE workspace_automation_signals
  ADD CONSTRAINT workspace_automation_signals_automation_workspace_fk
  FOREIGN KEY (workspace_id, automation_id)
  REFERENCES workspace_automations (workspace_id, id) ON DELETE SET NULL (automation_id);
ALTER TABLE workspace_automation_runs
  ADD CONSTRAINT workspace_automation_runs_signal_workspace_fk
  FOREIGN KEY (workspace_id, signal_id)
  REFERENCES workspace_automation_signals (workspace_id, id) ON DELETE SET NULL (signal_id);

CREATE INDEX research_items_source_workspace_fk_idx ON research_items (workspace_id, source_id);
CREATE INDEX research_items_run_source_workspace_fk_idx ON research_items (workspace_id, run_id, source_id) WHERE run_id IS NOT NULL;
CREATE INDEX workspace_agent_messages_conversation_workspace_fk_idx ON workspace_agent_messages (workspace_id, conversation_id);
CREATE INDEX workspace_agent_checkpoints_run_workspace_fk_idx ON workspace_agent_checkpoints (workspace_id, run_id);
CREATE INDEX workspace_automation_runs_signal_workspace_fk_idx ON workspace_automation_runs (workspace_id, signal_id) WHERE signal_id IS NOT NULL;
