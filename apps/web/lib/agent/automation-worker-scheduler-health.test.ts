import { describe, expect, it } from "vitest";
import { deriveAutomationWorkerProbeHealth, deriveAutomationWorkerSchedulerHealth, getAutomationWorkerSchedulerPolicy } from "./automation-worker-scheduler-health";

const now = Date.parse("2026-12-13T10:00:00.000Z");
const base = { expectedIntervalSeconds: 3600, graceSeconds: 300, nowMs: now };

describe("automation worker scheduler policy", () => {
  it("uses bounded defaults and rejects invalid cadence and grace values", () => {
    expect(getAutomationWorkerSchedulerPolicy({})).toEqual({
      expectedIntervalSeconds: 86400, graceSeconds: 300, staleRunningSeconds: 180,
    });
    expect(getAutomationWorkerSchedulerPolicy({
      AUTOMATION_WORKER_EXPECTED_INTERVAL_SECONDS: "59",
      AUTOMATION_WORKER_SCHEDULER_GRACE_SECONDS: "3601",
    })).toMatchObject({ expectedIntervalSeconds: 86400, graceSeconds: 300 });
    expect(getAutomationWorkerSchedulerPolicy({
      AUTOMATION_WORKER_EXPECTED_INTERVAL_SECONDS: "900",
      AUTOMATION_WORKER_SCHEDULER_GRACE_SECONDS: "60",
    })).toMatchObject({ expectedIntervalSeconds: 900, graceSeconds: 60 });
  });

  it("distinguishes an unobserved scheduler from a recent successful invocation", () => {
    expect(deriveAutomationWorkerSchedulerHealth({ ...base, latestInvocation: null }).status).toBe("unobserved");
    const latestInvocation = {
      status: "succeeded" as const, invokedBy: "external_scheduler" as const,
      startedAt: new Date(now - 60000), completedAt: new Date(now - 30000),
    };
    expect(deriveAutomationWorkerSchedulerHealth({ ...base, latestInvocation })).toMatchObject({
      status: "healthy", ageSeconds: 60, isHealthy: true,
    });
  });

  it("classifies recent failures as degraded and old invocations as overdue", () => {
    const recentFailure = {
      status: "partial_failure" as const, invokedBy: "vercel_cron" as const,
      startedAt: new Date(now - 60000), completedAt: new Date(now - 30000),
    };
    expect(deriveAutomationWorkerSchedulerHealth({ ...base, latestInvocation: recentFailure }).status).toBe("degraded");
    const oldSuccess = { ...recentFailure, status: "succeeded" as const, startedAt: new Date(now - 4000000) };
    expect(deriveAutomationWorkerSchedulerHealth({ ...base, latestInvocation: oldSuccess }).status).toBe("overdue");
  });

  it("distinguishes a live invocation from an interrupted invocation", () => {
    const live = {
      status: "running" as const, invokedBy: "external_scheduler" as const,
      startedAt: new Date(now - 120000), completedAt: null,
    };
    expect(deriveAutomationWorkerSchedulerHealth({ ...base, latestInvocation: live }).status).toBe("running");
    const stale = { ...live, startedAt: new Date(now - 181000) };
    expect(deriveAutomationWorkerSchedulerHealth({ ...base, latestInvocation: stale }).status).toBe("stale");
  });

  it("clamps future timestamps and reports the expected next invocation boundary", () => {
    const latestInvocation = {
      status: "succeeded" as const, invokedBy: "vercel_cron" as const,
      startedAt: new Date(now + 60000), completedAt: new Date(now + 90000),
    };
    const result = deriveAutomationWorkerSchedulerHealth({ ...base, latestInvocation });
    expect(result.ageSeconds).toBe(0);
    expect(result.expectedNextAt).toBe(new Date(now + 3660000).toISOString());
  });

  it("combines scheduler liveness with alert-sweep freshness", () => {
    const combine = (schedulerStatus: "unobserved" | "running" | "healthy" | "degraded" | "stale" | "overdue",
      schedulerHealthy: boolean,
      alertSweepStatus: "unobserved" | "running" | "healthy" | "failed" | "stale" | "overdue",
      alertSweepHealthy: boolean) =>
      deriveAutomationWorkerProbeHealth({ schedulerStatus, schedulerHealthy, alertSweepStatus, alertSweepHealthy });

    expect(combine("running", true, "unobserved", false)).toMatchObject({
      status: "running", isHealthy: true,
    });
    expect(combine("healthy", true, "healthy", true)).toMatchObject({
      status: "healthy", isHealthy: true,
    });
    expect(combine("healthy", true, "failed", false)).toMatchObject({
      status: "failed", isHealthy: false,
    });
    expect(combine("healthy", true, "stale", false)).toMatchObject({
      status: "stale", isHealthy: false,
    });
    expect(combine("degraded", false, "healthy", true)).toMatchObject({
      status: "degraded", isHealthy: false,
    });
  });

});
