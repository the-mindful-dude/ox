# Worker health and queue diagnostics

## Invocation ledger

Every authenticated cron or external-scheduler invocation creates a durable row in automation_worker_runs before processing begins. The row starts in running state and is finalized as succeeded, partial_failure, or failed. Each completed row records invocation source, start/completion timestamps, total duration, stage statuses/durations and failed stage names. Provider error bodies and raw stage results are not persisted.

If a process terminates before finalization, the row remains running. Running rows older than three minutes are considered stale. The next invocation closes stale rows as failed with the worker_interrupted code; completion updates are fenced to rows that remain running, preventing an old invocation from overwriting that recovery decision.

## Health cadence

The diagnostics API uses AUTOMATION_WORKER_EXPECTED_INTERVAL_SECONDS, bounded to 60 seconds through 7 days. The default is 86,400 seconds to reflect the currently checked-in daily Vercel Hobby cron. Configure this value to match the actual external scheduler cadence when one is provisioned. This setting does not configure a scheduler.

Health states:
- unobserved: no invocation has been recorded.
- running: the latest invocation is currently executing.
- healthy: latest invocation succeeded and the last successful completion is within the expected interval.
- degraded: the latest invocation failed or had one or more failed stages.
- stale: at least one invocation remained running beyond the three-minute stale threshold.
- overdue: no successful completion exists within the configured expected interval.

## Queue diagnostics

The authenticated workspace diagnostics endpoint reports dispatch queued/due/claimed/stale-claim/dead-letter counts and oldest queued/due ages; workflow-step pending/running/expired-lease/failed/blocked/awaiting-approval counts and oldest pending age.

Dispatch claims older than five minutes are reported as stale according to the dispatch worker lease. Step leases are stale when lease_expires_at is at or before database current time. Queue metrics are scoped to the requesting workspace; invocation history is platform-wide.

The diagnostics use a read-only repeatable-read snapshot. They do not reclaim leases, replay dispatches, or mutate queue state. The next worker invocation may mark stale invocation ledger rows failed as part of recovery.

Active maintenance and alert suppression diagnostics include enabled rules whose time windows currently contain database time. The operator snapshot distinguishes workspace-wide from automation-specific scope, reports separate counts for notification suppression and escalation suppression, and returns each bounded rule's reason, severity filter, start/end timestamps and two independent effect flags. Maintenance windows and recurring occurrences can suppress notifications, escalations, or both; severity-based alert suppression applies to both. Suppression does not stop monitor probes, incident creation, incident state transitions or evidence collection. The UI states which effects are paused for each active rule so an escalation-only window is not misrepresented as a notification quiet period.

Notification deliveries are included in the same workspace-scoped snapshot. The notification queue reports queued and due deliveries, retrying and retry-due deliveries, active claims, claims older than the worker's five-minute lease, succeeded/dead-lettered/cancelled totals, and deliveries dead-lettered specifically because a worker lease expired after exhausting attempts. It also reports the oldest waiting/due/claimed ages, the next or overdue retry eligibility timestamp, oldest active claim timestamp, and latest success/dead-letter timestamps. Provider response bodies, claim tokens, encrypted credentials and payloads are not exposed.

The Automations Worker health panel presents these metrics separately from automation dispatches and workflow steps. This makes the distinction visible between a healthy cron invocation and a notification backlog that is not being drained. Metrics remain read-only and do not imply that a scheduler is configured or running at a particular cadence.

## Retention

Completed invocation metadata is retained for 90 days by default. AUTOMATION_WORKER_RUN_RETENTION_DAYS accepts integer values from 30 through 365; invalid values fall back to 90. Each worker tick deletes at most 500 expired completed rows using an age-ordered, SKIP LOCKED batch. Running rows are never eligible. Cleanup does not affect workflow, dispatch, incident, notification-delivery or user-content records. See [Automation worker recovery](./AUTOMATION-WORKER-RECOVERY.md).

## Limitations

- No external scheduler is configured by this change.
- An invocation record proves the route started and its recorded stages completed; it does not prove every queued item finished.
- The default cadence reflects the daily Vercel Hobby fallback. Set the expected interval only to the cadence actually configured.
- Worker health alert routing and Neon runtime verification remain follow-up work; no external scheduler or destructive Production cleanup drill is enabled.


