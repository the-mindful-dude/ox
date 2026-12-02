import { describe, expect, it } from "vitest";
import { canScheduleContent, parseScheduleDate } from "./content-lifecycle";

describe("content scheduling policy", () => {
  it("requires the current revision to be approved and recorded", () => {
    expect(canScheduleContent({ status: "approved", revision: 3, approvedRevision: 3, hasRecordedApproval: true })).toBe(true);
    expect(canScheduleContent({ status: "approved", revision: 4, approvedRevision: 3, hasRecordedApproval: true })).toBe(false);
    expect(canScheduleContent({ status: "approved", revision: 3, approvedRevision: 3, hasRecordedApproval: false })).toBe(false);
    expect(canScheduleContent({ status: "needs_review", revision: 3, approvedRevision: null, hasRecordedApproval: false })).toBe(false);
  });

  it("requires an explicit offset and a future instant", () => {
    const now = new Date("2026-12-01T10:00:00.000Z");
    expect(parseScheduleDate({ scheduledAt: "2026-12-01T12:00:00+01:00", timezone: "Africa/Lagos", now }).ok).toBe(true);
    expect(parseScheduleDate({ scheduledAt: "2026-12-01T12:00:00", timezone: "Africa/Lagos", now }).ok).toBe(false);
    expect(parseScheduleDate({ scheduledAt: "2026-12-01T09:00:00Z", timezone: "UTC", now }).ok).toBe(false);
  });

  it("rejects invalid timezones and excessive scheduling horizons", () => {
    const now = new Date("2026-12-01T10:00:00.000Z");
    expect(parseScheduleDate({ scheduledAt: "2026-12-02T10:00:00Z", timezone: "Mars/Olympus", now }).ok).toBe(false);
    expect(parseScheduleDate({ scheduledAt: "2028-01-01T10:00:00Z", timezone: "UTC", now }).ok).toBe(false);
  });
});
