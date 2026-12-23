import { and, eq, lt, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { getDb } from "../db";
import { canApproveAutomationStep, hashAutomationStepInput, isAutomationApprovalBoundToStep } from "./automation-execution";
import { getAutomationAction, isAutomationAutonomyMode, validateAutomationActionOutput } from "./automation-actions";
import { capabilitiesForAutomationRole, evaluateAutomationActionPolicy } from "./automation-policy";
import { validateAutomationDispatchSnapshot } from "./automation-dispatch-snapshot";
import { getAutomationStepAdapter } from "./automation-step-adapters";
import {
  workspaceAgentRunEvents,
  workspaceAgentRuns,
  workspaceAutomationRuns,
  workspaceAutomationStepApprovals,
  workspaceAutomationStepCheckpoints,
  workspaceAutomationStepEffects,
  workspaceAutomationSteps,
  workspaceMembers,
  workspaces,
} from "../db/schema";

export async function recordAutomationStepApproval(input: {
  workspaceId: number;
  automationRunId: number;
  automationId: string;
  stepId: string;
  actorUserId: string;
  decision: "approved" | "rejected";
  comment?: string;
  expiresAt?: Date | null;
}, database = getDb()) {
  if (!Number.isSafeInteger(input.workspaceId) || input.workspaceId <= 0
    || !Number.isSafeInteger(input.automationRunId) || input.automationRunId <= 0
    || !input.automationId || !input.stepId || !input.actorUserId) {
    throw new Error("automation_approval_identity_invalid");
  }
  const comment = input.comment?.trim() ?? "";
  if (comment.length > 2000) throw new Error("automation_approval_comment_too_long");
  const expiresAt = input.expiresAt ?? new Date(Date.now() + 24 * 60 * 60 * 1000);
  if (expiresAt && (!Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()
    || expiresAt.getTime() > Date.now() + 30 * 24 * 60 * 60 * 1000)) {
    throw new Error("automation_approval_expiry_invalid");
  }

  return database.transaction(async (tx) => {
    const [membership] = await tx.select({
      role: workspaceMembers.role,
    }).from(workspaceMembers).where(and(
      eq(workspaceMembers.workspaceId, input.workspaceId),
      eq(workspaceMembers.userId, input.actorUserId),
    )).for("update").limit(1);
    if (!membership || !["owner", "admin"].includes(membership.role)) {
      throw new Error("automation_approval_forbidden");
    }

    const [step] = await tx.select({
      workspaceId: workspaceAutomationSteps.workspaceId,
      automationRunId: workspaceAutomationSteps.automationRunId,
      automationId: workspaceAutomationSteps.automationId,
      automationVersion: workspaceAutomationSteps.automationVersion,
      definitionDigest: workspaceAutomationSteps.definitionDigest,
      stepId: workspaceAutomationSteps.stepId,
      actionId: workspaceAutomationSteps.actionId,
      actionVersion: workspaceAutomationSteps.actionVersion,
      inputHash: workspaceAutomationSteps.inputHash,
      correlationId: workspaceAutomationSteps.correlationId,
      causationId: workspaceAutomationSteps.causationId,
      inputSnapshot: workspaceAutomationSteps.inputSnapshot,
      actionClass: workspaceAutomationSteps.actionClass,
      approvalRequired: workspaceAutomationSteps.approvalRequired,
      status: workspaceAutomationSteps.status,
    }).from(workspaceAutomationSteps).where(and(
      eq(workspaceAutomationSteps.workspaceId, input.workspaceId),
      eq(workspaceAutomationSteps.automationRunId, input.automationRunId),
      eq(workspaceAutomationSteps.stepId, input.stepId),
    )).for("update").limit(1);
    if (!step || step.automationId !== input.automationId) throw new Error("automation_step_not_found");
    if (!step.approvalRequired) throw new Error("automation_step_not_awaiting_approval");

    const [run] = await tx.select({
      automationId: workspaceAutomationRuns.automationId,
      version: workspaceAutomationRuns.version,
      snapshot: workspaceAutomationRuns.snapshot,
      requestedByUserIdSnapshot: workspaceAutomationRuns.requestedByUserIdSnapshot,
      agentRunId: workspaceAutomationRuns.agentRunId,
    }).from(workspaceAutomationRuns).where(and(
      eq(workspaceAutomationRuns.workspaceId, input.workspaceId),
      eq(workspaceAutomationRuns.id, input.automationRunId),
    )).for("update").limit(1);
    if (!run || run.automationId !== step.automationId || run.version !== step.automationVersion) {
      throw new Error("automation_approval_run_binding_mismatch");
    }
    const validatedRun = validateAutomationDispatchSnapshot({
      persistedSnapshot: run.snapshot,
      queuedSnapshot: run.snapshot,
      identity: {
        automationId: run.automationId,
        workspaceId: input.workspaceId,
        version: run.version,
      },
    });
    if (!canApproveAutomationStep({
      role: membership.role,
      actorUserId: input.actorUserId,
      requesterUserId: run.requestedByUserIdSnapshot,
    })) {
      throw new Error("automation_approval_separation_of_duties_required");
    }
    const action = getAutomationAction(step.actionId);
    const expectedInputHash = hashAutomationStepInput({
      workspaceId: step.workspaceId,
      automationRunId: step.automationRunId,
      automationId: step.automationId,
      automationVersion: step.automationVersion,
      definitionDigest: step.definitionDigest,
      stepId: step.stepId,
      actionId: step.actionId,
      actionVersion: step.actionVersion,
      actionClass: step.actionClass,
      input: step.inputSnapshot,
    });
    if (!validatedRun.valid || validatedRun.digest !== step.definitionDigest
      || expectedInputHash !== step.inputHash
      || !action || action.status !== "available" || !action.approvalRequired
      || action.approvalPolicy !== "independent_reviewer"
      || action.version !== step.actionVersion || action.actionClass !== step.actionClass) {
      throw new Error("automation_approval_binding_invalid");
    }
    const [existing] = await tx.select({
      decision: workspaceAutomationStepApprovals.decision,
      actorUserId: workspaceAutomationStepApprovals.actorUserId,
      comment: workspaceAutomationStepApprovals.comment,
      expiresAt: workspaceAutomationStepApprovals.expiresAt,
      inputHash: workspaceAutomationStepApprovals.inputHash,
      correlationId: workspaceAutomationStepApprovals.correlationId,
      causationId: workspaceAutomationStepApprovals.causationId,
    }).from(workspaceAutomationStepApprovals).where(and(
      eq(workspaceAutomationStepApprovals.workspaceId, input.workspaceId),
      eq(workspaceAutomationStepApprovals.automationRunId, input.automationRunId),
      eq(workspaceAutomationStepApprovals.stepId, input.stepId),
      eq(workspaceAutomationStepApprovals.inputHash, step.inputHash),
    )).limit(1);
    if (existing) {
      if (existing.decision !== input.decision || existing.actorUserId !== input.actorUserId
        || existing.comment !== comment
        || existing.correlationId !== step.correlationId
        || existing.causationId !== step.causationId
        || (input.expiresAt !== undefined && input.expiresAt !== null && existing.expiresAt?.getTime() !== expiresAt.getTime())) {
        throw new Error("automation_approval_conflict");
      }
      return {
        stepId: step.stepId,
        decision: existing.decision,
        status: step.status,
        inputHash: step.inputHash,
        correlationId: step.correlationId,
        causationId: step.causationId,
      };
    }
    if (step.status !== "awaiting_approval") throw new Error("automation_step_not_awaiting_approval");

    const values = {
      workspaceId: step.workspaceId,
      automationRunId: step.automationRunId,
      stepId: step.stepId,
      automationId: step.automationId,
      automationVersion: step.automationVersion,
      definitionDigest: step.definitionDigest,
      actionId: step.actionId,
      actionVersion: step.actionVersion,
      inputHash: step.inputHash,
      correlationId: step.correlationId,
      causationId: step.causationId,
      decision: input.decision,
      actorUserId: input.actorUserId,
      comment,
      expiresAt,
    } as const;

    await tx.insert(workspaceAutomationStepApprovals).values(values).onConflictDoNothing();
    const [updated] = await tx.update(workspaceAutomationSteps).set({
      status: input.decision === "approved" ? "pending" : "blocked",
      errorCode: input.decision === "approved" ? null : "approval_rejected",
      updatedAt: new Date(),
    }).where(and(
      eq(workspaceAutomationSteps.workspaceId, input.workspaceId),
      eq(workspaceAutomationSteps.automationRunId, input.automationRunId),
      eq(workspaceAutomationSteps.stepId, input.stepId),
      eq(workspaceAutomationSteps.status, "awaiting_approval"),
      eq(workspaceAutomationSteps.inputHash, step.inputHash),
    )).returning({ id: workspaceAutomationSteps.id });
    if (!updated) throw new Error("automation_approval_step_transition_conflict");

    return {
      stepId: step.stepId,
      decision: input.decision,
      status: input.decision === "approved" ? "pending" as const : "blocked" as const,
      inputHash: step.inputHash,
      correlationId: step.correlationId,
      causationId: step.causationId,
    };
  });
}


const AUTOMATION_STEP_LEASE_MS = 60_000;
const AUTOMATION_STEP_MAX_ATTEMPTS = 5;

function safeStepOutput(output: unknown): Record<string, unknown> {
  if (!output || typeof output !== "object" || Array.isArray(output)) {
    throw new Error("automation_step_output_invalid");
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(output);
  } catch {
    throw new Error("automation_step_output_invalid");
  }
  if (typeof serialized !== "string" || Buffer.byteLength(serialized, "utf8") > 48 * 1024) {
    throw new Error("automation_step_output_too_large");
  }
  let normalized: unknown;
  try {
    normalized = JSON.parse(serialized);
    hashAutomationStepInput(normalized);
  } catch {
    throw new Error("automation_step_output_invalid");
  }
  if (!normalized || typeof normalized !== "object" || Array.isArray(normalized)) {
    throw new Error("automation_step_output_invalid");
  }
  return normalized as Record<string, unknown>;
}

export async function claimAutomationStep(input: {
  workspaceId: number;
  automationRunId: number;
  stepId: string;
  now?: Date;
}) {
  const now = input.now ?? new Date();
  return getDb().transaction(async (tx) => {
    // This authoritative check is serialized with workspace pause/resume.
    await tx.execute(sql`select pg_advisory_xact_lock(${input.workspaceId}::bigint)`);
    const [executionControl] = await tx.select({
      enabled: workspaces.automationExecutionEnabled,
    }).from(workspaces).where(eq(workspaces.id, input.workspaceId)).for("update").limit(1);
    if (!executionControl?.enabled) {
      return { status: "paused" as const, reason: "workspace_execution_disabled" as const };
    }

    const [step] = await tx.select().from(workspaceAutomationSteps).where(and(
      eq(workspaceAutomationSteps.workspaceId, input.workspaceId),
      eq(workspaceAutomationSteps.automationRunId, input.automationRunId),
      eq(workspaceAutomationSteps.stepId, input.stepId),
    )).for("update", { skipLocked: true }).limit(1);
    if (!step) return { status: "not_found" as const };

    const [run] = await tx.select({
      automationId: workspaceAutomationRuns.automationId,
      version: workspaceAutomationRuns.version,
      snapshot: workspaceAutomationRuns.snapshot,
      agentRunId: workspaceAutomationRuns.agentRunId,
      requestedByUserIdSnapshot: workspaceAutomationRuns.requestedByUserIdSnapshot,
    }).from(workspaceAutomationRuns).where(and(
      eq(workspaceAutomationRuns.workspaceId, input.workspaceId),
      eq(workspaceAutomationRuns.id, input.automationRunId),
    )).limit(1);
    if (!run || run.automationId !== step.automationId || run.version !== step.automationVersion) {
      await tx.update(workspaceAutomationSteps).set({
        status: "blocked", errorCode: "automation_step_run_binding_invalid", updatedAt: now,
      }).where(eq(workspaceAutomationSteps.id, step.id));
      return { status: "blocked" as const, reason: "run_binding_invalid" as const };
    }

    const [agentRun] = await tx.select({
      status: workspaceAgentRuns.status,
      cancelRequestedAt: workspaceAgentRuns.cancelRequestedAt,
    }).from(workspaceAgentRuns).where(and(
      eq(workspaceAgentRuns.workspaceId, input.workspaceId),
      eq(workspaceAgentRuns.id, run.agentRunId),
    )).limit(1);
    if (!agentRun || agentRun.status === "cancelled" || agentRun.cancelRequestedAt) {
      await tx.update(workspaceAutomationSteps).set({
        status: "cancelled",
        errorCode: "automation_run_cancelled",
        claimToken: null,
        claimedAt: null,
        leaseExpiresAt: null,
        completedAt: now,
        updatedAt: now,
      }).where(eq(workspaceAutomationSteps.id, step.id));
      return { status: "cancelled" as const, reason: "run_cancelled" as const };
    }

    const validatedRun = validateAutomationDispatchSnapshot({
      persistedSnapshot: run.snapshot,
      queuedSnapshot: run.snapshot,
      identity: {
        automationId: run.automationId,
        workspaceId: input.workspaceId,
        version: run.version,
      },
    });
    if (!validatedRun.valid || validatedRun.digest !== step.definitionDigest) {
      await tx.update(workspaceAutomationSteps).set({
        status: "blocked", errorCode: "automation_step_definition_binding_invalid", updatedAt: now,
      }).where(eq(workspaceAutomationSteps.id, step.id));
      return { status: "blocked" as const, reason: "definition_binding_invalid" as const };
    }

    const expectedInputHash = hashAutomationStepInput({
      workspaceId: step.workspaceId,
      automationRunId: step.automationRunId,
      automationId: step.automationId,
      automationVersion: step.automationVersion,
      definitionDigest: step.definitionDigest,
      stepId: step.stepId,
      actionId: step.actionId,
      actionVersion: step.actionVersion,
      actionClass: step.actionClass,
      input: step.inputSnapshot,
    });
    if (expectedInputHash !== step.inputHash) {
      await tx.update(workspaceAutomationSteps).set({
        status: "blocked", errorCode: "automation_step_input_hash_mismatch", updatedAt: now,
      }).where(eq(workspaceAutomationSteps.id, step.id));
      return { status: "blocked" as const, reason: "input_hash_mismatch" as const };
    }

    const [checkpoint] = await tx.select({
      inputHash: workspaceAutomationStepCheckpoints.inputHash,
      outcome: workspaceAutomationStepCheckpoints.outcome,
      output: workspaceAutomationStepCheckpoints.output,
      errorCode: workspaceAutomationStepCheckpoints.errorCode,
      correlationId: workspaceAutomationStepCheckpoints.correlationId,
      causationId: workspaceAutomationStepCheckpoints.causationId,
    }).from(workspaceAutomationStepCheckpoints).where(and(
      eq(workspaceAutomationStepCheckpoints.workspaceId, input.workspaceId),
      eq(workspaceAutomationStepCheckpoints.automationRunId, input.automationRunId),
      eq(workspaceAutomationStepCheckpoints.stepId, input.stepId),
    )).limit(1);
    if (checkpoint) {
      if (checkpoint.inputHash !== step.inputHash
        || checkpoint.correlationId !== step.correlationId
        || checkpoint.causationId !== step.causationId) {
        await tx.update(workspaceAutomationSteps).set({ status: "blocked", errorCode: "automation_step_checkpoint_binding_mismatch", updatedAt: now }).where(eq(workspaceAutomationSteps.id, step.id));
        return { status: "blocked" as const, reason: "checkpoint_binding_mismatch" as const };
      }
      await tx.update(workspaceAutomationSteps).set({
        status: checkpoint.outcome,
        output: checkpoint.output,
        errorCode: checkpoint.errorCode,
        claimToken: null,
        claimedAt: null,
        leaseExpiresAt: null,
        completedAt: now,
        updatedAt: now,
      }).where(eq(workspaceAutomationSteps.id, step.id));
      return {
        status: checkpoint.outcome as "succeeded" | "failed",
        replayed: true as const,
        output: checkpoint.output,
        correlationId: step.correlationId,
        causationId: step.causationId,
      };
    }

    if (["succeeded", "failed", "blocked", "cancelled"].includes(step.status)) {
      return { status: step.status as "succeeded" | "failed" | "blocked" | "cancelled", replayed: false as const };
    }
    if (step.status === "running" && step.leaseExpiresAt && step.leaseExpiresAt > now) {
      return { status: "busy" as const };
    }

    const [previousStep] = await tx.select({
      status: workspaceAutomationSteps.status,
    }).from(workspaceAutomationSteps).where(and(
      eq(workspaceAutomationSteps.workspaceId, input.workspaceId),
      eq(workspaceAutomationSteps.automationRunId, input.automationRunId),
      lt(workspaceAutomationSteps.stepOrder, step.stepOrder),
    )).orderBy(sql`${workspaceAutomationSteps.stepOrder} desc`).limit(1).for("share");
    if (previousStep && previousStep.status !== "succeeded") {
      if (["failed", "blocked", "cancelled"].includes(previousStep.status)) {
        await tx.update(workspaceAutomationSteps).set({
          status: "blocked",
          errorCode: "automation_step_dependency_failed",
          updatedAt: now,
        }).where(eq(workspaceAutomationSteps.id, step.id));
        return { status: "blocked" as const, reason: "dependency_failed" as const };
      }
      return { status: "pending" as const, reason: "dependency_pending" as const };
    }

    if (step.attemptCount >= AUTOMATION_STEP_MAX_ATTEMPTS) {
      await tx.update(workspaceAutomationSteps).set({
        status: "failed", errorCode: "automation_step_attempt_limit", completedAt: now, updatedAt: now,
        claimToken: null, claimedAt: null, leaseExpiresAt: null,
      }).where(eq(workspaceAutomationSteps.id, step.id));
      return { status: "failed" as const, reason: "attempt_limit" as const };
    }

    const autonomy = validatedRun.snapshot.autonomy;
    const action = getAutomationAction(step.actionId);
    if (!isAutomationAutonomyMode(autonomy) || !action || action.status !== "available"
      || action.version !== step.actionVersion || action.actionClass !== step.actionClass
      || !action.allowedAutonomy.includes(autonomy)) {
      await tx.update(workspaceAutomationSteps).set({
        status: "blocked", errorCode: "automation_step_action_unavailable", updatedAt: now,
      }).where(eq(workspaceAutomationSteps.id, step.id));
      return { status: "blocked" as const, reason: "action_unavailable" as const };
    }

    const [principal] = run.requestedByUserIdSnapshot ? await tx.select({
      role: workspaceMembers.role,
    }).from(workspaceMembers).where(and(
      eq(workspaceMembers.workspaceId, input.workspaceId),
      eq(workspaceMembers.userId, run.requestedByUserIdSnapshot),
    )).limit(1) : [];
    const canWrite = principal && ["owner", "admin", "editor"].includes(principal.role);
    if (!principal || (step.actionClass === "workspace_write" && !canWrite)
      || step.actionClass === "restricted" || step.actionClass === "external_write") {
      await tx.update(workspaceAutomationSteps).set({
        status: "blocked", errorCode: "automation_step_principal_not_authorized", updatedAt: now,
      }).where(eq(workspaceAutomationSteps.id, step.id));
      return { status: "blocked" as const, reason: "principal_not_authorized" as const };
    }

    // Never ask an operator to approve an action that cannot execute in this runtime.
    const adapter = getAutomationStepAdapter(action);
    if (!action.runtimeReady || !adapter) {
      await tx.update(workspaceAutomationSteps).set({
        status: "blocked", errorCode: "runtime_adapter_unavailable", updatedAt: now,
      }).where(eq(workspaceAutomationSteps.id, step.id));
      return { status: "blocked" as const, reason: "runtime_adapter_unavailable" as const };
    }

    if (step.approvalRequired) {
      const [approvalRow] = await tx.select().from(workspaceAutomationStepApprovals).where(and(
        eq(workspaceAutomationStepApprovals.workspaceId, input.workspaceId),
        eq(workspaceAutomationStepApprovals.automationRunId, input.automationRunId),
        eq(workspaceAutomationStepApprovals.stepId, input.stepId),
        eq(workspaceAutomationStepApprovals.inputHash, step.inputHash),
      )).limit(1);
      const approval = approvalRow ? {
        workspaceId: approvalRow.workspaceId,
        automationRunId: approvalRow.automationRunId,
        automationId: approvalRow.automationId,
        automationVersion: approvalRow.automationVersion,
        definitionDigest: approvalRow.definitionDigest,
        stepId: approvalRow.stepId,
        actionId: approvalRow.actionId,
        actionVersion: approvalRow.actionVersion,
        inputHash: approvalRow.inputHash,
        decision: approvalRow.decision,
        actorUserId: approvalRow.actorUserId,
        expiresAt: approvalRow.expiresAt,
      } : null;
      if (!isAutomationApprovalBoundToStep(approval, step, now)) {
        const status = approval ? "blocked" as const : "awaiting_approval" as const;
        const reason = approval?.decision === "rejected"
          ? "approval_rejected"
          : approval ? "approval_invalid_or_expired" : "approval_required";
        await tx.update(workspaceAutomationSteps).set({
          status,
          errorCode: status === "blocked" ? reason : null,
          claimToken: null,
          claimedAt: null,
          leaseExpiresAt: null,
          updatedAt: now,
        }).where(eq(workspaceAutomationSteps.id, step.id));
        return { status, reason };
      }
    }

    const policyDecision = evaluateAutomationActionPolicy({
      actionId: step.actionId,
      autonomy,
      capabilities: capabilitiesForAutomationRole(principal.role),
      approvalGranted: !step.approvalRequired || Boolean(approvalRow && isAutomationApprovalBoundToStep({
        workspaceId: approvalRow.workspaceId,
        automationRunId: approvalRow.automationRunId,
        automationId: approvalRow.automationId,
        automationVersion: approvalRow.automationVersion,
        definitionDigest: approvalRow.definitionDigest,
        stepId: approvalRow.stepId,
        actionId: approvalRow.actionId,
        actionVersion: approvalRow.actionVersion,
        inputHash: approvalRow.inputHash,
        decision: approvalRow.decision,
        actorUserId: approvalRow.actorUserId,
        expiresAt: approvalRow.expiresAt,
      }, step, now)),
      adapterRegistered: Boolean(adapter),
    });
    if (!policyDecision.allowed) {
      await tx.update(workspaceAutomationSteps).set({
        status: "blocked",
        errorCode: `automation_policy_${policyDecision.reason}`,
        claimToken: null,
        claimedAt: null,
        leaseExpiresAt: null,
        updatedAt: now,
      }).where(eq(workspaceAutomationSteps.id, step.id));
      return { status: "blocked" as const, reason: policyDecision.reason };
    }

    const claimToken = randomUUID();
    const leaseExpiresAt = new Date(now.getTime() + AUTOMATION_STEP_LEASE_MS);
    const [claimed] = await tx.update(workspaceAutomationSteps).set({
      status: "running",
      attemptCount: step.attemptCount + 1,
      claimToken,
      claimedAt: now,
      leaseExpiresAt,
      startedAt: step.startedAt ?? now,
      errorCode: null,
      updatedAt: now,
    }).where(and(
      eq(workspaceAutomationSteps.id, step.id),
      eq(workspaceAutomationSteps.workspaceId, input.workspaceId),
      eq(workspaceAutomationSteps.automationRunId, input.automationRunId),
      eq(workspaceAutomationSteps.inputHash, expectedInputHash),
    )).returning({ id: workspaceAutomationSteps.id });
    if (!claimed) return { status: "busy" as const };
    return {
      status: "claimed" as const,
      claimToken,
      leaseExpiresAt,
      input: structuredClone(step.inputSnapshot),
      inputHash: step.inputHash,
      actionId: step.actionId,
      actionVersion: step.actionVersion,
      timeoutMs: action.timeoutMs,
      idempotencyKey: `ox-automation-step:${input.workspaceId}:${input.automationRunId}:${step.stepId}:${step.inputHash}`,
      adapter,
      correlationId: step.correlationId,
      causationId: step.causationId,
      identity: {
        workspaceId: input.workspaceId,
        actorUserId: run.requestedByUserIdSnapshot!,
        actorRole: principal.role,
        automationRunId: input.automationRunId,
        automationId: step.automationId,
        automationVersion: step.automationVersion,
        definitionDigest: step.definitionDigest,
        stepId: step.stepId,
        correlationId: step.correlationId,
        causationId: step.causationId,
      },
    };
  });
}

export async function renewAutomationStepLease(input: {
  workspaceId: number;
  automationRunId: number;
  stepId: string;
  claimToken: string;
  now?: Date;
}) {
  const now = input.now ?? new Date();
  const [updated] = await getDb().update(workspaceAutomationSteps).set({
    leaseExpiresAt: new Date(now.getTime() + AUTOMATION_STEP_LEASE_MS),
    updatedAt: now,
  }).where(and(
    eq(workspaceAutomationSteps.workspaceId, input.workspaceId),
    eq(workspaceAutomationSteps.automationRunId, input.automationRunId),
    eq(workspaceAutomationSteps.stepId, input.stepId),
    eq(workspaceAutomationSteps.status, "running"),
    eq(workspaceAutomationSteps.claimToken, input.claimToken),
    sql`${workspaceAutomationSteps.leaseExpiresAt} > ${now}`,
  )).returning({ id: workspaceAutomationSteps.id });
  return Boolean(updated);
}

export async function completeAutomationStep(input: {
  workspaceId: number;
  automationRunId: number;
  stepId: string;
  claimToken: string;
  outcome: "succeeded" | "failed";
  output: Record<string, unknown>;
  errorCode?: string | null;
  now?: Date;
}, database = getDb()) {
  const now = input.now ?? new Date();
  const output = safeStepOutput(input.output);
  const errorCode = input.errorCode ?? null;
  if (errorCode && !/^[a-z0-9_]{1,80}$/.test(errorCode)) throw new Error("automation_step_error_code_invalid");

  return database.transaction(async (tx) => {
    // Serialize completion against the cancellation endpoint with the shared
    // advisory lock. The parent row lock below separately protects event sequencing.
    const [run] = await tx.select({
      agentRunId: workspaceAutomationRuns.agentRunId,
    }).from(workspaceAutomationRuns).where(and(
      eq(workspaceAutomationRuns.workspaceId, input.workspaceId),
      eq(workspaceAutomationRuns.id, input.automationRunId),
    )).limit(1);
    if (!run) throw new Error("automation_step_run_missing");

    // Use the same advisory lock as the run-cancellation endpoint. The parent
    // row lock below protects event sequencing; this shared lock orders the
    // cancellation request and checkpoint transaction against each other.
    await tx.execute(sql`select pg_advisory_xact_lock(${run.agentRunId}::bigint)`);

    const [lockedRun] = await tx.select({
      id: workspaceAgentRuns.id,
      status: workspaceAgentRuns.status,
      cancelRequestedAt: workspaceAgentRuns.cancelRequestedAt,
    }).from(workspaceAgentRuns).where(and(
      eq(workspaceAgentRuns.workspaceId, input.workspaceId),
      eq(workspaceAgentRuns.id, run.agentRunId),
    )).for("update").limit(1);
    if (!lockedRun) throw new Error("automation_step_agent_run_missing");

    const [step] = await tx.select().from(workspaceAutomationSteps).where(and(
      eq(workspaceAutomationSteps.workspaceId, input.workspaceId),
      eq(workspaceAutomationSteps.automationRunId, input.automationRunId),
      eq(workspaceAutomationSteps.stepId, input.stepId),
    )).for("update").limit(1);
    if (!step) throw new Error("automation_step_not_found");
    if (input.outcome === "succeeded"
      && (!getAutomationAction(step.actionId) || !validateAutomationActionOutput(step.actionId, output))) {
      throw new Error("automation_step_output_contract_invalid");
    }


    const [existing] = await tx.select().from(workspaceAutomationStepCheckpoints).where(and(
      eq(workspaceAutomationStepCheckpoints.workspaceId, input.workspaceId),
      eq(workspaceAutomationStepCheckpoints.automationRunId, input.automationRunId),
      eq(workspaceAutomationStepCheckpoints.stepId, input.stepId),
    )).limit(1);
    if (existing) {
      if (existing.inputHash !== step.inputHash || existing.outcome !== input.outcome
        || existing.correlationId !== step.correlationId || existing.causationId !== step.causationId
        || hashAutomationStepInput(existing.output) !== hashAutomationStepInput(output)
        || existing.errorCode !== errorCode) throw new Error("automation_step_checkpoint_conflict");
      return {
        status: existing.outcome,
        replayed: true as const,
        output: existing.output,
        correlationId: step.correlationId,
        causationId: step.causationId,
      };
    }

    const [committedEffect] = await tx.select({
      actionId: workspaceAutomationStepEffects.actionId,
      actionVersion: workspaceAutomationStepEffects.actionVersion,
      inputHash: workspaceAutomationStepEffects.inputHash,
      idempotencyKey: workspaceAutomationStepEffects.idempotencyKey,
      claimToken: workspaceAutomationStepEffects.claimToken,
      leaseExpiresAt: workspaceAutomationStepEffects.leaseExpiresAt,
      output: workspaceAutomationStepEffects.output,
      createdAt: workspaceAutomationStepEffects.createdAt,
    }).from(workspaceAutomationStepEffects).where(and(
      eq(workspaceAutomationStepEffects.workspaceId, input.workspaceId),
      eq(workspaceAutomationStepEffects.automationRunId, input.automationRunId),
      eq(workspaceAutomationStepEffects.stepId, input.stepId),
    )).limit(1);

    const expectedEffectKey = `ox-automation-step:${input.workspaceId}:${input.automationRunId}:${step.stepId}:${step.inputHash}`;
    const effectCommittedUnderValidLease = Boolean(committedEffect
      && committedEffect.actionId === step.actionId
      && committedEffect.actionVersion === step.actionVersion
      && committedEffect.inputHash === step.inputHash
      && committedEffect.idempotencyKey === expectedEffectKey
      && committedEffect.createdAt <= committedEffect.leaseExpiresAt
      && hashAutomationStepInput(committedEffect.output) === hashAutomationStepInput(output));
    if (committedEffect && !effectCommittedUnderValidLease) {
      throw new Error("automation_step_effect_binding_conflict");
    }

    if (step.status !== "running" || step.claimToken !== input.claimToken) {
      throw new Error("automation_step_lease_lost");
    }
    const currentLeaseValid = Boolean(step.leaseExpiresAt && step.leaseExpiresAt > now);
    const originalEffectClaimCanFinish = Boolean(effectCommittedUnderValidLease
      && committedEffect?.claimToken === input.claimToken);
    if (!currentLeaseValid && !originalEffectClaimCanFinish) {
      throw new Error("automation_step_lease_lost");
    }
    if ((lockedRun.status === "cancelled" || lockedRun.cancelRequestedAt) && !effectCommittedUnderValidLease) {
      throw new Error("automation_step_run_cancelled");
    }

    await tx.insert(workspaceAutomationStepCheckpoints).values({
      workspaceId: input.workspaceId,
      automationRunId: input.automationRunId,
      stepId: input.stepId,
      inputHash: step.inputHash,
      correlationId: step.correlationId,
      causationId: step.causationId,
      outcome: input.outcome,
      output,
      errorCode,
    }).onConflictDoNothing();
    const [checkpoint] = await tx.select().from(workspaceAutomationStepCheckpoints).where(and(
      eq(workspaceAutomationStepCheckpoints.workspaceId, input.workspaceId),
      eq(workspaceAutomationStepCheckpoints.automationRunId, input.automationRunId),
      eq(workspaceAutomationStepCheckpoints.stepId, input.stepId),
    )).limit(1);
    if (!checkpoint || checkpoint.inputHash !== step.inputHash
      || checkpoint.correlationId !== step.correlationId || checkpoint.causationId !== step.causationId
      || checkpoint.outcome !== input.outcome
      || hashAutomationStepInput(checkpoint.output) !== hashAutomationStepInput(output)
      || checkpoint.errorCode !== errorCode) {
      throw new Error("automation_step_checkpoint_conflict");
    }

    const [updated] = await tx.update(workspaceAutomationSteps).set({
      status: input.outcome,
      output,
      errorCode,
      claimToken: null,
      claimedAt: null,
      leaseExpiresAt: null,
      completedAt: now,
      updatedAt: now,
    }).where(and(
      eq(workspaceAutomationSteps.id, step.id),
      eq(workspaceAutomationSteps.status, "running"),
      eq(workspaceAutomationSteps.claimToken, input.claimToken),
    )).returning({ id: workspaceAutomationSteps.id });
    if (!updated) throw new Error("automation_step_lease_lost");

    const [lastEvent] = await tx.select({ sequence: workspaceAgentRunEvents.sequence })
      .from(workspaceAgentRunEvents).where(and(
        eq(workspaceAgentRunEvents.workspaceId, input.workspaceId),
        eq(workspaceAgentRunEvents.runId, run.agentRunId),
      )).orderBy(sql`${workspaceAgentRunEvents.sequence} desc`).limit(1);
    await tx.insert(workspaceAgentRunEvents).values({
      workspaceId: input.workspaceId,
      runId: run.agentRunId,
      sequence: (lastEvent?.sequence ?? 0) + 1,
      eventType: input.outcome === "succeeded" ? "automation.step.succeeded" : "automation.step.failed",
      payload: {
        automationRunId: input.automationRunId,
        stepId: input.stepId,
        actionId: step.actionId,
        inputHash: step.inputHash,
        correlationId: step.correlationId,
        causationId: step.causationId,
        errorCode,
      },
    });
    return { status: input.outcome, replayed: false as const, output };
  });
}


async function isAutomationRunCancellationRequested(input: {
  workspaceId: number;
  automationRunId: number;
}) {
  const [run] = await getDb().select({
    status: workspaceAgentRuns.status,
    cancelRequestedAt: workspaceAgentRuns.cancelRequestedAt,
  }).from(workspaceAutomationRuns).innerJoin(
    workspaceAgentRuns,
    and(
      eq(workspaceAgentRuns.workspaceId, workspaceAutomationRuns.workspaceId),
      eq(workspaceAgentRuns.id, workspaceAutomationRuns.agentRunId),
    ),
  ).where(and(
    eq(workspaceAutomationRuns.workspaceId, input.workspaceId),
    eq(workspaceAutomationRuns.id, input.automationRunId),
  )).limit(1);
  return !run || run.status === "cancelled" || run.cancelRequestedAt !== null;
}

async function markAutomationStepCancelled(input: {
  workspaceId: number;
  automationRunId: number;
  stepId: string;
  claimToken: string;
}) {
  const [updated] = await getDb().update(workspaceAutomationSteps).set({
    status: "cancelled",
    errorCode: "automation_run_cancelled",
    claimToken: null,
    claimedAt: null,
    leaseExpiresAt: null,
    completedAt: new Date(),
    updatedAt: new Date(),
  }).where(and(
    eq(workspaceAutomationSteps.workspaceId, input.workspaceId),
    eq(workspaceAutomationSteps.automationRunId, input.automationRunId),
    eq(workspaceAutomationSteps.stepId, input.stepId),
    eq(workspaceAutomationSteps.status, "running"),
    eq(workspaceAutomationSteps.claimToken, input.claimToken),
  )).returning({ id: workspaceAutomationSteps.id });
  return Boolean(updated);
}

/**
 * Execute only through a server-registered adapter. A crashed/uncertain adapter
 * retains its lease until expiry and is retried with the same idempotency key;
 * successful output and terminal state are committed in one transaction.
 * Run cancellation is polled while the adapter is active and propagated through
 * its AbortSignal; a cancelled run cannot be checkpointed as successful.
 */
export async function executeAutomationStep(input: {
  workspaceId: number;
  automationRunId: number;
  stepId: string;
}) {
  const claim = await claimAutomationStep(input);
  if (claim.status !== "claimed") return claim;

  const controller = new AbortController();
  const timeoutSignal = AbortSignal.timeout(claim.timeoutMs);
  const abortOnTimeout = () => controller.abort(timeoutSignal.reason);
  timeoutSignal.addEventListener("abort", abortOnTimeout, { once: true });
  const cancellationPoll = setInterval(() => {
    void isAutomationRunCancellationRequested(input).then((cancelled) => {
      if (cancelled) controller.abort(new Error("automation_run_cancelled"));
    }).catch(() => {
      // A transient database error must not be interpreted as cancellation.
    });
  }, 1_000);

  try {
    if (await isAutomationRunCancellationRequested(input)) {
      await markAutomationStepCancelled({ ...input, claimToken: claim.claimToken });
      return { status: "cancelled" as const, reason: "run_cancelled" as const };
    }
    const output = await claim.adapter.execute({
      ...claim.identity,
      actionId: claim.actionId,
      actionVersion: claim.actionVersion,
      inputHash: claim.inputHash,
      idempotencyKey: claim.idempotencyKey,
      leaseToken: claim.claimToken,
      input: claim.input,
      signal: controller.signal,
    });
    // Completion rechecks cancellation under the parent-run lock. A committed
    // idempotent workspace effect is finalized even when cancellation arrives
    // after the write transaction; read-only adapters still lose to cancellation.
    return await completeAutomationStep({
      ...input,
      claimToken: claim.claimToken,
      outcome: "succeeded",
      output,
    });
  } catch {
    if (await isAutomationRunCancellationRequested(input)) {
      await markAutomationStepCancelled({ ...input, claimToken: claim.claimToken });
      return { status: "cancelled" as const, reason: "run_cancelled" as const };
    }
    // An uncertain adapter result retains its lease and is retried with the
    // same idempotency key after expiry; never record a false success/failure.
    return { status: "lease_recovery_pending" as const, errorCode: "automation_step_adapter_failed" };
  } finally {
    clearInterval(cancellationPoll);
    timeoutSignal.removeEventListener("abort", abortOnTimeout);
  }
}
