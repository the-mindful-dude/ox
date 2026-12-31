import { and, eq, inArray, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { start } from "workflow/api";
import { getDb } from "@/lib/db";
import { researchRuns, researchSources } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { isSameOriginRequest } from "@/lib/http-security";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { researchIngestionWorkflow } from "@/lib/research/research-ingestion-workflow";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let payload: unknown;
  try { payload = await request.json(); } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  const sourceId = payload && typeof payload === "object" ? Number((payload as { sourceId?: unknown }).sourceId) : NaN;
  if (!Number.isSafeInteger(sourceId) || sourceId <= 0) {
    return NextResponse.json({ error: "A valid sourceId is required." }, { status: 400 });
  }

  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin", "editor"].includes(workspace.role)) {
    return NextResponse.json({ error: "Your workspace role cannot run research ingestion." }, { status: 403 });
  }

  const [source] = await getDb().select({
    id: researchSources.id,
    sourceType: researchSources.sourceType,
    sourceUrl: researchSources.sourceUrl,
    isEnabled: researchSources.isEnabled,
  }).from(researchSources).where(and(
    eq(researchSources.id, sourceId),
    eq(researchSources.workspaceId, workspace.id),
  )).limit(1);

  if (!source || !source.isEnabled) {
    return NextResponse.json({ error: "Enabled source not found in this workspace." }, { status: 404 });
  }
  if (!["rss", "website"].includes(source.sourceType) || !source.sourceUrl) {
    return NextResponse.json({
      error: "Only RSS feeds and individual HTTPS website URLs can be ingested in this release.",
    }, { status: 422 });
  }

  const reservation = await getDb().transaction(async (tx) => {
    // Use the same per-source lock as the scheduler so manual and scheduled
    // ingestion cannot create overlapping active runs.
    await tx.execute(sql`select pg_advisory_xact_lock(${source.id}::bigint)`);
    const [active] = await tx.select({ id: researchRuns.id })
      .from(researchRuns)
      .where(and(
        eq(researchRuns.workspaceId, workspace.id),
        eq(researchRuns.sourceId, source.id),
        inArray(researchRuns.status, ["queued", "running"]),
      ))
      .limit(1);
    if (active) return { activeRunId: active.id, run: null };

    const [created] = await tx.insert(researchRuns).values({
      workspaceId: workspace.id,
      sourceId: source.id,
      requestedBy: session.user.id,
      status: "queued",
    }).returning({ id: researchRuns.id });
    if (!created) return { activeRunId: null, run: null };
    await tx.update(researchSources).set({ lastAttemptAt: new Date(), updatedAt: new Date() }).where(and(
      eq(researchSources.id, source.id),
      eq(researchSources.workspaceId, workspace.id),
    ));
    return { activeRunId: null, run: created };
  });

  if (reservation.activeRunId) {
    return NextResponse.json({
      error: "This source already has an active ingestion run.",
      code: "research_run_already_active",
      runId: reservation.activeRunId,
    }, { status: 409 });
  }
  const run = reservation.run;
  if (!run) return NextResponse.json({ error: "Unable to create research run." }, { status: 500 });

  try {
    const workflowRun = await start(researchIngestionWorkflow, [run.id]);
    await getDb().update(researchRuns).set({
      workflowRunId: workflowRun.runId,
    }).where(and(
      eq(researchRuns.id, run.id),
      eq(researchRuns.workspaceId, workspace.id),
    ));

    return NextResponse.json({
      runId: run.id,
      workflowRunId: workflowRun.runId,
      status: "queued",
      sourceType: source.sourceType,
    }, { status: 202, headers: { "Cache-Control": "no-store" } });
  } catch {
    await getDb().update(researchRuns).set({
      status: "failed",
      errorCode: "workflow_enqueue_failed",
      finishedAt: new Date(),
    }).where(and(
      eq(researchRuns.id, run.id),
      eq(researchRuns.workspaceId, workspace.id),
      inArray(researchRuns.status, ["queued", "running"]),
    ));
    return NextResponse.json({
      error: "The research workflow could not be queued.",
      code: "workflow_enqueue_failed",
      runId: run.id,
    }, { status: 503 });
  }
}
