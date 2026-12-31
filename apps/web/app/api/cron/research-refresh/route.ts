import { timingSafeEqual } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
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
    lastAttemptAt: researchSources.lastAttemptAt,
  }).from(researchSources).where(and(
    eq(researchSources.isEnabled, true),
    inArray(researchSources.sourceType, ["rss", "website"]),
  )).orderBy(researchSources.lastAttemptAt).limit(250);

  const dueSources = sources.filter((source) => {
    if (!source.sourceUrl) return false;
    if (!source.lastAttemptAt) return true;
    const intervalMs = Math.max(15, source.pollIntervalMinutes) * 60_000;
    return now.getTime() - source.lastAttemptAt.getTime() >= intervalMs;
  }).slice(0, 25);

  let queued = 0;
  let skipped = 0;
  let failed = 0;

  for (const source of dueSources) {
    const run = await getDb().transaction(async (tx) => {
      // Serialize scheduler invocations per source so overlapping cron requests
      // cannot enqueue duplicate active runs.
      await tx.execute(sql`select pg_advisory_xact_lock(${source.id}::bigint)`);
      // Lock the source row as well as taking the shared per-source advisory
      // lock. A concurrent disable or URL change must serialize with reservation.
      const currentSourceResult = await tx.execute(sql`
        SELECT is_enabled, source_type, source_url, poll_interval_minutes, last_attempt_at
        FROM research_sources
        WHERE id = ${source.id} AND workspace_id = ${source.workspaceId}
        FOR UPDATE
      `);
      const currentSource = currentSourceResult.rows[0] as {
        is_enabled: boolean;
        source_type: string;
        source_url: string | null;
        poll_interval_minutes: number;
        last_attempt_at: Date | null;
      } | undefined;
      if (!currentSource?.is_enabled || !currentSource.source_url ||
          !["rss", "website"].includes(currentSource.source_type)) return null;
      const intervalMs = Math.max(15, currentSource.poll_interval_minutes) * 60_000;
      if (currentSource.last_attempt_at &&
          now.getTime() - currentSource.last_attempt_at.getTime() < intervalMs) return null;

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
      if (!created) return null;
      await tx.update(researchSources).set({ lastAttemptAt: now, updatedAt: now }).where(and(
        eq(researchSources.id, source.id),
        eq(researchSources.workspaceId, source.workspaceId),
      ));
      return created;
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
