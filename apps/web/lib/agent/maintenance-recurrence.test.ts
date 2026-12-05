import { describe, expect, it } from "vitest";
import { buildMaintenanceOccurrences, resolveZonedLocalTime, validateMaintenanceRecurrence } from "./maintenance-recurrence";

describe("maintenance recurrence", () => {
  const base = { timezone: "Africa/Lagos", recurrence: "weekly" as const, daysOfWeek: [], localStartTime: "02:30", durationMinutes: 120, startsOn: "2026-12-01", endsOn: null };
  it("validates timezone, duration and weekly weekday requirements", () => {
    expect(validateMaintenanceRecurrence(base)).toBe("weekdays_required");
    expect(validateMaintenanceRecurrence({ ...base, daysOfWeek: [1, 3] })).toBeNull();
    expect(validateMaintenanceRecurrence({ ...base, timezone: "Not/AZone", daysOfWeek: [1] })).toBe("invalid_timezone");
    expect(validateMaintenanceRecurrence({ ...base, durationMinutes: 10081, daysOfWeek: [1] })).toBe("invalid_duration");
  });
  it("keeps a weekly wall-clock time stable across timezone offsets", () => {
    const occurrences = buildMaintenanceOccurrences({ ...base, timezone: "America/New_York", daysOfWeek: [0], localStartTime: "09:00", startsOn: "2026-03-01", endsOn: "2026-03-22" }, new Date("2026-03-01T00:00:00Z"), 30);
    expect(occurrences.map((item) => item.startsAt.toISOString())).toEqual(["2026-03-01T14:00:00.000Z", "2026-03-08T13:00:00.000Z", "2026-03-15T13:00:00.000Z", "2026-03-22T13:00:00.000Z"]);
  });
  it("skips nonexistent spring-forward wall times", () => {
    expect(resolveZonedLocalTime({ year: 2026, month: 3, day: 8, hour: 2, minute: 30 }, "America/New_York")).toBeNull();
  });
  it("chooses the earlier occurrence of an ambiguous fall-back time", () => {
    expect(resolveZonedLocalTime({ year: 2026, month: 11, day: 1, hour: 1, minute: 30 }, "America/New_York")?.toISOString()).toBe("2026-11-01T05:30:00.000Z");
  });
  it("does not materialize future schedules beyond the rolling horizon", () => {
    const occurrences = buildMaintenanceOccurrences({ ...base, recurrence: "daily", daysOfWeek: [], startsOn: "2027-06-01" }, new Date("2026-12-02T00:00:00Z"), 45);
    expect(occurrences).toHaveLength(0);
  });
  it("does not materialize already-ended occurrences or dates outside the schedule", () => {
    const occurrences = buildMaintenanceOccurrences({ ...base, recurrence: "daily", daysOfWeek: [], localStartTime: "08:00", startsOn: "2026-12-01", endsOn: "2026-12-03" }, new Date("2026-12-02T09:30:00Z"), 10);
    expect(occurrences).toHaveLength(1);
    expect(occurrences[0].occurrenceKey).toBe("2026-12-03T08:00");
  });
  it("supports monthly day 31 with an explicit last-day policy", () => {
    const occurrences = buildMaintenanceOccurrences({
      ...base, recurrence: "monthly", daysOfWeek: [], startsOn: "2026-01-01", endsOn: "2026-04-30",
      monthlyMode: "day_of_month", dayOfMonth: 31, monthEndPolicy: "last_day",
      localStartTime: "09:00",
    }, new Date("2026-01-01T00:00:00Z"), 120);
    expect(occurrences.map((item) => item.occurrenceKey)).toEqual([
      "2026-01-31T09:00", "2026-02-28T09:00", "2026-03-31T09:00", "2026-04-30T09:00",
    ]);
  });
  it("skips short months when a day-of-month rule selects skip", () => {
    const occurrences = buildMaintenanceOccurrences({
      ...base, recurrence: "monthly", startsOn: "2026-01-01", endsOn: "2026-04-30",
      monthlyMode: "day_of_month", dayOfMonth: 31, monthEndPolicy: "skip", localStartTime: "09:00",
    }, new Date("2026-01-01T00:00:00Z"), 120);
    expect(occurrences.map((item) => item.occurrenceKey)).toEqual(["2026-01-31T09:00", "2026-03-31T09:00"]);
  });
  it("supports last weekday ordinals and month intervals", () => {
    const occurrences = buildMaintenanceOccurrences({
      ...base, recurrence: "monthly", startsOn: "2026-01-01", endsOn: "2026-04-30",
      monthlyMode: "nth_weekday", weekday: 5, weekOrdinal: -1, monthInterval: 2, localStartTime: "09:00",
    }, new Date("2026-01-01T00:00:00Z"), 120);
    expect(occurrences.map((item) => item.occurrenceKey)).toEqual(["2026-01-30T09:00", "2026-03-27T09:00"]);
  });
});
