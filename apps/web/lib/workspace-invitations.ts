import { createHash, randomBytes } from "node:crypto";

export const WORKSPACE_INVITATION_ROLES = ["admin", "editor", "reviewer", "member"] as const;
export type WorkspaceInvitationRole = (typeof WORKSPACE_INVITATION_ROLES)[number];
export type WorkspaceMemberRole = "owner" | WorkspaceInvitationRole;

export function normalizeInvitationEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (email.length < 3 || email.length > 254 || /[\s<>]/.test(email)) return null;
  const parts = email.split("@");
  if (parts.length !== 2 || !parts[0] || !parts[1] || parts[0]!.length > 64) return null;
  if (!/^[a-z0-9.!#$%&'*+/=?^`{|}~-]+$/i.test(parts[0]!) || parts[0]!.startsWith(".") || parts[0]!.endsWith(".") || parts[0]!.includes("..")) return null;
  if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(parts[1]!)) return null;
  return email;
}

export function isWorkspaceInvitationRole(value: unknown): value is WorkspaceInvitationRole {
  return typeof value === "string" && (WORKSPACE_INVITATION_ROLES as readonly string[]).includes(value);
}

export function createWorkspaceInvitationToken() {
  return randomBytes(32).toString("base64url");
}

export function hashWorkspaceInvitationToken(token: string) {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function isWorkspaceInvitationToken(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}

export function canManageWorkspaceMember(input: {
  actorRole: WorkspaceMemberRole;
  targetRole: WorkspaceMemberRole;
  action: "remove" | "change_role";
  nextRole?: WorkspaceInvitationRole;
}) {
  if (input.targetRole === "owner") return false;
  if (input.action === "change_role") {
    if (input.actorRole !== "owner" || !input.nextRole) return false;
    return true;
  }
  if (input.actorRole === "owner") return true;
  return input.actorRole === "admin" && input.targetRole !== "admin";
}
