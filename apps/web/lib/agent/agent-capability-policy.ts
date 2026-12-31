export type AgentCapabilityAction = "read" | "workspace_write";
export type AgentWorkspaceRole = "owner" | "admin" | "editor" | "reviewer" | "member" | "viewer";

const CAPABILITY_ACTIONS: Readonly<Record<string, AgentCapabilityAction>> = {
  research_search_saved_evidence: "read",
  research_create_brief: "workspace_write",
  content_create_draft: "workspace_write",
};
const VALID_ROLES = new Set<AgentWorkspaceRole>(["owner", "admin", "editor", "reviewer", "member", "viewer"]);
const WRITE_ROLES = new Set<AgentWorkspaceRole>(["owner", "admin", "editor"]);

export function getAgentCapabilityAction(name: string): AgentCapabilityAction | null {
  return CAPABILITY_ACTIONS[name] ?? null;
}
export function isAgentWorkspaceRole(role: string): role is AgentWorkspaceRole {
  return VALID_ROLES.has(role as AgentWorkspaceRole);
}
export function getAgentCapabilityAccess(role: string, name: string): {
  action: AgentCapabilityAction | null;
  allowed: boolean;
  reason: string | null;
} {
  const action = getAgentCapabilityAction(name);
  if (!action) return { action: null, allowed: false, reason: "This capability is not registered in the server authorization policy." };
  if (!isAgentWorkspaceRole(role)) return { action, allowed: false, reason: "The workspace role could not be verified; access is denied." };
  if (action === "read" || WRITE_ROLES.has(role)) return { action, allowed: true, reason: null };
  return { action, allowed: false, reason: "Your workspace role can inspect agent capabilities but cannot create or modify workspace records." };
}
