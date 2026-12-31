import { and, count, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { FatalError } from "workflow";
import { getDb } from "@/lib/db";
import {
  activityEvents,
  contentDrafts,
  researchSources,
  workspaceAgentOutbox,
  workspaceAgentRunEvents,
  workspaceAgentRuns,
} from "@/lib/db/schema";
import { processDemoRun } from "@/lib/agent/demo-provider";
import { processGatewayRun } from "@/lib/agent/gateway-provider";
import { recordAgentRunLifecycleEvent } from "@/lib/agent/trusted-internal-events";

export type AgentWorkflowInput = {
  runId: number;
  workspaceId: number;
  userId: string;
  role: string;
};

export async function executeAgentRunStep(input: AgentWorkflowInput) {
  "use step";
  const [run] = await getDb().select({
    status: workspaceAgentRuns.status,
    inputSnapshot: workspaceAgentRuns.inputSnapshot,
    cancelRequestedAt: workspaceAgentRuns.cancelRequestedAt,
  }).from(workspaceAgentRuns).where(and(
    eq(workspaceAgentRuns.id, input.runId),
    eq(workspaceAgentRuns.workspaceId, input.workspaceId),
  )).limit(1);

  if (!run) throw new FatalError("agent_run_not_found");
  if (run.status === "cancelled") return { status: "cancelled" as const };
  if (run.status === "waiting_for_approval") return { status: "waiting_for_approval" as const };
  if (run.cancelRequestedAt) {
    await getDb().transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${input.runId}::bigint)`);
      const [current] = await tx.select({
        status: workspaceAgentRuns.status,
        cancelRequestedAt: workspaceAgentRuns.cancelRequestedAt,
      }).from(workspaceAgentRuns).where(and(
        eq(workspaceAgentRuns.id, input.runId),
        eq(workspaceAgentRuns.workspaceId, input.workspaceId),
      )).for("update").limit(1);
      if (!current || !current.cancelRequestedAt || !["queued", "running"].includes(current.status)) return;

      const now = new Date();
      await tx.update(workspaceAgentRuns).set({
        status: "cancelled",
        finishedAt: now,
        leaseOwner: null,
        leaseToken: null,
        leaseExpiresAt: null,
        updatedAt: now,
      }).where(and(
        eq(workspaceAgentRuns.id, input.runId),
        eq(workspaceAgentRuns.workspaceId, input.workspaceId),
        inArray(workspaceAgentRuns.status, ["queued", "running", "waiting_for_approval"]),
      ));

      const [last] = await tx.select({
        sequence: workspaceAgentRunEvents.sequence,
      }).from(workspaceAgentRunEvents).where(and(
        eq(workspaceAgentRunEvents.runId, input.runId),
        eq(workspaceAgentRunEvents.workspaceId, input.workspaceId),
      )).orderBy(desc(workspaceAgentRunEvents.sequence)).limit(1);
      await tx.insert(workspaceAgentRunEvents).values({
        workspaceId: input.workspaceId,
        runId: input.runId,
        sequence: (last?.sequence ?? 0) + 1,
        eventType: "run.cancelled",
        payload: {},
      }).onConflictDoNothing();
      await tx.insert(activityEvents).values({
        workspaceId: input.workspaceId,
        actorUserId: input.userId,
        eventType: "agent.run.cancelled",
        entityType: "agent_run",
        entityId: String(input.runId),
        summary: "Agent run cancelled",
        metadata: {},
      });
      await recordAgentRunLifecycleEvent(tx, { workspaceId: input.workspaceId, runId: input.runId, eventType: "agent.run.cancelled" });
      await tx.update(workspaceAgentOutbox).set({ completedAt: now, lastError: "cancelled" }).where(and(
        eq(workspaceAgentOutbox.runId, input.runId),
        eq(workspaceAgentOutbox.workspaceId, input.workspaceId),
        isNull(workspaceAgentOutbox.completedAt),
      ));
    });
    return { status: "cancelled" as const };
  }
  if (run.status !== "queued" && run.status !== "running") {
    throw new FatalError("agent_run_not_active");
  }

  const selection = run.inputSnapshot.modelSelection;
  const gatewayId = selection && typeof selection === "object"
    ? (selection as Record<string, unknown>).gatewayId
    : "demo";

  if (gatewayId === "demo") {
    const [sourceSummary] = await getDb().select({ total: count() })
      .from(researchSources).where(eq(researchSources.workspaceId, input.workspaceId));
    const [draftSummary] = await getDb().select({ total: count() })
      .from(contentDrafts).where(eq(contentDrafts.workspaceId, input.workspaceId));
    return processDemoRun({
      runId: input.runId,
      workspaceId: input.workspaceId,
      userId: input.userId,
      sourceCount: sourceSummary?.total ?? 0,
      draftCount: draftSummary?.total ?? 0,
    });
  }

  return processGatewayRun({
    runId: input.runId,
    workspaceId: input.workspaceId,
    userId: input.userId,
    role: input.role,
  });
}

export async function failAgentRunStep(input: { runId: number; workspaceId: number; errorCode: string }) {
  "use step";
  await getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${input.runId}::bigint)`);
    const [current] = await tx.select({
      status: workspaceAgentRuns.status,
      cancelRequestedAt: workspaceAgentRuns.cancelRequestedAt,
    }).from(workspaceAgentRuns).where(and(
      eq(workspaceAgentRuns.id, input.runId),
      eq(workspaceAgentRuns.workspaceId, input.workspaceId),
    )).limit(1);
    if (!current || current.status === "cancelled" || current.status === "succeeded" || current.status === "failed") return;
    // A running execution is owned by a fenced lease. Leave it recoverable if a
    // workflow step fails unexpectedly; the scheduled dispatcher reclaims it
    // only after the lease expires. An approval-waiting workflow has no active lease.
    if (current.status === "running") return;

    const cancelled = Boolean(current.cancelRequestedAt);
    const errorCode = /^[a-z0-9_]+$/.test(input.errorCode) ? input.errorCode : "agent_workflow_failed";
    await tx.update(workspaceAgentRuns).set({
      status: cancelled ? "cancelled" : "failed",
      ...(cancelled ? {} : { errorCode }),
      finishedAt: new Date(),
      leaseOwner: null,
      leaseToken: null,
      leaseExpiresAt: null,
      updatedAt: new Date(),
    }).where(and(
      eq(workspaceAgentRuns.id, input.runId),
      eq(workspaceAgentRuns.workspaceId, input.workspaceId),
      inArray(workspaceAgentRuns.status, ["queued", "waiting_for_approval"]),
    ));

    const [last] = await tx.select({
      sequence: workspaceAgentRunEvents.sequence,
    }).from(workspaceAgentRunEvents).where(and(
      eq(workspaceAgentRunEvents.runId, input.runId),
      eq(workspaceAgentRunEvents.workspaceId, input.workspaceId),
    )).orderBy(desc(workspaceAgentRunEvents.sequence)).limit(1);

    await tx.insert(workspaceAgentRunEvents).values({
      workspaceId: input.workspaceId,
      runId: input.runId,
      sequence: (last?.sequence ?? 0) + 1,
      eventType: cancelled ? "run.cancelled" : "run.failed",
      payload: cancelled ? {} : { errorCode },
    });
    await tx.update(workspaceAgentOutbox).set({
      completedAt: new Date(),
      ...(cancelled ? {} : { lastError: errorCode }),
    }).where(and(
      eq(workspaceAgentOutbox.runId, input.runId),
      eq(workspaceAgentOutbox.workspaceId, input.workspaceId),
    ));
  });
}
