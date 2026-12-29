# Agent Workflow investigation

The authenticated agent-run detail endpoint returns an additional `investigation` projection alongside the persisted run, event history and trace spans. The agent-run list returns this projection for its ten most recent active runs plus any eligible exhausted-dispatch recovery candidates, using a bounded latest-100-events-per-run query so operators can identify unresolved executions without opening each run individually. It correlates the latest persisted Workflow-provider observation with the local execution lease and a bounded summary of sequenced agent events.

The projection distinguishes:

- An unlinked handoff, where the dispatch attempt and deterministic hook history must be inspected before retrying.
- Provider inspection in progress or unavailable, where only read-only inspection is appropriate.
- Missing or expired provider history, which is not evidence that external execution never began.
- Provider completion without a validated agent result, which must not be interpreted as agent success.
- A provider Workflow that remains running, including when the local lease is absent or expired.
- A provider-terminal Workflow whose local run remains active, where lease fencing remains authoritative.
- Runs waiting for explicit approval and runs already settled locally.

Event evidence is summarized by category (model activity, tool activity, checkpoints and terminal lifecycle events). The summary does not inspect arbitrary event payloads and does not infer success from the presence of model/tool activity.

The projection is diagnostic only. It never mutates run state, clears leases, starts a Workflow, retries a dispatch or authorizes an external action. Every ambiguous recovery path explicitly keeps automatic replay disabled. Operators must use provider history, deterministic hook idempotency records, persisted events and trace evidence together before authorizing any separate recovery operation.

The endpoint remains authenticated and scopes the run and its events to the caller's personal workspace. The response is private and non-cacheable.

## Operator-authorized dispatch recovery

The active-run list and run-detail investigation also expose `recovery.operatorDispatchRetryEligible`. This is true only when the persisted database state proves all of the following:

- The local run failed specifically with `workflow_dispatch_attempts_exhausted`.
- No Workflow run ID has been linked and no cancellation or execution lease remains.
- The original agent run is no more than 27 days old.
- Its `agent.run.requested` outbox row is completed, unclaimed and exhausted at the configured six-attempt dispatch limit, with the matching exhaustion reason.

Eligible runs appear in the run list and in the agent workspace's owner/admin recovery card even though they are locally failed. The run disappears from the eligible list after authorization and the workspace resumes polling the same run. A separate recent-recovery history remains visible, including the operator attribution, original dispatch-attempt count, current local execution outcome, terminal timestamp/error/result summary, linked Workflow ID and latest persisted provider observation. The authenticated endpoint `POST /api/agent/runs/:runId/recover` accepts a caller-generated `idempotencyKey` and is restricted to workspace owners and admins. It rechecks every eligibility condition under the run advisory lock and outbox row lock, reopens the existing outbox record, and returns the run to `queued`. It does not create a new agent run, new conversation, new outbox row or new execution identity.

The dispatcher always uses the existing deterministic `ox:agent-run:<workspaceId>:<runId>` Workflow hook token. That token is retained for 30 days; operator recovery is limited to 27 days, leaving a three-day safety margin. If an earlier enqueue request actually created a Workflow but its response was lost, the hook conflict resolves to that same provider Workflow instead of starting another logical execution.

The outbox dispatch-attempt counter is reset for the new bounded dispatch cycle, while the previous attempt count is retained in the actor-attributed activity audit event and run timeline event. Repeating the same operator idempotency key returns the already committed recovery result; a different key cannot requeue the run again. Concurrent operator requests serialize and produce one audit event.

This operation is not a general retry for failed model execution, provider-terminal failures, missing/expired provider history, configuration errors or runs with a linked Workflow ID. It does not retry model inference, bypass cancellation, clear an active lease, or claim that a missing provider record proves no execution occurred. The retry only authorizes the existing deterministic Workflow handoff to be resolved again.


## Recovery outcome observability

The run list and detail endpoint attach a bounded `recoveryHistory` projection to the investigation. It is built from immutable `agent.run.dispatch_recovery_requested` activity events and the run's current persisted lifecycle/provider fields.

Each entry separates:
- **Authorization evidence:** request timestamp, actor snapshot and dispatch attempts consumed before recovery.
- **Execution outcome:** current local state (`queued`, `running`, `waiting_for_approval`, `succeeded`, `failed` or `cancelled`), plus the terminal timestamp, error code and result summary when available.
- **Provider handoff evidence:** linked Workflow ID and latest persisted provider observation.

A queued run after authorization is reported as queued, not as a successful handoff. A provider-completed Workflow is not represented as a successful agent run unless the local run itself reaches `succeeded`. The idempotency key is deliberately excluded from the read model. The projection is bounded to recent recovery events and the workspace list retains only a bounded set of recent active/recovered runs.

Migration 0098 adds a partial workspace/entity/time index for these immutable recovery audit lookups. The index contains only agent-run dispatch-recovery events.
