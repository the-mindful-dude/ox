-- Accelerate workspace-scoped dispatch replay lineage lookups in the queue read model.
CREATE INDEX IF NOT EXISTS activity_events_dispatch_replay_lookup_idx
  ON activity_events (workspace_id, entity_id, created_at DESC, id DESC)
  WHERE event_type = 'automation.dispatch.replayed'
    AND entity_type = 'automation_dispatch';
