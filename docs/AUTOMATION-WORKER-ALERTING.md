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
| Expired workflow-step leases | Any | Critical |
| Dead-lettered dispatches | 1 or more | Critical |

Queue-age checks require due dispatches or pending steps respectively; an old non-due dispatch does not trigger a queue-delay alert. Configure thresholds with `AUTOMATION_DISPATCH_QUEUE_AGE_ALERT_SECONDS`, `AUTOMATION_STEP_QUEUE_AGE_ALERT_SECONDS`, and `AUTOMATION_DISPATCH_DEAD_LETTER_ALERT_THRESHOLD`. Queue-age thresholds accept 60 seconds through 7 days; invalid values fall back to defaults.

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
