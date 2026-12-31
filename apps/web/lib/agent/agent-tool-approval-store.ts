import { and, desc, eq, lte, sql } from "drizzle-orm";
import { getDb } from "../db";
import {
  activityEvents,
  workspaceAgentOutbox,
  workspaceAgentRunEvents,
  workspaceAgentRuns,
  workspaceAgentToolApprovals,
  workspaceMembers,
} from "../db/schema";
import { getAutomationAction } from "./automation-actions";
import {
  canDecideAgentToolApproval,
  classifyAgentToolApproval,
  evaluateAgentToolApprovalRequest,
  hashAgentToolApprovalInput,
  parseAgentToolApprovalInput,
  validateAgentToolApprovalExpiry,
  AGENT_TOOL_APPROVAL_COMMENT_LIMIT,
  AGENT_TOOL_APPROVAL_DEFAULT_TTL_MS,
} from "./agent-tool-approval-policy";

function nextApprovalExpiry(now: Date) {
  return new Date(now.getTime() + AGENT_TOOL_APPROVAL_DEFAULT_TTL_MS);
}

async function appendApprovalEvent(
  tx: Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0],
  input: { workspaceId: number; runId: number; eventType: string; payload: Record<string, unknown> },
) {
  const [last] = await tx.select({ sequence: workspaceAgentRunEvents.sequence })
    .from(workspaceAgentRunEvents).where(and(
      eq(workspaceAgentRunEvents.workspaceId, input.workspaceId),
      eq(workspaceAgentRunEvents.runId, input.runId),
    )).orderBy(desc(workspaceAgentRunEvents.sequence)).limit(1);
  await tx.insert(workspaceAgentRunEvents).values({
    workspaceId: input.workspaceId,
    runId: input.runId,
    sequence: (last?.sequence ?? 0) + 1,
    eventType: input.eventType,
    payload: input.payload,
  });
}

