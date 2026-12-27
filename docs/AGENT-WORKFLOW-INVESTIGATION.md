# Agent Workflow investigation

The authenticated agent-run detail endpoint returns an additional `investigation` projection alongside the persisted run, event history and trace spans. The active agent-run list endpoint also returns this projection for its ten most recent active runs, using a bounded latest-100-events-per-run query so operators can identify unresolved executions without opening each run individually. It correlates the latest persisted Workflow-provider observation with the local execution lease and a bounded summary of sequenced agent events.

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
