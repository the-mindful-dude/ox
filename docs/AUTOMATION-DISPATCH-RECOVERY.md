# Automation dispatch recovery

Workspace owners and admins can replay one dead-lettered dispatch or select a bounded batch of up to 25 from the Automations queue.

## Batch contract

Dispatch batches may contain work from several workspaces. After selecting and row-locking candidate dispatches, the claimant acquires all distinct workspace execution-control advisory locks in ascending workspace ID order before checking pause state or mutating attempts. This global lock order prevents overlapping multi-workspace batches from acquiring the same workspace locks in opposite orders. Keep this order deterministic if batch selection or fairness rotation changes.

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


## Automatic workflow lifecycle reconciliation

The automation worker and agent-dispatch cron include a bounded provider reconciliation stage. It inspects up to 25 linked agent runs per invocation, including ordinary agent runs without an automation record when their local status is still queued or running, a workflow run ID is persisted, and the local record has been unchanged for at least 30 seconds.

- Provider failed transitions an active local agent run to failed with the bounded error code `workflow_provider_failed` only after the current execution lease is absent or expired; OX does not invent an underlying provider exception.
- Provider completed is not sufficient by itself. OX also requires the workflow return value to contain `processed: true` and a terminal agent result (`succeeded`, `failed`, or `cancelled`). This prevents a completed orchestration that returned early from being mistaken for a completed agent execution.
- All authorized terminal transitions clear the local execution lease, append a run timeline event, write workspace activity, close the pending agent outbox item, and emit the existing trusted agent lifecycle event in the same transaction. The recorded `providerStatus` remains the provider's observed state (for example, `completed`); the agent's terminal outcome is stored separately as `agentStatus`.
- The update is fenced by workspace, agent-run ID and exact workflow run ID under the run advisory lock. It also rechecks the lease-expiry boundary in the terminal UPDATE using the database clock: an older provider Workflow cannot clear a replacement execution's still-active lease. A terminal observation is retained as inspection evidence and settlement waits until the current lease expires.
- running, not_found, expired, unavailable and unknown provider states do not mutate the agent run. In particular, missing/expired metadata and provider outages are not treated as execution failures.
- Provider lookups happen before database locks; at most five requests run concurrently, with no more than 25 candidates inspected per worker invocation. Records updated within the previous 30 seconds are skipped to avoid racing a newly-started workflow handoff.
- Each active run persists `workflow_status_checked_at`. The reconciliation query prioritizes never-inspected runs and then the oldest inspection timestamp, with a 60-second minimum recheck interval. This prevents a permanently-running or unavailable first page from starving the rest of the backlog without rewriting the run's `updated_at` timestamp. A partial index supports this queue order.

The stage runs before candidate selection in the agent-dispatch cron and in the automation-dispatch worker pipeline. The agent dispatcher excludes runs that already have a persisted Workflow ID, preventing it from starting an unrelated replacement. New agent Workflow starts use a deterministic 30-day provider hook token; after an ambiguous start outcome, a retry adopts the existing provider run ID rather than creating another Workflow. The built-in Vercel Hobby cron remains daily; higher-frequency automatic reconciliation requires an external scheduler to call the existing authenticated worker POST endpoint, as documented in the worker route. The manual queue verification action remains available for an operator to inspect a specific workflow without changing its state.


## Dispatch-to-agent Workflow link recovery

The automation worker runs a bounded dispatch Workflow-link reconciliation stage after dispatch processing. It repairs a missing `workspace_automation_dispatch_attempts.workflow_run_id` only when all of the following are true:

- The attempt is settled as `succeeded`, or is an expired-lease abandonment with error code `dispatch_claim_lease_expired`.
- The linked agent run's immutable `workflow_run_linked_at` falls between the attempt's `started_at` and `completed_at`, proving that the Workflow ID was persisted during that attempt.
- The dispatch is queued, currently claimed by a replacement worker, or already dispatched.
- The attempt is linked to the same workspace-scoped agent run as the durable automation run.
- The agent run has a non-empty Workflow ID while the attempt does not.

Each repair locks and revalidates the dispatch, attempt and agent run in one transaction, updates only the missing attempt field, and appends an immutable activity event. Ordinary retry history and pause/stale abandonments are not backfilled. An older expired-lease attempt is repaired only when its immutable link timestamp proves the provider ID was persisted during that exact attempt. A conflicting non-empty Workflow ID is never overwritten. The stage processes at most 50 records per worker invocation; repeated invocations converge safely.


Migration 0096 adds `workflow_run_linked_at`, written on the first Workflow ID persistence. A database trigger prevents later Workflow ID replacement and timestamp mutation. Existing pre-migration runs with a Workflow ID but no first-write timestamp are intentionally excluded from automatic attempt backfill because their exact handoff attempt cannot be proven from mutable activity timestamps.


## Legacy Workflow-link review

Dispatch attempts created before migration 0096 can have an agent-run Workflow ID without an attempt-level ID or immutable first-link timestamp. Those records are not eligible for automatic timestamp-window repair.

Owners and admins can reconcile an eligible historical attempt only when its linked agent run already contains the exact Workflow ID. OX independently checks that ID with the Workflow provider before opening a transaction, then revalidates the workspace, dispatch, attempt, agent-run link and legacy timestamp state under row locks. The operation updates only the missing attempt-level link and writes an actor-attributed activity event. It does not alter the agent-run ID, infer a timestamp, change dispatch status, or replay execution. Provider missing/expired/unavailable/unknown states are non-mutating outcomes. Repeated submissions are idempotent.


