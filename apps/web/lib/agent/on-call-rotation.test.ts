import { describe, expect, it } from "vitest";
import { getCurrentOnCallMember } from "./on-call-rotation";

describe("on-call rotation resolver", () => {
  const startsAt = new Date("2026-12-01T00:00:00.000Z");
  const members = [{ userId: "user-a", position: 1 }, { userId: "user-b", position: 2 }, { userId: "user-c", position: 3 }];

  it("cycles through ordered members at exact interval boundaries", () => {
    expect(getCurrentOnCallMember({ startsAt, intervalMinutes: 60, now: new Date("2026-12-01T00:59:59.000Z"), members })).toBe("user-a");
    expect(getCurrentOnCallMember({ startsAt, intervalMinutes: 60, now: new Date("2026-12-01T01:00:00.000Z"), members })).toBe("user-b");
    expect(getCurrentOnCallMember({ startsAt, intervalMinutes: 60, now: new Date("2026-12-01T03:00:00.000Z"), members })).toBe("user-a");
  });

  it("returns no member before the rotation starts or when the roster is empty", () => {
    expect(getCurrentOnCallMember({ startsAt, intervalMinutes: 60, now: new Date("2026-11-30T23:59:59.000Z"), members })).toBeNull();
    expect(getCurrentOnCallMember({ startsAt, intervalMinutes: 60, now: new Date("2026-12-01T00:00:00.000Z"), members: [] })).toBeNull();
  });

  it("rejects invalid rotation intervals", () => {
    expect(getCurrentOnCallMember({ startsAt, intervalMinutes: 10, now: startsAt, members })).toBeNull();
    expect(getCurrentOnCallMember({ startsAt, intervalMinutes: 10_081, now: startsAt, members })).toBeNull();
  });
});
