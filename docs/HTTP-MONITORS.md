# HTTP endpoint monitor behavior

HTTP endpoint monitors evaluate one bounded HTTPS probe per configured interval. Targets must be public hostnames; DNS answers are validated and pinned, redirects are refused, response bodies are limited to 64 KiB, and probes time out after five seconds.

## Consecutive-check hysteresis

Each monitor can configure two independent thresholds:

- **Failures before incident** (failureThreshold): consecutive unhealthy observations required before the monitor enters the unhealthy state.
- **Healthy checks before recovery** (recoveryThreshold): consecutive healthy observations required before an unhealthy monitor returns to healthy.

Both values are integers from 1 to 10 and default to 1, preserving the prior immediate-transition behavior. A failed observation increments the failure streak and resets the recovery streak. A healthy observation increments the recovery streak and resets the failure streak. The effective monitor state changes only after the relevant threshold is reached.

Raw probe observations remain in workspace_http_monitor_history; the monitor state row stores the effective condition and current streaks. This separates diagnostic evidence from incident lifecycle transitions and prevents transient failures or one-off recoveries from repeatedly opening and resolving incidents.

The current implementation applies hysteresis to HTTP endpoint monitors. DNS/TLS monitors, quiet-period notification suppression, stale-monitor detection and live Neon Preview verification are tracked separately in TODO.md. The worker cadence is determined by the configured scheduler; a five-minute monitor interval does not make the daily Vercel Hobby cron run every five minutes.


## DNS and TLS monitors

DNS record and TLS certificate monitors use the same persisted consecutive-check hysteresis as HTTP monitors. Each supports independent `failureThreshold` and `recoveryThreshold` values from 1 to 10, both defaulting to 1 for existing definitions. Probe errors count as unhealthy observations; TLS certificates inside the warning window are unhealthy observations. A DNS record fingerprint change emits its own change event and does not, by itself, mark the DNS health check unhealthy. Raw observations are retained in monitor history while the monitor state and incident lifecycle use the effective hysteresis state.


## Monitor freshness diagnostics

The owner/admin worker-health endpoint reports active monitor counts, never-checked monitors and overdue checks. A check is considered stale only after the greater of twice its configured interval or twice the expected worker scheduler cadence; this avoids misreporting five-minute monitor configurations as stale when the deployed scheduler currently runs daily. The details list is capped at 20 records. The worker-alert reconciliation stage opens or updates one workspace-scoped `stale_monitors` alert when overdue monitors exist, includes bounded monitor diagnostics, and resolves the alert after all monitors return within their freshness windows. Alert transitions and notification outbox writes use the existing transactional, idempotent worker-alert lifecycle. Never-checked monitors remain visible as diagnostics but are not alerted until a last-check timestamp exists; the current scheduler cadence is included in the stale threshold.


## Monitor freshness diagnostics

The owner/admin worker-health endpoint reports active monitor counts, never-checked monitors and overdue checks. A check is considered stale only after the greater of twice its configured interval or twice the expected worker scheduler cadence; this avoids misreporting five-minute monitor configurations as stale when the deployed scheduler currently runs daily. The details list is capped at 20 records. The worker-alert reconciliation stage opens or updates one workspace-scoped `stale_monitors` alert when overdue monitors exist, includes bounded monitor diagnostics, and resolves the alert after all monitors return within their freshness windows. Alert transitions and notification outbox writes use the existing transactional, idempotent worker-alert lifecycle. Never-checked monitors remain visible as diagnostics but are not alerted until a last-check timestamp exists; the current scheduler cadence is included in the stale threshold.


### DNS/TLS worker persistence and recovery

The DNS/TLS worker keeps the last successful DNS record fingerprint when a probe fails. This preserves the comparison baseline across resolver outages, allowing the first successful post-outage probe to emit both a DNS-content-change event and a health-recovery event when both conditions apply. A workspace-scoped worker option supports isolated operational processing and deterministic PostgreSQL integration coverage; the default scheduler path remains global and bounded.


### Active notification quiet-period diagnostics

The owner/admin worker-health snapshot reports active notification-suppression sources for the current workspace: one-time maintenance windows, severity-aware alert-suppression rules and materialized recurring maintenance occurrences. It returns a total, workspace-wide versus automation-scoped counts, and up to ten entries with their reason, optional severity and expiry. These controls suppress notification delivery only; monitor polling and incident state transitions continue, so operators can distinguish a quiet notification channel from a stopped monitor.
