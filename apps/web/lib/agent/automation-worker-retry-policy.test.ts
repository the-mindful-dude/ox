import { describe, expect, it } from "vitest";
import { getAutomationWorkerRetryAfterSeconds } from "./automation-worker-retry-policy";

describe("automation worker retry guidance", () => {
  it("does not request a retry for a successful tick", () => {
    expect(getAutomationWorkerRetryAfterSeconds(0, {})).toBeNull();
    expect(getAutomationWorkerRetryAfterSeconds(-1, {})).toBeNull();
    expect(getAutomationWorkerRetryAfterSeconds(1.5, {})).toBeNull();
  });

  it("uses a bounded default and accepts configured values within limits", () => {
    expect(getAutomationWorkerRetryAfterSeconds(1, {})).toBe(300);
    expect(getAutomationWorkerRetryAfterSeconds(1, { AUTOMATION_WORKER_RETRY_AFTER_SECONDS: "60" })).toBe(60);
    expect(getAutomationWorkerRetryAfterSeconds(1, { AUTOMATION_WORKER_RETRY_AFTER_SECONDS: "30" })).toBe(30);
    expect(getAutomationWorkerRetryAfterSeconds(1, { AUTOMATION_WORKER_RETRY_AFTER_SECONDS: "3600" })).toBe(3600);
  });

  it("falls back for malformed or out-of-range configuration", () => {
    for (const value of ["", "abc", "29", "3601", "1.5", "-1"]) {
      expect(getAutomationWorkerRetryAfterSeconds(1, { AUTOMATION_WORKER_RETRY_AFTER_SECONDS: value })).toBe(300);
    }
  });
});
