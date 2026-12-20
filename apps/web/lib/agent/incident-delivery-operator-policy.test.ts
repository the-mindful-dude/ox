import { describe, expect, it } from "vitest";
import { getIncidentDeliveryOperatorActions } from "./incident-delivery-operator-policy";

describe("incident delivery operator action eligibility", () => {
  it("allows replay only for dead-lettered deliveries with an enabled destination", () => {
    expect(getIncidentDeliveryOperatorActions("dead_lettered", true)).toEqual({
      replay: true, retryNow: false, cancel: false,
    });
    expect(getIncidentDeliveryOperatorActions("dead_lettered", false)).toEqual({
      replay: false, retryNow: false, cancel: false,
    });
  });

  it("allows retry-now only for retrying deliveries with an enabled destination", () => {
    expect(getIncidentDeliveryOperatorActions("retrying", true)).toEqual({
      replay: false, retryNow: true, cancel: true,
    });
    expect(getIncidentDeliveryOperatorActions("retrying", false)).toEqual({
      replay: false, retryNow: false, cancel: true,
    });
  });

  it("allows cancellation only for queued and retrying deliveries", () => {
    expect(getIncidentDeliveryOperatorActions("queued", true)).toMatchObject({ cancel: true, replay: false, retryNow: false });
    for (const status of ["claimed", "succeeded", "dead_lettered", "cancelled", "unknown"]) {
      expect(getIncidentDeliveryOperatorActions(status, true).cancel).toBe(false);
    }
  });
});
