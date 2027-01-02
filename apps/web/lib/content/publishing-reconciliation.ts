import { createHash } from "node:crypto";
import type { SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";

type ReconciliationTransaction = {
  execute: (query: SQL) => Promise<{ rows: unknown[] }>;
};

/**
 * Locks the exact uncertain ledger entry that authorizes a job reconciliation.
 * A job-level uncertain status is insufficient if its lifetime attempt record
 * is missing, belongs to another workspace, or has already been settled.
 */
export async function lockCurrentUncertainPublishingAttempt(
  tx: ReconciliationTransaction,
  workspaceId: number,
  publishingJobId: number,
  attemptNumber: number,
): Promise<boolean> {
  const result = await tx.execute(sql`
    SELECT id
    FROM publishing_job_attempts
    WHERE workspace_id=${workspaceId}
      AND publishing_job_id=${publishingJobId}
      AND attempt_number=${attemptNumber}
      AND state='uncertain'
    FOR UPDATE
  `);

  return result.rows.length === 1;
}

export type PublishingReconciliationRequest = {
  decision: "published" | "not_published";
  comment: string;
  providerPostId: string | null;
  canonicalUrl: string | null;
};

export function hashPublishingReconciliationRequest(
  request: PublishingReconciliationRequest,
): string {
  return createHash("sha256").update(JSON.stringify([
    request.decision,
    request.comment,
    request.providerPostId,
    request.canonicalUrl,
  ])).digest("hex");
}

export async function findPublishingReconciliationByKey(
  tx: ReconciliationTransaction,
  workspaceId: number,
  publishingJobId: number,
  idempotencyKey: string,
): Promise<{ eventType: string; actorUserId: string | null; requestHash: string | null } | null> {
  const result = await tx.execute(sql`
    SELECT event_type, actor_user_id, metadata->>'requestHash' AS request_hash
    FROM activity_events
    WHERE workspace_id=${workspaceId}
      AND entity_type='publishing_job'
      AND entity_id=${String(publishingJobId)}
      AND event_type IN ('publishing.reconciled_published', 'publishing.reconciled_not_published')
      AND metadata->>'idempotencyKey'=${idempotencyKey}
    ORDER BY id DESC
    LIMIT 1
  `);
  const row = result.rows[0] as {
    event_type: string;
    actor_user_id: string | null;
    request_hash: string | null;
  } | undefined;

  return row ? {
    eventType: row.event_type,
    actorUserId: row.actor_user_id,
    requestHash: row.request_hash,
  } : null;
}