## Proactive alerts

Worker health diagnostics also expose workspace-scoped active alerts. The worker evaluates the latest completed invocation (rather than treating the currently running invocation as a failure), plus workspace queue age, stale dispatch claims, expired step leases, and dead-letter counts.

Alert state is deduplicated by workspace and alert key. Opened and recovered transitions are queued through the existing notification-delivery ledger when a destination subscribes to the corresponding automation worker alert event. The Automations Worker health panel displays active alerts.

Default queue-age thresholds are 900 seconds for due dispatches and 1,800 seconds for pending workflow steps. They can be changed with `AUTOMATION_DISPATCH_QUEUE_AGE_ALERT_SECONDS` and `AUTOMATION_STEP_QUEUE_AGE_ALERT_SECONDS`; valid values range from 60 seconds to 7 days. Dead-letter alert threshold defaults to one and is configurable with `AUTOMATION_DISPATCH_DEAD_LETTER_ALERT_THRESHOLD`. Invalid values fall back to defaults.

Alert evaluation is bounded to 100 workspaces per tick and advances with a persistent cursor. Detection cadence cannot exceed the configured worker cadence; the Vercel Hobby daily cron is not real-time monitoring. See [Automation worker alerting](./AUTOMATION-WORKER-ALERTING.md).

## Alert reconciliation sweep diagnostics

The workspace health response includes platform-wide alert-sweep health alongside the existing invocation health and workspace-scoped queue metrics. It reports the last sweep status and success time, page size, opened/recovered/updated alert counts, failed workspace count, consecutive failures and cumulative expired leases. Lease tokens and workspace cursor identifiers are never returned.

A sweep lease is renewed before each workspace and every page completion is fenced by its reservation token. Expired leases are recorded and reclaimed from the same cursor position. An old worker cannot renew, release or advance a reservation after another invocation has taken it over.


## Invocation and stage performance in the operator interface

The owner/admin Automations Worker health panel displays the rolling 24-hour invocation volume, outcome counts, success percentage, and p50/p95 whole-invocation duration. It also shows last success/failure timestamps and per-stage run counts, failure rates, average durations and p95 durations. A stage with no recorded duration remains visible with an unavailable duration rather than being represented as zero.

The same panel surfaces the completed-invocation retention backlog, oldest expired record, configured retention period and batch limit, while separately reporting old running rows that cleanup must preserve. These values are read-only diagnostics. A backlog larger than one batch indicates that multiple worker cleanup passes may be required; it is not evidence that a cleanup pass failed.


## Queue age and notification attempt integrity

The owner/admin worker panel exposes queue age and lifecycle detail directly from the workspace-scoped diagnostics snapshot. Dispatch diagnostics include total queued, due and claimed work, oldest queued/due ages and stale claim counts. Workflow-step diagnostics include pending/running/blocked/awaiting-approval/failed states, oldest pending age and expired leases. These ages are database-time observations at read time, not historical latency distributions.

Notification attempt diagnostics include abandoned attempts over the last hour and 24 hours, the oldest abandoned attempt age, and two integrity checks: claimed deliveries without a matching started attempt, and started attempts without a matching active claim. These checks are diagnostic counts; they do not repair or mutate delivery state. A non-zero mismatch should be investigated alongside the delivery's durable attempt history and current claim lifecycle. An abandoned attempt is evidence that a worker attempt did not settle normally, not proof that the external provider did or did not accept the notification.

The UI deliberately separates queue pressure, retry/dead-letter outcomes and claim-integrity anomalies. A due backlog can reflect the configured scheduler cadence; stale leases and integrity mismatches are separate failure signals. No queue metric is presented as a throughput trend because the current read model is a point-in-time snapshot rather than a historical time series.


## Dispatch claim-attempt integrity

The same repeatable-read workspace snapshot checks dispatch claim tokens against the immutable attempt ledger. It reports claimed dispatches without a matching started attempt, started attempts without a matching active claim, abandoned attempts over the last hour and 24 hours, and the age of the oldest recent abandonment. These are read-only diagnostics: a mismatch is not automatically repaired because the attempt may represent an expired worker, a concurrent recovery transition or a persistence defect. Inspect the dispatch timeline and attempt history before taking an operator action.

