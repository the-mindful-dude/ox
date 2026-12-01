import { describe, expect, it } from "vitest";
import {
  AGENT_TOOL_DEFINITIONS,
  AGENT_TOOL_LIMITS,
  executeAgentTool,
} from "./tool-registry";

describe("agent tool registry", () => {
  it("exposes only the initial read-only saved-evidence tool", () => {
    expect(AGENT_TOOL_DEFINITIONS.map((tool) => tool.function.name))
      .toEqual(["research_search_saved_evidence"]);
    expect(AGENT_TOOL_LIMITS.maxCallsPerTurn).toBe(5);
    expect(AGENT_TOOL_LIMITS.maxToolRounds).toBe(3);
  });

  it("rejects a principal without an explicit workspace read role", async () => {
    const result = await executeAgentTool({
      id: "call_123",
      name: "research_search_saved_evidence",
      arguments: JSON.stringify({ query: "market" }),
    }, {
      workspaceId: 1,
      userId: "user_1",
      role: "anonymous",
    });

    expect(result.ok).toBe(false);
    expect(result.metadata.code).toBe("forbidden");
  });

  it("rejects tools outside the server allowlist", async () => {
    const result = await executeAgentTool({
      id: "call_123",
      name: "delete_workspace",
      arguments: "{}",
    }, {
      workspaceId: 1,
      userId: "user_1",
      role: "owner",
    });

    expect(result.ok).toBe(false);
    expect(result.metadata.code).toBe("tool_not_allowed");
  });

  it("rejects malformed tool arguments before database access", async () => {
    const result = await executeAgentTool({
      id: "call_123",
      name: "research_search_saved_evidence",
      arguments: "{bad json",
    }, {
      workspaceId: 1,
      userId: "user_1",
      role: "viewer",
    });

    expect(result.ok).toBe(false);
    expect(result.metadata.code).toBe("invalid_tool_arguments");
  });

  it("rejects unknown properties and out-of-range result limits", async () => {
    const unknownProperty = await executeAgentTool({
      id: "call_124",
      name: "research_search_saved_evidence",
      arguments: JSON.stringify({ query: "market", workspaceId: 999 }),
    }, {
      workspaceId: 1,
      userId: "user_1",
      role: "viewer",
    });
    const invalidLimit = await executeAgentTool({
      id: "call_125",
      name: "research_search_saved_evidence",
      arguments: JSON.stringify({ query: "market", limit: 100 }),
    }, {
      workspaceId: 1,
      userId: "user_1",
      role: "viewer",
    });

    expect(unknownProperty.ok).toBe(false);
    expect(invalidLimit.ok).toBe(false);
    expect(unknownProperty.metadata.code).toBe("invalid_tool_arguments");
    expect(invalidLimit.metadata.code).toBe("invalid_tool_arguments");
  });
});
