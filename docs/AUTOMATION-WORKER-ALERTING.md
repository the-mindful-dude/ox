# Automation worker alerting and queue SLOs

## Alert conditions

The worker evaluates workspace-scoped operational signals on each authenticated worker invocation. Alert state is durable and deduplicated by workspace and alert key.

| Signal | Default threshold | Severity |
|---|---:|---|
| Latest completed worker invocation degraded | Any failed/partial invocation | Warning |
| Worker invocation stale or success overdue | Existing worker health policy | Critical |
| Oldest due dispatch age | 900 seconds | Warning; critical at 4× |
| Oldest pending step age | 1,800 seconds | Warning; critical at 4× |
| Stale dispatch claims | Any | Critical |
| Dispatch claim/attempt-ledger mismatch | Any mismatch in either direction | Critical |
| Abandoned dispatch attempts in the last hour | 1 (configurable) | Warning; critical at 3× |
| Expired workflow-step leases | Any | Critical |
| Dead-lettered dispatches | 1 or more | Critical |
| Oldest due notification delivery/retry age | 900 seconds | Warning; critical at 4× |
| Expired notification claims | Any claim older than five minutes | Critical |
| Dead-lettered notification deliveries | 1 or more | Critical |
| Notification attempts exhausted by worker lease expiry | Any | Critical |
| Oldest active workflow provider inspection age | 900 seconds | Warning; critical at 4× |
| Failed workflow provider inspections in the last hour | 3 (configurable) | Warning; critical at 3× |
| Missing/expired provider runs or completed Workflows without a valid agent result in the last hour | 1 (configurable) | Warning; critical at 3× |

Configure unresolved Workflow-run alerting with `AUTOMATION_WORKFLOW_PROVIDER_UNRESOLVED_ALERT_THRESHOLD` (default 1, range 1–10,000). The alert counts active runs whose latest provider observation in the last hour is `not_found`, `expired`, or `completed_without_agent_result`; it is separate from provider transport outages. It is diagnostic and does not replay or settle a run.

Queue-age checks require due dispatches or pending steps respectively; an old non-due dispatch does not trigger a queue-delay alert. Notification queue-age checks include due queued deliveries and due retries; future-scheduled retries do not trigger an age alert. Configure automation thresholds with `AUTOMATION_DISPATCH_QUEUE_AGE_ALERT_SECONDS`, `AUTOMATION_STEP_QUEUE_AGE_ALERT_SECONDS`, and `AUTOMATION_DISPATCH_DEAD_LETTER_ALERT_THRESHOLD`. Configure dispatch abandoned-attempt alerting with `AUTOMATION_DISPATCH_ABANDONED_ATTEMPT_ALERT_THRESHOLD` (default 1, range 1–10,000). Configure notification thresholds with `INCIDENT_NOTIFICATION_QUEUE_AGE_ALERT_SECONDS` and `INCIDENT_NOTIFICATION_DEAD_LETTER_ALERT_THRESHOLD`. Both age thresholds default to 900 seconds and accept 60 seconds through 7 days; dead-letter thresholds default to one. Invalid values fall back to defaults.

## Notification routing

Alerts use the existing workspace notification destination and delivery ledger. Add the `automation.worker.alert.opened` and/or `automation.worker.alert.recovered` event to a destination's event filters. Delivery remains asynchronous, bounded, SSRF-protected, encrypted at rest, retried and dead-lettered through the existing notification worker.

Each active alert is notified once on initial creation or a resolved-to-active transition. Repeated observations update last-seen time and metadata without creating notification storms. A recovery event is enqueued once when the condition clears. Delivery idempotency is tied to the alert occurrence and destination.

## Fairness and bounds

The alert sweep reserves at most 100 workspaces per worker tick using a persisted cursor. Concurrent ticks cannot reserve the same page simultaneously. Each workspace's queue diagnostics are read using the existing repeatable-read read model. A later tick wraps to the beginning after reaching the end of the workspace list.

No external scheduler is configured by this change. With the current daily Hobby cron, alert detection is bounded by that cadence. Configure and verify a higher-frequency scheduler separately before treating these checks as real-time.

## Operational caveats

- Alert state is workspace-scoped. Platform-wide worker invocation state is evaluated against each workspace's notification destinations; no cross-workspace data is exposed through the workspace diagnostics API.
- A worker invocation currently executing is not classified as degraded solely because it is running. Stale and overdue detection uses completed invocation history and the existing stale-running count.
- Alert generation does not automatically retry queue items, reclaim leases, resolve incidents, or change automation execution state.
- Notification delivery is at-least-once; provider timeouts can result in duplicates when the remote endpoint accepted a request but its response was lost.

