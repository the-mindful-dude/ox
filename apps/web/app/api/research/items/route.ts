import { and, desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { researchItems, researchRuns, researchSources } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const [items, runs] = await Promise.all([
    getDb().select({
      id: researchItems.id, sourceId: researchItems.sourceId, sourceLabel: researchSources.label,
      title: researchItems.title, url: researchItems.url, canonicalUrl: researchItems.canonicalUrl,
      summary: researchItems.summary, description: researchItems.description, contentHash: researchItems.contentHash,
      extractionStatus: researchItems.extractionStatus, extractionError: researchItems.extractionError,
      author: researchItems.author, publishedAt: researchItems.publishedAt, fetchedAt: researchItems.fetchedAt,
    }).from(researchItems)
      .innerJoin(researchSources, and(
        eq(researchItems.workspaceId, researchSources.workspaceId),
        eq(researchItems.sourceId, researchSources.id),
      ))
      .where(eq(researchItems.workspaceId, workspace.id))
      .orderBy(desc(researchItems.publishedAt), desc(researchItems.fetchedAt)).limit(100),
    getDb().select({
      id: researchRuns.id, sourceId: researchRuns.sourceId, status: researchRuns.status,
      itemsFound: researchRuns.itemsFound, errorCode: researchRuns.errorCode,
      startedAt: researchRuns.startedAt, finishedAt: researchRuns.finishedAt,
      sourceLabel: researchSources.label,
    }).from(researchRuns)
      .innerJoin(researchSources, and(
        eq(researchRuns.workspaceId, researchSources.workspaceId),
        eq(researchRuns.sourceId, researchSources.id),
      ))
      .where(eq(researchRuns.workspaceId, workspace.id))
      .orderBy(desc(researchRuns.startedAt)).limit(20),
  ]);
  return NextResponse.json({ items, runs });
}
