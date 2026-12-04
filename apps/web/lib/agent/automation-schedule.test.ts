import { describe, expect, it } from "vitest";
import { isCronScheduleMatch, isValidCronExpression, latestDueCronSlot } from "./automation-schedule";
describe("cron schedule matching", () => {
  it("matches the configured IANA timezone", () => expect(isCronScheduleMatch("30 9 * * *", "Africa/Lagos", new Date("2026-12-03T08:30:00Z"))).toBe(true));
  it("supports ranges, lists and steps", () => expect(isCronScheduleMatch("*/15 9-10 1,3 * 1-5", "UTC", new Date("2026-12-03T09:30:00Z"))).toBe(true));
  it("uses UTC instants as distinct slots across repeated DST wall time", () => {
    const slot = latestDueCronSlot({ expression: "30 1 * * *", timezone: "America/New_York", after: new Date("2026-11-01T04:00:00Z"), through: new Date("2026-11-01T07:00:00Z") });
    expect(slot?.toISOString()).toBe("2026-11-01T06:30:00.000Z");
  });
  it("validates cron field ranges before saving", () => { expect(isValidCronExpression("0 9 * * 1-5")).toBe(true); expect(isValidCronExpression("61 9 * * *")).toBe(false); expect(isValidCronExpression("0 25 * * *")).toBe(false); });
  it("rejects invalid expressions and timezones", () => {
    expect(isCronScheduleMatch("61 * * * *", "UTC", new Date())).toBe(false);
    expect(isCronScheduleMatch("* * * * *", "Invalid/Zone", new Date())).toBe(false);
  });
});