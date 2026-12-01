import { describe, expect, it } from "vitest";
import {
  getModelAttemptRetentionCutoff,
  MODEL_ATTEMPT_CLEANUP_BATCH_SIZE,
  MODEL_ATTEMPT_RETENTION_DAYS,
} from "./model-attempt-retention";

describe("model attempt retention", () => {
  it("retains completed telemetry for 90 days", () => {
    const now = new Date("2026-12-01T12:00:00.000Z");
    expect(getModelAttemptRetentionCutoff(now).toISOString()).toBe("2026-09-02T12:00:00.000Z");
    expect(MODEL_ATTEMPT_RETENTION_DAYS).toBe(90);
  });

  it("bounds each cleanup batch", () => {
    expect(MODEL_ATTEMPT_CLEANUP_BATCH_SIZE).toBe(1000);
  });
});
