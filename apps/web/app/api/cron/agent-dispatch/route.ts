import { timingSafeEqual } from "node:crypto";
import { and, desc, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { start } from "workflow/api";
import { HookConflictError } from "workflow/errors";
import { getDb } from "@/lib/db";
import {
  activityEvents,
  workspaceAgentOutbox,
  workspaceAgentRunEvents,
  workspaceAgentRuns,
  workspaceMembers,
} from "@/lib/db/schema";
import { agentRunWorkflow } from "@/lib/agent/agent-workflow";
import { startAgentTraceSpan, finishAgentTraceSpan } from "@/lib/agent/agent-tracing";
import { classifyAgentDispatchFailure, getAgentDispatchRetryDelayMs, shouldRetryAgentDispatch } from "@/lib/agent/agent-dispatch-policy";
import { reconcileAutomationWorkflowLifecycles } from "@/lib/agent/automation-workflow-lifecycle";
import { expireAgentToolApprovals } from "@/lib/agent/agent-tool-approval-store";
import {
  AGENT_DISPATCH_BATCH_SIZE,
  AGENT_OUTBOX_CLAIM_STALE_MS,
  classifyAgentRunRecovery,
} from "@/lib/agent/agent-run-lease-policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;


function hasValidCronSecret(request: Request) {
  const configured = process.env.CRON_SECRET;
  const supplied = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!configured || !supplied) return false;
  const expected = Buffer.from(configured);
  const actual = Buffer.from(supplied);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

async function startOrRecoverAgentWorkflow(input: {
  runId: number;
  workspaceId: number;
  userId: string;
  role: string;
  resumeGeneration: number;
}) {
  const baseToken = `ox:agent-run:${input.workspaceId}:${input.runId}`;
  const token = input.resumeGeneration > 0 ? `${baseToken}:resume:${input.resumeGeneration}` : baseToken;
  try {
    const workflow = await start(agentRunWorkflow, [{
      runId: input.runId,
      workspaceId: input.workspaceId,
      userId: input.userId,
      role: input.role,
    }], {
      experimental_hook: { token, experimental_minRetention: "30 days" },
    });
    return workflow.runId;
  } catch (error) {
    if (!HookConflictError.is(error)) throw error;
    const existingRunId = error.conflictingRunId;
    if (typeof existingRunId !== "string" || existingRunId.length === 0) {
      throw new Error("workflow_enqueue_conflict_missing_run_id");
    }
    return existingRunId;
  }
}

async function failExhaustedRun(input: {
  runId: number;
  workspaceId: number;
  outboxId: number;
  claimToken: string;
}) {
  const now = new Date();
  await getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${input.runId}::bigint)`);
    const [outbox] = await tx.select({
      claimToken: workspaceAgentOutbox.claimToken,
      completedAt: workspaceAgentOutbox.completedAt,
    }).from(workspaceAgentOutbox).where(and(
      eq(workspaceAgentOutbox.id, input.outboxId),
      eq(workspaceAgentOutbox.workspaceId, input.workspaceId),
    )).for("update").limit(1);
    if (!outbox || outbox.claimToken !== input.claimToken || outbox.completedAt) return;

    const [run] = await tx.select({
      status: workspaceAgentRuns.status,
      attemptCount: workspaceAgentRuns.attemptCount,
      maxAttempts: workspaceAgentRuns.maxAttempts,
      leaseExpiresAt: workspaceAgentRuns.leaseExpiresAt,
      cancelRequestedAt: workspaceAgentRuns.cancelRequestedAt,
    }).from(workspaceAgentRuns).where(and(
      eq(workspaceAgentRuns.id, input.runId),
      eq(workspaceAgentRuns.workspaceId, input.workspaceId),
    )).for("update").limit(1);

    if (!run || !["queued", "running"].includes(run.status)) {
      await tx.update(workspaceAgentOutbox).set({ completedAt: now }).where(and(
        eq(workspaceAgentOutbox.id, input.outboxId),
        eq(workspaceAgentOutbox.claimToken, input.claimToken),
        isNull(workspaceAgentOutbox.completedAt),
      ));
      return;
    }
    const expired = run.status === "queued" || !run.leaseExpiresAt || run.leaseExpiresAt <= now;
    if (!expired || run.attemptCount < run.maxAttempts) return;

    const cancelled = Boolean(run.cancelRequestedAt);
    const errorCode = "agent_run_attempts_exhausted";
    await tx.update(workspaceAgentRuns).set({
      status: cancelled ? "cancelled" : "failed",
      ...(cancelled ? {} : { errorCode }),
      finishedAt: now,
      updatedAt: now,
      leaseOwner: null,
      leaseToken: null,
      leaseExpiresAt: null,
    }).where(and(
      eq(workspaceAgentRuns.id, input.runId),
      eq(workspaceAgentRuns.workspaceId, input.workspaceId),
      eq(workspaceAgentRuns.status, run.status),
      gte(workspaceAgentRuns.attemptCount, workspaceAgentRuns.maxAttempts),
      or(
        eq(workspaceAgentRuns.status, "queued"),
        and(
          eq(workspaceAgentRuns.status, "running"),
          or(isNull(workspaceAgentRuns.leaseExpiresAt), lte(workspaceAgentRuns.leaseExpiresAt, now)),
        ),
      ),
    )).returning({ id: workspaceAgentRuns.id });

    const [last] = await tx.select({
      sequence: workspaceAgentRunEvents.sequence,
    }).from(workspaceAgentRunEvents).where(and(
      eq(workspaceAgentRunEvents.runId, input.runId),
      eq(workspaceAgentRunEvents.workspaceId, input.workspaceId),
    )).orderBy(sql`${workspaceAgentRunEvents.sequence} desc`).limit(1);

    await tx.insert(workspaceAgentRunEvents).values({
      workspaceId: input.workspaceId,
      runId: input.runId,
      sequence: (last?.sequence ?? 0) + 1,
      eventType: cancelled ? "run.cancelled" : "run.failed",
      payload: cancelled ? {} : { errorCode },
    }).onConflictDoNothing();

    await tx.update(workspaceAgentOutbox).set({
      completedAt: now,
      lastError: cancelled ? "cancelled" : errorCode,
    }).where(and(
      eq(workspaceAgentOutbox.id, input.outboxId),
      eq(workspaceAgentOutbox.claimToken, input.claimToken),
      isNull(workspaceAgentOutbox.completedAt),
    ));
  });
}

async function failDispatchExhausted(input: {
  runId: number;
  workspaceId: number;
  outboxId: number;
  claimToken: string;
  requestedBy: string | null;
  errorCode: string;
}) {
  const now = new Date();
  await getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${input.runId}::bigint)`);
    const [run] = await tx.select({
      status: workspaceAgentRuns.status,
      leaseExpiresAt: workspaceAgentRuns.leaseExpiresAt,
      cancelRequestedAt: workspaceAgentRuns.cancelRequestedAt,
    }).from(workspaceAgentRuns).where(and(
      eq(workspaceAgentRuns.id, input.runId),
      eq(workspaceAgentRuns.workspaceId, input.workspaceId),
    )).for("update").limit(1);
    if (!run || !["queued", "running"].includes(run.status)) {
      await tx.update(workspaceAgentOutbox).set({ completedAt: now }).where(and(
        eq(workspaceAgentOutbox.id, input.outboxId),
        eq(workspaceAgentOutbox.claimToken, input.claimToken),
        isNull(workspaceAgentOutbox.completedAt),
      ));
      return;
    }
    if (run.status === "running" && run.leaseExpiresAt && run.leaseExpiresAt > now) return;

    const cancelled = Boolean(run.cancelRequestedAt);
    const terminalErrorCode = cancelled ? null : input.errorCode;
    await tx.update(workspaceAgentRuns).set({
      status: cancelled ? "cancelled" : "failed",
      ...(terminalErrorCode ? { errorCode: terminalErrorCode } : {}),
      finishedAt: now,
      leaseOwner: null,
      leaseToken: null,
      leaseExpiresAt: null,
      updatedAt: now,
    }).where(and(
      eq(workspaceAgentRuns.id, input.runId),
      eq(workspaceAgentRuns.workspaceId, input.workspaceId),
      inArray(workspaceAgentRuns.status, ["queued", "running"]),
    ));
    const [last] = await tx.select({ sequence: workspaceAgentRunEvents.sequence })
      .from(workspaceAgentRunEvents)
      .where(and(
        eq(workspaceAgentRunEvents.runId, input.runId),
        eq(workspaceAgentRunEvents.workspaceId, input.workspaceId),
      )).orderBy(desc(workspaceAgentRunEvents.sequence)).limit(1);
    await tx.insert(workspaceAgentRunEvents).values({
      workspaceId: input.workspaceId,
      runId: input.runId,
      sequence: (last?.sequence ?? 0) + 1,
      eventType: cancelled ? "run.cancelled" : "run.failed",
      payload: cancelled ? {} : { errorCode: input.errorCode },
    }).onConflictDoNothing();
    await tx.insert(activityEvents).values({
      workspaceId: input.workspaceId,
      actorUserId: input.requestedBy,
      eventType: cancelled ? "agent.run.cancelled" : "agent.run.failed",
      entityType: "agent_run",
      entityId: String(input.runId),
      summary: cancelled ? "Agent run cancelled" : "Agent workflow could not be dispatched",
      metadata: cancelled ? {} : { errorCode: input.errorCode },
    });
    await tx.update(workspaceAgentOutbox).set({
      completedAt: now,
      lastError: input.errorCode,
    }).where(and(
      eq(workspaceAgentOutbox.id, input.outboxId),
      eq(workspaceAgentOutbox.claimToken, input.claimToken),
      isNull(workspaceAgentOutbox.completedAt),
    ));
  });
}

