import { describe, expect, it } from "vitest";
import { deriveAgentWorkflowInvestigation, deriveAgentWorkflowRecoveryHistory } from "./agent-workflow-investigation";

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


describe("agent Workflow recovery history", () => {
  it("correlates immutable operator authorization with the current execution outcome", () => {
    const history = deriveAgentWorkflowRecoveryHistory({
      events: [{
        createdAt: now,
        actorNameSnapshot: "Workspace owner",
        metadata: {
          previousDispatchAttempts: 6,
          executionReplay: "deterministic_hook_reuse",
          idempotencyKey: "must-not-be-projected",
        },
      }],
      run: {
        status: "succeeded",
        finishedAt: new Date("2026-12-27T12:05:00.000Z"),
        errorCode: null,
        resultSummary: "Task completed with a validated result.",
        workflowRunId: "wrun-recovered",
        providerObservation: "completed",
      },
    });

    expect(history).toEqual([{
      requestedAt: now.toISOString(),
      requestedBy: "Workspace owner",
      previousDispatchAttempts: 6,
      executionReplay: "deterministic_hook_reuse",
      currentOutcome: "succeeded",
      outcomeAt: "2026-12-27T12:05:00.000Z",
      errorCode: null,
      resultSummary: "Task completed with a validated result.",
      workflowRunId: "wrun-recovered",
      providerObservation: "completed",
    }]);
    expect(JSON.stringify(history)).not.toContain("must-not-be-projected");
  });

  it("keeps a recovered dispatch pending distinct from agent execution success", () => {
    const history = deriveAgentWorkflowRecoveryHistory({
      events: [{ createdAt: now, metadata: { previousDispatchAttempts: 6 } }],
      run: {
        status: "queued",
        finishedAt: null,
        errorCode: null,
        resultSummary: null,
        workflowRunId: null,
        providerObservation: null,
      },
    });
    expect(history[0]).toMatchObject({
      currentOutcome: "queued",
      outcomeAt: null,
      workflowRunId: null,
      executionReplay: "unknown",
    });
  });

  it("ignores malformed audit timestamps and safely normalizes metadata", () => {
    const history = deriveAgentWorkflowRecoveryHistory({
      events: [
        { createdAt: "not-a-date", metadata: { previousDispatchAttempts: "6" } },
        { createdAt: now, metadata: { previousDispatchAttempts: -1 } },
      ],
      run: {
        status: "failed",
        finishedAt: "invalid",
        errorCode: "model_execution_failed",
        resultSummary: null,
        workflowRunId: "wrun-failed",
        providerObservation: "failed",
      },
    });
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      requestedBy: "Workspace operator",
      previousDispatchAttempts: 0,
      outcomeAt: null,
      currentOutcome: "failed",
    });
  });
});
