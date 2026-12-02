import { describe, expect, it } from "vitest";
import {
  AGENT_WORKFLOW_DISPATCH_MAX_ATTEMPTS,
  AGENT_WORKFLOW_DISPATCH_MAX_DELAY_MS,
  classifyAgentDispatchFailure,
  getAgentDispatchRetryDelayMs,
  shouldRetryAgentDispatch,
} from "./agent-dispatch-policy";

describe("agent workflow dispatch retry policy", () => {
  it("classifies transient infrastructure errors without retaining exception text", () => {
    expect(classifyAgentDispatchFailure(new Error("request timed out at upstream"))).toEqual({
      failureClass: "transient",
      errorCode: "workflow_dispatch_transient",
    });
  });

  it("does not retry configuration and authorization failures", () => {
    const failure = classifyAgentDispatchFailure(new Error("workflow not configured"));
    expect(failure.failureClass).toBe("configuration");
    expect(shouldRetryAgentDispatch({ attemptCount: 1, failureClass: failure.failureClass })).toBe(false);
  });

  it("bounds unknown errors to a finite retry budget", () => {
    const failure = classifyAgentDispatchFailure(new Error("opaque runtime exception"));
    expect(failure.failureClass).toBe("unknown");
    expect(shouldRetryAgentDispatch({ attemptCount: 1, failureClass: failure.failureClass })).toBe(true);
    expect(shouldRetryAgentDispatch({
      attemptCount: AGENT_WORKFLOW_DISPATCH_MAX_ATTEMPTS,
      failureClass: failure.failureClass,
    })).toBe(false);
  });

  it("uses increasing capped backoff with deterministic jitter", () => {
    const delays = [1, 2, 3, 4].map(getAgentDispatchRetryDelayMs);
    expect(delays[1]).toBeGreaterThan(delays[0]);
    expect(getAgentDispatchRetryDelayMs(4)).toBe(delays[3]);
    expect(getAgentDispatchRetryDelayMs(30)).toBeLessThanOrEqual(AGENT_WORKFLOW_DISPATCH_MAX_DELAY_MS * 1.1);
  });

  it("rejects invalid attempt counters", () => {
    expect(() => getAgentDispatchRetryDelayMs(0)).toThrow(RangeError);
    expect(() => getAgentDispatchRetryDelayMs(1.5)).toThrow(RangeError);
  });
});
