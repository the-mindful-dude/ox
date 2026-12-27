import { randomUUID } from "node:crypto";
import { and, eq, lte, or, sql } from "drizzle-orm";
import { getDb } from "../db";
import { workspaceAutomationDispatchAttempts, workspaceAutomationDispatches, workspaces } from "../db/schema";

export const AUTOMATION_DISPATCH_CLAIM_LEASE_MS = 5 * 60 * 1000;
// Three-day safety margin inside the Workflow SDK's 30-day hook-token retention.
export const AUTOMATION_DISPATCH_HOOK_RECOVERY_WINDOW_MS = 27 * 24 * 60 * 60 * 1000;
const MAX_BATCH = 10;

export type ClaimedDispatch = {
  id: number;
  workspaceId: number;
  signalId: string;
  automationId: string;
  automationVersion: number;
  idempotencyKey: string;
  definitionSnapshot: Record<string, unknown>;
  attemptCount: number;
  maxAttempts: number;
  previousClaimToken?: string | null;
  claimToken: string;
};

export async function claimAutomationDispatchBatch(
  limit = MAX_BATCH,
  workspaceIds?: readonly number[],
): Promise<ClaimedDispatch[]> {
  if (workspaceIds !== undefined && (
    workspaceIds.length === 0
    || workspaceIds.some((workspaceId) => !Number.isSafeInteger(workspaceId) || workspaceId <= 0)
    || new Set(workspaceIds).size !== workspaceIds.length
  )) {
    throw new Error("invalid_automation_dispatch_workspace_filter");
  }
  const workspaceFilter = workspaceIds
    ? sql`AND dispatch.workspace_id IN (${sql.join(workspaceIds.map((workspaceId) => sql`${workspaceId}`), sql`, `)})`
    : sql``;
  const db = getDb();
  return db.transaction(async (tx) => {
    const now = new Date();
    const expiredBefore = new Date(now.getTime() - AUTOMATION_DISPATCH_CLAIM_LEASE_MS);
    const rotationSeed = randomUUID();
    const batchLimit = Math.max(1, Math.min(limit, MAX_BATCH));

    // An expired lease has already consumed its claim budget. Do not reclaim
    // indefinitely after repeated worker crashes: atomically dead-letter the
    // dispatch and close the final started attempt at the configured cap.
    await tx.execute(sql`
      WITH exhausted_candidates AS MATERIALIZED (
        SELECT dispatch.workspace_id, dispatch.id, dispatch.claim_token
        FROM workspace_automation_dispatches dispatch
        INNER JOIN workspaces workspace ON workspace.id = dispatch.workspace_id
        WHERE workspace.automation_execution_enabled = TRUE
          AND dispatch.status = 'claimed'
          AND dispatch.claimed_at <= ${expiredBefore}
          AND dispatch.attempt_count >= dispatch.max_attempts
          -- A started attempt linked to an agent/workflow run is an ambiguous
          -- external handoff, not an ordinary exhausted retry. Preserve its
          -- expired claim for operator reconciliation instead of dead-lettering
          -- a workflow that may already be executing.
          AND NOT EXISTS (
            SELECT 1
            FROM workspace_automation_dispatch_attempts handoff_attempt
            WHERE handoff_attempt.workspace_id = dispatch.workspace_id
              AND handoff_attempt.dispatch_id = dispatch.id
              AND handoff_attempt.claim_token = dispatch.claim_token
              AND handoff_attempt.status = 'started'
              AND (handoff_attempt.agent_run_id IS NOT NULL OR handoff_attempt.workflow_run_id IS NOT NULL)
          )
          ${workspaceFilter}
        FOR UPDATE OF dispatch
      ),
      exhausted AS (
        UPDATE workspace_automation_dispatches dispatch
        SET status = 'dead_lettered',
            dead_lettered_at = ${now},
            claim_token = NULL,
            claimed_at = NULL,
            last_error_code = 'dispatch_max_attempts_exhausted_after_lease_expiry',
            updated_at = ${now}
        FROM exhausted_candidates candidate
        WHERE dispatch.workspace_id = candidate.workspace_id
          AND dispatch.id = candidate.id
        RETURNING dispatch.workspace_id, dispatch.id
      ),
      settled AS (
        UPDATE workspace_automation_dispatch_attempts attempt
        SET status = 'dead_lettered',
            completed_at = ${now},
            duration_ms = GREATEST(0, floor(extract(epoch FROM (${now} - attempt.started_at)) * 1000)::bigint),
            error_code = 'dispatch_max_attempts_exhausted_after_lease_expiry'
        FROM exhausted
        INNER JOIN exhausted_candidates candidate
          ON candidate.workspace_id = exhausted.workspace_id
         AND candidate.id = exhausted.id
        WHERE attempt.workspace_id = exhausted.workspace_id
          AND attempt.dispatch_id = exhausted.id
          AND attempt.claim_token = candidate.claim_token
          AND attempt.status = 'started'
        RETURNING attempt.id
      )
      SELECT count(*) FROM settled
    `);
    // Rank each workspace's eligible rows independently, then claim rank 1
    // across tenants before rank 2. The per-call seed rotates ties so a
    // permanently busy low-ID workspace cannot monopolize the first slots.
    const candidateResult = await tx.execute(sql`
      WITH eligible AS (
        SELECT dispatch.id,
          row_number() OVER (PARTITION BY dispatch.workspace_id ORDER BY dispatch.available_at ASC, dispatch.id ASC) AS workspace_rank
        FROM workspace_automation_dispatches dispatch
        INNER JOIN workspaces workspace ON workspace.id = dispatch.workspace_id
        WHERE workspace.automation_execution_enabled = TRUE
          AND (
            (dispatch.status = 'queued' AND dispatch.available_at <= ${now})
            OR (dispatch.status = 'claimed' AND dispatch.claimed_at <= ${expiredBefore} AND dispatch.attempt_count < dispatch.max_attempts)
          )
        ${workspaceFilter}
      )
      SELECT dispatch.id,
        dispatch.workspace_id AS "workspaceId",
        dispatch.signal_id AS "signalId",
        dispatch.automation_id AS "automationId",
        dispatch.automation_version AS "automationVersion",
        dispatch.idempotency_key AS "idempotencyKey",
        dispatch.definition_snapshot AS "definitionSnapshot",
        dispatch.attempt_count AS "attemptCount",
        dispatch.max_attempts AS "maxAttempts",
        dispatch.claim_token AS "previousClaimToken"
      FROM workspace_automation_dispatches dispatch
      INNER JOIN eligible ON eligible.id = dispatch.id
      ORDER BY eligible.workspace_rank ASC,
        md5(dispatch.workspace_id::text || ${rotationSeed}) ASC,
        dispatch.available_at ASC,
        dispatch.id ASC
      LIMIT ${batchLimit}
      FOR UPDATE OF dispatch SKIP LOCKED
    `) as unknown as { rows: Omit<ClaimedDispatch, "claimToken">[] };
    const candidates = candidateResult.rows.map((item) => {
      const id = Number(item.id);
      const workspaceId = Number(item.workspaceId);
      if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(workspaceId) || workspaceId <= 0) {
        throw new Error("invalid_automation_dispatch_identifier");
      }
      return { ...item, id, workspaceId };
    });

    // Acquire every workspace control lock in one globally consistent order.
    // The candidate query has already locked dispatch rows; taking advisory
    // locks in per-batch randomized order here can deadlock two workers whose
    // batches contain the same workspaces in opposite orders.
    const workspaceLockIds = [...new Set(candidates.map((item) => item.workspaceId))].sort((a, b) => a - b);
    for (const workspaceId of workspaceLockIds) {
      await tx.execute(sql`select pg_advisory_xact_lock(${workspaceId}::bigint)`);
    }

    const claimed: ClaimedDispatch[] = [];
    for (const item of candidates) {
      // Serialize a claim with the owner/admin workspace pause operation, then
      // re-read the durable control while holding the same transaction lock.
      const [executionControl] = await tx.select({
        enabled: workspaces.automationExecutionEnabled,
      }).from(workspaces).where(eq(workspaces.id, item.workspaceId)).limit(1);
      if (!executionControl?.enabled) continue;

      if (item.previousClaimToken) {
        await tx.update(workspaceAutomationDispatchAttempts).set({
          status: "abandoned",
          completedAt: now,
          durationMs: sql`GREATEST(0, floor(extract(epoch FROM (${now} - ${workspaceAutomationDispatchAttempts.startedAt})) * 1000)::bigint)`,
          errorCode: "dispatch_claim_lease_expired",
        }).where(and(
          eq(workspaceAutomationDispatchAttempts.workspaceId, item.workspaceId),
          eq(workspaceAutomationDispatchAttempts.dispatchId, item.id),
          eq(workspaceAutomationDispatchAttempts.claimToken, item.previousClaimToken),
          eq(workspaceAutomationDispatchAttempts.status, "started"),
        ));
      }
      const [lastAttempt] = await tx.select({
        attemptNumber: sql<number>`coalesce(max(${workspaceAutomationDispatchAttempts.attemptNumber}), 0)::int`,
      }).from(workspaceAutomationDispatchAttempts).where(and(
        eq(workspaceAutomationDispatchAttempts.workspaceId, item.workspaceId),
        eq(workspaceAutomationDispatchAttempts.dispatchId, item.id),
      ));
      const attemptNumber = Number(lastAttempt?.attemptNumber ?? 0) + 1;
      const claimToken = randomUUID();
      const [updated] = await tx.update(workspaceAutomationDispatches).set({
        status: "claimed",
        claimToken,
        claimedAt: now,
        attemptCount: item.attemptCount + 1,
        updatedAt: now,
      }).where(and(
        eq(workspaceAutomationDispatches.id, item.id),
        or(
          and(
            eq(workspaceAutomationDispatches.status, "queued"),
            lte(workspaceAutomationDispatches.availableAt, now),
          ),
          and(eq(workspaceAutomationDispatches.status, "claimed"), lte(workspaceAutomationDispatches.claimedAt, expiredBefore)),
        ),
      )).returning({ id: workspaceAutomationDispatches.id });
      if (updated) {
        await tx.insert(workspaceAutomationDispatchAttempts).values({
          workspaceId: item.workspaceId,
          dispatchId: item.id,
          attemptNumber,
          budgetAttemptNumber: item.attemptCount + 1,
          claimToken,
          status: "started",
          startedAt: now,
        });
        claimed.push({ ...item, attemptCount: item.attemptCount + 1, claimToken });
      }
    }
    return claimed;
  });
}
