import { describe, expect, it } from "vitest";
import { isMonitorQuietPeriodActive, shouldEmitMonitorSignal } from "./automation-monitor-state";

describe("research monitor durable state policy", () => {
  it("suppresses existing matches while establishing a baseline", () => {
    expect(shouldEmitMonitorSignal({
      matched: true, changed: true, needsBaseline: true,
      baselineMode: "suppress_existing", quietPeriodActive: false,
    })).toBe(false);
  });

  it("emits existing matches when explicitly configured, including after a version reset", () => {
    expect(shouldEmitMonitorSignal({
      matched: true, changed: false, needsBaseline: true,
      baselineMode: "emit_existing", quietPeriodActive: false,
    })).toBe(true);
  });

  it("emits only new or changed matches after baseline completion", () => {
    const base = { matched: true, needsBaseline: false, baselineMode: "suppress_existing" as const, quietPeriodActive: false };
    expect(shouldEmitMonitorSignal({ ...base, changed: false })).toBe(false);
    expect(shouldEmitMonitorSignal({ ...base, changed: true })).toBe(true);
    expect(shouldEmitMonitorSignal({ ...base, changed: true, matched: false })).toBe(false);
  });

  it("suppresses matches inside a quiet period and resumes at its exact expiry", () => {
    const lastSignalAt = new Date("2026-12-26T10:00:00.000Z");
    expect(isMonitorQuietPeriodActive(lastSignalAt, 30, new Date("2026-12-26T10:29:59.999Z"))).toBe(true);
    expect(isMonitorQuietPeriodActive(lastSignalAt, 30, new Date("2026-12-26T10:30:00.000Z"))).toBe(false);
    expect(isMonitorQuietPeriodActive(lastSignalAt, 0, new Date("2026-12-26T10:00:01.000Z"))).toBe(false);
  });

  it("fails closed for malformed quiet-period values", () => {
    const lastSignalAt = new Date("2026-12-26T10:00:00.000Z");
    expect(isMonitorQuietPeriodActive(lastSignalAt, -1, new Date("2026-12-26T10:00:01.000Z"))).toBe(false);
    expect(isMonitorQuietPeriodActive(lastSignalAt, 1.5, new Date("2026-12-26T10:00:01.000Z"))).toBe(false);
  });
});
