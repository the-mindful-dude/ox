import { and, asc, desc, eq, inArray, isNotNull, lt, or, sql } from "drizzle-orm";
import { getDb } from "../db";
import {
  activityEvents,
  workspaceAgentRunEvents,
  workspaceAgentRuns,
  workspaceAutomationDispatchAttempts,
  workspaceAutomationDispatches,
  workspaceAutomations,
} from "../db/schema";

export const AUTOMATION_DISPATCH_LINEAGE_PAGE_SIZE = 50;
const SOURCE_ORDER = {
  activity: 50,
  agent_event: 40,
  provider_observation: 39,
  workflow_link: 38,
  agent_finished: 37,
  agent_started: 36,
  agent_created: 35,
  attempt_completed: 32,
  attempt_started: 31,
  dispatch_terminal: 11,
  dispatch_created: 10,
} as const;

export type DispatchLineageAuthority =
  | "append_only_activity_audit"
  | "durable_agent_event"
  | "persisted_provider_observation"
  | "immutable_workflow_link_timestamp"
  | "mutable_agent_lifecycle_context"
  | "dispatch_attempt_ledger"
  | "dispatch_creation_record";

export type DispatchLineageEvent = {
  key: string;
  at: string;
  source: keyof typeof SOURCE_ORDER;
  authority: DispatchLineageAuthority;
  eventType: string;
  title: string;
  detail: string | null;
  actor: string | null;
  sourceId: number;
  order: number;
};

type LineageCursor = { at: Date; order: number; sourceId: number };

export function parseDispatchLineageCursor(value: unknown): LineageCursor | null | "invalid" {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.length > 256) return "invalid";
  try {
    const decoded = Buffer.from(value, "base64url").toString("utf8");
    const [rawAt, rawOrder, rawId, extra] = decoded.split("~");
    const at = new Date(rawAt);
    const order = Number(rawOrder);
    const sourceId = Number(rawId);
    if (extra !== undefined || !Number.isFinite(at.getTime()) || !Number.isInteger(order)
      || order < 0 || order > 100 || !Number.isSafeInteger(sourceId) || sourceId <= 0) return "invalid";
    return { at, order, sourceId };
  } catch {
    return "invalid";
  }
}

function encodeCursor(event: DispatchLineageEvent) {
  return Buffer.from(`${event.at}~${event.order}~${event.sourceId}`, "utf8").toString("base64url");
}

function isAfterCursor(event: DispatchLineageEvent, cursor: LineageCursor | null) {
  if (!cursor) return true;
  const time = new Date(event.at).getTime();
  const cursorTime = cursor.at.getTime();
  return time < cursorTime || (time === cursorTime
    && (event.order < cursor.order || (event.order === cursor.order && event.sourceId < cursor.sourceId)));
}

function sortLineageEvents(events: DispatchLineageEvent[]) {
  return events.sort((left, right) =>
    new Date(right.at).getTime() - new Date(left.at).getTime()
    || right.order - left.order
    || right.sourceId - left.sourceId
    || left.key.localeCompare(right.key));
}

