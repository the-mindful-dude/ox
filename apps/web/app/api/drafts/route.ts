import { desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { activityEvents, contentDrafts, contentRevisions } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { isSameOriginRequest } from "@/lib/http-security";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const platforms = new Set(["x", "linkedin", "facebook_page", "daily_dev"]);

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const rows = await getDb().select({
    id: contentDrafts.id, platform: contentDrafts.platform, body: contentDrafts.body,
    status: contentDrafts.status, revision: contentDrafts.revision, updatedAt: contentDrafts.updatedAt,
  }).from(contentDrafts).where(eq(contentDrafts.workspaceId, workspace.id)).orderBy(desc(contentDrafts.updatedAt));
  return NextResponse.json({ drafts: rows });
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let payload: unknown;
  try { payload = await request.json(); } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  if (!payload || typeof payload !== "object") return NextResponse.json({ error: "A draft object is required." }, { status: 400 });
  const input = payload as { body?: unknown; platform?: unknown };
  const body = typeof input.body === "string" ? input.body.trim() : "";
  const platform = typeof input.platform === "string" ? input.platform : "";
  if (!body || body.length > 20000) return NextResponse.json({ error: "Draft content must be between 1 and 20,000 characters." }, { status: 400 });
  if (!platforms.has(platform)) return NextResponse.json({ error: "Unsupported publishing platform." }, { status: 400 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin", "editor"].includes(workspace.role)) return NextResponse.json({ error: "Your workspace role cannot create drafts." }, { status: 403 });
  const created = await getDb().transaction(async (tx) => {
    const [draft] = await tx.insert(contentDrafts).values({
      workspaceId: workspace.id, platform, body, status: "needs_review", createdBy: session.user.id,
    }).returning({
      id: contentDrafts.id, platform: contentDrafts.platform, body: contentDrafts.body,
      status: contentDrafts.status, revision: contentDrafts.revision, updatedAt: contentDrafts.updatedAt,
    });
    if (!draft) throw new Error("Draft insert did not return a row.");
    await tx.insert(contentRevisions).values({
      workspaceId: workspace.id, draftId: draft.id, revision: draft.revision,
      platform: draft.platform, body: draft.body, changeSummary: "Initial draft", createdBy: session.user.id,
    });
    await tx.insert(activityEvents).values({
      workspaceId: workspace.id, actorUserId: session.user.id, eventType: "content.created",
      entityType: "content_draft", entityId: String(draft.id), summary: "Draft created",
      metadata: { platform: draft.platform, revision: draft.revision },
    });
    return draft;
  });
  return NextResponse.json({ draft: created }, { status: 201 });
}
