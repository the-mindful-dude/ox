import { describe, expect, it } from "vitest";
import { deriveAutomationWorkerAlertSignals, getAutomationWorkerAlertPolicy, planAutomationWorkerAlertTransition } from "./automation-worker-alert-policy";

describe("automation worker alert policy", () => {
  it("uses bounded defaults and rejects out-of-range configuration", () => {
    expect(getAutomationWorkerAlertPolicy({}).dispatchQueueAgeSeconds).toBe(900);
    expect(getAutomationWorkerAlertPolicy({ AUTOMATION_DISPATCH_QUEUE_AGE_ALERT_SECONDS: "60" }).dispatchQueueAgeSeconds).toBe(60);
    expect(getAutomationWorkerAlertPolicy({ AUTOMATION_DISPATCH_QUEUE_AGE_ALERT_SECONDS: "59" }).dispatchQueueAgeSeconds).toBe(900);
    expect(getAutomationWorkerAlertPolicy({ AUTOMATION_STEP_QUEUE_AGE_ALERT_SECONDS: "604801" }).stepQueueAgeSeconds).toBe(1800);
    expect(getAutomationWorkerAlertPolicy({ AUTOMATION_DISPATCH_DEAD_LETTER_ALERT_THRESHOLD: "0" }).deadLetterThreshold).toBe(1);
  });

  it("raises alerts only when queue conditions cross their thresholds", () => {
    const policy = getAutomationWorkerAlertPolicy({});
    expect(deriveAutomationWorkerAlertSignals({
      workerStatus: "healthy",
      dispatch: { due: 2, oldest_due_age_seconds: 899, stale_claims: 0, dead_lettered: 0 },
      steps: { pending: 3, oldest_pending_age_seconds: 1799, stale_leases: 0 },
      policy,
    })).toEqual([]);
    const signals = deriveAutomationWorkerAlertSignals({
      workerStatus: "healthy",
      dispatch: { due: 2, oldest_due_age_seconds: 3600, stale_claims: 1, dead_lettered: 2 },
      steps: { pending: 3, oldest_pending_age_seconds: 1800, stale_leases: 1 },
      policy,
    });
    expect(signals.map((signal) => signal.key)).toEqual([
      "dispatch_queue_age", "step_queue_age", "stale_dispatch_claims", "expired_step_leases", "dead_lettered_dispatches",
    ]);
    expect(signals.find((signal) => signal.key === "dispatch_queue_age")?.severity).toBe("critical");
  });

  it("maps degraded worker states into actionable alerts but ignores unobserved and running", () => {
    const base = { dispatch: {}, steps: {}, policy: getAutomationWorkerAlertPolicy({}) };
    expect(deriveAutomationWorkerAlertSignals({ ...base, workerStatus: "unobserved" })).toEqual([]);
    expect(deriveAutomationWorkerAlertSignals({ ...base, workerStatus: "running" })).toEqual([]);
    expect(deriveAutomationWorkerAlertSignals({ ...base, workerStatus: "degraded" })[0]?.severity).toBe("warning");
    expect(deriveAutomationWorkerAlertSignals({ ...base, workerStatus: "overdue" })[0]?.severity).toBe("critical");
  });
});

describe("automation worker alert transitions", () => {
  it("opens once, updates while active, reopens after recovery, and resolves once", () => {
    expect(planAutomationWorkerAlertTransition(null, true)).toBe("open");
    expect(planAutomationWorkerAlertTransition("active", true)).toBe("update");
    expect(planAutomationWorkerAlertTransition("active", false)).toBe("recover");
    expect(planAutomationWorkerAlertTransition("resolved", false)).toBe("unchanged");
    expect(planAutomationWorkerAlertTransition("resolved", true)).toBe("reopen");
  });
});
