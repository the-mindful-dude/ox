CREATE INDEX activity_events_publishing_reconciliation_lookup_idx
  ON activity_events (workspace_id, entity_id, created_at DESC, id DESC)
  WHERE entity_type = 'publishing_job'
    AND event_type IN (
      'publishing.reconciled_published',
      'publishing.reconciled_not_published'
    );
