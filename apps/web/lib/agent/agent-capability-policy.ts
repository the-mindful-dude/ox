import { getAutomationAction, listAutomationActions, type AutomationActionDefinition } from "./automation-actions";
import { capabilitiesForAutomationRole } from "./automation-policy";

export type AgentCapabilityAction = "read" | "workspace_write";
export type AgentWorkspaceRole = "owner" | "admin" | "editor" | "reviewer" | "member" | "viewer";

function findAgentAction(name: string): AutomationActionDefinition | null {
  return listAutomationActions().find((action) =>
    action.runtimeTool === name && action.status === "available" && action.runtimeReady,
  ) ?? null;
}

/** Chat tools resolve to the same versioned action definition used by automation. */
export function getAgentCapabilityAction(name: string): AgentCapabilityAction | null {
  const definition = findAgentAction(name);
  if (!definition) return null;
  if (definition.actionClass === "read") return "read";
  if (definition.actionClass === "workspace_write") return "workspace_write";
  return null;
}

export function isAgentWorkspaceRole(role: string): role is AgentWorkspaceRole {
  return ["owner", "admin", "editor", "reviewer", "member", "viewer"].includes(role);
}

export function getAgentCapabilityAccess(role: string, name: string): {
  action: AgentCapabilityAction | null;
  definition: AutomationActionDefinition | null;
  allowed: boolean;
  reason: string | null;
} {
  const definition = findAgentAction(name);
  const action = getAgentCapabilityAction(name);
  if (!definition || !action) {
    return {
      action: null,
      definition: null,
      allowed: false,
      reason: "This capability is not registered as an available server runtime action.",
    };
  }
  if (!isAgentWorkspaceRole(role)) {
    return {
      action,
      definition,
      allowed: false,
      reason: "The workspace role could not be verified; access is denied.",
    };
  }
  const capabilities = capabilitiesForAutomationRole(role);
  const missing = definition.requiredCapabilities.filter((capability) => !capabilities.includes(capability));
  if (missing.length) {
    return {
      action,
      definition,
      allowed: false,
      reason: `The workspace role lacks the required capability: ${missing.join(", ")}.`,
    };
  }
  return { action, definition, allowed: true, reason: null };
}
