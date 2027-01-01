import { describe, expect, it } from "vitest";
import { getAgentCapabilityAccess, getAgentCapabilityAction } from "./agent-capability-policy";

describe("agent capability authorization policy", () => {
  it("classifies every registered capability explicitly", () => {
    expect(getAgentCapabilityAction("research_search_saved_evidence")).toBe("read");
    expect(getAgentCapabilityAction("research_create_brief")).toBe("workspace_write");
    expect(getAgentCapabilityAction("content_create_draft")).toBe("workspace_write");
    expect(getAgentCapabilityAction("future_unclassified_tool")).toBeNull();
    expect(getAgentCapabilityAction("publishing_publish_content")).toBeNull();
  });
  it("allows read operations to every verified workspace role", () => {
    for (const role of ["owner", "admin", "editor", "reviewer", "member", "viewer"]) {
      expect(getAgentCapabilityAccess(role, "research_search_saved_evidence").allowed).toBe(true);
    }
  });
  it("requires independent approval before any approval-bound workspace write can be invoked", () => {
    for (const role of ["owner", "admin", "editor"]) {
      expect(getAgentCapabilityAccess(role, "research_create_brief")).toMatchObject({ allowed: false, reasonCode: "approval_required" });
      expect(getAgentCapabilityAccess(role, "content_create_draft")).toMatchObject({ allowed: false, reasonCode: "approval_required" });
    }
    for (const role of ["reviewer", "member", "viewer"]) {
      expect(getAgentCapabilityAccess(role, "research_create_brief")).toMatchObject({ allowed: false, reasonCode: "forbidden" });
    }
  });
  it("denies unknown roles and unclassified capabilities", () => {
    expect(getAgentCapabilityAccess("unknown", "research_search_saved_evidence").allowed).toBe(false);
    expect(getAgentCapabilityAccess("owner", "future_unclassified_tool")).toMatchObject({ action: null, definition: null, allowed: false, reasonCode: "tool_not_allowed" });
  });
});
