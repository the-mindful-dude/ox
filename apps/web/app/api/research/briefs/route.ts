import { and, desc, eq, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import {
  activityEvents, researchBriefItems, researchBriefs, researchItems, researchSources,
} from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { isSameOriginRequest } from "@/lib/http-security";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const writableRoles = new Set(["owner", "admin", "editor"]);

function parseEvidenceIds(value: unknown): number[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 30) return null;
  const ids: number[] = [];
  for (const item of value) {
    const id = typeof item === "number" ? item : Number(item);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    ids.push(id);
  }
  return [...new Set(ids)];
}

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const briefs = await getDb().select({
    id: researchBriefs.id, title: researchBriefs.title,
    researchQuestion: researchBriefs.researchQuestion, summary: researchBriefs.summary,
    status: researchBriefs.status, createdAt: researchBriefs.createdAt,
    updatedAt: researchBriefs.updatedAt,
  }).from(researchBriefs)
    .where(eq(researchBriefs.workspaceId, workspace.id))
    .orderBy(desc(researchBriefs.updatedAt)).limit(100);

  if (briefs.length === 0) return NextResponse.json({ briefs: [] });
  const briefIds = briefs.map((brief) => brief.id);
  const evidence = await getDb().select({
    briefId: researchBriefItems.briefId, id: researchItems.id,
    title: researchItems.title, url: researchItems.url, summary: researchItems.summary,
    author: researchItems.author, publishedAt: researchItems.publishedAt,
    sourceId: researchSources.id, sourceLabel: researchSources.label,
    note: researchBriefItems.note, addedAt: researchBriefItems.createdAt,
  }).from(researchBriefItems)
    .innerJoin(researchItems, and(
      eq(researchBriefItems.workspaceId, researchItems.workspaceId),
      eq(researchBriefItems.researchItemId, researchItems.id),
    ))
    .innerJoin(researchSources, and(
      eq(researchItems.workspaceId, researchSources.workspaceId),
      eq(researchItems.sourceId, researchSources.id),
    ))
    .where(and(
      eq(researchBriefItems.workspaceId, workspace.id),
      inArray(researchBriefItems.briefId, briefIds),
    ))
    .orderBy(desc(researchBriefItems.createdAt));

  const evidenceByBrief = new Map<number, typeof evidence>();
  for (const item of evidence) {
    const current = evidenceByBrief.get(item.briefId) ?? [];
    current.push(item);
    evidenceByBrief.set(item.briefId, current);
  }
  return NextResponse.json({
    briefs: briefs.map((brief) => ({ ...brief, evidence: evidenceByBrief.get(brief.id) ?? [] })),
  });
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let payload: unknown;
  try { payload = await request.json(); } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  if (!payload || typeof payload !== "object") return NextResponse.json({ error: "A research brief object is required." }, { status: 400 });
  const input = payload as Record<string, unknown>;
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const researchQuestion = typeof input.researchQuestion === "string" ? input.researchQuestion.trim() : "";
  const summary = typeof input.summary === "string" ? input.summary.trim() : "";
  const evidenceIds = parseEvidenceIds(input.evidenceItemIds);

  if (title.length < 2 || title.length > 160) return NextResponse.json({ error: "Brief title must be between 2 and 160 characters." }, { status: 400 });
  if (researchQuestion.length < 5 || researchQuestion.length > 2000) return NextResponse.json({ error: "Research question must be between 5 and 2,000 characters." }, { status: 400 });
  if (summary.length > 12000) return NextResponse.json({ error: "Brief summary cannot exceed 12,000 characters." }, { status: 400 });
  if (!evidenceIds) return NextResponse.json({ error: "Evidence must contain at most 30 valid item IDs." }, { status: 400 });

  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!writableRoles.has(workspace.role)) return NextResponse.json({ error: "Your workspace role cannot create research briefs." }, { status: 403 });

  const brief = await getDb().transaction(async (tx) => {
    let validEvidence: { id: number }[] = [];
    if (evidenceIds.length) {
      validEvidence = await tx.select({ id: researchItems.id }).from(researchItems)
        .where(and(inArray(researchItems.id, evidenceIds), eq(researchItems.workspaceId, workspace.id)));
      if (validEvidence.length !== evidenceIds.length) return null;
    }
    const [created] = await tx.insert(researchBriefs).values({
      workspaceId: workspace.id, title, researchQuestion, summary,
      createdBy: session.user.id, updatedBy: session.user.id,
    }).returning({
      id: researchBriefs.id, title: researchBriefs.title,
      researchQuestion: researchBriefs.researchQuestion, summary: researchBriefs.summary,
      status: researchBriefs.status, createdAt: researchBriefs.createdAt,
      updatedAt: researchBriefs.updatedAt,
    });
    if (!created) throw new Error("Research brief insert did not return a row.");
    if (evidenceIds.length) {
      await tx.insert(researchBriefItems).values(evidenceIds.map((researchItemId) => ({
        workspaceId: workspace.id, briefId: created.id, researchItemId, addedBy: session.user.id,
      })));
    }
    await tx.insert(activityEvents).values({
      workspaceId: workspace.id, actorUserId: session.user.id,
      eventType: "research.brief_created", entityType: "research_brief",
      entityId: String(created.id), summary: "Research brief created",
      metadata: { evidenceCount: evidenceIds.length },
    });
    return created;
  });

  if (!brief) return NextResponse.json({ error: "One or more evidence items do not belong to this workspace." }, { status: 400 });
  return NextResponse.json({ brief: { ...brief, evidenceItemIds: evidenceIds } }, { status: 201 });
}
