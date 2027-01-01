import { and, desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { publishingJobAttempts, publishingJobs } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { listPublishingTraceSpans } from "@/lib/agent/agent-tracing";
import { listPublishingReconciliationEvents } from "@/lib/content/publishing-queue-read-model";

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
    totalAttemptCount: publishingJobs.totalAttemptCount,
  }).from(publishingJobs).where(and(
    eq(publishingJobs.id, jobId),
    eq(publishingJobs.workspaceId, workspace.id),
  )).limit(1);
  if (!job) return NextResponse.json({ error: "Publishing job not found." }, { status: 404 });
  const [spans, attempts, reconciliationEvents] = await Promise.all([
    listPublishingTraceSpans({ workspaceId: workspace.id, publishingJobId: jobId }),
    getDb().select({
      id: publishingJobAttempts.id,
      attemptNumber: publishingJobAttempts.attemptNumber,
      state: publishingJobAttempts.state,
      errorCode: publishingJobAttempts.errorCode,
      providerPostId: publishingJobAttempts.providerPostId,
      canonicalUrl: publishingJobAttempts.canonicalUrl,
      actorUserId: publishingJobAttempts.actorUserId,
      startedAt: publishingJobAttempts.startedAt,
      finishedAt: publishingJobAttempts.finishedAt,
    }).from(publishingJobAttempts).where(and(
      eq(publishingJobAttempts.workspaceId, workspace.id),
      eq(publishingJobAttempts.publishingJobId, jobId),
    )).orderBy(desc(publishingJobAttempts.attemptNumber)).limit(100),
    listPublishingReconciliationEvents(getDb(), workspace.id, jobId, 51),
  ]);
  attempts.reverse();
  const reconciliationHistoryTruncated = reconciliationEvents.length > 50;
  const visibleReconciliationEvents = reconciliationEvents.slice(-50);
  return NextResponse.json({
    job,
    spans,
    attempts,
    reconciliationEvents: visibleReconciliationEvents,
    reconciliationHistoryTruncated,
    attemptHistoryTruncated: job.totalAttemptCount > attempts.length,
  }, { headers: { "Cache-Control": "private, no-store" } });
}
