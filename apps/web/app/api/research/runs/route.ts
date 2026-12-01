import { and, desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { researchRuns, researchSources } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const workspace = await ensurePersonalWorkspace(session.user.id);
  const runs = await getDb().select({
    runId: researchRuns.id,
    sourceId: researchRuns.sourceId,
    sourceLabel: researchSources.label,
    sourceType: researchSources.sourceType,
    status: researchRuns.status,
    itemsFound: researchRuns.itemsFound,
    errorCode: researchRuns.errorCode,
    workflowRunId: researchRuns.workflowRunId,
    startedAt: researchRuns.startedAt,
    finishedAt: researchRuns.finishedAt,
  }).from(researchRuns)
    .innerJoin(researchSources, and(
      eq(researchRuns.sourceId, researchSources.id),
      eq(researchRuns.workspaceId, researchSources.workspaceId),
    ))
    .where(eq(researchRuns.workspaceId, workspace.id))
    .orderBy(desc(researchRuns.startedAt))
    .limit(20);

  return NextResponse.json({ runs }, { headers: { "Cache-Control": "private, no-store" } });
}
