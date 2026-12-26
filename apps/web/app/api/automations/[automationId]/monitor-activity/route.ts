import { and, desc, eq, lt, or, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { researchRuns, workspaceAgentRuns, workspaceAutomationDispatches, workspaceAutomationRuns, workspaceAutomationSignals, workspaceAutomations } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PAGE_SIZE = 25;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type RouteContext = { params: Promise<{ automationId: string }> };

function parseCursor(request: Request) {
  const url = new URL(request.url);
  const before = url.searchParams.get("before");
  const beforeId = url.searchParams.get("beforeId");
  if (before === null && beforeId === null) return { cursor: null, error: null };
  if (!before || !beforeId || !UUID_PATTERN.test(beforeId)) {
    return { cursor: null, error: "Invalid activity cursor." };
  }
  const timestamp = before.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(?:Z|([+-])(\d{2})(?::?(\d{2}))?)$/i);
  if (before.length > 64 || !timestamp || !Number.isFinite(Date.parse(before))) {
    return { cursor: null, error: "Invalid activity cursor." };
  }
  const [, year, month, day, hour, minute, second, , , offsetHour, offsetMinute] = timestamp;
  const calendarDate = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  const validCalendarDate = calendarDate.getUTCFullYear() === Number(year)
    && calendarDate.getUTCMonth() === Number(month) - 1
    && calendarDate.getUTCDate() === Number(day);
  const validClockTime = Number(hour) <= 23 && Number(minute) <= 59 && Number(second) <= 59;
  const validOffset = offsetHour === undefined || (Number(offsetHour) <= 14
    && Number(offsetMinute ?? 0) <= 59 && (Number(offsetHour) < 14 || Number(offsetMinute ?? 0) === 0));
  if (!validCalendarDate || !validClockTime || !validOffset) {
    return { cursor: null, error: "Invalid activity cursor." };
  }
  // Keep the database timestamp as text: converting it to Date would discard
  // PostgreSQL microseconds and could skip events sharing the same millisecond.
  return { cursor: { receivedAt: before, id: beforeId }, error: null };
}

