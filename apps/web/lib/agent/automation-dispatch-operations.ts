import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { getDb } from "../db";
import { inspectWorkflowRunStatus, type WorkflowProviderRunStatus, type WorkflowRunStatusLookup } from "./automation-workflow-verification";
import { activityEvents, workspaceAgentRuns, workspaceAutomationDispatchAttempts, workspaceAutomationDispatches } from "../db/schema";
import { AUTOMATION_DISPATCH_CLAIM_LEASE_MS } from "./automation-dispatch-claim";

export const MAX_AUTOMATION_DISPATCH_REPLAY_BATCH = 25;

export type AutomationDispatchReplaySelection =
  | { valid: true; ids: number[] }
  | { valid: false; reason: "empty" | "too_many" | "invalid_id" | "duplicate_id" };

/** Validate an operator-supplied replay batch before opening a database transaction. */
export function parseAutomationDispatchReplaySelection(value: unknown): AutomationDispatchReplaySelection {
  if (!Array.isArray(value) || value.length === 0) return { valid: false, reason: "empty" };
  if (value.length > MAX_AUTOMATION_DISPATCH_REPLAY_BATCH) return { valid: false, reason: "too_many" };
  const ids: number[] = [];
  const seen = new Set<number>();
  for (const candidate of value) {
    if (typeof candidate !== "number" || !Number.isSafeInteger(candidate) || candidate <= 0) {
      return { valid: false, reason: "invalid_id" };
    }
    if (seen.has(candidate)) return { valid: false, reason: "duplicate_id" };
    seen.add(candidate);
    ids.push(candidate);
  }
  return { valid: true, ids: ids.sort((a, b) => a - b) };
}

export type AutomationDispatchBatchReplayResult =
  | { error: "invalid_selection" | "invalid_scope" | "not_found" | "not_replayable" }
  | { ids: number[]; count: number; status: "queued" };

/**
 * Atomically requeues a bounded batch of dead-lettered dispatches and records
 * one audit event per dispatch. The caller must pass the authenticated
 * workspace and actor; the optional database argument exists for integration
 * tests that exercise real concurrent PostgreSQL transactions.
 */
export async function replayAutomationDispatchBatch(
  input: { workspaceId: number; actorUserId: string; ids: unknown },
  database: ReturnType<typeof getDb> = getDb(),
): Promise<AutomationDispatchBatchReplayResult> {
  const selection = parseAutomationDispatchReplaySelection(input.ids);
  if (!selection.valid) return { error: "invalid_selection" };
  if (!Number.isSafeInteger(input.workspaceId) || input.workspaceId <= 0 || !input.actorUserId.trim()) {
    return { error: "invalid_scope" };
  }

  return database.transaction(async (tx) => {
    const selected = await tx.select({
      id: workspaceAutomationDispatches.id,
      automationId: workspaceAutomationDispatches.automationId,
      status: workspaceAutomationDispatches.status,
      attemptCount: workspaceAutomationDispatches.attemptCount,
    }).from(workspaceAutomationDispatches).where(and(
      eq(workspaceAutomationDispatches.workspaceId, input.workspaceId),
      inArray(workspaceAutomationDispatches.id, selection.ids),
    )).orderBy(workspaceAutomationDispatches.id).for("update");

    if (selected.length !== selection.ids.length) return { error: "not_found" as const };
    if (selected.some((dispatch) => dispatch.status !== "dead_lettered")) {
      return { error: "not_replayable" as const };
    }

    const now = new Date();
    await tx.update(workspaceAutomationDispatches).set({
      status: "queued",
      availableAt: now,
      claimedAt: null,
      claimToken: null,
      attemptCount: 0,
      lastErrorCode: null,
      deadLetteredAt: null,
      updatedAt: now,
    }).where(and(
      eq(workspaceAutomationDispatches.workspaceId, input.workspaceId),
      inArray(workspaceAutomationDispatches.id, selection.ids),
    ));
    await tx.insert(activityEvents).values(selected.map((dispatch) => ({
      workspaceId: input.workspaceId,
      actorUserId: input.actorUserId,
      eventType: "automation.dispatch.replayed",
      entityType: "automation_dispatch",
      entityId: String(dispatch.id),
      summary: "Dead-lettered automation dispatch replayed in batch",
      metadata: {
        automationId: dispatch.automationId,
        previousStatus: dispatch.status,
        previousAttemptCount: dispatch.attemptCount,
        replayBatchSize: selected.length,
      },
    })));
    return { ids: selection.ids, count: selected.length, status: "queued" as const };
  });
}


