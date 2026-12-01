import { timingSafeEqual } from "node:crypto";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { start } from "workflow/api";
import { getDb } from "@/lib/db";
import { researchRuns, researchSources } from "@/lib/db/schema";
import { researchIngestionWorkflow } from "@/lib/research/research-ingestion-workflow";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function hasValidCronSecret(request: Request) {
  const configured = process.env.CRON_SECRET;
  const supplied = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!configured || !supplied) return false;
  const expectedBytes = Buffer.from(configured);
  const suppliedBytes = Buffer.from(supplied);
  return expectedBytes.length === suppliedBytes.length &&
    timingSafeEqual(expectedBytes, suppliedBytes);
}

export async function GET(request: Request) {
  if (!process.env.CRON_SECRET) {
    return NextResponse.json({ error: "Scheduled refresh is not configured." }, { status: 503 });
  }
  if (!hasValidCronSecret(request)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  const now = new Date();
  const sources = await getDb().select({
    id: researchSources.id,
    workspaceId: researchSources.workspaceId,
    sourceType: researchSources.sourceType,
    sourceUrl: researchSources.sourceUrl,
    pollIntervalMinutes: researchSources.pollIntervalMinutes,
    lastCheckedAt: researchSources.lastCheckedAt,
  }).from(researchSources).where(and(
    eq(researchSources.isEnabled, true),
    inArray(researchSources.sourceType, ["rss", "website"]),
  )).orderBy(researchSources.lastCheckedAt).limit(250);

  const dueSources = sources.filter((source) => {
    if (!source.sourceUrl) return false;
    if (!source.lastCheckedAt) return true;
    const intervalMs = Math.max(15, source.pollIntervalMinutes) * 60_000;
    return now.getTime() - source.lastCheckedAt.getTime() >= intervalMs;
  }).slice(0, 25);

  let queued = 0;
  let skipped = 0;
  let failed = 0;

  for (const source of dueSources) {
    const run = await getDb().transaction(async (tx) => {
      // Serialize scheduler invocations per source so overlapping cron requests
      // cannot enqueue duplicate active runs.
      await tx.execute(sql`select pg_advisory_xact_lock(${source.id}::bigint)`);
      const [active] = await tx.select({ id: researchRuns.id })
        .from(researchRuns)
        .where(and(
          eq(researchRuns.workspaceId, source.workspaceId),
          eq(researchRuns.sourceId, source.id),
          inArray(researchRuns.status, ["queued", "running"]),
        ))
        .limit(1);
      if (active) return null;

      const [created] = await tx.insert(researchRuns).values({
        workspaceId: source.workspaceId,
        sourceId: source.id,
        requestedBy: null,
        status: "queued",
      }).returning({ id: researchRuns.id });
      return created ?? null;
    });

    if (!run) {
      skipped += 1;
      continue;
    }

    try {
      const workflowRun = await start(researchIngestionWorkflow, [run.id]);
      await getDb().update(researchRuns).set({
        workflowRunId: workflowRun.runId,
      }).where(and(
        eq(researchRuns.id, run.id),
        eq(researchRuns.workspaceId, source.workspaceId),
      ));
      queued += 1;
    } catch {
      await getDb().update(researchRuns).set({
        status: "failed",
        errorCode: "workflow_enqueue_failed",
        finishedAt: new Date(),
      }).where(and(
        eq(researchRuns.id, run.id),
        eq(researchRuns.workspaceId, source.workspaceId),
        inArray(researchRuns.status, ["queued", "running"]),
      ));
      failed += 1;
    }
  }

  return NextResponse.json({
    checkedAt: now.toISOString(),
    eligibleSources: dueSources.length,
    queued,
    skipped,
    failed,
    limitReached: dueSources.length === 25,
  }, { headers: { "Cache-Control": "no-store" } });
}
