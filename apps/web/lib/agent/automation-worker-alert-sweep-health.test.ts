import { describe, expect, it } from "vitest";
import { deriveAutomationWorkerAlertSweepHealth } from "./automation-worker-alert-sweep-health";

const now = Date.parse("2026-12-13T12:00:00.000Z");
const base = {
  lastSweepStatus: "succeeded",
  lastStartedAt: new Date(now - 30_000),
  lastFinishedAt: new Date(now - 20_000),
  lastSuccessAt: new Date(now - 20_000),
  leaseExpiresAt: null,
  lastLeaseExpiredAt: null,
  expectedIntervalSeconds: 86_400,
  graceSeconds: 300,
  nowMs: now,
};

describe("deriveAutomationWorkerAlertSweepHealth", () => {
  it("distinguishes unobserved and recently successful sweeps", () => {
    expect(deriveAutomationWorkerAlertSweepHealth({
      ...base, lastSweepStatus: "unobserved", lastStartedAt: null, lastSuccessAt: null,
    }).status).toBe("unobserved");
    expect(deriveAutomationWorkerAlertSweepHealth(base).status).toBe("healthy");
  });

  it("distinguishes active, expired and failed sweep attempts", () => {
    expect(deriveAutomationWorkerAlertSweepHealth({
      ...base, lastSweepStatus: "running", leaseExpiresAt: new Date(now + 60_000),
    }).status).toBe("running");
    expect(deriveAutomationWorkerAlertSweepHealth({
      ...base, lastSweepStatus: "running", leaseExpiresAt: new Date(now - 1),
    }).status).toBe("stale");
    expect(deriveAutomationWorkerAlertSweepHealth({
      ...base, lastSweepStatus: "failed", lastErrorCode: "workspace_reconciliation_failed",
    }).status).toBe("failed");
  });

  it("reports an overdue successful sweep and clamps future timestamps", () => {
    expect(deriveAutomationWorkerAlertSweepHealth({
      ...base, lastSuccessAt: new Date(now - 90_000_000),
    }).status).toBe("overdue");
    const future = deriveAutomationWorkerAlertSweepHealth({
      ...base, lastStartedAt: new Date(now + 60_000), lastFinishedAt: new Date(now + 60_000),
      lastSuccessAt: new Date(now + 60_000),
    });
    expect(future.lastAttemptAgeSeconds).toBe(0);
    expect(future.lastSuccessAgeSeconds).toBe(0);
  });

  it("normalizes database counter values and reports lease-expiration history", () => {
    const health = deriveAutomationWorkerAlertSweepHealth({
      ...base, lastWorkspaceCount: "100", lastOpenedCount: "4", lastRecoveredCount: 2,
      lastUpdatedCount: "7", lastFailedWorkspaceCount: "1", consecutiveFailures: "3",
      leaseExpirationsTotal: "9", lastLeaseExpiredAt: new Date(now - 5_000),
    });
    expect(health).toMatchObject({
      lastWorkspaceCount: 100, lastOpenedCount: 4, lastRecoveredCount: 2,
      lastUpdatedCount: 7, lastFailedWorkspaceCount: 1, consecutiveFailures: 3,
      leaseExpirationsTotal: 9,
    });
  });
});
