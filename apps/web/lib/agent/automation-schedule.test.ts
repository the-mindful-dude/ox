import { describe, expect, it } from "vitest";
import {
  evaluateAutomationSchedule,
  instantToLocalDateTime,
  isCronScheduleMatch,
  isValidCronExpression,
  latestDueCronSlot,
  localDateTimeToInstant,
  parseAutomationScheduleConfig,
} from "./automation-schedule";

describe("cron schedule matching", () => {
  it("matches the configured IANA timezone", () => {
    expect(isCronScheduleMatch("30 9 * * *", "Africa/Lagos", new Date("2026-12-03T08:30:00Z"))).toBe(true);
  });

  it("supports ranges, lists and steps", () => {
    expect(isCronScheduleMatch("*/15 9-10 1,3 * 1-5", "UTC", new Date("2026-12-03T09:30:00Z"))).toBe(true);
  });

  it("uses UTC instants as distinct slots across repeated DST wall time", () => {
    const slot = latestDueCronSlot({
      expression: "30 1 * * *", timezone: "America/New_York",
      after: new Date("2026-11-01T04:00:00Z"), through: new Date("2026-11-01T07:00:00Z"),
    });
    expect(slot?.toISOString()).toBe("2026-11-01T06:30:00.000Z");
  });

  it("validates cron field ranges before saving", () => {
    expect(isValidCronExpression("0 9 * * 1-5")).toBe(true);
    expect(isValidCronExpression("61 9 * * *")).toBe(false);
    expect(isValidCronExpression("0 25 * * *")).toBe(false);
  });

  it("rejects invalid expressions and timezones", () => {
    expect(isCronScheduleMatch("61 * * * *", "UTC", new Date())).toBe(false);
    expect(isCronScheduleMatch("* * * * *", "Invalid/Zone", new Date())).toBe(false);
  });
});

describe("one-time schedule wall-clock conversion", () => {
  it("converts and round-trips a local time in an IANA timezone", () => {
    const instant = localDateTimeToInstant("2026-12-03T09:30", "Africa/Lagos");
    expect(instant?.toISOString()).toBe("2026-12-03T08:30:00.000Z");
    expect(instantToLocalDateTime(instant!, "Africa/Lagos")).toBe("2026-12-03T09:30");
  });

  it("chooses the earlier occurrence of an ambiguous fall-back time", () => {
    const instant = localDateTimeToInstant("2026-11-01T01:30", "America/New_York");
    expect(instant?.toISOString()).toBe("2026-11-01T05:30:00.000Z");
  });

  it("rejects nonexistent spring-forward wall-clock times", () => {
    expect(localDateTimeToInstant("2026-03-08T02:30", "America/New_York")).toBeNull();
  });

  it("rejects invalid calendar values and timezone identifiers", () => {
    expect(localDateTimeToInstant("2026-02-30T12:00", "UTC")).toBeNull();
    expect(localDateTimeToInstant("2026-12-03T12:00", "Invalid/Zone")).toBeNull();
  });
});

describe("automation schedule configuration", () => {
  it("reads legacy cron snapshots as recurring latest-due schedules", () => {
    expect(parseAutomationScheduleConfig({ expression: "0 9 * * *", timezone: "UTC" })).toEqual({
      mode: "recurring",
      expression: "0 9 * * *",
      timezone: "UTC",
      missedRunPolicy: "latest_due_slot",
      gracePeriodMinutes: 1440,
    });
  });

  it("validates one-time and recurring missed-run policies", () => {
    expect(parseAutomationScheduleConfig({
      mode: "once", runAt: "2026-12-03T08:30:00.000Z", timezone: "UTC",
      missedRunPolicy: "run_once", gracePeriodMinutes: 60,
    })).toMatchObject({ mode: "once", missedRunPolicy: "run_once" });
    expect(parseAutomationScheduleConfig({
      mode: "once", runAt: "2026-12-03", timezone: "UTC",
    })).toBeNull();
    expect(parseAutomationScheduleConfig({
      mode: "recurring", expression: "0 9 * * *", timezone: "UTC",
      missedRunPolicy: "retry_everything",
    })).toBeNull();
    expect(parseAutomationScheduleConfig({
      mode: "recurring", expression: "0 9 * * *", timezone: "UTC",
      gracePeriodMinutes: 10081,
    })).toBeNull();
  });
});

describe("automation schedule evaluation", () => {
  const after = new Date("2026-12-03T00:00:00.000Z");

  it("holds a one-time schedule until its exact instant is due", () => {
    const config = parseAutomationScheduleConfig({
      mode: "once", runAt: "2026-12-03T08:30:00.000Z", timezone: "UTC",
      missedRunPolicy: "run_once", gracePeriodMinutes: 60,
    })!;
    expect(evaluateAutomationSchedule({ config, after, through: new Date("2026-12-03T08:29:59.999Z") }))
      .toEqual({ status: "not_due" });
    expect(evaluateAutomationSchedule({ config, after, through: new Date("2026-12-03T08:30:00.000Z") }))
      .toEqual({ status: "due", slot: new Date("2026-12-03T08:30:00.000Z") });
  });

  it("runs a missed one-time schedule once when the policy permits catch-up", () => {
    const config = parseAutomationScheduleConfig({
      mode: "once", runAt: "2026-12-03T08:30:00.000Z", timezone: "UTC",
      missedRunPolicy: "run_once", gracePeriodMinutes: 60,
    })!;
    expect(evaluateAutomationSchedule({ config, after, through: new Date("2026-12-04T08:30:00.000Z") }).status).toBe("due");
  });

  it("marks a one-time schedule missed after its configured grace period", () => {
    const config = parseAutomationScheduleConfig({
      mode: "once", runAt: "2026-12-03T08:30:00.000Z", timezone: "UTC",
      missedRunPolicy: "skip", gracePeriodMinutes: 30,
    })!;
    expect(evaluateAutomationSchedule({ config, after, through: new Date("2026-12-03T09:01:00.000Z") }))
      .toEqual({ status: "missed", slot: new Date("2026-12-03T08:30:00.000Z") });
  });

  it("uses a bounded initial lookback for recurring schedules without a cursor", () => {
    const config = parseAutomationScheduleConfig({
      mode: "recurring", expression: "0 9 * * *", timezone: "Africa/Lagos",
      missedRunPolicy: "latest_due_slot", gracePeriodMinutes: 1440,
    })!;
    expect(evaluateAutomationSchedule({ config, after: new Date("2026-12-02T08:30:00Z"), through: new Date("2026-12-03T08:30:00Z") }))
      .toEqual({ status: "due", slot: new Date("2026-12-03T08:00:00Z") });
  });

  it("skips a recurring slot that exceeds the configured lateness window", () => {
    const config = parseAutomationScheduleConfig({
      mode: "recurring", expression: "0 9 * * *", timezone: "UTC",
      missedRunPolicy: "skip", gracePeriodMinutes: 30,
    })!;
    expect(evaluateAutomationSchedule({ config, after: new Date("2026-12-03T08:00:00Z"), through: new Date("2026-12-03T10:00:00Z") }))
      .toEqual({ status: "missed", slot: new Date("2026-12-03T09:00:00Z") });
  });
});
