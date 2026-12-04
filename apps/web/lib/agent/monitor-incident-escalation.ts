import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";

/**
 * Applies acknowledgement deadlines and one-time escalations.
 * The delivery channel is the OX inbox; cadence is bounded by the configured
 * worker schedule (daily on Vercel Hobby unless an external scheduler is set).
 */
export async function processMonitorIncidentEscalations(limit = 50) {
  const db = getDb();
  const boundedLimit = Math.max(1, Math.min(limit, 100));

  const overdue = await db.execute(sql`
    WITH due AS (
      SELECT i.workspace_id, i.id, i.title, i.assigned_to, i.automation_id, i.severity
      FROM workspace_monitor_incidents i
      JOIN workspace_monitor_policies p ON p.workspace_id = i.workspace_id AND p.escalation_enabled = true
      WHERE i.status = 'open'
        AND i.acknowledgement_due_at <= now()
        AND i.acknowledgement_overdue_at IS NULL
      ORDER BY i.acknowledgement_due_at ASC
      LIMIT ${boundedLimit}
      FOR UPDATE OF i SKIP LOCKED
    ), marked AS (
      UPDATE workspace_monitor_incidents i
      SET acknowledgement_overdue_at = now(), updated_at = now()
      FROM due d
      WHERE i.workspace_id = d.workspace_id AND i.id = d.id
        AND i.acknowledgement_overdue_at IS NULL
      RETURNING i.workspace_id, i.id, i.title, i.assigned_to, i.automation_id, i.severity
    ), events AS (
      INSERT INTO workspace_monitor_incident_events
        (workspace_id, incident_id, event_type, summary, metadata)
      SELECT workspace_id, id, 'acknowledgement_overdue', 'Acknowledgement deadline missed',
        jsonb_build_object('stage', 'acknowledgement_sla', 'severity', severity)
      FROM marked RETURNING workspace_id, incident_id
    ), activity AS (
      INSERT INTO activity_events (workspace_id, event_type, entity_type, entity_id, summary, metadata)
      SELECT workspace_id, 'monitor.incident.acknowledgement_overdue', 'monitor_incident', id,
        'Acknowledgement overdue: ' || title,
        jsonb_build_object('automationId', automation_id, 'severity', severity)
      FROM marked RETURNING id, workspace_id, entity_id
    )
    INSERT INTO workspace_notifications (workspace_id, user_id, activity_event_id)
    SELECT a.workspace_id, members.user_id, a.id
    FROM activity a
    JOIN workspace_monitor_incidents i ON i.workspace_id = a.workspace_id AND i.id = a.entity_id::uuid
    JOIN workspace_members members ON members.workspace_id = a.workspace_id
    LEFT JOIN workspace_notification_preferences preferences
      ON preferences.workspace_id = members.workspace_id AND preferences.user_id = members.user_id
    WHERE ((i.assigned_to IS NOT NULL AND members.user_id = i.assigned_to)
       OR (i.assigned_to IS NULL AND members.role IN ('owner','admin')))
      AND COALESCE(preferences.monitoring, true) = true
    ON CONFLICT (user_id, activity_event_id) DO NOTHING
    RETURNING id
  `);

  const escalated = await db.execute(sql`
    WITH candidates AS (
      SELECT i.workspace_id, i.id, i.title, i.severity, i.automation_id,
             p.escalation_after_minutes
      FROM workspace_monitor_incidents i
      JOIN workspace_monitor_policies p ON p.workspace_id = i.workspace_id
      WHERE p.escalation_enabled = true
        AND i.status = 'open'
        AND i.escalated_at IS NULL
        AND CASE p.minimum_escalation_severity
          WHEN 'critical' THEN i.severity = 'critical'
          WHEN 'warning' THEN i.severity IN ('warning','critical')
          ELSE true END
        AND i.first_seen_at <= now() - make_interval(mins => p.escalation_after_minutes)
      ORDER BY i.first_seen_at ASC
      LIMIT ${boundedLimit}
      FOR UPDATE OF i SKIP LOCKED
    ), marked AS (
      UPDATE workspace_monitor_incidents i
      SET escalated_at = now(), updated_at = now()
      FROM candidates c
      WHERE i.workspace_id = c.workspace_id AND i.id = c.id
        AND i.escalated_at IS NULL
      RETURNING i.workspace_id, i.id, i.title, i.severity, i.automation_id
    ), events AS (
      INSERT INTO workspace_monitor_incident_events
        (workspace_id, incident_id, event_type, summary, metadata)
      SELECT workspace_id, id, 'escalated', 'Unacknowledged incident escalated to workspace administrators',
        jsonb_build_object('stage', 'administrator_escalation', 'severity', severity)
      FROM marked RETURNING workspace_id, incident_id
    ), activity AS (
      INSERT INTO activity_events (workspace_id, event_type, entity_type, entity_id, summary, metadata)
      SELECT m.workspace_id, 'monitor.incident.escalated', 'monitor_incident', m.id,
        'Incident escalation: ' || m.title,
        jsonb_build_object('automationId', m.automation_id, 'severity', m.severity)
      FROM marked m RETURNING id, workspace_id
    )
    INSERT INTO workspace_notifications (workspace_id, user_id, activity_event_id)
    SELECT a.workspace_id, members.user_id, a.id
    FROM activity a
    JOIN workspace_members members ON members.workspace_id = a.workspace_id
    LEFT JOIN workspace_notification_preferences preferences
      ON preferences.workspace_id = members.workspace_id AND preferences.user_id = members.user_id
    WHERE members.role IN ('owner','admin')
      AND COALESCE(preferences.monitoring, true) = true
    ON CONFLICT (user_id, activity_event_id) DO NOTHING
    RETURNING id
  `);

  const overdueRows = (overdue as unknown as { rows?: unknown[] }).rows ?? [];
  const escalatedRows = (escalated as unknown as { rows?: unknown[] }).rows ?? [];
  return { acknowledgementOverdue: overdueRows.length, escalated: escalatedRows.length };
}
