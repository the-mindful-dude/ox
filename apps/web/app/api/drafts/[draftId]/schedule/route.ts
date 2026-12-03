import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getCurrentSession } from "@/lib/session";
import { isSameOriginRequest } from "@/lib/http-security";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { parseScheduleDate } from "@/lib/content/content-lifecycle";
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

  let payload: unknown;
  try { payload = await request.json(); } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  if (!payload || typeof payload !== "object") return NextResponse.json({ error: "A schedule request is required." }, { status: 400 });
  const input = payload as { scheduledAt?: unknown; timezone?: unknown; accountId?: unknown };
  const parsed = parseScheduleDate({ scheduledAt: input.scheduledAt, timezone: input.timezone });
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const accountId = Number(input.accountId);
  if (!Number.isSafeInteger(accountId) || accountId <= 0) return NextResponse.json({ error: "A connected social account is required." }, { status: 400 });

  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin", "editor"].includes(workspace.role)) {
    return NextResponse.json({ error: "Your workspace role cannot schedule content." }, { status: 403 });
  }
  if (parsed.timezone !== workspace.timezone) {
    return NextResponse.json({ error: "Scheduling timezone must match the workspace timezone." }, { status: 400 });
  }

  const idempotencyKey = randomUUID();
  const result = await getDb().transaction(async (tx) => {
    const result = await tx.execute(sql`
    WITH eligible_account AS (
      SELECT id, platform
      FROM social_accounts
      WHERE id = ${accountId} AND workspace_id = ${workspace.id}
        AND status = 'connected'
        AND capabilities->'publish' = 'true'::jsonb
      LIMIT 1
    ),
    eligible_draft AS (
      SELECT d.id, d.workspace_id, d.revision, d.platform,
        (SELECT ca.id FROM content_approvals ca
          WHERE ca.workspace_id = d.workspace_id AND ca.draft_id = d.id
            AND ca.revision = d.revision AND ca.decision = 'approved'
          ORDER BY ca.created_at DESC, ca.id DESC LIMIT 1) AS approval_id
      FROM content_drafts d
      INNER JOIN eligible_account a ON a.id = ${accountId} AND a.platform = d.platform
      WHERE d.id = ${draftId} AND d.workspace_id = ${workspace.id}
        AND d.status = 'approved' AND d.approved_revision = d.revision
        AND EXISTS (
          SELECT 1 FROM content_approvals ca
          WHERE ca.workspace_id = d.workspace_id AND ca.draft_id = d.id
            AND ca.revision = d.revision AND ca.decision = 'approved'
        )
      FOR UPDATE
    ),
    updated AS (
      UPDATE content_drafts d
      SET status = 'scheduled', scheduled_at = ${parsed.scheduledAt.toISOString()}::timestamptz,
          target_account_id = ${accountId}, updated_at = now()
      FROM eligible_draft e
      WHERE d.id = e.id AND d.workspace_id = e.workspace_id
      RETURNING d.id, d.revision, d.scheduled_at, d.platform
    ),
    inserted_job AS (
      INSERT INTO publishing_jobs (
        workspace_id, draft_id, approval_id, target_account_id, idempotency_key, status, scheduled_at, available_at
      )
      SELECT ${workspace.id}, updated.id, eligible_draft.approval_id, ${accountId},
        ${idempotencyKey},
        'queued', updated.scheduled_at, updated.scheduled_at
      FROM updated
      INNER JOIN eligible_draft ON eligible_draft.id = updated.id
      RETURNING id, draft_id
    ),
    inserted_event AS (
      INSERT INTO activity_events (workspace_id, actor_user_id, event_type, entity_type, entity_id, summary, metadata)
      SELECT ${workspace.id}, ${session.user.id}, 'content.scheduled', 'content_draft', id::text,
        'Approved content scheduled', jsonb_build_object('revision', revision, 'scheduledAt', scheduled_at, 'timezone', ${parsed.timezone}, 'accountId', ${accountId})
      FROM updated RETURNING id
    )
    SELECT updated.id, updated.revision, updated.scheduled_at, updated.platform, inserted_job.id AS publishing_job_id
    FROM updated INNER JOIN inserted_job ON inserted_job.draft_id = updated.id
  `);
    const row = result.rows[0] as { id: number; revision: number; platform: string } | undefined;
    if (row) {
      await recordTrustedInternalEvent(tx, {
        workspaceId: workspace.id,
        producer: "content.lifecycle",
        eventType: "content.scheduled",
        sourceId: String(row.id),
        deduplicationKey: `content.scheduled:${row.id}:${row.revision}`,
        payload: { draftId: row.id, revision: row.revision, platform: row.platform, scheduledAt: parsed.scheduledAt.toISOString(), timezone: parsed.timezone, accountId },
      });
    }
    return result;
  });

  if (!result.rows[0]) {
    return NextResponse.json({ error: "Scheduling requires an approved current revision and a connected account with publish capability for the same platform." }, { status: 409 });
  }
  return NextResponse.json({
    scheduled: true,
    draft: result.rows[0],
    timezone: parsed.timezone,
    publishingJobId: result.rows[0].publishing_job_id,
    delivery: "queued_waiting_for_provider_worker",
  }, { status: 202 });
}

export async function DELETE(request: Request, context: { params: Promise<{ draftId: string }> }) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { draftId: rawId } = await context.params;
  const draftId = Number(rawId);
  if (!Number.isSafeInteger(draftId) || draftId <= 0) return NextResponse.json({ error: "Invalid draft ID." }, { status: 400 });

  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin", "editor"].includes(workspace.role)) {
    return NextResponse.json({ error: "Your workspace role cannot unschedule content." }, { status: 403 });
  }
  const result = await getDb().transaction(async (tx) => {
    const result = await tx.execute(sql`
    WITH updated AS (
      UPDATE content_drafts
      SET status = 'approved', scheduled_at = NULL, target_account_id = NULL, updated_at = now()
      WHERE id = ${draftId} AND workspace_id = ${workspace.id}
        AND status = 'scheduled' AND approved_revision = revision
      RETURNING id, revision
    ),
    cancelled_jobs AS (
      UPDATE publishing_jobs
      SET status = 'cancelled', finished_at = now(), error_code = 'unscheduled'
      WHERE draft_id IN (SELECT id FROM updated) AND workspace_id = ${workspace.id}
        AND status = 'queued'
      RETURNING id
    ),
    inserted_event AS (
      INSERT INTO activity_events (workspace_id, actor_user_id, event_type, entity_type, entity_id, summary, metadata)
      SELECT ${workspace.id}, ${session.user.id}, 'content.unscheduled', 'content_draft', id::text,
        'Content unscheduled', jsonb_build_object('revision', revision)
      FROM updated RETURNING id
    )
    SELECT id, revision FROM updated
    `);
    const row = result.rows[0] as { id: number; revision: number } | undefined;
    if (row) {
      await recordTrustedInternalEvent(tx, {
        workspaceId: workspace.id,
        producer: "content.lifecycle",
        eventType: "content.unscheduled",
        sourceId: String(row.id),
        deduplicationKey: `content.unscheduled:${row.id}:${row.revision}`,
        payload: { draftId: row.id, revision: row.revision },
      });
    }
    return result;
  });
  if (!result.rows[0]) return NextResponse.json({ error: "Scheduled draft not found or its approved revision is no longer current." }, { status: 409 });
  return NextResponse.json({ unscheduled: true, draftId, revision: result.rows[0].revision });
}
