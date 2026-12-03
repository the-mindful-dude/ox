import { describe, expect, it } from "vitest";
import {
  AUTOMATION_DISPATCH_MAX_DELAY_MS,
  planAutomationDispatchRetry,
} from "../../../../packages/agent-runtime/src/automation-dispatch";

const now = new Date("2026-12-03T10:00:00.000Z");

describe("automation dispatch retry policy", () => {
  it("retries transient failures with bounded exponential backoff", () => {
    const first = planAutomationDispatchRetry({
      attemptCount: 1, failure: { retryable: true, code: "provider_timeout" }, now,
    });
    expect(first.status).toBe("queued");
    expect(first.availableAt?.getTime()).toBe(now.getTime() + 1_000);

    const fifth = planAutomationDispatchRetry({
      attemptCount: 5, failure: { retryable: true, code: "worker_unavailable" }, now,
    });
    expect(fifth.availableAt?.getTime()).toBe(now.getTime() + 16_000);
  });

  it("dead-letters permanent failures immediately", () => {
    expect(planAutomationDispatchRetry({
      attemptCount: 1, failure: { retryable: false, code: "invalid_snapshot" }, now,
    })).toMatchObject({ status: "dead_lettered", availableAt: null, errorCode: "invalid_snapshot" });
  });

  it("dead-letters exhausted retry attempts", () => {
    expect(planAutomationDispatchRetry({
      attemptCount: 8, failure: { retryable: true, code: "provider_timeout" }, now,
    })).toMatchObject({ status: "dead_lettered", availableAt: null });
  });

  it("caps retry delay and rejects invalid state", () => {
    const result = planAutomationDispatchRetry({
      attemptCount: 20, maxAttempts: 20,
      failure: { retryable: true, code: "temporary_error" }, now,
    });
    expect(result.status).toBe("dead_lettered");
    expect(AUTOMATION_DISPATCH_MAX_DELAY_MS).toBe(900_000);
    expect(() => planAutomationDispatchRetry({
      attemptCount: 0, failure: { retryable: true, code: "temporary_error" }, now,
    })).toThrow("invalid_automation_dispatch_retry");
  });
});
