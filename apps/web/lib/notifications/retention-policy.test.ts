import { describe, expect, it } from "vitest";
import {
  NOTIFICATION_CLEANUP_BATCH_SIZE,
  NOTIFICATION_READ_RETENTION_DAYS,
  getNotificationReadRetentionCutoff,
} from "./retention-policy";

describe("notification retention policy", () => {
  it("retains read inbox entries for 180 days", () => {
    const now = new Date("2026-12-01T12:00:00.000Z");
    expect(getNotificationReadRetentionCutoff(now).toISOString()).toBe("2026-06-04T12:00:00.000Z");
    expect(NOTIFICATION_READ_RETENTION_DAYS).toBe(180);
  });

  it("bounds each cleanup invocation", () => {
    expect(NOTIFICATION_CLEANUP_BATCH_SIZE).toBe(500);
  });
});
