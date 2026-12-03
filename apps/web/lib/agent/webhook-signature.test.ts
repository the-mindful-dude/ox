import { describe, expect, it } from "vitest";
import { createWebhookSignature, isFreshWebhookTimestamp, verifyWebhookSignature } from "./webhook-signature";
describe("signed webhook verification", () => {
  const secret = "test-secret-with-enough-entropy";
  const body = JSON.stringify({ action: "created", id: 42 });
  const timestamp = "1796300000";
  it("verifies an HMAC over timestamp and exact raw body", () => {
    const signature = createWebhookSignature(secret, timestamp, body);
    expect(verifyWebhookSignature(secret, timestamp, body, signature)).toBe(true);
    expect(verifyWebhookSignature(secret, timestamp, body + " ", signature)).toBe(false);
    expect(verifyWebhookSignature("wrong-secret", timestamp, body, signature)).toBe(false);
  });
  it("rejects malformed signatures", () => { expect(verifyWebhookSignature(secret, timestamp, body, "sha256=abc")).toBe(false); });
  it("enforces timestamp format and replay window", () => {
    expect(isFreshWebhookTimestamp("1796300000", 1796300000)).toBe(true);
    expect(isFreshWebhookTimestamp("1796300000", 1796300301)).toBe(false);
    expect(isFreshWebhookTimestamp("179630000", 1796300000)).toBe(false);
  });
});