export async function GET(request: Request) {
  if (!process.env.CRON_SECRET) {
    return NextResponse.json({ error: "Agent dispatch is not configured." }, { status: 503 });
  }
  if (!hasValidCronSecret(request)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  const expiredToolApprovals = await expireAgentToolApprovals();
  const workflowLifecycle = await reconcileAutomationWorkflowLifecycles();
  const now = new Date();
  const staleClaim = new Date(now.getTime() - AGENT_OUTBOX_CLAIM_STALE_MS);
  const candidates = await getDb().select({
    outboxId: workspaceAgentOutbox.id,
    workspaceId: workspaceAgentOutbox.workspaceId,
    runId: workspaceAgentOutbox.runId,
    traceId: workspaceAgentRuns.traceId,
    status: workspaceAgentRuns.status,
    resumeGeneration: workspaceAgentRuns.resumeGeneration,
    requestedBy: workspaceAgentRuns.requestedBy,
    attemptCount: workspaceAgentRuns.attemptCount,
    maxAttempts: workspaceAgentRuns.maxAttempts,
    leaseExpiresAt: workspaceAgentRuns.leaseExpiresAt,
    workflowRunId: workspaceAgentRuns.workflowRunId,
    updatedAt: workspaceAgentRuns.updatedAt,
  }).from(workspaceAgentOutbox)
    .innerJoin(workspaceAgentRuns, and(
      eq(workspaceAgentRuns.id, workspaceAgentOutbox.runId),
      eq(workspaceAgentRuns.workspaceId, workspaceAgentOutbox.workspaceId),
    ))
    .where(and(
      isNull(workspaceAgentOutbox.completedAt),
      isNull(workspaceAgentRuns.workflowRunId),
      lte(workspaceAgentOutbox.availableAt, now),
      or(isNull(workspaceAgentOutbox.claimedAt), lte(workspaceAgentOutbox.claimedAt, staleClaim)),
      or(
        eq(workspaceAgentRuns.status, "queued"),
        and(
          eq(workspaceAgentRuns.status, "running"),
          or(isNull(workspaceAgentRuns.leaseExpiresAt), lte(workspaceAgentRuns.leaseExpiresAt, now)),
        ),
      ),
    ))
    .orderBy(workspaceAgentOutbox.availableAt, workspaceAgentOutbox.id)
    .limit(AGENT_DISPATCH_BATCH_SIZE);

  let claimed = 0;
  let started = 0;
  let exhausted = 0;
  let skipped = 0;
  let failed = 0;

  for (const candidate of candidates) {
    const claimToken = crypto.randomUUID();
    const [outboxClaim] = await getDb().update(workspaceAgentOutbox).set({
      claimedAt: now,
      claimToken,
      attemptCount: sql`${workspaceAgentOutbox.attemptCount} + 1`,
    }).where(and(
      eq(workspaceAgentOutbox.id, candidate.outboxId),
      isNull(workspaceAgentOutbox.completedAt),
      or(isNull(workspaceAgentOutbox.claimedAt), lte(workspaceAgentOutbox.claimedAt, staleClaim)),
    )).returning({
      id: workspaceAgentOutbox.id,
      attemptCount: workspaceAgentOutbox.attemptCount,
    });

    if (!outboxClaim) {
      skipped += 1;
      continue;
    }
    claimed += 1;

    const recoveryDecision = classifyAgentRunRecovery({
      status: candidate.status,
      attemptCount: candidate.attemptCount,
      maxAttempts: candidate.maxAttempts,
      leaseExpiresAt: candidate.leaseExpiresAt,
    }, now);
    if (recoveryDecision === "attempts_exhausted") {
      await failExhaustedRun({
        runId: candidate.runId,
        workspaceId: candidate.workspaceId,
        outboxId: candidate.outboxId,
        claimToken,
      });
      exhausted += 1;
      continue;
    }

    if (recoveryDecision !== "dispatch") {
      await getDb().update(workspaceAgentOutbox).set({ claimedAt: null, claimToken: null }).where(and(
        eq(workspaceAgentOutbox.id, candidate.outboxId),
        eq(workspaceAgentOutbox.claimToken, claimToken),
      ));
      skipped += 1;
      continue;
    }

    if (!candidate.requestedBy) {
      await getDb().update(workspaceAgentOutbox).set({
        claimedAt: null,
        claimToken: null,
        availableAt: new Date(now.getTime() + 5 * 60_000),
        lastError: "requester_missing",
      }).where(and(
        eq(workspaceAgentOutbox.id, candidate.outboxId),
        eq(workspaceAgentOutbox.claimToken, claimToken),
      ));
      failed += 1;
      continue;
    }

    const [membership] = await getDb().select({
      role: workspaceMembers.role,
    }).from(workspaceMembers).where(and(
      eq(workspaceMembers.workspaceId, candidate.workspaceId),
      eq(workspaceMembers.userId, candidate.requestedBy),
    )).limit(1);

    if (!membership) {
      await getDb().update(workspaceAgentOutbox).set({
        claimedAt: null,
        claimToken: null,
        availableAt: new Date(now.getTime() + 5 * 60_000),
        lastError: "requester_membership_missing",
      }).where(and(
        eq(workspaceAgentOutbox.id, candidate.outboxId),
        eq(workspaceAgentOutbox.claimToken, claimToken),
      ));
      failed += 1;
      continue;
    }

    let dispatchSpan: { spanId: string; startedAtMs: number } | null = null;
    try {
      dispatchSpan = await startAgentTraceSpan({
        traceId: candidate.traceId,
        workspaceId: candidate.workspaceId,
        runId: candidate.runId,
        name: "workflow.dispatch",
        kind: "workflow",
      });
    } catch { /* tracing is best-effort */ }
    try {
      const workflowRunId = await startOrRecoverAgentWorkflow({
        runId: candidate.runId,
        workspaceId: candidate.workspaceId,
        userId: candidate.requestedBy,
        role: membership.role,
        resumeGeneration: candidate.resumeGeneration,
      });
      if (dispatchSpan) {
        try { await finishAgentTraceSpan({ ...dispatchSpan, status: "succeeded" }); } catch { /* best-effort */ }
      }
      await getDb().update(workspaceAgentRuns).set({
        workflowRunId,
        updatedAt: new Date(),
      }).where(and(
        eq(workspaceAgentRuns.id, candidate.runId),
        eq(workspaceAgentRuns.workspaceId, candidate.workspaceId),
        eq(workspaceAgentRuns.resumeGeneration, candidate.resumeGeneration),
        or(eq(workspaceAgentRuns.status, "queued"), eq(workspaceAgentRuns.status, "running")),
      ));
      started += 1;
    } catch (error) {
      const failure = classifyAgentDispatchFailure(error);
      if (dispatchSpan) {
        try {
          await finishAgentTraceSpan({
            ...dispatchSpan,
            status: "failed",
            attributes: { error_code: failure.errorCode, failure_class: failure.failureClass },
          });
        } catch { /* best-effort */ }
      }
      if (shouldRetryAgentDispatch({
        attemptCount: outboxClaim.attemptCount,
        failureClass: failure.failureClass,
      })) {
        await getDb().update(workspaceAgentOutbox).set({
          claimedAt: null,
          claimToken: null,
          availableAt: new Date(now.getTime() + getAgentDispatchRetryDelayMs(outboxClaim.attemptCount)),
          lastError: failure.errorCode,
        }).where(and(
          eq(workspaceAgentOutbox.id, candidate.outboxId),
          eq(workspaceAgentOutbox.claimToken, claimToken),
          isNull(workspaceAgentOutbox.completedAt),
        ));
      } else {
        await failDispatchExhausted({
          runId: candidate.runId,
          workspaceId: candidate.workspaceId,
          outboxId: candidate.outboxId,
          claimToken,
          requestedBy: candidate.requestedBy,
          errorCode: failure.failureClass === "configuration"
            ? "workflow_dispatch_configuration"
            : "workflow_dispatch_attempts_exhausted",
        });
      }
      failed += 1;
    }
  }

  return NextResponse.json({
    checkedAt: now.toISOString(),
    candidates: candidates.length,
    claimed,
    started,
    exhausted,
    skipped,
    failed,
    batchLimitReached: candidates.length === AGENT_DISPATCH_BATCH_SIZE,
    expiredToolApprovals,
    workflowLifecycle,
  }, { headers: { "Cache-Control": "no-store" } });
}
