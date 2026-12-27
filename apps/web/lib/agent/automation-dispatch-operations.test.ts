import { describe, expect, it } from "vitest";
import {
  MAX_AUTOMATION_DISPATCH_REPLAY_BATCH,
  parseAutomationDispatchReplaySelection,
  reconcileAutomationDispatchHandoff,
  replayAutomationDispatchBatch,
} from "./automation-dispatch-operations";

describe("parseAutomationDispatchReplaySelection", () => {
  it("accepts and sorts a bounded set of unique positive safe integer IDs", () => {
    expect(parseAutomationDispatchReplaySelection([9, 2, 5])).toEqual({ valid: true, ids: [2, 5, 9] });
    expect(parseAutomationDispatchReplaySelection(Array.from({ length: MAX_AUTOMATION_DISPATCH_REPLAY_BATCH }, (_, i) => i + 1)))
      .toMatchObject({ valid: true, ids: expect.any(Array) });
  });

  it("rejects empty and oversized batches", () => {
    expect(parseAutomationDispatchReplaySelection([])).toEqual({ valid: false, reason: "empty" });
    expect(parseAutomationDispatchReplaySelection(Array.from({ length: MAX_AUTOMATION_DISPATCH_REPLAY_BATCH + 1 }, (_, i) => i + 1)))
      .toEqual({ valid: false, reason: "too_many" });
  });

  it("rejects invalid IDs instead of coercing strings, fractions or unsafe integers", () => {
    for (const value of [["1"], [0], [-1], [1.5], [Number.MAX_SAFE_INTEGER + 1], [null]]) {
      expect(parseAutomationDispatchReplaySelection(value)).toEqual({ valid: false, reason: "invalid_id" });
    }
  });

  it("rejects duplicate IDs so the operator's batch intent is unambiguous", () => {
    expect(parseAutomationDispatchReplaySelection([4, 4])).toEqual({ valid: false, reason: "duplicate_id" });
  });
});


describe("replayAutomationDispatchBatch boundary validation", () => {
  it("rejects invalid workspace and actor scope before opening a database transaction", async () => {
    await expect(replayAutomationDispatchBatch({ workspaceId: 0, actorUserId: "operator", ids: [1] }))
      .resolves.toEqual({ error: "invalid_scope" });
    await expect(replayAutomationDispatchBatch({ workspaceId: 1, actorUserId: "  ", ids: [1] }))
      .resolves.toEqual({ error: "invalid_scope" });
  });

  it("rejects malformed replay selections before opening a database transaction", async () => {
    await expect(replayAutomationDispatchBatch({ workspaceId: 1, actorUserId: "operator", ids: [] }))
      .resolves.toEqual({ error: "invalid_selection" });
  });
});


describe("reconcileAutomationDispatchHandoff boundary validation", () => {
  it("rejects malformed dispatch and workflow identifiers before opening a transaction", async () => {
    const base = { workspaceId: 1, actorUserId: "operator", dispatchId: 1 };
    await expect(reconcileAutomationDispatchHandoff({ ...base, dispatchId: 0, workflowRunId: "workflow-1" }))
      .resolves.toEqual({ error: "invalid_input" });
    await expect(reconcileAutomationDispatchHandoff({ ...base, workflowRunId: "   " }))
      .resolves.toEqual({ error: "invalid_input" });
    await expect(reconcileAutomationDispatchHandoff({ ...base, workflowRunId: "x".repeat(257) }))
      .resolves.toEqual({ error: "invalid_input" });
    await expect(reconcileAutomationDispatchHandoff({ ...base, workflowRunId: `workflow${String.fromCharCode(0)}invalid` }))
      .resolves.toEqual({ error: "invalid_input" });
  });

  it("rejects invalid workspace and actor scope before opening a transaction", async () => {
    await expect(reconcileAutomationDispatchHandoff({
      workspaceId: 0, actorUserId: "operator", dispatchId: 1, workflowRunId: "workflow-1",
    })).resolves.toEqual({ error: "invalid_scope" });
    await expect(reconcileAutomationDispatchHandoff({
      workspaceId: 1, actorUserId: "  ", dispatchId: 1, workflowRunId: "workflow-1",
    })).resolves.toEqual({ error: "invalid_scope" });
  });
});
