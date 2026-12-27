import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { workspaceAgentOutbox, workspaceAgentRuns } from "@/lib/db/schema";
import { AGENT_WORKFLOW_DISPATCH_MAX_ATTEMPTS } from "@/lib/agent/agent-dispatch-policy";
import { deriveAgentWorkflowInvestigation } from "@/lib/agent/agent-workflow-investigation";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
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
    ),
  )).orderBy(desc(workspaceAgentRuns.createdAt)).limit(10);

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
  const investigatedRuns = runs.map((run) => ({
    ...run,
    investigation: deriveAgentWorkflowInvestigation({
      runStatus: run.status,
      workflowRunId: run.workflowRunId,
      providerObservation: run.workflowStatusCheckResult,
      providerCheckedAt: run.workflowStatusCheckedAt,
      leaseExpiresAt: run.leaseExpiresAt,
      dispatchRecoveryEligible: run.dispatchRecoveryEligible,
      events: eventsByRun.get(run.id) ?? [],
    }),
  }));

  return NextResponse.json({ runs: investigatedRuns }, {
    headers: { "Cache-Control": "private, no-store" },
  });
}
