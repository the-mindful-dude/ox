import { and, desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { researchBriefItems, researchBriefs, researchItems, researchSources } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { analyzeEvidence } from "@/lib/research/evidence-analysis";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ briefId: string }> }) {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { briefId: rawId } = await context.params;
  const briefId = Number(rawId);
  if (!Number.isSafeInteger(briefId) || briefId <= 0) {
    return NextResponse.json({ error: "Invalid brief ID." }, { status: 400 });
  }

  const workspace = await ensurePersonalWorkspace(session.user.id);
  const [brief] = await getDb().select({
    id: researchBriefs.id,
    researchQuestion: researchBriefs.researchQuestion,
    title: researchBriefs.title,
  }).from(researchBriefs).where(and(
    eq(researchBriefs.id, briefId),
    eq(researchBriefs.workspaceId, workspace.id),
  )).limit(1);

  if (!brief) return NextResponse.json({ error: "Research brief not found." }, { status: 404 });

  const evidence = await getDb().select({
    id: researchItems.id,
    title: researchItems.title,
    summary: researchItems.summary,
    url: researchItems.url,
    sourceLabel: researchSources.label,
    publishedAt: researchItems.publishedAt,
  }).from(researchBriefItems)
    .innerJoin(researchItems, eq(researchBriefItems.researchItemId, researchItems.id))
    .innerJoin(researchSources, eq(researchItems.sourceId, researchSources.id))
    .where(and(
      eq(researchBriefItems.briefId, briefId),
      eq(researchBriefItems.workspaceId, workspace.id),
      eq(researchItems.workspaceId, workspace.id),
    ))
    .orderBy(desc(researchItems.publishedAt), desc(researchItems.fetchedAt));

  const analyzed = analyzeEvidence(brief.researchQuestion, evidence);
  return NextResponse.json({
    brief: { id: brief.id, title: brief.title, researchQuestion: brief.researchQuestion },
    analysis: {
      method: "lexical-v1",
      methodDescription: "Transparent term overlap baseline. Title matches count twice as much as feed-excerpt matches.",
      scoreMeaning: "A relative lexical relevance heuristic, not a probability, quality score, or factual assessment.",
      sourceTextLimit: "Only RSS/Atom feed excerpts retained at ingestion are analyzed; original article pages are not fetched.",
      assessmentMeaning: "Support/contradiction assessment is unassessed and requires human review or a configured language model.",
    },
    evidence: analyzed,
  });
}
