import { AGENT_TOOL_DEFINITIONS } from "./tool-registry";
import { evaluateAgentToolAccess, type AgentAutonomyMode } from "./agent-operating-policy";

export type AgentCapabilityAvailability =
  | "available"
  | "approval_required"
  | "autonomy_restricted"
  | "restricted";

export function getAgentCapabilityCatalog(role: string, autonomyMode: AgentAutonomyMode = "prepare") {
  return AGENT_TOOL_DEFINITIONS.map(({ function: definition }) => {
    const access = evaluateAgentToolAccess(role, autonomyMode, definition.name);
    const policy = access.allowed
      ? null
      : access.reasonCode;
    const availability: AgentCapabilityAvailability = access.allowed
      ? "available"
      : policy === "approval_required"
        ? "approval_required"
        : policy === "autonomy_restricted"
          ? "autonomy_restricted"
          : "restricted";
    const action = access.allowed
      ? access.action
      : policy === "approval_required" || policy === "autonomy_restricted"
        ? "workspace_write" as const
        : null;

    return {
      id: definition.name,
      name: definition.name.replaceAll("_", " "),
      description: definition.description,
      category: definition.name.startsWith("research_") ? "research" as const : "content" as const,
      action,
      availability,
      available: access.allowed,
      modelVisible: access.allowed || policy === "approval_required",
      proposalAvailable: policy === "approval_required" && autonomyMode === "prepare",
      autonomyMode,
      reason: access.allowed ? null : access.reason,
      approvalRequired: definition.name !== "research_search_saved_evidence",
      parameters: definition.parameters,
    };
  });
}
