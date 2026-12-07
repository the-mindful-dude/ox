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

export async function GET(request: Request) {
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const schedules = await processDueScheduleTriggers();
    const maintenance = await materializeRecurringMaintenanceOccurrences({ limit: 100 });
    const monitors = await processHttpEndpointMonitors();
    const dnsTls = await processDnsTlsMonitors();
    const slos = await processMonitorSloEvaluations();
    const escalations = await processMonitorIncidentEscalations();
    const dispatch = await processAutomationDispatchQueue();
    const stepExecution = await processAutomationStepQueue();
    const notifications = await processIncidentNotificationDeliveries();
    return NextResponse.json({ worker: "automation-dispatch", schedules, maintenance, monitors, dnsTls, slos, escalations, dispatch, stepExecution, notifications }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return NextResponse.json({ error: "Automation dispatch worker failed." }, { status: 500 });
  }
}

/**
 * Dedicated scheduler/worker entry point. Configure an external scheduler to
 * POST here using AUTOMATION_WORKER_SECRET for higher-frequency execution.
 * Vercel Hobby remains on its daily cron; this endpoint does not provision a
 * scheduler or claim that one is currently running.
 */
export async function POST(request: Request) {
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const schedules = await processDueScheduleTriggers();
    const maintenance = await materializeRecurringMaintenanceOccurrences({ limit: 100 });
    const monitors = await processHttpEndpointMonitors();
    const dnsTls = await processDnsTlsMonitors();
    const slos = await processMonitorSloEvaluations();
    const escalations = await processMonitorIncidentEscalations();
    const dispatch = await processAutomationDispatchQueue();
    const stepExecution = await processAutomationStepQueue();
    const notifications = await processIncidentNotificationDeliveries();
    return NextResponse.json({ worker: "automation-dispatch", schedules, maintenance, monitors, dnsTls, slos, escalations, dispatch, stepExecution, notifications, invokedBy: "external_scheduler" }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Automation dispatch worker failed." }, { status: 500 });
  }
}