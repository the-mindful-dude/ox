import { describe, expect, it } from "vitest";
import { classifyAgentRunRecovery } from "./agent-run-lease-policy";

const now = new Date("2026-12-01T12:00:00.000Z");

describe("agent run recovery policy", () => {
  it("dispatches queued work while attempts remain", () => {
    expect(classifyAgentRunRecovery({
      status: "queued",
      attemptCount: 0,
      maxAttempts: 3,
      leaseExpiresAt: null,
    }, now)).toBe("dispatch");
  });

  it("does not steal a live running lease", () => {
    expect(classifyAgentRunRecovery({
      status: "running",
      attemptCount: 1,
      maxAttempts: 3,
      leaseExpiresAt: new Date(now.getTime() + 1),
    }, now)).toBe("lease_active");
  });

  it("reclaims an expired running lease while attempts remain", () => {
    expect(classifyAgentRunRecovery({
      status: "running",
      attemptCount: 2,
      maxAttempts: 3,
      leaseExpiresAt: new Date(now.getTime() - 1),
    }, now)).toBe("dispatch");
  });

  it("exhausts attempts only after queued work or a running lease is reclaimable", () => {
    expect(classifyAgentRunRecovery({
      status: "running",
      attemptCount: 3,
      maxAttempts: 3,
      leaseExpiresAt: new Date(now.getTime() - 1),
    }, now)).toBe("attempts_exhausted");
    expect(classifyAgentRunRecovery({
      status: "running",
      attemptCount: 3,
      maxAttempts: 3,
      leaseExpiresAt: new Date(now.getTime() + 1),
    }, now)).toBe("lease_active");
  });

  it("never dispatches terminal or approval-waiting runs", () => {
    for (const status of ["succeeded", "failed", "cancelled", "waiting_for_approval"] as const) {
      expect(classifyAgentRunRecovery({
        status,
        attemptCount: 0,
        maxAttempts: 3,
        leaseExpiresAt: null,
      }, now)).toBe("terminal");
    }
  });
});
