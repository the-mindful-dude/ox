import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { getAutomationWorkerRetentionPolicy } from "./automation-worker-retention-policy";

export { getAutomationWorkerRetentionPolicy } from "./automation-worker-retention-policy";

/**
 * Deletes a bounded batch of completed invocation metadata. Running rows are
 * never eligible. SKIP LOCKED lets concurrent workers clean up without
 * blocking an invocation finalizer or another cleanup tick.
 */
export async function pruneAutomationWorkerRuns() {
  const policy = getAutomationWorkerRetentionPolicy();
  const result = await getDb().execute(sql`
    WITH expired AS (
      SELECT id
      FROM automation_worker_runs
      WHERE status <> 'running'
        AND started_at < now() - (${policy.retentionDays} * interval '1 day')
      ORDER BY started_at ASC, id ASC
      LIMIT ${policy.batchSize}
      FOR UPDATE SKIP LOCKED
    )
    DELETE FROM automation_worker_runs AS runs
    USING expired
    WHERE runs.id = expired.id
    RETURNING runs.id
  `);
  const rows = (result as unknown as { rows?: unknown[] }).rows ?? [];
  return { deleted: rows.length, retentionDays: policy.retentionDays, batchSize: policy.batchSize };
}
