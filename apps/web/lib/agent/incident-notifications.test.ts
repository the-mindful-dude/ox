import { describe, expect, it } from "vitest";
import { createIncidentWebhookSignature, getIncidentDeliveryIdempotencyHeaders, getIncidentRetryAfterDelayMs, isIncidentDeliveryRetryable, planIncidentDeliveryRetry } from "./incident-notification-policy";
import { isMonitorAddressAllowed, validateHttpMonitorUrl } from "./http-monitor";

describe("incident notification delivery retry policy", () => {
  const now = new Date("2026-12-04T12:00:00.000Z");

  it("derives stable, destination-scoped idempotency headers for supported providers", () => {
    const stableKey = "incident-opened:workspace-12:delivery-8";
    const webhook = getIncidentDeliveryIdempotencyHeaders("webhook", stableKey, "destination-one");
    const customHttp = getIncidentDeliveryIdempotencyHeaders("custom_http", stableKey, "destination-one");
    const email = getIncidentDeliveryIdempotencyHeaders("email", stableKey, "destination-one");
    expect(webhook).toEqual(customHttp);
    expect(webhook["x-ox-idempotency-key"]).toBe(email["idempotency-key"]);
    expect(webhook).toEqual(getIncidentDeliveryIdempotencyHeaders("webhook", stableKey, "destination-one"));
    expect(webhook).not.toEqual(getIncidentDeliveryIdempotencyHeaders("webhook", stableKey, "destination-two"));
    expect(webhook["x-ox-idempotency-key"]).toMatch(/^[a-f0-9]{64}$/);
    expect(email["idempotency-key"]).toMatch(/^[a-f0-9]{64}$/);
    expect(getIncidentDeliveryIdempotencyHeaders("slack", stableKey, "destination-one")).toEqual({});
    expect(getIncidentDeliveryIdempotencyHeaders("discord", stableKey, "destination-one")).toEqual({});
    expect(getIncidentDeliveryIdempotencyHeaders("sms", stableKey, "destination-one")).toEqual({});
    expect(getIncidentDeliveryIdempotencyHeaders("slack", "", "")).toEqual({});
    expect(getIncidentDeliveryIdempotencyHeaders("webhook", "key\r\nInjected: yes", "destination-one")["x-ox-idempotency-key"]).toMatch(/^[a-f0-9]{64}$/);
    expect(() => getIncidentDeliveryIdempotencyHeaders("email", "x".repeat(4097), "destination-one")).toThrow("incident_delivery_idempotency_key_invalid");
    expect(() => getIncidentDeliveryIdempotencyHeaders("webhook", stableKey, "")).toThrow("incident_delivery_idempotency_key_invalid");
  });

  it("uses bounded exponential retry delays", () => {
    expect(planIncidentDeliveryRetry(1, 8, true, now)).toEqual({
      status: "retrying", availableAt: new Date("2026-12-04T12:00:30.000Z"),
    });
    expect(planIncidentDeliveryRetry(4, 8, true, now).availableAt).toEqual(new Date("2026-12-04T12:04:00.000Z"));
  });

  it("caps retry delay at six hours", () => {
    expect(planIncidentDeliveryRetry(12, 20, true, now).availableAt).toEqual(new Date("2026-12-04T18:00:00.000Z"));
  });

  it("parses Retry-After delta-seconds and HTTP-date values with a six-hour cap", () => {
    expect(getIncidentRetryAfterDelayMs("120", now)).toBe(120_000);
    expect(getIncidentRetryAfterDelayMs("Fri, 04 Dec 2026 12:05:00 GMT", now)).toBe(300_000);
    expect(getIncidentRetryAfterDelayMs("Fri, 04 Dec 2026 11:00:00 GMT", now)).toBe(0);
    expect(getIncidentRetryAfterDelayMs("86400", now)).toBe(6 * 60 * 60 * 1000);
    expect(getIncidentRetryAfterDelayMs("not-a-date", now)).toBeNull();
    expect(getIncidentRetryAfterDelayMs(undefined, now)).toBeNull();
  });

  it("never retries earlier than Retry-After and still caps the delay", () => {
    expect(planIncidentDeliveryRetry(1, 8, true, now, 120_000).availableAt)
      .toEqual(new Date("2026-12-04T12:02:00.000Z"));
    expect(planIncidentDeliveryRetry(4, 8, true, now, 60_000).availableAt)
      .toEqual(new Date("2026-12-04T12:04:00.000Z"));
    expect(planIncidentDeliveryRetry(1, 8, true, now, 24 * 60 * 60 * 1000).availableAt)
      .toEqual(new Date("2026-12-04T18:00:00.000Z"));
  });

  it("dead-letters permanent failures", () => {
    expect(planIncidentDeliveryRetry(1, 8, false, now)).toEqual({ status: "dead_lettered", availableAt: null });
  });

  it("dead-letters when the configured attempt budget is exhausted", () => {
    expect(planIncidentDeliveryRetry(8, 8, true, now)).toEqual({ status: "dead_lettered", availableAt: null });
  });

  it("retries transient network failures but not permanent destination/security failures", () => {
    expect(isIncidentDeliveryRetryable({ statusCode: null, errorCode: "dns_failed" })).toBe(true);
    expect(isIncidentDeliveryRetryable({ statusCode: null, errorCode: "timeout" })).toBe(true);
    expect(isIncidentDeliveryRetryable({ statusCode: null, errorCode: "invalid_target" })).toBe(false);
    expect(isIncidentDeliveryRetryable({ statusCode: null, errorCode: "blocked_address" })).toBe(false);
    expect(isIncidentDeliveryRetryable({ statusCode: null, errorCode: "delivery_configuration_invalid" })).toBe(false);
  });

  it("retries standard transient HTTP responses and rejects permanent HTTP responses", () => {
    for (const statusCode of [408, 425, 429, 500, 502, 503, 599]) {
      expect(isIncidentDeliveryRetryable({ statusCode, errorCode: null })).toBe(true);
    }
    for (const statusCode of [400, 401, 403, 404, 422]) {
      expect(isIncidentDeliveryRetryable({ statusCode, errorCode: null })).toBe(false);
    }
  });

  it("rejects invalid retry state", () => {
    expect(() => planIncidentDeliveryRetry(0, 8, true, now)).toThrow("incident_delivery_retry_state_invalid");
    expect(() => planIncidentDeliveryRetry(1, 21, true, now)).toThrow("incident_delivery_retry_state_invalid");
    expect(() => planIncidentDeliveryRetry(1, 8, true, new Date("invalid"))).toThrow("incident_delivery_retry_state_invalid");
  });
});

