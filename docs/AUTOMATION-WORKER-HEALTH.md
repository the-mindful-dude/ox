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

## Retention

Completed invocation metadata is retained for 90 days by default. AUTOMATION_WORKER_RUN_RETENTION_DAYS accepts integer values from 30 through 365; invalid values fall back to 90. Each worker tick deletes at most 500 expired completed rows using an age-ordered, SKIP LOCKED batch. Running rows are never eligible. Cleanup does not affect workflow, dispatch, incident, notification-delivery or user-content records. See [Automation worker recovery](./AUTOMATION-WORKER-RECOVERY.md).

## Limitations

- No external scheduler is configured by this change.
- An invocation record proves the route started and its recorded stages completed; it does not prove every queued item finished.
- The default cadence reflects the daily Vercel Hobby fallback. Set the expected interval only to the cadence actually configured.
- Worker health alert routing and Neon runtime verification remain follow-up work; no external scheduler or destructive Production cleanup drill is enabled.
