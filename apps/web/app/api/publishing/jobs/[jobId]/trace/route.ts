import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { publishingJobs } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { listPublishingTraceSpans } from "@/lib/agent/agent-tracing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ jobId: string }> }) {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { jobId: rawId } = await context.params;
  const jobId = Number(rawId);
  if (!Number.isSafeInteger(jobId) || jobId <= 0) {
    return NextResponse.json({ error: "Invalid publishing job ID." }, { status: 400 });
  }
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const [job] = await getDb().select({
    id: publishingJobs.id,
    traceId: publishingJobs.traceId,
    status: publishingJobs.status,
  }).from(publishingJobs).where(and(
    eq(publishingJobs.id, jobId),
    eq(publishingJobs.workspaceId, workspace.id),
  )).limit(1);
  if (!job) return NextResponse.json({ error: "Publishing job not found." }, { status: 404 });
  const spans = await listPublishingTraceSpans({ workspaceId: workspace.id, publishingJobId: jobId });
  return NextResponse.json({ job, spans }, { headers: { "Cache-Control": "private, no-store" } });
}
