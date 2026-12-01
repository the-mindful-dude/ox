import { and, count, eq, inArray } from "drizzle-orm";
import { FatalError } from "workflow";
import { getDb } from "@/lib/db";
import {
  contentDrafts,
  researchSources,
  workspaceAgentOutbox,
  workspaceAgentRunEvents,
  workspaceAgentRuns,
} from "@/lib/db/schema";
import { processDemoRun } from "@/lib/agent/demo-provider";
import { processGatewayRun } from "@/lib/agent/gateway-provider";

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
  if (run.status === "cancelled" || run.cancelRequestedAt) {
    await getDb().update(workspaceAgentRuns).set({
      status: "cancelled",
      finishedAt: new Date(),
      leaseOwner: null,
      leaseExpiresAt: null,
      updatedAt: new Date(),
    }).where(and(
      eq(workspaceAgentRuns.id, input.runId),
      eq(workspaceAgentRuns.workspaceId, input.workspaceId),
      inArray(workspaceAgentRuns.status, ["queued", "running"]),
    ));
    return { status: "cancelled" as const };
  }
  if (run.status !== "queued") {
    throw new FatalError("agent_run_not_queued");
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
  const [current] = await getDb().select({
    status: workspaceAgentRuns.status,
  }).from(workspaceAgentRuns).where(and(
    eq(workspaceAgentRuns.id, input.runId),
    eq(workspaceAgentRuns.workspaceId, input.workspaceId),
  )).limit(1);
  if (!current || current.status === "cancelled" || current.status === "succeeded") return;

  await getDb().transaction(async (tx) => {
    await tx.update(workspaceAgentRuns).set({
      status: "failed",
      errorCode: /^[a-z0-9_]+$/.test(input.errorCode) ? input.errorCode : "agent_workflow_failed",
      finishedAt: new Date(),
      leaseOwner: null,
      leaseExpiresAt: null,
      updatedAt: new Date(),
    }).where(and(
      eq(workspaceAgentRuns.id, input.runId),
      eq(workspaceAgentRuns.workspaceId, input.workspaceId),
      inArray(workspaceAgentRuns.status, ["queued", "running"]),
    ));

    const [latest] = await tx.select({
      sequence: workspaceAgentRunEvents.sequence,
    }).from(workspaceAgentRunEvents).where(and(
      eq(workspaceAgentRunEvents.runId, input.runId),
      eq(workspaceAgentRunEvents.workspaceId, input.workspaceId),
    )).orderBy(workspaceAgentRunEvents.sequence).limit(1);

    const [last] = await tx.select({
      sequence: workspaceAgentRunEvents.sequence,
    }).from(workspaceAgentRunEvents).where(and(
      eq(workspaceAgentRunEvents.runId, input.runId),
      eq(workspaceAgentRunEvents.workspaceId, input.workspaceId),
    )).orderBy(workspaceAgentRunEvents.sequence).limit(1);
    const maxSequence = Math.max(latest?.sequence ?? 1, last?.sequence ?? 1);

    await tx.insert(workspaceAgentRunEvents).values({
      workspaceId: input.workspaceId,
      runId: input.runId,
      sequence: maxSequence + 1,
      eventType: "run.failed",
      payload: { errorCode: input.errorCode },
    });
    await tx.update(workspaceAgentOutbox).set({
      completedAt: new Date(),
      lastError: input.errorCode,
    }).where(and(
      eq(workspaceAgentOutbox.runId, input.runId),
      eq(workspaceAgentOutbox.workspaceId, input.workspaceId),
    ));
  });
}
