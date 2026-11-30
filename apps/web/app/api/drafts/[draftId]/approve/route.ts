import { sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getCurrentSession } from "@/lib/session";
import { isSameOriginRequest } from "@/lib/http-security";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ draftId: string }> }) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { draftId: rawId } = await context.params;
  const draftId = Number(rawId);
  if (!Number.isSafeInteger(draftId) || draftId <= 0) return NextResponse.json({ error: "Invalid draft ID." }, { status: 400 });

  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin", "reviewer"].includes(workspace.role)) {
    return NextResponse.json({ error: "Your workspace role cannot approve content." }, { status: 403 });
  }

  const result = await getDb().execute(sql`
    WITH updated AS (
      UPDATE content_drafts
      SET status = 'approved', approved_revision = revision, updated_at = now()
      WHERE id = ${draftId} AND workspace_id = ${workspace.id}
        AND status IN ('needs_review', 'revision_requested', 'draft')
      RETURNING id, workspace_id, revision
    ),
    inserted_approval AS (
      INSERT INTO content_approvals (workspace_id, draft_id, revision, reviewer_id, decision)
      SELECT workspace_id, id, revision, ${session.user.id}, 'approved' FROM updated
      RETURNING id
    ),
    inserted_event AS (
      INSERT INTO activity_events (workspace_id, actor_user_id, event_type, entity_type, entity_id, summary, metadata)
      SELECT workspace_id, ${session.user.id}, 'content.approved', 'content_draft', id::text,
        'Draft approved', jsonb_build_object('revision', revision)
      FROM updated RETURNING id
    )
    SELECT updated.id, updated.revision FROM updated INNER JOIN inserted_approval ON true
  `);

  if (!result.rows[0]) return NextResponse.json({ error: "Draft not found or is not awaiting approval." }, { status: 409 });
  return NextResponse.json({ approved: true, draftId, revision: result.rows[0].revision });
}
