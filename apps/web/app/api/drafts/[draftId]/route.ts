import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { activityEvents, contentDrafts, contentRevisions } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { isSameOriginRequest } from "@/lib/http-security";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { validateDraftContent } from "@/lib/content/platform-constraints";
import { recordTrustedInternalEvent } from "@/lib/agent/trusted-internal-events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(request: Request, context: { params: Promise<{ draftId: string }> }) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { draftId: rawId } = await context.params;
  const draftId = Number(rawId);
  if (!Number.isSafeInteger(draftId) || draftId <= 0) return NextResponse.json({ error: "Invalid draft ID." }, { status: 400 });

  let payload: unknown;
  try { payload = await request.json(); } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  if (!payload || typeof payload !== "object") return NextResponse.json({ error: "A draft update is required." }, { status: 400 });

  const input = payload as { body?: unknown; expectedRevision?: unknown; changeSummary?: unknown };
  const body = typeof input.body === "string" ? input.body.trim() : "";
  const expectedRevision = Number(input.expectedRevision);
  const changeSummary = typeof input.changeSummary === "string" ? input.changeSummary.trim().slice(0, 240) : "Edited draft";
  if (!body) return NextResponse.json({ error: "Draft content cannot be empty." }, { status: 400 });
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) return NextResponse.json({ error: "A valid expected revision is required." }, { status: 400 });

  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin", "editor"].includes(workspace.role)) {
    return NextResponse.json({ error: "Your workspace role cannot edit drafts." }, { status: 403 });
  }

  const result = await getDb().transaction(async (tx) => {
    const [current] = await tx.select({
      id: contentDrafts.id,
      platform: contentDrafts.platform,
      revision: contentDrafts.revision,
      status: contentDrafts.status,
    }).from(contentDrafts)
      .where(and(eq(contentDrafts.id, draftId), eq(contentDrafts.workspaceId, workspace.id)))
      .for("update")
      .limit(1);

    if (!current) return { kind: "not-found" as const };
    if (current.revision !== expectedRevision) return { kind: "conflict" as const, currentRevision: current.revision };
    const validation = validateDraftContent(current.platform, body);
    if (!validation.ok) return { kind: "invalid-content" as const, error: validation.error, count: validation.count, remaining: validation.remaining };

    const [updated] = await tx.update(contentDrafts).set({
      body,
      revision: current.revision + 1,
      status: "needs_review",
      approvedRevision: null,
      updatedAt: new Date(),
    }).where(and(
      eq(contentDrafts.id, draftId),
      eq(contentDrafts.workspaceId, workspace.id),
      eq(contentDrafts.revision, expectedRevision),
    )).returning({
      id: contentDrafts.id,
      platform: contentDrafts.platform,
      body: contentDrafts.body,
      status: contentDrafts.status,
      revision: contentDrafts.revision,
      updatedAt: contentDrafts.updatedAt,
    });

    if (!updated) return { kind: "conflict" as const, currentRevision: current.revision };
    await tx.insert(contentRevisions).values({
      workspaceId: workspace.id,
      draftId,
      revision: updated.revision,
      platform: updated.platform,
      body: updated.body,
      changeSummary,
      createdBy: session.user.id,
    });
    await recordTrustedInternalEvent(tx, {
      workspaceId: workspace.id,
      producer: "content.lifecycle",
      eventType: "content.revised",
      sourceId: String(draftId),
      deduplicationKey: `content.revised:${draftId}:${updated.revision}`,
      payload: { draftId, platform: updated.platform, revision: updated.revision, status: updated.status },
    });
    await tx.insert(activityEvents).values({
      workspaceId: workspace.id,
      actorUserId: session.user.id,
      eventType: "content.revised",
      entityType: "content_draft",
      entityId: String(draftId),
      summary: "Draft revised",
      metadata: { revision: updated.revision, changeSummary },
    });
    return { kind: "updated" as const, draft: updated };
  });

  if (result.kind === "not-found") return NextResponse.json({ error: "Draft not found." }, { status: 404 });
  if (result.kind === "conflict") return NextResponse.json({ error: "Draft changed since it was loaded. Reload before editing.", currentRevision: result.currentRevision }, { status: 409 });
  if (result.kind === "invalid-content") return NextResponse.json({ error: result.error, preflight: { count: result.count, remaining: result.remaining } }, { status: 400 });
  return NextResponse.json({ draft: result.draft });
}
