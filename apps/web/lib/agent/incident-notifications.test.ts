import { describe, expect, it } from "vitest";
import { planIncidentDeliveryRetry } from "./incident-notifications";

describe("incident notification delivery retry policy", () => {
  const now = new Date("2026-12-04T12:00:00.000Z");

  it("uses bounded exponential retry delays", () => {
    expect(planIncidentDeliveryRetry(1, 8, true, now)).toEqual({
      status: "retrying", availableAt: new Date("2026-12-04T12:00:30.000Z"),
    });
    expect(planIncidentDeliveryRetry(4, 8, true, now).availableAt).toEqual(new Date("2026-12-04T12:04:00.000Z"));
  });

  it("caps retry delay at six hours", () => {
    expect(planIncidentDeliveryRetry(12, 20, true, now).availableAt).toEqual(new Date("2026-12-04T18:00:00.000Z"));
  });

  it("dead-letters permanent failures", () => {
    expect(planIncidentDeliveryRetry(1, 8, false, now)).toEqual({ status: "dead_lettered", availableAt: null });
  });

  it("dead-letters when the configured attempt budget is exhausted", () => {
    expect(planIncidentDeliveryRetry(8, 8, true, now)).toEqual({ status: "dead_lettered", availableAt: null });
  });

  it("rejects invalid retry state", () => {
    expect(() => planIncidentDeliveryRetry(0, 8, true, now)).toThrow("incident_delivery_retry_state_invalid");
    expect(() => planIncidentDeliveryRetry(1, 21, true, now)).toThrow("incident_delivery_retry_state_invalid");
    expect(() => planIncidentDeliveryRetry(1, 8, true, new Date("invalid"))).toThrow("incident_delivery_retry_state_invalid");
  });
});
