import { createHash } from "node:crypto";
import { and, count, eq, gte, inArray, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { start } from "workflow/api";
import { getDb } from "@/lib/db";
import {
  activityEvents,
  workspaceAgentBudgets,
  workspaceAgentConversations,
  workspaceAgentMessages,
  workspaceAgentOutbox,
  workspaceAgentPreferences,
  workspaceAgentRunEvents,
  workspaceAgentRuns,
  workspaceAutomationRuns,
  workspaceAutomationSteps,
  workspaceAutomationStepApprovals,
  workspaceAutomationStepCheckpoints,
  workspaceAutomationSignals,
  workspaceAutomationDispatches,
  workspaceAutomationVersions,
  workspaceAutomations,
  workspaces,
} from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { isSameOriginRequest } from "@/lib/http-security";
import { agentRunWorkflow } from "@/lib/agent/agent-workflow";
import { consumeAgentMessageRateLimit } from "@/lib/agent/agent-message-rate-limit";
import { validateAutomationDispatchSnapshot } from "@/lib/agent/automation-dispatch-snapshot";
import { buildAutomationStepRecords } from "@/lib/agent/automation-execution";
import { buildAutomationRunTimeline, buildAutomationRunTimingSummary } from "@/lib/agent/automation-run-timeline";
import type { AutomationWorkflow } from "@/lib/agent/automation-actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ automationId: string }> };

function idempotencyHash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export async function GET(_request: Request, context: RouteContext) {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { automationId } = await context.params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(automationId)) {
    return NextResponse.json({ error: "Invalid automation ID." }, { status: 400 });
  }
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const [automation] = await getDb().select({ id: workspaceAutomations.id })
    .from(workspaceAutomations).where(and(
      eq(workspaceAutomations.id, automationId),
      eq(workspaceAutomations.workspaceId, workspace.id),
    )).limit(1);
  if (!automation) return NextResponse.json({ error: "Automation not found." }, { status: 404 });

  const runs = await getDb().select({
    id: workspaceAutomationRuns.id,
    agentRunId: workspaceAutomationRuns.agentRunId,
    signalId: workspaceAutomationRuns.signalId,
    version: workspaceAutomationRuns.version,
    requestedByUserId: workspaceAutomationRuns.requestedByUserIdSnapshot,
    requestedByName: workspaceAutomationRuns.requestedByNameSnapshot,
    createdAt: workspaceAutomationRuns.createdAt,
    status: workspaceAgentRuns.status,
    resultSummary: workspaceAgentRuns.resultSummary,
    errorCode: workspaceAgentRuns.errorCode,
    workflowRunId: workspaceAgentRuns.workflowRunId,
    startedAt: workspaceAgentRuns.startedAt,
    finishedAt: workspaceAgentRuns.finishedAt,
  }).from(workspaceAutomationRuns)
    .innerJoin(workspaceAgentRuns, and(
        eq(workspaceAutomationRuns.workspaceId, workspaceAgentRuns.workspaceId),
        eq(workspaceAutomationRuns.agentRunId, workspaceAgentRuns.id),
      ))
    .where(and(
      eq(workspaceAutomationRuns.workspaceId, workspace.id),
      eq(workspaceAutomationRuns.automationId, automation.id),
    )).orderBy(sql`${workspaceAutomationRuns.createdAt} desc`).limit(50);

  const events = runs.length ? await getDb().select({
    runId: workspaceAgentRunEvents.runId, sequence: workspaceAgentRunEvents.sequence,
    eventType: workspaceAgentRunEvents.eventType, payload: workspaceAgentRunEvents.payload,
    createdAt: workspaceAgentRunEvents.createdAt,
  }).from(workspaceAgentRunEvents).where(and(
    eq(workspaceAgentRunEvents.workspaceId, workspace.id),
    inArray(workspaceAgentRunEvents.runId, runs.map((run) => run.agentRunId)),
  )).orderBy(sql`${workspaceAgentRunEvents.runId} asc, ${workspaceAgentRunEvents.sequence} asc`) : [];
  const steps = runs.length ? await getDb().select({
    automationRunId: workspaceAutomationSteps.automationRunId,
    stepId: workspaceAutomationSteps.stepId,
    stepOrder: workspaceAutomationSteps.stepOrder,
    actionId: workspaceAutomationSteps.actionId,
    actionVersion: workspaceAutomationSteps.actionVersion,
    actionClass: workspaceAutomationSteps.actionClass,
    inputHash: workspaceAutomationSteps.inputHash,
    approvalRequired: workspaceAutomationSteps.approvalRequired,
    status: workspaceAutomationSteps.status,
    attemptCount: workspaceAutomationSteps.attemptCount,
    errorCode: workspaceAutomationSteps.errorCode,
    createdAt: workspaceAutomationSteps.createdAt,
    startedAt: workspaceAutomationSteps.startedAt,
    completedAt: workspaceAutomationSteps.completedAt,
    updatedAt: workspaceAutomationSteps.updatedAt,
  }).from(workspaceAutomationSteps).where(and(
    eq(workspaceAutomationSteps.workspaceId, workspace.id),
    inArray(workspaceAutomationSteps.automationRunId, runs.map((run) => run.id)),
  )).orderBy(sql`${workspaceAutomationSteps.automationRunId} asc, ${workspaceAutomationSteps.stepOrder} asc`) : [];
  const stepsByRun = new Map<number, typeof steps>();
  for (const step of steps) {
    const current = stepsByRun.get(step.automationRunId) ?? [];
    current.push(step);
    stepsByRun.set(step.automationRunId, current);
  }

  const approvals = runs.length ? await getDb().select({
    automationRunId: workspaceAutomationStepApprovals.automationRunId,
    stepId: workspaceAutomationStepApprovals.stepId,
    actionId: workspaceAutomationStepApprovals.actionId,
    decision: workspaceAutomationStepApprovals.decision,
    comment: workspaceAutomationStepApprovals.comment,
    expiresAt: workspaceAutomationStepApprovals.expiresAt,
    createdAt: workspaceAutomationStepApprovals.createdAt,
  }).from(workspaceAutomationStepApprovals).where(and(
    eq(workspaceAutomationStepApprovals.workspaceId, workspace.id),
    inArray(workspaceAutomationStepApprovals.automationRunId, runs.map((run) => run.id)),
  )).orderBy(sql`${workspaceAutomationStepApprovals.automationRunId} asc, ${workspaceAutomationStepApprovals.createdAt} asc`) : [];
  const checkpoints = runs.length ? await getDb().select({
    automationRunId: workspaceAutomationStepCheckpoints.automationRunId,
    stepId: workspaceAutomationStepCheckpoints.stepId,
    outcome: workspaceAutomationStepCheckpoints.outcome,
    errorCode: workspaceAutomationStepCheckpoints.errorCode,
    createdAt: workspaceAutomationStepCheckpoints.createdAt,
  }).from(workspaceAutomationStepCheckpoints).where(and(
    eq(workspaceAutomationStepCheckpoints.workspaceId, workspace.id),
    inArray(workspaceAutomationStepCheckpoints.automationRunId, runs.map((run) => run.id)),
  )).orderBy(sql`${workspaceAutomationStepCheckpoints.automationRunId} asc, ${workspaceAutomationStepCheckpoints.createdAt} asc`) : [];
  const approvalsByRun = new Map<number, typeof approvals>();
  for (const approval of approvals) {
    const current = approvalsByRun.get(approval.automationRunId) ?? [];
    current.push(approval);
    approvalsByRun.set(approval.automationRunId, current);
  }
  const checkpointsByRun = new Map<number, typeof checkpoints>();
  for (const checkpoint of checkpoints) {
    const current = checkpointsByRun.get(checkpoint.automationRunId) ?? [];
    current.push(checkpoint);
    checkpointsByRun.set(checkpoint.automationRunId, current);
  }
  const signalIds = [...new Set(runs.map((run) => run.signalId).filter((id): id is string => typeof id === "string"))];
  const signals = signalIds.length ? await getDb().select({
    id: workspaceAutomationSignals.id, eventType: workspaceAutomationSignals.eventType,
    triggerType: workspaceAutomationSignals.triggerType, status: workspaceAutomationSignals.status,
    receivedAt: workspaceAutomationSignals.receivedAt, correlationId: workspaceAutomationSignals.correlationId,
    causationId: workspaceAutomationSignals.causationId,
  }).from(workspaceAutomationSignals).where(and(
    eq(workspaceAutomationSignals.workspaceId, workspace.id),
    inArray(workspaceAutomationSignals.id, signalIds),
  )) : [];
  const dispatches = signalIds.length ? await getDb().select({
    id: workspaceAutomationDispatches.id, signalId: workspaceAutomationDispatches.signalId,
    status: workspaceAutomationDispatches.status, attemptCount: workspaceAutomationDispatches.attemptCount,
    maxAttempts: workspaceAutomationDispatches.maxAttempts, lastErrorCode: workspaceAutomationDispatches.lastErrorCode,
    createdAt: workspaceAutomationDispatches.createdAt, claimedAt: workspaceAutomationDispatches.claimedAt,
    dispatchedAt: workspaceAutomationDispatches.dispatchedAt, deadLetteredAt: workspaceAutomationDispatches.deadLetteredAt,
  }).from(workspaceAutomationDispatches).where(and(
    eq(workspaceAutomationDispatches.workspaceId, workspace.id),
    inArray(workspaceAutomationDispatches.signalId, signalIds),
  )) : [];

  const eventsByRun = new Map<number, typeof events>();
  for (const event of events) {
    const current = eventsByRun.get(event.runId) ?? [];
    current.push(event);
    eventsByRun.set(event.runId, current);
  }
  const signalById = new Map(signals.map((signal) => [signal.id, signal]));
  const dispatchesBySignal = new Map<string, typeof dispatches>();
  for (const dispatch of dispatches) {
    const current = dispatchesBySignal.get(dispatch.signalId) ?? [];
    current.push(dispatch);
    dispatchesBySignal.set(dispatch.signalId, current);
  }
  const runsWithTimeline = runs.map((run) => {
    const signal = run.signalId ? signalById.get(run.signalId) : undefined;
    const runSteps = stepsByRun.get(run.id) ?? [];
    const runApprovals = approvalsByRun.get(run.id) ?? [];
    const runCheckpoints = checkpointsByRun.get(run.id) ?? [];
    const timeline = buildAutomationRunTimeline({
      signal: signal ? {
        eventType: signal.eventType, triggerType: signal.triggerType,
        status: signal.status, receivedAt: signal.receivedAt,
      } : null,
      dispatches: (run.signalId ? dispatchesBySignal.get(run.signalId) ?? [] : []).map((dispatch) => ({
        id: dispatch.id, status: dispatch.status, attemptCount: dispatch.attemptCount,
        maxAttempts: dispatch.maxAttempts, lastErrorCode: dispatch.lastErrorCode,
        createdAt: dispatch.createdAt, claimedAt: dispatch.claimedAt,
        dispatchedAt: dispatch.dispatchedAt, deadLetteredAt: dispatch.deadLetteredAt,
      })),
      events: (eventsByRun.get(run.agentRunId) ?? []).map((event) => ({
        sequence: event.sequence, eventType: event.eventType,
        payload: event.payload, createdAt: event.createdAt,
      })),
      steps: runSteps,
      approvals: runApprovals,
      checkpoints: runCheckpoints,
    });
    const runDispatches = run.signalId ? dispatchesBySignal.get(run.signalId) ?? [] : [];
    return {
      ...run,
      traceContext: {
        signalId: run.signalId,
        correlationId: signal?.correlationId ?? null,
        causationId: signal?.causationId ?? null,
        dispatchIds: runDispatches.map((dispatch) => dispatch.id),
        timings: buildAutomationRunTimingSummary({
          signalReceivedAt: signal?.receivedAt,
          dispatches: runDispatches.map((dispatch) => ({
            id: dispatch.id,
            createdAt: dispatch.createdAt,
            claimedAt: dispatch.claimedAt,
            dispatchedAt: dispatch.dispatchedAt,
          })),
          runStartedAt: run.startedAt,
          runFinishedAt: run.finishedAt,
        }),
        agentRunId: run.agentRunId,
        workflowRunId: run.workflowRunId,
      },
      steps: runSteps,
      approvals: runApprovals,
      checkpoints: runCheckpoints,
      events: eventsByRun.get(run.agentRunId) ?? [],
      timeline,
    };
  });
  return NextResponse.json({ runs: runsWithTimeline }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request, context: RouteContext) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin", "editor"].includes(workspace.role)) {
    return NextResponse.json({ error: "Your workspace role cannot run automations." }, { status: 403 });
  }

  const rate = await consumeAgentMessageRateLimit({ userId: session.user.id, request });
  if (!rate.allowed) return NextResponse.json({
    error: "Too many automation run requests. Wait for the current rate-limit window to reset.",
    code: "automation_run_rate_limited",
    retryAfterSeconds: rate.retryAfterSeconds,
  }, { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds), "Cache-Control": "no-store" } });

  const { automationId } = await context.params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(automationId)) {
    return NextResponse.json({ error: "Invalid automation ID." }, { status: 400 });
  }
  const requestKey = request.headers.get("Idempotency-Key")?.trim() ?? "";
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(requestKey)) {
    return NextResponse.json({ error: "A valid Idempotency-Key header (8–128 characters) is required." }, { status: 400 });
  }

  const result = await getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${workspace.id}::bigint)`);
    const [existing] = await tx.select({
      id: workspaceAutomationRuns.id,
      agentRunId: workspaceAutomationRuns.agentRunId,
      createdAt: workspaceAutomationRuns.createdAt,
      status: workspaceAgentRuns.status,
      workflowRunId: workspaceAgentRuns.workflowRunId,
    }).from(workspaceAutomationRuns)
      .innerJoin(workspaceAgentRuns, and(
        eq(workspaceAutomationRuns.workspaceId, workspaceAgentRuns.workspaceId),
        eq(workspaceAutomationRuns.agentRunId, workspaceAgentRuns.id),
      ))
      .where(and(
        eq(workspaceAutomationRuns.workspaceId, workspace.id),
        eq(workspaceAutomationRuns.automationId, automationId),
        eq(workspaceAutomationRuns.idempotencyKey, requestKey),
      )).limit(1);
    if (existing) return { existing };

    const [executionControl] = await tx.select({
      enabled: workspaces.automationExecutionEnabled,
    }).from(workspaces).where(eq(workspaces.id, workspace.id)).limit(1);
    if (!executionControl?.enabled) return { error: "workspace_execution_paused" as const };

    const [automation] = await tx.select().from(workspaceAutomations).where(and(
      eq(workspaceAutomations.id, automationId),
      eq(workspaceAutomations.workspaceId, workspace.id),
    )).for("update").limit(1);
    if (!automation) return { error: "not_found" as const };
    if (automation.status !== "active") return { error: "not_active" as const };
    const [version] = await tx.select({ snapshot: workspaceAutomationVersions.snapshot })
      .from(workspaceAutomationVersions).where(and(
        eq(workspaceAutomationVersions.workspaceId, workspace.id),
        eq(workspaceAutomationVersions.automationId, automation.id),
        eq(workspaceAutomationVersions.version, automation.currentVersion),
      )).limit(1);
    if (!version) return { error: "version_missing" as const };
    const validatedDefinition = validateAutomationDispatchSnapshot({
      persistedSnapshot: version.snapshot,
      queuedSnapshot: version.snapshot,
      identity: {
        automationId: automation.id,
        workspaceId: workspace.id,
        version: automation.currentVersion,
      },
    });
    if (!validatedDefinition.valid) return { error: "version_invalid" as const };
    const definition = validatedDefinition.snapshot;
    const trigger = definition.trigger as Record<string, unknown>;
    if (trigger.type !== "manual") return { error: "manual_only" as const };
    const automationName = definition.name as string;
    const automationDescription = definition.description as string;
    const autonomy = definition.autonomy as "observe" | "prepare";

    await tx.insert(workspaceAgentBudgets).values({ workspaceId: workspace.id }).onConflictDoNothing();
    const [budget] = await tx.select({
      dailyRunLimit: workspaceAgentBudgets.dailyRunLimit,
      concurrentRunLimit: workspaceAgentBudgets.concurrentRunLimit,
    }).from(workspaceAgentBudgets).where(eq(workspaceAgentBudgets.workspaceId, workspace.id)).limit(1);
    const [daily] = await tx.select({ value: count() }).from(workspaceAgentRuns).where(and(
      eq(workspaceAgentRuns.workspaceId, workspace.id),
      gte(workspaceAgentRuns.createdAt, sql`date_trunc('day', now())`),
    ));
    const [active] = await tx.select({ value: count() }).from(workspaceAgentRuns).where(and(
      eq(workspaceAgentRuns.workspaceId, workspace.id),
      sql`${workspaceAgentRuns.status} in ('queued', 'running')`,
    ));
    if ((daily?.value ?? 0) >= (budget?.dailyRunLimit ?? 50)) return { error: "daily_budget" as const };
    if ((active?.value ?? 0) >= (budget?.concurrentRunLimit ?? 3)) return { error: "concurrency_limit" as const };

    const now = new Date();
    const signalKey = requestKey;
    const [signal] = await tx.insert(workspaceAutomationSignals).values({
      workspaceId: workspace.id,
      automationId: automation.id,
      triggerId: automation.id,
      triggerType: "manual",
      schemaVersion: 1,
      eventType: "automation.manual_requested",
      sourceId: `user:${session.user.id}`,
      occurredAt: now,
      deduplicationKey: signalKey,
      provenance: "internal",
      payload: { automationId: automation.id, version: automation.currentVersion },
      status: "matched",
    }).returning({
      id: workspaceAutomationSignals.id,
      correlationId: workspaceAutomationSignals.correlationId,
      causationId: workspaceAutomationSignals.causationId,
    });
    if (!signal) return { error: "signal_conflict" as const };

    const [conversation] = await tx.insert(workspaceAgentConversations).values({
      workspaceId: workspace.id,
      createdBy: session.user.id,
      title: `Automation: ${automationName}`.slice(0, 120),
    }).returning({ id: workspaceAgentConversations.id });
    if (!conversation) throw new Error("automation_conversation_create_failed");

    const snapshot = definition;
    const prompt = [
      `Run the OX automation "${automationName}" in ${autonomy} mode.`,
      automationDescription ? `Purpose: ${automationDescription}` : "No additional purpose description was provided.",
      `Definition version: ${automation.currentVersion}.`,
      "This is an operator-initiated run. Follow the automation definition and report what you actually completed.",
      autonomy === "observe"
        ? "Observe-only policy: do not create, modify, approve, publish, send, or otherwise write anything. Analyze and report only."
        : "Prepare policy: you may use the supplied OX tools to create internal research briefs or content drafts. Never approve, publish, send, or perform external writes.",
      "Configured workflow steps are immutable definitions, not executable instructions for this model run. No deterministic workflow action adapters are enabled. Do not claim any configured step was executed or that a draft, brief, or other side effect was created; report each step as blocked or awaiting approval according to its persisted state.",
      "Do not claim that a schedule, monitor, webhook, or integration trigger ran; this execution was started manually.",
      `Versioned definition snapshot: ${JSON.stringify(snapshot).slice(0, 12000)}`,
    ].join("\n\n");

    const [preference] = await tx.select({
      modelGateway: workspaceAgentPreferences.modelGateway,
      modelProvider: workspaceAgentPreferences.modelProvider,
      modelId: workspaceAgentPreferences.modelId,
    }).from(workspaceAgentPreferences).where(eq(workspaceAgentPreferences.workspaceId, workspace.id)).limit(1);
    const modelSelection = {
      gatewayId: preference?.modelGateway ?? "demo",
      providerId: preference?.modelProvider ?? "ox",
      modelId: preference?.modelId ?? "ox-deterministic-demo-v1",
    };
    const [message] = await tx.insert(workspaceAgentMessages).values({
      workspaceId: workspace.id,
      conversationId: conversation.id,
      role: "user",
      content: prompt,
      metadata: {
        automationId: automation.id,
        automationVersion: automation.currentVersion,
        signalId: signal.id,
        correlationId: signal.correlationId,
        causationId: signal.causationId,
      },
    }).returning({ id: workspaceAgentMessages.id });
    if (!message) throw new Error("automation_message_create_failed");

    const runKey = `automation:${automation.id}:${idempotencyHash(requestKey)}`;
    const [agentRun] = await tx.insert(workspaceAgentRuns).values({
      workspaceId: workspace.id,
      conversationId: conversation.id,
      requestedBy: session.user.id,
      idempotencyKey: runKey,
      inputSnapshot: {
        messageId: message.id,
        message: prompt,
        modelSelection,
        automationExecution: {
          automationId: automation.id,
          version: automation.currentVersion,
          autonomy,
          definitionDigest: validatedDefinition.digest,
          signalId: signal.id,
          correlationId: signal.correlationId,
          causationId: signal.causationId,
          depth: 0,
        },
      },
    }).returning({
      id: workspaceAgentRuns.id,
      status: workspaceAgentRuns.status,
      traceId: workspaceAgentRuns.traceId,
      createdAt: workspaceAgentRuns.createdAt,
    });
    if (!agentRun) throw new Error("automation_agent_run_create_failed");

    await tx.insert(workspaceAgentRunEvents).values({
      workspaceId: workspace.id, runId: agentRun.id, sequence: 1,
      eventType: "run.queued", payload: {
        source: "automation",
        automationId: automation.id,
        signalId: signal.id,
        correlationId: signal.correlationId,
        causationId: signal.causationId,
      },
    });
    await tx.insert(workspaceAgentOutbox).values({
      workspaceId: workspace.id, runId: agentRun.id, eventType: "agent.run.requested",
      payload: {
        conversationId: conversation.id,
        automationId: automation.id,
        signalId: signal.id,
        correlationId: signal.correlationId,
        causationId: signal.causationId,
      },
    });
    const [automationRun] = await tx.insert(workspaceAutomationRuns).values({
      workspaceId: workspace.id,
      automationId: automation.id,
      signalId: signal.id,
      agentRunId: agentRun.id,
      version: automation.currentVersion,
      idempotencyKey: requestKey,
      snapshot,
      requestedBy: session.user.id,
    }).returning({ id: workspaceAutomationRuns.id, createdAt: workspaceAutomationRuns.createdAt });
    if (!automationRun) throw new Error("automation_run_record_create_failed");

    const stepRecords = buildAutomationStepRecords({
      identity: {
        workspaceId: workspace.id,
        automationRunId: automationRun.id,
        automationId: automation.id,
        automationVersion: automation.currentVersion,
        definitionDigest: validatedDefinition.digest,
      },
      workflow: definition.workflow as AutomationWorkflow,
    });
    if (stepRecords.length) {
      const correlatedStepRecords = stepRecords.map((step) => ({
        ...step,
        correlationId: signal.correlationId,
        causationId: signal.causationId,
      }));
      await tx.insert(workspaceAutomationSteps).values(correlatedStepRecords);
      for (const [index, step] of correlatedStepRecords.entries()) {
        await tx.insert(workspaceAgentRunEvents).values({
          workspaceId: workspace.id,
          runId: agentRun.id,
          sequence: index + 2,
          eventType: step.status === "awaiting_approval" ? "automation.step.awaiting_approval" : step.status === "pending" ? "automation.step.pending" : "automation.step.blocked",
          payload: {
            automationRunId: automationRun.id,
            signalId: signal.id,
            correlationId: signal.correlationId,
            causationId: signal.causationId,
            stepId: step.stepId,
            actionId: step.actionId,
            actionVersion: step.actionVersion,
            inputHash: step.inputHash,
            errorCode: step.errorCode,
            status: step.status,
          },
        });
      }
    }
    await tx.update(workspaceAgentConversations).set({ lastMessageAt: now, updatedAt: now })
      .where(and(
        eq(workspaceAgentConversations.id, conversation.id),
        eq(workspaceAgentConversations.workspaceId, workspace.id),
      ));
    await tx.insert(activityEvents).values({
      workspaceId: workspace.id,
      actorUserId: session.user.id,
      eventType: "automation.run.queued",
      entityType: "automation",
      entityId: automation.id,
      summary: "Automation run queued",
      metadata: { automationRunId: automationRun.id, agentRunId: agentRun.id, version: automation.currentVersion },
    });
    return {
      created: true,
      automationRun: { id: automationRun.id, agentRunId: agentRun.id, status: "queued", createdAt: automationRun.createdAt },
      agentRun: { id: agentRun.id, traceId: agentRun.traceId, conversationId: conversation.id },
    };
  });

  if ("error" in result) {
    const messages: Record<string, { message: string; status: number }> = {
      not_found: { message: "Automation not found.", status: 404 },
      not_active: { message: "Activate this automation before running it.", status: 409 },
      manual_only: { message: "Only manual triggers can be run directly. Other trigger adapters are not enabled yet.", status: 409 },
      autonomy_unavailable: { message: "This automation uses an execution mode that is not enabled.", status: 409 },
      version_missing: { message: "The current automation version snapshot is missing.", status: 409 },
      version_invalid: { message: "The current automation version snapshot failed integrity or workflow validation.", status: 409 },
      daily_budget: { message: "This workspace has reached its daily agent run limit.", status: 429 },
      concurrency_limit: { message: "This workspace has reached its concurrent agent run limit.", status: 429 },
      signal_conflict: { message: "This run request was already received. Retry with a new idempotency key.", status: 409 },
      workspace_execution_paused: { message: "Background automation execution is paused for this workspace. Resume it before starting a new run.", status: 409 },
    };
    const issue = messages[result.error] ?? { message: "Unable to queue automation run.", status: 500 };
    return NextResponse.json({ error: issue.message, code: result.error }, { status: issue.status });
  }

  if ("existing" in result) {
    return NextResponse.json({ run: result.existing, duplicate: true }, { status: 200 });
  }

  let workflowRunId: string | null = null;
  try {
    const workflow = await start(agentRunWorkflow, [{
      runId: result.agentRun.id,
      workspaceId: workspace.id,
      userId: session.user.id,
      role: workspace.role,
    }]);
    workflowRunId = workflow.runId;
    await getDb().update(workspaceAgentRuns).set({ workflowRunId, updatedAt: new Date() })
      .where(and(eq(workspaceAgentRuns.id, result.agentRun.id), eq(workspaceAgentRuns.workspaceId, workspace.id)));
  } catch {
    await getDb().transaction(async (tx) => {
      await tx.update(workspaceAgentRuns).set({
        status: "failed", errorCode: "workflow_enqueue_failed",
        resultSummary: "The automation run was recorded, but its workflow could not be started.",
        finishedAt: new Date(), updatedAt: new Date(),
      }).where(and(
        eq(workspaceAgentRuns.id, result.agentRun.id),
        eq(workspaceAgentRuns.workspaceId, workspace.id),
        eq(workspaceAgentRuns.status, "queued"),
      ));
      await tx.insert(workspaceAgentRunEvents).values({
        workspaceId: workspace.id, runId: result.agentRun.id, sequence: 2,
        eventType: "run.failed", payload: { errorCode: "workflow_enqueue_failed" },
      }).onConflictDoNothing();
      await tx.update(workspaceAgentOutbox).set({
        completedAt: new Date(), lastError: "workflow_enqueue_failed",
      }).where(and(
        eq(workspaceAgentOutbox.runId, result.agentRun.id),
        eq(workspaceAgentOutbox.workspaceId, workspace.id),
      ));
      await tx.insert(activityEvents).values({
        workspaceId: workspace.id,
        actorUserId: session.user.id,
        eventType: "automation.run.failed",
        entityType: "automation",
        entityId: automationId,
        summary: "Automation workflow could not be started",
        metadata: { agentRunId: result.agentRun.id, errorCode: "workflow_enqueue_failed" },
      });
    });
    return NextResponse.json({
      error: "The automation run was recorded, but its workflow could not be started.",
      code: "workflow_enqueue_failed",
      run: result.automationRun,
    }, { status: 503 });
  }

  return NextResponse.json({
    run: { ...result.automationRun, workflowRunId },
    agentRun: result.agentRun,
    duplicate: false,
  }, { status: 202 });
}
