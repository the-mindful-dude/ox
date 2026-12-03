import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { createWebhookSignature, isFreshWebhookTimestamp, isValidGitHubDeliveryId, normalizeGitHubWebhookEvent, verifyGitHubWebhookSignature, verifyWebhookSignature } from "./webhook-signature";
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
  it("verifies GitHub HMAC over exact raw request bytes", () => {
    const raw = Buffer.from('{ "action": "opened" }\\n');
    const signature = "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");
    expect(verifyGitHubWebhookSignature(secret, raw, signature)).toBe(true);
    expect(verifyGitHubWebhookSignature(secret, Buffer.concat([raw, Buffer.from(" ")]), signature)).toBe(false);
    expect(verifyGitHubWebhookSignature("wrong-secret", raw, signature)).toBe(false);
    expect(verifyGitHubWebhookSignature(secret, raw, "sha256=abc")).toBe(false);
  });
  it("normalizes only supported GitHub events and validates delivery IDs", () => {
    expect(normalizeGitHubWebhookEvent("pull_request")).toBe("github.pull_request");
    expect(normalizeGitHubWebhookEvent("PUSH")).toBe("github.push");
    expect(normalizeGitHubWebhookEvent("ping")).toBe("github.ping");
    expect(normalizeGitHubWebhookEvent("repository_vulnerability_alert")).toBeNull();
    expect(isValidGitHubDeliveryId("8b4d9f40-1c11-4a8b-9e20-11f02f31d123")).toBe(true);
    expect(isValidGitHubDeliveryId("delivery-1")).toBe(false);
  });
  it("enforces timestamp format and replay window", () => {
    expect(isFreshWebhookTimestamp("1796300000", 1796300000)).toBe(true);
    expect(isFreshWebhookTimestamp("1796300000", 1796300301)).toBe(false);
    expect(isFreshWebhookTimestamp("179630000", 1796300000)).toBe(false);
  });
});