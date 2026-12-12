import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";

export const DEFAULT_AUTOMATION_WORKER_RETENTION_DAYS = 90;
export const MIN_AUTOMATION_WORKER_RETENTION_DAYS = 30;
export const MAX_AUTOMATION_WORKER_RETENTION_DAYS = 365;
export const AUTOMATION_WORKER_RETENTION_BATCH_SIZE = 500;

export function getAutomationWorkerRetentionPolicy(value = process.env.AUTOMATION_WORKER_RUN_RETENTION_DAYS) {
  const configured = value === undefined || value.trim() === "" ? DEFAULT_AUTOMATION_WORKER_RETENTION_DAYS : Number(value);
  const retentionDays = Number.isSafeInteger(configured)
    && configured >= MIN_AUTOMATION_WORKER_RETENTION_DAYS
    && configured <= MAX_AUTOMATION_WORKER_RETENTION_DAYS
    ? configured
    : DEFAULT_AUTOMATION_WORKER_RETENTION_DAYS;

  return {
    retentionDays,
    batchSize: AUTOMATION_WORKER_RETENTION_BATCH_SIZE,
  } as const;
}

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
