import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getRun } from "workflow/api";
import { getDb } from "@/lib/db";
import { researchRuns } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ runId: string }> }) {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { runId: rawId } = await context.params;
  const runId = Number(rawId);
  if (!Number.isSafeInteger(runId) || runId <= 0) {
    return NextResponse.json({ error: "Invalid research run ID." }, { status: 400 });
  }

  const workspace = await ensurePersonalWorkspace(session.user.id);
  const [record] = await getDb().select({
    id: researchRuns.id,
    sourceId: researchRuns.sourceId,
    status: researchRuns.status,
    itemsFound: researchRuns.itemsFound,
    errorCode: researchRuns.errorCode,
    workflowRunId: researchRuns.workflowRunId,
    startedAt: researchRuns.startedAt,
    finishedAt: researchRuns.finishedAt,
  }).from(researchRuns).where(and(
    eq(researchRuns.id, runId),
    eq(researchRuns.workspaceId, workspace.id),
  )).limit(1);

  if (!record) return NextResponse.json({ error: "Research run not found." }, { status: 404 });

  let workflowStatus: string | null = null;
  if (record.workflowRunId) {
    try {
      workflowStatus = await getRun(record.workflowRunId).status;
    } catch {
      // The app database remains the user-facing source of truth if the
      // Workflow observability backend is temporarily unavailable.
    }
  }

  return NextResponse.json({
    ...record,
    workflowStatus,
  }, { headers: { "Cache-Control": "private, no-store" } });
}