export async function GET(request: Request, context: RouteContext) {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { automationId } = await context.params;
  if (!UUID_PATTERN.test(automationId)) {
    return NextResponse.json({ error: "Invalid automation ID." }, { status: 400 });
  }
  const parsed = parseCursor(request);
  if (parsed.error) return NextResponse.json({ error: parsed.error }, { status: 400 });

  const workspace = await ensurePersonalWorkspace(session.user.id);
  const [automation] = await getDb().select({
    id: workspaceAutomations.id,
    triggerType: workspaceAutomations.triggerType,
    triggerConfig: workspaceAutomations.triggerConfig,
  }).from(workspaceAutomations).where(and(
    eq(workspaceAutomations.id, automationId),
    eq(workspaceAutomations.workspaceId, workspace.id),
  )).limit(1);

  const triggerConfig = automation?.triggerConfig;
  const isResearchMonitor = triggerConfig !== null && typeof triggerConfig === "object"
    && !Array.isArray(triggerConfig) && Number.isSafeInteger((triggerConfig as Record<string, unknown>).sourceId);
  if (!automation || automation.triggerType !== "monitor_condition" || !isResearchMonitor) {
    return NextResponse.json({ error: "Research monitor not found." }, { status: 404 });
  }

  const conditions = [
    eq(workspaceAutomationSignals.workspaceId, workspace.id),
    eq(workspaceAutomationSignals.automationId, automation.id),
    eq(workspaceAutomationSignals.triggerType, "monitor_condition"),
  ];
  if (parsed.cursor) {
    conditions.push(or(
      sql`${workspaceAutomationSignals.receivedAt} < ${parsed.cursor.receivedAt}::timestamptz`,
      and(
        sql`${workspaceAutomationSignals.receivedAt} = ${parsed.cursor.receivedAt}::timestamptz`,
        lt(workspaceAutomationSignals.id, parsed.cursor.id),
      ),
    )!);
  }

  const rows = await getDb().select({
    id: workspaceAutomationSignals.id,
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
      eq(workspaceAutomationDispatches.automationId, automation.id),
    ))
    .leftJoin(workspaceAutomationRuns, and(
      eq(workspaceAutomationRuns.workspaceId, workspace.id),
      eq(workspaceAutomationRuns.signalId, workspaceAutomationSignals.id),
      eq(workspaceAutomationRuns.automationId, automation.id),
    ))
    .leftJoin(workspaceAgentRuns, and(
      eq(workspaceAgentRuns.workspaceId, workspace.id),
      eq(workspaceAgentRuns.id, workspaceAutomationRuns.agentRunId),
    ))
    .where(and(...conditions))
    .orderBy(desc(workspaceAutomationSignals.receivedAt), desc(workspaceAutomationSignals.id))
    .limit(PAGE_SIZE + 1);

  const hasMore = rows.length > PAGE_SIZE;
  const events = rows.slice(0, PAGE_SIZE);
  const last = events.at(-1);
  return NextResponse.json({
    events: events.map((signal) => ({
      id: signal.id,
      title: typeof signal.payload.title === "string" ? signal.payload.title.slice(0, 300) : "Research match detected",
      runId: typeof signal.payload.runId === "number" ? signal.payload.runId : null,
      receivedAt: signal.receivedAt,
      cursorReceivedAt: signal.cursorReceivedAt,
      status: signal.status,
      eventType: signal.eventType,
      reason: typeof signal.payload.reason === "string" ? signal.payload.reason.slice(0, 160) : null,
      sourceId: typeof signal.payload.sourceId === "number" ? signal.payload.sourceId : null,
      externalId: typeof signal.payload.externalId === "string" ? signal.payload.externalId.slice(0, 500) : null,
      contentHash: typeof signal.payload.contentHash === "string" ? signal.payload.contentHash.slice(0, 128) : null,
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
    nextCursor: hasMore && last ? { before: last.cursorReceivedAt, beforeId: last.id } : null,
    hasMore,
  });
}
 THEN (${workspaceAutomationSignals.payload}->>'runId')::bigint END`),
      eq(researchRuns.sourceId, sql<number>`CASE WHEN ${workspaceAutomationSignals.payload}->>'sourceId' ~ '^[0-9]{1,18}      eq(workspaceAutomationDispatches.workspaceId, workspace.id),
      eq(workspaceAutomationDispatches.signalId, workspaceAutomationSignals.id),
      eq(workspaceAutomationDispatches.automationId, automation.id),
    ))
    .leftJoin(workspaceAutomationRuns, and(
      eq(workspaceAutomationRuns.workspaceId, workspace.id),
      eq(workspaceAutomationRuns.signalId, workspaceAutomationSignals.id),
      eq(workspaceAutomationRuns.automationId, automation.id),
    ))
    .leftJoin(workspaceAgentRuns, and(
      eq(workspaceAgentRuns.workspaceId, workspace.id),
      eq(workspaceAgentRuns.id, workspaceAutomationRuns.agentRunId),
    ))
    .where(and(...conditions))
    .orderBy(desc(workspaceAutomationSignals.receivedAt), desc(workspaceAutomationSignals.id))
    .limit(PAGE_SIZE + 1);

  const hasMore = rows.length > PAGE_SIZE;
  const events = rows.slice(0, PAGE_SIZE);
  const last = events.at(-1);
  return NextResponse.json({
    events: events.map((signal) => ({
      id: signal.id,
      title: typeof signal.payload.title === "string" ? signal.payload.title.slice(0, 300) : "Research match detected",
      runId: typeof signal.payload.runId === "number" ? signal.payload.runId : null,
      receivedAt: signal.receivedAt,
      cursorReceivedAt: signal.cursorReceivedAt,
      status: signal.status,
      eventType: signal.eventType,
      reason: typeof signal.payload.reason === "string" ? signal.payload.reason.slice(0, 160) : null,
      sourceId: typeof signal.payload.sourceId === "number" ? signal.payload.sourceId : null,
      externalId: typeof signal.payload.externalId === "string" ? signal.payload.externalId.slice(0, 500) : null,
      contentHash: typeof signal.payload.contentHash === "string" ? signal.payload.contentHash.slice(0, 128) : null,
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
    nextCursor: hasMore && last ? { before: last.cursorReceivedAt, beforeId: last.id } : null,
    hasMore,
  });
}
 THEN (${workspaceAutomationSignals.payload}->>'sourceId')::bigint END`),
    ))
    .leftJoin(workspaceAutomationDispatches, and(
      eq(workspaceAutomationDispatches.workspaceId, workspace.id),
      eq(workspaceAutomationDispatches.signalId, workspaceAutomationSignals.id),
      eq(workspaceAutomationDispatches.automationId, automation.id),
    ))
    .leftJoin(workspaceAutomationRuns, and(
      eq(workspaceAutomationRuns.workspaceId, workspace.id),
      eq(workspaceAutomationRuns.signalId, workspaceAutomationSignals.id),
      eq(workspaceAutomationRuns.automationId, automation.id),
    ))
    .leftJoin(workspaceAgentRuns, and(
      eq(workspaceAgentRuns.workspaceId, workspace.id),
      eq(workspaceAgentRuns.id, workspaceAutomationRuns.agentRunId),
    ))
    .where(and(...conditions))
    .orderBy(desc(workspaceAutomationSignals.receivedAt), desc(workspaceAutomationSignals.id))
    .limit(PAGE_SIZE + 1);

  const hasMore = rows.length > PAGE_SIZE;
  const events = rows.slice(0, PAGE_SIZE);
  const last = events.at(-1);
  return NextResponse.json({
    events: events.map((signal) => ({
      id: signal.id,
      title: typeof signal.payload.title === "string" ? signal.payload.title.slice(0, 300) : "Research match detected",
      runId: typeof signal.payload.runId === "number" ? signal.payload.runId : null,
      receivedAt: signal.receivedAt,
      cursorReceivedAt: signal.cursorReceivedAt,
      status: signal.status,
      eventType: signal.eventType,
      reason: typeof signal.payload.reason === "string" ? signal.payload.reason.slice(0, 160) : null,
      sourceId: typeof signal.payload.sourceId === "number" ? signal.payload.sourceId : null,
      externalId: typeof signal.payload.externalId === "string" ? signal.payload.externalId.slice(0, 500) : null,
      contentHash: typeof signal.payload.contentHash === "string" ? signal.payload.contentHash.slice(0, 128) : null,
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
    nextCursor: hasMore && last ? { before: last.cursorReceivedAt, beforeId: last.id } : null,
    hasMore,
  });
}
