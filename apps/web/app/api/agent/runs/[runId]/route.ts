import { and, asc, eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { activityEvents, workspaceAgentOutbox, workspaceAgentRunEvents, workspaceAgentRuns, workspaceAgentToolApprovals, workspaceMembers } from "@/lib/db/schema";
import { getAutomationAction } from "@/lib/agent/automation-actions";
import { AGENT_WORKFLOW_DISPATCH_MAX_ATTEMPTS } from "@/lib/agent/agent-dispatch-policy";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { listAgentTraceSpans } from "@/lib/agent/agent-tracing";
import { deriveAgentWorkflowInvestigation, deriveAgentWorkflowRecoveryHistory } from "@/lib/agent/agent-workflow-investigation";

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
  const [membership] = await getDb().select({ role: workspaceMembers.role })
    .from(workspaceMembers).where(and(
      eq(workspaceMembers.workspaceId, workspace.id),
      eq(workspaceMembers.userId, session.user.id),
    )).limit(1);
  const [approval] = await getDb().select({
    approvalId: workspaceAgentToolApprovals.approvalId,
    toolName: workspaceAgentToolApprovals.toolName,
    actionId: workspaceAgentToolApprovals.actionId,
    actionVersion: workspaceAgentToolApprovals.actionVersion,
    inputHash: workspaceAgentToolApprovals.inputHash,
    inputSnapshot: workspaceAgentToolApprovals.inputSnapshot,
    requestedByUserId: workspaceAgentToolApprovals.requestedByUserId,
    status: workspaceAgentToolApprovals.status,
    expiresAt: workspaceAgentToolApprovals.expiresAt,
    createdAt: workspaceAgentToolApprovals.createdAt,
  }).from(workspaceAgentToolApprovals).where(and(
    eq(workspaceAgentToolApprovals.workspaceId, workspace.id),
    eq(workspaceAgentToolApprovals.runId, runId),
    eq(workspaceAgentToolApprovals.status, "pending"),
  )).orderBy(asc(workspaceAgentToolApprovals.createdAt)).limit(1);
  const pendingApproval = approval ? {
    ...approval,
    actionTitle: getAutomationAction(approval.actionId)?.title ?? approval.actionId,
    expired: approval.expiresAt <= new Date(),
    canDecide: ["owner", "admin", "reviewer"].includes(membership?.role ?? "")
      && approval.requestedByUserId !== session.user.id
      && approval.expiresAt > new Date(),
  } : null;
  const events = await getDb().select({
    sequence: workspaceAgentRunEvents.sequence,
    eventType: workspaceAgentRunEvents.eventType,
    payload: workspaceAgentRunEvents.payload,
    createdAt: workspaceAgentRunEvents.createdAt,
  }).from(workspaceAgentRunEvents).where(and(
    eq(workspaceAgentRunEvents.runId, runId),
    eq(workspaceAgentRunEvents.workspaceId, workspace.id),
  )).orderBy(asc(workspaceAgentRunEvents.sequence)).limit(100);

  const recoveryEvents = await getDb().select({
    createdAt: activityEvents.createdAt,
    actorNameSnapshot: activityEvents.actorNameSnapshot,
    metadata: activityEvents.metadata,
  }).from(activityEvents).where(and(
    eq(activityEvents.workspaceId, workspace.id),
    eq(activityEvents.entityType, "agent_run"),
    eq(activityEvents.entityId, String(runId)),
    eq(activityEvents.eventType, "agent.run.dispatch_recovery_requested"),
  )).orderBy(asc(activityEvents.createdAt)).limit(10);
  const recoveryHistory = deriveAgentWorkflowRecoveryHistory({
    events: recoveryEvents,
    run: {
      status: run.status,
      finishedAt: run.finishedAt,
      errorCode: run.errorCode,
      resultSummary: run.resultSummary,
      workflowRunId: run.workflowRunId,
      providerObservation: run.workflowStatusCheckResult,
    },
  });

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

  return NextResponse.json({ run, pendingApproval, events, trace, investigation: { ...investigation, recoveryHistory } }, {
    headers: { "Cache-Control": "private, no-store" },
  });
}
