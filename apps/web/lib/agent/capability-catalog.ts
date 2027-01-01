import { AGENT_TOOL_DEFINITIONS } from "./tool-registry";
import { evaluateAgentToolAccess, type AgentAutonomyMode } from "./agent-operating-policy";
import { getAgentCapabilityAccess } from "./agent-capability-policy";

export type AgentCapabilityAvailability =
  | "available"
  | "approval_required"
  | "autonomy_restricted"
  | "restricted";

export function getAgentCapabilityCatalog(role: string, autonomyMode: AgentAutonomyMode = "prepare") {
  return AGENT_TOOL_DEFINITIONS.map(({ function: definition }) => {
    const access = evaluateAgentToolAccess(role, autonomyMode, definition.name);
    const contract = getAgentCapabilityAccess(role, definition.name);
    if (!contract.action || !contract.definition) {
      throw new Error(`Agent capability ${definition.name} has no available action contract.`);
    }

    const reasonCode = access.allowed ? null : access.reasonCode;
    const availability: AgentCapabilityAvailability = access.allowed
      ? "available"
      : reasonCode === "approval_required"
        ? "approval_required"
        : reasonCode === "autonomy_restricted"
          ? "autonomy_restricted"
          : "restricted";

    return {
      id: definition.name,
      actionId: contract.definition.id,
      actionVersion: contract.definition.version,
      name: definition.name.replaceAll("_", " "),
      description: definition.description,
      category: contract.definition.id.startsWith("research.") ? "research" as const : "content" as const,
      action: contract.action,
      availability,
      available: access.allowed,
      modelVisible: access.allowed || reasonCode === "approval_required",
      proposalAvailable: reasonCode === "approval_required" && autonomyMode === "prepare",
      autonomyMode,
      reason: access.allowed ? null : access.reason,
      approvalRequired: contract.definition.approvalRequired || contract.definition.approvalPolicy !== "none",
      approvalPolicy: contract.definition.approvalPolicy,
      idempotencyPolicy: contract.definition.idempotencyPolicy,
      timeoutMs: contract.definition.timeoutMs,
      parameters: definition.parameters,
    };
  });
}
