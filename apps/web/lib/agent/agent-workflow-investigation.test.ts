import { describe, expect, it } from "vitest";
import { deriveAgentWorkflowInvestigation } from "./agent-workflow-investigation";

const now = new Date("2026-12-27T12:00:00.000Z");

describe("agent Workflow investigation", () => {
  it("uses persisted model, tool and checkpoint events as execution evidence", () => {
    const result = deriveAgentWorkflowInvestigation({
      runStatus: "running",
      workflowRunId: "wrun-1",
      providerObservation: "not_found",
      providerCheckedAt: now,
      leaseExpiresAt: new Date("2026-12-27T11:00:00.000Z"),
      now,
      events: [
        { sequence: 1, eventType: "run.started", createdAt: now },
        { sequence: 2, eventType: "model.request.started", createdAt: now },
        { sequence: 3, eventType: "tool.call.succeeded", createdAt: now },
        { sequence: 4, eventType: "checkpoint.persisted", createdAt: now },
      ],
    });
    expect(result).toMatchObject({
      classification: "provider_history_unavailable",
      executionEvidence: "checkpoint",
      eventEvidence: { total: 4, modelEvents: 1, toolEvents: 1, checkpointEvents: 1 },
      lease: { state: "expired" },
      recovery: { automaticReplay: false },
    });
    expect(result.recovery.action).toContain("retention");
  });

  it("does not recommend replay while the provider still reports running", () => {
    const result = deriveAgentWorkflowInvestigation({
      runStatus: "running",
      workflowRunId: "wrun-2",
      providerObservation: "running",
      providerCheckedAt: now,
      leaseExpiresAt: new Date("2026-12-27T12:05:00.000Z"),
      now,
      events: [],
    });
    expect(result).toMatchObject({
      classification: "provider_still_running",
      executionEvidence: "none",
      lease: { state: "active" },
      recovery: { automaticReplay: false },
    });
    expect(result.recovery.action).toContain("Wait");
  });

  it("distinguishes provider completion without an agent result from success", () => {
    const result = deriveAgentWorkflowInvestigation({
      runStatus: "running",
      workflowRunId: "wrun-3",
      providerObservation: "completed_without_agent_result",
      providerCheckedAt: now,
      leaseExpiresAt: null,
      now,
      events: [{ sequence: 1, eventType: "tool.call.succeeded", createdAt: now }],
    });
    expect(result.classification).toBe("workflow_completed_without_agent_result");
    expect(result.executionEvidence).toBe("tool_activity");
    expect(result.recovery.automaticReplay).toBe(false);
  });

  it("surfaces operator dispatch recovery only when the persisted read model authorizes it", () => {
    const eligible = deriveAgentWorkflowInvestigation({
      runStatus: "failed",
      workflowRunId: null,
      providerObservation: null,
      providerCheckedAt: null,
      leaseExpiresAt: null,
      dispatchRecoveryEligible: true,
      now,
      events: [{ sequence: 2, eventType: "run.failed", createdAt: now }],
    });
    expect(eligible).toMatchObject({
      classification: "dispatch_recovery_available",
      recovery: { automaticReplay: false, operatorDispatchRetryEligible: true },
    });
    expect(eligible.recovery.action).toContain("deterministic 30-day Workflow hook token");

    const ineligible = deriveAgentWorkflowInvestigation({
      runStatus: "failed",
      workflowRunId: null,
      providerObservation: null,
      providerCheckedAt: null,
      leaseExpiresAt: null,
      dispatchRecoveryEligible: false,
      now,
      events: [],
    });
    expect(ineligible.classification).toBe("locally_settled");
    expect(ineligible.recovery.operatorDispatchRetryEligible).toBe(false);
  });

  it("keeps approval-waiting runs inside the approval workflow", () => {
    const result = deriveAgentWorkflowInvestigation({
      runStatus: "waiting_for_approval",
      workflowRunId: "wrun-approval",
      providerObservation: "running",
      providerCheckedAt: now,
      leaseExpiresAt: null,
      now,
      events: [],
    });
    expect(result.classification).toBe("awaiting_approval");
    expect(result.recovery.action).toContain("approval");
    expect(result.recovery.automaticReplay).toBe(false);
  });

  it("does not recommend recovery for a locally settled run", () => {
    const result = deriveAgentWorkflowInvestigation({
      runStatus: "failed",
      workflowRunId: "wrun-4",
      providerObservation: "running",
      providerCheckedAt: now,
      leaseExpiresAt: null,
      now,
      events: [{ sequence: 1, eventType: "run.failed", createdAt: now }],
    });
    expect(result).toMatchObject({
      classification: "locally_settled",
      executionEvidence: "terminal_event",
      lease: { state: "not_applicable" },
    });
  });
});