## Sweep health and lease recovery

The platform-wide alert sweep now records its latest attempt status, start/finish timestamps, last successful completion, workspace-page size, alert transition counts, failed-workspace count, consecutive failures, and expired-lease history. The owner/admin Worker health panel exposes these bounded diagnostics without exposing the sweep cursor or lease token.

The five-minute reservation is renewed before each workspace is evaluated. Renewal and completion are fenced by the current lease token. If a later worker has reclaimed an expired lease, the previous worker cannot continue processing another workspace or advance the cursor. Successful pages advance the cursor and clear the consecutive-failure count; partial failures rewind the cursor to just before the earliest failed workspace and persist a bounded error code. Expired reservations are counted and the same page is retried by the next reservation.

Sweep health is classified as unobserved, running, healthy, failed, stale, or overdue. Overdue uses the configured worker expected interval plus scheduler grace; it is a freshness diagnostic, not proof that an independent scheduler exists.



## Failure recovery and fencing verification

When a workspace reconciliation fails, its alert transaction rolls back, successful workspace transitions remain committed, and the cursor is rewound to immediately before the earliest failed workspace. The next sweep reserves that same range and retries the failed workspace. This is covered by a PostgreSQL fault-injection test that temporarily forces one fixture workspace's alert write to fail, checks persisted cursor/failure state, removes the fault, and verifies successful recovery.

Lease ownership is separately verified: after a new token takes ownership, the previous token cannot renew the lease or release/advance the page. The current token and cursor remain unchanged.


## Notification dispatch concurrency

A worker claims at most eight notification rows per invocation. Once claimed, independent rows are dispatched concurrently rather than waiting for each provider request to finish serially. Each row retains its own fencing token and stable destination-scoped idempotency key; settlement remains an independent fenced database operation. A stale settlement is reported separately and is not counted as a successful, retrying or dead-lettered delivery. Database settlement failures still fail the worker invocation instead of being misclassified as provider/network failures.

This increases batch throughput when destinations have different network latencies. It does not increase the claim batch ceiling, alter the five-minute lease, or provide exactly-once provider delivery. A worker interruption after remote acceptance can still cause a retry; receiver/provider idempotency support remains necessary to suppress duplicate side effects.

Each completed invocation emits one structured aggregate log containing the batch size, elapsed duration and settlement counters (claimed, reclaimed, cancelled, succeeded, retrying, dead-lettered and stale settlements). A failed dispatch emits only batch size and elapsed duration before rethrowing the original error so the scheduler can retry it. These logs intentionally exclude delivery payloads, destination URLs, credentials and provider response excerpts.


Notification delivery claims are also workspace-fair: candidates are ordered by a correlated count of older eligible deliveries within the same workspace before the bounded global claim batch is selected. This gives each eligible workspace a first claim slot before a busy workspace receives a second slot, while preserving oldest-first ordering within each workspace. The fairness order does not change delivery retry timing, fencing, or the maximum batch size. The selected rows are returned in that same order, making a claimed batch deterministic for dispatch diagnostics and integration assertions. The lockable selection deliberately avoids window functions because PostgreSQL does not permit row-locking queries that contain them, including when ranking is moved into a materialized CTE. Partial indexes support the workspace/availability scan for queued and retrying rows and the claimed-at scan for expired leases, avoiding unnecessary reads of terminal deliveries. Concurrent workers take exclusive skip-locked locks on delivery rows and shared skip-locked locks on destination rows. This allows different workers to claim separate deliveries for the same destination while still skipping a destination being changed by an operator. A worker skips rows already owned by another transaction and can continue into the remaining eligible batch.

## Durable notification attempt history

Every delivery claim now creates a durable attempt row in the same PostgreSQL statement that acquires the delivery lease and rotates its fencing token. The attempt records its lifetime sequence number, retry-budget position, claim token, start/completion timestamps, elapsed duration, HTTP status and bounded error code. It deliberately does not retain destination credentials, request payloads or provider response bodies. Attempt rows are linked to deliveries with a composite workspace/delivery foreign key, so an attempt cannot be attached to another tenant's delivery.

Settlement updates the delivery, its matching started attempt and destination health in one fenced database statement. If a worker lease expires, the next successful claim marks the previous started attempt as abandoned and creates the replacement attempt atomically. An abandoned attempt means the worker did not record a settlement; it does not prove that the remote receiver did not process the request. The receiver may have accepted the request before the worker disappeared, so the existing at-least-once and provider-idempotency caveats still apply.

