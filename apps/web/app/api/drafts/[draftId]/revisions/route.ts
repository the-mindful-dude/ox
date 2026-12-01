import { and, asc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { contentRevisions } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ draftId: string }> }) {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { draftId: rawId } = await context.params;
  const draftId = Number(rawId);
  if (!Number.isSafeInteger(draftId) || draftId <= 0) return NextResponse.json({ error: "Invalid draft ID." }, { status: 400 });

  const workspace = await ensurePersonalWorkspace(session.user.id);
  const revisions = await getDb().select({
    id: contentRevisions.id,
    revision: contentRevisions.revision,
    platform: contentRevisions.platform,
    body: contentRevisions.body,
    changeSummary: contentRevisions.changeSummary,
    createdAt: contentRevisions.createdAt,
    createdBy: contentRevisions.createdBy,
  }).from(contentRevisions)
    .where(and(eq(contentRevisions.draftId, draftId), eq(contentRevisions.workspaceId, workspace.id)))
    .orderBy(asc(contentRevisions.revision));

  if (revisions.length === 0) return NextResponse.json({ error: "Draft revisions not found." }, { status: 404 });
  return NextResponse.json({ revisions });
}
