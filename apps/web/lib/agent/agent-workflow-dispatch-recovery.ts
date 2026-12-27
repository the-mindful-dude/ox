import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import {
  activityEvents,
  workspaceAgentOutbox,
  workspaceAgentRunEvents,
  workspaceAgentRuns,
} from "@/lib/db/schema";
import { AGENT_WORKFLOW_DISPATCH_MAX_ATTEMPTS } from "./agent-dispatch-policy";

export const AGENT_WORKFLOW_HOOK_RECOVERY_WINDOW_MS = 27 * 24 * 60 * 60 * 1000;

export type AgentWorkflowDispatchRecoveryResult =
  | { error: "invalid_input" | "invalid_scope" | "not_found" | "not_recoverable" | "outbox_not_recoverable" }
  | { runId: number; status: "queued" | "running" | "waiting_for_approval" | "succeeded" | "failed" | "cancelled"; replayed: boolean; previousDispatchAttempts: number };

export function isValidAgentRecoveryIdempotencyKey(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9._:-]{8,128}$/.test(value);
}

/**
 * Requeue only a run that failed because the bounded Workflow enqueue attempts
 * were exhausted. The dispatcher uses the same deterministic 30-day hook token,
 * so a Workflow that started before an ambiguous transport failure is recovered
 * rather than duplicated. The 27-day cutoff leaves a three-day retention margin.
 */
