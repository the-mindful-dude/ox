import { describe, expect, it } from "vitest";
import { getAutomationAllowedToolNames, isAutomationToolAllowed, isAutomationToolExecutionAllowed, validateAutomationSignalEnvelope } from "../../../../packages/agent-runtime/src/automation";

const validSignal = {
  id: "signal_01",
  workspaceId: 42,
  automationId: "automation_01",
  schemaVersion: 1,
  provenance: "trusted_adapter",
  triggerId: "trigger_01",
  triggerType: "monitor_condition",
  eventType: "monitor.threshold_crossed",
  sourceId: "monitor:service-health",
  occurredAt: "2026-12-02T12:00:00.000Z",
  receivedAt: "2026-12-02T12:00:01.000Z",
  deduplicationKey: "health-check:api:2026-12-02T12:00",
  correlationId: "trace_01",
  causationId: null,
  depth: 0,
  payload: { metric: "latency_ms", observed: 850, threshold: 500 },
};

describe("automation signal envelope contract", () => {
  it("accepts a normalized, bounded signal", () => {
    const result = validateAutomationSignalEnvelope(validSignal, 42);
    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(result.value.workspaceId).toBe(42);
      expect(result.value.triggerType).toBe("monitor_condition");
      expect(result.value.schemaVersion).toBe(1);
      expect(result.value.provenance).toBe("trusted_adapter");
    }
  });

  it("rejects untrusted workspace identity and malformed trigger types", () => {
    expect(validateAutomationSignalEnvelope({ ...validSignal, workspaceId: 99 }, 42)).toEqual({
      valid: false, reason: "invalid_identity",
    });
    expect(validateAutomationSignalEnvelope({ ...validSignal, triggerType: "arbitrary_code" }, 42)).toEqual({
      valid: false, reason: "invalid_trigger",
    });
  });

  it("rejects missing schema versions and unverified provenance labels", () => {
    expect(validateAutomationSignalEnvelope({ ...validSignal, schemaVersion: 0 }, 42)).toEqual({
      valid: false, reason: "invalid_identity",
    });
    expect(validateAutomationSignalEnvelope({ ...validSignal, provenance: "user_claimed" }, 42)).toEqual({
      valid: false, reason: "invalid_provenance",
    });
  });

  it("rejects invalid timestamps and excessive trigger recursion depth", () => {
    expect(validateAutomationSignalEnvelope({ ...validSignal, occurredAt: "yesterday" }, 42)).toEqual({
      valid: false, reason: "invalid_timestamp",
    });
    expect(validateAutomationSignalEnvelope({ ...validSignal, depth: 17 }, 42)).toEqual({
      valid: false, reason: "invalid_depth",
    });
  });

  it("rejects array payloads and oversized serialized payloads", () => {
    expect(validateAutomationSignalEnvelope({ ...validSignal, payload: [] }, 42)).toEqual({
      valid: false, reason: "invalid_payload",
    });
    expect(validateAutomationSignalEnvelope({
      ...validSignal, payload: { note: "x".repeat(200) },
    }, 42, 100)).toEqual({ valid: false, reason: "payload_too_large" });
  });
});


describe("automation tool execution policy", () => {
  it("preserves interactive agent tools while failing closed for automation observe mode", () => {
    expect(isAutomationToolExecutionAllowed({ message: "normal agent run" })).toBe(true);
    expect(isAutomationToolExecutionAllowed({ automationExecution: { autonomy: "observe" } })).toBe(false);
    expect(isAutomationToolExecutionAllowed({ automationExecution: { autonomy: "restricted" } })).toBe(false);
    expect(isAutomationToolExecutionAllowed({ automationExecution: null })).toBe(false);
  });

  it("fails closed unless a trusted runtime supplies an explicit prepare-mode allowlist", () => {
    const empty = { automationExecution: { autonomy: "prepare" } };
    expect(isAutomationToolExecutionAllowed(empty)).toBe(false);
    const enabled = { automationExecution: {
      autonomy: "prepare", runtimeToolsEnabled: true,
      allowedToolNames: ["research_create_brief", "unknown_tool"],
    } };
    expect(getAutomationAllowedToolNames(enabled)).toEqual(["research_create_brief"]);
    expect(isAutomationToolExecutionAllowed(enabled)).toBe(true);
    expect(isAutomationToolAllowed(enabled, "research_create_brief")).toBe(true);
    expect(isAutomationToolAllowed(enabled, "content_create_draft")).toBe(false);
    expect(isAutomationToolExecutionAllowed({ automationExecution: {
      autonomy: "observe", runtimeToolsEnabled: true, allowedToolNames: ["research_search_saved_evidence"],
    } })).toBe(false);
  });
});
