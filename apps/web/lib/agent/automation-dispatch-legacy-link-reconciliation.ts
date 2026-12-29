import { and, eq, sql } from "drizzle-orm";
import { getDb } from "../db";
import { activityEvents, workspaceAgentRuns, workspaceAutomationDispatchAttempts, workspaceAutomationDispatches } from "../db/schema";
import { inspectWorkflowRunStatus, type WorkflowRunStatusLookup } from "./automation-workflow-verification";

export type LegacyWorkflowLinkReconciliationResult =
  | { error: "invalid_input" | "invalid_scope" | "not_found" | "not_legacy_candidate" | "workflow_id_mismatch" | "workflow_run_unverifiable" | "workflow_run_conflict" }
  | { dispatchId: number; attemptId: number; attemptNumber: number; agentRunId: number; workflowRunId: string; providerStatus: "running" | "completed" | "failed"; alreadyReconciled: boolean };

/**
 * Repairs a pre-migration dispatch link only after an operator confirms the
 * provider run. Legacy rows have no immutable first-link timestamp, so this
 * never infers timing or modifies the agent-run link. The supplied ID must
 * exactly match the workspace-scoped ID already persisted on that agent run.
 */
export async function reconcileLegacyAutomationDispatchWorkflowLink(
  input: { workspaceId: number; actorUserId: string; dispatchId: unknown; attemptId: unknown; workflowRunId: unknown },
  database: ReturnType<typeof getDb> = getDb(),
  lookup?: WorkflowRunStatusLookup,
): Promise<LegacyWorkflowLinkReconciliationResult> {
  const { dispatchId, attemptId } = input;
  const workflowRunId = typeof input.workflowRunId === "string" ? input.workflowRunId.trim() : "";
  if (![dispatchId, attemptId].every((value) => typeof value === "number" && Number.isSafeInteger(value) && value > 0)
    || !workflowRunId || workflowRunId.length > 256 || /[\u0000-\u001f]/.test(workflowRunId)) return { error: "invalid_input" };
  if (!Number.isSafeInteger(input.workspaceId) || input.workspaceId <= 0 || !input.actorUserId.trim()) return { error: "invalid_scope" };

  const [candidate] = await database.select({
    dispatchId: workspaceAutomationDispatches.id,
    attemptId: workspaceAutomationDispatchAttempts.id,
    attemptNumber: workspaceAutomationDispatchAttempts.attemptNumber,
    attemptStatus: workspaceAutomationDispatchAttempts.status,
    attemptErrorCode: workspaceAutomationDispatchAttempts.errorCode,
    attemptWorkflowRunId: workspaceAutomationDispatchAttempts.workflowRunId,
    agentRunId: workspaceAutomationDispatchAttempts.agentRunId,
    agentWorkflowRunId: workspaceAgentRuns.workflowRunId,
    workflowRunLinkedAt: workspaceAgentRuns.workflowRunLinkedAt,
    dispatchStatus: workspaceAutomationDispatches.status,
  }).from(workspaceAutomationDispatches).innerJoin(
    workspaceAutomationDispatchAttempts,
    and(eq(workspaceAutomationDispatchAttempts.workspaceId, workspaceAutomationDispatches.workspaceId),
      eq(workspaceAutomationDispatchAttempts.dispatchId, workspaceAutomationDispatches.id)),
  ).innerJoin(
    workspaceAgentRuns,
    and(eq(workspaceAgentRuns.workspaceId, workspaceAutomationDispatchAttempts.workspaceId),
      eq(workspaceAgentRuns.id, workspaceAutomationDispatchAttempts.agentRunId)),
  ).where(and(
    eq(workspaceAutomationDispatches.workspaceId, input.workspaceId),
    eq(workspaceAutomationDispatches.id, dispatchId as number),
    eq(workspaceAutomationDispatchAttempts.id, attemptId as number),
  )).limit(1);
  if (!candidate) return { error: "not_found" };
  if (!candidate.agentRunId || candidate.agentWorkflowRunId !== workflowRunId) return { error: "workflow_id_mismatch" };
  const eligible = candidate.attemptStatus === "succeeded"
    || (candidate.attemptStatus === "abandoned" && candidate.attemptErrorCode === "dispatch_claim_lease_expired");
  if (!eligible || !["queued", "claimed", "dispatched"].includes(candidate.dispatchStatus)
    || candidate.workflowRunLinkedAt !== null
    || (candidate.attemptWorkflowRunId !== null && candidate.attemptWorkflowRunId !== workflowRunId)) {
    if (candidate.attemptWorkflowRunId === workflowRunId) {
      const status = await inspectWorkflowRunStatus(workflowRunId, lookup);
      if (status !== "running" && status !== "completed" && status !== "failed") return { error: "workflow_run_unverifiable" };
      return { dispatchId: candidate.dispatchId, attemptId: candidate.attemptId, attemptNumber: candidate.attemptNumber,
        agentRunId: candidate.agentRunId, workflowRunId, providerStatus: status, alreadyReconciled: true };
    }
    return { error: candidate.attemptWorkflowRunId ? "workflow_run_conflict" : "not_legacy_candidate" };
  }

  // Provider I/O is deliberately outside the transaction and before any row locks.
  const providerStatus = await inspectWorkflowRunStatus(workflowRunId, lookup);
  if (providerStatus !== "running" && providerStatus !== "completed" && providerStatus !== "failed") {
    return { error: "workflow_run_unverifiable" };
  }

  return database.transaction(async (tx) => {
    const [dispatch] = await tx.select({ id: workspaceAutomationDispatches.id, status: workspaceAutomationDispatches.status })
      .from(workspaceAutomationDispatches).where(and(
        eq(workspaceAutomationDispatches.workspaceId, input.workspaceId),
        eq(workspaceAutomationDispatches.id, dispatchId as number),
      )).for("update").limit(1);
    if (!dispatch) return { error: "not_found" as const };
    const [current] = await tx.select({
      attemptId: workspaceAutomationDispatchAttempts.id,
      attemptNumber: workspaceAutomationDispatchAttempts.attemptNumber,
      attemptStatus: workspaceAutomationDispatchAttempts.status,
      attemptErrorCode: workspaceAutomationDispatchAttempts.errorCode,
      attemptWorkflowRunId: workspaceAutomationDispatchAttempts.workflowRunId,
      agentRunId: workspaceAutomationDispatchAttempts.agentRunId,
      agentWorkflowRunId: workspaceAgentRuns.workflowRunId,
      workflowRunLinkedAt: workspaceAgentRuns.workflowRunLinkedAt,
    }).from(workspaceAutomationDispatchAttempts).innerJoin(
      workspaceAgentRuns,
      and(eq(workspaceAgentRuns.workspaceId, workspaceAutomationDispatchAttempts.workspaceId),
        eq(workspaceAgentRuns.id, workspaceAutomationDispatchAttempts.agentRunId)),
    ).where(and(
      eq(workspaceAutomationDispatchAttempts.workspaceId, input.workspaceId),
      eq(workspaceAutomationDispatchAttempts.dispatchId, dispatchId as number),
      eq(workspaceAutomationDispatchAttempts.id, attemptId as number),
    )).for("update").limit(1);
    if (!current?.agentRunId || current.agentWorkflowRunId !== workflowRunId) return { error: "workflow_id_mismatch" as const };
    if (current.attemptWorkflowRunId === workflowRunId) {
      return { dispatchId: dispatchId as number, attemptId: attemptId as number, attemptNumber: current.attemptNumber,
        agentRunId: current.agentRunId, workflowRunId, providerStatus, alreadyReconciled: true };
    }
    if (current.attemptWorkflowRunId || current.workflowRunLinkedAt !== null
      || !(current.attemptStatus === "succeeded"
        || (current.attemptStatus === "abandoned" && current.attemptErrorCode === "dispatch_claim_lease_expired"))
      || !["queued", "claimed", "dispatched"].includes(dispatch.status)) return { error: "not_legacy_candidate" as const };

    const [attemptLinkedElsewhere] = await tx.select({ id: workspaceAutomationDispatchAttempts.id })
      .from(workspaceAutomationDispatchAttempts)
      .where(and(
        eq(workspaceAutomationDispatchAttempts.workflowRunId, workflowRunId),
        sql`${workspaceAutomationDispatchAttempts.id} <> ${attemptId as number}`,
      )).limit(1);
    if (attemptLinkedElsewhere) return { error: "workflow_run_conflict" as const };
    const [linkedElsewhere] = await tx.select({ id: workspaceAgentRuns.id }).from(workspaceAgentRuns)
      .where(and(eq(workspaceAgentRuns.workflowRunId, workflowRunId),
        sql`${workspaceAgentRuns.id} <> ${current.agentRunId}`)).limit(1);
    if (linkedElsewhere) return { error: "workflow_run_conflict" as const };
    const [updated] = await tx.update(workspaceAutomationDispatchAttempts).set({ workflowRunId })
      .where(and(eq(workspaceAutomationDispatchAttempts.id, attemptId as number),
        eq(workspaceAutomationDispatchAttempts.workspaceId, input.workspaceId),
        sql`${workspaceAutomationDispatchAttempts.workflowRunId} IS NULL`))
      .returning({ id: workspaceAutomationDispatchAttempts.id });
    if (!updated) return { error: "not_legacy_candidate" as const };
    await tx.insert(activityEvents).values({
      workspaceId: input.workspaceId, actorUserId: input.actorUserId,
      eventType: "automation.dispatch.legacy_workflow_link_reconciled",
      entityType: "automation_dispatch", entityId: String(dispatchId),
      summary: "Legacy dispatch Workflow link confirmed by an operator",
      metadata: { dispatchId, attemptId, attemptNumber: current.attemptNumber, agentRunId: current.agentRunId,
        workflowRunId, providerStatus, confirmation: "provider_verified_existing_agent_run_link",
        timestampEvidence: "legacy_timestamp_unavailable" },
    });
    return { dispatchId: dispatchId as number, attemptId: attemptId as number, attemptNumber: current.attemptNumber,
      agentRunId: current.agentRunId, workflowRunId, providerStatus, alreadyReconciled: false };
  });
}
