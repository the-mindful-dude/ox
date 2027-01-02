import { sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getCurrentSession } from "@/lib/session";
import { isSameOriginRequest } from "@/lib/http-security";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import {
  findPublishingReconciliationByKey,
  hashPublishingReconciliationRequest,
  lockCurrentUncertainPublishingAttempt,
} from "@/lib/content/publishing-reconciliation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isCanonicalProviderUrl(provider: string, value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return false;
    if (provider === "x") return url.hostname === "x.com" && /\/status\/\d+$/.test(url.pathname);
    if (provider === "linkedin") return url.hostname === "www.linkedin.com" && url.pathname.startsWith("/feed/update/");
    return false;
  } catch {
    return false;
  }
}

export async function POST(request: Request, context: { params: Promise<{ jobId: string }> }) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { jobId: rawId } = await context.params;
  const jobId = Number(rawId);
  if (!Number.isSafeInteger(jobId) || jobId <= 0) return NextResponse.json({ error: "Invalid publishing job ID." }, { status: 400 });

  let payload: unknown;
  try { payload = await request.json(); } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  if (!payload || typeof payload !== "object") return NextResponse.json({ error: "A reconciliation decision is required." }, { status: 400 });
  const input = payload as { decision?: unknown; comment?: unknown; providerPostId?: unknown; canonicalUrl?: unknown };
  if (input.decision !== "published" && input.decision !== "not_published") {
    return NextResponse.json({ error: "Decision must be published or not_published." }, { status: 400 });
  }
  const decision: "published" | "not_published" = input.decision === "published" ? "published" : "not_published";
  const comment = typeof input.comment === "string" ? input.comment.trim() : "";
  if (comment.length < 10 || comment.length > 500) return NextResponse.json({ error: "A reconciliation note between 10 and 500 characters is required." }, { status: 400 });
  const idempotencyKey = request.headers.get("Idempotency-Key")?.trim() ?? "";
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
    return NextResponse.json({ error: "A valid Idempotency-Key header between 8 and 128 characters is required." }, { status: 400 });
  }

  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin"].includes(workspace.role)) {
    return NextResponse.json({ error: "Only workspace owners and admins can reconcile uncertain publishing jobs." }, { status: 403 });
  }

  const result = await getDb().transaction(async (tx) => {
    const selected = await tx.execute(sql`
      SELECT j.id,j.status,j.draft_id,j.target_account_id,j.approval_id,j.attempt_count,j.total_attempt_count,j.max_attempts,
        d.status AS draft_status,d.revision,d.approved_revision,d.platform,
        a.status AS account_status,a.capabilities,
        ca.revision AS approval_revision,ca.decision AS approval_decision
      FROM publishing_jobs j
      INNER JOIN content_drafts d ON d.id=j.draft_id AND d.workspace_id=j.workspace_id
      INNER JOIN social_accounts a ON a.id=j.target_account_id AND a.workspace_id=j.workspace_id
      INNER JOIN content_approvals ca ON ca.id=j.approval_id AND ca.workspace_id=j.workspace_id AND ca.draft_id=j.draft_id
      WHERE j.id=${jobId} AND j.workspace_id=${workspace.id}
      FOR UPDATE OF j,d,a
    `);
    const job = selected.rows[0] as {
      id: number; status: string; draft_id: number; target_account_id: number; approval_id: number;
      attempt_count: number; total_attempt_count: number; max_attempts: number; draft_status: string; revision: number;
      approved_revision: number | null; platform: string; account_status: string;
      capabilities: Record<string, unknown>; approval_revision: number; approval_decision: string;
    } | undefined;
    if (!job) return { status: 404 as const, body: { error: "Publishing job not found." } };

    const providerPostId = input.decision === "published" && typeof input.providerPostId === "string"
      ? input.providerPostId.trim()
      : null;
    const canonicalUrl = input.decision === "published" && typeof input.canonicalUrl === "string"
      ? input.canonicalUrl.trim()
      : null;
    if (input.decision === "published" && (
      !providerPostId || providerPostId.length > 512 || !canonicalUrl || !isCanonicalProviderUrl(job.platform, canonicalUrl)
    )) {
      return { status: 400 as const, body: { error: "A provider post ID and a canonical HTTPS URL for the correct platform are required." } };
    }

    const requestHash = hashPublishingReconciliationRequest({
      decision,
      comment,
      providerPostId,
      canonicalUrl,
    });
    const priorReconciliation = await findPublishingReconciliationByKey(tx, workspace.id, jobId, idempotencyKey);
    if (priorReconciliation) {
      const expectedEventType = input.decision === "published"
        ? "publishing.reconciled_published"
        : "publishing.reconciled_not_published";
      if (
        priorReconciliation.eventType === expectedEventType
        && priorReconciliation.actorUserId === session.user.id
        && priorReconciliation.requestHash === requestHash
      ) {
        return { status: 200 as const, body: { reconciled: true, decision: input.decision, jobId, replayed: true } };
      }
      return { status: 409 as const, body: { error: "This Idempotency-Key was already used for a different reconciliation request." } };
    }

    if (job.status !== "uncertain") return { status: 409 as const, body: { error: "Only uncertain publishing jobs can be reconciled." } };
    const currentApproval = job.revision === job.approved_revision
      && job.revision === job.approval_revision
      && job.approval_decision === "approved";
    if (!currentApproval) return { status: 409 as const, body: { error: "The job no longer has a current approved revision. Do not replay it." } };
    const hasCurrentAttempt = await lockCurrentUncertainPublishingAttempt(
      tx,
      workspace.id,
      jobId,
      Number(job.total_attempt_count),
    );
    if (!hasCurrentAttempt) {
      return { status: 409 as const, body: { error: "The current uncertain publishing attempt is missing or already settled. No reconciliation changes were made." } };
    }

    if (input.decision === "published") {
      const confirmedProviderPostId = providerPostId!;
      const confirmedCanonicalUrl = canonicalUrl!;
      const now = new Date();
      const insertedPost = await tx.execute(sql`
        INSERT INTO published_posts (
          workspace_id,draft_id,social_account_id,provider_post_id,canonical_url,published_at,provider_metadata
        ) VALUES (
          ${workspace.id},${job.draft_id},${job.target_account_id},${confirmedProviderPostId},${confirmedCanonicalUrl},${now},
          ${JSON.stringify({ reconciled: true, actorUserId: session.user.id })}::jsonb
        ) ON CONFLICT (social_account_id,provider_post_id) DO NOTHING
        RETURNING id
      `);
      if (!insertedPost.rows.length) {
        const existing = await tx.execute(sql`
          SELECT workspace_id,draft_id FROM published_posts
          WHERE social_account_id=${job.target_account_id} AND provider_post_id=${confirmedProviderPostId}
          FOR UPDATE
        `);
        const prior = existing.rows[0] as { workspace_id: number; draft_id: number } | undefined;
        if (!prior || Number(prior.workspace_id) !== workspace.id || Number(prior.draft_id) !== job.draft_id) {
          return { status: 409 as const, body: { error: "That provider post ID is already associated with another OX draft." } };
        }
      }
      const settledAttempt = await tx.execute(sql`
        UPDATE publishing_job_attempts SET state='reconciled_published',
          provider_post_id=${confirmedProviderPostId},canonical_url=${confirmedCanonicalUrl},actor_user_id=${session.user.id},finished_at=${now}
        WHERE workspace_id=${workspace.id} AND publishing_job_id=${jobId}
          AND attempt_number=${job.total_attempt_count} AND state='uncertain'
        RETURNING id
      `);
      if (settledAttempt.rows.length !== 1) throw new Error("Locked publishing attempt could not be settled.");
      const settledJob = await tx.execute(sql`
        UPDATE publishing_jobs SET status='succeeded',provider_result=${JSON.stringify({ providerPostId: confirmedProviderPostId, canonicalUrl: confirmedCanonicalUrl, reconciled: true })}::jsonb,
          error_code=NULL,finished_at=${now},lease_token=NULL,lease_expires_at=NULL
        WHERE id=${jobId} AND workspace_id=${workspace.id} AND status='uncertain'
        RETURNING id
      `);
      if (settledJob.rows.length !== 1) throw new Error("Locked publishing job could not be settled.");
      const settledDraft = await tx.execute(sql`
        UPDATE content_drafts SET status='published',published_at=${now},updated_at=${now}
        WHERE id=${job.draft_id} AND workspace_id=${workspace.id} AND revision=${job.revision}
        RETURNING id
      `);
      if (settledDraft.rows.length !== 1) throw new Error("Locked publishing draft could not be marked published.");
      await tx.execute(sql`
        INSERT INTO activity_events(workspace_id,actor_user_id,event_type,entity_type,entity_id,summary,metadata)
        VALUES(${workspace.id},${session.user.id},'publishing.reconciled_published','publishing_job',${String(jobId)},
          'Uncertain provider outcome reconciled as published',
          ${JSON.stringify({ provider: job.platform, attemptNumber: job.total_attempt_count, lifetimeAttempts: job.total_attempt_count, providerPostId: confirmedProviderPostId, canonicalUrl: confirmedCanonicalUrl, comment, idempotencyKey, requestHash })}::jsonb)
      `);
      return { status: 200 as const, body: { reconciled: true, decision: "published", jobId } };
    }

    if (job.account_status !== "connected" || job.capabilities.publish !== true) {
      return { status: 409 as const, body: { error: "The connected account no longer has publishing capability. Reconnect it before retrying." } };
    }
    const now = new Date();
    const settledAttempt = await tx.execute(sql`
      UPDATE publishing_job_attempts SET state='reconciled_not_published',
        actor_user_id=${session.user.id},finished_at=${now}
      WHERE workspace_id=${workspace.id} AND publishing_job_id=${jobId}
        AND attempt_number=${job.total_attempt_count} AND state='uncertain'
      RETURNING id
    `);
    if (settledAttempt.rows.length !== 1) throw new Error("Locked publishing attempt could not be settled.");
    const settledJob = await tx.execute(sql`
      UPDATE publishing_jobs SET status='queued',available_at=${now},attempt_count=0,
        error_code=NULL,finished_at=NULL,lease_token=NULL,lease_expires_at=NULL
      WHERE id=${jobId} AND workspace_id=${workspace.id} AND status='uncertain'
      RETURNING id
    `);
    if (settledJob.rows.length !== 1) throw new Error("Locked publishing job could not be requeued.");
    const settledDraft = await tx.execute(sql`
      UPDATE content_drafts SET status='scheduled',updated_at=${now}
      WHERE id=${job.draft_id} AND workspace_id=${workspace.id} AND revision=${job.revision}
      RETURNING id
    `);
    if (settledDraft.rows.length !== 1) throw new Error("Locked publishing draft could not be returned to scheduled state.");
    await tx.execute(sql`
      INSERT INTO activity_events(workspace_id,actor_user_id,event_type,entity_type,entity_id,summary,metadata)
      VALUES(${workspace.id},${session.user.id},'publishing.reconciled_not_published','publishing_job',${String(jobId)},
        'Uncertain provider outcome confirmed not published; job requeued',
        ${JSON.stringify({ provider: job.platform, attemptNumber: job.total_attempt_count, comment, cycleAttemptsReset: true, lifetimeAttempts: job.total_attempt_count, idempotencyKey, requestHash })}::jsonb)
    `);
    return { status: 200 as const, body: { reconciled: true, decision: "not_published", jobId } };
  });

  return NextResponse.json(result.body, { status: result.status });
}
