import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";

type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

export async function getIncidentSuppressionState(tx: Tx, input: { workspaceId: number; incidentId: string }) {
  const result = await tx.execute(sql`
    SELECT
      EXISTS (
        SELECT 1 FROM workspace_monitor_maintenance_windows maintenance_window
        JOIN workspace_monitor_incidents incident
          ON incident.workspace_id = maintenance_window.workspace_id
        WHERE incident.workspace_id = ${input.workspaceId}
          AND incident.id = ${input.incidentId}::uuid
          AND maintenance_window.enabled = true
          AND maintenance_window.starts_at <= now() AND maintenance_window.ends_at > now()
          AND maintenance_window.suppress_notifications = true
          AND (maintenance_window.automation_id IS NULL OR maintenance_window.automation_id = incident.automation_id)
      ) OR EXISTS (
        SELECT 1 FROM workspace_monitor_maintenance_occurrences occurrence
        JOIN workspace_monitor_maintenance_schedules schedule
          ON schedule.workspace_id = occurrence.workspace_id AND schedule.id = occurrence.schedule_id
        JOIN workspace_monitor_incidents incident
          ON incident.workspace_id = schedule.workspace_id
        WHERE incident.workspace_id = ${input.workspaceId}
          AND incident.id = ${input.incidentId}::uuid
          AND schedule.enabled = true
          AND occurrence.starts_at <= now() AND occurrence.ends_at > now()
          AND schedule.suppress_notifications = true
          AND (schedule.automation_id IS NULL OR schedule.automation_id = incident.automation_id)
      ) OR EXISTS (
        SELECT 1 FROM workspace_monitor_alert_suppressions suppression_rule
        JOIN workspace_monitor_incidents incident
          ON incident.workspace_id = suppression_rule.workspace_id
        WHERE incident.workspace_id = ${input.workspaceId}
          AND incident.id = ${input.incidentId}::uuid
          AND suppression_rule.enabled = true
          AND suppression_rule.starts_at <= now() AND suppression_rule.ends_at > now()
          AND (suppression_rule.automation_id IS NULL OR suppression_rule.automation_id = incident.automation_id)
          AND (suppression_rule.severity IS NULL OR suppression_rule.severity = incident.severity)
      ) AS notifications_suppressed,
      EXISTS (
        SELECT 1 FROM workspace_monitor_maintenance_windows maintenance_window
        JOIN workspace_monitor_incidents incident
          ON incident.workspace_id = maintenance_window.workspace_id
        WHERE incident.workspace_id = ${input.workspaceId}
          AND incident.id = ${input.incidentId}::uuid
          AND maintenance_window.enabled = true
          AND maintenance_window.starts_at <= now() AND maintenance_window.ends_at > now()
          AND maintenance_window.suppress_escalations = true
          AND (maintenance_window.automation_id IS NULL OR maintenance_window.automation_id = incident.automation_id)
      ) OR EXISTS (
        SELECT 1 FROM workspace_monitor_maintenance_occurrences occurrence
        JOIN workspace_monitor_maintenance_schedules schedule
          ON schedule.workspace_id = occurrence.workspace_id AND schedule.id = occurrence.schedule_id
        JOIN workspace_monitor_incidents incident
          ON incident.workspace_id = schedule.workspace_id
        WHERE incident.workspace_id = ${input.workspaceId}
          AND incident.id = ${input.incidentId}::uuid
          AND schedule.enabled = true
          AND occurrence.starts_at <= now() AND occurrence.ends_at > now()
          AND schedule.suppress_escalations = true
          AND (schedule.automation_id IS NULL OR schedule.automation_id = incident.automation_id)
      ) OR EXISTS (
        SELECT 1 FROM workspace_monitor_alert_suppressions suppression_rule
        JOIN workspace_monitor_incidents incident
          ON incident.workspace_id = suppression_rule.workspace_id
        WHERE incident.workspace_id = ${input.workspaceId}
          AND incident.id = ${input.incidentId}::uuid
          AND suppression_rule.enabled = true
          AND suppression_rule.starts_at <= now() AND suppression_rule.ends_at > now()
          AND (suppression_rule.automation_id IS NULL OR suppression_rule.automation_id = incident.automation_id)
          AND (suppression_rule.severity IS NULL OR suppression_rule.severity = incident.severity)
      ) AS escalations_suppressed
  `);
  const row = (result as unknown as { rows?: Array<{ notifications_suppressed: boolean; escalations_suppressed: boolean }> }).rows?.[0];
  return { notifications: row?.notifications_suppressed === true, escalations: row?.escalations_suppressed === true };
}

export async function correlateActiveMonitorIncidents(tx: Tx, input: {
  workspaceId: number; incidentId: string; correlationKey: string;
}) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${input.workspaceId + ":" + input.correlationKey}, 0))`);
  const peersResult = await tx.execute(sql`
    SELECT id, correlation_group_id
    FROM workspace_monitor_incidents
    WHERE workspace_id = ${input.workspaceId}
      AND correlation_key = ${input.correlationKey}
      AND status IN ('open','acknowledged')
      AND first_seen_at >= now() - interval '15 minutes'
      AND id <> ${input.incidentId}::uuid
    ORDER BY first_seen_at ASC
    LIMIT 50
    FOR UPDATE
  `);
  const peers = (peersResult as unknown as { rows?: Array<{ id: string; correlation_group_id: string | null }> }).rows ?? [];
  if (!peers.length) return null;
  const groupId = peers.find((peer) => peer.correlation_group_id)?.correlation_group_id ?? randomUUID();
  await tx.execute(sql`
    UPDATE workspace_monitor_incidents
    SET correlation_group_id = ${groupId}::uuid, updated_at = now()
    WHERE workspace_id = ${input.workspaceId}
      AND correlation_key = ${input.correlationKey}
      AND status IN ('open','acknowledged')
      AND first_seen_at >= now() - interval '15 minutes'
      AND (correlation_group_id IS DISTINCT FROM ${groupId}::uuid)
  `);
  const relatedCount = peers.length + 1;
  await tx.execute(sql`
    INSERT INTO workspace_monitor_incident_events
      (workspace_id, incident_id, event_type, summary, metadata)
    SELECT ${input.workspaceId}, incident.id, 'occurrence',
      'Incident joined a related-condition group',
      ${JSON.stringify({ correlationGroupId: groupId, correlationWindowMinutes: 15, relatedIncidentCount: relatedCount, correlationReason: input.correlationKey.startsWith("host:") ? "shared_monitor_target" : "normalized_title" })}::jsonb
    FROM workspace_monitor_incidents incident
    WHERE incident.workspace_id = ${input.workspaceId}
      AND incident.correlation_group_id = ${groupId}::uuid
      AND incident.status IN ('open','acknowledged')
  `);
  return groupId;
}
