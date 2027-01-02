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
