import { and, eq, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { activityEvents, researchBriefItems, researchBriefs, researchItems } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { isSameOriginRequest } from "@/lib/http-security";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function parseEvidenceIds(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length > 30) return null;
  const ids: number[] = [];
  for (const item of value) {
    const id = typeof item === "number" ? item : Number(item);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    ids.push(id);
  }
  return [...new Set(ids)];
}

export async function PATCH(request: Request, context: { params: Promise<{ briefId: string }> }) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { briefId: rawId } = await context.params;
  const briefId = Number(rawId);
  if (!Number.isSafeInteger(briefId) || briefId <= 0) return NextResponse.json({ error: "Invalid brief ID." }, { status: 400 });

  let payload: unknown;
  try { payload = await request.json(); } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  if (!payload || typeof payload !== "object") return NextResponse.json({ error: "A brief update is required." }, { status: 400 });
  const input = payload as Record<string, unknown>;
  const title = input.title === undefined ? undefined : typeof input.title === "string" ? input.title.trim() : null;
  const researchQuestion = input.researchQuestion === undefined ? undefined : typeof input.researchQuestion === "string" ? input.researchQuestion.trim() : null;
  const summary = input.summary === undefined ? undefined : typeof input.summary === "string" ? input.summary.trim() : null;
  const status = input.status === undefined ? undefined : input.status;
  const evidenceIds = input.evidenceItemIds === undefined ? undefined : parseEvidenceIds(input.evidenceItemIds);

  if (title === null || (title !== undefined && (title.length < 2 || title.length > 160))) return NextResponse.json({ error: "Brief title must be between 2 and 160 characters." }, { status: 400 });
  if (researchQuestion === null || (researchQuestion !== undefined && (researchQuestion.length < 5 || researchQuestion.length > 2000))) return NextResponse.json({ error: "Research question must be between 5 and 2,000 characters." }, { status: 400 });
  if (summary === null || (summary !== undefined && summary.length > 12000)) return NextResponse.json({ error: "Brief summary cannot exceed 12,000 characters." }, { status: 400 });
  if (status !== undefined && !["draft", "ready", "archived"].includes(String(status))) return NextResponse.json({ error: "Invalid brief status." }, { status: 400 });
  if (evidenceIds === null) return NextResponse.json({ error: "Evidence must contain at most 30 valid item IDs." }, { status: 400 });
  if (status === "ready" && summary !== undefined && !summary) return NextResponse.json({ error: "A ready brief requires a non-empty summary." }, { status: 400 });

  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin", "editor"].includes(workspace.role)) return NextResponse.json({ error: "Your workspace role cannot edit research briefs." }, { status: 403 });

  const result = await getDb().transaction(async (tx) => {
    const [current] = await tx.select({
      id: researchBriefs.id, summary: researchBriefs.summary,
    }).from(researchBriefs).where(and(
      eq(researchBriefs.id, briefId),
      eq(researchBriefs.workspaceId, workspace.id),
    )).for("update").limit(1);
    if (!current) return { kind: "not-found" as const };

    if (evidenceIds !== undefined && evidenceIds.length) {
      const valid = await tx.select({ id: researchItems.id }).from(researchItems).where(and(
        inArray(researchItems.id, evidenceIds),
        eq(researchItems.workspaceId, workspace.id),
      ));
      if (valid.length !== evidenceIds.length) return { kind: "invalid-evidence" as const };
    }

    const nextSummary = summary ?? current.summary;
    const nextStatus = status === undefined ? undefined : status as "draft" | "ready" | "archived";
    if (nextStatus === "ready" && !nextSummary) return { kind: "summary-required" as const };

    const [updated] = await tx.update(researchBriefs).set({
      ...(title !== undefined ? { title } : {}),
      ...(researchQuestion !== undefined ? { researchQuestion } : {}),
      ...(summary !== undefined ? { summary } : {}),
      ...(nextStatus !== undefined ? { status: nextStatus } : {}),
      updatedBy: session.user.id,
      updatedAt: new Date(),
    }).where(and(eq(researchBriefs.id, briefId), eq(researchBriefs.workspaceId, workspace.id)))
      .returning({
        id: researchBriefs.id, title: researchBriefs.title,
        researchQuestion: researchBriefs.researchQuestion, summary: researchBriefs.summary,
        status: researchBriefs.status, updatedAt: researchBriefs.updatedAt,
      });

    if (evidenceIds !== undefined) {
      await tx.delete(researchBriefItems).where(and(
        eq(researchBriefItems.briefId, briefId),
        eq(researchBriefItems.workspaceId, workspace.id),
      ));
      if (evidenceIds.length) {
        await tx.insert(researchBriefItems).values(evidenceIds.map((researchItemId) => ({
          workspaceId: workspace.id, briefId, researchItemId, addedBy: session.user.id,
        })));
      }
    }

    await tx.insert(activityEvents).values({
      workspaceId: workspace.id, actorUserId: session.user.id,
      eventType: "research.brief_updated", entityType: "research_brief",
      entityId: String(briefId), summary: "Research brief updated",
      metadata: { evidenceReplaced: evidenceIds !== undefined, evidenceCount: evidenceIds?.length },
    });
    return { kind: "updated" as const, brief: updated };
  });

  if (result.kind === "not-found") return NextResponse.json({ error: "Research brief not found." }, { status: 404 });
  if (result.kind === "invalid-evidence") return NextResponse.json({ error: "One or more evidence items do not belong to this workspace." }, { status: 400 });
  if (result.kind === "summary-required") return NextResponse.json({ error: "A ready brief requires a non-empty summary." }, { status: 400 });
  return NextResponse.json({ brief: result.brief });
}
