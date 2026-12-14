import { describe, expect, it } from "vitest";
import { areAutomationWorkflowActionsExecutable, getAutomationAction, listAutomationActions, validateAutomationWorkflow } from "./automation-actions";

function step(id: string, actionId: string, input: Record<string, unknown>) {
  const action = getAutomationAction(actionId)!;
  return {
    id, actionId, actionVersion: action.version, actionClass: action.actionClass,
    input, approvalRequired: action.approvalRequired, timeoutMs: action.timeoutMs,
  };
}

describe("automation action catalogue", () => {
  it("declares side-effect classes and keeps external publishing reserved", () => {
    const actions = listAutomationActions();
    expect(actions.find((action) => action.id === "research.search_saved_evidence")?.actionClass).toBe("read");
    expect(actions.find((action) => action.id === "research.create_brief")).toMatchObject({
      actionClass: "workspace_write", approvalRequired: true, runtimeReady: true,
    });
    expect(actions.find((action) => action.id === "publishing.publish_content")).toMatchObject({
      actionClass: "external_write", status: "reserved", runtimeReady: false,
    });
  });

  it("allows the registered read-only action while keeping writes unavailable", () => {
    const result = validateAutomationWorkflow({
      version: 1, steps: [step("search", "research.search_saved_evidence", { query: "release notes" })],
    }, "observe");
    expect(result).toMatchObject({ valid: true, allowedActionIds: ["research.search_saved_evidence"] });
  });

  it("rejects unknown actions, elevated side effects and autonomy mismatches", () => {
    expect(validateAutomationWorkflow({ version: 1, steps: [step("publish", "publishing.publish_content", { contentId: "draft_1" })] }, "prepare"))
      .toMatchObject({ valid: false, reason: "action_not_executable" });
    expect(validateAutomationWorkflow({ version: 1, steps: [step("draft", "content.create_draft", { platform: "x", body: "Hello" })] }, "observe"))
      .toMatchObject({ valid: false, reason: "autonomy_not_allowed" });
    expect(validateAutomationWorkflow({ version: 1, steps: [] }, "observe"))
      .toMatchObject({ valid: true, value: { version: 1, steps: [] }, allowedActionIds: [] });
  });

  it("rejects extra arguments and malformed evidence references", () => {
    expect(validateAutomationWorkflow({ version: 1, steps: [step("search", "research.search_saved_evidence", { query: "release", tenantId: 42 })] }, "observe"))
      .toMatchObject({ valid: false, reason: "unsupported_input" });
    expect(validateAutomationWorkflow({ version: 2, steps: [] }, "observe"))
      .toMatchObject({ valid: false, reason: "invalid_workflow_shape" });
  });

  it("uses registered runtime adapters while keeping content draft writes disabled", () => {
    const workflow = validateAutomationWorkflow({
      version: 1, steps: [step("search", "research.search_saved_evidence", { query: "release" })],
    }, "observe");
    expect(workflow.valid).toBe(true);
    if (workflow.valid) expect(areAutomationWorkflowActionsExecutable(workflow.value)).toBe(true);

    const briefWorkflow = validateAutomationWorkflow({
      version: 1, steps: [step("brief", "research.create_brief", { title: "Brief", researchQuestion: "What changed?" })],
    }, "prepare");
    expect(briefWorkflow.valid).toBe(true);
    if (briefWorkflow.valid) expect(areAutomationWorkflowActionsExecutable(briefWorkflow.value)).toBe(true);

    const contentDraftWorkflow = validateAutomationWorkflow({
      version: 1, steps: [step("draft", "content.create_draft", { platform: "x", body: "Needs review" })],
    }, "prepare");
    expect(contentDraftWorkflow.valid).toBe(true);
    if (contentDraftWorkflow.valid) expect(areAutomationWorkflowActionsExecutable(contentDraftWorkflow.value)).toBe(false);
  });

  it("keeps the catalogue versioned and deterministic", () => {
    const ids = listAutomationActions().map((action) => action.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(listAutomationActions().every((action) => action.version === 1)).toBe(true);
  });
});
