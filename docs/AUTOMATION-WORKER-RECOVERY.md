# Automation worker recovery and retention

## Invocation history retention

The worker invocation ledger is operational metadata, not an audit archive. Completed rows are retained for 90 days by default. Set `AUTOMATION_WORKER_RUN_RETENTION_DAYS` to an integer from 30 through 365 to change the window. Invalid values fall back to 90 days.

Each worker tick performs one cleanup batch of at most 500 expired completed rows. The delete selects rows in age order and uses `FOR UPDATE SKIP LOCKED`; concurrent cleanup ticks do not wait on each other, and running invocations are never eligible. Cleanup does not delete queue items, workflow runs, incidents, delivery history, or user content.

The retention sweep is intentionally incremental. A backlog larger than one batch is drained over subsequent worker ticks. With the currently configured daily Hobby cron, cleanup throughput is at most 500 rows per day; a higher-frequency scheduler increases throughput but must be load-tested before use.

## Recovery expectations

- A process that exits before finalizing its invocation leaves a running row. The next invocation marks rows older than three minutes as `worker_interrupted`.
- Completion is fenced to rows still in running state. A recovered invocation cannot be overwritten by a late completion from the original process.
- Dispatch and workflow-step recovery remain owned by their respective fenced lease workers. Worker-ledger cleanup never claims, retries, or mutates queue work.
- Notification delivery remains at-least-once. A timeout after a provider accepts a request can still result in a duplicate on retry; downstream idempotency keys should be used where supported.

## Operational recovery drill

Run this only in an isolated Preview database with test workspaces and non-production destinations:

1. Start two worker invocations concurrently and verify both receive distinct invocation IDs.
2. Terminate one invocation after its ledger row is created. After the stale threshold, start another invocation and verify the abandoned row becomes failed with `worker_interrupted`.
3. Allow the original process to attempt completion and verify the fenced update does not overwrite the recovered row.
4. Seed completed rows older than the configured retention window, plus a recent completed row and a running row. Run cleanup repeatedly until the expired backlog is drained.
5. Verify each cleanup deletes no more than 500 rows and never deletes the recent or running rows.
6. Expire a dispatch claim and a workflow-step lease independently; verify only their owning workers recover them and that the worker retention sweep leaves them unchanged.

Do not run destructive retention drills against Production. Neon Preview/Production migration and runtime verification remain release gates.

## Partial handoff recovery after a worker crash

A dispatch may reach the provider successfully and persist the Workflow ID on its agent run, then crash before updating the matching dispatch attempt and dispatch row. The expired claim remains reserved for operator reconciliation rather than being dead-lettered or replayed. Reconciliation may settle that claim only when the operator-confirmed Workflow ID matches the ID already persisted on the same agent run; a different ID remains a conflict. The operation updates the attempt and dispatch atomically and retains the original agent-run link.

Provider verification selects the newest attempt that has a resolvable persisted Workflow ID. A newer abandoned or incomplete attempt without a Workflow link cannot hide the prior linked execution.
