import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { activityEvents, workspaceMonitorSlos } from "@/lib/db/schema";

type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

export async function setIncidentSloEnabled(tx: Tx, input: {
  workspaceId: number; actorUserId: string; sloId: string; enabled: boolean;
}) {
  const [row] = await tx.update(workspaceMonitorSlos).set({
    enabled: input.enabled, updatedAt: new Date(),
  }).where(and(
    eq(workspaceMonitorSlos.workspaceId, input.workspaceId),
    eq(workspaceMonitorSlos.id, input.sloId),
  )).returning({
    id: workspaceMonitorSlos.id, enabled: workspaceMonitorSlos.enabled,
  });
  if (!row) return null;
  await tx.insert(activityEvents).values({
    workspaceId: input.workspaceId, actorUserId: input.actorUserId,
    eventType: "monitor.slo.updated", entityType: "monitor_slo", entityId: row.id,
    summary: "Service-level objective " + (input.enabled ? "enabled" : "disabled"),
    metadata: { enabled: input.enabled },
  });
  return row;
}
