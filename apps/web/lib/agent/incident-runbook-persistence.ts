import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { activityEvents, workspaceMonitorRunbooks } from "@/lib/db/schema";

type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];
const rows = (result: unknown) => (result as { rows?: Record<string, unknown>[] }).rows ?? [];

export async function createIncidentRunbook(tx: Tx, input: {
  workspaceId: number; actorUserId: string; automationId: string | null;
  title: string; markdown: string; severity: "info" | "warning" | "critical";
}) {
  const result = await tx.execute(sql`
    INSERT INTO workspace_monitor_runbooks
      (workspace_id, automation_id, title, body_markdown, severity, created_by, updated_by)
    VALUES (${input.workspaceId}, ${input.automationId}::uuid, ${input.title}, ${input.markdown},
      ${input.severity}, ${input.actorUserId}, ${input.actorUserId})
    RETURNING id, title, severity, enabled
  `);
  const row = rows(result)[0];
  if (!row) return null;
  await tx.execute(sql`
    INSERT INTO activity_events (workspace_id, actor_user_id, event_type, entity_type, entity_id, summary, metadata)
    VALUES (${input.workspaceId}, ${input.actorUserId}, 'monitor.runbook.created', 'monitor_runbook',
      ${String(row.id)}, ${"Runbook created: " + input.title},
      ${JSON.stringify({ severity: input.severity, automationId: input.automationId })}::jsonb)
  `);
  return row;
}

export async function updateIncidentRunbook(tx: Tx, input: {
  workspaceId: number; actorUserId: string; id: string;
  enabled?: boolean; title?: string; markdown?: string;
  severity?: "info" | "warning" | "critical";
}) {
  const values: Partial<typeof workspaceMonitorRunbooks.$inferInsert> = {
    updatedBy: input.actorUserId,
    updatedAt: new Date(),
  };
  if (input.enabled !== undefined) values.enabled = input.enabled;
  if (input.title !== undefined) values.title = input.title;
  if (input.markdown !== undefined) values.bodyMarkdown = input.markdown;
  if (input.severity !== undefined) values.severity = input.severity;
  const [row] = await tx.update(workspaceMonitorRunbooks).set(values).where(and(
    eq(workspaceMonitorRunbooks.workspaceId, input.workspaceId),
    eq(workspaceMonitorRunbooks.id, input.id),
  )).returning({
    id: workspaceMonitorRunbooks.id, title: workspaceMonitorRunbooks.title,
    severity: workspaceMonitorRunbooks.severity, enabled: workspaceMonitorRunbooks.enabled,
  });
  if (!row) return null;
  const eventType = input.enabled === false ? "monitor.runbook.disabled"
    : input.enabled === true ? "monitor.runbook.enabled" : "monitor.runbook.updated";
  await tx.insert(activityEvents).values({
    workspaceId: input.workspaceId, actorUserId: input.actorUserId,
    eventType, entityType: "monitor_runbook", entityId: row.id,
    summary: input.enabled === false ? "Runbook disabled"
      : input.enabled === true ? "Runbook enabled" : "Runbook updated",
    metadata: { enabled: row.enabled, ...(input.title !== undefined ? { titleChanged: true } : {}),
      ...(input.markdown !== undefined ? { bodyChanged: true } : {}),
      ...(input.severity !== undefined ? { severity: row.severity } : {}) },
  });
  return row;
}
