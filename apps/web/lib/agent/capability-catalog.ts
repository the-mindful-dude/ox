import { AGENT_TOOL_DEFINITIONS } from "./tool-registry";

const WRITE_ROLES = new Set(["owner", "admin", "editor"]);

export function getAgentCapabilityCatalog(role: string) {
  const canWrite = WRITE_ROLES.has(role);
  return AGENT_TOOL_DEFINITIONS.map(({ function: definition }) => {
    const action = definition.name === "research_search_saved_evidence" ? "read" as const : "workspace_write" as const;
    const available = action === "read" || canWrite;
    return {
      id: definition.name,
      name: definition.name.replaceAll("_", " "),
      description: definition.description,
      category: definition.name.startsWith("research_") ? "research" as const : "content" as const,
      action,
      available,
      reason: available ? null : "Your workspace role can inspect agent capabilities but cannot create or modify workspace records.",
      parameters: definition.parameters,
    };
  });
}
