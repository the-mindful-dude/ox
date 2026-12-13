import { NextResponse } from "next/server";
import { desc, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { isAuthorizedAutomationWorkerRequest } from "@/lib/agent/automation-worker-auth";
import { automationWorkerRuns } from "@/lib/db/schema";
import {
  deriveAutomationWorkerAlertSweepHealth,
} from "@/lib/agent/automation-worker-alert-sweep-health";
import {
  deriveAutomationWorkerProbeHealth,
  deriveAutomationWorkerSchedulerHealth,
  getAutomationWorkerSchedulerPolicy,
} from "@/lib/agent/automation-worker-scheduler-health";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Read-only scheduler and alert-sweep heartbeat probe. Call from an independent
 * uptime monitor; the worker itself cannot detect that its own scheduler has
 * stopped. This endpoint never claims, replays or mutates background work.
 */
export async function GET(request: Request) {
  if (!isAuthorizedAutomationWorkerRequest(request, "health")) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const policy = getAutomationWorkerSchedulerPolicy();
  const snapshot = await getDb().transaction(async (tx) => {
    await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`);
    const [latest] = await tx.select({
      id: automationWorkerRuns.id,
      status: automationWorkerRuns.status,
      invokedBy: automationWorkerRuns.invokedBy,
      startedAt: automationWorkerRuns.startedAt,
      completedAt: automationWorkerRuns.completedAt,
    }).from(automationWorkerRuns).orderBy(desc(automationWorkerRuns.startedAt)).limit(1);

    const sweepResult = await tx.execute(sql`
      SELECT now() AS database_now, last_sweep_status, last_started_at,
        last_finished_at, last_success_at, lease_expires_at,
        last_lease_expired_at, last_error_code, last_workspace_count,
        last_opened_count, last_recovered_count, last_updated_count,
        last_failed_workspace_count, consecutive_failures, lease_expirations_total
      FROM automation_worker_alert_sweep_state
      WHERE id = 1
    `) as unknown as { rows: Array<Record<string, unknown>> };

    return { latest, sweep: sweepResult.rows[0] };
  });

  const workerHealth = deriveAutomationWorkerSchedulerHealth({
    latestInvocation: snapshot.latest ? {
      status: snapshot.latest.status as "running" | "succeeded" | "partial_failure" | "failed",
      invokedBy: snapshot.latest.invokedBy as "vercel_cron" | "external_scheduler",
      startedAt: snapshot.latest.startedAt,
      completedAt: snapshot.latest.completedAt,
    } : null,
    expectedIntervalSeconds: policy.expectedIntervalSeconds,
    graceSeconds: policy.graceSeconds,
  });

  const sweep = snapshot.sweep;
  const alertSweepHealth = deriveAutomationWorkerAlertSweepHealth({
    lastSweepStatus: sweep?.last_sweep_status as string | null | undefined,
    lastStartedAt: sweep?.last_started_at as Date | string | null | undefined,
    lastFinishedAt: sweep?.last_finished_at as Date | string | null | undefined,
    lastSuccessAt: sweep?.last_success_at as Date | string | null | undefined,
    leaseExpiresAt: sweep?.lease_expires_at as Date | string | null | undefined,
    lastLeaseExpiredAt: sweep?.last_lease_expired_at as Date | string | null | undefined,
    lastErrorCode: sweep?.last_error_code as string | null | undefined,
    lastWorkspaceCount: sweep?.last_workspace_count as number | string | null | undefined,
    lastOpenedCount: sweep?.last_opened_count as number | string | null | undefined,
    lastRecoveredCount: sweep?.last_recovered_count as number | string | null | undefined,
    lastUpdatedCount: sweep?.last_updated_count as number | string | null | undefined,
    lastFailedWorkspaceCount: sweep?.last_failed_workspace_count as number | string | null | undefined,
    consecutiveFailures: sweep?.consecutive_failures as number | string | null | undefined,
    leaseExpirationsTotal: sweep?.lease_expirations_total as number | string | null | undefined,
    expectedIntervalSeconds: policy.expectedIntervalSeconds,
    graceSeconds: policy.graceSeconds,
    nowMs: sweep?.database_now ? new Date(String(sweep.database_now)).getTime() : Date.now(),
  });

  const overall = deriveAutomationWorkerProbeHealth({
    schedulerStatus: workerHealth.status,
    schedulerHealthy: workerHealth.isHealthy,
    alertSweepStatus: alertSweepHealth.status,
    alertSweepHealthy: alertSweepHealth.isHealthy,
  });

  const body = {
    probe: "automation-worker-scheduler",
    observedAt: new Date().toISOString(),
    ...workerHealth,
    isHealthy: overall.isHealthy,
    overallStatus: overall.status,
    alertSweep: alertSweepHealth,
    latestInvocation: snapshot.latest ? {
      id: snapshot.latest.id,
      status: snapshot.latest.status,
      invokedBy: snapshot.latest.invokedBy,
      startedAt: snapshot.latest.startedAt,
      completedAt: snapshot.latest.completedAt,
    } : null,
  };

  return NextResponse.json(body, {
    status: overall.isHealthy ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}
