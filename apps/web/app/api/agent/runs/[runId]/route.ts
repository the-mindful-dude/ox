import { and, asc, eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { workspaceAgentOutbox, workspaceAgentRunEvents, workspaceAgentRuns } from "@/lib/db/schema";
import { AGENT_WORKFLOW_DISPATCH_MAX_ATTEMPTS } from "@/lib/agent/agent-dispatch-policy";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { listAgentTraceSpans } from "@/lib/agent/agent-tracing";
import { deriveAgentWorkflowInvestigation } from "@/lib/agent/agent-workflow-investigation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ runId: string }> }) {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { runId: rawId } = await context.params;
  const runId = Number(rawId);
  if (!Number.isSafeInteger(runId) || runId <= 0) {
    return NextResponse.json({ error: "Invalid agent run ID." }, { status: 400 });
  }

  const workspace = await ensurePersonalWorkspace(session.user.id);
  const dispatchRecoveryEligible = sql<boolean>`
    ${workspaceAgentRuns.status} = 'failed'
    AND ${workspaceAgentRuns.errorCode} = 'workflow_dispatch_attempts_exhausted'
    AND ${workspaceAgentRuns.workflowRunId} IS NULL
    AND ${workspaceAgentRuns.createdAt} >= now() - interval '27 days'
    AND ${workspaceAgentOutbox.completedAt} IS NOT NULL
    AND ${workspaceAgentOutbox.claimedAt} IS NULL
    AND ${workspaceAgentOutbox.claimToken} IS NULL
    AND ${workspaceAgentOutbox.attemptCount} >= ${AGENT_WORKFLOW_DISPATCH_MAX_ATTEMPTS}
    AND ${workspaceAgentOutbox.lastError} = 'workflow_dispatch_attempts_exhausted'
  `;
  const [run] = await getDb().select({
    id: workspaceAgentRuns.id,
    conversationId: workspaceAgentRuns.conversationId,
    status: workspaceAgentRuns.status,
    requestedByUserId: workspaceAgentRuns.requestedByUserIdSnapshot,
    requestedByName: workspaceAgentRuns.requestedByNameSnapshot,
    resultSummary: workspaceAgentRuns.resultSummary,
    errorCode: workspaceAgentRuns.errorCode,
    attemptCount: workspaceAgentRuns.attemptCount,
    workflowRunId: workspaceAgentRuns.workflowRunId,
    workflowStatusCheckedAt: workspaceAgentRuns.workflowStatusCheckedAt,
    workflowStatusCheckResult: workspaceAgentRuns.workflowStatusCheckResult,
    leaseExpiresAt: workspaceAgentRuns.leaseExpiresAt,
    traceId: workspaceAgentRuns.traceId,
    cancelRequestedAt: workspaceAgentRuns.cancelRequestedAt,
    createdAt: workspaceAgentRuns.createdAt,
    startedAt: workspaceAgentRuns.startedAt,
    finishedAt: workspaceAgentRuns.finishedAt,
    dispatchRecoveryEligible,
  }).from(workspaceAgentRuns).leftJoin(workspaceAgentOutbox, and(
    eq(workspaceAgentOutbox.workspaceId, workspaceAgentRuns.workspaceId),
    eq(workspaceAgentOutbox.runId, workspaceAgentRuns.id),
    eq(workspaceAgentOutbox.eventType, "agent.run.requested"),
  )).where(and(
    eq(workspaceAgentRuns.id, runId),
    eq(workspaceAgentRuns.workspaceId, workspace.id),
  )).limit(1);

  if (!run) return NextResponse.json({ error: "Agent run not found." }, { status: 404 });
  const events = await getDb().select({
    sequence: workspaceAgentRunEvents.sequence,
    eventType: workspaceAgentRunEvents.eventType,
    payload: workspaceAgentRunEvents.payload,
    createdAt: workspaceAgentRunEvents.createdAt,
  }).from(workspaceAgentRunEvents).where(and(
    eq(workspaceAgentRunEvents.runId, runId),
    eq(workspaceAgentRunEvents.workspaceId, workspace.id),
  )).orderBy(asc(workspaceAgentRunEvents.sequence)).limit(100);

  const trace = await listAgentTraceSpans({ workspaceId: workspace.id, runId });
  const investigation = deriveAgentWorkflowInvestigation({
    runStatus: run.status,
    workflowRunId: run.workflowRunId,
    providerObservation: run.workflowStatusCheckResult,
    providerCheckedAt: run.workflowStatusCheckedAt,
    leaseExpiresAt: run.leaseExpiresAt,
    dispatchRecoveryEligible: run.dispatchRecoveryEligible,
    events: events.map((event) => ({
      sequence: event.sequence,
      eventType: event.eventType,
      createdAt: event.createdAt,
    })),
  });

  return NextResponse.json({ run, events, trace, investigation }, {
    headers: { "Cache-Control": "private, no-store" },
  });
}
