export type AutomationWorkerAlertSweepStatus =
  | "unobserved"
  | "running"
  | "healthy"
  | "failed"
  | "stale"
  | "overdue";

type TimestampValue = Date | string | null | undefined;

function timestampMs(value: TimestampValue): number | null {
  if (value == null) return null;
  const parsed = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function nonNegativeInteger(value: number | string | null | undefined) {
  const parsed = Number(value ?? 0);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

/**
 * Classifies the platform-wide alert reconciliation sweep from its durable
 * attempt and lease state. It does not mutate queue or alert state.
 */
export function deriveAutomationWorkerAlertSweepHealth(input: {
  lastSweepStatus: string | null | undefined;
  lastStartedAt: TimestampValue;
  lastFinishedAt: TimestampValue;
  lastSuccessAt: TimestampValue;
  leaseExpiresAt: TimestampValue;
  lastLeaseExpiredAt: TimestampValue;
  lastErrorCode?: string | null | undefined;
  lastWorkspaceCount?: number | string | null | undefined;
  lastOpenedCount?: number | string | null | undefined;
  lastRecoveredCount?: number | string | null | undefined;
  lastUpdatedCount?: number | string | null | undefined;
  lastFailedWorkspaceCount?: number | string | null | undefined;
  consecutiveFailures?: number | string | null | undefined;
  leaseExpirationsTotal?: number | string | null | undefined;
  expectedIntervalSeconds: number;
  graceSeconds: number;
  nowMs?: number;
}) {
  const nowMs = input.nowMs ?? Date.now();
  const startedMs = timestampMs(input.lastStartedAt);
  const finishedMs = timestampMs(input.lastFinishedAt);
  const successMs = timestampMs(input.lastSuccessAt);
  const leaseExpiresMs = timestampMs(input.leaseExpiresAt);
  const leaseExpiredMs = timestampMs(input.lastLeaseExpiredAt);
  const lastAttemptAgeSeconds = startedMs === null ? null : Math.max(0, Math.floor((nowMs - startedMs) / 1000));
  const lastSuccessAgeSeconds = successMs === null ? null : Math.max(0, Math.floor((nowMs - successMs) / 1000));

  let status: AutomationWorkerAlertSweepStatus = "unobserved";
  if (startedMs !== null) {
    if (input.lastSweepStatus === "running") {
      status = leaseExpiresMs !== null && leaseExpiresMs > nowMs ? "running" : "stale";
    } else if (input.lastSweepStatus === "failed") {
      status = "failed";
    } else if (input.lastSweepStatus !== "succeeded" || lastSuccessAgeSeconds === null) {
      status = "failed";
    } else if (lastSuccessAgeSeconds > input.expectedIntervalSeconds + input.graceSeconds) {
      status = "overdue";
    } else {
      status = "healthy";
    }
  }

  const iso = (value: number | null) => value === null ? null : new Date(value).toISOString();
  return {
    status,
    lastStartedAt: iso(startedMs),
    lastFinishedAt: iso(finishedMs),
    lastSuccessAt: iso(successMs),
    lastSuccessAgeSeconds,
    lastAttemptAgeSeconds,
    leaseExpiresAt: iso(leaseExpiresMs),
    lastLeaseExpiredAt: iso(leaseExpiredMs),
    expectedIntervalSeconds: input.expectedIntervalSeconds,
    graceSeconds: input.graceSeconds,
    lastWorkspaceCount: nonNegativeInteger(input.lastWorkspaceCount),
    lastOpenedCount: nonNegativeInteger(input.lastOpenedCount),
    lastRecoveredCount: nonNegativeInteger(input.lastRecoveredCount),
    lastUpdatedCount: nonNegativeInteger(input.lastUpdatedCount),
    lastFailedWorkspaceCount: nonNegativeInteger(input.lastFailedWorkspaceCount),
    consecutiveFailures: nonNegativeInteger(input.consecutiveFailures),
    leaseExpirationsTotal: nonNegativeInteger(input.leaseExpirationsTotal),
    lastErrorCode: input.lastErrorCode ?? null,
    isHealthy: status === "healthy" || status === "running",
  };
}
