import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { activityEvents, workspaceAgentOutbox, workspaceAgentRuns } from "@/lib/db/schema";
import { AGENT_WORKFLOW_DISPATCH_MAX_ATTEMPTS } from "@/lib/agent/agent-dispatch-policy";
import { deriveAgentWorkflowInvestigation, deriveAgentWorkflowRecoveryHistory } from "@/lib/agent/agent-workflow-investigation";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);

  const recoveryHistoryExists = sql<boolean>`
    EXISTS (
      SELECT 1 FROM activity_events recovery
      WHERE recovery.workspace_id = ${workspaceAgentRuns.workspaceId}
        AND recovery.entity_type = 'agent_run'
        AND recovery.entity_id = ${workspaceAgentRuns.id}::text
        AND recovery.event_type = 'agent.run.dispatch_recovery_requested'
    )
  `;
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
  const runs = await getDb().select({
    id: workspaceAgentRuns.id,
    conversationId: workspaceAgentRuns.conversationId,
    status: workspaceAgentRuns.status,
    requestedByUserId: workspaceAgentRuns.requestedByUserIdSnapshot,
    requestedByName: workspaceAgentRuns.requestedByNameSnapshot,
    resultSummary: workspaceAgentRuns.resultSummary,
    errorCode: workspaceAgentRuns.errorCode,
    workflowRunId: workspaceAgentRuns.workflowRunId,
    workflowStatusCheckedAt: workspaceAgentRuns.workflowStatusCheckedAt,
    workflowStatusCheckResult: workspaceAgentRuns.workflowStatusCheckResult,
    leaseExpiresAt: workspaceAgentRuns.leaseExpiresAt,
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
    eq(workspaceAgentRuns.workspaceId, workspace.id),
    or(
      inArray(workspaceAgentRuns.status, ["queued", "running", "waiting_for_approval"]),
      dispatchRecoveryEligible,
      recoveryHistoryExists,
    ),
  )).orderBy(desc(workspaceAgentRuns.createdAt)).limit(15);

  const eventResult = runs.length
    ? await getDb().execute(sql`
        SELECT run_id, sequence, event_type, created_at
        FROM (
          SELECT
            run_id, sequence, event_type, created_at,
            row_number() OVER (PARTITION BY run_id ORDER BY sequence DESC) AS position
          FROM workspace_agent_run_events
          WHERE workspace_id = ${workspace.id}
            AND run_id IN (${sql.join(runs.map((run) => sql`${run.id}`), sql`, `)})
        ) recent_events
        WHERE position <= 100
        ORDER BY run_id ASC, sequence ASC
      `) as unknown as { rows?: Array<{
        run_id: number | string;
        sequence: number;
        event_type: string;
        created_at: Date;
      }> }
    : { rows: [] };
  const eventsByRun = new Map<number, Array<{ sequence: number; eventType: string; createdAt: Date }>>();
  for (const event of eventResult.rows ?? []) {
    const runId = Number(event.run_id);
    const entries = eventsByRun.get(runId) ?? [];
    entries.push({ sequence: event.sequence, eventType: event.event_type, createdAt: event.created_at });
    eventsByRun.set(runId, entries);
  }
  const recoveryEvents = runs.length
    ? await getDb().select({
        entityId: activityEvents.entityId,
        createdAt: activityEvents.createdAt,
        actorNameSnapshot: activityEvents.actorNameSnapshot,
        metadata: activityEvents.metadata,
      }).from(activityEvents).where(and(
        eq(activityEvents.workspaceId, workspace.id),
        eq(activityEvents.entityType, "agent_run"),
        eq(activityEvents.eventType, "agent.run.dispatch_recovery_requested"),
        inArray(activityEvents.entityId, runs.map((run) => String(run.id))),
      )).orderBy(desc(activityEvents.createdAt)).limit(50)
    : [];
  const recoveryEventsByRun = new Map<number, typeof recoveryEvents>();
  for (const event of recoveryEvents) {
    const runId = Number(event.entityId);
    const entries = recoveryEventsByRun.get(runId) ?? [];
    entries.push(event);
    recoveryEventsByRun.set(runId, entries);
  }
  const investigatedRuns = runs.map((run) => ({
    ...run,
    investigation: {
      ...deriveAgentWorkflowInvestigation({
        runStatus: run.status,
        workflowRunId: run.workflowRunId,
        providerObservation: run.workflowStatusCheckResult,
        providerCheckedAt: run.workflowStatusCheckedAt,
        leaseExpiresAt: run.leaseExpiresAt,
        dispatchRecoveryEligible: run.dispatchRecoveryEligible,
        events: eventsByRun.get(run.id) ?? [],
      }),
      recoveryHistory: deriveAgentWorkflowRecoveryHistory({
        events: recoveryEventsByRun.get(run.id) ?? [],
        run: {
          status: run.status,
          finishedAt: run.finishedAt,
          errorCode: run.errorCode,
          resultSummary: run.resultSummary,
          workflowRunId: run.workflowRunId,
          providerObservation: run.workflowStatusCheckResult,
        },
      }),
    },
  }));

  return NextResponse.json({ runs: investigatedRuns }, {
    headers: { "Cache-Control": "private, no-store" },
  });
}
