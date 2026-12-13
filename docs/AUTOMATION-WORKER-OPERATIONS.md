# Automation worker operations

## Current scheduling contract

The checked-in Vercel cron configuration invokes the automation worker once per day. The authenticated worker route also accepts POST requests for an external scheduler, but the route does not provision, configure, or verify an external scheduler. Do not describe recurring schedules, monitor checks, escalation, or delivery as punctual until a higher-frequency scheduler is configured and observed in the target environment.

## Invocation

- Vercel cron invokes GET /api/cron/automation-dispatch.
- An external scheduler may invoke POST /api/cron/automation-dispatch.
- Both methods require an Authorization: Bearer <secret> header.
- Configure the same high-entropy secret as AUTOMATION_WORKER_SECRET (preferred for a dedicated scheduler) or use the existing CRON_SECRET compatibility path.
- Never place the secret in a URL, query string, repository file, scheduler log, or client-side environment variable.

## Tick behavior and partial failures

The worker runs independent stages sequentially: schedule materialization, recurring maintenance, HTTP monitors, DNS/TLS monitors, SLO evaluation, incident escalation, automation dispatch, workflow-step execution, worker alert reconciliation, incident/worker notification delivery, and bounded worker-ledger retention.

A stage failure does not prevent later stages from running. The response reports each stage's success/failure and duration, plus the failed stage names. Exception messages and provider response bodies are not returned to the caller.

A partially failed tick returns HTTP 503 so external schedulers can apply their retry policy. Retries can repeat a tick. Worker stages therefore continue to rely on durable idempotency keys, transactional claims, claim-token fencing, and lease recovery. Do not add a stage that performs unbounded or non-idempotent external side effects without its own delivery ledger and retry contract.

## Retention contract

Completed worker invocation metadata is retained for 90 days by default. AUTOMATION_WORKER_RUN_RETENTION_DAYS may be set to an integer from 30 to 365. Invalid values use the 90-day default. Each tick deletes at most 500 expired completed rows, oldest first, using row locks with SKIP LOCKED. Running rows are excluded from deletion. A larger backlog drains over subsequent worker ticks.

The cleanup stage is intentionally last and bounded. It does not delete dispatches, workflow steps, workflow runs, incidents, notification deliveries, or user content. The retention policy and destructive recovery drill are documented in [Automation worker recovery](./AUTOMATION-WORKER-RECOVERY.md).

## Operational verification checklist

1. Confirm the scheduler is configured for the intended cadence and timezone.
2. Confirm it sends the bearer token over HTTPS and does not log the token.
3. Invoke the endpoint and record the HTTP status, total duration, stage statuses, and stage durations.
4. Alert on repeated 503 responses, missing invocations, or stage failures; do not treat a successful HTTP response as proof that every queued item completed.
5. Verify queue age, lease recovery, dead-letter growth, monitor freshness, escalation lag, and notification delivery independently.
6. Test scheduler retries against duplicate invocation and concurrent invocation before enabling a short cadence.
7. Keep the Vercel daily cron as a fallback until the external scheduler has been verified; the durable workers must remain idempotent under duplicate invocation.
8. Verify retention deletes no more than 500 expired completed rows per tick and never deletes a running invocation.

## Platform and release constraints

- No external scheduler is provisioned by this repository change.
- No Vercel plan, environment variable, production secret, domain, or deployment setting is changed here.
- Higher-frequency operation must be validated against database connection limits, worker execution limits, per-stage query load, and the scheduler's retry/concurrency controls.
- Vercel Hobby's daily cron remains the configured fallback; it is not a substitute for a higher-frequency service.
- Run destructive retention and interruption drills only in an isolated Neon Preview database, never Production.


## Worker alerting

The worker reconciles worker health and workspace queue conditions before running the notification delivery stage. Alert conditions include failed/stale/overdue worker invocations, due dispatch queue age, pending step queue age, stale dispatch claims, expired step leases, and dead-lettered dispatches.

Alert transitions are persisted per workspace and alert key. Repeated observations update last-seen metadata without creating additional notifications. A resolved-to-active transition creates a new occurrence and a new idempotency key. Recovery transitions enqueue a separate recovery event.

Configure notification destinations to subscribe to `automation.worker.alert.opened` and/or `automation.worker.alert.recovered`. These events are not included in the default destination filters; opt in using the Event filters controls. Worker alert delivery is enqueued before the delivery stage, so a newly generated alert can be attempted during the same tick. Delivery remains subject to the existing bounded delivery batch and retry policy.

