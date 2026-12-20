import { and, desc, eq, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { workspaceAgentRuns } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);

  const runs = await getDb().select({
    id: workspaceAgentRuns.id,
    conversationId: workspaceAgentRuns.conversationId,
    status: workspaceAgentRuns.status,
    requestedByUserId: workspaceAgentRuns.requestedByUserIdSnapshot,
    requestedByName: workspaceAgentRuns.requestedByNameSnapshot,
    resultSummary: workspaceAgentRuns.resultSummary,
    errorCode: workspaceAgentRuns.errorCode,
    workflowRunId: workspaceAgentRuns.workflowRunId,
    cancelRequestedAt: workspaceAgentRuns.cancelRequestedAt,
    createdAt: workspaceAgentRuns.createdAt,
    startedAt: workspaceAgentRuns.startedAt,
    finishedAt: workspaceAgentRuns.finishedAt,
  }).from(workspaceAgentRuns).where(and(
    eq(workspaceAgentRuns.workspaceId, workspace.id),
    inArray(workspaceAgentRuns.status, ["queued", "running", "waiting_for_approval"]),
  )).orderBy(desc(workspaceAgentRuns.createdAt)).limit(10);

  return NextResponse.json({ runs }, {
    headers: { "Cache-Control": "private, no-store" },
  });
}
