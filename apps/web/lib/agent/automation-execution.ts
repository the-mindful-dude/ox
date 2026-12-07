import { createHash } from "node:crypto";
import {
  getAutomationAction,
  type AutomationAutonomy,
  type AutomationWorkflow,
  type AutomationWorkflowStep,
} from "./automation-actions";

export interface AutomationStepIdentity {
  workspaceId: number;
  automationRunId: number;
  automationId: string;
  automationVersion: number;
  definitionDigest: string;
}

export interface AutomationStepRecordInput extends AutomationStepIdentity {
  stepId: string;
  stepOrder: number;
  actionId: string;
  actionVersion: number;
  actionClass: AutomationWorkflowStep["actionClass"];
  inputHash: string;
  inputSnapshot: Record<string, unknown>;
  approvalRequired: boolean;
  status: "pending" | "awaiting_approval" | "blocked";
  errorCode: string | null;
}

export interface AutomationApprovalBinding extends AutomationStepIdentity {
  stepId: string;
  actionId: string;
  actionVersion: number;
  inputHash: string;
}

export interface AutomationApprovalRecord extends AutomationApprovalBinding {
  decision: "approved" | "rejected";
  actorUserId: string;
  expiresAt: Date | null;
}

function canonicalize(value: unknown, seen = new Set<object>()): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value) ?? "null";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("automation_step_input_not_json");
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) throw new Error("automation_step_input_not_json");
    seen.add(value);
    const result = `[${value.map((entry) => canonicalize(entry, seen)).join(",")}]`;
    seen.delete(value);
    return result;
  }
  if (typeof value === "object" && value !== null) {
    if (seen.has(value)) throw new Error("automation_step_input_not_json");
    seen.add(value);
    const record = value as Record<string, unknown>;
    const entries = Object.keys(record).sort().map((key) => {
      const nested = canonicalize(record[key], seen);
      return `${JSON.stringify(key)}:${nested}`;
    });
    seen.delete(value);
    return `{${entries.join(",")}}`;
  }
  throw new Error("automation_step_input_not_json");
}

export function hashAutomationStepInput(value: unknown): string {
  return createHash("sha256").update(canonicalize(value)).digest("hex");
}

/**
 * Materialize exact, immutable workflow inputs for one automation run.
 * There is deliberately no model-generated input path here. Steps are pending only when a reviewed adapter is registered; all other
 * non-approval actions remain blocked.
 */
export function buildAutomationStepRecords(input: {
  identity: AutomationStepIdentity;
  workflow: AutomationWorkflow;
}): AutomationStepRecordInput[] {
  const { identity, workflow } = input;
  if (!Number.isSafeInteger(identity.workspaceId) || identity.workspaceId <= 0
    || !Number.isSafeInteger(identity.automationRunId) || identity.automationRunId <= 0
    || !identity.automationId
    || !Number.isSafeInteger(identity.automationVersion) || identity.automationVersion < 1
    || !/^[a-f0-9]{64}$/.test(identity.definitionDigest)) {
    throw new Error("automation_step_identity_invalid");
  }

  return workflow.steps.map((step, stepOrder) => {
    const action = getAutomationAction(step.actionId);
    if (!action || action.status !== "available" || action.version !== step.actionVersion
      || action.actionClass !== step.actionClass) {
      throw new Error("automation_step_action_invalid");
    }
    const inputSnapshot = structuredClone(step.input);
    const inputHash = hashAutomationStepInput({
      workspaceId: identity.workspaceId,
      automationRunId: identity.automationRunId,
      automationId: identity.automationId,
      automationVersion: identity.automationVersion,
      definitionDigest: identity.definitionDigest,
      stepId: step.id,
      actionId: step.actionId,
      actionVersion: step.actionVersion,
      actionClass: step.actionClass,
      input: inputSnapshot,
    });
    return {
      ...identity,
      stepId: step.id,
      stepOrder,
      actionId: step.actionId,
      actionVersion: step.actionVersion,
      actionClass: step.actionClass,
      inputHash,
      inputSnapshot,
      approvalRequired: step.approvalRequired,
      status: step.approvalRequired ? "awaiting_approval" as const : action.runtimeReady ? "pending" as const : "blocked" as const,
      errorCode: step.approvalRequired || action.runtimeReady ? null : "runtime_adapter_unavailable" as const,
    };
  });
}

export function isAutomationApprovalBoundToStep(
  approval: AutomationApprovalRecord | null | undefined,
  expected: AutomationApprovalBinding,
  now = new Date(),
): boolean {
  if (!approval || approval.decision !== "approved" || !approval.actorUserId.trim()) return false;
  const fields: (keyof AutomationApprovalBinding)[] = [
    "workspaceId", "automationRunId", "automationId", "automationVersion",
    "definitionDigest", "stepId", "actionId", "actionVersion", "inputHash",
  ];
  if (fields.some((field) => approval[field] !== expected[field])) return false;
  return approval.expiresAt === null || approval.expiresAt.getTime() > now.getTime();
}

export function canApproveAutomationStep(input: {
  role: string | null | undefined;
  actorUserId: string;
  requesterUserId: string | null | undefined;
}): boolean {
  return (input.role === "owner" || input.role === "admin")
    && Boolean(input.requesterUserId)
    && input.requesterUserId !== input.actorUserId;
}

export type AutomationStepExecutionReadiness =
  | { status: "ready"; input: Record<string, unknown> }
  | { status: "awaiting_approval"; reason: "approval_required" }
  | { status: "blocked"; reason: "adapter_unavailable" | "approval_binding_mismatch" | "action_unavailable" | "input_hash_mismatch" }
  | { status: "terminal"; reason: "step_already_finished" };

/**
 * The execution gate is independent from workflow-definition validation.
 * A registered adapter is supplied by trusted server code, never by a model
 * or a persisted workflow payload.
 */
export function evaluateAutomationStepReadiness(input: {
  step: AutomationStepRecordInput;
  autonomy: AutomationAutonomy;
  adapterRegistered: boolean;
  approval?: AutomationApprovalRecord | null;
  now?: Date;
}): AutomationStepExecutionReadiness {
  const { step, autonomy, adapterRegistered, approval, now = new Date() } = input;
  const action = getAutomationAction(step.actionId);
  if (!action || action.status !== "available" || action.version !== step.actionVersion
    || action.actionClass !== step.actionClass || !action.allowedAutonomy.includes(autonomy)) {
    return { status: "blocked", reason: "action_unavailable" };
  }
  const expectedHash = hashAutomationStepInput({
    workspaceId: step.workspaceId,
    automationRunId: step.automationRunId,
    automationId: step.automationId,
    automationVersion: step.automationVersion,
    definitionDigest: step.definitionDigest,
    stepId: step.stepId,
    actionId: step.actionId,
    actionVersion: step.actionVersion,
    actionClass: step.actionClass,
    input: step.inputSnapshot,
  });
  if (expectedHash !== step.inputHash) return { status: "blocked", reason: "input_hash_mismatch" };

  if (step.approvalRequired && !isAutomationApprovalBoundToStep(approval, step, now)) {
    return approval ? { status: "blocked", reason: "approval_binding_mismatch" } : { status: "awaiting_approval", reason: "approval_required" };
  }
  if (!adapterRegistered || !action.runtimeReady || !action.runtimeTool || action.actionClass === "external_write") {
    return { status: "blocked", reason: "adapter_unavailable" };
  }
  return { status: "ready", input: structuredClone(step.inputSnapshot) };
}
