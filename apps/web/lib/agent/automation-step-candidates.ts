import { randomUUID } from "node:crypto";
import { and, eq, lte, or, sql } from "drizzle-orm";
import { getDb } from "../db";
import { workspaceAutomationSteps, workspaces } from "../db/schema";

const DEFAULT_BATCH_LIMIT = 8;
const MAX_BATCH_LIMIT = 32;

/**
 * Read a bounded, workspace-fair candidate batch from the durable step ledger.
 *
 * Within each workspace, older steps retain FIFO priority. Across workspaces,
 * rank-one work is considered before any workspace receives a second slot.
 * A per-batch seed rotates equal-rank workspace ordering so a stable tenant
 * identifier cannot monopolize the same position in every polling cycle.
 *
 * This only selects candidates. claimAutomationStep remains authoritative:
 * it locks the row and rechecks status, lease, dependencies, authorization
 * and cancellation before changing the durable state.
 */
export async function listAutomationStepCandidates(
  limit = DEFAULT_BATCH_LIMIT,
  now = new Date(),
) {
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new Error("automation_step_candidate_limit_invalid");
  }
  if (!Number.isFinite(now.getTime())) {
    throw new Error("automation_step_candidate_time_invalid");
  }

  const batchLimit = Math.min(limit, MAX_BATCH_LIMIT);
  const rotationSeed = randomUUID();

  return getDb().select({
    workspaceId: workspaceAutomationSteps.workspaceId,
    automationRunId: workspaceAutomationSteps.automationRunId,
    stepId: workspaceAutomationSteps.stepId,
  }).from(workspaceAutomationSteps).innerJoin(
    workspaces, eq(workspaceAutomationSteps.workspaceId, workspaces.id),
  ).where(and(
    eq(workspaces.automationExecutionEnabled, true),
    or(
      eq(workspaceAutomationSteps.status, "pending"),
      and(
        eq(workspaceAutomationSteps.status, "running"),
        lte(workspaceAutomationSteps.leaseExpiresAt, now),
      ),
    ),
  )).orderBy(
    sql`row_number() over (
      partition by ${workspaceAutomationSteps.workspaceId}
      order by ${workspaceAutomationSteps.createdAt} asc, ${workspaceAutomationSteps.id} asc
    )`,
    sql`md5(${workspaceAutomationSteps.workspaceId}::text || ${rotationSeed}) asc`,
    workspaceAutomationSteps.createdAt,
    workspaceAutomationSteps.id,
  ).limit(batchLimit);
}
