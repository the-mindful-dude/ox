import { describe, expect, it, vi } from "vitest";
import { dispatchClaimedIncidentNotificationDeliveries } from "./incident-notification-dispatch";
import type { IncidentNotificationPayload, IncidentNotificationSendResult } from "./incident-notification-transport";

const row = (overrides: Record<string, unknown> = {}) => ({
  id: 41,
  attempt_id: 901,
  workspace_id: 7,
  destination_id: "destination-a",
  claim_token: "11111111-1111-4111-8111-111111111111",
  provider: "webhook",
  attempt_count: 2,
  max_attempts: 8,
  status: "claimed",
  previous_status: "queued",
  recovery_status: "claimed",
  encrypted_secret: Buffer.from("encrypted"),
  key_version: "integration-v1",
  idempotency_key: "event-key-41",
  event_type: "monitor.incident.opened",
  incident_id: "incident-41",
  created_at: "2026-12-20T12:00:00.000Z",
  payload: { title: "API degraded" },
  ...overrides,
});

const success: IncidentNotificationSendResult = {
  ok: true, statusCode: 204, errorCode: null, responseExcerpt: "",
};

function dependencies(send: (payload: IncidentNotificationPayload) => Promise<IncidentNotificationSendResult>) {
  const settlements: Array<Record<string, unknown>> = [];
  const sendMock = vi.fn(async (_config: unknown, _provider: string, payload: IncidentNotificationPayload) => send(payload));
  const settleMock = vi.fn(async (input: Record<string, unknown>) => {
    settlements.push(input);
    return true;
  });
  return {
    settlements, sendMock, settleMock,
    deps: {
      authorize: vi.fn(async () => "authorized" as const),
      decrypt: vi.fn((_secret: Buffer, context: string) => {
        expect(context).toMatch(/^incident-notification:7:destination-/);
        return { url: "https://hooks.example.com/ox" };
      }),
      send: sendMock,
      settle: settleMock,
      now: () => new Date("2026-12-20T12:01:00.000Z"),
    },
  };
}

