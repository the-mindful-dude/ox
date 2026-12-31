import { AGENT_TOOL_DEFINITIONS } from "./tool-registry";
import { getAgentCapabilityAccess } from "./agent-capability-policy";

export function getAgentCapabilityCatalog(role: string) {
  return AGENT_TOOL_DEFINITIONS.map(({ function: definition }) => {
    const access = getAgentCapabilityAccess(role, definition.name);
    if (!access.action) throw new Error(`Agent capability ${definition.name} has no authorization classification.`);
    const action = access.action;
    const available = access.allowed;
    return {
      id: definition.name,
      name: definition.name.replaceAll("_", " "),
      description: definition.description,
      category: definition.name.startsWith("research_") ? "research" as const : "content" as const,
      action,
      available,
      reason: access.reason,
      parameters: definition.parameters,
    };
  });
}