export type AutomationDispatchHandoffReconciliationResult =
  | { error: "invalid_input" | "invalid_scope" | "not_found" | "not_reconcilable" | "claim_lease_active" | "attempt_not_found" | "attempt_agent_run_missing" | "attempt_workflow_already_linked" | "agent_run_not_reconcilable" | "workflow_run_id_conflict" | "already_reconciled_conflict" }
  | { id: number; status: "dispatched"; agentRunId: number; workflowRunId: string; attemptNumber: number };

/**
 * Operator-confirmed recovery for an expired dispatch lease whose started
 * attempt already created an agent run but never persisted the workflow ID.
 * The operator must first verify the workflow run in the workflow provider.
 * All local links, dispatch settlement and audit evidence are committed
 * atomically; the expired claim token fences any late worker completion.
 */
export async function reconcileAutomationDispatchHandoff(
  input: { workspaceId: number; actorUserId: string; dispatchId: unknown; workflowRunId: unknown },
  database: ReturnType<typeof getDb> = getDb(),
): Promise<AutomationDispatchHandoffReconciliationResult> {
  const dispatchId = input.dispatchId;
  const workflowRunId = typeof input.workflowRunId === "string" ? input.workflowRunId.trim() : "";
  if (typeof dispatchId !== "number" || !Number.isSafeInteger(dispatchId) || dispatchId <= 0
    || workflowRunId.length === 0 || workflowRunId.length > 256 || /[\u0000-\u001f]/.test(workflowRunId)) {
    return { error: "invalid_input" };
  }
  if (!Number.isSafeInteger(input.workspaceId) || input.workspaceId <= 0 || !input.actorUserId.trim()) {
    return { error: "invalid_scope" };
  }

  return database.transaction(async (tx) => {
    const [dispatch] = await tx.select({
      id: workspaceAutomationDispatches.id,
      automationId: workspaceAutomationDispatches.automationId,
      status: workspaceAutomationDispatches.status,
      attemptCount: workspaceAutomationDispatches.attemptCount,
      claimedAt: workspaceAutomationDispatches.claimedAt,
      leaseExpired: sql<boolean>`${workspaceAutomationDispatches.claimedAt} <= now() - (${AUTOMATION_DISPATCH_CLAIM_LEASE_MS} * interval '1 millisecond')`,
      claimToken: workspaceAutomationDispatches.claimToken,
    }).from(workspaceAutomationDispatches).where(and(
      eq(workspaceAutomationDispatches.id, dispatchId),
      eq(workspaceAutomationDispatches.workspaceId, input.workspaceId),
    )).for("update").limit(1);
    if (!dispatch) return { error: "not_found" as const };

    // The client may lose the response after the transaction commits. Treat an
    // exact repeat as success, but never reinterpret a different workflow ID
    // as a new reconciliation or emit a second audit event.
    if (dispatch.status === "dispatched") {
      const [completedAttempt] = await tx.select({
        attemptNumber: workspaceAutomationDispatchAttempts.attemptNumber,
        agentRunId: workspaceAutomationDispatchAttempts.agentRunId,
        workflowRunId: workspaceAutomationDispatchAttempts.workflowRunId,
      }).from(workspaceAutomationDispatchAttempts).where(and(
        eq(workspaceAutomationDispatchAttempts.workspaceId, input.workspaceId),
        eq(workspaceAutomationDispatchAttempts.dispatchId, dispatch.id),
        eq(workspaceAutomationDispatchAttempts.status, "succeeded"),
        eq(workspaceAutomationDispatchAttempts.errorCode, "operator_confirmed_existing_workflow_run"),
        eq(workspaceAutomationDispatchAttempts.workflowRunId, workflowRunId),
      )).orderBy(desc(workspaceAutomationDispatchAttempts.attemptNumber)).limit(1);
      if (completedAttempt?.agentRunId) {
        return {
          id: dispatch.id,
          status: "dispatched" as const,
          agentRunId: completedAttempt.agentRunId,
          workflowRunId,
          attemptNumber: completedAttempt.attemptNumber,
        };
      }
      const [priorReconciliation] = await tx.select({
        workflowRunId: workspaceAutomationDispatchAttempts.workflowRunId,
      }).from(workspaceAutomationDispatchAttempts).where(and(
        eq(workspaceAutomationDispatchAttempts.workspaceId, input.workspaceId),
        eq(workspaceAutomationDispatchAttempts.dispatchId, dispatch.id),
        eq(workspaceAutomationDispatchAttempts.status, "succeeded"),
        eq(workspaceAutomationDispatchAttempts.errorCode, "operator_confirmed_existing_workflow_run"),
      )).orderBy(desc(workspaceAutomationDispatchAttempts.attemptNumber)).limit(1);
      if (priorReconciliation) return { error: "already_reconciled_conflict" as const };
      return { error: "not_reconcilable" as const };
    }
    if (dispatch.status !== "claimed" || !dispatch.claimToken || !dispatch.claimedAt) {
      return { error: "not_reconcilable" as const };
    }
    if (!dispatch.leaseExpired) return { error: "claim_lease_active" as const };

    const [attempt] = await tx.select({
      id: workspaceAutomationDispatchAttempts.id,
      attemptNumber: workspaceAutomationDispatchAttempts.attemptNumber,
      agentRunId: workspaceAutomationDispatchAttempts.agentRunId,
      workflowRunId: workspaceAutomationDispatchAttempts.workflowRunId,
    }).from(workspaceAutomationDispatchAttempts).where(and(
      eq(workspaceAutomationDispatchAttempts.workspaceId, input.workspaceId),
      eq(workspaceAutomationDispatchAttempts.dispatchId, dispatch.id),
      eq(workspaceAutomationDispatchAttempts.claimToken, dispatch.claimToken),
      eq(workspaceAutomationDispatchAttempts.status, "started"),
    )).orderBy(desc(workspaceAutomationDispatchAttempts.attemptNumber)).for("update").limit(1);
    if (!attempt) return { error: "attempt_not_found" as const };
    if (!attempt.agentRunId) return { error: "attempt_agent_run_missing" as const };
    if (attempt.workflowRunId) return { error: "attempt_workflow_already_linked" as const };

    const [agentRun] = await tx.select({
      id: workspaceAgentRuns.id,
      workflowRunId: workspaceAgentRuns.workflowRunId,
    }).from(workspaceAgentRuns).where(and(
      eq(workspaceAgentRuns.workspaceId, input.workspaceId),
      eq(workspaceAgentRuns.id, attempt.agentRunId),
    )).for("update").limit(1);
    if (!agentRun || agentRun.workflowRunId) {
      return { error: "agent_run_not_reconcilable" as const };
    }

    const [existingWorkflow] = await tx.select({ id: workspaceAgentRuns.id }).from(workspaceAgentRuns)
      .where(eq(workspaceAgentRuns.workflowRunId, workflowRunId)).limit(1);
    if (existingWorkflow && existingWorkflow.id !== agentRun.id) {
      return { error: "workflow_run_id_conflict" as const };
    }

    const now = new Date();
    const [linkedRun] = await tx.update(workspaceAgentRuns).set({
      workflowRunId,
      updatedAt: now,
    }).where(and(
      eq(workspaceAgentRuns.workspaceId, input.workspaceId),
      eq(workspaceAgentRuns.id, agentRun.id),
      or(sql`${workspaceAgentRuns.workflowRunId} IS NULL`, eq(workspaceAgentRuns.workflowRunId, workflowRunId)),
    )).returning({ id: workspaceAgentRuns.id });
    if (!linkedRun) return { error: "agent_run_not_reconcilable" as const };

    const [settledAttempt] = await tx.update(workspaceAutomationDispatchAttempts).set({
      status: "succeeded",
      completedAt: now,
      durationMs: sql`GREATEST(0, floor(extract(epoch FROM (${now} - ${workspaceAutomationDispatchAttempts.startedAt})) * 1000)::bigint)`,
      errorCode: "operator_confirmed_existing_workflow_run",
      workflowRunId,
      retryAvailableAt: null,
    }).where(and(
      eq(workspaceAutomationDispatchAttempts.id, attempt.id),
      eq(workspaceAutomationDispatchAttempts.status, "started"),
    )).returning({ id: workspaceAutomationDispatchAttempts.id });
    if (!settledAttempt) throw new Error("dispatch_handoff_attempt_fence_lost");

    const [settledDispatch] = await tx.update(workspaceAutomationDispatches).set({
      status: "dispatched",
      dispatchedAt: now,
      claimedAt: null,
      claimToken: null,
      lastErrorCode: null,
      deadLetteredAt: null,
      updatedAt: now,
    }).where(and(
      eq(workspaceAutomationDispatches.id, dispatch.id),
      eq(workspaceAutomationDispatches.workspaceId, input.workspaceId),
      eq(workspaceAutomationDispatches.status, "claimed"),
      eq(workspaceAutomationDispatches.claimToken, dispatch.claimToken),
    )).returning({ id: workspaceAutomationDispatches.id });
    if (!settledDispatch) throw new Error("dispatch_handoff_claim_fence_lost");

    await tx.insert(activityEvents).values({
      workspaceId: input.workspaceId,
      actorUserId: input.actorUserId,
      eventType: "automation.dispatch.handoff_reconciled",
      entityType: "automation_dispatch",
      entityId: String(dispatch.id),
      summary: "Ambiguous automation workflow handoff reconciled by an operator",
      metadata: {
        automationId: dispatch.automationId,
        agentRunId: agentRun.id,
        workflowRunId,
        attemptNumber: attempt.attemptNumber,
        previousStatus: dispatch.status,
        previousAttemptCount: dispatch.attemptCount,
        confirmation: "operator_verified_existing_workflow_run",
      },
    });

    return {
      id: dispatch.id,
      status: "dispatched" as const,
      agentRunId: agentRun.id,
      workflowRunId,
      attemptNumber: attempt.attemptNumber,
    };
  });
}


