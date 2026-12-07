import { and, eq, lte, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { workspaceAutomationSteps } from "@/lib/db/schema";
import { executeAutomationStep } from "@/lib/agent/automation-execution-store";

const STEP_BATCH_LIMIT = 20;

/**
 * The immutable step ledger is also the durable queue: pending rows are
 * recoverable work, while expired running leases are eligible for fenced
 * reclamation. Per-workspace row ranking prevents one busy tenant from
 * monopolizing every batch.
 */
export async function processAutomationStepQueue() {
  const now = new Date();
  const candidates = await getDb().select({
    workspaceId: workspaceAutomationSteps.workspaceId,
    automationRunId: workspaceAutomationSteps.automationRunId,
    stepId: workspaceAutomationSteps.stepId,
  }).from(workspaceAutomationSteps).where(or(
    eq(workspaceAutomationSteps.status, "pending"),
    and(
      eq(workspaceAutomationSteps.status, "running"),
      lte(workspaceAutomationSteps.leaseExpiresAt, now),
    ),
  )).orderBy(
    sql`row_number() over (
      partition by ${workspaceAutomationSteps.workspaceId}
      order by ${workspaceAutomationSteps.createdAt} asc
    )`,
    workspaceAutomationSteps.createdAt,
    workspaceAutomationSteps.id,
  ).limit(STEP_BATCH_LIMIT);

  const outcomes: Array<{ status: string; reason?: string }> = [];
  for (const candidate of candidates) {
    try {
      const result = await executeAutomationStep(candidate);
      outcomes.push({
        status: result.status,
        ...("reason" in result && typeof result.reason === "string" ? { reason: result.reason } : {}),
      });
    } catch {
      outcomes.push({ status: "worker_error", reason: "automation_step_worker_error" });
    }
  }

  return {
    scanned: candidates.length,
    claimedOrCompleted: outcomes.filter((item) => ["succeeded", "failed", "lease_recovery_pending"].includes(item.status)).length,
    blocked: outcomes.filter((item) => item.status === "blocked").length,
    busy: outcomes.filter((item) => item.status === "busy").length,
    pending: outcomes.filter((item) => item.status === "pending" || item.status === "awaiting_approval").length,
    workerErrors: outcomes.filter((item) => item.status === "worker_error").length,
    outcomes,
  };
}
