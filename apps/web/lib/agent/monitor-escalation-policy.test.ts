import { describe, expect, it } from "vitest";
import { isEscalationStageDue, isSeverityAtLeast } from "./monitor-escalation-policy";

describe("monitor escalation policy", () => {
  const firstSeenAt = new Date("2026-12-04T00:00:00.000Z");
  const now = new Date("2026-12-04T04:00:00.000Z");

  it("orders severity levels", () => {
    expect(isSeverityAtLeast("critical", "warning")).toBe(true);
    expect(isSeverityAtLeast("warning", "critical")).toBe(false);
    expect(isSeverityAtLeast("info", "info")).toBe(true);
  });

  it("runs a due stage only for an open incident that meets severity", () => {
    expect(isEscalationStageDue({ status: "open", severity: "critical", minimumSeverity: "warning", firstSeenAt, now, afterMinutes: 240, alreadyExecuted: false })).toBe(true);
    expect(isEscalationStageDue({ status: "open", severity: "info", minimumSeverity: "warning", firstSeenAt, now, afterMinutes: 60, alreadyExecuted: false })).toBe(false);
    expect(isEscalationStageDue({ status: "acknowledged", severity: "critical", minimumSeverity: "warning", firstSeenAt, now, afterMinutes: 60, alreadyExecuted: false })).toBe(false);
    expect(isEscalationStageDue({ status: "open", severity: "critical", minimumSeverity: "warning", firstSeenAt, now, afterMinutes: 240, alreadyExecuted: true })).toBe(false);
  });

  it("does not run before the configured delay", () => {
    expect(isEscalationStageDue({ status: "open", severity: "critical", minimumSeverity: "critical", firstSeenAt, now: new Date("2026-12-04T03:59:59.000Z"), afterMinutes: 240, alreadyExecuted: false })).toBe(false);
  });
});
