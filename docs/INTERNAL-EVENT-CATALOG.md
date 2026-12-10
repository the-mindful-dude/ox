# Internal event producer catalog

This catalog describes the first server-originated event producers connected to OX automations.

## Delivery contract

1. Domain code performs its normal mutation inside a database transaction.
2. The same transaction records a normalized internal signal through `recordTrustedInternalEvent`.
3. Intake validates the producer/event pair against the runtime allowlist, bounds the payload, and deduplicates by workspace, producer and deduplication key.
4. Active internal-event subscriptions in the same workspace are resolved by exact event-type match.
5. Each match creates a dispatch row pinned to the automation version snapshot captured for that definition.
6. The scheduled worker claims dispatches with `FOR UPDATE SKIP LOCKED`, creates or reuses the idempotent agent run, and starts the durable workflow.

The event payload is domain data, not an instruction source. It cannot select a workspace, grant a role, bypass an approval or expand an automation's tool permissions.

## Integration verification

PostgreSQL integration tests exercise the trusted intake function through concurrent duplicate deliveries and out-of-order producer timestamps. They assert one signal and one version-pinned dispatch per idempotency key, stable signal/correlation identity on replay, workspace-scoped subscription resolution, and preservation of producer `occurred_at` independently from database-assigned `received_at`. These tests verify the transactional intake boundary; they do not claim the daily worker has been deployed or that internal-event dispatch is near-real-time.

## Connected event types

| Producer | Event type | Emitted from |
|---|---|---|
| `content.lifecycle` | `content.created` | Draft creation transaction |
| `content.lifecycle` | `content.revised` | Draft revision transaction |
| `content.lifecycle` | `content.approved` | Revision-bound approval transaction |
| `content.lifecycle` | `content.rejected` | Review rejection transaction |
| `content.lifecycle` | `content.revision_requested` | Reviewer revision-request transaction |
| `content.lifecycle` | `content.scheduled` | Approved content scheduling transaction |
| `content.lifecycle` | `content.unscheduled` | Queued content cancellation transaction |
| `research.lifecycle` | `research.ingested` | Successful research ingestion persistence transaction |
| `research.lifecycle` | `research.failed` | Research run failure transition transaction |
| `agent.lifecycle` | `agent.run.succeeded` | Agent provider success transaction |
| `agent.lifecycle` | `agent.run.failed` | Agent provider/workflow failure transaction |
| `agent.lifecycle` | `agent.run.cancelled` | Agent cancellation transaction |
| `publishing.lifecycle` | `publishing.succeeded` | Provider-confirmed publishing persistence transaction |
| `publishing.lifecycle` | `publishing.retry_scheduled` | Retry state transition transaction |
| `publishing.lifecycle` | `publishing.failed` | Terminal publishing failure transaction |
| `publishing.lifecycle` | `publishing.uncertain` | Ambiguous provider outcome transaction |

The producer/event pair is enforced by `packages/agent-runtime/src/internal-event-producers.ts`. Adding a new event requires an explicit mapping and focused test.

## Recursion and causation

Agent lifecycle events inherit the parent automation signal ID as their causation ID and increment its depth. When the next event would reach the configured maximum depth, the producer suppresses that follow-up event. Manual agent runs begin a new chain. This prevents event-driven automations from repeatedly triggering one another without a bounded causal chain.

## Operational limits

- Manual automation runs are available independently of the internal-event worker.
- Internal-event dispatch currently drains on the configured daily Vercel Cron schedule. It is durable, but not near-real-time.
- Queue inspection is workspace-scoped. Only owners and admins can replay dead-lettered dispatches or cancel eligible queued dispatches; both actions are audited.
- Observe mode has no tools. Prepare mode is limited to existing internal research/content tools. External publishing and approval actions are not granted by this pipeline.
- Schedule, webhook, external integration-event and monitor-condition adapters are not connected by this catalog.
