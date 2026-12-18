import { describe, expect, it } from "vitest";
import {
  canManageWorkspaceMember,
  createWorkspaceInvitationToken,
  hashWorkspaceInvitationToken,
  isWorkspaceInvitationRole,
  isWorkspaceInvitationToken,
  normalizeInvitationEmail,
} from "./workspace-invitations";

describe("workspace invitations", () => {
  it("normalizes valid email addresses and rejects malformed input", () => {
    expect(normalizeInvitationEmail("  PERSON+OX@Example.COM ")).toBe("person+ox@example.com");
    for (const value of [null, 42, "", "a@", "@example.com", "a b@example.com", "a@example", "a@example..com", ".a@example.com", "a..b@example.com", "x".repeat(255) + "@example.com"]) {
      expect(normalizeInvitationEmail(value)).toBeNull();
    }
  });

  it("creates opaque, URL-safe tokens and stores only deterministic SHA-256 hashes", () => {
    const token = createWorkspaceInvitationToken();
    expect(isWorkspaceInvitationToken(token)).toBe(true);
    expect(token).toHaveLength(43);
    expect(hashWorkspaceInvitationToken(token)).toHaveLength(64);
    expect(hashWorkspaceInvitationToken(token)).toBe(hashWorkspaceInvitationToken(token));
    expect(hashWorkspaceInvitationToken(token)).not.toBe(token);
    expect(isWorkspaceInvitationToken("short")).toBe(false);
  });

  it("accepts only non-owner invitation roles", () => {
    expect(isWorkspaceInvitationRole("admin")).toBe(true);
    expect(isWorkspaceInvitationRole("member")).toBe(true);
    expect(isWorkspaceInvitationRole("owner")).toBe(false);
    expect(isWorkspaceInvitationRole("superuser")).toBe(false);
  });

  it("keeps role changes owner-controlled and prevents removal of owners", () => {
    expect(canManageWorkspaceMember({ actorRole: "owner", targetRole: "member", action: "change_role", nextRole: "admin" })).toBe(true);
    expect(canManageWorkspaceMember({ actorRole: "admin", targetRole: "member", action: "change_role", nextRole: "editor" })).toBe(false);
    expect(canManageWorkspaceMember({ actorRole: "admin", targetRole: "admin", action: "remove" })).toBe(false);
    expect(canManageWorkspaceMember({ actorRole: "admin", targetRole: "member", action: "remove" })).toBe(true);
    expect(canManageWorkspaceMember({ actorRole: "owner", targetRole: "owner", action: "remove" })).toBe(false);
  });
});
