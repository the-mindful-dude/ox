export const MAX_AUTOMATION_CORRELATION_DEPTH = 16;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface AutomationCorrelationContextInput {
  correlationId: string;
  causationId?: string | null;
  signalId: string;
  dispatchId: number;
  depth: number;
  occurredAt: Date;
  receivedAt: Date;
}

export function buildAutomationCorrelationContext(input: AutomationCorrelationContextInput) {
  const occurredAtMs = input.occurredAt.getTime();
  const receivedAtMs = input.receivedAt.getTime();
  if (
    !UUID_PATTERN.test(input.correlationId)
    || !UUID_PATTERN.test(input.signalId)
    || (input.causationId != null && !UUID_PATTERN.test(input.causationId))
    || !Number.isSafeInteger(input.dispatchId) || input.dispatchId <= 0
    || !Number.isSafeInteger(input.depth) || input.depth < 0 || input.depth >= MAX_AUTOMATION_CORRELATION_DEPTH
    || !Number.isFinite(occurredAtMs) || !Number.isFinite(receivedAtMs)
  ) {
    throw new Error("invalid_automation_correlation_context");
  }

  return Object.freeze({
    correlationId: input.correlationId,
    ...(input.causationId ? { causationId: input.causationId } : {}),
    signalId: input.signalId,
    dispatchId: input.dispatchId,
    depth: input.depth,
    occurredAt: input.occurredAt.toISOString(),
    receivedAt: input.receivedAt.toISOString(),
    deliveryLagMs: receivedAtMs - occurredAtMs,
  });
}
