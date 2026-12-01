import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { activityEvents, researchItems, researchRuns, researchSources } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { isSameOriginRequest } from "@/lib/http-security";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { ingestRssFeed } from "@/lib/research/rss";
import { ingestWebsiteArticle } from "@/lib/research/website";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let payload: unknown;
  try { payload = await request.json(); } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  const sourceId = payload && typeof payload === "object" ? Number((payload as { sourceId?: unknown }).sourceId) : NaN;
  if (!Number.isSafeInteger(sourceId) || sourceId <= 0) return NextResponse.json({ error: "A valid sourceId is required." }, { status: 400 });

  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin", "editor"].includes(workspace.role)) {
    return NextResponse.json({ error: "Your workspace role cannot run research ingestion." }, { status: 403 });
  }
  const [source] = await getDb().select().from(researchSources).where(and(
    eq(researchSources.id, sourceId),
    eq(researchSources.workspaceId, workspace.id),
    eq(researchSources.isEnabled, true),
  )).limit(1);
  if (!source) return NextResponse.json({ error: "Enabled source not found in this workspace." }, { status: 404 });
  if (!["rss", "website"].includes(source.sourceType) || !source.sourceUrl) {
    return NextResponse.json({ error: "Only RSS feeds and individual HTTPS website URLs can be ingested in this release." }, { status: 422 });
  }

  const [run] = await getDb().insert(researchRuns).values({
    workspaceId: workspace.id, sourceId: source.id, requestedBy: session.user.id, status: "running",
  }).returning({ id: researchRuns.id });
  if (!run) return NextResponse.json({ error: "Unable to create research run." }, { status: 500 });

  try {
    const entries = source.sourceType === "rss"
      ? (await ingestRssFeed(source.sourceUrl)).map((entry) => ({
          ...entry, canonicalUrl: null, description: "", contentHash: null,
          extractionStatus: "feed_excerpt" as const, extractionError: null,
        }))
      : [await ingestWebsiteArticle(source.sourceUrl)];
    let saved = 0;
    for (const entry of entries) {
      await getDb().insert(researchItems).values({
        workspaceId: workspace.id, sourceId: source.id, runId: run.id,
        externalId: entry.externalId, title: entry.title, url: entry.url,
        canonicalUrl: entry.canonicalUrl, description: entry.description,
        contentHash: entry.contentHash, extractionStatus: entry.extractionStatus,
        extractionError: entry.extractionError, summary: entry.summary,
        author: entry.author, publishedAt: entry.publishedAt,
      }).onConflictDoUpdate({
        target: [researchItems.workspaceId, researchItems.sourceId, researchItems.externalId],
        set: {
          runId: run.id, title: entry.title, url: entry.url, canonicalUrl: entry.canonicalUrl,
          description: entry.description, contentHash: entry.contentHash,
          extractionStatus: entry.extractionStatus, extractionError: entry.extractionError,
          summary: entry.summary, author: entry.author, publishedAt: entry.publishedAt, fetchedAt: new Date(),
        },
      });
      saved += 1;
    }
    await getDb().transaction(async (tx) => {
      await tx.update(researchRuns).set({ status: "succeeded", itemsFound: saved, finishedAt: new Date() }).where(eq(researchRuns.id, run.id));
      await tx.update(researchSources).set({ lastCheckedAt: new Date(), updatedAt: new Date() }).where(eq(researchSources.id, source.id));
      await tx.insert(activityEvents).values({
        workspaceId: workspace.id, actorUserId: session.user.id, eventType: source.sourceType === "rss" ? "research.rss_ingested" : "research.website_ingested",
        entityType: "research_run", entityId: String(run.id), summary: source.sourceType === "rss" ? "RSS feed ingested" : "Website article ingested",
        metadata: { sourceId: source.id, sourceLabel: source.label, itemsFound: saved },
      });
    });
    return NextResponse.json({ runId: run.id, itemsFound: saved, sourceType: source.sourceType });
  } catch (error) {
    const errorCode = error instanceof Error && /^[a-z_]+$/.test(error.message) ? error.message : source.sourceType === "rss" ? "feed_ingestion_failed" : "website_extraction_failed";
    await getDb().update(researchRuns).set({ status: "failed", errorCode, finishedAt: new Date() }).where(eq(researchRuns.id, run.id));
    return NextResponse.json({ error: source.sourceType === "rss" ? "RSS ingestion failed." : "Website article extraction failed.", code: errorCode, runId: run.id }, { status: 422 });
  }
}
