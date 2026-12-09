import { describe, expect, it } from "vitest";
import { buildAutomationCorrelationContext } from "./automation-correlation";

const base = {
  correlationId: "11111111-1111-4111-8111-111111111111",
  causationId: "22222222-2222-4222-8222-222222222222",
  signalId: "33333333-3333-4333-8333-333333333333",
  dispatchId: 42,
  depth: 2,
  occurredAt: new Date("2026-12-09T10:00:00.000Z"),
  receivedAt: new Date("2026-12-09T10:00:03.500Z"),
};

describe("automation correlation context", () => {
  it("preserves correlation, causation and original event timing", () => {
    expect(buildAutomationCorrelationContext(base)).toEqual({
      correlationId: base.correlationId,
      causationId: base.causationId,
      signalId: base.signalId,
      dispatchId: 42,
      depth: 2,
      occurredAt: "2026-12-09T10:00:00.000Z",
      receivedAt: "2026-12-09T10:00:03.500Z",
      deliveryLagMs: 3500,
    });
  });

  it("retains negative delivery lag rather than silently rewriting producer time", () => {
    expect(buildAutomationCorrelationContext({
      ...base,
      occurredAt: new Date("2026-12-09T10:00:05.000Z"),
    }).deliveryLagMs).toBe(-1500);
  });

  it.each([
    { correlationId: "not-a-uuid" },
    { signalId: "not-a-uuid" },
    { causationId: "not-a-uuid" },
    { dispatchId: 0 },
    { depth: 16 },
    { depth: -1 },
    { occurredAt: new Date("invalid") },
  ])("rejects malformed correlation input: %o", (override) => {
    expect(() => buildAutomationCorrelationContext({ ...base, ...override })).toThrow("invalid_automation_correlation_context");
  });
});
