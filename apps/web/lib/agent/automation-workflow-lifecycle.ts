import { and, asc, eq, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import {
  activityEvents,
  workspaceAgentOutbox,
  workspaceAgentRunEvents,
  workspaceAgentRuns,
} from "@/lib/db/schema";
import { inspectWorkflowRun, type WorkflowRunInspectionLookup } from "./automation-workflow-verification";
import { recordAgentRunLifecycleEvent } from "./trusted-internal-events";

const DEFAULT_RECONCILIATION_LIMIT = 25;
const MINIMUM_RUN_AGE_MS = 30_000;
const MINIMUM_RECHECK_INTERVAL_MS = 60_000;
const PROVIDER_LOOKUP_CONCURRENCY = 5;

type TerminalAgentStatus = "succeeded" | "failed" | "cancelled";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type AutomationWorkflowLifecycleReconciliationResult = {
  inspected: number;
  completed: number;
  failed: number;
  cancelled: number;
  unchanged: number;
  unavailable: number;
  notFound: number;
  expired: number;
  unknown: number;
};

/**
 * Reconcile provider-terminal agent workflows whose local agent-run record
 * is still active, including ordinary and automation-backed agent runs. Provider status is authoritative only for terminal
 * transitions; missing/expired metadata and provider outages never imply
 * failure. All local writes are fenced by workspace, run ID and workflow ID.
 */
export async function reconcileAutomationWorkflowLifecycles(
  options: {
    limit?: number;
    lookup?: WorkflowRunInspectionLookup;
    database?: ReturnType<typeof getDb>;
  } = {},
): Promise<AutomationWorkflowLifecycleReconciliationResult> {
  const limit = options.limit ?? DEFAULT_RECONCILIATION_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new Error("invalid_workflow_lifecycle_reconciliation_limit");
  }

  const database = options.database ?? getDb();
  const candidates = await database.select({
    workspaceId: workspaceAgentRuns.workspaceId,
    runId: workspaceAgentRuns.id,
    workflowRunId: workspaceAgentRuns.workflowRunId,
    status: workspaceAgentRuns.status,
    updatedAt: workspaceAgentRuns.updatedAt,
    workflowStatusCheckedAt: workspaceAgentRuns.workflowStatusCheckedAt,
  }).from(workspaceAgentRuns).where(and(
    isNotNull(workspaceAgentRuns.workflowRunId),
    inArray(workspaceAgentRuns.status, ["queued", "running"]),
    lte(workspaceAgentRuns.updatedAt, sql`now() - (${MINIMUM_RUN_AGE_MS} * interval '1 millisecond')`),
    or(
      isNull(workspaceAgentRuns.workflowStatusCheckedAt),
      lte(workspaceAgentRuns.workflowStatusCheckedAt, sql`now() - (${MINIMUM_RECHECK_INTERVAL_MS} * interval '1 millisecond')`),
    ),
  )).orderBy(
    sql`${workspaceAgentRuns.workflowStatusCheckedAt} ASC NULLS FIRST`,
    asc(workspaceAgentRuns.updatedAt),
    asc(workspaceAgentRuns.id),
  ).limit(limit);

  // Claim each inspection with a compare-and-set timestamp before making
  // provider calls. Concurrent worker invocations therefore do not duplicate
  // lookups, and a crashed invocation becomes eligible again after the
  // bounded recheck interval.
  type ClaimedWorkflowCandidate = (typeof candidates)[number] & { workflowRunId: string };
  const claimedCandidates: ClaimedWorkflowCandidate[] = [];
  for (const candidate of candidates) {
    if (!candidate.workflowRunId) continue;
    const [claimed] = await database.update(workspaceAgentRuns).set({
      workflowStatusCheckedAt: sql`now()`,
      workflowStatusCheckResult: "checking",
    }).where(and(
      eq(workspaceAgentRuns.id, candidate.runId),
      eq(workspaceAgentRuns.workspaceId, candidate.workspaceId),
      eq(workspaceAgentRuns.workflowRunId, candidate.workflowRunId),
      inArray(workspaceAgentRuns.status, ["queued", "running"]),
      or(
        isNull(workspaceAgentRuns.workflowStatusCheckedAt),
        lte(workspaceAgentRuns.workflowStatusCheckedAt, sql`now() - (${MINIMUM_RECHECK_INTERVAL_MS} * interval '1 millisecond')`),
      ),
    )).returning({ id: workspaceAgentRuns.id });
    if (claimed) claimedCandidates.push({ ...candidate, workflowRunId: candidate.workflowRunId });
  }

  const result: AutomationWorkflowLifecycleReconciliationResult = {
    inspected: claimedCandidates.length,
    completed: 0,
    failed: 0,
    cancelled: 0,
    unchanged: 0,
    unavailable: 0,
    notFound: 0,
    expired: 0,
    unknown: 0,
  };

  // Keep provider pressure bounded while allowing independent workspaces to
  // reconcile concurrently. No provider request is made from inside a DB lock.
  const inspections: Array<{
    candidate: ClaimedWorkflowCandidate;
    observation: Awaited<ReturnType<typeof inspectWorkflowRun>>;
  }> = [];
  for (let offset = 0; offset < claimedCandidates.length; offset += PROVIDER_LOOKUP_CONCURRENCY) {
    const batch = claimedCandidates.slice(offset, offset + PROVIDER_LOOKUP_CONCURRENCY);
    inspections.push(...await Promise.all(batch.map(async (candidate) => ({
      candidate,
      observation: await inspectWorkflowRun(candidate.workflowRunId, options.lookup),
    }))));
  }

  for (const { candidate, observation } of inspections) {
    const status = observation.status;
    const recordInspectionResult = async (inspectionResult: string) => {
      await database.update(workspaceAgentRuns).set({
        workflowStatusCheckedAt: sql`now()`,
        workflowStatusCheckResult: inspectionResult,
      }).where(and(
        eq(workspaceAgentRuns.id, candidate.runId),
        eq(workspaceAgentRuns.workspaceId, candidate.workspaceId),
        eq(workspaceAgentRuns.workflowRunId, candidate.workflowRunId),
        inArray(workspaceAgentRuns.status, ["queued", "running"]),
      ));
    };
    if (status === "unavailable") {
      await recordInspectionResult(status);
      result.unavailable += 1;
      continue;
    }
    if (status === "not_found") {
      await recordInspectionResult(status);
      result.notFound += 1;
      continue;
    }
    if (status === "expired") {
      await recordInspectionResult(status);
      result.expired += 1;
      continue;
    }
    if (status === "unknown") {
      await recordInspectionResult(status);
      result.unknown += 1;
      continue;
    }
    if (status === "running") {
      await recordInspectionResult(status);
      result.unchanged += 1;
      continue;
    }

    let terminalStatus: TerminalAgentStatus | null = null;
    if (status === "failed") terminalStatus = "failed";
    if (status === "completed" && isRecord(observation.returnValue) && observation.returnValue.processed === true) {
      const returnedStatus = observation.returnValue.status;
      if (returnedStatus === "succeeded" || returnedStatus === "failed" || returnedStatus === "cancelled") {
        terminalStatus = returnedStatus;
      }
    }
    // Provider completion describes the orchestration, not necessarily the
    // agent execution. Only a positive terminal result from the workflow body
    // is allowed to settle the local agent run.
    if (!terminalStatus) {
      await recordInspectionResult("completed_without_agent_result");
      result.unchanged += 1;
      continue;
    }
    const workflowRunId = candidate.workflowRunId;
    if (!workflowRunId) {
      result.unchanged += 1;
      continue;
    }
    const reconciled = await database.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${candidate.runId}::bigint)`);
      const [current] = await tx.select({
        status: workspaceAgentRuns.status,
        workflowRunId: workspaceAgentRuns.workflowRunId,
        requestedBy: workspaceAgentRuns.requestedBy,
      }).from(workspaceAgentRuns).where(and(
        eq(workspaceAgentRuns.id, candidate.runId),
        eq(workspaceAgentRuns.workspaceId, candidate.workspaceId),
      )).for("update").limit(1);

      // A newer workflow link or a concurrent local terminal transition wins.
      if (!current || current.workflowRunId !== workflowRunId
        || (current.status !== "queued" && current.status !== "running")) return false;

      const now = new Date();
      const failed = terminalStatus === "failed";
      const cancelled = terminalStatus === "cancelled";
      const errorCode = failed ? "workflow_provider_failed" : null;
      const [updated] = await tx.update(workspaceAgentRuns).set({
        status: terminalStatus,
        errorCode,
        workflowStatusCheckedAt: now,
        workflowStatusCheckResult: status,
        finishedAt: now,
        leaseOwner: null,
        leaseToken: null,
        leaseExpiresAt: null,
        updatedAt: now,
      }).where(and(
        eq(workspaceAgentRuns.id, candidate.runId),
        eq(workspaceAgentRuns.workspaceId, candidate.workspaceId),
        eq(workspaceAgentRuns.workflowRunId, workflowRunId),
        inArray(workspaceAgentRuns.status, ["queued", "running"]),
        or(
          isNull(workspaceAgentRuns.leaseExpiresAt),
          lte(workspaceAgentRuns.leaseExpiresAt, sql`now()`),
        ),
      )).returning({ id: workspaceAgentRuns.id });
      if (!updated) return false;

      const eventType = failed ? "run.failed" : cancelled ? "run.cancelled" : "run.succeeded";
      const [lastEvent] = await tx.select({
        sequence: workspaceAgentRunEvents.sequence,
      }).from(workspaceAgentRunEvents).where(and(
        eq(workspaceAgentRunEvents.workspaceId, candidate.workspaceId),
        eq(workspaceAgentRunEvents.runId, candidate.runId),
      )).orderBy(sql`${workspaceAgentRunEvents.sequence} DESC`).limit(1);
      await tx.insert(workspaceAgentRunEvents).values({
        workspaceId: candidate.workspaceId,
        runId: candidate.runId,
        sequence: (lastEvent?.sequence ?? 0) + 1,
        eventType,
        payload: {
          source: "workflow_provider_reconciliation",
          workflowRunId: workflowRunId,
          providerStatus: status,
          agentStatus: terminalStatus,
          ...(errorCode ? { errorCode } : {}),
        },
      });

      await tx.insert(activityEvents).values({
        workspaceId: candidate.workspaceId,
        actorUserId: current.requestedBy,
        eventType: failed ? "agent.run.failed" : cancelled ? "agent.run.cancelled" : "agent.run.succeeded",
        entityType: "agent_run",
        entityId: String(candidate.runId),
        summary: failed
          ? "Agent run failure reconciled from workflow provider"
          : cancelled
            ? "Agent run cancellation reconciled from workflow provider"
            : "Agent run completion reconciled from workflow provider",
        metadata: {
          source: "workflow_provider_reconciliation",
          workflowRunId: workflowRunId,
          providerStatus: status,
          agentStatus: terminalStatus,
          ...(errorCode ? { errorCode } : {}),
        },
      });

      await recordAgentRunLifecycleEvent(tx, {
        workspaceId: candidate.workspaceId,
        runId: candidate.runId,
        eventType: failed ? "agent.run.failed" : cancelled ? "agent.run.cancelled" : "agent.run.succeeded",
        payload: {
          source: "workflow_provider_reconciliation",
          workflowRunId: workflowRunId,
          ...(errorCode ? { errorCode } : {}),
        },
      });

      await tx.update(workspaceAgentOutbox).set({
        completedAt: now,
        claimedAt: now,
        claimToken: "workflow-provider-reconciliation",
        lastError: errorCode,
      }).where(and(
        eq(workspaceAgentOutbox.workspaceId, candidate.workspaceId),
        eq(workspaceAgentOutbox.runId, candidate.runId),
        isNull(workspaceAgentOutbox.completedAt),
      ));
      return true;
    });

    if (reconciled) {
      if (terminalStatus === "succeeded") result.completed += 1;
      else result[terminalStatus] += 1;
    } else {
      // Keep the terminal provider observation when an active replacement
      // lease prevents this older Workflow from settling the local run.
      await recordInspectionResult(status);
      result.unchanged += 1;
    }
  }

  return result;
}
