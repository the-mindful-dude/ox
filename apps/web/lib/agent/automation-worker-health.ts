export type WorkerInvocation = {
  status: "running" | "succeeded" | "partial_failure" | "failed";
  startedAt: string | Date;
  completedAt: string | Date | null;
};
export type WorkerHealthStatus = "unobserved" | "running" | "healthy" | "degraded" | "stale" | "overdue";

export function deriveAutomationWorkerHealth(input: {
  latestRun: WorkerInvocation | null;
  lastSuccessfulRun: WorkerInvocation | null;
  staleRunningCount: number;
  expectedIntervalSeconds: number;
  nowMs?: number;
}) {
  const nowMs = input.nowMs ?? Date.now();
  const invocationAgeSeconds = input.latestRun
    ? Math.max(0, Math.floor((nowMs - new Date(input.latestRun.startedAt).getTime()) / 1000)) : null;
  const successAt = input.lastSuccessfulRun?.completedAt ?? null;
  const lastSuccessAgeSeconds = successAt
    ? Math.max(0, Math.floor((nowMs - new Date(successAt).getTime()) / 1000)) : null;
  let status: WorkerHealthStatus = "unobserved";
  if (input.staleRunningCount > 0) status = "stale";
  else if (!input.latestRun) status = "unobserved";
  else if (input.latestRun.status === "running") status = "running";
  else if (input.latestRun.status === "failed" || input.latestRun.status === "partial_failure") status = "degraded";
  else if (lastSuccessAgeSeconds === null || lastSuccessAgeSeconds > input.expectedIntervalSeconds) status = "overdue";
  else status = "healthy";
  return { status, invocationAgeSeconds, lastSuccessAgeSeconds, expectedIntervalSeconds: input.expectedIntervalSeconds, staleRunningCount: input.staleRunningCount };
}
