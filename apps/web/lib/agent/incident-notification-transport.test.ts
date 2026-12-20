import { describe, expect, it } from "vitest";
import { postPinnedIncidentNotification, type IncidentNotificationPayload } from "./incident-notification-transport";

const payload: IncidentNotificationPayload = {
  deliveryId: "delivery-42", destinationId: "destination-a",
  idempotencyKey: "incident-opened:workspace-7:delivery-42",
  event: "monitor.incident.opened", incidentId: "incident-42",
  workspaceId: 7, occurredAt: "2026-12-20T12:00:00.000Z",
  data: { title: "API availability degraded", severity: "critical" },
};

describe("incident notification transport", () => {
  it("preserves receiver idempotency when acceptance succeeds but the response is lost", async () => {
    const effects = new Map<string, number>();
    const observed: Array<{ address: string; body: string; key: string }> = [];
    let requestCount = 0;
    const dependencies = {
      resolveAddresses: async (hostname: string) => {
        expect(hostname).toBe("hooks.example.com");
        return [{ address: "93.184.216.34", family: 4 }];
      },
      sendRequest: async (input: { address: string; body: string; headers: Record<string, string> }) => {
        requestCount++;
        const key = input.headers["x-ox-idempotency-key"];
        observed.push({ address: input.address, body: input.body, key });
        if (!effects.has(key)) effects.set(key, 1);
        if (requestCount === 1) return { ok: false, statusCode: null, errorCode: "timeout", responseExcerpt: "" };
        return { ok: true, statusCode: 200, errorCode: null, responseExcerpt: "duplicate suppressed" };
      },
    };

    const first = await postPinnedIncidentNotification("https://hooks.example.com/ox", "webhook", {}, payload, dependencies);
    const second = await postPinnedIncidentNotification("https://hooks.example.com/ox", "webhook", {}, payload, dependencies);

    expect(first).toMatchObject({ ok: false, errorCode: "timeout" });
    expect(second).toMatchObject({ ok: true, statusCode: 200 });
    expect(requestCount).toBe(2);
    expect([...effects.values()]).toEqual([1]);
    expect(observed[0]?.address).toBe("93.184.216.34");
    expect(observed[1]?.key).toBe(observed[0]?.key);
    expect(observed[0]?.body).toBe(observed[1]?.body);
  });

  it("scopes Resend idempotency keys to destinations sharing one provider account", async () => {
    const keys: string[] = [];
    const dependencies = {
      resolveAddresses: async () => [{ address: "93.184.216.34", family: 4 }],
      sendRequest: async (input: { headers: Record<string, string> }) => {
        keys.push(input.headers["idempotency-key"]);
        return { ok: true, statusCode: 200, errorCode: null, responseExcerpt: "" };
      },
    };
    await postPinnedIncidentNotification("https://api.resend.com/emails", "email", {}, payload, dependencies);
    await postPinnedIncidentNotification("https://api.resend.com/emails", "email", {}, { ...payload, destinationId: "destination-b" }, dependencies);
    expect(keys[0]).toMatch(/^[a-f0-9]{64}$/);
    expect(keys[1]).toMatch(/^[a-f0-9]{64}$/);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it("rejects mixed public/private DNS answers before invoking the request transport", async () => {
    let sends = 0;
    const result = await postPinnedIncidentNotification("https://hooks.example.com/ox", "webhook", {}, payload, {
      resolveAddresses: async () => [{ address: "93.184.216.34", family: 4 }, { address: "127.0.0.1", family: 4 }],
      sendRequest: async () => { sends++; return { ok: true, statusCode: 200, errorCode: null, responseExcerpt: "" }; },
    });
    expect(result).toMatchObject({ ok: false, errorCode: "blocked_address" });
    expect(sends).toBe(0);
  });

  it("does not invoke transport when DNS resolution fails", async () => {
    let sends = 0;
    const result = await postPinnedIncidentNotification("https://hooks.example.com/ox", "webhook", {}, payload, {
      resolveAddresses: async () => { throw new Error("resolver unavailable"); },
      sendRequest: async () => { sends++; return { ok: true, statusCode: 200, errorCode: null, responseExcerpt: "" }; },
    });
    expect(result).toMatchObject({ ok: false, errorCode: "dns_failed" });
    expect(sends).toBe(0);
  });

  it("uses distinct idempotency keys for different webhook destinations", async () => {
    const keys: string[] = [];
    const dependencies = {
      resolveAddresses: async () => [{ address: "93.184.216.34", family: 4 }],
      sendRequest: async (input: { headers: Record<string, string> }) => {
        keys.push(input.headers["x-ox-idempotency-key"]);
        return { ok: true, statusCode: 204, errorCode: null, responseExcerpt: "" };
      },
    };
    await postPinnedIncidentNotification("https://hooks.example.com/one", "webhook", {}, payload, dependencies);
    await postPinnedIncidentNotification("https://hooks.example.com/two", "webhook", {}, { ...payload, destinationId: "destination-b" }, dependencies);
    expect(keys[0]).not.toBe(keys[1]);
  });
});
