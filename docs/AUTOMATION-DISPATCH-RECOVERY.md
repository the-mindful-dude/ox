# Automation dispatch recovery

Workspace owners and admins can replay one dead-lettered dispatch or select a bounded batch of up to 25 from the Automations queue.

## Batch contract

- The API accepts only unique positive safe-integer dispatch IDs and rejects empty, duplicate, malformed or oversized selections before opening a transaction.
- Every selected row is locked in ascending ID order and scoped to the authenticated workspace.
- The operation is all-or-nothing: every row must still exist in the workspace and be `dead_lettered`. A stale selection or mixed-state batch returns a conflict and leaves every dispatch unchanged.
- Successful replay resets the dispatch retry budget and claim/error state, queues the selected records immediately, and writes one workspace activity event per dispatch in the same transaction. Each event records the prior status, prior attempt count and batch size.
- The batch size is capped at 25 to bound lock duration and activity writes. Replays remain queued while workspace execution is paused; the existing worker execution gate remains authoritative.

The API never accepts a workspace ID from the client. Authorization, tenant scoping, state validation and audit writes are server-side. The UI refreshes the queue only after the transaction succeeds and retains the selection on failure so the operator can inspect or clear it.

## Transaction-level verification

The PostgreSQL integration suite exercises the same operation used by the API route against a multi-connection database pool. It verifies:

- A successful batch resets every selected dispatch and writes exactly one actor-attributed audit event per dispatch, preserving each prior attempt count in event metadata.
- A mixed-state selection is rejected without changing any selected row or creating audit events.
- A dispatch ID belonging to another workspace is indistinguishable from a missing ID to the caller and is not mutated.
- Two concurrent attempts to replay the same batch serialize on the ordered row locks; only one transaction succeeds and only one audit set is committed.
- A database-triggered audit insert failure rolls back the queue updates and all audit writes together.

These tests prove transaction behavior against the CI PostgreSQL database. They do not replace the separately tracked Neon Preview verification with real workspace fixtures.


## Provider-side workflow verification

The dispatch queue can verify a linked workflow run against the Workflow SDK provider. The API resolves the run ID from the workspace-scoped dispatch-attempt and agent-run ledger; clients cannot submit arbitrary provider run IDs.

- `running`, `completed` and `failed` reflect provider-reported execution states.
- `expired` means the provider retained the run metadata but expired its run data; it is not evidence that execution failed.
- `not_found` means the provider no longer recognizes the run ID.
- `unavailable` means the provider lookup failed; it must not be interpreted as a failed workflow.
- `unknown` preserves forward compatibility with provider states not yet mapped by OX.

Verification is read-only and does not retry, cancel, resume, or mutate the workflow. It is available to workspace owners and admins through the dispatch queue.
