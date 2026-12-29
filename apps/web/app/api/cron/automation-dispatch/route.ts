import { NextResponse } from "next/server";
import { processAutomationDispatchQueue } from "@/lib/agent/automation-dispatch-worker";
import { reconcileAutomationWorkflowLifecycles } from "@/lib/agent/automation-workflow-lifecycle";
import { reconcileAutomationDispatchWorkflowLinks } from "@/lib/agent/automation-dispatch-workflow-link-reconciliation";
import { processAutomationStepQueue } from "@/lib/agent/automation-step-worker";
import { processDueScheduleTriggers } from "@/lib/agent/automation-schedule-worker";
import { processHttpEndpointMonitors } from "@/lib/agent/http-monitor-worker";
import { processDnsTlsMonitors } from "@/lib/agent/dns-tls-monitor-worker";
import { processMonitorIncidentEscalations } from "@/lib/agent/monitor-incident-escalation";
import { processIncidentNotificationDeliveries } from "@/lib/agent/incident-notifications";
import { materializeRecurringMaintenanceOccurrences } from "@/lib/agent/maintenance-recurrence-worker";
import { processMonitorSloEvaluations } from "@/lib/agent/monitor-slo-worker";
import { runAutomationWorkerPipeline } from "@/lib/agent/automation-worker-pipeline";
import { failAutomationWorkerRun, finishAutomationWorkerRun, startAutomationWorkerRun } from "@/lib/agent/automation-worker-ledger";
import { pruneAutomationWorkerRuns } from "@/lib/agent/automation-worker-retention";
import { reconcileAutomationWorkerAlerts } from "@/lib/agent/automation-worker-alerts";
import { getAutomationWorkerRetryAfterSeconds } from "@/lib/agent/automation-worker-retry-policy";
import { isAuthorizedAutomationWorkerRequest } from "@/lib/agent/automation-worker-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function executeWorker(invokedBy: "vercel_cron" | "external_scheduler") {
  const invocation = await startAutomationWorkerRun(invokedBy);
  let report;
  try {
    report = await runAutomationWorkerPipeline([
    { name: "schedules", run: processDueScheduleTriggers },
    { name: "maintenance", run: () => materializeRecurringMaintenanceOccurrences({ limit: 100 }) },
    { name: "monitors", run: processHttpEndpointMonitors },
    { name: "dnsTls", run: processDnsTlsMonitors },
    { name: "slos", run: processMonitorSloEvaluations },
    { name: "escalations", run: processMonitorIncidentEscalations },
    { name: "dispatch", run: processAutomationDispatchQueue },
    { name: "dispatchWorkflowLinks", run: reconcileAutomationDispatchWorkflowLinks },
    { name: "workflowLifecycle", run: reconcileAutomationWorkflowLifecycles },
    { name: "stepExecution", run: processAutomationStepQueue },
    { name: "workerAlerts", run: reconcileAutomationWorkerAlerts },
    { name: "notifications", run: processIncidentNotificationDeliveries },
    { name: "workerRetention", run: pruneAutomationWorkerRuns },
  ]);
  } catch {
    await failAutomationWorkerRun(invocation.id);
    throw new Error("automation_worker_pipeline_failed");
  }
  const ledgerStatus = await finishAutomationWorkerRun(invocation.id, report);

  const results = Object.fromEntries(report.stages.map((stage) => [stage.name, stage.result ?? null]));
  const response = {
    worker: "automation-dispatch",
    invokedBy,
    status: ledgerStatus,
    invocationId: invocation.id,
    durationMs: report.durationMs,
    failedStages: report.failedStages,
    stages: report.stages.map(({ name, status, durationMs, errorCode }) => ({
      name, status, durationMs, ...(errorCode ? { errorCode } : {}),
    })),
    ...results,
  };

  const retryAfterSeconds = getAutomationWorkerRetryAfterSeconds(report.failedStages.length);
  return NextResponse.json(response, {
    status: report.failedStages.length === 0 ? 200 : 503,
    headers: {
      "Cache-Control": "no-store",
      ...(retryAfterSeconds === null ? {} : { "Retry-After": String(retryAfterSeconds) }),
    },
  });
}

export async function GET(request: Request) {
  if (!isAuthorizedAutomationWorkerRequest(request, "execute")) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return executeWorker("vercel_cron");
}

/**
 * Dedicated scheduler/worker entry point. Configure an external scheduler to
 * POST here using AUTOMATION_WORKER_SECRET for higher-frequency execution.
 * Vercel Hobby remains on its daily cron; this endpoint does not provision a
 * scheduler or claim that one is currently running.
 */
export async function POST(request: Request) {
  if (!isAuthorizedAutomationWorkerRequest(request, "execute")) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return executeWorker("external_scheduler");
}
