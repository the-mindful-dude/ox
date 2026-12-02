import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { workspaceAgentRunEvents, workspaceAgentRuns } from "@/lib/db/schema";

export async function appendAgentRunEvent(input: {
  workspaceId: number;
  runId: number;
  eventType: string;
  payload?: Record<string, unknown>;
  leaseToken?: string;
}) {
  return getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${input.runId}::bigint)`);
    if (input.leaseToken) {
      const [run] = await tx.select({
        status: workspaceAgentRuns.status,
        leaseToken: workspaceAgentRuns.leaseToken,
        leaseExpiresAt: workspaceAgentRuns.leaseExpiresAt,
        cancelRequestedAt: workspaceAgentRuns.cancelRequestedAt,
      }).from(workspaceAgentRuns).where(and(
        eq(workspaceAgentRuns.id, input.runId),
        eq(workspaceAgentRuns.workspaceId, input.workspaceId),
      )).for("update").limit(1);
      if (!run || run.status !== "running" || run.leaseToken !== input.leaseToken
        || !run.leaseExpiresAt || run.leaseExpiresAt <= new Date() || run.cancelRequestedAt) {
        throw new Error("agent_lease_lost");
      }
    }
    const [last] = await tx.select({
      sequence: workspaceAgentRunEvents.sequence,
    }).from(workspaceAgentRunEvents).where(and(
      eq(workspaceAgentRunEvents.runId, input.runId),
      eq(workspaceAgentRunEvents.workspaceId, input.workspaceId),
    )).orderBy(desc(workspaceAgentRunEvents.sequence)).limit(1);
    const sequence = (last?.sequence ?? 0) + 1;
    await tx.insert(workspaceAgentRunEvents).values({
      workspaceId: input.workspaceId,
      runId: input.runId,
      sequence,
      eventType: input.eventType,
      payload: input.payload ?? {},
    });
    return sequence;
  });
}
