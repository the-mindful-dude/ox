import { describe, expect, it } from "vitest";
import {
  canDecideAgentToolApproval,
  classifyAgentToolApproval,
  evaluateAgentToolApprovalRequest,
  hashAgentToolApprovalInput,
  parseAgentToolApprovalInput,
  validateAgentToolApprovalExpiry,
} from "./agent-tool-approval-policy";

describe("agent tool approval policy", () => {
  it("parses bounded JSON object inputs and rejects malformed or oversized payloads", () => {
    expect(parseAgentToolApprovalInput('{"title":"A brief"}')).toEqual({ valid: true, value: { title: "A brief" } });
    expect(parseAgentToolApprovalInput("[]")).toMatchObject({ valid: false, reason: "not_object" });
    expect(parseAgentToolApprovalInput("{")).toMatchObject({ valid: false, reason: "invalid_json" });
    expect(parseAgentToolApprovalInput(JSON.stringify({ value: "x".repeat(5000) }))).toMatchObject({ valid: false, reason: "too_large" });
  });

  it("binds approval identity, action version and canonical input", () => {
    const base = {
      workspaceId: 7, runId: 11, toolCallId: "call_1", toolName: "research_create_brief",
      actionId: "research.create_brief", actionVersion: 1,
    };
    const first = hashAgentToolApprovalInput({ ...base, input: { title: "Brief", researchQuestion: "Question?" } });
    const reordered = hashAgentToolApprovalInput({ ...base, input: { researchQuestion: "Question?", title: "Brief" } });
    const changed = hashAgentToolApprovalInput({ ...base, input: { title: "Changed", researchQuestion: "Question?" } });
    expect(first).toBe(reordered);
    expect(first).not.toBe(changed);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
  });

  it("permits approval requests only for registered independent-reviewer actions and authorized roles", () => {
    expect(evaluateAgentToolApprovalRequest("editor", "research_create_brief")).toEqual({
      allowed: true, actionId: "research.create_brief", actionVersion: 1,
    });
    expect(evaluateAgentToolApprovalRequest("viewer", "research_create_brief").allowed).toBe(false);
    expect(evaluateAgentToolApprovalRequest("editor", "research_search_saved_evidence").allowed).toBe(false);
    expect(evaluateAgentToolApprovalRequest("owner", "unregistered_action").allowed).toBe(false);
  });

  it("allows a different owner, admin or designated reviewer to decide the request", () => {
    for (const role of ["owner", "admin", "reviewer"]) {
      expect(canDecideAgentToolApproval({ role, actorUserId: "reviewer", requesterUserId: "requester" })).toBe(true);
    }
    expect(canDecideAgentToolApproval({ role: "owner", actorUserId: "requester", requesterUserId: "requester" })).toBe(false);
    expect(canDecideAgentToolApproval({ role: "editor", actorUserId: "reviewer", requesterUserId: "requester" })).toBe(false);
    expect(canDecideAgentToolApproval({ role: "member", actorUserId: "reviewer", requesterUserId: "requester" })).toBe(false);
    expect(canDecideAgentToolApproval({ role: null, actorUserId: "reviewer", requesterUserId: "requester" })).toBe(false);
  });

  it("enforces approval expiry bounds and rejects changed action or input bindings", () => {
    const now = new Date("2026-12-31T12:00:00.000Z");
    expect(validateAgentToolApprovalExpiry(new Date(now.getTime() + 60_000), now)).toBe(true);
    expect(validateAgentToolApprovalExpiry(new Date(now.getTime() + 31 * 86_400_000), now)).toBe(false);
    expect(classifyAgentToolApproval({
      status: "approved", expiresAt: new Date(now.getTime() + 60_000),
      inputHash: "a", expectedInputHash: "a", actionId: "research.create_brief",
      expectedActionId: "research.create_brief", actionVersion: 1, expectedActionVersion: 1, now,
    })).toBe("approved");
    expect(classifyAgentToolApproval({
      status: "approved", expiresAt: new Date(now.getTime() + 60_000),
      inputHash: "a", expectedInputHash: "b", actionId: "research.create_brief",
      expectedActionId: "research.create_brief", actionVersion: 1, expectedActionVersion: 1, now,
    })).toBe("binding_mismatch");
    expect(classifyAgentToolApproval({
      status: "approved", expiresAt: new Date(now.getTime() - 1),
      inputHash: "a", expectedInputHash: "a", actionId: "research.create_brief",
      expectedActionId: "research.create_brief", actionVersion: 1, expectedActionVersion: 1, now,
    })).toBe("expired");
  });
});