export type AutomationDispatchWorkflowVerificationResult =
  | { error: "invalid_input" | "invalid_scope" | "not_found" | "workflow_run_missing" }
  | { dispatchId: number; workflowRunId: string; agentRunId: number; status: WorkflowProviderRunStatus; checkedAt: string };

/**
 * Verify the latest persisted workflow handoff against the Workflow provider.
 * The run ID is always loaded from this workspace's dispatch ledger; callers
 * cannot ask the provider to inspect an arbitrary run ID.
 */
export async function verifyAutomationDispatchWorkflow(
  input: { workspaceId: number; dispatchId: unknown },
  database: ReturnType<typeof getDb> = getDb(),
  lookup?: WorkflowRunStatusLookup,
): Promise<AutomationDispatchWorkflowVerificationResult> {
  if (typeof input.dispatchId !== "number" || !Number.isSafeInteger(input.dispatchId) || input.dispatchId <= 0) {
    return { error: "invalid_input" };
  }
  if (!Number.isSafeInteger(input.workspaceId) || input.workspaceId <= 0) {
    return { error: "invalid_scope" };
  }

  const [record] = await database.select({
    dispatchId: workspaceAutomationDispatches.id,
    agentRunId: workspaceAutomationDispatchAttempts.agentRunId,
    attemptWorkflowRunId: workspaceAutomationDispatchAttempts.workflowRunId,
    agentWorkflowRunId: workspaceAgentRuns.workflowRunId,
  }).from(workspaceAutomationDispatches).innerJoin(
    workspaceAutomationDispatchAttempts,
    and(
      eq(workspaceAutomationDispatchAttempts.workspaceId, workspaceAutomationDispatches.workspaceId),
      eq(workspaceAutomationDispatchAttempts.dispatchId, workspaceAutomationDispatches.id),
    ),
  ).leftJoin(
    workspaceAgentRuns,
    and(
      eq(workspaceAgentRuns.workspaceId, workspaceAutomationDispatchAttempts.workspaceId),
      eq(workspaceAgentRuns.id, workspaceAutomationDispatchAttempts.agentRunId),
    ),
  ).where(and(
    eq(workspaceAutomationDispatches.id, input.dispatchId),
    eq(workspaceAutomationDispatches.workspaceId, input.workspaceId),
  )).orderBy(desc(workspaceAutomationDispatchAttempts.attemptNumber), desc(workspaceAutomationDispatchAttempts.id)).limit(1);

  if (!record) return { error: "not_found" };
  const workflowRunId = record.attemptWorkflowRunId ?? record.agentWorkflowRunId;
  if (!workflowRunId || !record.agentRunId) return { error: "workflow_run_missing" };

  const status = await inspectWorkflowRunStatus(workflowRunId, lookup);
  return {
    dispatchId: record.dispatchId,
    workflowRunId,
    agentRunId: record.agentRunId,
    status,
    checkedAt: new Date().toISOString(),
  };
}