describe("claimed notification dispatch", () => {
  it("dispatches independent claims concurrently and settles each with its own fencing token", async () => {
    let active = 0;
    let peak = 0;
    const harness = dependencies(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return success;
    });
    const rows = [
      row({ id: 41, claim_token: "11111111-1111-4111-8111-111111111111" }),
      row({ id: 42, claim_token: "22222222-2222-4222-8222-222222222222", destination_id: "destination-b" }),
      row({ id: 43, claim_token: "33333333-3333-4333-8333-333333333333", destination_id: "destination-c" }),
    ];

    const result = await dispatchClaimedIncidentNotificationDeliveries(rows, harness.deps);

    expect(peak).toBeGreaterThan(1);
    expect(result).toMatchObject({ claimed: 3, succeeded: 3, retrying: 0, deadLettered: 0, staleSettlements: 0 });
    expect(harness.settlements.map((entry) => [entry.id, entry.claimToken])).toEqual([
      [41, "11111111-1111-4111-8111-111111111111"],
      [42, "22222222-2222-4222-8222-222222222222"],
      [43, "33333333-3333-4333-8333-333333333333"],
    ]);
    expect(harness.sendMock).toHaveBeenCalledTimes(3);
  });

  it("does not decrypt, send or settle when the pre-send authorization gate rejects a claim", async () => {
    for (const authorization of ["cancelled", "retrying", "stale"] as const) {
      const harness = dependencies(async () => success);
      harness.deps.authorize = vi.fn(async () => authorization);
      const result = await dispatchClaimedIncidentNotificationDeliveries([row()], harness.deps);
      expect(harness.deps.authorize).toHaveBeenCalledWith({
        id: 41, attemptId: 901, claimToken: "11111111-1111-4111-8111-111111111111",
        encryptedSecret: Buffer.from("encrypted"), keyVersion: "integration-v1",
      });
      expect(harness.deps.decrypt).not.toHaveBeenCalled();
      expect(harness.sendMock).not.toHaveBeenCalled();
      expect(harness.settleMock).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        claimed: 1,
        cancelled: authorization === "cancelled" ? 1 : 0,
        retrying: authorization === "retrying" ? 1 : 0,
        staleSettlements: authorization === "stale" ? 1 : 0,
      });
    }
  });

  it("uses the stable delivery payload after reclaim and schedules retryable network failures", async () => {
    const harness = dependencies(async (payload) => {
      expect(payload.idempotencyKey).toBe("event-key-41");
      expect(payload.destinationId).toBe("destination-a");
      return { ok: false, statusCode: null, errorCode: "timeout", responseExcerpt: "" };
    });
    const result = await dispatchClaimedIncidentNotificationDeliveries([
      row({ previous_status: "claimed", attempt_count: 3 }),
    ], harness.deps);

    expect(result).toMatchObject({ claimed: 1, reclaimed: 1, retrying: 1, succeeded: 0 });
    expect(harness.settlements[0]).toMatchObject({
      id: 41, status: "retrying", errorCode: "timeout",
    });
    expect(harness.settlements[0].availableAt).toBeInstanceOf(Date);
  });

  it("dead-letters permanent failures and exhausted retry budgets", async () => {
    const permanent = dependencies(async () => ({
      ok: false, statusCode: 403, errorCode: "remote_rejected", responseExcerpt: "",
    }));
    const exhausted = dependencies(async () => ({
      ok: false, statusCode: 503, errorCode: "remote_server_error", responseExcerpt: "",
    }));
    const [permanentResult, exhaustedResult] = await Promise.all([
      dispatchClaimedIncidentNotificationDeliveries([row()], permanent.deps),
      dispatchClaimedIncidentNotificationDeliveries([row({ attempt_count: 8, max_attempts: 8 })], exhausted.deps),
    ]);
    expect(permanentResult.deadLettered).toBe(1);
    expect(exhaustedResult.deadLettered).toBe(1);
    expect(permanent.settlements[0]).toMatchObject({ status: "dead_lettered" });
    expect(exhausted.settlements[0]).toMatchObject({ status: "dead_lettered" });
  });

  it("does not count a delivery when its claim token lost the settlement race", async () => {
    const harness = dependencies(async () => success);
    harness.deps.settle = vi.fn(async () => false);
    const result = await dispatchClaimedIncidentNotificationDeliveries([row()], harness.deps);
    expect(result).toMatchObject({
      claimed: 1, succeeded: 0, retrying: 0, deadLettered: 0, staleSettlements: 1,
    });
  });

  it("isolates decrypt/send failures but lets database settlement failures escape for worker retry", async () => {
    const invalidConfig = dependencies(async () => success);
    invalidConfig.deps.decrypt = vi.fn(() => { throw new Error("bad ciphertext"); });
    const failedConfig = await dispatchClaimedIncidentNotificationDeliveries([row()], invalidConfig.deps);
    expect(failedConfig.deadLettered).toBe(1);
    expect(invalidConfig.sendMock).not.toHaveBeenCalled();
    expect(invalidConfig.settlements[0]).toMatchObject({
      status: "dead_lettered", errorCode: "delivery_configuration_invalid",
    });

    const settlementFailure = dependencies(async () => success);
    settlementFailure.deps.settle = vi.fn(async () => { throw new Error("database unavailable"); });
    await expect(dispatchClaimedIncidentNotificationDeliveries([row()], settlementFailure.deps))
      .rejects.toThrow("database unavailable");
  });

  it("waits for sibling deliveries to settle before surfacing a database failure", async () => {
    const harness = dependencies(async (payload) => {
      if (payload.deliveryId === "41") {
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      return success;
    });
    let completed = false;
    harness.deps.settle = vi.fn(async (input: { id: number }) => {
      if (input.id === 42) throw new Error("database unavailable");
      completed = true;
      return true;
    });

    await expect(dispatchClaimedIncidentNotificationDeliveries([
      row({ id: 41 }),
      row({ id: 42, destination_id: "destination-b", claim_token: "22222222-2222-4222-8222-222222222222" }),
    ], harness.deps)).rejects.toThrow("database unavailable");
    expect(completed).toBe(true);
    expect(harness.sendMock).toHaveBeenCalledTimes(2);
  });

  it("accounts for recovery-only rows without treating them as sends", async () => {
    const harness = dependencies(async () => success);
    const result = await dispatchClaimedIncidentNotificationDeliveries([
      row({ status: "cancelled", recovery_status: "cancelled" }),
      row({ status: "dead_lettered", recovery_status: "dead_lettered" }),
      row({ status: "claimed", recovery_status: "claimed" }),
    ], harness.deps);
    expect(result).toMatchObject({ claimed: 1, cancelled: 1, deadLettered: 1, succeeded: 1 });
    expect(harness.sendMock).toHaveBeenCalledTimes(1);
  });


  it("refuses to send a claimed delivery without its durable attempt record", async () => {
    const harness = dependencies(async () => success);
    await expect(dispatchClaimedIncidentNotificationDeliveries([
      row({ attempt_id: null }),
    ], harness.deps)).rejects.toThrow("incident_notification_attempt_missing");
    expect(harness.sendMock).not.toHaveBeenCalled();
    expect(harness.settleMock).not.toHaveBeenCalled();
  });

  it("retries unexpected transport rejections instead of dead-lettering them as invalid configuration", async () => {
    const harness = dependencies(async () => {
      throw new Error("socket reset");
    });

    const result = await dispatchClaimedIncidentNotificationDeliveries([row()], harness.deps);

    expect(result).toMatchObject({
      claimed: 1, retrying: 1, deadLettered: 0, succeeded: 0,
    });
    expect(harness.settlements[0]).toMatchObject({
      id: 41, status: "retrying", errorCode: "request_failed",
    });
  });

});
