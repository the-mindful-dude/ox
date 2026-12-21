import { describe, expect, it } from "vitest";
import { buildAutomationRunTimeline } from "./automation-run-timeline";

const step = {
  stepId: "step-alpha", stepOrder: 0, actionId: "research.search_saved_evidence",
  actionVersion: 1, actionClass: "read", inputHash: "abcdef0123456789abcdef0123456789",
  approvalRequired: false, status: "succeeded", attemptCount: 2, errorCode: null,
  createdAt: "2026-12-13T10:00:00.000Z", startedAt: "2026-12-13T10:00:02.000Z",
  completedAt: "2026-12-13T10:00:08.000Z", updatedAt: "2026-12-13T10:00:08.000Z",
};

describe("buildAutomationRunTimeline", () => {
  it("merges signal, dispatch, agent, step, approval and checkpoint records chronologically", () => {
    const timeline = buildAutomationRunTimeline({
      signal: { eventType: "automation.manual_requested", triggerType: "manual", status: "matched", receivedAt: "2026-12-13T09:59:59.000Z" },
      dispatches: [{
        id: 9, status: "dispatched", attemptCount: 1, maxAttempts: 5, lastErrorCode: null,
        createdAt: "2026-12-13T10:00:00.500Z", claimedAt: "2026-12-13T10:00:00.750Z", dispatchedAt: "2026-12-13T10:00:01.000Z", deadLetteredAt: null,
      }],
      events: [{ sequence: 3, eventType: "run.started", payload: null, createdAt: "2026-12-13T10:00:01.500Z" }],
      steps: [step],
      approvals: [{ stepId: "step-alpha", actionId: step.actionId, decision: "approved", comment: "Reviewed", expiresAt: null, createdAt: "2026-12-13T10:00:03.000Z" }],
      checkpoints: [{ stepId: "step-alpha", outcome: "succeeded", errorCode: null, createdAt: "2026-12-13T10:00:08.500Z" }],
    });
    expect(timeline.map((item) => item.kind)).toEqual(["signal", "step", "dispatch", "dispatch", "dispatch", "agent", "step", "approval", "step", "checkpoint"]);
    expect(timeline.filter((item) => item.kind === "dispatch").map((item) => item.label)).toEqual(["Dispatch queued", "Dispatch claimed", "Dispatch handed off"]);
    expect(timeline.map((item) => Date.parse(item.at))).toEqual([...timeline.map((item) => Date.parse(item.at))].sort((a, b) => a - b));
    expect(timeline.find((item) => item.label.includes("planned"))?.label).toContain("planned");
    expect(timeline.find((item) => item.kind === "approval")?.label).toContain("approved");
    expect(timeline.find((item) => item.kind === "checkpoint")?.label).toContain("Checkpoint succeeded");
  });

  it("bounds approval comments and excludes raw step input/output or trace secrets", () => {
    const timeline = buildAutomationRunTimeline({
      steps: [{ ...step, status: "failed", errorCode: "adapter_failed" }],
      approvals: [{ stepId: "step-alpha", actionId: step.actionId, decision: "rejected", comment: "x".repeat(500), expiresAt: null, createdAt: "2026-12-13T10:00:09.000Z" }],
      checkpoints: [{ stepId: "step-alpha", outcome: "failed", errorCode: "adapter_failed", createdAt: "2026-12-13T10:00:10.000Z" }],
    });
    const serialized = JSON.stringify(timeline);
    expect(serialized).not.toContain("inputSnapshot");
    expect(serialized).not.toContain("output");
    expect(serialized).not.toContain("correlationId");
    expect(timeline.find((item) => item.kind === "approval")?.detail?.length).toBeLessThanOrEqual(160);
    expect(serialized).toContain("abcdef012345");
    expect(serialized).toContain("adapter_failed");
  });

  it("keeps queued, claimed, handed-off and dead-letter transitions distinct", () => {
    const timeline = buildAutomationRunTimeline({
      dispatches: [{
        id: 21, status: "dead_lettered", attemptCount: 5, maxAttempts: 5,
        lastErrorCode: "workflow_handoff_failed",
        createdAt: "2026-12-13T10:00:00.000Z",
        claimedAt: "2026-12-13T10:00:01.000Z",
        dispatchedAt: "2026-12-13T10:00:02.000Z",
        deadLetteredAt: "2026-12-13T10:00:09.000Z",
      }],
    });
    expect(timeline.map((item) => item.label)).toEqual([
      "Dispatch queued", "Dispatch claimed", "Dispatch handed off", "Dispatch dead-lettered",
    ]);
    expect(timeline[3].detail).toContain("workflow_handoff_failed");
  });

  it("ignores malformed timestamps and preserves deterministic insertion order for ties", () => {
    const timeline = buildAutomationRunTimeline({
      events: [
        { sequence: 2, eventType: "run.finished", payload: null, createdAt: "invalid-date" },
        { sequence: 1, eventType: "run.started", payload: null, createdAt: "2026-12-13T10:00:00.000Z" },
      ],
      steps: [{ ...step, createdAt: "2026-12-13T10:00:00.000Z", startedAt: null, completedAt: null, updatedAt: "2026-12-13T10:00:00.000Z", status: "pending" }],
    });
    expect(timeline).toHaveLength(2);
    expect(timeline[0].key).toBe("agent-1");
    expect(timeline[1].key).toBe("step-step-alpha-created");
  });
});
