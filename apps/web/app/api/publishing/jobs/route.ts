import { and, desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { listLatestPublishingAttempts } from "@/lib/content/publishing-queue-read-model";
import { contentDrafts, publishingJobs, socialAccounts } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const db = getDb();
  const jobs = await db.select({
    id: publishingJobs.id,
    traceId: publishingJobs.traceId,
    status: publishingJobs.status,
    scheduledAt: publishingJobs.scheduledAt,
    availableAt: publishingJobs.availableAt,
    attemptCount: publishingJobs.attemptCount,
    totalAttemptCount: publishingJobs.totalAttemptCount,
    maxAttempts: publishingJobs.maxAttempts,
    errorCode: publishingJobs.errorCode,
    providerResult: publishingJobs.providerResult,
    createdAt: publishingJobs.createdAt,
    draftId: contentDrafts.id,
    revision: contentDrafts.revision,
    draftStatus: contentDrafts.status,
    body: contentDrafts.body,
    platform: contentDrafts.platform,
    accountHandle: socialAccounts.handle,
    accountStatus: socialAccounts.status,
  }).from(publishingJobs)
    .innerJoin(contentDrafts, and(
      eq(contentDrafts.id, publishingJobs.draftId),
      eq(contentDrafts.workspaceId, publishingJobs.workspaceId),
    ))
    .innerJoin(socialAccounts, and(
      eq(socialAccounts.id, publishingJobs.targetAccountId),
      eq(socialAccounts.workspaceId, publishingJobs.workspaceId),
    ))
    .where(eq(publishingJobs.workspaceId, workspace.id))
    .orderBy(desc(publishingJobs.createdAt))
    .limit(100);
  const latestAttempts = await listLatestPublishingAttempts(
    db,
    workspace.id,
    jobs.map((job) => job.id),
  );
  const latestAttemptByJob = new Map(
    latestAttempts.map((attempt) => [attempt.publishingJobId, attempt]),
  );
  const jobsWithAttemptContext = jobs.map((job) => ({
    ...job,
    latestAttempt: latestAttemptByJob.get(job.id) ?? null,
    attemptHistoryAvailable: job.totalAttemptCount > 0,
  }));
  return NextResponse.json({
    jobs: jobsWithAttemptContext,
    publishingEnabled: process.env.OX_ENABLE_LIVE_PUBLISHING === "1",
    schedulerCadence: "daily",
  });
}
