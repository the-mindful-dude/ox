import { describe, expect, it } from "vitest";
import { classifyModelAttemptError } from "./model-attempt-classification";

describe("model attempt telemetry", () => {
  it("retains bounded machine-readable provider error codes", () => {
    expect(classifyModelAttemptError({ code: "rate_limit_exceeded" })).toBe("rate_limit_exceeded");
  });

  it("does not persist arbitrary error messages", () => {
    expect(classifyModelAttemptError(new Error("secret prompt text"))).toBe("provider_request_failed");
    expect(classifyModelAttemptError({ code: "provider failed with token abc" })).toBe("provider_request_failed");
  });

  it("rejects oversized and malformed codes", () => {
    expect(classifyModelAttemptError({ code: "x".repeat(101) })).toBe("provider_request_failed");
    expect(classifyModelAttemptError(null)).toBe("provider_request_failed");
  });
});
