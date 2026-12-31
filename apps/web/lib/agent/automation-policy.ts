import {
  getAutomationAction,
  type AutomationActionDefinition,
  type AutomationAutonomy,
  type AutomationCapability,
} from "./automation-actions";

export type AutomationWorkspaceRole = "owner" | "admin" | "editor" | "reviewer" | "member" | "viewer";

const ROLE_CAPABILITIES: Record<AutomationWorkspaceRole, readonly AutomationCapability[]> = {
  owner: ["research.read", "research.write", "content.read", "content.write", "publishing.write"],
  admin: ["research.read", "research.write", "content.read", "content.write", "publishing.write"],
  editor: ["research.read", "research.write", "content.read", "content.write"],
  reviewer: ["research.read", "content.read"],
  member: ["research.read", "content.read"],
  viewer: ["research.read", "content.read"],
};

export function capabilitiesForAutomationRole(role: string | null | undefined): AutomationCapability[] {
  if (!role || !(role in ROLE_CAPABILITIES)) return [];
  return [...ROLE_CAPABILITIES[role as AutomationWorkspaceRole]];
}

export type AutomationActionPolicyDecision =
  | { allowed: true; action: AutomationActionDefinition; requiredCapabilities: AutomationCapability[] }
  | {
      allowed: false;
      reason:
        | "action_unavailable"
        | "runtime_adapter_unavailable"
        | "autonomy_restricted"
        | "autonomy_not_allowed"
        | "capability_missing"
        | "approval_required"
        | "approval_policy_unavailable"
        | "external_write_disabled"
        | "unsafe_idempotency_policy";
      missingCapabilities?: AutomationCapability[];
    };

/**
 * One policy evaluator for definition-time and execution-time decisions.
 * It deliberately does not grant external writes: provider delivery has its
 * own approval, credential and uncertain-outcome controls outside automation.
 */
export function evaluateAutomationActionPolicy(input: {
  actionId: string;
  autonomy: AutomationAutonomy;
  role?: string | null;
  capabilities?: readonly AutomationCapability[];
  approvalGranted?: boolean;
  adapterRegistered?: boolean;
}): AutomationActionPolicyDecision {
  const action = getAutomationAction(input.actionId);
  if (!action || action.status !== "available") return { allowed: false, reason: "action_unavailable" };
  if (!action.runtimeReady || !action.runtimeTool || input.adapterRegistered === false) {
    return { allowed: false, reason: "runtime_adapter_unavailable" };
  }
  if (input.autonomy === "restricted") return { allowed: false, reason: "autonomy_restricted" };
  if (!action.allowedAutonomy.includes(input.autonomy)) return { allowed: false, reason: "autonomy_not_allowed" };

  const capabilities = input.capabilities ?? capabilitiesForAutomationRole(input.role);
  const missingCapabilities = action.requiredCapabilities.filter((capability) => !capabilities.includes(capability));
  if (missingCapabilities.length) {
    return { allowed: false, reason: "capability_missing", missingCapabilities: [...missingCapabilities] };
  }

  if (action.actionClass === "external_write" || action.actionClass === "restricted") {
    return { allowed: false, reason: "external_write_disabled" };
  }
  if (input.autonomy === "observe" && action.actionClass !== "read") {
    return { allowed: false, reason: "autonomy_not_allowed" };
  }
  if (action.actionClass === "workspace_write" && action.idempotencyPolicy !== "transactional_workspace_effect") {
    return { allowed: false, reason: "unsafe_idempotency_policy" };
  }
  if (action.approvalPolicy === "provider_confirmation") {
    return { allowed: false, reason: "approval_policy_unavailable" };
  }
  if (action.approvalRequired && input.approvalGranted !== true) {
    return { allowed: false, reason: "approval_required" };
  }
  return {
    allowed: true,
    action,
    requiredCapabilities: [...action.requiredCapabilities],
  };
}

export function isAutomationAutonomyMode(value: unknown): value is AutomationAutonomy {
  return value === "observe" || value === "prepare" || value === "execute_approved"
    || value === "bounded_autonomous" || value === "restricted";
}
