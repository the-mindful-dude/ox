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
    expect(capabilities.map(({ available }) => available)).toEqual([true, false, false]);
    expect(capabilities[1]?.reason).toContain("cannot create or modify");
  });

  it("allows editors to use the registered workspace-write capabilities", () => {
    expect(getAgentCapabilityCatalog("editor").every(({ available }) => available)).toBe(true);
  });

  it("fails closed for unknown roles", () => {
    expect(getAgentCapabilityCatalog("unknown").map(({ available }) => available)).toEqual([false, false, false]);
    expect(getAgentCapabilityCatalog("unknown")[0]?.reason).toContain("role could not be verified");
  });
});
