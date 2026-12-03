import { describe, expect, it } from "vitest";
import {
  internalEventRunIdempotencyKey,
  MAX_INTERNAL_EVENT_DEPTH,
  resolveInternalEventSubscriptions,
  type InternalEventSignal,
  type InternalEventSubscription,
} from "../../../../packages/agent-runtime/src/automation-resolver";

const signal: InternalEventSignal = {
  id: "signal-1",
  workspaceId: 42,
  eventType: "content.approval_requested",
  depth: 0,
};

function subscription(overrides: Partial<InternalEventSubscription> = {}): InternalEventSubscription {
  return {
    id: "automation-1",
    workspaceId: 42,
    status: "active",
    triggerType: "internal_event",
    currentVersion: 3,
    triggerConfig: { eventTypes: ["content.approval_requested"] },
    ...overrides,
  };
}

describe("internal event subscription resolver", () => {
  it("matches only active subscriptions in the signal workspace", () => {
    expect(resolveInternalEventSubscriptions(signal, [
      subscription({ id: "matching" }),
      subscription({ id: "other-workspace", workspaceId: 7 }),
      subscription({ id: "paused", status: "paused" }),
      subscription({ id: "manual", triggerType: "manual" }),
      subscription({ id: "other-event", triggerConfig: { eventTypes: ["agent.run_succeeded"] } }),
    ])).toEqual([{ automationId: "matching", version: 3 }]);
  });

  it("requires an exact event type and a bounded event subscription", () => {
    expect(resolveInternalEventSubscriptions(signal, [
      subscription({ triggerConfig: { eventTypes: ["content.*"] } }),
      subscription({ triggerConfig: { eventTypes: [] } }),
      subscription({ triggerConfig: { eventTypes: ["content.approval_requested", 4] } }),
      subscription({ triggerConfig: null }),
    ])).toEqual([]);
  });

  it("fails closed for malformed identity, version and recursion depth", () => {
    expect(resolveInternalEventSubscriptions({ ...signal, workspaceId: 0 }, [subscription()])).toEqual([]);
    expect(resolveInternalEventSubscriptions({ ...signal, depth: -1 }, [subscription()])).toEqual([]);
    expect(resolveInternalEventSubscriptions({ ...signal, depth: MAX_INTERNAL_EVENT_DEPTH }, [subscription()])).toEqual([]);
    expect(resolveInternalEventSubscriptions(signal, [subscription({ currentVersion: 0 })])).toEqual([]);
  });

  it("returns deterministic ordering independent of subscription order", () => {
    const input = [subscription({ id: "z" }), subscription({ id: "a" })];
    expect(resolveInternalEventSubscriptions(signal, input)).toEqual([
      { automationId: "a", version: 3 },
      { automationId: "z", version: 3 },
    ]);
  });

  it("builds a stable idempotency key for signal delivery retries", () => {
    expect(internalEventRunIdempotencyKey("signal-1", "automation-1"))
      .toBe("internal-event:signal-1:automation-1");
    expect(internalEventRunIdempotencyKey("signal-1", "automation-1"))
      .toBe(internalEventRunIdempotencyKey("signal-1", "automation-1"));
  });
});