Operator replay resets the delivery's retry budget but does not reset its lifetime attempt sequence. The operations panel exposes each attempt's state, budget position, start time, duration and bounded HTTP/error diagnostics. Historical attempts remain available for the lifetime of the parent delivery and are removed only when that delivery is deleted through its workspace-owned cascade.


## Abandoned notification attempt monitoring

The workspace health snapshot and destination-operations API report abandoned attempts completed in the last hour and last 24 hours, plus the most recent abandoned timestamp. The delivery pipeline panel surfaces the one-hour count and 24-hour total. The read path uses a partial workspace/completion-time index restricted to `status = 'abandoned'` so historical attempt volume does not force a full attempt-table scan.

The alert sweep opens `notification_abandoned_attempts` when the one-hour count reaches `INCIDENT_NOTIFICATION_ABANDONED_ATTEMPT_ALERT_THRESHOLD` (default 1; valid range 1–10,000). One threshold crossing is a warning; three times the configured threshold is critical. The signal recovers automatically after the rolling one-hour count drops below threshold, and open/recovery transitions use the existing transactional notification outbox. The 24-hour count is included as diagnostic metadata, not used to keep an alert active after the one-hour window clears.

An abandoned attempt means a worker lease expired before settlement. It does not establish whether the remote endpoint processed the request. Investigate the matching delivery's provider idempotency key and receiver logs before assuming the side effect did or did not occur.


## Notification attempt-history integrity

The workspace worker-health snapshot also checks the relationship between active delivery claims and durable attempt rows. Every `claimed` delivery must have a matching `started` attempt with the same workspace, delivery ID and fencing token. Conversely, a `started` attempt must still correspond to the delivery's current active claim. A mismatch is a critical `notification_attempt_history_inconsistent` alert and is routed through the existing transactional notification outbox.

This is a reconciliation diagnostic, not an automatic repair. It deliberately does not fabricate attempt history, settle deliveries, or replay external requests. Operators should inspect the delivery and attempt records, then use the existing audited delivery controls only after determining whether a remote side effect may already have occurred. The health query runs inside the existing repeatable-read snapshot and uses partial workspace-scoped indexes over started attempts and active delivery claims.


## Worker process interruption drill

The PostgreSQL integration suite includes a process-level crash drill for notification delivery. A child worker claims a delivery through the production claim transaction, writes its claim/attempt identity to the test process, and remains alive without settling. The test sends `SIGKILL` to that worker, confirms the delivery and started-attempt rows remain durable, advances the lease timestamp deterministically, and lets a replacement worker reclaim the delivery through the same production claim SQL.

The drill verifies that recovery marks the original attempt abandoned, creates a new attempt with a different fencing token, rejects settlement from the former worker, and allows the replacement attempt to settle successfully. It uses a controlled transport and does not contact a real receiver. The CI PostgreSQL run proves process interruption and database recovery behavior in the test environment; a separate isolated Neon Preview drill and live receiver verification remain release gates.


## Worker invocation history retention

The worker pipeline prunes completed invocation metadata after the configured retention window. `AUTOMATION_WORKER_RUN_RETENTION_DAYS` defaults to 90 days and accepts 30–365 days; invalid values fall back to the default. Each pass deletes at most 500 rows, ordered by oldest start time, and uses `FOR UPDATE SKIP LOCKED` so it does not wait behind a concurrent finalizer or another cleanup worker.

Rows still in `running` state are never eligible, regardless of age. The active invocation is therefore preserved when the retention stage runs inside its own worker tick. Repeated ticks drain old history in bounded batches rather than issuing one large delete. A partial index over completed invocation rows supports the retention scan without indexing active worker rows.

Retention applies only to `automation_worker_runs` invocation summaries. It does not delete automation signals, dispatches, agent runs, workflow steps, approvals, checkpoints, audit events, notification deliveries or notification attempt history; those records have separate lifecycle and retention requirements.


## Invocation retention observability

The owner/admin worker-health response includes a `retention` snapshot alongside queue and alert-sweep health:

- `retentionDays`: effective configured retention window (90 days by default).
- `batchSize`: maximum completed invocation summaries removed by one pass (500).
- `expiredCompletedCount`: completed invocation summaries older than the retention window that remain eligible for cleanup.
- `oldestExpiredCompletedAt`: oldest eligible completed invocation timestamp, or null when the backlog is empty.
- `oldRunningCount`: old invocations still marked running. These are deliberately excluded from cleanup and surfaced separately so an abandoned invocation is not silently hidden by retention.

