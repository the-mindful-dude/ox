import { NextResponse } from "next/server";
import { desc } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { isAuthorizedAutomationWorkerRequest } from "@/lib/agent/automation-worker-auth";
import { automationWorkerRuns } from "@/lib/db/schema";
import {
  deriveAutomationWorkerSchedulerHealth,
  getAutomationWorkerSchedulerPolicy,
} from "@/lib/agent/automation-worker-scheduler-health";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Read-only scheduler heartbeat probe. Call from an independent uptime monitor;
 * the worker itself cannot detect that its own scheduler has stopped.
 */
export async function GET(request: Request) {
  if (!isAuthorizedAutomationWorkerRequest(request, "health")) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const policy = getAutomationWorkerSchedulerPolicy();
  const [latest] = await getDb().select({
    id: automationWorkerRuns.id,
    status: automationWorkerRuns.status,
    invokedBy: automationWorkerRuns.invokedBy,
    startedAt: automationWorkerRuns.startedAt,
    completedAt: automationWorkerRuns.completedAt,
  }).from(automationWorkerRuns).orderBy(desc(automationWorkerRuns.startedAt)).limit(1);

  const health = deriveAutomationWorkerSchedulerHealth({
    latestInvocation: latest ? {
      status: latest.status as "running" | "succeeded" | "partial_failure" | "failed",
      invokedBy: latest.invokedBy as "vercel_cron" | "external_scheduler",
      startedAt: latest.startedAt,
      completedAt: latest.completedAt,
    } : null,
    expectedIntervalSeconds: policy.expectedIntervalSeconds,
    graceSeconds: policy.graceSeconds,
  });

  const body = {
    probe: "automation-worker-scheduler",
    observedAt: new Date().toISOString(),
    ...health,
    latestInvocation: latest ? {
      id: latest.id,
      status: latest.status,
      invokedBy: latest.invokedBy,
      startedAt: latest.startedAt,
      completedAt: latest.completedAt,
    } : null,
  };

  return NextResponse.json(body, {
    status: health.isHealthy ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}
