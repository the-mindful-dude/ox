import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { activityEvents, workspaceMonitorOnCallRotations } from "@/lib/db/schema";

type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

export async function disableIncidentOnCallRotation(tx: Tx, input: {
  workspaceId: number; actorUserId: string; rotationId: string;
}) {
  const [row] = await tx.update(workspaceMonitorOnCallRotations).set({
    enabled: false, updatedAt: new Date(),
  }).where(and(
    eq(workspaceMonitorOnCallRotations.workspaceId, input.workspaceId),
    eq(workspaceMonitorOnCallRotations.id, input.rotationId),
  )).returning({ id: workspaceMonitorOnCallRotations.id });
  if (!row) return null;
  await tx.insert(activityEvents).values({
    workspaceId: input.workspaceId, actorUserId: input.actorUserId,
    eventType: "monitor.on_call_rotation.disabled", entityType: "on_call_rotation",
    entityId: row.id, summary: "On-call rotation disabled", metadata: {},
  });
  return row;
}
