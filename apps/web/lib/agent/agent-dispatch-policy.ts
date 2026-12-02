export const AGENT_WORKFLOW_DISPATCH_MAX_ATTEMPTS = 6;
export const AGENT_WORKFLOW_DISPATCH_BASE_DELAY_MS = 30_000;
export const AGENT_WORKFLOW_DISPATCH_MAX_DELAY_MS = 15 * 60_000;

export type AgentDispatchFailureClass = "transient" | "configuration" | "unknown";

export function classifyAgentDispatchFailure(error: unknown): {
  failureClass: AgentDispatchFailureClass;
  errorCode: string;
} {
  const message = error instanceof Error ? error.message.toLowerCase() : "";
  if (/unauthori[sz]ed|forbidden|invalid workflow|workflow not found|missing configuration|not configured|invalid token/.test(message)) {
    return { failureClass: "configuration", errorCode: "workflow_dispatch_configuration" };
  }
  if (/timeout|timed out|econnreset|econnrefused|enotfound|network|fetch failed|429|502|503|504|rate limit/.test(message)) {
    return { failureClass: "transient", errorCode: "workflow_dispatch_transient" };
  }
  // Unknown enqueue failures receive bounded retries. Never persist the raw exception.
  return { failureClass: "unknown", errorCode: "workflow_enqueue_failed" };
}

export function getAgentDispatchRetryDelayMs(attemptCount: number): number {
  if (!Number.isSafeInteger(attemptCount) || attemptCount < 1) {
    throw new RangeError("attemptCount must be a positive safe integer");
  }
  const exponential = Math.min(
    AGENT_WORKFLOW_DISPATCH_BASE_DELAY_MS * (2 ** Math.min(attemptCount - 1, 20)),
    AGENT_WORKFLOW_DISPATCH_MAX_DELAY_MS,
  );
  // Deterministic ±10% jitter avoids synchronized retry waves while keeping policy testable.
  const jitterStep = ((attemptCount * 7) % 5) - 2;
  return Math.round(exponential * (1 + jitterStep * 0.05));
}

export function shouldRetryAgentDispatch(input: {
  attemptCount: number;
  failureClass: AgentDispatchFailureClass;
}): boolean {
  return input.failureClass !== "configuration"
    && Number.isSafeInteger(input.attemptCount)
    && input.attemptCount < AGENT_WORKFLOW_DISPATCH_MAX_ATTEMPTS;
}
