import { describe, expect, it } from "vitest";
import { elapsedMilliseconds } from "./automation-monitor-timing";

describe("elapsedMilliseconds", () => {
  it("calculates exact stage durations from persisted timestamps", () => {
    expect(elapsedMilliseconds(
      new Date("2026-12-26T10:00:00.000Z"),
      new Date("2026-12-26T10:00:02.375Z"),
    )).toBe(2375);
  });

  it("returns null when either lifecycle boundary is unavailable", () => {
    expect(elapsedMilliseconds(null, new Date("2026-12-26T10:00:02.000Z"))).toBeNull();
    expect(elapsedMilliseconds(new Date("2026-12-26T10:00:00.000Z"), null)).toBeNull();
  });

  it("does not report negative durations for inconsistent persisted timestamps", () => {
    expect(elapsedMilliseconds(
      new Date("2026-12-26T10:00:02.000Z"),
      new Date("2026-12-26T10:00:01.000Z"),
    )).toBe(0);
  });

  it("rejects invalid date objects instead of returning NaN", () => {
    expect(elapsedMilliseconds(new Date(Number.NaN), new Date("2026-12-26T10:00:01.000Z"))).toBeNull();
  });
});
