import { describe, expect, it } from "vitest";
import { getAutomationAction } from "./automation-actions";
import {
  escapeAutomationSearchLikePattern,
  getAutomationStepAdapter,
  parseAutomationSearchInput,
} from "./automation-step-adapters";

describe("saved-evidence automation adapter contract", () => {
  it("escapes SQL LIKE wildcards and the escape character", () => {
    expect(escapeAutomationSearchLikePattern("a%b_c\\d")).toBe("a\\%b\\_c\\\\d");
  });

  it("normalizes a bounded search request without accepting extra properties", () => {
    expect(parseAutomationSearchInput({ query: "  release notes  " }))
      .toEqual({ query: "release notes", limit: 4 });
    expect(parseAutomationSearchInput({ query: "security", limit: 2 }))
      .toEqual({ query: "security", limit: 2 });
    expect(() => parseAutomationSearchInput({ query: "x" }))
      .toThrow("automation_research_search_input_invalid");
    expect(() => parseAutomationSearchInput({ query: "security", limit: 5 }))
      .toThrow("automation_research_search_input_invalid");
    expect(() => parseAutomationSearchInput({ query: "security", tenantId: 99 }))
      .toThrow("automation_research_search_input_invalid");
  });

  it("registers only the reviewed read-only action and exact version", () => {
    const action = getAutomationAction("research.search_saved_evidence")!;
    expect(action.runtimeReady).toBe(true);
    expect(getAutomationStepAdapter(action)?.actionId).toBe(action.id);
    expect(getAutomationStepAdapter({ ...action, version: 2 })).toBeNull();

    const writeAction = getAutomationAction("research.create_brief")!;
    expect(writeAction.runtimeReady).toBe(false);
    expect(getAutomationStepAdapter(writeAction)).toBeNull();
  });
});
