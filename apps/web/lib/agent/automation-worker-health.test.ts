import { describe, expect, it } from "vitest";
import { deriveAutomationWorkerHealth } from "./automation-worker-health";
const now = Date.parse("2026-12-12T12:00:00.000Z");

describe("deriveAutomationWorkerHealth", () => {
  it("distinguishes unobserved and healthy states", () => {
    expect(deriveAutomationWorkerHealth({ latestRun: null, lastSuccessfulRun: null, staleRunningCount: 0, expectedIntervalSeconds: 86400, nowMs: now }).status).toBe("unobserved");
    const run = { status: "succeeded" as const, startedAt: new Date(now - 60000), completedAt: new Date(now - 30000) };
    expect(deriveAutomationWorkerHealth({ latestRun: run, lastSuccessfulRun: run, staleRunningCount: 0, expectedIntervalSeconds: 86400, nowMs: now }).status).toBe("healthy");
  });
  it("detects partial failure, overdue success and stale invocations", () => {
    const run = { startedAt: new Date(now - 3600000), completedAt: new Date(now - 3500000) };
    expect(deriveAutomationWorkerHealth({ latestRun: { ...run, status: "partial_failure" }, lastSuccessfulRun: null, staleRunningCount: 0, expectedIntervalSeconds: 86400, nowMs: now }).status).toBe("degraded");
    expect(deriveAutomationWorkerHealth({ latestRun: { ...run, status: "succeeded" }, lastSuccessfulRun: { ...run, status: "succeeded" }, staleRunningCount: 0, expectedIntervalSeconds: 60, nowMs: now }).status).toBe("overdue");
    expect(deriveAutomationWorkerHealth({ latestRun: { ...run, status: "running", completedAt: null }, lastSuccessfulRun: null, staleRunningCount: 1, expectedIntervalSeconds: 86400, nowMs: now }).status).toBe("stale");
  });
  it("reports an active invocation and clamps future timestamps", () => {
    const run = { status: "running" as const, startedAt: new Date(now - 10000), completedAt: null };
    const active = deriveAutomationWorkerHealth({ latestRun: run, lastSuccessfulRun: null, staleRunningCount: 0, expectedIntervalSeconds: 86400, nowMs: now });
    expect(active.status).toBe("running");
    expect(active.invocationAgeSeconds).toBe(10);
    const future = { status: "succeeded" as const, startedAt: new Date(now + 10000), completedAt: new Date(now + 10000) };
    expect(deriveAutomationWorkerHealth({ latestRun: future, lastSuccessfulRun: future, staleRunningCount: 0, expectedIntervalSeconds: 86400, nowMs: now }).lastSuccessAgeSeconds).toBe(0);
  });
});
