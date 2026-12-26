import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { activityEvents, workspaceAgentRuns, workspaceAutomationDispatches, workspaceAutomationMonitorCursors, workspaceAutomationRuns, researchRuns, workspaceAutomationSignals, workspaceAutomationVersions, workspaceAutomations, workspaces } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { isSameOriginRequest } from "@/lib/http-security";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { TRUSTED_INTERNAL_EVENT_PRODUCERS } from "../../../../../packages/agent-runtime/src/internal-event-producers";
import { parseAutomationScheduleConfig } from "@/lib/agent/automation-schedule";
import { parseHttpMonitorConfig, validateHttpMonitorUrl } from "@/lib/agent/http-monitor";
import { parseDnsMonitorConfig, parseTlsMonitorConfig } from "@/lib/agent/dns-tls-monitor";
import { validateAutomationWorkflow } from "@/lib/agent/automation-actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const triggerTypes = new Set(["manual", "schedule", "webhook", "integration_event", "monitor_condition", "internal_event"]);
const autonomyModes = new Set(["observe", "prepare", "execute_approved", "bounded_autonomous", "restricted"]);
const statuses = new Set(["draft", "active", "paused", "archived"]);
const supportedInternalEventTypes = new Set<string>(Object.values(TRUSTED_INTERNAL_EVENT_PRODUCERS).flat());

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateTriggerConfig(type: string, value: unknown): Record<string, unknown> | null {
  if (!isRecord(value)) return null;
  const serialized = JSON.stringify(value);
  if (new TextEncoder().encode(serialized).byteLength > 8 * 1024) return null;
  const keys = Object.keys(value);
  if (type === "manual" && keys.length === 0) return {};
  if (type === "schedule") {
    const schedule = parseAutomationScheduleConfig(value);
    if (!schedule) return null;
    // A one-time trigger must be scheduled in the future at definition time.
    // The worker still accepts the timestamp after it becomes due.
    if (schedule.mode === "once" && new Date(schedule.runAt).getTime() <= Date.now()) return null;
    return schedule;
  }
  if (type === "webhook") return Object.keys(value).length === 0 ? {} : null;
  if (type === "integration_event") {
    return typeof value.connectorId === "string" && /^[a-z][a-z0-9_.-]{1,79}$/.test(value.connectorId)
      && Array.isArray(value.eventTypes) && value.eventTypes.length >= 1 && value.eventTypes.length <= 20
      && value.eventTypes.every((item) => typeof item === "string" && /^[a-z][a-z0-9_.-]{2,79}$/.test(item)) ? value : null;
  }
  if (type === "monitor_condition") {
    if (value.monitorType === "dns_records") return parseDnsMonitorConfig(value);
    if (value.monitorType === "tls_certificate") return parseTlsMonitorConfig(value);
    if (value.monitorType === "http_endpoint") {
      const config = parseHttpMonitorConfig(value);
      return config && validateHttpMonitorUrl(config.url) ? config : null;
    }
    return Number.isSafeInteger(value.sourceId) && Number(value.sourceId) > 0
      && Array.isArray(value.keywords) && value.keywords.length >= 1 && value.keywords.length <= 20
      && value.keywords.every((item) => typeof item === "string" && item.trim().length > 0 && item.length <= 120)
      && (value.matchMode === "any" || value.matchMode === "all")
      && (value.excludeKeywords === undefined || (Array.isArray(value.excludeKeywords)
        && value.excludeKeywords.length <= 20
        && value.excludeKeywords.every((item) => typeof item === "string" && item.trim().length > 0 && item.length <= 120)))
      && (value.excludeMatchMode === undefined || value.excludeMatchMode === "any" || value.excludeMatchMode === "all")
      && (value.baselineMode === undefined || value.baselineMode === "suppress_existing" || value.baselineMode === "emit_existing")
      && (value.quietPeriodMinutes === undefined || (Number.isSafeInteger(value.quietPeriodMinutes)
        && Number(value.quietPeriodMinutes) >= 0 && Number(value.quietPeriodMinutes) <= 10080))
      ? { ...value, ...(value.excludeKeywords === undefined ? { excludeKeywords: [] } : {}),
        ...(value.excludeMatchMode === undefined ? { excludeMatchMode: "any" } : {}),
        ...(value.baselineMode === undefined ? { baselineMode: "emit_existing" } : {}),
        ...(value.quietPeriodMinutes === undefined ? { quietPeriodMinutes: 0 } : {}) } : null;
  }
  if (type === "internal_event") {
    return Array.isArray(value.eventTypes) && value.eventTypes.length >= 1 && value.eventTypes.length <= 20
      && value.eventTypes.every((item) => typeof item === "string" && item.length <= 120 && supportedInternalEventTypes.has(item)) ? value : null;
  }
  return null;
}

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const [automations, signals, workspaceControl] = await Promise.all([
    getDb().select({
      id: workspaceAutomations.id, name: workspaceAutomations.name, description: workspaceAutomations.description,
      status: workspaceAutomations.status, triggerType: workspaceAutomations.triggerType,
      triggerConfig: workspaceAutomations.triggerConfig, autonomy: workspaceAutomations.autonomy,
      currentVersion: workspaceAutomations.currentVersion, createdAt: workspaceAutomations.createdAt,
      updatedAt: workspaceAutomations.updatedAt,
    }).from(workspaceAutomations)
      .where(eq(workspaceAutomations.workspaceId, workspace.id))
      .orderBy(desc(workspaceAutomations.updatedAt)).limit(100),
    getDb().select({ status: workspaceAutomationSignals.status, count: sql<number>`count(*)::int` }).from(workspaceAutomationSignals)
      .where(eq(workspaceAutomationSignals.workspaceId, workspace.id)).groupBy(workspaceAutomationSignals.status),
    getDb().select({
      enabled: workspaces.automationExecutionEnabled,
      updatedAt: workspaces.automationExecutionUpdatedAt,
      reason: workspaces.automationExecutionReason,
    }).from(workspaces).where(eq(workspaces.id, workspace.id)).limit(1).then((rows) => rows[0]),
  ]);
  const monitorSignals = automations.length ? await getDb().select({
    id: workspaceAutomationSignals.id,
    automationId: workspaceAutomationSignals.automationId,
    payload: workspaceAutomationSignals.payload,
    receivedAt: workspaceAutomationSignals.receivedAt,
    cursorReceivedAt: sql<string>`${workspaceAutomationSignals.receivedAt}::text`,
    status: workspaceAutomationSignals.status,
    eventType: workspaceAutomationSignals.eventType,
    correlationId: workspaceAutomationSignals.correlationId,
    causationId: workspaceAutomationSignals.causationId,
    ingestionRunId: researchRuns.id,
    ingestionStatus: researchRuns.status,
    ingestionItemsFound: researchRuns.itemsFound,
    ingestionErrorCode: researchRuns.errorCode,
    ingestionStartedAt: researchRuns.startedAt,
    ingestionFinishedAt: researchRuns.finishedAt,
    ingestionWorkflowRunId: researchRuns.workflowRunId,
    dispatchId: workspaceAutomationDispatches.id,
    dispatchStatus: workspaceAutomationDispatches.status,
    dispatchAttemptCount: workspaceAutomationDispatches.attemptCount,
    dispatchMaxAttempts: workspaceAutomationDispatches.maxAttempts,
    dispatchLastErrorCode: workspaceAutomationDispatches.lastErrorCode,
    dispatchAvailableAt: workspaceAutomationDispatches.availableAt,
    dispatchClaimedAt: workspaceAutomationDispatches.claimedAt,
    dispatchDispatchedAt: workspaceAutomationDispatches.dispatchedAt,
    dispatchDeadLetteredAt: workspaceAutomationDispatches.deadLetteredAt,
    automationRunId: workspaceAutomationRuns.id,
    agentRunId: workspaceAutomationRuns.agentRunId,
    agentRunStatus: workspaceAgentRuns.status,
    agentWorkflowRunId: workspaceAgentRuns.workflowRunId,
    agentRunErrorCode: workspaceAgentRuns.errorCode,
  }).from(workspaceAutomationSignals)
    .leftJoin(researchRuns, and(
      eq(researchRuns.workspaceId, workspace.id),
      eq(researchRuns.id, sql<number>`CASE WHEN ${workspaceAutomationSignals.payload}->>'runId' ~ '^[0-9]{1,18}      eq(workspaceAutomationDispatches.workspaceId, workspace.id),
      eq(workspaceAutomationDispatches.signalId, workspaceAutomationSignals.id),
      eq(workspaceAutomationDispatches.automationId, workspaceAutomationSignals.automationId),
    ))
    .leftJoin(workspaceAutomationRuns, and(
      eq(workspaceAutomationRuns.workspaceId, workspace.id),
      eq(workspaceAutomationRuns.signalId, workspaceAutomationSignals.id),
      eq(workspaceAutomationRuns.automationId, workspaceAutomationSignals.automationId),
    ))
    .leftJoin(workspaceAgentRuns, and(
      eq(workspaceAgentRuns.workspaceId, workspace.id),
      eq(workspaceAgentRuns.id, workspaceAutomationRuns.agentRunId),
    ))
    .where(and(
    eq(workspaceAutomationSignals.workspaceId, workspace.id),
    eq(workspaceAutomationSignals.triggerType, "monitor_condition"),
    inArray(workspaceAutomationSignals.automationId, automations.map((item) => item.id)),
  )).orderBy(desc(workspaceAutomationSignals.receivedAt), desc(workspaceAutomationSignals.id)).limit(500) : [];
  const monitorSignalsByAutomation = new Map<string, typeof monitorSignals>();
  for (const signal of monitorSignals) {
    if (!signal.automationId) continue;
    const current = monitorSignalsByAutomation.get(signal.automationId) ?? [];
    if (current.length < 5) current.push(signal);
    monitorSignalsByAutomation.set(signal.automationId, current);
  }
  const monitorCursors = automations.length ? await getDb().select({
    automationId: workspaceAutomationMonitorCursors.automationId,
    sourceId: workspaceAutomationMonitorCursors.sourceId,
    baselineVersion: workspaceAutomationMonitorCursors.baselineVersion,
    baselineCompletedAt: workspaceAutomationMonitorCursors.baselineCompletedAt,
    lastSignalAt: workspaceAutomationMonitorCursors.lastSignalAt,
    quietPeriodMinutes: workspaceAutomationMonitorCursors.quietPeriodMinutes,
    observedEntryCount: workspaceAutomationMonitorCursors.observedEntryCount,
    baselineEntryCount: workspaceAutomationMonitorCursors.baselineEntryCount,
    quietPeriodSuppressedCount: workspaceAutomationMonitorCursors.quietPeriodSuppressedCount,
    lastObservedAt: workspaceAutomationMonitorCursors.lastObservedAt,
    lastSuppressedAt: workspaceAutomationMonitorCursors.lastSuppressedAt,
  }).from(workspaceAutomationMonitorCursors).where(and(
    eq(workspaceAutomationMonitorCursors.workspaceId, workspace.id),
    inArray(workspaceAutomationMonitorCursors.automationId, automations.map((item) => item.id)),
  )) : [];
  const monitorCursorByAutomationAndSource = new Map(monitorCursors.map((cursor) => [`${cursor.automationId}:${cursor.sourceId}`, cursor]));
  const versions = automations.length ? await getDb().select({
    automationId: workspaceAutomationVersions.automationId,
    version: workspaceAutomationVersions.version,
    snapshot: workspaceAutomationVersions.snapshot,
  }).from(workspaceAutomationVersions).where(and(
    eq(workspaceAutomationVersions.workspaceId, workspace.id),
    inArray(workspaceAutomationVersions.automationId, automations.map((item) => item.id)),
  )) : [];
  const currentVersionByAutomation = new Map(versions.map((item) => [`${item.automationId}:${item.version}`, item.snapshot]));
  const automationsWithWorkflow = automations.map((item) => {
    const snapshot = currentVersionByAutomation.get(`${item.id}:${item.currentVersion}`);
    const workflow = snapshot && typeof snapshot === "object" && !Array.isArray(snapshot)
      && "workflow" in snapshot && snapshot.workflow && typeof snapshot.workflow === "object"
      ? snapshot.workflow : { version: 1, steps: [] };
    const allowedActionIds = snapshot && typeof snapshot === "object" && !Array.isArray(snapshot)
      && "allowedActionIds" in snapshot && Array.isArray(snapshot.allowedActionIds) ? snapshot.allowedActionIds : [];
    const config = item.triggerConfig as Record<string, unknown>;
    const isResearchMonitor = item.triggerType === "monitor_condition" && Number.isSafeInteger(config.sourceId);
    const configuredSourceId = Number(config.sourceId);
    const cursor = isResearchMonitor
      ? monitorCursorByAutomationAndSource.get(`${item.id}:${configuredSourceId}`)
      : undefined;
    const cursorIsCurrent = cursor?.baselineCompletedAt !== null && cursor?.baselineVersion === item.currentVersion;
    const effectiveQuietPeriodMinutes = cursorIsCurrent
      ? cursor.quietPeriodMinutes : Number(config.quietPeriodMinutes ?? 0);
    const effectiveLastSignalAt = cursorIsCurrent ? cursor.lastSignalAt : null;
    const quietPeriodEndsAt = effectiveLastSignalAt && effectiveQuietPeriodMinutes > 0
      ? new Date(effectiveLastSignalAt.getTime() + effectiveQuietPeriodMinutes * 60_000) : null;
    const monitorState = isResearchMonitor ? {
      sourceId: configuredSourceId,
      baselineStatus: cursor?.baselineCompletedAt && cursor.baselineVersion === item.currentVersion ? "established" : "awaiting_first_scan",
      baselineVersion: cursor?.baselineVersion ?? null,
      baselineCompletedAt: cursor?.baselineCompletedAt ?? null,
      lastSignalAt: effectiveLastSignalAt ?? null,
      quietPeriodMinutes: effectiveQuietPeriodMinutes,
      quietPeriodEndsAt,
      observedEntryCount: cursor?.observedEntryCount ?? 0,
      baselineEntryCount: cursor?.baselineEntryCount ?? 0,
      quietPeriodSuppressedCount: cursor?.quietPeriodSuppressedCount ?? 0,
      lastObservedAt: cursor?.lastObservedAt ?? null,
      lastSuppressedAt: cursorIsCurrent ? cursor?.lastSuppressedAt ?? null : null,
      recentSignals: (monitorSignalsByAutomation.get(item.id) ?? []).map((signal) => ({
        id: signal.id,
        title: typeof signal.payload.title === "string" ? signal.payload.title : "Research match detected",
        runId: typeof signal.payload.runId === "number" ? signal.payload.runId : null,
        receivedAt: signal.receivedAt,
        cursorReceivedAt: signal.cursorReceivedAt,
        status: signal.status,
        eventType: signal.eventType,
        reason: typeof signal.payload.reason === "string" ? signal.payload.reason : null,
        sourceId: typeof signal.payload.sourceId === "number" ? signal.payload.sourceId : null,
        externalId: typeof signal.payload.externalId === "string" ? signal.payload.externalId : null,
        contentHash: typeof signal.payload.contentHash === "string" ? signal.payload.contentHash : null,
        matched: typeof signal.payload.matched === "boolean" ? signal.payload.matched : signal.eventType === "monitor.condition_matched",
        correlationId: signal.correlationId,
        causationId: signal.causationId,
        ingestion: signal.ingestionRunId === null ? null : {
          id: signal.ingestionRunId, status: signal.ingestionStatus, itemsFound: signal.ingestionItemsFound,
          errorCode: signal.ingestionErrorCode, startedAt: signal.ingestionStartedAt,
          finishedAt: signal.ingestionFinishedAt, workflowRunId: signal.ingestionWorkflowRunId,
        },
        dispatch: signal.dispatchId === null ? null : {
          id: signal.dispatchId, status: signal.dispatchStatus, attemptCount: signal.dispatchAttemptCount,
          maxAttempts: signal.dispatchMaxAttempts, lastErrorCode: signal.dispatchLastErrorCode,
          availableAt: signal.dispatchAvailableAt, claimedAt: signal.dispatchClaimedAt,
          dispatchedAt: signal.dispatchDispatchedAt, deadLetteredAt: signal.dispatchDeadLetteredAt,
        },
        execution: signal.automationRunId === null ? null : {
          automationRunId: signal.automationRunId, agentRunId: signal.agentRunId,
          status: signal.agentRunStatus, workflowRunId: signal.agentWorkflowRunId,
          errorCode: signal.agentRunErrorCode,
        },
      })),
    } : null;
    return { ...item, workflow, allowedActionIds, monitorState };
  });
  return NextResponse.json({
    automations: automationsWithWorkflow,
    signalCounts: Object.fromEntries(signals.map((signal) => [signal.status, Number(signal.count)])),
    workspaceControl: {
      enabled: workspaceControl?.enabled === true,
      updatedAt: workspaceControl?.updatedAt ?? null,
      reason: workspaceControl?.reason ?? null,
    },
    execution: {
      enabled: true,
      manual: { enabled: true },
      webhooks: { enabled: true, signature: "HMAC-SHA256", timestampToleranceSeconds: 300, maxPayloadBytes: 65536 },
      integrationEvents: { enabled: true, transport: "signed_webhook", eventAllowlistEnforced: true },
      monitors: { enabled: true, source: ["research_sources", "https_endpoint", "dns_records", "tls_certificate"], matchModes: ["any", "all"], cadence: "daily_worker" },
      schedules: { enabled: true, cadence: "daily_worker", modes: ["once", "recurring"], missedRunPolicies: ["run_once", "latest_due_slot", "skip"], maximumGracePeriodMinutes: 10080 },
      internalEvents: {
        enabled: true,
        deliveryCadence: "daily_cron",
        producers: ["content.created", "content.revised", "content.approved", "content.rejected", "content.revision_requested", "content.scheduled", "content.unscheduled", "research.ingested", "research.failed", "agent.run.succeeded", "agent.run.failed", "agent.run.cancelled", "publishing.succeeded", "publishing.retry_scheduled", "publishing.failed", "publishing.uncertain"],
      },
      unavailableTriggers: [],
      reason: "Manual, signed webhook, generic signed integration-event, one-time and recurring schedules, research, HTTPS, DNS record and TLS certificate monitors and internal lifecycle triggers are available. Webhook and integration deliveries attempt immediate dispatch; schedules, monitor matches and internal events use the daily worker/research-refresh cadence unless an external scheduler is configured. Recurring schedules use IANA timezone matching with UTC slot identity; missed runs follow each definition policy. Provider-native subscription handshakes and DNS and TLS monitors use bounded public-hostname inspection; provider-native subscription handshakes remain unimplemented.",
    },
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin", "editor"].includes(workspace.role)) {
    return NextResponse.json({ error: "Your workspace role cannot create automations." }, { status: 403 });
  }

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  if (!isRecord(body)) return NextResponse.json({ error: "An automation definition is required." }, { status: 400 });
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const description = typeof body.description === "string" ? body.description.trim() : "";
  const triggerType = typeof body.triggerType === "string" ? body.triggerType : "";
  const autonomy = typeof body.autonomy === "string" ? body.autonomy : "observe";
  const triggerConfig = validateTriggerConfig(triggerType, body.triggerConfig ?? {});
  const workflowResult = validateAutomationWorkflow(body.workflow ?? { version: 1, steps: [] }, autonomy as "observe" | "prepare");
  if (name.length < 2 || name.length > 100 || description.length > 2000) {
    return NextResponse.json({ error: "Name must be 2–100 characters and description at most 2,000 characters." }, { status: 400 });
  }
  if (!triggerTypes.has(triggerType) || !autonomyModes.has(autonomy) || !triggerConfig || !["observe", "prepare"].includes(autonomy) || !workflowResult.valid) {
    return NextResponse.json({ error: "The trigger configuration or autonomy policy is invalid." }, { status: 400 });
  }
  if (autonomy === "bounded_autonomous" || autonomy === "execute_approved") {
    return NextResponse.json({ error: "Execution autonomy is unavailable until an action catalog and approval evaluator are enabled. Choose observe or prepare." }, { status: 400 });
  }

  const result = await getDb().transaction(async (tx) => {
    const [automation] = await tx.insert(workspaceAutomations).values({
      workspaceId: workspace.id, createdBy: session.user.id, name, description,
      triggerType: triggerType as "manual" | "schedule" | "webhook" | "integration_event" | "monitor_condition" | "internal_event",
      triggerConfig, autonomy: autonomy as "observe" | "prepare" | "execute_approved" | "bounded_autonomous" | "restricted",
      allowedActionIds: workflowResult.allowedActionIds, status: "draft", currentVersion: 1,
    }).returning();
    if (!automation) throw new Error("automation_create_failed");
    const snapshot = {
      id: automation.id, workspaceId: workspace.id, version: 1, name, description,
      trigger: { type: triggerType, config: triggerConfig }, autonomy,
      allowedActionIds: workflowResult.allowedActionIds, workflow: workflowResult.value,
      policy: { externalWrites: "denied", approvalRequired: true },
      createdAt: automation.createdAt.toISOString(),
    };
    await tx.insert(workspaceAutomationVersions).values({
      workspaceId: workspace.id, automationId: automation.id, version: 1,
      snapshot, createdBy: session.user.id,
    });
    await tx.insert(activityEvents).values({
      workspaceId: workspace.id, actorUserId: session.user.id,
      eventType: "automation.created", entityType: "automation", entityId: automation.id,
      summary: "Automation definition created",
      metadata: { version: 1, triggerType, autonomy },
    });
    return automation;
  });
  return NextResponse.json({ automation: { ...result, workflow: workflowResult.value, allowedActionIds: workflowResult.allowedActionIds } }, { status: 201 });
}

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin", "editor"].includes(workspace.role)) {
    return NextResponse.json({ error: "Your workspace role cannot change automation state." }, { status: 403 });
  }
  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  if (!isRecord(body) || typeof body.id !== "string" || (body.operation !== "update_definition" && !statuses.has(String(body.status)))) {
    return NextResponse.json({ error: "A valid automation ID and lifecycle operation are required." }, { status: 400 });
  }
  if (body.operation === "update_definition") {
    const automationId = typeof body.id === "string" ? body.id : "";
    const expectedVersion = Number(body.expectedVersion);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const description = typeof body.description === "string" ? body.description.trim() : "";
    const triggerType = typeof body.triggerType === "string" ? body.triggerType : "";
    const autonomy = typeof body.autonomy === "string" ? body.autonomy : "observe";
    const triggerConfig = validateTriggerConfig(triggerType, body.triggerConfig ?? {});
    const workflowResult = validateAutomationWorkflow(body.workflow ?? { version: 1, steps: [] }, autonomy as "observe" | "prepare");
    if (!automationId || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1
      || name.length < 2 || name.length > 100 || description.length > 2000
      || !triggerTypes.has(triggerType) || !triggerConfig || !["observe", "prepare"].includes(autonomy)
      || !workflowResult.valid) {
      return NextResponse.json({ error: "The definition, workflow steps or expected version are invalid. Check action inputs and autonomy permissions.", workflowError: workflowResult.valid ? undefined : workflowResult.reason }, { status: 400 });
    }
    const result = await getDb().transaction(async (tx) => {
      const [current] = await tx.select().from(workspaceAutomations)
        .where(and(eq(workspaceAutomations.id, automationId), eq(workspaceAutomations.workspaceId, workspace.id)))
        .for("update").limit(1);
      if (!current) return { missing: true as const };
      if (current.currentVersion !== expectedVersion) return { conflict: true as const, currentVersion: current.currentVersion };
      if (current.status === "archived") return { conflict: true as const, currentVersion: current.currentVersion };
      const nextVersion = current.currentVersion + 1;
      const snapshot = {
        id: current.id, workspaceId: workspace.id, version: nextVersion, name, description,
        trigger: { type: triggerType, config: triggerConfig }, autonomy,
        allowedActionIds: workflowResult.allowedActionIds, workflow: workflowResult.value,
        policy: { externalWrites: "denied", approvalRequired: true },
        createdAt: new Date().toISOString(),
      };
      const [updated] = await tx.update(workspaceAutomations).set({
        name, description, triggerType: triggerType as "manual" | "schedule" | "webhook" | "integration_event" | "monitor_condition" | "internal_event",
        triggerConfig, autonomy: autonomy as "observe" | "prepare", allowedActionIds: workflowResult.allowedActionIds, currentVersion: nextVersion, updatedAt: new Date(),
      }).where(and(eq(workspaceAutomations.id, current.id), eq(workspaceAutomations.workspaceId, workspace.id), eq(workspaceAutomations.currentVersion, expectedVersion))).returning();
      if (!updated) return { conflict: true as const, currentVersion: current.currentVersion };
      await tx.insert(workspaceAutomationVersions).values({
        workspaceId: workspace.id, automationId: current.id, version: nextVersion, snapshot, createdBy: session.user.id,
      });
      await tx.insert(activityEvents).values({
        workspaceId: workspace.id, actorUserId: session.user.id, eventType: "automation.definition_updated",
        entityType: "automation", entityId: current.id, summary: "Automation definition version created",
        metadata: { fromVersion: expectedVersion, toVersion: nextVersion, triggerType, autonomy },
      });
      return { automation: updated };
    });
    if ("missing" in result) return NextResponse.json({ error: "Automation not found." }, { status: 404 });
    if ("conflict" in result) return NextResponse.json({ error: "This definition changed since it was loaded. Refresh before saving.", currentVersion: result.currentVersion }, { status: 409 });
    return NextResponse.json({ automation: { ...result.automation, workflow: workflowResult.value, allowedActionIds: workflowResult.allowedActionIds } });
  }

  const nextStatus = body.status as "draft" | "active" | "paused" | "archived";
  const result = await getDb().transaction(async (tx) => {
    const [current] = await tx.select().from(workspaceAutomations)
      .where(and(eq(workspaceAutomations.id, body.id as string), eq(workspaceAutomations.workspaceId, workspace.id)))
      .for("update").limit(1);
    if (!current) return null;
    const allowed = current.status === "draft" ? ["draft", "active", "archived"]
      : current.status === "active" ? ["active", "paused", "archived"]
      : current.status === "paused" ? ["paused", "active", "archived"] : ["archived"];
    if (!allowed.includes(nextStatus)) return { conflict: true as const };
    const [updated] = await tx.update(workspaceAutomations)
      .set({ status: nextStatus, updatedAt: new Date() })
      .where(and(eq(workspaceAutomations.id, current.id), eq(workspaceAutomations.workspaceId, workspace.id)))
      .returning();
    if (!updated) return null;
    await tx.insert(activityEvents).values({
      workspaceId: workspace.id, actorUserId: session.user.id,
      eventType: "automation.status_changed", entityType: "automation", entityId: current.id,
      summary: "Automation status changed",
      metadata: { from: current.status, to: nextStatus, version: current.currentVersion },
    });
    return { automation: updated };
  });
  if (!result) return NextResponse.json({ error: "Automation not found." }, { status: 404 });
  if ("conflict" in result) return NextResponse.json({ error: "This automation cannot transition to the requested state." }, { status: 409 });
  return NextResponse.json(result);
}
 THEN (${workspaceAutomationSignals.payload}->>'runId')::bigint END`),
      eq(researchRuns.sourceId, sql<number>`CASE WHEN ${workspaceAutomationSignals.payload}->>'sourceId' ~ '^[0-9]{1,18}      eq(workspaceAutomationDispatches.workspaceId, workspace.id),
      eq(workspaceAutomationDispatches.signalId, workspaceAutomationSignals.id),
      eq(workspaceAutomationDispatches.automationId, workspaceAutomationSignals.automationId),
    ))
    .leftJoin(workspaceAutomationRuns, and(
      eq(workspaceAutomationRuns.workspaceId, workspace.id),
      eq(workspaceAutomationRuns.signalId, workspaceAutomationSignals.id),
      eq(workspaceAutomationRuns.automationId, workspaceAutomationSignals.automationId),
    ))
    .leftJoin(workspaceAgentRuns, and(
      eq(workspaceAgentRuns.workspaceId, workspace.id),
      eq(workspaceAgentRuns.id, workspaceAutomationRuns.agentRunId),
    ))
    .where(and(
    eq(workspaceAutomationSignals.workspaceId, workspace.id),
    eq(workspaceAutomationSignals.triggerType, "monitor_condition"),
    inArray(workspaceAutomationSignals.automationId, automations.map((item) => item.id)),
  )).orderBy(desc(workspaceAutomationSignals.receivedAt), desc(workspaceAutomationSignals.id)).limit(500) : [];
  const monitorSignalsByAutomation = new Map<string, typeof monitorSignals>();
  for (const signal of monitorSignals) {
    if (!signal.automationId) continue;
    const current = monitorSignalsByAutomation.get(signal.automationId) ?? [];
    if (current.length < 5) current.push(signal);
    monitorSignalsByAutomation.set(signal.automationId, current);
  }
  const monitorCursors = automations.length ? await getDb().select({
    automationId: workspaceAutomationMonitorCursors.automationId,
    sourceId: workspaceAutomationMonitorCursors.sourceId,
    baselineVersion: workspaceAutomationMonitorCursors.baselineVersion,
    baselineCompletedAt: workspaceAutomationMonitorCursors.baselineCompletedAt,
    lastSignalAt: workspaceAutomationMonitorCursors.lastSignalAt,
    quietPeriodMinutes: workspaceAutomationMonitorCursors.quietPeriodMinutes,
    observedEntryCount: workspaceAutomationMonitorCursors.observedEntryCount,
    baselineEntryCount: workspaceAutomationMonitorCursors.baselineEntryCount,
    quietPeriodSuppressedCount: workspaceAutomationMonitorCursors.quietPeriodSuppressedCount,
    lastObservedAt: workspaceAutomationMonitorCursors.lastObservedAt,
    lastSuppressedAt: workspaceAutomationMonitorCursors.lastSuppressedAt,
  }).from(workspaceAutomationMonitorCursors).where(and(
    eq(workspaceAutomationMonitorCursors.workspaceId, workspace.id),
    inArray(workspaceAutomationMonitorCursors.automationId, automations.map((item) => item.id)),
  )) : [];
  const monitorCursorByAutomationAndSource = new Map(monitorCursors.map((cursor) => [`${cursor.automationId}:${cursor.sourceId}`, cursor]));
  const versions = automations.length ? await getDb().select({
    automationId: workspaceAutomationVersions.automationId,
    version: workspaceAutomationVersions.version,
    snapshot: workspaceAutomationVersions.snapshot,
  }).from(workspaceAutomationVersions).where(and(
    eq(workspaceAutomationVersions.workspaceId, workspace.id),
    inArray(workspaceAutomationVersions.automationId, automations.map((item) => item.id)),
  )) : [];
  const currentVersionByAutomation = new Map(versions.map((item) => [`${item.automationId}:${item.version}`, item.snapshot]));
  const automationsWithWorkflow = automations.map((item) => {
    const snapshot = currentVersionByAutomation.get(`${item.id}:${item.currentVersion}`);
    const workflow = snapshot && typeof snapshot === "object" && !Array.isArray(snapshot)
      && "workflow" in snapshot && snapshot.workflow && typeof snapshot.workflow === "object"
      ? snapshot.workflow : { version: 1, steps: [] };
    const allowedActionIds = snapshot && typeof snapshot === "object" && !Array.isArray(snapshot)
      && "allowedActionIds" in snapshot && Array.isArray(snapshot.allowedActionIds) ? snapshot.allowedActionIds : [];
    const config = item.triggerConfig as Record<string, unknown>;
    const isResearchMonitor = item.triggerType === "monitor_condition" && Number.isSafeInteger(config.sourceId);
    const configuredSourceId = Number(config.sourceId);
    const cursor = isResearchMonitor
      ? monitorCursorByAutomationAndSource.get(`${item.id}:${configuredSourceId}`)
      : undefined;
    const cursorIsCurrent = cursor?.baselineCompletedAt !== null && cursor?.baselineVersion === item.currentVersion;
    const effectiveQuietPeriodMinutes = cursorIsCurrent
      ? cursor.quietPeriodMinutes : Number(config.quietPeriodMinutes ?? 0);
    const effectiveLastSignalAt = cursorIsCurrent ? cursor.lastSignalAt : null;
    const quietPeriodEndsAt = effectiveLastSignalAt && effectiveQuietPeriodMinutes > 0
      ? new Date(effectiveLastSignalAt.getTime() + effectiveQuietPeriodMinutes * 60_000) : null;
    const monitorState = isResearchMonitor ? {
      sourceId: configuredSourceId,
      baselineStatus: cursor?.baselineCompletedAt && cursor.baselineVersion === item.currentVersion ? "established" : "awaiting_first_scan",
      baselineVersion: cursor?.baselineVersion ?? null,
      baselineCompletedAt: cursor?.baselineCompletedAt ?? null,
      lastSignalAt: effectiveLastSignalAt ?? null,
      quietPeriodMinutes: effectiveQuietPeriodMinutes,
      quietPeriodEndsAt,
      observedEntryCount: cursor?.observedEntryCount ?? 0,
      baselineEntryCount: cursor?.baselineEntryCount ?? 0,
      quietPeriodSuppressedCount: cursor?.quietPeriodSuppressedCount ?? 0,
      lastObservedAt: cursor?.lastObservedAt ?? null,
      lastSuppressedAt: cursorIsCurrent ? cursor?.lastSuppressedAt ?? null : null,
      recentSignals: (monitorSignalsByAutomation.get(item.id) ?? []).map((signal) => ({
        id: signal.id,
        title: typeof signal.payload.title === "string" ? signal.payload.title : "Research match detected",
        runId: typeof signal.payload.runId === "number" ? signal.payload.runId : null,
        receivedAt: signal.receivedAt,
        cursorReceivedAt: signal.cursorReceivedAt,
        status: signal.status,
        eventType: signal.eventType,
        reason: typeof signal.payload.reason === "string" ? signal.payload.reason : null,
        sourceId: typeof signal.payload.sourceId === "number" ? signal.payload.sourceId : null,
        externalId: typeof signal.payload.externalId === "string" ? signal.payload.externalId : null,
        contentHash: typeof signal.payload.contentHash === "string" ? signal.payload.contentHash : null,
        matched: typeof signal.payload.matched === "boolean" ? signal.payload.matched : signal.eventType === "monitor.condition_matched",
        correlationId: signal.correlationId,
        causationId: signal.causationId,
        dispatch: signal.dispatchId === null ? null : {
          id: signal.dispatchId, status: signal.dispatchStatus, attemptCount: signal.dispatchAttemptCount,
          maxAttempts: signal.dispatchMaxAttempts, lastErrorCode: signal.dispatchLastErrorCode,
          availableAt: signal.dispatchAvailableAt, claimedAt: signal.dispatchClaimedAt,
          dispatchedAt: signal.dispatchDispatchedAt, deadLetteredAt: signal.dispatchDeadLetteredAt,
        },
        execution: signal.automationRunId === null ? null : {
          automationRunId: signal.automationRunId, agentRunId: signal.agentRunId,
          status: signal.agentRunStatus, workflowRunId: signal.agentWorkflowRunId,
          errorCode: signal.agentRunErrorCode,
        },
      })),
    } : null;
    return { ...item, workflow, allowedActionIds, monitorState };
  });
  return NextResponse.json({
    automations: automationsWithWorkflow,
    signalCounts: Object.fromEntries(signals.map((signal) => [signal.status, Number(signal.count)])),
    workspaceControl: {
      enabled: workspaceControl?.enabled === true,
      updatedAt: workspaceControl?.updatedAt ?? null,
      reason: workspaceControl?.reason ?? null,
    },
    execution: {
      enabled: true,
      manual: { enabled: true },
      webhooks: { enabled: true, signature: "HMAC-SHA256", timestampToleranceSeconds: 300, maxPayloadBytes: 65536 },
      integrationEvents: { enabled: true, transport: "signed_webhook", eventAllowlistEnforced: true },
      monitors: { enabled: true, source: ["research_sources", "https_endpoint", "dns_records", "tls_certificate"], matchModes: ["any", "all"], cadence: "daily_worker" },
      schedules: { enabled: true, cadence: "daily_worker", modes: ["once", "recurring"], missedRunPolicies: ["run_once", "latest_due_slot", "skip"], maximumGracePeriodMinutes: 10080 },
      internalEvents: {
        enabled: true,
        deliveryCadence: "daily_cron",
        producers: ["content.created", "content.revised", "content.approved", "content.rejected", "content.revision_requested", "content.scheduled", "content.unscheduled", "research.ingested", "research.failed", "agent.run.succeeded", "agent.run.failed", "agent.run.cancelled", "publishing.succeeded", "publishing.retry_scheduled", "publishing.failed", "publishing.uncertain"],
      },
      unavailableTriggers: [],
      reason: "Manual, signed webhook, generic signed integration-event, one-time and recurring schedules, research, HTTPS, DNS record and TLS certificate monitors and internal lifecycle triggers are available. Webhook and integration deliveries attempt immediate dispatch; schedules, monitor matches and internal events use the daily worker/research-refresh cadence unless an external scheduler is configured. Recurring schedules use IANA timezone matching with UTC slot identity; missed runs follow each definition policy. Provider-native subscription handshakes and DNS and TLS monitors use bounded public-hostname inspection; provider-native subscription handshakes remain unimplemented.",
    },
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin", "editor"].includes(workspace.role)) {
    return NextResponse.json({ error: "Your workspace role cannot create automations." }, { status: 403 });
  }

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  if (!isRecord(body)) return NextResponse.json({ error: "An automation definition is required." }, { status: 400 });
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const description = typeof body.description === "string" ? body.description.trim() : "";
  const triggerType = typeof body.triggerType === "string" ? body.triggerType : "";
  const autonomy = typeof body.autonomy === "string" ? body.autonomy : "observe";
  const triggerConfig = validateTriggerConfig(triggerType, body.triggerConfig ?? {});
  const workflowResult = validateAutomationWorkflow(body.workflow ?? { version: 1, steps: [] }, autonomy as "observe" | "prepare");
  if (name.length < 2 || name.length > 100 || description.length > 2000) {
    return NextResponse.json({ error: "Name must be 2–100 characters and description at most 2,000 characters." }, { status: 400 });
  }
  if (!triggerTypes.has(triggerType) || !autonomyModes.has(autonomy) || !triggerConfig || !["observe", "prepare"].includes(autonomy) || !workflowResult.valid) {
    return NextResponse.json({ error: "The trigger configuration or autonomy policy is invalid." }, { status: 400 });
  }
  if (autonomy === "bounded_autonomous" || autonomy === "execute_approved") {
    return NextResponse.json({ error: "Execution autonomy is unavailable until an action catalog and approval evaluator are enabled. Choose observe or prepare." }, { status: 400 });
  }

  const result = await getDb().transaction(async (tx) => {
    const [automation] = await tx.insert(workspaceAutomations).values({
      workspaceId: workspace.id, createdBy: session.user.id, name, description,
      triggerType: triggerType as "manual" | "schedule" | "webhook" | "integration_event" | "monitor_condition" | "internal_event",
      triggerConfig, autonomy: autonomy as "observe" | "prepare" | "execute_approved" | "bounded_autonomous" | "restricted",
      allowedActionIds: workflowResult.allowedActionIds, status: "draft", currentVersion: 1,
    }).returning();
    if (!automation) throw new Error("automation_create_failed");
    const snapshot = {
      id: automation.id, workspaceId: workspace.id, version: 1, name, description,
      trigger: { type: triggerType, config: triggerConfig }, autonomy,
      allowedActionIds: workflowResult.allowedActionIds, workflow: workflowResult.value,
      policy: { externalWrites: "denied", approvalRequired: true },
      createdAt: automation.createdAt.toISOString(),
    };
    await tx.insert(workspaceAutomationVersions).values({
      workspaceId: workspace.id, automationId: automation.id, version: 1,
      snapshot, createdBy: session.user.id,
    });
    await tx.insert(activityEvents).values({
      workspaceId: workspace.id, actorUserId: session.user.id,
      eventType: "automation.created", entityType: "automation", entityId: automation.id,
      summary: "Automation definition created",
      metadata: { version: 1, triggerType, autonomy },
    });
    return automation;
  });
  return NextResponse.json({ automation: { ...result, workflow: workflowResult.value, allowedActionIds: workflowResult.allowedActionIds } }, { status: 201 });
}

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin", "editor"].includes(workspace.role)) {
    return NextResponse.json({ error: "Your workspace role cannot change automation state." }, { status: 403 });
  }
  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  if (!isRecord(body) || typeof body.id !== "string" || (body.operation !== "update_definition" && !statuses.has(String(body.status)))) {
    return NextResponse.json({ error: "A valid automation ID and lifecycle operation are required." }, { status: 400 });
  }
  if (body.operation === "update_definition") {
    const automationId = typeof body.id === "string" ? body.id : "";
    const expectedVersion = Number(body.expectedVersion);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const description = typeof body.description === "string" ? body.description.trim() : "";
    const triggerType = typeof body.triggerType === "string" ? body.triggerType : "";
    const autonomy = typeof body.autonomy === "string" ? body.autonomy : "observe";
    const triggerConfig = validateTriggerConfig(triggerType, body.triggerConfig ?? {});
    const workflowResult = validateAutomationWorkflow(body.workflow ?? { version: 1, steps: [] }, autonomy as "observe" | "prepare");
    if (!automationId || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1
      || name.length < 2 || name.length > 100 || description.length > 2000
      || !triggerTypes.has(triggerType) || !triggerConfig || !["observe", "prepare"].includes(autonomy)
      || !workflowResult.valid) {
      return NextResponse.json({ error: "The definition, workflow steps or expected version are invalid. Check action inputs and autonomy permissions.", workflowError: workflowResult.valid ? undefined : workflowResult.reason }, { status: 400 });
    }
    const result = await getDb().transaction(async (tx) => {
      const [current] = await tx.select().from(workspaceAutomations)
        .where(and(eq(workspaceAutomations.id, automationId), eq(workspaceAutomations.workspaceId, workspace.id)))
        .for("update").limit(1);
      if (!current) return { missing: true as const };
      if (current.currentVersion !== expectedVersion) return { conflict: true as const, currentVersion: current.currentVersion };
      if (current.status === "archived") return { conflict: true as const, currentVersion: current.currentVersion };
      const nextVersion = current.currentVersion + 1;
      const snapshot = {
        id: current.id, workspaceId: workspace.id, version: nextVersion, name, description,
        trigger: { type: triggerType, config: triggerConfig }, autonomy,
        allowedActionIds: workflowResult.allowedActionIds, workflow: workflowResult.value,
        policy: { externalWrites: "denied", approvalRequired: true },
        createdAt: new Date().toISOString(),
      };
      const [updated] = await tx.update(workspaceAutomations).set({
        name, description, triggerType: triggerType as "manual" | "schedule" | "webhook" | "integration_event" | "monitor_condition" | "internal_event",
        triggerConfig, autonomy: autonomy as "observe" | "prepare", allowedActionIds: workflowResult.allowedActionIds, currentVersion: nextVersion, updatedAt: new Date(),
      }).where(and(eq(workspaceAutomations.id, current.id), eq(workspaceAutomations.workspaceId, workspace.id), eq(workspaceAutomations.currentVersion, expectedVersion))).returning();
      if (!updated) return { conflict: true as const, currentVersion: current.currentVersion };
      await tx.insert(workspaceAutomationVersions).values({
        workspaceId: workspace.id, automationId: current.id, version: nextVersion, snapshot, createdBy: session.user.id,
      });
      await tx.insert(activityEvents).values({
        workspaceId: workspace.id, actorUserId: session.user.id, eventType: "automation.definition_updated",
        entityType: "automation", entityId: current.id, summary: "Automation definition version created",
        metadata: { fromVersion: expectedVersion, toVersion: nextVersion, triggerType, autonomy },
      });
      return { automation: updated };
    });
    if ("missing" in result) return NextResponse.json({ error: "Automation not found." }, { status: 404 });
    if ("conflict" in result) return NextResponse.json({ error: "This definition changed since it was loaded. Refresh before saving.", currentVersion: result.currentVersion }, { status: 409 });
    return NextResponse.json({ automation: { ...result.automation, workflow: workflowResult.value, allowedActionIds: workflowResult.allowedActionIds } });
  }

  const nextStatus = body.status as "draft" | "active" | "paused" | "archived";
  const result = await getDb().transaction(async (tx) => {
    const [current] = await tx.select().from(workspaceAutomations)
      .where(and(eq(workspaceAutomations.id, body.id as string), eq(workspaceAutomations.workspaceId, workspace.id)))
      .for("update").limit(1);
    if (!current) return null;
    const allowed = current.status === "draft" ? ["draft", "active", "archived"]
      : current.status === "active" ? ["active", "paused", "archived"]
      : current.status === "paused" ? ["paused", "active", "archived"] : ["archived"];
    if (!allowed.includes(nextStatus)) return { conflict: true as const };
    const [updated] = await tx.update(workspaceAutomations)
      .set({ status: nextStatus, updatedAt: new Date() })
      .where(and(eq(workspaceAutomations.id, current.id), eq(workspaceAutomations.workspaceId, workspace.id)))
      .returning();
    if (!updated) return null;
    await tx.insert(activityEvents).values({
      workspaceId: workspace.id, actorUserId: session.user.id,
      eventType: "automation.status_changed", entityType: "automation", entityId: current.id,
      summary: "Automation status changed",
      metadata: { from: current.status, to: nextStatus, version: current.currentVersion },
    });
    return { automation: updated };
  });
  if (!result) return NextResponse.json({ error: "Automation not found." }, { status: 404 });
  if ("conflict" in result) return NextResponse.json({ error: "This automation cannot transition to the requested state." }, { status: 409 });
  return NextResponse.json(result);
}
 THEN (${workspaceAutomationSignals.payload}->>'sourceId')::bigint END`),
    ))
    .leftJoin(workspaceAutomationDispatches, and(
      eq(workspaceAutomationDispatches.workspaceId, workspace.id),
      eq(workspaceAutomationDispatches.signalId, workspaceAutomationSignals.id),
      eq(workspaceAutomationDispatches.automationId, workspaceAutomationSignals.automationId),
    ))
    .leftJoin(workspaceAutomationRuns, and(
      eq(workspaceAutomationRuns.workspaceId, workspace.id),
      eq(workspaceAutomationRuns.signalId, workspaceAutomationSignals.id),
      eq(workspaceAutomationRuns.automationId, workspaceAutomationSignals.automationId),
    ))
    .leftJoin(workspaceAgentRuns, and(
      eq(workspaceAgentRuns.workspaceId, workspace.id),
      eq(workspaceAgentRuns.id, workspaceAutomationRuns.agentRunId),
    ))
    .where(and(
    eq(workspaceAutomationSignals.workspaceId, workspace.id),
    eq(workspaceAutomationSignals.triggerType, "monitor_condition"),
    inArray(workspaceAutomationSignals.automationId, automations.map((item) => item.id)),
  )).orderBy(desc(workspaceAutomationSignals.receivedAt), desc(workspaceAutomationSignals.id)).limit(500) : [];
  const monitorSignalsByAutomation = new Map<string, typeof monitorSignals>();
  for (const signal of monitorSignals) {
    if (!signal.automationId) continue;
    const current = monitorSignalsByAutomation.get(signal.automationId) ?? [];
    if (current.length < 5) current.push(signal);
    monitorSignalsByAutomation.set(signal.automationId, current);
  }
  const monitorCursors = automations.length ? await getDb().select({
    automationId: workspaceAutomationMonitorCursors.automationId,
    sourceId: workspaceAutomationMonitorCursors.sourceId,
    baselineVersion: workspaceAutomationMonitorCursors.baselineVersion,
    baselineCompletedAt: workspaceAutomationMonitorCursors.baselineCompletedAt,
    lastSignalAt: workspaceAutomationMonitorCursors.lastSignalAt,
    quietPeriodMinutes: workspaceAutomationMonitorCursors.quietPeriodMinutes,
    observedEntryCount: workspaceAutomationMonitorCursors.observedEntryCount,
    baselineEntryCount: workspaceAutomationMonitorCursors.baselineEntryCount,
    quietPeriodSuppressedCount: workspaceAutomationMonitorCursors.quietPeriodSuppressedCount,
    lastObservedAt: workspaceAutomationMonitorCursors.lastObservedAt,
    lastSuppressedAt: workspaceAutomationMonitorCursors.lastSuppressedAt,
  }).from(workspaceAutomationMonitorCursors).where(and(
    eq(workspaceAutomationMonitorCursors.workspaceId, workspace.id),
    inArray(workspaceAutomationMonitorCursors.automationId, automations.map((item) => item.id)),
  )) : [];
  const monitorCursorByAutomationAndSource = new Map(monitorCursors.map((cursor) => [`${cursor.automationId}:${cursor.sourceId}`, cursor]));
  const versions = automations.length ? await getDb().select({
    automationId: workspaceAutomationVersions.automationId,
    version: workspaceAutomationVersions.version,
    snapshot: workspaceAutomationVersions.snapshot,
  }).from(workspaceAutomationVersions).where(and(
    eq(workspaceAutomationVersions.workspaceId, workspace.id),
    inArray(workspaceAutomationVersions.automationId, automations.map((item) => item.id)),
  )) : [];
  const currentVersionByAutomation = new Map(versions.map((item) => [`${item.automationId}:${item.version}`, item.snapshot]));
  const automationsWithWorkflow = automations.map((item) => {
    const snapshot = currentVersionByAutomation.get(`${item.id}:${item.currentVersion}`);
    const workflow = snapshot && typeof snapshot === "object" && !Array.isArray(snapshot)
      && "workflow" in snapshot && snapshot.workflow && typeof snapshot.workflow === "object"
      ? snapshot.workflow : { version: 1, steps: [] };
    const allowedActionIds = snapshot && typeof snapshot === "object" && !Array.isArray(snapshot)
      && "allowedActionIds" in snapshot && Array.isArray(snapshot.allowedActionIds) ? snapshot.allowedActionIds : [];
    const config = item.triggerConfig as Record<string, unknown>;
    const isResearchMonitor = item.triggerType === "monitor_condition" && Number.isSafeInteger(config.sourceId);
    const configuredSourceId = Number(config.sourceId);
    const cursor = isResearchMonitor
      ? monitorCursorByAutomationAndSource.get(`${item.id}:${configuredSourceId}`)
      : undefined;
    const cursorIsCurrent = cursor?.baselineCompletedAt !== null && cursor?.baselineVersion === item.currentVersion;
    const effectiveQuietPeriodMinutes = cursorIsCurrent
      ? cursor.quietPeriodMinutes : Number(config.quietPeriodMinutes ?? 0);
    const effectiveLastSignalAt = cursorIsCurrent ? cursor.lastSignalAt : null;
    const quietPeriodEndsAt = effectiveLastSignalAt && effectiveQuietPeriodMinutes > 0
      ? new Date(effectiveLastSignalAt.getTime() + effectiveQuietPeriodMinutes * 60_000) : null;
    const monitorState = isResearchMonitor ? {
      sourceId: configuredSourceId,
      baselineStatus: cursor?.baselineCompletedAt && cursor.baselineVersion === item.currentVersion ? "established" : "awaiting_first_scan",
      baselineVersion: cursor?.baselineVersion ?? null,
      baselineCompletedAt: cursor?.baselineCompletedAt ?? null,
      lastSignalAt: effectiveLastSignalAt ?? null,
      quietPeriodMinutes: effectiveQuietPeriodMinutes,
      quietPeriodEndsAt,
      observedEntryCount: cursor?.observedEntryCount ?? 0,
      baselineEntryCount: cursor?.baselineEntryCount ?? 0,
      quietPeriodSuppressedCount: cursor?.quietPeriodSuppressedCount ?? 0,
      lastObservedAt: cursor?.lastObservedAt ?? null,
      lastSuppressedAt: cursorIsCurrent ? cursor?.lastSuppressedAt ?? null : null,
      recentSignals: (monitorSignalsByAutomation.get(item.id) ?? []).map((signal) => ({
        id: signal.id,
        title: typeof signal.payload.title === "string" ? signal.payload.title : "Research match detected",
        runId: typeof signal.payload.runId === "number" ? signal.payload.runId : null,
        receivedAt: signal.receivedAt,
        cursorReceivedAt: signal.cursorReceivedAt,
        status: signal.status,
        eventType: signal.eventType,
        reason: typeof signal.payload.reason === "string" ? signal.payload.reason : null,
        sourceId: typeof signal.payload.sourceId === "number" ? signal.payload.sourceId : null,
        externalId: typeof signal.payload.externalId === "string" ? signal.payload.externalId : null,
        contentHash: typeof signal.payload.contentHash === "string" ? signal.payload.contentHash : null,
        matched: typeof signal.payload.matched === "boolean" ? signal.payload.matched : signal.eventType === "monitor.condition_matched",
        correlationId: signal.correlationId,
        causationId: signal.causationId,
        dispatch: signal.dispatchId === null ? null : {
          id: signal.dispatchId, status: signal.dispatchStatus, attemptCount: signal.dispatchAttemptCount,
          maxAttempts: signal.dispatchMaxAttempts, lastErrorCode: signal.dispatchLastErrorCode,
          availableAt: signal.dispatchAvailableAt, claimedAt: signal.dispatchClaimedAt,
          dispatchedAt: signal.dispatchDispatchedAt, deadLetteredAt: signal.dispatchDeadLetteredAt,
        },
        execution: signal.automationRunId === null ? null : {
          automationRunId: signal.automationRunId, agentRunId: signal.agentRunId,
          status: signal.agentRunStatus, workflowRunId: signal.agentWorkflowRunId,
          errorCode: signal.agentRunErrorCode,
        },
      })),
    } : null;
    return { ...item, workflow, allowedActionIds, monitorState };
  });
  return NextResponse.json({
    automations: automationsWithWorkflow,
    signalCounts: Object.fromEntries(signals.map((signal) => [signal.status, Number(signal.count)])),
    workspaceControl: {
      enabled: workspaceControl?.enabled === true,
      updatedAt: workspaceControl?.updatedAt ?? null,
      reason: workspaceControl?.reason ?? null,
    },
    execution: {
      enabled: true,
      manual: { enabled: true },
      webhooks: { enabled: true, signature: "HMAC-SHA256", timestampToleranceSeconds: 300, maxPayloadBytes: 65536 },
      integrationEvents: { enabled: true, transport: "signed_webhook", eventAllowlistEnforced: true },
      monitors: { enabled: true, source: ["research_sources", "https_endpoint", "dns_records", "tls_certificate"], matchModes: ["any", "all"], cadence: "daily_worker" },
      schedules: { enabled: true, cadence: "daily_worker", modes: ["once", "recurring"], missedRunPolicies: ["run_once", "latest_due_slot", "skip"], maximumGracePeriodMinutes: 10080 },
      internalEvents: {
        enabled: true,
        deliveryCadence: "daily_cron",
        producers: ["content.created", "content.revised", "content.approved", "content.rejected", "content.revision_requested", "content.scheduled", "content.unscheduled", "research.ingested", "research.failed", "agent.run.succeeded", "agent.run.failed", "agent.run.cancelled", "publishing.succeeded", "publishing.retry_scheduled", "publishing.failed", "publishing.uncertain"],
      },
      unavailableTriggers: [],
      reason: "Manual, signed webhook, generic signed integration-event, one-time and recurring schedules, research, HTTPS, DNS record and TLS certificate monitors and internal lifecycle triggers are available. Webhook and integration deliveries attempt immediate dispatch; schedules, monitor matches and internal events use the daily worker/research-refresh cadence unless an external scheduler is configured. Recurring schedules use IANA timezone matching with UTC slot identity; missed runs follow each definition policy. Provider-native subscription handshakes and DNS and TLS monitors use bounded public-hostname inspection; provider-native subscription handshakes remain unimplemented.",
    },
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin", "editor"].includes(workspace.role)) {
    return NextResponse.json({ error: "Your workspace role cannot create automations." }, { status: 403 });
  }

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  if (!isRecord(body)) return NextResponse.json({ error: "An automation definition is required." }, { status: 400 });
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const description = typeof body.description === "string" ? body.description.trim() : "";
  const triggerType = typeof body.triggerType === "string" ? body.triggerType : "";
  const autonomy = typeof body.autonomy === "string" ? body.autonomy : "observe";
  const triggerConfig = validateTriggerConfig(triggerType, body.triggerConfig ?? {});
  const workflowResult = validateAutomationWorkflow(body.workflow ?? { version: 1, steps: [] }, autonomy as "observe" | "prepare");
  if (name.length < 2 || name.length > 100 || description.length > 2000) {
    return NextResponse.json({ error: "Name must be 2–100 characters and description at most 2,000 characters." }, { status: 400 });
  }
  if (!triggerTypes.has(triggerType) || !autonomyModes.has(autonomy) || !triggerConfig || !["observe", "prepare"].includes(autonomy) || !workflowResult.valid) {
    return NextResponse.json({ error: "The trigger configuration or autonomy policy is invalid." }, { status: 400 });
  }
  if (autonomy === "bounded_autonomous" || autonomy === "execute_approved") {
    return NextResponse.json({ error: "Execution autonomy is unavailable until an action catalog and approval evaluator are enabled. Choose observe or prepare." }, { status: 400 });
  }

  const result = await getDb().transaction(async (tx) => {
    const [automation] = await tx.insert(workspaceAutomations).values({
      workspaceId: workspace.id, createdBy: session.user.id, name, description,
      triggerType: triggerType as "manual" | "schedule" | "webhook" | "integration_event" | "monitor_condition" | "internal_event",
      triggerConfig, autonomy: autonomy as "observe" | "prepare" | "execute_approved" | "bounded_autonomous" | "restricted",
      allowedActionIds: workflowResult.allowedActionIds, status: "draft", currentVersion: 1,
    }).returning();
    if (!automation) throw new Error("automation_create_failed");
    const snapshot = {
      id: automation.id, workspaceId: workspace.id, version: 1, name, description,
      trigger: { type: triggerType, config: triggerConfig }, autonomy,
      allowedActionIds: workflowResult.allowedActionIds, workflow: workflowResult.value,
      policy: { externalWrites: "denied", approvalRequired: true },
      createdAt: automation.createdAt.toISOString(),
    };
    await tx.insert(workspaceAutomationVersions).values({
      workspaceId: workspace.id, automationId: automation.id, version: 1,
      snapshot, createdBy: session.user.id,
    });
    await tx.insert(activityEvents).values({
      workspaceId: workspace.id, actorUserId: session.user.id,
      eventType: "automation.created", entityType: "automation", entityId: automation.id,
      summary: "Automation definition created",
      metadata: { version: 1, triggerType, autonomy },
    });
    return automation;
  });
  return NextResponse.json({ automation: { ...result, workflow: workflowResult.value, allowedActionIds: workflowResult.allowedActionIds } }, { status: 201 });
}

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin", "editor"].includes(workspace.role)) {
    return NextResponse.json({ error: "Your workspace role cannot change automation state." }, { status: 403 });
  }
  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  if (!isRecord(body) || typeof body.id !== "string" || (body.operation !== "update_definition" && !statuses.has(String(body.status)))) {
    return NextResponse.json({ error: "A valid automation ID and lifecycle operation are required." }, { status: 400 });
  }
  if (body.operation === "update_definition") {
    const automationId = typeof body.id === "string" ? body.id : "";
    const expectedVersion = Number(body.expectedVersion);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const description = typeof body.description === "string" ? body.description.trim() : "";
    const triggerType = typeof body.triggerType === "string" ? body.triggerType : "";
    const autonomy = typeof body.autonomy === "string" ? body.autonomy : "observe";
    const triggerConfig = validateTriggerConfig(triggerType, body.triggerConfig ?? {});
    const workflowResult = validateAutomationWorkflow(body.workflow ?? { version: 1, steps: [] }, autonomy as "observe" | "prepare");
    if (!automationId || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1
      || name.length < 2 || name.length > 100 || description.length > 2000
      || !triggerTypes.has(triggerType) || !triggerConfig || !["observe", "prepare"].includes(autonomy)
      || !workflowResult.valid) {
      return NextResponse.json({ error: "The definition, workflow steps or expected version are invalid. Check action inputs and autonomy permissions.", workflowError: workflowResult.valid ? undefined : workflowResult.reason }, { status: 400 });
    }
    const result = await getDb().transaction(async (tx) => {
      const [current] = await tx.select().from(workspaceAutomations)
        .where(and(eq(workspaceAutomations.id, automationId), eq(workspaceAutomations.workspaceId, workspace.id)))
        .for("update").limit(1);
      if (!current) return { missing: true as const };
      if (current.currentVersion !== expectedVersion) return { conflict: true as const, currentVersion: current.currentVersion };
      if (current.status === "archived") return { conflict: true as const, currentVersion: current.currentVersion };
      const nextVersion = current.currentVersion + 1;
      const snapshot = {
        id: current.id, workspaceId: workspace.id, version: nextVersion, name, description,
        trigger: { type: triggerType, config: triggerConfig }, autonomy,
        allowedActionIds: workflowResult.allowedActionIds, workflow: workflowResult.value,
        policy: { externalWrites: "denied", approvalRequired: true },
        createdAt: new Date().toISOString(),
      };
      const [updated] = await tx.update(workspaceAutomations).set({
        name, description, triggerType: triggerType as "manual" | "schedule" | "webhook" | "integration_event" | "monitor_condition" | "internal_event",
        triggerConfig, autonomy: autonomy as "observe" | "prepare", allowedActionIds: workflowResult.allowedActionIds, currentVersion: nextVersion, updatedAt: new Date(),
      }).where(and(eq(workspaceAutomations.id, current.id), eq(workspaceAutomations.workspaceId, workspace.id), eq(workspaceAutomations.currentVersion, expectedVersion))).returning();
      if (!updated) return { conflict: true as const, currentVersion: current.currentVersion };
      await tx.insert(workspaceAutomationVersions).values({
        workspaceId: workspace.id, automationId: current.id, version: nextVersion, snapshot, createdBy: session.user.id,
      });
      await tx.insert(activityEvents).values({
        workspaceId: workspace.id, actorUserId: session.user.id, eventType: "automation.definition_updated",
        entityType: "automation", entityId: current.id, summary: "Automation definition version created",
        metadata: { fromVersion: expectedVersion, toVersion: nextVersion, triggerType, autonomy },
      });
      return { automation: updated };
    });
    if ("missing" in result) return NextResponse.json({ error: "Automation not found." }, { status: 404 });
    if ("conflict" in result) return NextResponse.json({ error: "This definition changed since it was loaded. Refresh before saving.", currentVersion: result.currentVersion }, { status: 409 });
    return NextResponse.json({ automation: { ...result.automation, workflow: workflowResult.value, allowedActionIds: workflowResult.allowedActionIds } });
  }

  const nextStatus = body.status as "draft" | "active" | "paused" | "archived";
  const result = await getDb().transaction(async (tx) => {
    const [current] = await tx.select().from(workspaceAutomations)
      .where(and(eq(workspaceAutomations.id, body.id as string), eq(workspaceAutomations.workspaceId, workspace.id)))
      .for("update").limit(1);
    if (!current) return null;
    const allowed = current.status === "draft" ? ["draft", "active", "archived"]
      : current.status === "active" ? ["active", "paused", "archived"]
      : current.status === "paused" ? ["paused", "active", "archived"] : ["archived"];
    if (!allowed.includes(nextStatus)) return { conflict: true as const };
    const [updated] = await tx.update(workspaceAutomations)
      .set({ status: nextStatus, updatedAt: new Date() })
      .where(and(eq(workspaceAutomations.id, current.id), eq(workspaceAutomations.workspaceId, workspace.id)))
      .returning();
    if (!updated) return null;
    await tx.insert(activityEvents).values({
      workspaceId: workspace.id, actorUserId: session.user.id,
      eventType: "automation.status_changed", entityType: "automation", entityId: current.id,
      summary: "Automation status changed",
      metadata: { from: current.status, to: nextStatus, version: current.currentVersion },
    });
    return { automation: updated };
  });
  if (!result) return NextResponse.json({ error: "Automation not found." }, { status: 404 });
  if ("conflict" in result) return NextResponse.json({ error: "This automation cannot transition to the requested state." }, { status: 409 });
  return NextResponse.json(result);
}
