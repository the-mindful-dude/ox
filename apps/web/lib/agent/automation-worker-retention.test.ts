import { describe, expect, it } from "vitest";
import {
  DEFAULT_AUTOMATION_WORKER_RETENTION_DAYS,
  AUTOMATION_WORKER_RETENTION_BATCH_SIZE,
  getAutomationWorkerRetentionPolicy,
} from "./automation-worker-retention-policy";

describe("getAutomationWorkerRetentionPolicy", () => {
  it("uses a conservative default and a bounded cleanup batch", () => {
    expect(getAutomationWorkerRetentionPolicy(undefined)).toEqual({
      retentionDays: DEFAULT_AUTOMATION_WORKER_RETENTION_DAYS,
      batchSize: AUTOMATION_WORKER_RETENTION_BATCH_SIZE,
    });
  });

  it("accepts integer retention windows inside the supported range", () => {
    expect(getAutomationWorkerRetentionPolicy("30").retentionDays).toBe(30);
    expect(getAutomationWorkerRetentionPolicy("180").retentionDays).toBe(180);
    expect(getAutomationWorkerRetentionPolicy("365").retentionDays).toBe(365);
  });

  it.each(["", "0", "29", "366", "1.5", "-90", "NaN", "Infinity"])(
    "falls back safely for invalid retention value %s",
    (value) => {
      expect(getAutomationWorkerRetentionPolicy(value).retentionDays)
        .toBe(DEFAULT_AUTOMATION_WORKER_RETENTION_DAYS);
    },
  );
});
