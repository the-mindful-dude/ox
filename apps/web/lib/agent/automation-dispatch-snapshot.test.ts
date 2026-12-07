import { describe, expect, it } from "vitest";
import { validateAutomationDispatchSnapshot } from "./automation-dispatch-snapshot";

const identity = { automationId: "automation-1", workspaceId: 42, version: 3 };
const snapshot = {
  id: "automation-1",
  workspaceId: 42,
  version: 3,
  name: "Daily research",
  description: "Prepare an internal research brief",
  trigger: { type: "internal_event", config: { eventTypes: ["research.source_ingested"] } },
  autonomy: "prepare",
  allowedActionIds: ["research.create_brief"],
  workflow: {
    version: 1,
    steps: [{
      id: "brief",
      actionId: "research.create_brief",
      actionVersion: 1,
      actionClass: "workspace_write",
      input: { title: "Daily brief", researchQuestion: "What changed in the sector?" },
      approvalRequired: false,
      timeoutMs: 15_000,
    }],
  },
  policy: { externalWrites: "denied", approvalRequired: true },
  createdAt: "2026-12-06T12:00:00.000Z",
};

describe("automation dispatch snapshot validation", () => {
  it("accepts an exact immutable version snapshot and returns a stable digest", () => {
    const result = validateAutomationDispatchSnapshot({
      persistedSnapshot: snapshot,
      queuedSnapshot: snapshot,
      identity,
    });
    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(result.snapshot).toEqual(snapshot);
      expect(result.digest).toMatch(/^[a-f0-9]{64}$/);
    }
  });

  it("canonicalizes object key order but rejects any changed value", () => {
    const reordered = {
      createdAt: snapshot.createdAt,
      policy: snapshot.policy,
      workflow: snapshot.workflow,
      allowedActionIds: snapshot.allowedActionIds,
      autonomy: snapshot.autonomy,
      trigger: snapshot.trigger,
      description: snapshot.description,
      name: snapshot.name,
      version: snapshot.version,
      workspaceId: snapshot.workspaceId,
      id: snapshot.id,
    };
    expect(validateAutomationDispatchSnapshot({
      persistedSnapshot: snapshot, queuedSnapshot: reordered, identity,
    }).valid).toBe(true);
    expect(validateAutomationDispatchSnapshot({
      persistedSnapshot: snapshot,
      queuedSnapshot: { ...snapshot, autonomy: "observe" },
      identity,
    })).toMatchObject({ valid: false, reason: "dispatch_snapshot_mismatch" });
  });

  it("binds the snapshot to the exact automation, workspace and version", () => {
    expect(validateAutomationDispatchSnapshot({
      persistedSnapshot: snapshot, queuedSnapshot: snapshot,
      identity: { ...identity, workspaceId: 7 },
    })).toMatchObject({ valid: false, reason: "dispatch_snapshot_identity_mismatch" });
    expect(validateAutomationDispatchSnapshot({
      persistedSnapshot: snapshot, queuedSnapshot: snapshot,
      identity: { ...identity, version: 4 },
    })).toMatchObject({ valid: false, reason: "dispatch_snapshot_identity_mismatch" });
  });

  it("rejects unapproved action IDs, malformed workflows and altered allowlists", () => {
    expect(validateAutomationDispatchSnapshot({
      persistedSnapshot: { ...snapshot, allowedActionIds: ["publishing.publish_content"] },
      queuedSnapshot: { ...snapshot, allowedActionIds: ["publishing.publish_content"] },
      identity,
    })).toMatchObject({ valid: false, reason: "dispatch_snapshot_action_allowlist_mismatch" });
    expect(validateAutomationDispatchSnapshot({
      persistedSnapshot: { ...snapshot, workflow: { version: 1, steps: [{ actionId: "unknown" }] } },
      queuedSnapshot: { ...snapshot, workflow: { version: 1, steps: [{ actionId: "unknown" }] } },
      identity,
    })).toMatchObject({ valid: false, reason: "dispatch_snapshot_workflow_invalid" });
  });

  it("accepts manually initiated version snapshots for operator-run automations", () => {
    const manual = { ...snapshot, trigger: { type: "manual", config: {} } };
    expect(validateAutomationDispatchSnapshot({
      persistedSnapshot: manual,
      queuedSnapshot: manual,
      identity,
    }).valid).toBe(true);
  });

  it("rejects non-JSON values and mismatched queued copies", () => {
    expect(validateAutomationDispatchSnapshot({
      persistedSnapshot: { ...snapshot, extra: undefined },
      queuedSnapshot: { ...snapshot, extra: undefined },
      identity,
    })).toMatchObject({ valid: false, reason: "dispatch_snapshot_mismatch" });
    expect(validateAutomationDispatchSnapshot({
      persistedSnapshot: snapshot, queuedSnapshot: null, identity,
    })).toMatchObject({ valid: false, reason: "dispatch_snapshot_mismatch" });
  });
});
