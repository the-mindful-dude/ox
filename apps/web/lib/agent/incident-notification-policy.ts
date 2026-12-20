import { createHash, createHmac } from "node:crypto";

export function createIncidentWebhookSignature(secret: string, timestamp: string, rawBody: string) {
  return "sha256=" + createHmac("sha256", secret).update(timestamp + "." + rawBody).digest("hex");
}


/**
 * Stable destination-scoped keys let cooperating receivers deduplicate retries
 * after worker restarts or ambiguous network outcomes. Providers without a
 * documented idempotency contract intentionally receive no such header.
 */
export function getIncidentDeliveryIdempotencyHeaders(provider: string, idempotencyKey: string, destinationId: string): Record<string, string> {
  if (!["webhook", "custom_http", "email"].includes(provider)) return {};
  if (!idempotencyKey || idempotencyKey.length > 4096 || !destinationId || destinationId.length > 128) {
    throw new Error("incident_delivery_idempotency_key_invalid");
  }
  // Hash the persisted key together with destination identity. This both
  // prevents header injection and avoids collisions when destinations share
  // a provider account (notably Resend's account-scoped idempotency cache).
  const providerKey = createHash("sha256")
    .update(destinationId)
    .update("\0")
    .update(idempotencyKey)
    .digest("hex");
  if (provider === "webhook" || provider === "custom_http") {
    return { "x-ox-idempotency-key": providerKey };
  }
  return { "idempotency-key": providerKey };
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

const MAX_INCIDENT_RETRY_DELAY_MS = 6 * 60 * 60 * 1000;

export function getIncidentRetryAfterDelayMs(value: string | string[] | undefined, now = new Date()) {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new Error("incident_delivery_retry_state_invalid");
  const header = Array.isArray(value) ? value[0] : value;
  if (!header?.trim()) return null;
  const normalized = header.trim();
  const delayMs = /^\d+(?:\.\d+)?$/.test(normalized)
    ? Number(normalized) * 1000
    : Date.parse(normalized) - now.getTime();
  if (!Number.isFinite(delayMs)) return null;
  return Math.min(MAX_INCIDENT_RETRY_DELAY_MS, Math.max(0, delayMs));
}

export function planIncidentDeliveryRetry(
  attemptCount: number,
  maxAttempts: number,
  retryable: boolean,
  now = new Date(),
  retryAfterMs: number | null = null,
) {
  if (!Number.isInteger(attemptCount) || attemptCount < 1 || !Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 20
    || !(now instanceof Date) || !Number.isFinite(now.getTime())
    || (retryAfterMs !== null && (!Number.isFinite(retryAfterMs) || retryAfterMs < 0))) {
    throw new Error("incident_delivery_retry_state_invalid");
  }
  if (!retryable || attemptCount >= maxAttempts) return { status: "dead_lettered" as const, availableAt: null };
  const exponentialDelayMs = 30_000 * 2 ** Math.min(attemptCount - 1, 10);
  const delayMs = Math.min(MAX_INCIDENT_RETRY_DELAY_MS, Math.max(exponentialDelayMs, retryAfterMs ?? 0));
  return { status: "retrying" as const, availableAt: new Date(now.getTime() + delayMs) };
}
