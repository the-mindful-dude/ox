import { describe, expect, it } from "vitest";
import { getAgentCapabilityCatalog } from "./capability-catalog";

describe("getAgentCapabilityCatalog", () => {
  it("exposes the registered agent operations with read/write classification", () => {
    const capabilities = getAgentCapabilityCatalog("owner");
    expect(capabilities.map(({ id, action, category }) => ({ id, action, category }))).toEqual([
      { id: "research_search_saved_evidence", action: "read", category: "research" },
      { id: "research_create_brief", action: "workspace_write", category: "research" },
      { id: "content_create_draft", action: "workspace_write", category: "content" },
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

  it("distinguishes approvable proposals from role-restricted workspace writes", () => {
    const capabilities = getAgentCapabilityCatalog("editor");
    expect(capabilities.map(({ available, availability }) => ({ available, availability }))).toEqual([
      { available: true, availability: "available" },
      { available: false, availability: "approval_required" },
      { available: false, availability: "approval_required" },
    ]);
    expect(capabilities.slice(1)).toEqual(expect.arrayContaining([
      expect.objectContaining({
        available: false,
        availability: "approval_required",
        approvalRequired: true,
        approvalPolicy: "independent_reviewer",
        idempotencyPolicy: "transactional_workspace_effect",
        reason: expect.stringContaining("must approve the exact proposed input"),
      }),
    ]));
  });

  it("fails closed for unknown roles", () => {
    const capabilities = getAgentCapabilityCatalog("unknown");
    expect(capabilities.map(({ available, availability }) => ({ available, availability }))).toEqual([
      { available: false, availability: "restricted" },
      { available: false, availability: "restricted" },
      { available: false, availability: "restricted" },
    ]);
    expect(capabilities[0]?.reason).toContain("role could not be verified");
  });
});
