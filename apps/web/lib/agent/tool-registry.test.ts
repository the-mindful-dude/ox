import { describe, expect, it } from "vitest";
import {
  AGENT_TOOL_DEFINITIONS,
  AGENT_TOOL_LIMITS,
  executeAgentTool,
} from "./tool-registry";

const context = { runId: 42, workspaceId: 1, userId: "user_1", role: "viewer", autonomyMode: "prepare" as const, leaseToken: "00000000-0000-4000-8000-000000000042" };

describe("agent tool registry", () => {
  it("registers the bounded action schemas for server-side policy projection", () => {
    expect(AGENT_TOOL_DEFINITIONS.map((tool) => tool.function.name)).toEqual([
      "research_search_saved_evidence",
      "research_create_brief",
      "content_create_draft",
    ]);
    expect(AGENT_TOOL_LIMITS.maxCallsPerTurn).toBe(5);
    expect(AGENT_TOOL_LIMITS.maxToolRounds).toBe(3);
  });

  it("rejects a principal without an explicit workspace role", async () => {
    const result = await executeAgentTool({
      id: "call_123",
      name: "research_search_saved_evidence",
      arguments: JSON.stringify({ query: "market" }),
    }, { ...context, role: "anonymous" });

    expect(result.ok).toBe(false);
    expect(result.metadata.code).toBe("forbidden");
  });

  it("allows viewers to search but denies them workspace writes", async () => {
    const result = await executeAgentTool({
      id: "call_124",
      name: "content_create_draft",
      arguments: JSON.stringify({ platform: "x", body: "A proposed post" }),
    }, context);

    expect(result.ok).toBe(false);
    expect(result.metadata.code).toBe("forbidden");
  });

  it("blocks approval-bound workspace writes before any persistence is attempted", async () => {
    const brief = await executeAgentTool({
      id: "call_approval_1",
      name: "research_create_brief",
      arguments: JSON.stringify({ title: "Market research", researchQuestion: "What changed in this market?" }),
    }, { ...context, role: "owner" });
    const draft = await executeAgentTool({
      id: "call_approval_2",
      name: "content_create_draft",
      arguments: JSON.stringify({ platform: "x", body: "A proposed post" }),
    }, { ...context, role: "editor" });

    expect(brief).toMatchObject({ ok: false, metadata: { code: "approval_required" } });
    expect(draft).toMatchObject({ ok: false, metadata: { code: "approval_required" } });
    expect(brief.content).toContain("independent reviewer must approve the exact proposed input");
  });

  it("rejects tools outside the server allowlist", async () => {
    const result = await executeAgentTool({
      id: "call_125",
      name: "delete_workspace",
      arguments: "{}",
    }, { ...context, role: "owner" });

    expect(result.ok).toBe(false);
    expect(result.metadata.code).toBe("tool_not_allowed");
  });

  it("rejects malformed tool arguments before database access", async () => {
    const result = await executeAgentTool({
      id: "call_126",
      name: "research_search_saved_evidence",
      arguments: "{bad json",
    }, context);

    expect(result.ok).toBe(false);
    expect(result.metadata.code).toBe("invalid_tool_arguments");
  });

  it("rejects unknown properties and out-of-range result limits", async () => {
    const unknownProperty = await executeAgentTool({
      id: "call_127",
      name: "research_search_saved_evidence",
      arguments: JSON.stringify({ query: "market", workspaceId: 999 }),
    }, context);
    const invalidLimit = await executeAgentTool({
      id: "call_128",
      name: "research_search_saved_evidence",
      arguments: JSON.stringify({ query: "market", limit: 100 }),
    }, context);

    expect(unknownProperty.ok).toBe(false);
    expect(invalidLimit.ok).toBe(false);
    expect(unknownProperty.metadata.code).toBe("invalid_tool_arguments");
    expect(invalidLimit.metadata.code).toBe("invalid_tool_arguments");
  });

  it("enforces approval policy before parsing approval-bound tool arguments", async () => {
    const brief = await executeAgentTool({
      id: "call_approval_3",
      name: "research_create_brief",
      arguments: "{malformed",
    }, { ...context, role: "editor" });
    const draft = await executeAgentTool({
      id: "call_approval_4",
      name: "content_create_draft",
      arguments: "{malformed",
    }, { ...context, role: "owner" });

    expect(brief.metadata.code).toBe("approval_required");
    expect(draft.metadata.code).toBe("approval_required");
  });
});
