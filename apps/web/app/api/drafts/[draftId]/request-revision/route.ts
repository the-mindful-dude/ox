import { sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getCurrentSession } from "@/lib/session";
import { isSameOriginRequest } from "@/lib/http-security";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { recordTrustedInternalEvent } from "@/lib/agent/trusted-internal-events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ draftId: string }> }) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { draftId: rawId } = await context.params;
  const draftId = Number(rawId);
  if (!Number.isSafeInteger(draftId) || draftId <= 0) return NextResponse.json({ error: "Invalid draft ID." }, { status: 400 });

  let comment: string | null = null;
  try {
    const payload: unknown = await request.json();
    if (payload && typeof payload === "object" && "comment" in payload) {
      const value = (payload as { comment?: unknown }).comment;
      if (typeof value === "string") comment = value.trim().slice(0, 500) || null;
    }
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  if (!comment) return NextResponse.json({ error: "A revision request comment is required." }, { status: 400 });

  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin", "reviewer"].includes(workspace.role)) {
    return NextResponse.json({ error: "Your workspace role cannot request revisions." }, { status: 403 });
  }

  const result = await getDb().transaction(async (tx) => {
    const result = await tx.execute(sql`
    WITH updated AS (
      UPDATE content_drafts
      SET status = 'revision_requested', approved_revision = NULL, scheduled_at = NULL, updated_at = now()
      WHERE id = ${draftId} AND workspace_id = ${workspace.id}
        AND status IN ('needs_review', 'draft', 'revision_requested')
      RETURNING id, workspace_id, revision
    ),
    inserted_decision AS (
      INSERT INTO content_approvals (workspace_id, draft_id, revision, reviewer_id, decision, comment)
      SELECT workspace_id, id, revision, ${session.user.id}, 'revision_requested', ${comment}
      FROM updated RETURNING id
    ),
    inserted_event AS (
      INSERT INTO activity_events (workspace_id, actor_user_id, event_type, entity_type, entity_id, summary, metadata)
      SELECT workspace_id, ${session.user.id}, 'content.revision_requested', 'content_draft', id::text,
        'Revision requested', jsonb_build_object('revision', revision, 'comment', ${comment})
      FROM updated RETURNING id
    )
    SELECT updated.id, updated.revision FROM updated INNER JOIN inserted_decision ON true
    `);
    const row = result.rows[0] as { id: number; revision: number } | undefined;
    if (row) {
      await recordTrustedInternalEvent(tx, {
        workspaceId: workspace.id,
        producer: "content.lifecycle",
        eventType: "content.revision_requested",
        sourceId: String(row.id),
        deduplicationKey: `content.revision_requested:${row.id}:${row.revision}`,
        payload: { draftId: row.id, revision: row.revision, decision: "revision_requested", comment },
      });
    }
    return result;
  });

  if (!result.rows[0]) return NextResponse.json({ error: "Draft not found or is not eligible for a revision request." }, { status: 409 });
  return NextResponse.json({ revisionRequested: true, draftId, revision: result.rows[0].revision });
}