The integration suite creates deliberately inconsistent claim/attempt pairs and an abandoned lease record, then verifies that the workspace health snapshot classifies each anomaly without changing queue state. Partial indexes on `(workspace_id, dispatch_id, claim_token)` for started attempts and `(workspace_id, completed_at)` for abandoned attempts keep these checks bounded to the relevant workspace and lifecycle subset.


## Dispatch recovery classification

The dispatch queue snapshot exposes a read-only `recoveryState` for each listed dispatch. It distinguishes work ready for a worker, scheduled behind retry backoff, actively claimed, reclaimable after the five-minute lease, expired at the retry cap, dead-lettered and awaiting operator replay, held by the workspace execution pause, completed, and cancelled. A claimed row with missing claim-time metadata is surfaced as inconsistent rather than being presented as recoverable.

This classification is advisory and is calculated in the same repeatable-read snapshot as queue counts, workspace pause state and attempt history. It does not change dispatch status or bypass retry backoff. The dashboard displays the classification alongside the attempt trajectory so operators can distinguish safe next steps from work that should remain untouched.


Claim metadata integrity is checked using both the lease timestamp and fencing token. A claimed row missing either value is classified as `claim_metadata_inconsistent`, not as an active or reclaimable lease. The five-minute expiry boundary is shared with the worker claim implementation so operator-facing classification cannot silently drift from worker behavior.


Expired claims are further distinguished when the current claim's started attempt already carries an agent-run or workflow-run identifier. Such rows are classified as `expired_lease_handoff_reconciliation`, not ordinary reclaimable work: the existing handoff must be reconciled through the dispatch's idempotent run lookup rather than treated as permission to start a second execution. An unresolved external handoff takes precedence over retry-cap dead-lettering. If the current expired claim's started attempt already references an agent run or Workflow run, the worker preserves it for operator reconciliation even when the retry budget is exhausted. Ordinary expired claims without an external handoff reference are dead-lettered at the configured cap.


### Pause-held dispatch attempt history

When a workspace execution pause races with a claimed dispatch, the worker returns the dispatch to the queue and refunds the retry-budget slot. It does not delete the claim's attempt row. The attempt is closed as `abandoned` with `workspace_automation_execution_paused`, a completion timestamp, and measured duration. This preserves lifetime attempt numbering and an auditable record of the pause while ensuring the pause itself does not consume retry budget. Resuming the workspace makes the queued dispatch eligible under its normal schedule.

The PostgreSQL worker integration suite exercises this as a real claim/pause race: a database trigger disables execution immediately after the new attempt row is inserted, so the claim transaction commits before the worker observes the pause. A second case starts from an expired lease and verifies that the expired claim remains consumed while only the newly paused claim is refunded. Both cases resume execution and verify monotonic lifetime attempt numbering and correct retry-budget numbering.


### Ambiguous workflow-start reconciliation

A workflow enqueue response can be lost after the workflow platform has accepted the run. The dispatch retry must not create a second execution. OX persists the linked agent-run ID on the started dispatch-attempt record before invoking the workflow start operation, and derives a stable hook token from the workspace and agent-run IDs. If a later start call receives a hook conflict, the worker adopts the conflict's existing workflow run ID, persists it to the agent run, and settles the dispatch as dispatched. The integration suite simulates a retryable enqueue failure followed by a deterministic hook conflict, then verifies that the same agent run is linked across both attempts and that the recovered workflow ID is recorded without creating another logical execution.

Non-conflict errors from the workflow start API are normalized to the retryable `workflow_enqueue_failed` code while retaining the original exception as the error cause. This is intentional: a transport or response failure can occur after the platform has accepted the run, so treating an unclassified start exception as terminal could dead-letter an execution whose workflow is already active. Retries remain bounded by the dispatch's configured attempt budget and use the same deterministic hook token. A hook conflict without a usable existing run ID remains a distinct non-retryable reconciliation error.


### Operator-confirmed workflow handoff reconciliation

