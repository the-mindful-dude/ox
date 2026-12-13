import { desc, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { automationWorkerRuns } from "@/lib/db/schema";
import { deriveAutomationWorkerHealth } from "./automation-worker-health";

function expectedIntervalSeconds() {
  const configured = Number(process.env.AUTOMATION_WORKER_EXPECTED_INTERVAL_SECONDS ?? 86400);
  return Number.isSafeInteger(configured) && configured >= 60 && configured <= 604800 ? configured : 86400;
}

export async function getAutomationWorkerHealthSnapshot(workspaceId: number) {
  if (!Number.isSafeInteger(workspaceId) || workspaceId <= 0) throw new Error("automation_worker_workspace_id_invalid");
  return getDb().transaction(async (tx) => {
    await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`);
    const [latestRun] = await tx.select({
      id: automationWorkerRuns.id, invokedBy: automationWorkerRuns.invokedBy, status: automationWorkerRuns.status,
      startedAt: automationWorkerRuns.startedAt, completedAt: automationWorkerRuns.completedAt,
      durationMs: automationWorkerRuns.durationMs, stageResults: automationWorkerRuns.stageResults,
      failedStages: automationWorkerRuns.failedStages,
    }).from(automationWorkerRuns).orderBy(desc(automationWorkerRuns.startedAt)).limit(1);
    const [latestCompletedRun] = await tx.select({
      status: automationWorkerRuns.status, startedAt: automationWorkerRuns.startedAt, completedAt: automationWorkerRuns.completedAt,
    }).from(automationWorkerRuns).where(sql`${automationWorkerRuns.status} <> 'running'`)
      .orderBy(desc(automationWorkerRuns.startedAt)).limit(1);
    const [lastSuccessfulRun] = await tx.select({
      startedAt: automationWorkerRuns.startedAt, completedAt: automationWorkerRuns.completedAt, status: automationWorkerRuns.status,
    }).from(automationWorkerRuns).where(eq(automationWorkerRuns.status, "succeeded"))
      .orderBy(desc(automationWorkerRuns.completedAt)).limit(1);
    const staleRunsResult = await tx.execute(sql`
      SELECT count(*)::int AS count FROM automation_worker_runs
      WHERE status = 'running' AND started_at <= now() - interval '3 minutes'
    `) as unknown as { rows: Array<{ count: number }> };
    const dispatchResult = await tx.execute(sql`
      SELECT
        count(*) FILTER (WHERE status = 'queued')::int AS queued,
        count(*) FILTER (WHERE status = 'queued' AND available_at <= now())::int AS due,
        count(*) FILTER (WHERE status = 'claimed')::int AS claimed,
        count(*) FILTER (WHERE status = 'claimed' AND claimed_at <= now() - interval '5 minutes')::int AS stale_claims,
        count(*) FILTER (WHERE status = 'dead_lettered')::int AS dead_lettered,
        COALESCE(EXTRACT(EPOCH FROM (now() - min(created_at) FILTER (WHERE status = 'queued')))::int, 0) AS oldest_queued_age_seconds,
        COALESCE(EXTRACT(EPOCH FROM (now() - min(available_at) FILTER (WHERE status = 'queued' AND available_at <= now())))::int, 0) AS oldest_due_age_seconds
      FROM workspace_automation_dispatches WHERE workspace_id = ${workspaceId}
    `) as unknown as { rows: Array<Record<string, number>> };
    const stepResult = await tx.execute(sql`
      SELECT
        count(*) FILTER (WHERE status = 'pending')::int AS pending,
        count(*) FILTER (WHERE status = 'running')::int AS running,
        count(*) FILTER (WHERE status = 'running' AND lease_expires_at <= now())::int AS stale_leases,
        count(*) FILTER (WHERE status = 'failed')::int AS failed,
        count(*) FILTER (WHERE status = 'blocked')::int AS blocked,
        count(*) FILTER (WHERE status = 'awaiting_approval')::int AS awaiting_approval,
        COALESCE(EXTRACT(EPOCH FROM (now() - min(created_at) FILTER (WHERE status = 'pending')))::int, 0) AS oldest_pending_age_seconds
      FROM workspace_automation_steps WHERE workspace_id = ${workspaceId}
    `) as unknown as { rows: Array<Record<string, number>> };
    const staleRunningCount = Number(staleRunsResult.rows[0]?.count ?? 0);
    const alertHealth = deriveAutomationWorkerHealth({
      latestRun: latestCompletedRun ? { status: latestCompletedRun.status, startedAt: latestCompletedRun.startedAt, completedAt: latestCompletedRun.completedAt } : null,
      lastSuccessfulRun: lastSuccessfulRun ? { status: lastSuccessfulRun.status, startedAt: lastSuccessfulRun.startedAt, completedAt: lastSuccessfulRun.completedAt } : null,
      staleRunningCount, expectedIntervalSeconds: expectedIntervalSeconds(),
    });
    const alertsResult = await tx.execute(sql`
      SELECT id, alert_key, title, summary, severity, status, observed_value, threshold_value,
        occurrence_count, opened_at, last_seen_at, resolved_at
      FROM automation_worker_alerts
      WHERE workspace_id = ${workspaceId} AND status = 'active'
      ORDER BY CASE severity WHEN 'critical' THEN 0 ELSE 1 END, opened_at ASC
      LIMIT 20
    `) as unknown as { rows: Array<Record<string, unknown>> };
    const health = deriveAutomationWorkerHealth({
      latestRun: latestRun ? { status: latestRun.status, startedAt: latestRun.startedAt, completedAt: latestRun.completedAt } : null,
      lastSuccessfulRun: lastSuccessfulRun ? { status: lastSuccessfulRun.status, startedAt: lastSuccessfulRun.startedAt, completedAt: lastSuccessfulRun.completedAt } : null,
      staleRunningCount, expectedIntervalSeconds: expectedIntervalSeconds(),
    });
    return {
      health: {
        ...health,
        latestRun: latestRun ? {
          id: latestRun.id, invokedBy: latestRun.invokedBy, status: latestRun.status,
          startedAt: latestRun.startedAt, completedAt: latestRun.completedAt,
          durationMs: latestRun.durationMs, stages: latestRun.stageResults, failedStages: latestRun.failedStages,
        } : null,
        lastSuccessfulAt: lastSuccessfulRun?.completedAt ?? null,
        alertStatus: alertHealth.status,
        activeAlerts: alertsResult.rows ?? [],
      },
      queues: { dispatch: dispatchResult.rows[0] ?? {}, steps: stepResult.rows[0] ?? {} },
    };
  });
}
