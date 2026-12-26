export type DispatchAttemptSnapshot = {
  attemptNumber: number;
  status: string;
  startedAt: Date | string;
  completedAt: Date | string | null;
  durationMs: number | null;
  errorCode: string | null;
  retryAvailableAt: Date | string | null;
};

export type DispatchAttemptTrajectory = {
  sampledAttempts: number;
  firstAttemptNumber: number | null;
  lastAttemptNumber: number | null;
  retryCount: number;
  succeededCount: number;
  failedCount: number;
  abandonedCount: number;
  inProgressCount: number;
  totalAttemptDurationMs: number;
  scheduledBackoffMs: number;
  observedRetryWaitMs: number;
  lastFailureCode: string | null;
  latestOutcome: string | null;
};

function timestamp(value: Date | string | null) {
  if (value === null) return null;
  const parsed = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Summarizes the bounded attempt window returned by monitor history.
 * The caller can compare the returned lifetime sequence bounds with the
 * sampled window to determine whether earlier attempts are omitted.
 */
export function summarizeDispatchAttemptTrajectory(
  attempts: DispatchAttemptSnapshot[],
): DispatchAttemptTrajectory {
  const ordered = [...attempts].sort((a, b) => a.attemptNumber - b.attemptNumber);
  let totalAttemptDurationMs = 0;
  let scheduledBackoffMs = 0;
  let observedRetryWaitMs = 0;
  let retryCount = 0;
  let succeededCount = 0;
  let failedCount = 0;
  let abandonedCount = 0;
  let inProgressCount = 0;

  for (let index = 0; index < ordered.length; index += 1) {
    const attempt = ordered[index];
    if (!attempt) continue;
    if (Number.isFinite(attempt.durationMs) && attempt.durationMs !== null) {
      totalAttemptDurationMs += Math.max(0, attempt.durationMs);
    }
    if (attempt.status === "succeeded") succeededCount += 1;
    if (attempt.status === "retrying" || attempt.status === "dead_lettered") failedCount += 1;
    if (attempt.status === "abandoned") abandonedCount += 1;
    if (attempt.status === "started") inProgressCount += 1;
    if (attempt.retryAvailableAt !== null) {
      retryCount += 1;
      const completed = timestamp(attempt.completedAt);
      const available = timestamp(attempt.retryAvailableAt);
      if (completed !== null && available !== null) {
        scheduledBackoffMs += Math.max(0, available - completed);
      }
      const nextAttempt = ordered[index + 1];
      const nextStarted = nextAttempt ? timestamp(nextAttempt.startedAt) : null;
      if (available !== null && nextStarted !== null) {
        observedRetryWaitMs += Math.max(0, nextStarted - available);
      }
    }
  }

  const lastFailure = [...ordered].reverse().find((attempt) => attempt.errorCode !== null);
  const latestAttempt = ordered.length > 0 ? ordered[ordered.length - 1] : null;
  return {
    sampledAttempts: ordered.length,
    firstAttemptNumber: ordered[0]?.attemptNumber ?? null,
    lastAttemptNumber: ordered.at(-1)?.attemptNumber ?? null,
    retryCount,
    succeededCount,
    failedCount,
    abandonedCount,
    inProgressCount,
    totalAttemptDurationMs,
    scheduledBackoffMs,
    observedRetryWaitMs,
    lastFailureCode: lastFailure?.errorCode ?? null,
    latestOutcome: latestAttempt?.status ?? null,
  };
}
