import { describe, expect, it } from "vitest";
import { attributeDispatchFailure } from "./automation-dispatch-failure-attribution";

describe("attributeDispatchFailure", () => {
  it("classifies workspace budget failures as capacity issues", () => {
    expect(attributeDispatchFailure("workspace_concurrency_budget_exhausted")).toMatchObject({
      phase: "capacity",
      summary: expect.stringContaining("concurrency"),
    });
  });

  it("provides workflow-specific recovery guidance", () => {
    expect(attributeDispatchFailure("workflow_enqueue_failed")).toMatchObject({
      phase: "workflow_handoff",
      operatorAction: expect.stringContaining("workflow service"),
    });
  });

  it("distinguishes configuration, persistence and agent execution failures", () => {
    expect(attributeDispatchFailure("dispatch_version_missing")?.phase).toBe("automation_configuration");
    expect(attributeDispatchFailure("dispatch_agent_run_create_failed")?.phase).toBe("persistence");
    expect(attributeDispatchFailure("provider_request_failed")?.phase).toBe("agent_execution");
    expect(attributeDispatchFailure("agent_lease_lost")?.phase).toBe("agent_execution");
  });

  it("returns a safe explicit fallback for newly introduced error codes", () => {
    expect(attributeDispatchFailure("future_internal_code")).toMatchObject({
      phase: "unknown",
      summary: expect.stringContaining("unclassified"),
    });
  });

  it("omits attribution when no failure was recorded", () => {
    expect(attributeDispatchFailure(null)).toBeNull();
    expect(attributeDispatchFailure(undefined)).toBeNull();
  });
});
