-- Support bounded, workspace-scoped reads of operator-authorized agent dispatch recovery history.
CREATE INDEX activity_events_agent_recovery_lookup_idx
  ON activity_events (workspace_id, entity_id, created_at DESC, id DESC)
  WHERE event_type = 'agent.run.dispatch_recovery_requested'
    AND entity_type = 'agent_run';