The alert sweep evaluates at most 100 workspaces per tick and uses a persistent cursor protected by a five-minute database lease. The cursor advances only after the page completes; an interrupted sweep is retried after lease expiry. A failed workspace is moved back into the next sweep range; successful workspace alert state is committed independently. Queue age defaults are 900 seconds for due dispatches and 1,800 seconds for pending steps. See [Automation worker alerting](./AUTOMATION-WORKER-ALERTING.md).


## Independent scheduler liveness probe

The authenticated read-only endpoint `GET /api/cron/automation-dispatch/health` reports the latest durable worker invocation and classifies it as `healthy`, `running`, `degraded`, `stale`, `overdue`, or `unobserved`. It uses the same bearer-secret contract as the worker endpoint and returns HTTP 503 for states that require attention. The response contains operational timestamps and bounded cadence/grace values only; it does not expose stage errors, workspace data, credentials or queue payloads.

The expected interval is controlled by `AUTOMATION_WORKER_EXPECTED_INTERVAL_SECONDS` (60–604800 seconds; default 86400). The overdue grace is controlled by `AUTOMATION_WORKER_SCHEDULER_GRACE_SECONDS` (30–3600 seconds; default 300). A running invocation is considered stale after three minutes, matching the invocation-ledger interruption threshold.

This endpoint is a probe, not a scheduler and not a self-healing mechanism. Configure an independent uptime monitor or external control plane to call it. A worker cannot reliably detect its own absence because no worker tick runs to evaluate that absence. A healthy probe confirms a recent invocation was recorded; it does not prove every stage completed or every queue item drained. Inspect the invocation ledger, stage summaries and workspace queue diagnostics for those separate conditions. Do not enable automatic queue replay from this endpoint.


## Bounded scheduler retry guidance

A worker tick that completes with one or more failed stages returns HTTP 503 and a `Retry-After` header. `AUTOMATION_WORKER_RETRY_AFTER_SECONDS` controls the hint (default 300 seconds; valid 30–3600); malformed or out-of-range values use the default. Successful ticks do not include the header.

The header is guidance for an external scheduler, not an in-process retry loop. Configure the scheduler to honor the delay, cap total attempts and apply its own bounded retry budget. A retry repeats the full worker tick, not only the failed stage. Do not use unbounded retries or blindly replay queue items; each stage must continue to rely on durable idempotency, transactional claims, fencing and lease recovery. A 503 indicates at least one stage failed, not that all stages failed.


## Health-probe credential isolation

Set `AUTOMATION_WORKER_HEALTH_SECRET` to a dedicated high-entropy secret for independent uptime monitoring. When this variable is configured, the health endpoint accepts only that credential; it does not accept `AUTOMATION_WORKER_SECRET` or `CRON_SECRET`. The worker execution endpoints continue to accept `AUTOMATION_WORKER_SECRET` or the legacy `CRON_SECRET` fallback. This limits the impact of a monitoring credential disclosure: it can read scheduler health but cannot start worker execution.

For backwards compatibility, when `AUTOMATION_WORKER_HEALTH_SECRET` is not configured, the health endpoint temporarily accepts the existing worker/cron credentials. Configure the dedicated secret before connecting a third-party uptime monitor. Store it only in the monitor's encrypted secret store and the server environment; never expose it to browser code or place it in a URL. Rotate it independently of the worker execution secret.

## Alert-sweep operational state

The Worker health panel now distinguishes scheduler invocation health from alert-sweep health. Sweep states are unobserved, running, healthy, failed, stale and overdue. It also reports the last successful sweep, workspaces checked, alert transitions, failed workspaces, consecutive failures and expired lease totals.

The sweep renews its five-minute lease before each workspace and uses token-fenced renewal/completion. A stale worker cannot continue into the next workspace after losing its reservation. If a page fails for one or more extant workspaces, successful workspace transitions remain committed, the cursor rewinds to just before the earliest failed workspace, a bounded failure is recorded, and the next tick retries that page. Lease-expiration recovery is observable and retries from the persisted cursor.

This telemetry does not change the scheduler cadence. The existing daily Vercel Hobby fallback still means alert evaluation may be delayed by a day unless a separately operated scheduler is configured.



## Independent health probe coverage

The read-only `/api/cron/automation-dispatch/health` probe evaluates the durable worker invocation and the alert-reconciliation sweep from the same repeatable-read database snapshot. It returns scheduler status and bounded sweep freshness/counters separately, plus an overall result. HTTP 503 is returned when the scheduler is degraded/stale/overdue/unobserved or when an already-started sweep is failed, stale or overdue. An unobserved sweep is tolerated only while the first worker invocation is currently running, before its alert stage has completed.

The probe exposes no sweep lease token, workspace cursor, notification payload or workspace data. It does not claim, retry, replay or otherwise mutate work.
