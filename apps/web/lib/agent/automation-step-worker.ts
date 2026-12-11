import { executeAutomationStep } from "@/lib/agent/automation-execution-store";
import { listAutomationStepCandidates } from "./automation-step-candidates";

const STEP_BATCH_LIMIT = 8;

/**
 * The immutable step ledger is also the durable queue: pending rows are
 * recoverable work, while expired running leases are eligible for fenced
 * reclamation. Candidate polling ranks work per workspace; each row is
 * revalidated under lock by claimAutomationStep before execution.
 */
export async function processAutomationStepQueue() {
  const now = new Date();
  const candidates = await listAutomationStepCandidates(STEP_BATCH_LIMIT, now);

  const outcomes = await Promise.all(candidates.map(async (candidate) => {
    try {
      const result = await executeAutomationStep(candidate);
      return {
        status: result.status,
        ...("reason" in result && typeof result.reason === "string" ? { reason: result.reason } : {}),
      };
    } catch {
      return { status: "worker_error", reason: "automation_step_worker_error" };
    }
  }));

  return {
    scanned: candidates.length,
    claimedOrCompleted: outcomes.filter((item) => ["succeeded", "failed", "lease_recovery_pending"].includes(item.status)).length,
    blocked: outcomes.filter((item) => item.status === "blocked").length,
    cancelled: outcomes.filter((item) => item.status === "cancelled").length,
    busy: outcomes.filter((item) => item.status === "busy").length,
    pending: outcomes.filter((item) => item.status === "pending" || item.status === "awaiting_approval").length,
    paused: outcomes.filter((item) => item.status === "paused").length,
    workerErrors: outcomes.filter((item) => item.status === "worker_error").length,
    outcomes,
  };
}