describe("incident notification destination security", () => {
  it("accepts only HTTPS destinations on the standard port", () => {
    expect(validateHttpMonitorUrl("https://hooks.slack.com/services/example")).not.toBeNull();
    expect(validateHttpMonitorUrl("http://example.com/hook")).toBeNull();
    expect(validateHttpMonitorUrl("https://example.com:8443/hook")).toBeNull();
    expect(validateHttpMonitorUrl("https://localhost/hook")).toBeNull();
    expect(validateHttpMonitorUrl("https://127.0.0.1/hook")).toBeNull();
  });

  it("blocks private, loopback and link-local addresses", () => {
    expect(isMonitorAddressAllowed("10.0.0.4", 4)).toBe(false);
    expect(isMonitorAddressAllowed("127.0.0.1", 4)).toBe(false);
    expect(isMonitorAddressAllowed("169.254.10.2", 4)).toBe(false);
    expect(isMonitorAddressAllowed("192.168.1.1", 4)).toBe(false);
    expect(isMonitorAddressAllowed("8.8.8.8", 4)).toBe(true);
    expect(isMonitorAddressAllowed("::1", 6)).toBe(false);
    expect(isMonitorAddressAllowed("2606:4700:4700::1111", 6)).toBe(true);
  });
});

describe("signed incident webhooks", () => {
  it("signs the exact timestamp and serialized body with HMAC-SHA256", () => {
    const body = JSON.stringify({ event: "monitor.incident.opened", incidentId: "incident-1" });
    expect(createIncidentWebhookSignature("secret", "1733300000", body)).toBe("sha256=c63a55322b5278f5939e416917e2cdb8059db13f8e3c882d7a3ca44818f631d4");
  });
});
