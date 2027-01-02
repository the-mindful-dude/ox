CREATE UNIQUE INDEX activity_events_publishing_reconciliation_idempotency_unique
  ON activity_events (workspace_id, entity_id, (metadata->>'idempotencyKey'))
  WHERE entity_type = 'publishing_job'
    AND event_type IN (
      'publishing.reconciled_published',
      'publishing.reconciled_not_published'
    )
    AND metadata ? 'idempotencyKey';
