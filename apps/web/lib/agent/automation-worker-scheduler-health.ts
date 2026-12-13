export type AutomationWorkerSchedulerStatus = "unobserved" | "running" | "healthy" | "degraded" | "stale" | "overdue";

export type AutomationWorkerSchedulerInvocation = {
  status: "running" | "succeeded" | "partial_failure" | "failed";
  invokedBy: "vercel_cron" | "external_scheduler";
  startedAt: Date | string;
  completedAt: Date | string | null;
};

function boundedInteger(value: string | undefined, fallback: number, min: number, max: number) {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

export function getAutomationWorkerSchedulerPolicy(env: Record<string, string | undefined> = process.env) {
  return {
    expectedIntervalSeconds: boundedInteger(env.AUTOMATION_WORKER_EXPECTED_INTERVAL_SECONDS, 86400, 60, 604800),
    graceSeconds: boundedInteger(env.AUTOMATION_WORKER_SCHEDULER_GRACE_SECONDS, 300, 30, 3600),
    staleRunningSeconds: 180,
  } as const;
}

/**
 * Classifies the latest durable invocation for an independent uptime probe.
 * This is intentionally read-only: it never claims or replays queue work.
 */
export function deriveAutomationWorkerSchedulerHealth(input: {
  latestInvocation: AutomationWorkerSchedulerInvocation | null;
  expectedIntervalSeconds: number;
  graceSeconds: number;
  staleRunningSeconds?: number;
  nowMs?: number;
}) {
  const nowMs = input.nowMs ?? Date.now();
  const invocation = input.latestInvocation;
  const startedAtMs = invocation
    ? invocation.startedAt instanceof Date ? invocation.startedAt.getTime() : Date.parse(invocation.startedAt)
    : null;
  const hasValidStartedAt = startedAtMs !== null && Number.isFinite(startedAtMs);
  const ageSeconds = !hasValidStartedAt ? null : Math.max(0, Math.floor((nowMs - startedAtMs) / 1000));
  let status: AutomationWorkerSchedulerStatus = "unobserved";

  if (invocation && ageSeconds !== null) {
    if (invocation.status === "running") {
      status = ageSeconds > (input.staleRunningSeconds ?? 180) ? "stale" : "running";
    } else if (ageSeconds > input.expectedIntervalSeconds + input.graceSeconds) {
      status = "overdue";
    } else if (invocation.status === "succeeded") {
      status = "healthy";
    } else {
      status = "degraded";
    }
  }

  const expectedNextAt = !hasValidStartedAt
    ? null
    : new Date(startedAtMs + input.expectedIntervalSeconds * 1000).toISOString();

  return {
    status,
    ageSeconds,
    expectedIntervalSeconds: input.expectedIntervalSeconds,
    graceSeconds: input.graceSeconds,
    staleRunningSeconds: input.staleRunningSeconds ?? 180,
    expectedNextAt,
    isHealthy: status === "healthy" || status === "running",
  };
}

/**
 * Combines scheduler liveness with alert-sweep freshness for the independent
 * uptime probe. An unobserved sweep is tolerated only while the first worker
 * invocation is still in progress; a completed worker with no sweep record is
 * not considered operationally healthy.
 */
export function deriveAutomationWorkerProbeHealth(input: {
  schedulerStatus: AutomationWorkerSchedulerStatus;
  schedulerHealthy: boolean;
  alertSweepStatus: "unobserved" | "running" | "healthy" | "failed" | "stale" | "overdue";
  alertSweepHealthy: boolean;
}) {
  const alertSweepAcceptable = input.alertSweepHealthy
    || (input.schedulerStatus === "running" && input.alertSweepStatus === "unobserved");
  const isHealthy = input.schedulerHealthy && alertSweepAcceptable;
  const status = !input.schedulerHealthy
    ? input.schedulerStatus
    : alertSweepAcceptable
      ? input.schedulerStatus
      : input.alertSweepStatus;
  return {
    status,
    schedulerStatus: input.schedulerStatus,
    alertSweepStatus: input.alertSweepStatus,
    isHealthy,
  } as const;
}