export async function createAgentToolApprovalRequest(input: {
  workspaceId: number;
  runId: number;
  toolCallId: string;
  toolName: string;
  rawArguments: string;
  requesterUserId: string;
  role: string;
  leaseToken: string;
}, database = getDb()) {
  if (!Number.isSafeInteger(input.workspaceId) || input.workspaceId <= 0
    || !Number.isSafeInteger(input.runId) || input.runId <= 0
    || !/^[A-Za-z0-9_-]{1,128}$/.test(input.toolCallId)
    || !input.requesterUserId || !/^[0-9a-f-]{36}$/i.test(input.leaseToken)) {
    throw new Error("agent_tool_approval_identity_invalid");
  }
  const parsed = parseAgentToolApprovalInput(input.rawArguments);
  if (!parsed.valid) throw new Error(`agent_tool_approval_input_${parsed.reason}`);

  return database.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${input.runId}::bigint)`);
    const [membership] = await tx.select({ role: workspaceMembers.role })
      .from(workspaceMembers).where(and(
        eq(workspaceMembers.workspaceId, input.workspaceId),
        eq(workspaceMembers.userId, input.requesterUserId),
      )).for("update").limit(1);
    if (!membership) throw new Error("agent_tool_approval_requester_not_member");

    const eligibility = evaluateAgentToolApprovalRequest(membership.role, input.toolName);
    if (!eligibility.allowed) throw new Error("agent_tool_approval_action_not_eligible");
    const action = getAutomationAction(eligibility.actionId);
    if (!action || action.version !== eligibility.actionVersion) {
      throw new Error("agent_tool_approval_action_version_unavailable");
    }

    const [run] = await tx.select({
      status: workspaceAgentRuns.status,
      leaseToken: workspaceAgentRuns.leaseToken,
      leaseExpiresAt: workspaceAgentRuns.leaseExpiresAt,
      cancelRequestedAt: workspaceAgentRuns.cancelRequestedAt,
      requestedByUserIdSnapshot: workspaceAgentRuns.requestedByUserIdSnapshot,
      workflowRunId: workspaceAgentRuns.workflowRunId,
    }).from(workspaceAgentRuns).where(and(
      eq(workspaceAgentRuns.workspaceId, input.workspaceId),
      eq(workspaceAgentRuns.id, input.runId),
    )).for("update").limit(1);
    if (!run || run.requestedByUserIdSnapshot !== input.requesterUserId
      || run.status !== "running" || run.leaseToken !== input.leaseToken
      || !run.leaseExpiresAt || run.leaseExpiresAt <= new Date() || run.cancelRequestedAt) {
      throw new Error("agent_lease_lost");
    }

    const inputHash = hashAgentToolApprovalInput({
      workspaceId: input.workspaceId,
      runId: input.runId,
      toolCallId: input.toolCallId,
      toolName: input.toolName,
      actionId: action.id,
      actionVersion: action.version,
      input: parsed.value,
    });
    const [existing] = await tx.select().from(workspaceAgentToolApprovals).where(and(
      eq(workspaceAgentToolApprovals.workspaceId, input.workspaceId),
      eq(workspaceAgentToolApprovals.runId, input.runId),
      eq(workspaceAgentToolApprovals.toolCallId, input.toolCallId),
    )).for("update").limit(1);
    if (existing) {
      if (existing.inputHash !== inputHash || existing.toolName !== input.toolName
        || existing.actionId !== action.id || existing.actionVersion !== action.version) {
        throw new Error("agent_tool_approval_idempotency_conflict");
      }
      return {
        approvalId: existing.approvalId,
        status: existing.status,
        inputHash: existing.inputHash,
        expiresAt: existing.expiresAt,
        created: false,
      };
    }

    const now = new Date();
    const expiresAt = nextApprovalExpiry(now);
    const [created] = await tx.insert(workspaceAgentToolApprovals).values({
      workspaceId: input.workspaceId,
      runId: input.runId,
      toolCallId: input.toolCallId,
      toolName: input.toolName,
      actionId: action.id,
      actionVersion: action.version,
      inputHash,
      inputSnapshot: parsed.value,
      requestedByUserId: input.requesterUserId,
      expiresAt,
    }).returning({
      approvalId: workspaceAgentToolApprovals.approvalId,
      status: workspaceAgentToolApprovals.status,
      inputHash: workspaceAgentToolApprovals.inputHash,
      expiresAt: workspaceAgentToolApprovals.expiresAt,
    });
    if (!created) throw new Error("agent_tool_approval_create_failed");

    const [paused] = await tx.update(workspaceAgentRuns).set({
      status: "waiting_for_approval",
      workflowRunId: null,
      leaseOwner: null,
      leaseToken: null,
      leaseExpiresAt: null,
      updatedAt: now,
    }).where(and(
      eq(workspaceAgentRuns.workspaceId, input.workspaceId),
      eq(workspaceAgentRuns.id, input.runId),
      eq(workspaceAgentRuns.status, "running"),
      eq(workspaceAgentRuns.leaseToken, input.leaseToken),
    )).returning({ id: workspaceAgentRuns.id });
    if (!paused) throw new Error("agent_tool_approval_run_transition_conflict");

    await appendApprovalEvent(tx, {
      workspaceId: input.workspaceId,
      runId: input.runId,
      eventType: "tool.approval_requested",
      payload: {
        approvalId: created.approvalId,
        toolCallId: input.toolCallId,
        toolName: input.toolName,
        actionId: action.id,
        actionVersion: action.version,
        inputHash,
        expiresAt: expiresAt.toISOString(),
        priorWorkflowRunId: run.workflowRunId,
      },
    });
    await tx.insert(activityEvents).values({
      workspaceId: input.workspaceId,
      actorUserId: input.requesterUserId,
      eventType: "agent.tool_approval_requested",
      entityType: "agent_run",
      entityId: String(input.runId),
      summary: `OX requested approval for ${action.title}`,
      metadata: { approvalId: created.approvalId, actionId: action.id, actionVersion: action.version },
    });

    return { ...created, created: true };
  });
}

export async function getAgentToolApprovalForExecution(input: {
  workspaceId: number;
  runId: number;
  toolCallId: string;
  toolName: string;
  rawArguments: string;
}, database = getDb()) {
  const parsed = parseAgentToolApprovalInput(input.rawArguments);
  if (!parsed.valid) return { status: "binding_mismatch" as const, approval: null };
  const [approval] = await database.select().from(workspaceAgentToolApprovals).where(and(
    eq(workspaceAgentToolApprovals.workspaceId, input.workspaceId),
    eq(workspaceAgentToolApprovals.runId, input.runId),
    eq(workspaceAgentToolApprovals.toolCallId, input.toolCallId),
  )).limit(1);
  if (!approval) return { status: "missing" as const, approval: null };
  const action = getAutomationAction(approval.actionId);
  const expectedHash = hashAgentToolApprovalInput({
    workspaceId: input.workspaceId,
    runId: input.runId,
    toolCallId: input.toolCallId,
    toolName: input.toolName,
    actionId: approval.actionId,
    actionVersion: approval.actionVersion,
    input: parsed.value,
  });
  const status = !action || action.runtimeTool !== input.toolName
    ? "binding_mismatch"
    : classifyAgentToolApproval({
      status: approval.status,
      expiresAt: approval.expiresAt,
      inputHash: approval.inputHash,
      expectedInputHash: expectedHash,
      actionId: approval.actionId,
      expectedActionId: action.id,
      actionVersion: approval.actionVersion,
      expectedActionVersion: action.version,
    });
  return { status, approval };
}

export async function recordAgentToolApprovalDecision(input: {
  workspaceId: number;
  approvalId: string;
  actorUserId: string;
  decision: "approved" | "rejected";
  comment?: string;
}, database = getDb()) {
  if (!Number.isSafeInteger(input.workspaceId) || input.workspaceId <= 0
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.approvalId)
    || !input.actorUserId) throw new Error("agent_tool_approval_identity_invalid");
  const comment = input.comment?.trim() ?? "";
  if (comment.length > AGENT_TOOL_APPROVAL_COMMENT_LIMIT) throw new Error("agent_tool_approval_comment_too_long");

  return database.transaction(async (tx) => {
    const [candidate] = await tx.select({ runId: workspaceAgentToolApprovals.runId })
      .from(workspaceAgentToolApprovals).where(and(
        eq(workspaceAgentToolApprovals.workspaceId, input.workspaceId),
        eq(workspaceAgentToolApprovals.approvalId, input.approvalId),
      )).limit(1);
    if (!candidate) throw new Error("agent_tool_approval_not_found");

    await tx.execute(sql`select pg_advisory_xact_lock(${candidate.runId}::bigint)`);
    const [membership] = await tx.select({ role: workspaceMembers.role })
      .from(workspaceMembers).where(and(
        eq(workspaceMembers.workspaceId, input.workspaceId),
        eq(workspaceMembers.userId, input.actorUserId),
      )).for("update").limit(1);
    if (!membership) throw new Error("agent_tool_approval_forbidden");

    const [approval] = await tx.select().from(workspaceAgentToolApprovals).where(and(
      eq(workspaceAgentToolApprovals.workspaceId, input.workspaceId),
      eq(workspaceAgentToolApprovals.approvalId, input.approvalId),
    )).for("update").limit(1);
    if (!approval) throw new Error("agent_tool_approval_not_found");
    if (approval.status !== "pending") {
      if (approval.status === input.decision && approval.decidedByUserId === input.actorUserId
        && approval.decisionComment === comment) {
        return { approvalId: approval.approvalId, status: approval.status, runId: approval.runId, resumed: false };
      }
      throw new Error("agent_tool_approval_already_decided");
    }

    const [run] = await tx.select({
      status: workspaceAgentRuns.status,
      requestedByUserIdSnapshot: workspaceAgentRuns.requestedByUserIdSnapshot,
      cancelRequestedAt: workspaceAgentRuns.cancelRequestedAt,
      resumeGeneration: workspaceAgentRuns.resumeGeneration,
      workflowRunId: workspaceAgentRuns.workflowRunId,
    }).from(workspaceAgentRuns).where(and(
      eq(workspaceAgentRuns.workspaceId, input.workspaceId),
      eq(workspaceAgentRuns.id, approval.runId),
    )).for("update").limit(1);
    if (!run || run.status !== "waiting_for_approval" || run.cancelRequestedAt
      || run.requestedByUserIdSnapshot !== approval.requestedByUserId) {
      throw new Error("agent_tool_approval_run_binding_mismatch");
    }
    if (!canDecideAgentToolApproval({
      role: membership.role,
      actorUserId: input.actorUserId,
      requesterUserId: approval.requestedByUserId,
    })) throw new Error("agent_tool_approval_separation_of_duties_required");

    const action = getAutomationAction(approval.actionId);
    const recomputedHash = hashAgentToolApprovalInput({
      workspaceId: input.workspaceId,
      runId: approval.runId,
      toolCallId: approval.toolCallId,
      toolName: approval.toolName,
      actionId: approval.actionId,
      actionVersion: approval.actionVersion,
      input: approval.inputSnapshot,
    });
    if (!action || action.status !== "available" || !action.runtimeReady
      || action.runtimeTool !== approval.toolName || action.version !== approval.actionVersion
      || !action.approvalRequired || action.approvalPolicy !== "independent_reviewer"
      || recomputedHash !== approval.inputHash) {
      throw new Error("agent_tool_approval_binding_invalid");
    }

    const now = new Date();
    if (!validateAgentToolApprovalExpiry(approval.expiresAt, now)) {
      await tx.update(workspaceAgentToolApprovals).set({ status: "expired", decidedAt: now })
        .where(and(
          eq(workspaceAgentToolApprovals.workspaceId, input.workspaceId),
          eq(workspaceAgentToolApprovals.approvalId, input.approvalId),
          eq(workspaceAgentToolApprovals.status, "pending"),
        ));
      await resumeAgentRunAfterApproval(tx, {
        workspaceId: input.workspaceId, runId: approval.runId, resumeGeneration: run.resumeGeneration,
        actorUserId: input.actorUserId, approvalId: approval.approvalId, decision: "expired",
        priorWorkflowRunId: run.workflowRunId, now,
      });
      return { approvalId: approval.approvalId, status: "expired" as const, runId: approval.runId, resumed: true };
    }

    await tx.update(workspaceAgentToolApprovals).set({
      status: input.decision,
      decidedByUserId: input.actorUserId,
      decisionComment: comment,
      decidedAt: now,
    }).where(and(
      eq(workspaceAgentToolApprovals.workspaceId, input.workspaceId),
      eq(workspaceAgentToolApprovals.approvalId, input.approvalId),
      eq(workspaceAgentToolApprovals.status, "pending"),
    ));

    await resumeAgentRunAfterApproval(tx, {
      workspaceId: input.workspaceId, runId: approval.runId, resumeGeneration: run.resumeGeneration,
      actorUserId: input.actorUserId, approvalId: approval.approvalId, decision: input.decision,
      priorWorkflowRunId: run.workflowRunId, now,
    });
    return { approvalId: approval.approvalId, status: input.decision, runId: approval.runId, resumed: true };
  });
}

async function resumeAgentRunAfterApproval(
  tx: Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0],
  input: {
    workspaceId: number; runId: number; resumeGeneration: number; actorUserId: string | null;
    approvalId: string; decision: "approved" | "rejected" | "expired";
    priorWorkflowRunId: string | null; now: Date;
  },
) {
  const [resumed] = await tx.update(workspaceAgentRuns).set({
    status: "queued",
    resumeGeneration: input.resumeGeneration + 1,
    attemptCount: sql`greatest(${workspaceAgentRuns.attemptCount} - 1, 0)`,
    workflowRunId: null,
    errorCode: null,
    finishedAt: null,
    leaseOwner: null,
    leaseToken: null,
    leaseExpiresAt: null,
    updatedAt: input.now,
  }).where(and(
    eq(workspaceAgentRuns.workspaceId, input.workspaceId),
    eq(workspaceAgentRuns.id, input.runId),
    eq(workspaceAgentRuns.status, "waiting_for_approval"),
  )).returning({ id: workspaceAgentRuns.id });
  if (!resumed) throw new Error("agent_tool_approval_run_transition_conflict");

  const [outbox] = await tx.update(workspaceAgentOutbox).set({
    availableAt: input.now,
    claimedAt: null,
    claimToken: null,
    completedAt: null,
    lastError: null,
  }).where(and(
    eq(workspaceAgentOutbox.workspaceId, input.workspaceId),
    eq(workspaceAgentOutbox.runId, input.runId),
    eq(workspaceAgentOutbox.eventType, "agent.run.requested"),
  )).returning({ id: workspaceAgentOutbox.id });
  if (!outbox) throw new Error("agent_tool_approval_outbox_missing");

  await appendApprovalEvent(tx, {
    workspaceId: input.workspaceId,
    runId: input.runId,
    eventType: "tool.approval_decided",
    payload: {
      approvalId: input.approvalId,
      decision: input.decision,
      actorUserId: input.actorUserId,
      priorWorkflowRunId: input.priorWorkflowRunId,
    },
  });
  await appendApprovalEvent(tx, {
    workspaceId: input.workspaceId,
    runId: input.runId,
    eventType: "run.resumed_for_approval",
    payload: { approvalId: input.approvalId, resumeGeneration: input.resumeGeneration + 1 },
  });
  await tx.insert(activityEvents).values({
    workspaceId: input.workspaceId,
    actorUserId: input.actorUserId,
    eventType: "agent.tool_approval_decided",
    entityType: "agent_run",
    entityId: String(input.runId),
    summary: `Agent tool approval ${input.decision}`,
    metadata: { approvalId: input.approvalId, decision: input.decision },
  });
}


export async function expireAgentToolApprovals(input: { limit?: number; now?: Date } = {}, database = getDb()) {
  const now = input.now ?? new Date();
  const limit = Number.isSafeInteger(input.limit) ? Math.min(100, Math.max(1, input.limit!)) : 25;
  const candidates = await database.select({
    workspaceId: workspaceAgentToolApprovals.workspaceId,
    approvalId: workspaceAgentToolApprovals.approvalId,
    runId: workspaceAgentToolApprovals.runId,
  }).from(workspaceAgentToolApprovals).where(and(
    eq(workspaceAgentToolApprovals.status, "pending"),
    lte(workspaceAgentToolApprovals.expiresAt, now),
  )).orderBy(workspaceAgentToolApprovals.expiresAt).limit(limit);

  let expired = 0;
  let resumed = 0;
  for (const candidate of candidates) {
    const outcome = await database.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${candidate.runId}::bigint)`);
      const [approval] = await tx.select().from(workspaceAgentToolApprovals).where(and(
        eq(workspaceAgentToolApprovals.workspaceId, candidate.workspaceId),
        eq(workspaceAgentToolApprovals.approvalId, candidate.approvalId),
      )).for("update").limit(1);
      if (!approval || approval.status !== "pending" || approval.expiresAt > now) return "skipped" as const;

      const [run] = await tx.select({
        status: workspaceAgentRuns.status,
        resumeGeneration: workspaceAgentRuns.resumeGeneration,
        workflowRunId: workspaceAgentRuns.workflowRunId,
      }).from(workspaceAgentRuns).where(and(
        eq(workspaceAgentRuns.workspaceId, candidate.workspaceId),
        eq(workspaceAgentRuns.id, candidate.runId),
      )).for("update").limit(1);

      await tx.update(workspaceAgentToolApprovals).set({
        status: "expired",
        decidedAt: now,
      }).where(and(
        eq(workspaceAgentToolApprovals.workspaceId, candidate.workspaceId),
        eq(workspaceAgentToolApprovals.approvalId, candidate.approvalId),
        eq(workspaceAgentToolApprovals.status, "pending"),
      ));

      if (!run || run.status !== "waiting_for_approval") return "expired" as const;
      await resumeAgentRunAfterApproval(tx, {
        workspaceId: candidate.workspaceId,
        runId: candidate.runId,
        resumeGeneration: run.resumeGeneration,
        actorUserId: null,
        approvalId: candidate.approvalId,
        decision: "expired",
        priorWorkflowRunId: run.workflowRunId,
        now,
      });
      return "resumed" as const;
    });
    if (outcome !== "skipped") expired += 1;
    if (outcome === "resumed") resumed += 1;
  }
  return { checked: candidates.length, expired, resumed };
}
