import { describe, expect, it } from "vitest";
import { isValidAgentRecoveryIdempotencyKey } from "./agent-workflow-dispatch-recovery";

describe("agent Workflow dispatch recovery input", () => {
  it("accepts bounded idempotency keys and rejects malformed or oversized values", () => {
    expect(isValidAgentRecoveryIdempotencyKey("operator-recovery:123")).toBe(true);
    expect(isValidAgentRecoveryIdempotencyKey("short")).toBe(false);
    expect(isValidAgentRecoveryIdempotencyKey("invalid key value")).toBe(false);
    expect(isValidAgentRecoveryIdempotencyKey("x".repeat(129))).toBe(false);
    expect(isValidAgentRecoveryIdempotencyKey(null)).toBe(false);
  });
});