export async function recoverExhaustedAgentWorkflowDispatch(
  input: { workspaceId: number; actorUserId: string; runId: unknown; idempotencyKey: unknown },
  database: ReturnType<typeof getDb> = getDb(),
): Promise<AgentWorkflowDispatchRecoveryResult> {
  if (typeof input.runId !== "number" || !Number.isSafeInteger(input.runId) || input.runId <= 0
    || !isValidAgentRecoveryIdempotencyKey(input.idempotencyKey)) {
    return { error: "invalid_input" };
  }
  if (!Number.isSafeInteger(input.workspaceId) || input.workspaceId <= 0 || !input.actorUserId.trim()) {
    return { error: "invalid_scope" };
  }

  return database.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${input.runId}::bigint)`);

    const [priorRecovery] = await tx.select({
      id: activityEvents.id,
      metadata: activityEvents.metadata,
    }).from(activityEvents).where(and(
      eq(activityEvents.workspaceId, input.workspaceId),
      eq(activityEvents.entityType, "agent_run"),
      eq(activityEvents.entityId, String(input.runId)),
      eq(activityEvents.eventType, "agent.run.dispatch_recovery_requested"),
      sql`${activityEvents.metadata}->>'idempotencyKey' = ${input.idempotencyKey}`,
    )).orderBy(desc(activityEvents.id)).limit(1);

    if (priorRecovery) {
      const [currentRun] = await tx.select({ status: workspaceAgentRuns.status })
        .from(workspaceAgentRuns).where(and(
          eq(workspaceAgentRuns.id, input.runId),
          eq(workspaceAgentRuns.workspaceId, input.workspaceId),
        )).limit(1);
      if (!currentRun) return { error: "not_found" as const };
      const previousAttempts = priorRecovery.metadata.previousDispatchAttempts;
      return {
        runId: input.runId,
        status: currentRun.status,
        replayed: true,
        previousDispatchAttempts: typeof previousAttempts === "number" ? previousAttempts : AGENT_WORKFLOW_DISPATCH_MAX_ATTEMPTS,
      };
    }

    const [priorOperatorRecoveries] = await tx.select({
      count: sql<number>`count(*)::int`,
    }).from(activityEvents).where(and(
      eq(activityEvents.workspaceId, input.workspaceId),
      eq(activityEvents.entityType, "agent_run"),
      eq(activityEvents.entityId, String(input.runId)),
      eq(activityEvents.eventType, "agent.run.dispatch_recovery_requested"),
    ));
    if ((priorOperatorRecoveries?.count ?? 0) >= 1) {
      return { error: "not_recoverable" as const };
    }

    const [run] = await tx.select({
      id: workspaceAgentRuns.id,
      status: workspaceAgentRuns.status,
      errorCode: workspaceAgentRuns.errorCode,
      workflowRunId: workspaceAgentRuns.workflowRunId,
      cancelRequestedAt: workspaceAgentRuns.cancelRequestedAt,
      leaseToken: workspaceAgentRuns.leaseToken,
      leaseExpiresAt: workspaceAgentRuns.leaseExpiresAt,
      hookWindowOpen: sql<boolean>`${workspaceAgentRuns.createdAt} >= now() - (${AGENT_WORKFLOW_HOOK_RECOVERY_WINDOW_MS} * interval '1 millisecond')`,
    }).from(workspaceAgentRuns).where(and(
      eq(workspaceAgentRuns.id, input.runId),
      eq(workspaceAgentRuns.workspaceId, input.workspaceId),
    )).for("update").limit(1);

    if (!run) return { error: "not_found" as const };
    if (run.status !== "failed" || run.errorCode !== "workflow_dispatch_attempts_exhausted"
      || run.workflowRunId || run.cancelRequestedAt || run.leaseToken || run.leaseExpiresAt
      || !run.hookWindowOpen) {
      return { error: "not_recoverable" as const };
    }

    const [outbox] = await tx.select({
      id: workspaceAgentOutbox.id,
      attemptCount: workspaceAgentOutbox.attemptCount,
      completedAt: workspaceAgentOutbox.completedAt,
      claimedAt: workspaceAgentOutbox.claimedAt,
      claimToken: workspaceAgentOutbox.claimToken,
      lastError: workspaceAgentOutbox.lastError,
    }).from(workspaceAgentOutbox).where(and(
      eq(workspaceAgentOutbox.workspaceId, input.workspaceId),
      eq(workspaceAgentOutbox.runId, input.runId),
      eq(workspaceAgentOutbox.eventType, "agent.run.requested"),
    )).for("update").limit(1);

    if (!outbox || !outbox.completedAt || outbox.claimedAt || outbox.claimToken
      || outbox.lastError !== "workflow_dispatch_attempts_exhausted"
      || outbox.attemptCount < AGENT_WORKFLOW_DISPATCH_MAX_ATTEMPTS) {
      return { error: "outbox_not_recoverable" as const };
    }

    const now = new Date();
    const [requeuedRun] = await tx.update(workspaceAgentRuns).set({
      status: "queued",
      errorCode: null,
      finishedAt: null,
      leaseOwner: null,
      leaseToken: null,
      leaseExpiresAt: null,
      updatedAt: now,
    }).where(and(
      eq(workspaceAgentRuns.id, input.runId),
      eq(workspaceAgentRuns.workspaceId, input.workspaceId),
      eq(workspaceAgentRuns.status, "failed"),
      eq(workspaceAgentRuns.errorCode, "workflow_dispatch_attempts_exhausted"),
      isNull(workspaceAgentRuns.workflowRunId),
    )).returning({ id: workspaceAgentRuns.id });

    if (!requeuedRun) return { error: "not_recoverable" as const };

    const [reopenedOutbox] = await tx.update(workspaceAgentOutbox).set({
      availableAt: now,
      claimedAt: null,
      claimToken: null,
      attemptCount: 0,
      completedAt: null,
      lastError: null,
    }).where(and(
      eq(workspaceAgentOutbox.id, outbox.id),
      isNull(workspaceAgentOutbox.claimedAt),
      isNull(workspaceAgentOutbox.claimToken),
      eq(workspaceAgentOutbox.completedAt, outbox.completedAt),
    )).returning({ id: workspaceAgentOutbox.id });

    if (!reopenedOutbox) throw new Error("agent_dispatch_recovery_outbox_fence_lost");

    const [lastEvent] = await tx.select({
      sequence: workspaceAgentRunEvents.sequence,
    }).from(workspaceAgentRunEvents).where(and(
      eq(workspaceAgentRunEvents.workspaceId, input.workspaceId),
      eq(workspaceAgentRunEvents.runId, input.runId),
    )).orderBy(desc(workspaceAgentRunEvents.sequence)).limit(1);

    await tx.insert(workspaceAgentRunEvents).values({
      workspaceId: input.workspaceId,
      runId: input.runId,
      sequence: (lastEvent?.sequence ?? 0) + 1,
      eventType: "run.dispatch_recovery_requested",
      payload: {
        requestedBy: input.actorUserId,
        previousDispatchAttempts: outbox.attemptCount,
      },
    });

    await tx.insert(activityEvents).values({
      workspaceId: input.workspaceId,
      actorUserId: input.actorUserId,
      eventType: "agent.run.dispatch_recovery_requested",
      entityType: "agent_run",
      entityId: String(input.runId),
      summary: "Operator authorized an idempotent retry of an exhausted agent Workflow dispatch",
      metadata: {
        idempotencyKey: input.idempotencyKey,
        previousDispatchAttempts: outbox.attemptCount,
        hookRetentionWindowDays: 30,
        recoverySafetyWindowDays: 27,
        executionReplay: "deterministic_hook_reuse",
      },
    });

    return {
      runId: input.runId,
      status: "queued" as const,
      replayed: false,
      previousDispatchAttempts: outbox.attemptCount,
    };
  });
}
