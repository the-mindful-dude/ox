import { describe, expect, it } from "vitest";
import { getAutomationAction } from "./automation-actions";
import {
  escapeAutomationSearchLikePattern,
  getAutomationStepAdapter,
  parseAutomationSearchInput,
  parseAutomationCreateBriefInput,
  parseAutomationCreateContentDraftInput,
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

  it("normalizes research brief input and rejects unsupported or unbounded fields", () => {
    expect(parseAutomationCreateBriefInput({
      title: "  Findings  ",
      researchQuestion: "  What changed?  ",
      summary: "  Summary  ",
      evidenceItemIds: [3, 5],
    })).toEqual({
      title: "Findings",
      researchQuestion: "What changed?",
      summary: "Summary",
      evidenceItemIds: [3, 5],
    });
    expect(() => parseAutomationCreateBriefInput({ title: "A", researchQuestion: "valid?" }))
      .toThrow("automation_research_brief_input_invalid");
    expect(() => parseAutomationCreateBriefInput({
      title: "Brief", researchQuestion: "A valid question", evidenceItemIds: [1, 1],
    })).toThrow("automation_research_brief_input_invalid");
    expect(() => parseAutomationCreateBriefInput({
      title: "Brief", researchQuestion: "A valid question", evidenceItemIds: Array.from({ length: 11 }, (_, i) => i + 1),
    })).toThrow("automation_research_brief_input_invalid");
    expect(() => parseAutomationCreateBriefInput({
      title: "Brief", researchQuestion: "A valid question", unexpected: true,
    })).toThrow("automation_research_brief_input_invalid");
  });

  it("normalizes content drafts and enforces platform limits", () => {
    expect(parseAutomationCreateContentDraftInput({ platform: "x", body: "  concise post  " }))
      .toMatchObject({ platform: "x", body: "concise post", characterCount: 12 });
    expect(() => parseAutomationCreateContentDraftInput({ platform: "x", body: " " })).toThrow("automation_content_draft_input_invalid");
    expect(() => parseAutomationCreateContentDraftInput({ platform: "x", body: "x".repeat(281) })).toThrow("automation_content_draft_input_invalid");
    expect(() => parseAutomationCreateContentDraftInput({ platform: "linkedin", body: "Hello", publishNow: true })).toThrow("automation_content_draft_input_invalid");
  });

  it("registers only the reviewed read-only action and exact version", () => {
    const action = getAutomationAction("research.search_saved_evidence")!;
    expect(action.runtimeReady).toBe(true);
    expect(getAutomationStepAdapter(action)?.actionId).toBe(action.id);
    expect(getAutomationStepAdapter({ ...action, version: 2 })).toBeNull();

    const writeAction = getAutomationAction("research.create_brief")!;
    expect(writeAction.runtimeReady).toBe(true);
    expect(writeAction.approvalRequired).toBe(true);
    expect(writeAction.actionClass).toBe("workspace_write");
    expect(getAutomationStepAdapter(writeAction)?.actionId).toBe(writeAction.id);
    expect(getAutomationStepAdapter({ ...writeAction, version: 2 })).toBeNull();

    const draftAction = getAutomationAction("content.create_draft")!;
    expect(draftAction.runtimeReady).toBe(true);
    expect(draftAction.approvalRequired).toBe(true);
    expect(getAutomationStepAdapter(draftAction)?.actionId).toBe(draftAction.id);
    expect(getAutomationStepAdapter({ ...draftAction, version: 2 })).toBeNull();
  });
});