### Historical evidence review

The queue keeps the five most recent attempts for ordinary history and additionally retains up to three eligible legacy Workflow-link candidates per dispatch, even when those attempts are older than the ordinary history window. Each candidate includes the linked agent run's persisted status and created/started/finished timestamps as investigation context. These timestamps are not evidence of the original Workflow-link time and are explicitly labelled as context only in the operator interface. The candidate list remains workspace-scoped and bounded.


Legacy reconciliation also checks the attempt ledger for an existing owner of the provider run ID before linking. The agent-run row lock serializes competing repairs that reference the same agent run, and the transaction rejects a second attempt-level association instead of allowing duplicate dispatch lineage. PostgreSQL integration coverage exercises two different dispatches competing for the same legacy run.


### Workflow run ownership integrity

Dispatch-attempt Workflow IDs now have a database-enforced global uniqueness constraint, matching the existing unique ownership rule on agent runs. This closes the race where two different dispatch-attempt rows could pass an application-level existence check concurrently and both claim the same provider run. The migration fails closed if historical duplicate attempt-level IDs already exist; those records require explicit reconciliation before the constraint can be installed. The operator reconciliation service continues to return a conflict for a known owner, while the database remains the final authority for concurrent writers.

Legacy recovery eligibility in the queue read model is also restricted to dispatches in `queued`, `claimed` or `dispatched` states, matching the mutation service. Terminal/dead-lettered/cancelled dispatches retain their history but no longer advertise a recovery action that the server would reject.

### Dispatch-to-agent lineage investigation

The dispatch queue exposes a read-only, workspace-scoped lineage panel for each dispatch. Its bounded timeline correlates dispatch creation and terminal timestamps, attempt start/completion records, agent-run lifecycle timestamps, sequenced agent-run events, persisted provider-status observations, and actor-attributed dispatch activity events.

Each timeline entry carries an evidence-authority class. Attempt ledger entries describe local dispatch-attempt facts; activity events retain their actor attribution; sequenced agent events expose event type and sequence but intentionally omit arbitrary payloads; the first-persisted Workflow link timestamp is distinguished from mutable agent lifecycle timestamps; and provider status is labelled as a historical observation at its persisted check time, not a live lookup.

The read model compares attempt-level and agent-run Workflow IDs without choosing a winner. It reports conflicting identifiers, missing agent-run references, and a Workflow ID present on only one side as explicit lineage signals. These signals have no inferred event timestamp: they are current consistency findings, not claims about when a mismatch began.

Timeline pages are capped at 50 entries and use a stable timestamp/source/id cursor. Each source query is workspace-scoped and bounded. Attempt-to-agent conflict inspection is capped at 500 attempts and reports when that scan is truncated. The API does not expose agent event payloads, perform provider calls, mutate dispatch state, reconcile links, or authorize replay.


### Integration-test isolation

Queue snapshot integration fixtures that must retain queued/claimed rows during concurrent worker tests should disable automation execution before inserting dispatches. Do not hold dispatch rows with `FOR UPDATE` across the snapshot: concurrent attempt inserts can require foreign-key `KEY SHARE` locks and produce PostgreSQL deadlocks. The read model still reports raw backlog counts while marking eligible queued/claimed rows as held by the workspace pause.


### Workflow handoff pause boundary

The worker checks workspace execution control both when it creates or loads the idempotent agent run and again immediately before starting/recovering its external Workflow. The second check is the handoff linearization point: if a pause commits first, the dispatch claim is released, its attempt is retained as abandoned with the pause reason, and the retry-budget slot is refunded. The linked agent run is retained so resume can recover the same logical execution. A pause committed after this check applies to subsequent work; it does not retroactively cancel an external handoff already authorized at that boundary.


### Workflow handoff claim fencing

The pre-handoff gate must re-read the dispatch under row lock and compare the current claim token with the worker's token before checking workspace pause state. A worker whose claim has been replaced must not start/recover the Workflow, release the newer claim, decrement its retry budget or mutate the newer attempt. The original attempt/agent-run linkage remains available for the current claimant's idempotent recovery path.


### Atomic dispatch-attempt to agent-run linkage

New dispatch processing now writes the attempt's agent-run foreign key inside the same PostgreSQL transaction that creates or loads the idempotent automation/agent run. The attempt row is locked, must still be in the started state for the current claim token, and cannot be rebound from one non-null agent-run ID to another. If a newly created run cannot be linked, the transaction rolls back its conversation, run, events, outbox and automation-run records together. This closes the former commit gap between agent-run creation and attempt linkage; the bounded repair worker remains necessary for historical rows and previously interrupted executions.



## Operator-authorized retry for exhausted ambiguous handoffs

An expired dispatch at its retry cap can remain claimed when its started attempt is linked to an agent run but has no persisted Workflow ID. This is intentionally not dead-lettered automatically: the provider may already have accepted the handoff. Owners/admins can explicitly authorize a budget-neutral retry when the agent run is still unlinked and its deterministic Workflow hook token remains within a conservative 27-day recovery window. The worker reuses the same idempotent agent run and same hook token, so an accepted Workflow is recovered through the provider's hook conflict while a handoff that was never accepted can be started. The action restores one retry-budget slot, keeps lifetime attempt numbering monotonic, abandons the unresolved attempt with a distinct reason, and records actor-attributed audit metadata. It is unavailable while workspace execution is paused, when a Workflow ID is already linked, or after the recovery window; older cases continue through provider verification and manual handoff reconciliation.
