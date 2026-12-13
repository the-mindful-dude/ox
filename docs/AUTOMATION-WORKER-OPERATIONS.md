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

The worker runs independent stages sequentially: schedule materialization, recurring maintenance, HTTP monitors, DNS/TLS monitors, SLO evaluation, incident escalation, automation dispatch, workflow-step execution, and incident notification delivery.

A stage failure does not prevent later stages from running. The response reports each stage's success/failure and duration, plus the failed stage names. Exception messages and provider response bodies are not returned to the caller.

A partially failed tick returns HTTP 503 so external schedulers can apply their retry policy. Retries can repeat a tick. Worker stages therefore continue to rely on durable idempotency keys, transactional claims, claim-token fencing, and lease recovery. Do not add a stage that performs unbounded or non-idempotent external side effects without its own delivery ledger and retry contract.

## Operational verification checklist

1. Confirm the scheduler is configured for the intended cadence and timezone.
2. Confirm it sends the bearer token over HTTPS and does not log the token.
3. Invoke the endpoint and record the HTTP status, total duration, stage statuses, and stage durations.
4. Alert on repeated 503 responses, missing invocations, or stage failures; do not treat a successful HTTP response as proof that every queued item completed.
5. Verify queue age, lease recovery, dead-letter growth, monitor freshness, escalation lag, and notification delivery independently.
6. Test scheduler retries against duplicate invocation and concurrent invocation before enabling a short cadence.
7. Keep the Vercel daily cron as a fallback until the external scheduler has been verified; the durable workers must remain idempotent under duplicate invocation.

## Platform and release constraints

- No external scheduler is provisioned by this repository change.
- No Vercel plan, environment variable, production secret, domain, or deployment setting is changed here.
- Higher-frequency operation must be validated against database connection limits, worker execution limits, per-stage query load, and the scheduler's retry/concurrency controls.
- Vercel Hobby's daily cron remains the configured fallback; it is not a substitute for a higher-frequency service.
