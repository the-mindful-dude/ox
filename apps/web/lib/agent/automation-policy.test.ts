import { describe, expect, it } from "vitest";
import { getAutomationAction, listAutomationActions } from "./automation-actions";
import {
  capabilitiesForAutomationRole,
  evaluateAutomationActionPolicy,
  isAutomationAutonomyMode,
} from "./automation-policy";

describe("automation capability and autonomy policy", () => {
  it("maps workspace roles to explicit least-privilege capabilities", () => {
    expect(capabilitiesForAutomationRole("member")).toEqual(["research.read", "content.read"]);
    expect(capabilitiesForAutomationRole("viewer")).toEqual(["research.read", "content.read"]);
    expect(capabilitiesForAutomationRole("reviewer")).not.toContain("content.write");
    expect(capabilitiesForAutomationRole("editor")).toContain("research.write");
    expect(capabilitiesForAutomationRole("owner")).toContain("publishing.write");
    expect(capabilitiesForAutomationRole("unknown")).toEqual([]);
    expect(capabilitiesForAutomationRole(null)).toEqual([]);
  });

  it("permits read-only evidence search in observe mode for a workspace member", () => {
    expect(evaluateAutomationActionPolicy({
      actionId: "research.search_saved_evidence",
      autonomy: "observe",
      role: "member",
      adapterRegistered: true,
    })).toMatchObject({ allowed: true, requiredCapabilities: ["research.read"] });
  });

  it("requires the action's explicit capability even when the adapter is registered", () => {
    expect(evaluateAutomationActionPolicy({
      actionId: "research.create_brief",
      autonomy: "prepare",
      role: "reviewer",
      approvalGranted: true,
      adapterRegistered: true,
    })).toMatchObject({ allowed: false, reason: "capability_missing", missingCapabilities: ["research.write"] });
  });

  it("requires a revision-bound independent approval before workspace writes", () => {
    const input = { actionId: "research.create_brief", autonomy: "prepare" as const, role: "editor", adapterRegistered: true };
    expect(evaluateAutomationActionPolicy(input)).toMatchObject({ allowed: false, reason: "approval_required" });
    expect(evaluateAutomationActionPolicy({ ...input, approvalGranted: true })).toMatchObject({
      allowed: true,
      requiredCapabilities: ["research.write"],
    });
  });

  it("does not allow workspace writes in observe mode", () => {
    expect(evaluateAutomationActionPolicy({
      actionId: "content.create_draft",
      autonomy: "observe",
      role: "owner",
      approvalGranted: true,
      adapterRegistered: true,
    })).toMatchObject({ allowed: false, reason: "autonomy_not_allowed" });
  });

  it("does not implicitly enable bounded autonomy or restricted execution", () => {
    expect(evaluateAutomationActionPolicy({
      actionId: "research.create_brief",
      autonomy: "bounded_autonomous",
      role: "owner",
      approvalGranted: true,
      adapterRegistered: true,
    })).toMatchObject({ allowed: false, reason: "autonomy_not_allowed" });
    expect(evaluateAutomationActionPolicy({
      actionId: "research.search_saved_evidence",
      autonomy: "restricted",
      role: "owner",
      adapterRegistered: true,
    })).toMatchObject({ allowed: false, reason: "autonomy_restricted" });
  });

  it("fails closed when an action adapter is unavailable or the catalog entry is reserved", () => {
    expect(evaluateAutomationActionPolicy({
      actionId: "research.search_saved_evidence",
      autonomy: "observe",
      role: "member",
      adapterRegistered: false,
    })).toMatchObject({ allowed: false, reason: "runtime_adapter_unavailable" });
    expect(evaluateAutomationActionPolicy({
      actionId: "publishing.publish_content",
      autonomy: "execute_approved",
      role: "owner",
      approvalGranted: true,
      adapterRegistered: true,
    })).toMatchObject({ allowed: false, reason: "action_unavailable" });
  });

  it("requires transactional idempotency for workspace writes", () => {
    const brief = getAutomationAction("research.create_brief");
    const publishing = getAutomationAction("publishing.publish_content");
    expect(brief?.idempotencyPolicy).toBe("transactional_workspace_effect");
    expect(brief?.approvalPolicy).toBe("independent_reviewer");
    expect(publishing?.idempotencyPolicy).toBe("external_provider_key");
    expect(publishing?.approvalPolicy).toBe("provider_confirmation");
  });

  it("exposes complete action contracts without sharing mutable catalogue metadata", () => {
    const first = listAutomationActions();
    const search = first.find((action) => action.id === "research.search_saved_evidence")!;
    expect(search).toMatchObject({
      requiredCapabilities: ["research.read"],
      approvalPolicy: "none",
      idempotencyPolicy: "read_only",
      outputSchema: { type: "object", required: ["query", "count", "items"] },
    });
    search.requiredCapabilities.push("publishing.write" as never);
    search.outputSchema.required = [];
    const fresh = getAutomationAction(search.id)!;
    expect(fresh.requiredCapabilities).toEqual(["research.read"]);
    expect(fresh.outputSchema.required).toEqual(["query", "count", "items"]);
  });

  it("recognizes every declared autonomy mode without enabling it", () => {
    expect(["observe", "prepare", "execute_approved", "bounded_autonomous", "restricted"].every(isAutomationAutonomyMode)).toBe(true);
    expect(isAutomationAutonomyMode("unrestricted")).toBe(false);
  });
});
