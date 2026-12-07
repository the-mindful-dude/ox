import { describe, expect, it } from "vitest";
import { getAutomationAction, validateAutomationWorkflow } from "./automation-actions";
import {
  buildAutomationStepRecords,
  canApproveAutomationStep,
  evaluateAutomationStepReadiness,
  hashAutomationStepInput,
  isAutomationApprovalBoundToStep,
  type AutomationApprovalRecord,
} from "./automation-execution";

const identity = {
  workspaceId: 42,
  automationRunId: 9001,
  automationId: "automation-1",
  automationVersion: 4,
  definitionDigest: "a".repeat(64),
};

const action = getAutomationAction("research.search_saved_evidence")!;
const workflow = validateAutomationWorkflow({
  version: 1,
  steps: [{
    id: "search",
    actionId: action.id,
    actionVersion: action.version,
    actionClass: action.actionClass,
    input: { query: "release notes", limit: 3 },
    approvalRequired: action.approvalRequired,
    timeoutMs: action.timeoutMs,
  }],
}, "observe");

if (!workflow.valid) throw new Error("Test workflow is invalid");
const [step] = buildAutomationStepRecords({ identity, workflow: workflow.value });

const approval: AutomationApprovalRecord = {
  ...identity,
  stepId: step.stepId,
  actionId: step.actionId,
  actionVersion: step.actionVersion,
  inputHash: step.inputHash,
  decision: "approved",
  actorUserId: "reviewer-1",
  expiresAt: null,
};

describe("deterministic automation step execution contracts", () => {
  it("hashes JSON input deterministically regardless of object key order", () => {
    expect(hashAutomationStepInput({ z: 1, nested: { b: true, a: "x" } }))
      .toBe(hashAutomationStepInput({ nested: { a: "x", b: true }, z: 1 }));
    expect(hashAutomationStepInput({ query: "a" })).not.toBe(hashAutomationStepInput({ query: "b" }));
  });

  it("rejects non-JSON values and circular input instead of creating ambiguous hashes", () => {
    expect(() => hashAutomationStepInput({ value: undefined })).toThrow("automation_step_input_not_json");
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => hashAutomationStepInput(circular)).toThrow("automation_step_input_not_json");
  });

  it("persists the exact configured input and binds its hash to workspace, run and version", () => {
    expect(step).toMatchObject({
      ...identity,
      stepId: "search",
      stepOrder: 0,
      actionId: "research.search_saved_evidence",
      inputSnapshot: { query: "release notes", limit: 3 },
      status: "pending",
      errorCode: null,
    });
    const anotherWorkspace = buildAutomationStepRecords({
      identity: { ...identity, workspaceId: 43 },
      workflow: workflow.value,
    })[0];
    expect(anotherWorkspace.inputHash).not.toBe(step.inputHash);
    expect(buildAutomationStepRecords({
      identity,
      workflow: { version: 1, steps: [] },
    })).toEqual([]);
  });

  it("requires the trusted runtime registry to confirm the exact adapter", () => {
    expect(evaluateAutomationStepReadiness({
      step, autonomy: "observe", adapterRegistered: false,
    })).toEqual({ status: "blocked", reason: "adapter_unavailable" });
    expect(evaluateAutomationStepReadiness({
      step, autonomy: "observe", adapterRegistered: true,
    })).toEqual({ status: "ready", input: { query: "release notes", limit: 3 } });
  });

  it("rejects a changed saved input before considering adapter readiness", () => {
    expect(evaluateAutomationStepReadiness({
      step: { ...step, inputSnapshot: { query: "tampered" } },
      autonomy: "observe",
      adapterRegistered: true,
    })).toEqual({ status: "blocked", reason: "input_hash_mismatch" });
  });

  it("binds approvals to the exact workspace, run, version, action and input hash", () => {
    expect(isAutomationApprovalBoundToStep(approval, step)).toBe(true);
    expect(isAutomationApprovalBoundToStep(approval, { ...step, workspaceId: 7 })).toBe(false);
    expect(isAutomationApprovalBoundToStep(approval, { ...step, automationVersion: 5 })).toBe(false);
    expect(isAutomationApprovalBoundToStep(approval, { ...step, inputHash: "b".repeat(64) })).toBe(false);
    expect(isAutomationApprovalBoundToStep({ ...approval, decision: "rejected" }, step)).toBe(false);
  });

  it("rejects expired or actorless approvals", () => {
    expect(isAutomationApprovalBoundToStep({
      ...approval, expiresAt: new Date(Date.now() - 1000),
    }, step)).toBe(false);
    expect(isAutomationApprovalBoundToStep({
      ...approval, actorUserId: " ",
    }, step)).toBe(false);
  });

  it("requires an owner/admin other than the run requester to approve", () => {
    expect(canApproveAutomationStep({ role: "owner", actorUserId: "admin-2", requesterUserId: "owner-1" })).toBe(true);
    expect(canApproveAutomationStep({ role: "admin", actorUserId: "admin-2", requesterUserId: "owner-1" })).toBe(true);
    expect(canApproveAutomationStep({ role: "editor", actorUserId: "editor-2", requesterUserId: "owner-1" })).toBe(false);
    expect(canApproveAutomationStep({ role: "owner", actorUserId: "owner-1", requesterUserId: "owner-1" })).toBe(false);
    expect(canApproveAutomationStep({ role: "owner", actorUserId: "owner-1", requesterUserId: null })).toBe(false);
  });

  it("requires an exact, unexpired approval before a protected action can become ready", () => {
    const protectedStep = { ...step, approvalRequired: true, status: "awaiting_approval" as const };
    expect(evaluateAutomationStepReadiness({
      step: protectedStep, autonomy: "observe", adapterRegistered: false,
    })).toEqual({ status: "awaiting_approval", reason: "approval_required" });
    expect(evaluateAutomationStepReadiness({
      step: protectedStep, autonomy: "observe", adapterRegistered: false,
      approval: { ...approval, inputHash: "b".repeat(64) },
    })).toEqual({ status: "blocked", reason: "approval_binding_mismatch" });
    expect(evaluateAutomationStepReadiness({
      step: protectedStep, autonomy: "observe", adapterRegistered: true,
      approval: { ...approval, expiresAt: new Date(Date.now() - 1000) },
    })).toEqual({ status: "blocked", reason: "approval_binding_mismatch" });
    expect(evaluateAutomationStepReadiness({
      step: protectedStep, autonomy: "observe", adapterRegistered: false,
      approval,
    })).toEqual({ status: "blocked", reason: "adapter_unavailable" });
  });

  it("does not permit external-write actions through the step readiness gate", () => {
    const reserved = getAutomationAction("publishing.publish_content")!;
    const candidate = {
      ...step,
      actionId: reserved.id,
      actionVersion: reserved.version,
      actionClass: reserved.actionClass,
      inputSnapshot: { contentId: "draft-1" },
      inputHash: hashAutomationStepInput({
        ...identity,
        stepId: "search",
        actionId: reserved.id,
        actionVersion: reserved.version,
        actionClass: reserved.actionClass,
        input: { contentId: "draft-1" },
      }),
    };
    expect(evaluateAutomationStepReadiness({
      step: candidate,
      autonomy: "prepare",
      adapterRegistered: true,
    })).toEqual({ status: "blocked", reason: "action_unavailable" });
  });
});