The read model uses the same retention policy as cleanup and is evaluated in the health snapshot's repeatable-read transaction. The count is diagnostic, not a reservation: another worker may prune rows immediately after the snapshot. A nonzero expired count means cleanup has not yet drained the backlog; it does not by itself mean the cleanup stage is failing. The bounded worker pass drains at most 500 rows per invocation.

## Worker execution performance and reliability

The owner/admin worker-health snapshot includes a rolling 24-hour execution summary alongside queue depth and scheduler liveness. It reports invocation volume, succeeded/partial-failure/failed/running counts, success percentage across terminal invocations, and p50/p95 completed invocation duration. The percentile values are calculated from durable invocation records in the same repeatable-read snapshot; missing duration samples remain null rather than being represented as zero.

These metrics help distinguish a worker that is running on schedule but taking progressively longer from one that is failing or not being invoked. They are descriptive signals, not an SLO guarantee: the current daily Hobby cron cadence still bounds freshness, and a higher-frequency scheduler must be independently configured and verified before using these values for real-time operations.


## Worker stage-level performance diagnostics

The owner/admin worker-health snapshot also groups the stage results recorded by completed and in-progress invocation summaries over the rolling 24-hour window. Each stage reports its observed run count, failed count, average duration and p95 duration. This makes slow or failure-prone stages visible without requiring operators to infer bottlenecks from whole-invocation duration alone.

Stage metrics are derived from the durable `stage_results` JSON recorded for each invocation and share the health snapshot's repeatable-read transaction. A stage absent from an invocation is not counted as a zero-duration success. Percentiles remain null when no duration samples exist. These aggregates are diagnostic only; they do not change retry behavior, scheduler cadence or stage execution policy.


## Dispatch attempt integrity alerting

Dispatch worker anomalies now participate in the same workspace-scoped alert lifecycle as notification-delivery anomalies. A critical alert opens when a claimed dispatch lacks its matching started attempt or a started attempt no longer owns an active claim. A separate rolling-window alert opens when abandoned dispatch attempts in the last hour meet `AUTOMATION_DISPATCH_ABANDONED_ATTEMPT_ALERT_THRESHOLD` (default 1, bounded from 1 to 10,000). Three times the configured threshold escalates the abandoned-attempt alert to critical severity. The last-24-hour count and oldest recent abandonment age are retained in alert metadata for investigation.

Both conditions use the existing durable alert and notification outbox. Repeated sweeps update one active occurrence; recovery emits one recovery delivery; a later recurrence reopens the alert and increments its occurrence. These are diagnostic alerts only: no dispatch is replayed, reclaimed or modified by alert reconciliation.


## Workflow lifecycle reconciliation

Automation-linked agent runs persist the last provider inspection timestamp and outcome separately from their execution status. The worker health snapshot reports the active workflow count, age of the oldest provider inspection, recent provider-unavailable results and inspections left in `checking` beyond five minutes. These metrics feed two durable workspace alerts: `workflow_reconciliation_backlog` and `workflow_provider_unavailable`.

The backlog alert defaults to 900 seconds and is configurable with `AUTOMATION_WORKFLOW_RECONCILIATION_AGE_ALERT_SECONDS` (60 seconds through 7 days). Repeated provider lookup failures default to a threshold of three in one hour and are configurable with `AUTOMATION_WORKFLOW_PROVIDER_UNAVAILABLE_ALERT_THRESHOLD` (1–10,000). Provider outages never mark the local agent run failed; a later successful inspection clears the provider-failure alert. Alert recovery is delivered through the existing notification outbox.


| Dispatch attempt missing a Workflow ID persisted on its linked agent run during that attempt | 1 | Warning; critical at 25 |
| Dispatch attempt Workflow ID conflicts with linked agent run | Any | Critical |

The first condition is automatically reconciled by the dispatch Workflow-link recovery stage, with a durable activity audit event. The second condition is deliberately not auto-corrected: both non-empty identifiers are preserved and surfaced for operator investigation.


## Dispatch-to-agent Workflow link integrity

| Condition | Threshold | Severity |
|---|---:|---|
| An attempt is missing a Workflow ID that the linked agent run proves was persisted during that attempt | 1 | Warning; critical at 25 |
| A dispatch attempt and its linked agent run contain different non-empty Workflow IDs | Any | Critical |

The first condition is automatically reconciled by the dispatch Workflow-link recovery stage, with a durable activity audit event. The second condition is deliberately not auto-corrected: both non-empty identifiers are preserved and surfaced for operator investigation.
