export const AGENT_RUN_LEASE_DURATION_MS = 10 * 60_000;
export const AGENT_OUTBOX_CLAIM_STALE_MS = 2 * 60_000;
export const AGENT_DISPATCH_BATCH_SIZE = 20;

export type AgentRunRecoveryState = "queued" | "running" | "succeeded" | "failed" | "cancelled" | "waiting_for_approval";
export type AgentRunRecoveryDecision = "dispatch" | "attempts_exhausted" | "lease_active" | "terminal";

export function classifyAgentRunRecovery(input: {
  status: AgentRunRecoveryState;
  attemptCount: number;
  maxAttempts: number;
  leaseExpiresAt: Date | null;
}, now = new Date()): AgentRunRecoveryDecision {
  if (input.status !== "queued" && input.status !== "running") return "terminal";
  if (input.status === "running" && input.leaseExpiresAt && input.leaseExpiresAt > now) {
    return "lease_active";
  }
  return input.attemptCount >= input.maxAttempts ? "attempts_exhausted" : "dispatch";
}
