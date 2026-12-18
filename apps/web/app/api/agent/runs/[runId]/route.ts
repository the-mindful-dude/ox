import { and, asc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { workspaceAgentRunEvents, workspaceAgentRuns } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { listAgentTraceSpans } from "@/lib/agent/agent-tracing";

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
    traceId: workspaceAgentRuns.traceId,
    cancelRequestedAt: workspaceAgentRuns.cancelRequestedAt,
    createdAt: workspaceAgentRuns.createdAt,
    startedAt: workspaceAgentRuns.startedAt,
    finishedAt: workspaceAgentRuns.finishedAt,
  }).from(workspaceAgentRuns).where(and(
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

  return NextResponse.json({ run, events, trace }, {
    headers: { "Cache-Control": "private, no-store" },
  });
}