export async function getAutomationDispatchLineage(
  input: { workspaceId: number; dispatchId: number; cursor?: unknown },
  database: ReturnType<typeof getDb> = getDb(),
) {
  if (!Number.isSafeInteger(input.workspaceId) || input.workspaceId <= 0
    || !Number.isSafeInteger(input.dispatchId) || input.dispatchId <= 0) {
    return { error: "invalid_input" as const };
  }
  const cursor = parseDispatchLineageCursor(input.cursor);
  if (cursor === "invalid") return { error: "invalid_cursor" as const };

  const [dispatch] = await database.select({
    id: workspaceAutomationDispatches.id,
    status: workspaceAutomationDispatches.status,
    automationId: workspaceAutomationDispatches.automationId,
    automationName: workspaceAutomations.name,
    automationVersion: workspaceAutomationDispatches.automationVersion,
    signalId: workspaceAutomationDispatches.signalId,
    attemptCount: workspaceAutomationDispatches.attemptCount,
    maxAttempts: workspaceAutomationDispatches.maxAttempts,
    createdAt: workspaceAutomationDispatches.createdAt,
    dispatchedAt: workspaceAutomationDispatches.dispatchedAt,
    deadLetteredAt: workspaceAutomationDispatches.deadLetteredAt,
    lastErrorCode: workspaceAutomationDispatches.lastErrorCode,
  }).from(workspaceAutomationDispatches).innerJoin(
    workspaceAutomations,
    eq(workspaceAutomations.id, workspaceAutomationDispatches.automationId),
  ).where(and(
    eq(workspaceAutomationDispatches.workspaceId, input.workspaceId),
    eq(workspaceAutomationDispatches.id, input.dispatchId),
  )).limit(1);
  if (!dispatch) return { error: "not_found" as const };

  const startedCursor = cursor ? or(
    lt(workspaceAutomationDispatchAttempts.startedAt, cursor.at),
    and(
      eq(workspaceAutomationDispatchAttempts.startedAt, cursor.at),
      cursor.order > SOURCE_ORDER.attempt_started ? sql`TRUE`
        : cursor.order < SOURCE_ORDER.attempt_started ? sql`FALSE`
          : lt(workspaceAutomationDispatchAttempts.id, cursor.sourceId),
    ),
  ) : undefined;
  const completedCursor = cursor ? or(
    lt(workspaceAutomationDispatchAttempts.completedAt, cursor.at),
    and(
      eq(workspaceAutomationDispatchAttempts.completedAt, cursor.at),
      cursor.order > SOURCE_ORDER.attempt_completed ? sql`TRUE`
        : cursor.order < SOURCE_ORDER.attempt_completed ? sql`FALSE`
          : lt(workspaceAutomationDispatchAttempts.id, cursor.sourceId),
    ),
  ) : undefined;

  const [attemptStarts, attemptCompletions, activity, attemptRows] = await Promise.all([
    database.select({
      id: workspaceAutomationDispatchAttempts.id,
      attemptNumber: workspaceAutomationDispatchAttempts.attemptNumber,
      budgetAttemptNumber: workspaceAutomationDispatchAttempts.budgetAttemptNumber,
      status: workspaceAutomationDispatchAttempts.status,
      startedAt: workspaceAutomationDispatchAttempts.startedAt,
      agentRunId: workspaceAutomationDispatchAttempts.agentRunId,
      workflowRunId: workspaceAutomationDispatchAttempts.workflowRunId,
    }).from(workspaceAutomationDispatchAttempts).where(and(
      eq(workspaceAutomationDispatchAttempts.workspaceId, input.workspaceId),
      eq(workspaceAutomationDispatchAttempts.dispatchId, input.dispatchId),
      startedCursor,
    )).orderBy(desc(workspaceAutomationDispatchAttempts.startedAt), desc(workspaceAutomationDispatchAttempts.id)).limit(101),
    database.select({
      id: workspaceAutomationDispatchAttempts.id,
      attemptNumber: workspaceAutomationDispatchAttempts.attemptNumber,
      budgetAttemptNumber: workspaceAutomationDispatchAttempts.budgetAttemptNumber,
      status: workspaceAutomationDispatchAttempts.status,
      completedAt: workspaceAutomationDispatchAttempts.completedAt,
      durationMs: workspaceAutomationDispatchAttempts.durationMs,
      errorCode: workspaceAutomationDispatchAttempts.errorCode,
      agentRunId: workspaceAutomationDispatchAttempts.agentRunId,
      workflowRunId: workspaceAutomationDispatchAttempts.workflowRunId,
    }).from(workspaceAutomationDispatchAttempts).where(and(
      eq(workspaceAutomationDispatchAttempts.workspaceId, input.workspaceId),
      eq(workspaceAutomationDispatchAttempts.dispatchId, input.dispatchId),
      isNotNull(workspaceAutomationDispatchAttempts.completedAt),
      completedCursor,
    )).orderBy(desc(workspaceAutomationDispatchAttempts.completedAt), desc(workspaceAutomationDispatchAttempts.id)).limit(101),
    database.select({
      id: activityEvents.id,
      eventType: activityEvents.eventType,
      summary: activityEvents.summary,
      actor: sql<string | null>`COALESCE(${activityEvents.actorNameSnapshot}, ${activityEvents.actorUserId})`,
      createdAt: activityEvents.createdAt,
    }).from(activityEvents).where(and(
      eq(activityEvents.workspaceId, input.workspaceId),
      eq(activityEvents.entityType, "automation_dispatch"),
      eq(activityEvents.entityId, String(input.dispatchId)),
      cursor ? or(
        lt(activityEvents.createdAt, cursor.at),
        and(
          eq(activityEvents.createdAt, cursor.at),
          cursor.order > SOURCE_ORDER.activity ? sql`TRUE`
            : cursor.order < SOURCE_ORDER.activity ? sql`FALSE`
              : lt(activityEvents.id, cursor.sourceId),
        ),
      ) : undefined,
    )).orderBy(desc(activityEvents.createdAt), desc(activityEvents.id)).limit(101),
    database.select({
      id: workspaceAutomationDispatchAttempts.id,
      agentRunId: workspaceAutomationDispatchAttempts.agentRunId,
      workflowRunId: workspaceAutomationDispatchAttempts.workflowRunId,
    }).from(workspaceAutomationDispatchAttempts).where(and(
      eq(workspaceAutomationDispatchAttempts.workspaceId, input.workspaceId),
      eq(workspaceAutomationDispatchAttempts.dispatchId, input.dispatchId),
      isNotNull(workspaceAutomationDispatchAttempts.agentRunId),
    )).orderBy(desc(workspaceAutomationDispatchAttempts.attemptNumber), desc(workspaceAutomationDispatchAttempts.id)).limit(501),
  ]);

  const runIds = [...new Set(attemptRows.flatMap((row) => row.agentRunId ? [row.agentRunId] : []))];
  const [runs, runEvents] = runIds.length ? await Promise.all([
    database.select({
      id: workspaceAgentRuns.id,
      status: workspaceAgentRuns.status,
      workflowRunId: workspaceAgentRuns.workflowRunId,
      workflowRunLinkedAt: workspaceAgentRuns.workflowRunLinkedAt,
      workflowStatusCheckedAt: workspaceAgentRuns.workflowStatusCheckedAt,
      workflowStatusCheckResult: workspaceAgentRuns.workflowStatusCheckResult,
      createdAt: workspaceAgentRuns.createdAt,
      startedAt: workspaceAgentRuns.startedAt,
      finishedAt: workspaceAgentRuns.finishedAt,
      resultSummary: workspaceAgentRuns.resultSummary,
      errorCode: workspaceAgentRuns.errorCode,
      requestedByName: workspaceAgentRuns.requestedByNameSnapshot,
    }).from(workspaceAgentRuns).where(and(
      eq(workspaceAgentRuns.workspaceId, input.workspaceId),
      inArray(workspaceAgentRuns.id, runIds),
    )).limit(501),
    database.select({
      id: workspaceAgentRunEvents.id,
      runId: workspaceAgentRunEvents.runId,
      sequence: workspaceAgentRunEvents.sequence,
      eventType: workspaceAgentRunEvents.eventType,
      createdAt: workspaceAgentRunEvents.createdAt,
    }).from(workspaceAgentRunEvents).where(and(
      eq(workspaceAgentRunEvents.workspaceId, input.workspaceId),
      inArray(workspaceAgentRunEvents.runId, runIds),
      cursor ? or(
        lt(workspaceAgentRunEvents.createdAt, cursor.at),
        and(
          eq(workspaceAgentRunEvents.createdAt, cursor.at),
          cursor.order > SOURCE_ORDER.agent_event ? sql`TRUE`
            : cursor.order < SOURCE_ORDER.agent_event ? sql`FALSE`
              : lt(workspaceAgentRunEvents.id, cursor.sourceId),
        ),
      ) : undefined,
    )).orderBy(desc(workspaceAgentRunEvents.createdAt), desc(workspaceAgentRunEvents.id)).limit(101),
  ]) : [[], []];

  const runsById = new Map(runs.map((run) => [run.id, run]));
  const events: DispatchLineageEvent[] = [];
  const add = (event: DispatchLineageEvent) => {
    if (isAfterCursor(event, cursor)) events.push(event);
  };

  add({
    key: `dispatch:created:${dispatch.id}`, at: dispatch.createdAt.toISOString(),
    source: "dispatch_created", authority: "dispatch_creation_record",
    eventType: "dispatch.created", title: "Dispatch created",
    detail: `Automation ${dispatch.automationName} · version ${dispatch.automationVersion} · signal ${dispatch.signalId}`,
    actor: null, sourceId: dispatch.id, order: SOURCE_ORDER.dispatch_created,
  });
  if (dispatch.dispatchedAt) add({
    key: `dispatch:dispatched:${dispatch.id}`, at: dispatch.dispatchedAt.toISOString(),
    source: "dispatch_terminal", authority: "dispatch_attempt_ledger",
    eventType: "dispatch.dispatched", title: "Dispatch handed off",
    detail: "The dispatch record contains a persisted handoff completion timestamp.",
    actor: null, sourceId: dispatch.id, order: SOURCE_ORDER.dispatch_terminal,
  });
  if (dispatch.deadLetteredAt) add({
    key: `dispatch:dead-lettered:${dispatch.id}`, at: dispatch.deadLetteredAt.toISOString(),
    source: "dispatch_terminal", authority: "dispatch_attempt_ledger",
    eventType: "dispatch.dead_lettered", title: "Dispatch dead-lettered",
    detail: dispatch.lastErrorCode ?? "No terminal error code was retained.",
    actor: null, sourceId: dispatch.id, order: SOURCE_ORDER.dispatch_terminal,
  });

  for (const attempt of attemptStarts) add({
    key: `attempt:started:${attempt.id}`, at: attempt.startedAt.toISOString(),
    source: "attempt_started", authority: "dispatch_attempt_ledger",
    eventType: "dispatch.attempt.started", title: `Attempt #${attempt.attemptNumber} started`,
    detail: `Retry budget slot ${attempt.budgetAttemptNumber} · agent run ${attempt.agentRunId ?? "not linked"} · workflow ${attempt.workflowRunId ?? "not linked"}`,
    actor: null, sourceId: attempt.id, order: SOURCE_ORDER.attempt_started,
  });
  for (const attempt of attemptCompletions) add({
    key: `attempt:completed:${attempt.id}`, at: attempt.completedAt!.toISOString(),
    source: "attempt_completed", authority: "dispatch_attempt_ledger",
    eventType: `dispatch.attempt.${attempt.status}`, title: `Attempt #${attempt.attemptNumber} ${attempt.status.replaceAll("_", " ")}`,
    detail: [
      `Retry budget slot ${attempt.budgetAttemptNumber}`,
      attempt.errorCode ? `error ${attempt.errorCode}` : null,
      attempt.durationMs === null ? null : `${attempt.durationMs}ms`,
      attempt.agentRunId ? `agent run #${attempt.agentRunId}` : null,
      attempt.workflowRunId ? `workflow ${attempt.workflowRunId}` : null,
    ].filter(Boolean).join(" · ") || null,
    actor: null, sourceId: attempt.id, order: SOURCE_ORDER.attempt_completed,
  });

  for (const row of activity) add({
    key: `activity:${row.id}`, at: row.createdAt.toISOString(),
    source: "activity", authority: "append_only_activity_audit",
    eventType: row.eventType, title: row.summary,
    detail: null, actor: row.actor, sourceId: row.id, order: SOURCE_ORDER.activity,
  });

  for (const run of runs) {
    const lifecycle = [
      { at: run.createdAt, source: "agent_created" as const, order: SOURCE_ORDER.agent_created, eventType: "agent.run.created", title: "Agent run created", authority: "mutable_agent_lifecycle_context" as const, detail: run.requestedByName ? `Requested by ${run.requestedByName}` : null },
      ...(run.startedAt ? [{ at: run.startedAt, source: "agent_started" as const, order: SOURCE_ORDER.agent_started, eventType: "agent.run.started", title: "Agent run started", authority: "mutable_agent_lifecycle_context" as const, detail: null }] : []),
      ...(run.finishedAt ? [{ at: run.finishedAt, source: "agent_finished" as const, order: SOURCE_ORDER.agent_finished, eventType: `agent.run.${run.status}`, title: `Agent run ${run.status.replaceAll("_", " ")}`, authority: "mutable_agent_lifecycle_context" as const, detail: run.errorCode ?? run.resultSummary }] : []),
      ...(run.workflowRunLinkedAt ? [{ at: run.workflowRunLinkedAt, source: "workflow_link" as const, order: SOURCE_ORDER.workflow_link, eventType: "agent.workflow.linked", title: "Workflow ID first persisted", authority: "immutable_workflow_link_timestamp" as const, detail: run.workflowRunId ? `Workflow ${run.workflowRunId}` : "Timestamp exists without a visible Workflow ID." }] : []),
      ...(run.workflowStatusCheckedAt ? [{ at: run.workflowStatusCheckedAt, source: "provider_observation" as const, order: SOURCE_ORDER.provider_observation, eventType: "workflow.provider.observed", title: "Workflow provider status observed", authority: "persisted_provider_observation" as const, detail: `Provider reported ${run.workflowStatusCheckResult ?? "unknown"} for ${run.workflowRunId ?? "an unlinked workflow"}; this is a historical observation, not a live lookup.` }] : []),
    ];
    for (const item of lifecycle) add({
      key: `agent:${item.source}:${run.id}`, at: item.at.toISOString(),
      source: item.source, authority: item.authority,
      eventType: item.eventType, title: item.title, detail: item.detail,
      actor: null, sourceId: run.id, order: item.order,
    });
  }

  for (const event of runEvents) add({
    key: `agent-event:${event.id}`, at: event.createdAt.toISOString(),
    source: "agent_event", authority: "durable_agent_event",
    eventType: event.eventType, title: event.eventType.replaceAll(".", " ").replaceAll("_", " "),
    detail: `Agent run #${event.runId} · sequence ${event.sequence}. Event payload is intentionally omitted from the investigation view.`,
    actor: null, sourceId: event.id, order: SOURCE_ORDER.agent_event,
  });

  const lineageSignals: Array<{ attemptId: number; agentRunId: number | null; attemptWorkflowRunId: string | null; agentWorkflowRunId: string | null; state: "consistent" | "workflow_id_conflict" | "agent_run_missing" | "workflow_link_missing" }> = [];
  for (const attempt of attemptRows) {
    const run = attempt.agentRunId ? runsById.get(attempt.agentRunId) : undefined;
    const conflict = Boolean(attempt.workflowRunId && run?.workflowRunId && attempt.workflowRunId !== run.workflowRunId);
    const missingRun = Boolean(attempt.agentRunId && !run);
    const missingLink = Boolean(attempt.agentRunId && run && !attempt.workflowRunId && run.workflowRunId);
    const state = conflict ? "workflow_id_conflict" : missingRun ? "agent_run_missing" : missingLink ? "workflow_link_missing" : "consistent";
    lineageSignals.push({
      attemptId: attempt.id, agentRunId: attempt.agentRunId,
      attemptWorkflowRunId: attempt.workflowRunId, agentWorkflowRunId: run?.workflowRunId ?? null, state,
    });
    if (conflict || missingRun || missingLink) add({
      key: `lineage:${attempt.id}`, at: (run?.updatedAt ?? dispatch.createdAt).toISOString(),
      source: "attempt_completed", authority: "dispatch_attempt_ledger",
      eventType: `lineage.${state}`,
      title: conflict ? "Conflicting Workflow IDs detected" : missingRun ? "Linked agent run is missing" : "Workflow ID exists only on the agent run",
      detail: conflict
        ? `Attempt records ${attempt.workflowRunId}; agent run #${attempt.agentRunId} records ${run?.workflowRunId}. Neither value was silently preferred.`
        : missingRun ? `Attempt #${attempt.id} references agent run #${attempt.agentRunId}, but no workspace-scoped run record was found.`
          : `Agent run #${attempt.agentRunId} records ${run?.workflowRunId}, while the attempt has no Workflow ID.`,
      actor: null, sourceId: attempt.id, order: SOURCE_ORDER.attempt_completed,
    });
  }

  const sorted = sortLineageEvents(events);
  const page = sorted.slice(0, AUTOMATION_DISPATCH_LINEAGE_PAGE_SIZE);
  const hasMore = sorted.length > AUTOMATION_DISPATCH_LINEAGE_PAGE_SIZE
    || attemptStarts.length > 100 || attemptCompletions.length > 100
    || activity.length > 100 || runEvents.length > 100 || attemptRows.length > 500;
  return {
    dispatch: {
      id: dispatch.id, status: dispatch.status, automationId: dispatch.automationId,
      automationName: dispatch.automationName, automationVersion: dispatch.automationVersion,
      signalId: dispatch.signalId, attemptCount: dispatch.attemptCount,
      maxAttempts: dispatch.maxAttempts, lastErrorCode: dispatch.lastErrorCode,
    },
    coverage: {
      attemptsSampled: attemptRows.length,
      attemptsTruncated: attemptRows.length > 500,
      agentRunsIncluded: runs.length,
      lineageSignals,
      conflicts: lineageSignals.filter((signal) => signal.state !== "consistent"),
    },
    events: page,
    hasMore,
    nextCursor: hasMore && page.length ? encodeCursor(page[page.length - 1]) : null,
    evidenceLegend: [
      { authority: "dispatch_attempt_ledger", meaning: "Persisted attempt state and timestamps; authoritative for the local dispatch attempt record." },
      { authority: "append_only_activity_audit", meaning: "Actor-attributed workspace audit entries associated with this dispatch." },
      { authority: "durable_agent_event", meaning: "Sequenced agent-run event record; event payloads are intentionally not exposed here." },
      { authority: "immutable_workflow_link_timestamp", meaning: "Database-enforced first-persisted Workflow ID timestamp; strongest local evidence of link time." },
      { authority: "persisted_provider_observation", meaning: "A historical provider response persisted at the recorded check time; not a live provider query." },
      { authority: "mutable_agent_lifecycle_context", meaning: "Agent lifecycle timestamps and status are contextual and do not prove Workflow link time." },
      { authority: "dispatch_creation_record", meaning: "Dispatch creation timestamp and immutable automation/signal identity." },
    ],
  };
}
