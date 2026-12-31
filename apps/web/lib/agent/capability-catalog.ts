import { AGENT_TOOL_DEFINITIONS } from "./tool-registry";
import { getAgentCapabilityAccess } from "./agent-capability-policy";

export function getAgentCapabilityCatalog(role: string) {
  return AGENT_TOOL_DEFINITIONS.map(({ function: definition }) => {
    const access = getAgentCapabilityAccess(role, definition.name);
    if (!access.action || !access.definition) {
      throw new Error(`Agent capability ${definition.name} has no available action contract.`);
    }
    const action = access.action;
    const contract = access.definition;
    const availability = access.allowed
      ? "available" as const
      : access.reasonCode === "approval_required"
        ? "approval_required" as const
        : "restricted" as const;
    return {
      id: definition.name,
      actionId: contract.id,
      actionVersion: contract.version,
      name: definition.name.replaceAll("_", " "),
      description: definition.description,
      category: contract.id.startsWith("research.") ? "research" as const : "content" as const,
      action,
      availability,
      available: access.allowed,
      reason: access.reason,
      approvalRequired: contract.approvalRequired || contract.approvalPolicy !== "none",
      approvalPolicy: contract.approvalPolicy,
      idempotencyPolicy: contract.idempotencyPolicy,
      timeoutMs: contract.timeoutMs,
      parameters: definition.parameters,
    };
  });
}
