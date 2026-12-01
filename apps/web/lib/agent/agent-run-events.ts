import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { workspaceAgentRunEvents } from "@/lib/db/schema";

export async function appendAgentRunEvent(input: {
  workspaceId: number;
  runId: number;
  eventType: string;
  payload?: Record<string, unknown>;
}) {
  return getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${input.runId}::bigint)`);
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
