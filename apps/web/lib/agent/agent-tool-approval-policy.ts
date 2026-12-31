import { hashAutomationStepInput } from "./automation-execution";
import { getAgentCapabilityAccess } from "./agent-capability-policy";

export const AGENT_TOOL_APPROVAL_INPUT_LIMIT = 4_096;
export const AGENT_TOOL_APPROVAL_COMMENT_LIMIT = 2_000;
export const AGENT_TOOL_APPROVAL_DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
export const AGENT_TOOL_APPROVAL_MAX_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export type AgentToolApprovalDecision = "approved" | "rejected";
export type AgentToolApprovalStatus = "pending" | "approved" | "rejected" | "expired";

export function parseAgentToolApprovalInput(raw: string):
  | { valid: true; value: Record<string, unknown> }
  | { valid: false; reason: "too_large" | "invalid_json" | "not_object" | "not_serializable" } {
  if (typeof raw !== "string" || Buffer.byteLength(raw, "utf8") > AGENT_TOOL_APPROVAL_INPUT_LIMIT) {
    return { valid: false, reason: "too_large" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { valid: false, reason: "invalid_json" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { valid: false, reason: "not_object" };
  }
  try {
    const serialized = JSON.stringify(parsed);
    if (typeof serialized !== "string" || Buffer.byteLength(serialized, "utf8") > AGENT_TOOL_APPROVAL_INPUT_LIMIT) {
      return { valid: false, reason: "too_large" };
    }
    const normalized = JSON.parse(serialized);
    return { valid: true, value: normalized as Record<string, unknown> };
  } catch {
    return { valid: false, reason: "not_serializable" };
  }
}

export function hashAgentToolApprovalInput(input: {
  workspaceId: number;
  runId: number;
  toolCallId: string;
  toolName: string;
  actionId: string;
  actionVersion: number;
  input: Record<string, unknown>;
}): string {
  return hashAutomationStepInput(input);
}

export function evaluateAgentToolApprovalRequest(role: string, toolName: string) {
  const access = getAgentCapabilityAccess(role, toolName);
  if (!access.definition || access.reasonCode !== "approval_required"
    || !access.definition.approvalRequired
    || access.definition.approvalPolicy !== "independent_reviewer"
    || access.definition.status !== "available"
    || !access.definition.runtimeReady
    || access.definition.runtimeTool !== toolName) {
    return { allowed: false as const, reason: access.reason ?? "This action is not eligible for chat approval." };
  }
  return {
    allowed: true as const,
    actionId: access.definition.id,
    actionVersion: access.definition.version,
  };
}

export function canDecideAgentToolApproval(input: {
  role: string | null | undefined;
  actorUserId: string;
  requesterUserId: string | null | undefined;
}): boolean {
  return (input.role === "owner" || input.role === "admin" || input.role === "reviewer")
    && Boolean(input.requesterUserId)
    && input.requesterUserId !== input.actorUserId;
}

export function validateAgentToolApprovalExpiry(expiresAt: Date, now = new Date()): boolean {
  return Number.isFinite(expiresAt.getTime())
    && expiresAt.getTime() > now.getTime()
    && expiresAt.getTime() <= now.getTime() + AGENT_TOOL_APPROVAL_MAX_TTL_MS;
}

export function classifyAgentToolApproval(input: {
  status: AgentToolApprovalStatus;
  expiresAt: Date;
  inputHash: string;
  expectedInputHash: string;
  actionId: string;
  expectedActionId: string;
  actionVersion: number;
  expectedActionVersion: number;
  now?: Date;
}): "approved" | "rejected" | "pending" | "expired" | "binding_mismatch" {
  if (input.inputHash !== input.expectedInputHash
    || input.actionId !== input.expectedActionId
    || input.actionVersion !== input.expectedActionVersion) return "binding_mismatch";
  if (input.status === "expired" || input.expiresAt <= (input.now ?? new Date())) return "expired";
  return input.status;
}
