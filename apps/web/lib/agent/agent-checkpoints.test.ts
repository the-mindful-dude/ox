import { describe, expect, it } from "vitest";
import { hashCheckpointInput, validateCheckpoint } from "./agent-checkpoint-validation";

describe("agent checkpoint validation", () => {
  const valid = {
    checkpointKey: "round:0",
    checkpointType: "model_round" as const,
    requestHash: "a".repeat(64),
    payload: { text: "completed response", toolCalls: [] },
  };

  it("accepts bounded, immutable checkpoint envelopes", () => {
    expect(() => validateCheckpoint(valid)).not.toThrow();
  });

  it("hashes object inputs independent of property insertion order", () => {
    expect(hashCheckpointInput({ run: 1, round: 2 })).toBe(hashCheckpointInput({ round: 2, run: 1 }));
    expect(hashCheckpointInput({ run: 1, round: 2 })).not.toBe(hashCheckpointInput({ run: 1, round: 3 }));
  });

  it("rejects invalid keys, hashes and oversized payloads", () => {
    expect(() => validateCheckpoint({ ...valid, checkpointKey: "../round" })).toThrow("invalid_checkpoint_key");
    expect(() => validateCheckpoint({ ...valid, requestHash: "not-a-hash" })).toThrow("invalid_checkpoint_hash");
    expect(() => validateCheckpoint({ ...valid, payload: { text: "x".repeat(50_000) } })).toThrow("checkpoint_payload_too_large");
  });
});