An expired dispatch claim can retain a started attempt linked to an agent run even when the workflow provider accepted the run but its ID was never persisted. The queue classifies this as `expired_lease_handoff_reconciliation`, distinct from an ordinary expired lease.

Workspace owners and admins can reconcile this state only after verifying the existing workflow run in the workflow provider. They supply its run ID in the dispatch queue. The operation locks the dispatch and linked agent run, checks lease expiry using database time and the shared worker lease duration, verifies that the current claim-token attempt is still started and linked to an agent run that has not already been associated with a workflow ID, and rejects a workflow ID already attached to another agent run. It then links the workflow ID, completes the attempt, settles the dispatch as dispatched, clears the expired claim, and records the actor, workflow ID, agent-run ID, attempt number and explicit operator-confirmation marker in one transaction.

The dispatch row lock and claim-token/status predicates fence concurrent operator submissions and late worker settlement. The queue snapshot also exposes the number of handoff reconciliations, latest reconciliation timestamp and operator so the audit remains visible after refresh. A second reconciliation cannot overwrite the first workflow ID. The action does not query or start a workflow itself: the operator must verify the provider-side run before confirming it. If the run cannot be verified, do not reconcile; retain the state for investigation rather than replaying and risking duplicate execution.

Retry-cap handling gives unresolved external handoffs precedence over ordinary lease exhaustion. If the expired claim's started attempt already contains an agent-run or workflow-run reference, the worker does not dead-letter it merely because the retry budget is exhausted. It leaves the claim and attempt intact for operator reconciliation; the queue classifies that state as `expired_lease_handoff_reconciliation`. Ordinary expired claims without an external handoff reference continue to dead-letter at the configured cap. PostgreSQL coverage verifies both paths.

The queue exposes a separate handoff-reconciliation eligibility flag, independent of the displayed recovery-state overlay. This keeps the owner/admin confirmation action available when workspace execution is paused: reconciling an already-created workflow only links and settles existing records; it does not resume or start execution. The pause remains in effect for all other queued work.


### Idempotent operator handoff reconciliation
- Exact retries of a committed handoff reconciliation return the persisted success result after a lost client response.
- Reconciliation retries with a different workflow run ID are rejected, and exact retries do not duplicate operator activity events.


## Workflow provider inspection observability

All workspace agent runs with a persisted Workflow ID store `workflow_status_checked_at` and `workflow_status_check_result` independently of the agent execution lifecycle. The health snapshot includes ordinary agent runs as well as automation-backed runs; it reports active Workflow count, oldest inspection age, provider-unavailable inspections, missing provider records, expired provider records, provider-completed Workflows without a valid terminal agent result, and inspections stuck in `checking` for more than five minutes. These categories are counted from each run's latest persisted observation within the last hour, not from every repeated provider request.

Provider outages, missing/expired provider metadata and provider completion without a valid agent result are diagnostic only: they do not mutate the agent run status, execution lease or activity timestamp. Missing or expired provider data is not proof that no external execution occurred, and a completed Workflow without a valid agent result is not proof of agent success. The alert sweep raises a separate `workflow_provider_run_unresolved` alert for the latter three outcomes. It never automatically replays or restarts these runs; operators must inspect provider retention, execution history and the agent event timeline before deciding whether a manual recovery is safe.


## Dispatch Workflow link integrity

The worker health snapshot includes two additional workspace-scoped counters:

- `workflow_link_repairable`: settled dispatch attempts whose linked agent run has a Workflow ID but whose attempt does not, provided the immutable `workflow_run_linked_at` timestamp falls inside that attempt's own start/completion window. Expired-lease abandonments are eligible; ordinary retry and pause records are not. The worker's bounded repair stage fills these links.
- `workflow_link_mismatches`: attempts and linked agent runs that both have Workflow IDs but disagree. These are never automatically rewritten and require operator investigation.

The Automations Worker panel exposes both counters. The repair backlog raises a warning (critical at 25 outstanding links); any conflicting Workflow IDs raise a critical alert.


Migration 0096 records the first persistence time of an agent Workflow ID and enforces ID/timestamp immutability in PostgreSQL. Pre-migration runs without this timestamp are not automatically backfilled: the worker will not infer an exact handoff time from mutable `updated_at`.
