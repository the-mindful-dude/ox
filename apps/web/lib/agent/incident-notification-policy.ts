import { createHmac } from "node:crypto";

export function createIncidentWebhookSignature(secret: string, timestamp: string, rawBody: string) {
  return "sha256=" + createHmac("sha256", secret).update(timestamp + "." + rawBody).digest("hex");
}

export function isIncidentDeliveryRetryable(result: { statusCode: number | null; errorCode: string | null }) {
  const permanentErrors = new Set(["invalid_target", "blocked_address", "delivery_configuration_invalid"]);
  if (result.errorCode && permanentErrors.has(result.errorCode)) return false;
  if (result.statusCode === null) return true;
  return result.statusCode === 408
    || result.statusCode === 425
    || result.statusCode === 429
    || result.statusCode >= 500;
}

export function planIncidentDeliveryRetry(attemptCount: number, maxAttempts: number, retryable: boolean, now = new Date()) {
  if (!Number.isInteger(attemptCount) || attemptCount < 1 || !Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 20 || !(now instanceof Date) || !Number.isFinite(now.getTime())) throw new Error("incident_delivery_retry_state_invalid");
  if (!retryable || attemptCount >= maxAttempts) return { status: "dead_lettered" as const, availableAt: null };
  const delayMs = Math.min(6 * 60 * 60 * 1000, 30_000 * 2 ** Math.min(attemptCount - 1, 10));
  return { status: "retrying" as const, availableAt: new Date(now.getTime() + delayMs) };
}
