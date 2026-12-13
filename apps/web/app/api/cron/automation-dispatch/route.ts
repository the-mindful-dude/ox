import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { processAutomationDispatchQueue } from "@/lib/agent/automation-dispatch-worker";
import { processAutomationStepQueue } from "@/lib/agent/automation-step-worker";
import { processDueScheduleTriggers } from "@/lib/agent/automation-schedule-worker";
import { processHttpEndpointMonitors } from "@/lib/agent/http-monitor-worker";
import { processDnsTlsMonitors } from "@/lib/agent/dns-tls-monitor-worker";
import { processMonitorIncidentEscalations } from "@/lib/agent/monitor-incident-escalation";
import { processIncidentNotificationDeliveries } from "@/lib/agent/incident-notifications";
import { materializeRecurringMaintenanceOccurrences } from "@/lib/agent/maintenance-recurrence-worker";
import { processMonitorSloEvaluations } from "@/lib/agent/monitor-slo-worker";
import { runAutomationWorkerPipeline } from "@/lib/agent/automation-worker-pipeline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorized(request: Request) {
  const authorization = request.headers.get("authorization") ?? "";
  const supplied = authorization.toLowerCase().startsWith("bearer ") ? authorization.slice(7).trim() : "";
  if (!supplied) return false;
  return [process.env.AUTOMATION_WORKER_SECRET, process.env.CRON_SECRET].some((secret) => {
    if (!secret || supplied.length !== secret.length) return false;
    return timingSafeEqual(Buffer.from(supplied), Buffer.from(secret));
  });
}

async function executeWorker(invokedBy: "vercel_cron" | "external_scheduler") {
  const report = await runAutomationWorkerPipeline([
    { name: "schedules", run: processDueScheduleTriggers },
    { name: "maintenance", run: () => materializeRecurringMaintenanceOccurrences({ limit: 100 }) },
    { name: "monitors", run: processHttpEndpointMonitors },
    { name: "dnsTls", run: processDnsTlsMonitors },
    { name: "slos", run: processMonitorSloEvaluations },
    { name: "escalations", run: processMonitorIncidentEscalations },
    { name: "dispatch", run: processAutomationDispatchQueue },
    { name: "stepExecution", run: processAutomationStepQueue },
    { name: "notifications", run: processIncidentNotificationDeliveries },
  ]);

  const results = Object.fromEntries(report.stages.map((stage) => [stage.name, stage.result ?? null]));
  const response = {
    worker: "automation-dispatch",
    invokedBy,
    status: report.failedStages.length === 0 ? "succeeded" : "partially_failed",
    durationMs: report.durationMs,
    failedStages: report.failedStages,
    stages: report.stages.map(({ name, status, durationMs, errorCode }) => ({
      name, status, durationMs, ...(errorCode ? { errorCode } : {}),
    })),
    ...results,
  };

  return NextResponse.json(response, {
    status: report.failedStages.length === 0 ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function GET(request: Request) {
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return executeWorker("vercel_cron");
}

/**
 * Dedicated scheduler/worker entry point. Configure an external scheduler to
 * POST here using AUTOMATION_WORKER_SECRET for higher-frequency execution.
 * Vercel Hobby remains on its daily cron; this endpoint does not provision a
 * scheduler or claim that one is currently running.
 */
export async function POST(request: Request) {
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return executeWorker("external_scheduler");
}
