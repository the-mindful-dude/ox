import { describe, expect, it } from "vitest";
import { summarizeDispatchAttemptTrajectory } from "./automation-dispatch-trajectory";

const at = (value: string) => new Date(value);

describe("summarizeDispatchAttemptTrajectory", () => {
  it("reconstructs retries, attempt time, configured backoff and observed queue wait", () => {
    const summary = summarizeDispatchAttemptTrajectory([
      { attemptNumber: 2, status: "succeeded", startedAt: at("2026-12-26T10:00:12Z"), completedAt: at("2026-12-26T10:00:15Z"), durationMs: 3000, errorCode: null, retryAvailableAt: null },
      { attemptNumber: 1, status: "retrying", startedAt: at("2026-12-26T10:00:00Z"), completedAt: at("2026-12-26T10:00:02Z"), durationMs: 2000, errorCode: "WORKFLOW_ENQUEUE_FAILED", retryAvailableAt: at("2026-12-26T10:00:10Z") },
    ]);
    expect(summary).toEqual({
      sampledAttempts: 2, firstAttemptNumber: 1, lastAttemptNumber: 2, retryCount: 1, succeededCount: 1, failedCount: 1,
      abandonedCount: 0, inProgressCount: 0, totalAttemptDurationMs: 5000, scheduledBackoffMs: 8000,
      observedRetryWaitMs: 2000, lastFailureCode: "WORKFLOW_ENQUEUE_FAILED",
      latestOutcome: "succeeded",
    });
  });

  it("counts abandoned leases separately from delivery failures", () => {
    const summary = summarizeDispatchAttemptTrajectory([
      { attemptNumber: 1, status: "abandoned", startedAt: at("2026-12-26T10:00:00Z"), completedAt: at("2026-12-26T10:01:00Z"), durationMs: 60000, errorCode: "LEASE_EXPIRED", retryAvailableAt: null },
      { attemptNumber: 2, status: "dead_lettered", startedAt: at("2026-12-26T10:02:00Z"), completedAt: at("2026-12-26T10:02:05Z"), durationMs: 5000, errorCode: "POLICY_REJECTED", retryAvailableAt: null },
    ]);
    expect(summary.abandonedCount).toBe(1);
    expect(summary.inProgressCount).toBe(0);
    expect(summary.failedCount).toBe(1);
    expect(summary.latestOutcome).toBe("dead_lettered");
    expect(summary.lastFailureCode).toBe("POLICY_REJECTED");
  });

  it("does not invent wait durations from missing or inconsistent timestamps", () => {
    const summary = summarizeDispatchAttemptTrajectory([
      { attemptNumber: 1, status: "retrying", startedAt: at("2026-12-26T10:00:10Z"), completedAt: at("2026-12-26T10:00:05Z"), durationMs: -10, errorCode: "RETRY", retryAvailableAt: at("2026-12-26T10:00:01Z") },
      { attemptNumber: 2, status: "succeeded", startedAt: at("not-a-date"), completedAt: null, durationMs: null, errorCode: null, retryAvailableAt: null },
    ]);
    expect(summary.totalAttemptDurationMs).toBe(0);
    expect(summary.scheduledBackoffMs).toBe(0);
    expect(summary.observedRetryWaitMs).toBe(0);
  });

  it("handles an empty history", () => {
    expect(summarizeDispatchAttemptTrajectory([])).toMatchObject({
      sampledAttempts: 0, retryCount: 0, succeededCount: 0, failedCount: 0,
      abandonedCount: 0, inProgressCount: 0, latestOutcome: null, lastFailureCode: null,
    });
  });
});
