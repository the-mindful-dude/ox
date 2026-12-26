import { and, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { activityEvents, researchRuns, workspaceAgentRunEvents, workspaceAgentRuns, workspaceAutomationDispatchAttempts, workspaceAutomationDispatches, workspaceAutomationRuns, workspaceAutomationSignals, workspaceAutomations } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { elapsedMilliseconds } from "@/lib/agent/automation-monitor-timing";
import { summarizeDispatchAttemptTrajectory } from "@/lib/agent/automation-dispatch-trajectory";
import { attributeDispatchFailure } from "@/lib/agent/automation-dispatch-failure-attribution";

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
    dispatchId: workspaceAutomationDispatches.id,
    dispatchStatus: workspaceAutomationDispatches.status,
    dispatchAttemptCount: workspaceAutomationDispatches.attemptCount,
    dispatchMaxAttempts: workspaceAutomationDispatches.maxAttempts,
    dispatchLastErrorCode: workspaceAutomationDispatches.lastErrorCode,
    dispatchAvailableAt: workspaceAutomationDispatches.availableAt,
    dispatchClaimedAt: workspaceAutomationDispatches.claimedAt,
    dispatchDispatchedAt: workspaceAutomationDispatches.dispatchedAt,
    dispatchDeadLetteredAt: workspaceAutomationDispatches.deadLetteredAt,
    dispatchCreatedAt: workspaceAutomationDispatches.createdAt,
    dispatchUpdatedAt: workspaceAutomationDispatches.updatedAt,
    automationRunId: workspaceAutomationRuns.id,
    automationRunCreatedAt: workspaceAutomationRuns.createdAt,
    agentRunId: workspaceAutomationRuns.agentRunId,
    agentRunStatus: workspaceAgentRuns.status,
    agentWorkflowRunId: workspaceAgentRuns.workflowRunId,
    agentRunErrorCode: workspaceAgentRuns.errorCode,
    agentRunResultSummary: workspaceAgentRuns.resultSummary,
    agentRunAttemptCount: workspaceAgentRuns.attemptCount,
    agentRunMaxAttempts: workspaceAgentRuns.maxAttempts,
    agentRunTraceId: workspaceAgentRuns.traceId,
    agentRunStartedAt: workspaceAgentRuns.startedAt,
    agentRunFinishedAt: workspaceAgentRuns.finishedAt,
  }).from(workspaceAutomationSignals)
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

  const ingestionRunIds = [...new Set(rows.flatMap((signal) =>
    typeof signal.payload.runId === "number" && Number.isSafeInteger(signal.payload.runId) ? [signal.payload.runId] : [],
  ))];
  const ingestionRuns = ingestionRunIds.length ? await getDb().select({
    id: researchRuns.id, sourceId: researchRuns.sourceId, status: researchRuns.status,
    itemsFound: researchRuns.itemsFound, errorCode: researchRuns.errorCode,
    startedAt: researchRuns.startedAt, finishedAt: researchRuns.finishedAt, workflowRunId: researchRuns.workflowRunId,
  }).from(researchRuns).where(and(
    eq(researchRuns.workspaceId, workspace.id),
    inArray(researchRuns.id, ingestionRunIds),
  )) : [];
  const ingestionRunByKey = new Map(ingestionRuns.map((run) => [`${run.sourceId}:${run.id}`, run]));
  const dispatchIds = [...new Set(rows.flatMap((signal) => signal.dispatchId === null ? [] : [signal.dispatchId]))];
  const dispatchAttempts = dispatchIds.length ? await getDb().select({
    id: workspaceAutomationDispatchAttempts.id,
    dispatchId: workspaceAutomationDispatchAttempts.dispatchId,
    attemptNumber: workspaceAutomationDispatchAttempts.attemptNumber,
    budgetAttemptNumber: workspaceAutomationDispatchAttempts.budgetAttemptNumber,
    status: workspaceAutomationDispatchAttempts.status,
    startedAt: workspaceAutomationDispatchAttempts.startedAt,
    completedAt: workspaceAutomationDispatchAttempts.completedAt,
    durationMs: workspaceAutomationDispatchAttempts.durationMs,
    errorCode: workspaceAutomationDispatchAttempts.errorCode,
    workflowRunId: workspaceAutomationDispatchAttempts.workflowRunId,
    agentRunId: workspaceAutomationDispatchAttempts.agentRunId,
    retryAvailableAt: workspaceAutomationDispatchAttempts.retryAvailableAt,
  }).from(workspaceAutomationDispatchAttempts).where(and(
    eq(workspaceAutomationDispatchAttempts.workspaceId, workspace.id),
    sql`${workspaceAutomationDispatchAttempts.id} IN (
      SELECT id FROM (
        SELECT id, row_number() OVER (PARTITION BY dispatch_id ORDER BY attempt_number DESC, id DESC) AS attempt_rank
        FROM workspace_automation_dispatch_attempts
        WHERE workspace_id = ${workspace.id}
          AND dispatch_id IN (${sql.join(dispatchIds.map((id) => sql`${id}`), sql`, `)})
      ) ranked_attempts WHERE attempt_rank <= 8
    )`,
  )).orderBy(desc(workspaceAutomationDispatchAttempts.dispatchId), desc(workspaceAutomationDispatchAttempts.attemptNumber), desc(workspaceAutomationDispatchAttempts.id)) : [];
  const replayEvents = dispatchIds.length ? await getDb().select({
    id: activityEvents.id,
    entityId: activityEvents.entityId,
    actorUserId: activityEvents.actorUserId,
    actorNameSnapshot: activityEvents.actorNameSnapshot,
    metadata: activityEvents.metadata,
    createdAt: activityEvents.createdAt,
  }).from(activityEvents).where(and(
    eq(activityEvents.workspaceId, workspace.id),
    eq(activityEvents.eventType, "automation.dispatch.replayed"),
    eq(activityEvents.entityType, "automation_dispatch"),
    inArray(activityEvents.entityId, dispatchIds.map(String)),
  )).orderBy(activityEvents.createdAt, activityEvents.id) : [];
  const replayEventsByDispatch = new Map<number, typeof replayEvents>();
  for (const event of replayEvents) {
    const dispatchId = Number(event.entityId);
    const existing = replayEventsByDispatch.get(dispatchId) ?? [];
    existing.push(event);
    replayEventsByDispatch.set(dispatchId, existing);
  }
  const attemptsByDispatch = new Map<number, typeof dispatchAttempts>();
  for (const attempt of dispatchAttempts) {
    const existing = attemptsByDispatch.get(attempt.dispatchId) ?? [];
    if (existing.length < 8) existing.push(attempt);
    attemptsByDispatch.set(attempt.dispatchId, existing);
  }

  const agentRunIds = [...new Set(rows.flatMap((signal) =>
    signal.agentRunId === null ? [] : [signal.agentRunId],
  ))];
  const agentEvents = agentRunIds.length ? await getDb().select({
    runId: workspaceAgentRunEvents.runId,
    sequence: workspaceAgentRunEvents.sequence,
    eventType: workspaceAgentRunEvents.eventType,
    payload: workspaceAgentRunEvents.payload,
    createdAt: workspaceAgentRunEvents.createdAt,
  }).from(workspaceAgentRunEvents).where(and(
    eq(workspaceAgentRunEvents.workspaceId, workspace.id),
    sql`${workspaceAgentRunEvents.id} IN (
      SELECT id FROM (
        SELECT id, row_number() OVER (PARTITION BY run_id ORDER BY sequence DESC) AS event_rank
        FROM workspace_agent_run_events
        WHERE workspace_id = ${workspace.id}
          AND run_id IN (${sql.join(agentRunIds.map((id) => sql`${id}`), sql`, `)})
      ) ranked_agent_events WHERE event_rank <= 100
    )`,
  )).orderBy(workspaceAgentRunEvents.runId, workspaceAgentRunEvents.sequence) : [];
  const agentEventsByRun = new Map<number, typeof agentEvents>();
  for (const event of agentEvents) {
    const current = agentEventsByRun.get(event.runId) ?? [];
    current.push(event);
    agentEventsByRun.set(event.runId, current);
  }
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
      automationVersion: Number.isSafeInteger(signal.payload.automationVersion) ? Number(signal.payload.automationVersion) : null,
      reason: typeof signal.payload.reason === "string" ? signal.payload.reason.slice(0, 160) : null,
      sourceId: typeof signal.payload.sourceId === "number" ? signal.payload.sourceId : null,
      externalId: typeof signal.payload.externalId === "string" ? signal.payload.externalId.slice(0, 500) : null,
      contentHash: typeof signal.payload.contentHash === "string" ? signal.payload.contentHash.slice(0, 128) : null,
      matched: typeof signal.payload.matched === "boolean" ? signal.payload.matched : signal.eventType === "monitor.condition_matched",
      correlationId: signal.correlationId,
      causationId: signal.causationId,
      ingestion: typeof signal.payload.runId === "number" && typeof signal.payload.sourceId === "number"
        ? (() => { const run = ingestionRunByKey.get(`${signal.payload.sourceId}:${signal.payload.runId}`); return run ? { id: run.id, status: run.status, itemsFound: run.itemsFound, errorCode: run.errorCode, startedAt: run.startedAt, finishedAt: run.finishedAt, workflowRunId: run.workflowRunId } : null; })()
        : null,
      dispatch: signal.dispatchId === null ? null : {
        id: signal.dispatchId, status: signal.dispatchStatus, attemptCount: signal.dispatchAttemptCount,
        maxAttempts: signal.dispatchMaxAttempts, lastErrorCode: signal.dispatchLastErrorCode,
        availableAt: signal.dispatchAvailableAt, claimedAt: signal.dispatchClaimedAt,
        dispatchedAt: signal.dispatchDispatchedAt, deadLetteredAt: signal.dispatchDeadLetteredAt,
        createdAt: signal.dispatchCreatedAt, updatedAt: signal.dispatchUpdatedAt,
        attemptTrajectory: summarizeDispatchAttemptTrajectory(attemptsByDispatch.get(signal.dispatchId) ?? []),
        failureAttribution: attributeDispatchFailure(signal.dispatchLastErrorCode),
        attempts: (attemptsByDispatch.get(signal.dispatchId) ?? []).map((attempt) => ({
          id: attempt.id,
          number: attempt.attemptNumber,
          budgetNumber: attempt.budgetAttemptNumber,
          status: attempt.status,
          startedAt: attempt.startedAt,
          completedAt: attempt.completedAt,
          durationMs: attempt.durationMs,
          errorCode: attempt.errorCode,
          failureAttribution: attributeDispatchFailure(attempt.errorCode),
          workflowRunId: attempt.workflowRunId,
          agentRunId: attempt.agentRunId,
          retryAvailableAt: attempt.retryAvailableAt,
        })),
      },
      execution: signal.automationRunId === null ? null : {
        automationRunId: signal.automationRunId, automationRunCreatedAt: signal.automationRunCreatedAt,
        agentRunId: signal.agentRunId, status: signal.agentRunStatus,
        workflowRunId: signal.agentWorkflowRunId, errorCode: signal.agentRunErrorCode,
        failureAttribution: attributeDispatchFailure(signal.agentRunErrorCode),
        resultSummary: typeof signal.agentRunResultSummary === "string" ? signal.agentRunResultSummary.slice(0, 500) : null,
        attemptCount: signal.agentRunAttemptCount, maxAttempts: signal.agentRunMaxAttempts,
        traceId: signal.agentRunTraceId, startedAt: signal.agentRunStartedAt,
        finishedAt: signal.agentRunFinishedAt,
        durationMs: signal.agentRunStartedAt && signal.agentRunFinishedAt
          ? Math.max(0, signal.agentRunFinishedAt.getTime() - signal.agentRunStartedAt.getTime()) : null,
      },
      timeline: (() => {
        const items: Array<{ key: string; kind: string; label: string; at: Date; detail: string | null; durationMs: number | null; sequence: number }> = [];
        const add = (
          key: string, kind: string, label: string, at: Date | null,
          detail: string | null = null, sequence = 0, durationMs: number | null = null,
        ) => {
          if (at instanceof Date && Number.isFinite(at.getTime())) {
            items.push({ key, kind, label, at, detail, durationMs, sequence });
          }
        };
        const signalReason = typeof signal.payload.reason === "string" ? signal.payload.reason : null;
        const signalMatched = signal.payload.matched === true || signal.eventType === "monitor.condition_matched";
        add("signal", "signal", signal.eventType.replaceAll(".", " "), signal.receivedAt,
          signalReason ?? (signalMatched ? "Monitor condition matched" : "Monitor lifecycle observation"));
        const ingestion = typeof signal.payload.runId === "number" && typeof signal.payload.sourceId === "number"
          ? ingestionRunByKey.get(`${signal.payload.sourceId}:${signal.payload.runId}`) : undefined;
        if (ingestion) {
          add("ingestion-start", "ingestion", "Research ingestion started", ingestion.startedAt,
            `Run #${ingestion.id}`);
          add("ingestion-finish", "ingestion", `Research ingestion ${ingestion.status}`, ingestion.finishedAt,
            ingestion.errorCode ?? `${ingestion.itemsFound} items found${ingestion.workflowRunId ? ` · Workflow run ${ingestion.workflowRunId}` : ""}`,
            0, elapsedMilliseconds(ingestion.startedAt, ingestion.finishedAt));
        }
        if (signal.dispatchId !== null) {
          const attempts = attemptsByDispatch.get(signal.dispatchId) ?? [];
          const trajectory = summarizeDispatchAttemptTrajectory(attempts);
          const firstAttempt = attempts.find((attempt) => attempt.attemptNumber === 1) ?? null;
          const handoffAttempt = [...attempts].reverse().find((attempt) =>
            attempt.status === "succeeded" && attempt.workflowRunId !== null,
          ) ?? null;
          const dispatchClaimedAt = signal.dispatchClaimedAt ?? firstAttempt?.startedAt ?? null;
          const dispatchHandedOffAt = signal.dispatchDispatchedAt ?? handoffAttempt?.completedAt ?? null;
          const handoffStartedAt = handoffAttempt?.startedAt ?? dispatchClaimedAt;
          if (attempts.length > 0) {
            const truncated = trajectory.lastAttemptNumber !== null && trajectory.lastAttemptNumber > trajectory.sampledAttempts;
            const detail = [
              trajectory.sampledAttempts + (truncated ? " recent" : "") + " attempts",
              trajectory.retryCount + " retries",
              trajectory.failedCount + " failed",
              trajectory.abandonedCount + " abandoned",
              trajectory.inProgressCount + " in progress",
              trajectory.totalAttemptDurationMs + " ms active attempt time",
              trajectory.scheduledBackoffMs + " ms scheduled backoff",
              trajectory.observedRetryWaitMs + " ms observed retry wait",
              trajectory.lastFailureCode ? "last failure " + trajectory.lastFailureCode : null,
            ].filter(Boolean).join(" · ");
            add("dispatch-trajectory", "diagnostic", "Dispatch retry trajectory", signal.dispatchUpdatedAt, detail);
          }
          add("dispatch-queued", "dispatch", "Dispatch queued", signal.dispatchCreatedAt, `Dispatch #${signal.dispatchId}`, 0,
            elapsedMilliseconds(signal.receivedAt, signal.dispatchCreatedAt));
          add("dispatch-claimed", "dispatch", "Dispatch claimed", dispatchClaimedAt, null, 0,
            elapsedMilliseconds(signal.dispatchCreatedAt, dispatchClaimedAt));
          add("dispatch-handed-off", "dispatch", "Workflow handoff completed", dispatchHandedOffAt, null, 0,
            elapsedMilliseconds(handoffStartedAt, dispatchHandedOffAt));
          add("dispatch-dead-lettered", "dispatch", "Dispatch dead-lettered", signal.dispatchDeadLetteredAt,
            signal.dispatchLastErrorCode);
          for (const replay of replayEventsByDispatch.get(signal.dispatchId) ?? []) {
            const metadata = replay.metadata && typeof replay.metadata === "object" ? replay.metadata : {};
            const previousAttempts = typeof metadata.previousAttemptCount === "number" ? metadata.previousAttemptCount : null;
            const batchSize = typeof metadata.replayBatchSize === "number" ? metadata.replayBatchSize : null;
            const actor = replay.actorNameSnapshot ?? replay.actorUserId;
            const detail = [
              previousAttempts === null ? null : `Previous attempts: ${previousAttempts}`,
              batchSize === null ? null : `Batch size: ${batchSize}`,
              actor ? `Replayed by ${actor}` : "Actor unavailable",
            ].filter(Boolean).join(" · ");
            add(`dispatch-replay-${replay.id}`, "replay", "Dispatch replayed", replay.createdAt, detail, replay.id);
          }
          for (const attempt of attemptsByDispatch.get(signal.dispatchId) ?? []) {
            add(`attempt-${attempt.id}-start`, "attempt", `Attempt ${attempt.attemptNumber} started`,
              attempt.startedAt, `Retry budget ${attempt.budgetAttemptNumber}`, attempt.attemptNumber * 10);
            add(`attempt-${attempt.id}-finish`, "attempt", `Attempt ${attempt.attemptNumber} ${attempt.status}`,
              attempt.completedAt, attempt.errorCode,
              attempt.attemptNumber * 10 + 1, attempt.durationMs);
            add(`attempt-${attempt.id}-retry`, "retry", "Retry scheduled", attempt.retryAvailableAt,
              attempt.errorCode, attempt.attemptNumber * 10 + 2);
            if (attempt.workflowRunId) {
              add(`attempt-${attempt.id}-workflow`, "workflow", `Attempt ${attempt.attemptNumber} workflow handoff`,
                attempt.completedAt,
                `Workflow run ${attempt.workflowRunId}${attempt.agentRunId === null ? "" : ` · Agent run #${attempt.agentRunId}`}`,
                attempt.attemptNumber * 10 + 3);
            }
          }
        }
        if (signal.automationRunId !== null && signal.agentRunId !== null) {
          add("automation-run-created", "execution", "Automation execution created", signal.automationRunCreatedAt,
            `Automation run #${signal.automationRunId}`);
          add("agent-run-started", "execution", "Agent execution started", signal.agentRunStartedAt,
            `Agent run #${signal.agentRunId}`);
          add("agent-run-finished", "execution", `Agent execution ${signal.agentRunStatus}`,
            signal.agentRunFinishedAt, signal.agentRunErrorCode, 0,
            elapsedMilliseconds(signal.agentRunStartedAt, signal.agentRunFinishedAt));
          for (const event of agentEventsByRun.get(signal.agentRunId) ?? []) {
            const payload = event.payload && typeof event.payload === "object" && !Array.isArray(event.payload)
              ? event.payload as Record<string, unknown> : {};
            const detail = typeof payload.message === "string" ? payload.message.slice(0, 240)
              : typeof payload.errorCode === "string" ? payload.errorCode
              : typeof payload.toolName === "string" ? `Tool: ${payload.toolName}` : null;
            add(`agent-event-${event.sequence}`, "agent", event.eventType.replaceAll(".", " "), event.createdAt,
              detail, event.sequence);
          }
        }
        return items.sort((a, b) => a.at.getTime() - b.at.getTime() || a.sequence - b.sequence || a.key.localeCompare(b.key))
          .map(({ at, ...item }) => ({ ...item, at: at.toISOString() }));
      })(),
    })),
    nextCursor: hasMore && last ? { before: last.cursorReceivedAt, beforeId: last.id } : null,
    hasMore,
  });
}
