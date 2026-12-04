export function planIncidentDeliveryRetry(attemptCount: number, maxAttempts: number, retryable: boolean, now = new Date()) {
  if (!Number.isInteger(attemptCount) || attemptCount < 1 || !Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 20 || !(now instanceof Date) || !Number.isFinite(now.getTime())) throw new Error("incident_delivery_retry_state_invalid");
  if (!retryable || attemptCount >= maxAttempts) return { status: "dead_lettered" as const, availableAt: null };
  const delayMs = Math.min(6 * 60 * 60 * 1000, 30_000 * 2 ** Math.min(attemptCount - 1, 10));
  return { status: "retrying" as const, availableAt: new Date(now.getTime() + delayMs) };
}
