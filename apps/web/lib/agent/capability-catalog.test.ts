import { describe, expect, it } from "vitest";
import { getAgentCapabilityCatalog } from "./capability-catalog";

describe("getAgentCapabilityCatalog", () => {
  it("exposes registered operations with action-contract metadata", () => {
    const capabilities = getAgentCapabilityCatalog("owner");
    expect(capabilities.map(({ id, action, category, actionId, actionVersion }) => ({
      id, action, category, actionId, actionVersion,
    }))).toEqual([
      { id: "research_search_saved_evidence", action: "read", category: "research", actionId: "research.search_saved_evidence", actionVersion: 1 },
      { id: "research_create_brief", action: "workspace_write", category: "research", actionId: "research.create_brief", actionVersion: 1 },
      { id: "content_create_draft", action: "workspace_write", category: "content", actionId: "content.create_draft", actionVersion: 1 },
    ]);
  });

  it("keeps read capability available while restricting writes for read-only roles", () => {
    const capabilities = getAgentCapabilityCatalog("viewer");
    expect(capabilities.map(({ available, availability }) => ({ available, availability }))).toEqual([
      { available: true, availability: "available" },
      { available: false, availability: "restricted" },
      { available: false, availability: "restricted" },
    ]);
    expect(capabilities[1]?.reason).toContain("lacks the required capability");
  });

  it("exposes approval-bound proposals only in prepare mode", () => {
    const capabilities = getAgentCapabilityCatalog("editor", "prepare");
    expect(capabilities.map(({ available, availability, modelVisible, proposalAvailable }) => ({
      available, availability, modelVisible, proposalAvailable,
    }))).toEqual([
      { available: true, availability: "available", modelVisible: true, proposalAvailable: false },
      { available: false, availability: "approval_required", modelVisible: true, proposalAvailable: true },
      { available: false, availability: "approval_required", modelVisible: true, proposalAvailable: true },
    ]);
    expect(capabilities.slice(1)).toEqual(expect.arrayContaining([
      expect.objectContaining({
        approvalRequired: true,
        approvalPolicy: "independent_reviewer",
        idempotencyPolicy: "transactional_workspace_effect",
        reason: expect.stringContaining("must approve the exact proposed input"),
      }),
    ]));
  });

  it("removes workspace writes from discovery in observe mode while retaining read access", () => {
    const capabilities = getAgentCapabilityCatalog("editor", "observe");
    expect(capabilities.map(({ available, availability, modelVisible, proposalAvailable }) => ({
      available, availability, modelVisible, proposalAvailable,
    }))).toEqual([
      { available: true, availability: "available", modelVisible: true, proposalAvailable: false },
      { available: false, availability: "autonomy_restricted", modelVisible: false, proposalAvailable: false },
      { available: false, availability: "autonomy_restricted", modelVisible: false, proposalAvailable: false },
    ]);
    expect(capabilities[1]?.reason).toContain("Observe mode permits read operations only");
  });

  it("fails closed for unknown roles in both autonomy modes", () => {
    for (const mode of ["observe", "prepare"] as const) {
      const capabilities = getAgentCapabilityCatalog("unknown", mode);
      expect(capabilities.every(({ available, availability, modelVisible, proposalAvailable }) =>
        !available && availability === "restricted" && !modelVisible && !proposalAvailable,
      )).toBe(true);
      expect(capabilities[0]?.reason).toContain("role could not be verified");
    }
  });
});
