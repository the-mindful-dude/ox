# Monitor health metrics

The authenticated monitor-history endpoint returns recent check records and an aggregate summary for the same workspace and automation.

## Summary fields

- `totalChecks`: checks recorded in the requested window.
- `healthyChecks` and `alertChecks`: checks where the configured monitor condition was clear or met.
- `failedProbes`: checks with a non-null probe error code.
- `availabilityPercent`: healthy checks divided by all checks, expressed as a percentage. It is `null` until a check exists.
- `averageLatencyMs` and `p95LatencyMs`: average and 95th-percentile probe latency.
- `lastCheckedAt`: timestamp of the most recent check in the window.
- `windowDays`: requested aggregation window, clamped to 1–30 days.

The summary is computed in PostgreSQL over the complete selected window; it is not derived from the paginated check list. This avoids misleading metrics when the UI only requests the latest 100 records. The query is scoped by both workspace ID and automation ID and is not cacheable.

Availability here means the proportion of checks for which the monitor condition was clear. It is not a contractual SLA and does not imply continuous measurement between polling intervals. DNS change notifications are informational and do not mark a check unhealthy by themselves. The current daily Vercel cron cadence also means sub-daily configured intervals require an external scheduler.
