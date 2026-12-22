import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { enqueueIncidentNotification } from "./incident-notifications";
import { deriveIncidentCorrelationKey } from "./incident-operations-policy";
import { correlateActiveMonitorIncidents, getIncidentSuppressionState } from "./incident-operations";

type DatabaseTransaction = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

type MonitorIncidentInput = {
  workspaceId: number;
  automationId: string;
  automationName: string;
  source: string;
  conditionMet: boolean;
  severity: "info" | "warning" | "critical";
  title: string;
  description: string;
  payload: Record<string, unknown>;
};

async function publishIncidentActivity(
  tx: DatabaseTransaction,
  input: MonitorIncidentInput,
  incidentId: string,
  eventType: "opened" | "resolved",
) {
  const summary = eventType === "opened"
    ? `Monitor incident opened: ${input.title}`
    : `Monitor recovered: ${input.title}`;
  await tx.execute(sql`
    WITH activity AS (
      INSERT INTO activity_events (workspace_id, event_type, entity_type, entity_id, summary, metadata)
      VALUES (
        ${input.workspaceId}, ${eventType === "opened" ? "monitor.incident.opened" : "monitor.incident.resolved"},
        'monitor_incident', ${incidentId}, ${summary},
        ${JSON.stringify({ automationId: input.automationId, severity: input.severity, source: input.source })}::jsonb
      ) RETURNING id
    )
    INSERT INTO workspace_notifications (workspace_id, user_id, activity_event_id)
    SELECT ${input.workspaceId}, members.user_id, activity.id
    FROM workspace_members members
    CROSS JOIN activity
    LEFT JOIN workspace_notification_preferences preferences
      ON preferences.workspace_id = members.workspace_id AND preferences.user_id = members.user_id
    WHERE members.workspace_id = ${input.workspaceId}
      AND COALESCE(preferences.monitoring, true) = true
      AND NOT EXISTS (
        SELECT 1 FROM workspace_monitor_maintenance_windows maintenance
        WHERE maintenance.workspace_id = ${input.workspaceId} AND maintenance.enabled = true
          AND maintenance.starts_at <= now() AND maintenance.ends_at > now()
          AND maintenance.suppress_notifications = true
          AND (maintenance.automation_id IS NULL OR maintenance.automation_id = ${input.automationId})
      )
      AND NOT EXISTS (
        SELECT 1 FROM workspace_monitor_alert_suppressions rule
        WHERE rule.workspace_id = ${input.workspaceId} AND rule.enabled = true
          AND rule.starts_at <= now() AND rule.ends_at > now()
          AND (rule.automation_id IS NULL OR rule.automation_id = ${input.automationId})
          AND (rule.severity IS NULL OR rule.severity = ${input.severity})
      )
      AND NOT EXISTS (
        SELECT 1 FROM workspace_monitor_maintenance_occurrences occurrence
        JOIN workspace_monitor_maintenance_schedules schedule
          ON schedule.workspace_id = occurrence.workspace_id AND schedule.id = occurrence.schedule_id
        WHERE schedule.workspace_id = ${input.workspaceId} AND schedule.enabled = true
          AND occurrence.starts_at <= now() AND occurrence.ends_at > now()
          AND schedule.suppress_notifications = true
          AND (schedule.automation_id IS NULL OR schedule.automation_id = ${input.automationId})
      )
    ON CONFLICT (user_id, activity_event_id) DO NOTHING
  `);
  const suppression = await getIncidentSuppressionState(tx, { workspaceId: input.workspaceId, incidentId });
  if (!suppression.notifications) await enqueueIncidentNotification(tx, {
    workspaceId: input.workspaceId,
    incidentId,
    eventType: eventType === "opened" ? "monitor.incident.opened" : "monitor.incident.resolved",
    idempotencyKey: incidentId + ":" + eventType,
    payload: { title: input.title, description: input.description, severity: input.severity, source: input.source },
  });
}

export async function applyMonitorIncidentState(tx: DatabaseTransaction, input: MonitorIncidentInput) {
  await tx.execute(sql`
    WITH created_policy AS (
      INSERT INTO workspace_monitor_policies (workspace_id)
      VALUES (${input.workspaceId})
      ON CONFLICT (workspace_id) DO NOTHING
      RETURNING workspace_id
    )
    INSERT INTO workspace_monitor_escalation_steps
      (workspace_id, step_order, after_minutes, minimum_severity, recipient_type)
    SELECT created_policy.workspace_id, defaults.step_order, defaults.after_minutes,
      defaults.minimum_severity, defaults.recipient_type
    FROM created_policy
    CROSS JOIN (VALUES
      (1, 240, 'warning', 'workspace_admins'),
      (2, 720, 'critical', 'workspace_owners')
    ) AS defaults(step_order, after_minutes, minimum_severity, recipient_type)
    ON CONFLICT (workspace_id, step_order) DO NOTHING
  `);
  const fingerprint = `monitor-condition:${input.automationId}`;
  const correlation = deriveIncidentCorrelationKey(input.title, input.payload);
  const correlationKey = correlation.key;
  if (input.conditionMet) {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${input.workspaceId + ":" + correlationKey}, 0))`);
    const result = await tx.execute(sql`
      WITH incident AS (
        INSERT INTO workspace_monitor_incidents (
          workspace_id, automation_id, fingerprint, correlation_key, runbook_id, runbook_snapshot,
          title, description, severity, status, first_seen_at, last_seen_at, occurrence_count, latest_payload, acknowledgement_due_at
        ) VALUES (
          ${input.workspaceId}, ${input.automationId}, ${fingerprint}, ${correlationKey},
          (SELECT id FROM workspace_monitor_runbooks WHERE workspace_id = ${input.workspaceId}
            AND enabled = true AND severity = ${input.severity}
            AND (automation_id IS NULL OR automation_id = ${input.automationId})
            ORDER BY (automation_id IS NOT NULL) DESC, updated_at DESC LIMIT 1),
          COALESCE((SELECT jsonb_build_object('id', id, 'title', title, 'bodyMarkdown', body_markdown, 'severity', severity)
            FROM workspace_monitor_runbooks WHERE workspace_id = ${input.workspaceId}
              AND enabled = true AND severity = ${input.severity}
              AND (automation_id IS NULL OR automation_id = ${input.automationId})
            ORDER BY (automation_id IS NOT NULL) DESC, updated_at DESC LIMIT 1), '{}'::jsonb),
          ${input.title},
          ${input.description}, ${input.severity}, 'open', now(), now(), 1,
          ${JSON.stringify(input.payload)}::jsonb,
          now() + make_interval(mins => COALESCE((SELECT acknowledgement_sla_minutes FROM workspace_monitor_policies WHERE workspace_id = ${input.workspaceId}), 60))
        )
        ON CONFLICT (workspace_id, automation_id, fingerprint)
          WHERE status IN ('open','acknowledged')
        DO UPDATE SET
          last_seen_at = now(),
          occurrence_count = workspace_monitor_incidents.occurrence_count + 1,
          latest_payload = EXCLUDED.latest_payload,
          title = EXCLUDED.title,
          description = EXCLUDED.description,
          severity = CASE
            WHEN EXCLUDED.severity = 'critical' THEN 'critical'
            WHEN workspace_monitor_incidents.severity = 'critical' THEN 'critical'
            ELSE EXCLUDED.severity
          END,
          updated_at = now()
        RETURNING id, (xmax = 0) AS created, occurrence_count
      ), timeline AS (
        INSERT INTO workspace_monitor_incident_events (
          workspace_id, incident_id, event_type, summary, metadata
        )
        SELECT ${input.workspaceId}, id,
          CASE WHEN created THEN 'opened' ELSE 'occurrence' END,
          CASE WHEN created THEN ${input.title} ELSE 'Monitor remains unhealthy (' || occurrence_count::text || ' observations)' END,
          ${JSON.stringify({ source: input.source, severity: input.severity })}::jsonb
        FROM incident
        WHERE created OR occurrence_count % 10 = 0
        RETURNING incident_id
      )
      SELECT id, created FROM incident
    `);
    const rows = (result as unknown as { rows?: Array<{ id: string; created: boolean }> }).rows ?? [];
    const incident = rows[0];
    if (incident?.created) {
      await correlateActiveMonitorIncidents(tx, { workspaceId: input.workspaceId, incidentId: incident.id, correlationKey });
      await publishIncidentActivity(tx, input, incident.id, "opened");
      return { incidentId: incident.id, transition: "opened" as const };
    }
    return { incidentId: incident?.id ?? null, transition: "updated" as const };
  }

  const resolved = await tx.execute(sql`
    UPDATE workspace_monitor_incidents
    SET status = 'resolved', resolved_at = now(), updated_at = now(),
        resolution_reason = 'Monitor condition returned to normal'
    WHERE workspace_id = ${input.workspaceId}
      AND automation_id = ${input.automationId}
      AND fingerprint = ${fingerprint}
      AND status IN ('open','acknowledged')
    RETURNING id, severity
  `);
  const rows = (resolved as unknown as { rows?: Array<{ id: string; severity: "info" | "warning" | "critical" }> }).rows ?? [];
  const incident = rows[0];
  if (!incident) return { incidentId: null, transition: "unchanged" as const };
  await tx.execute(sql`
    INSERT INTO workspace_monitor_incident_events (workspace_id, incident_id, event_type, summary, metadata)
    VALUES (${input.workspaceId}, ${incident.id}, 'resolved', 'Monitor condition recovered',
      ${JSON.stringify({ source: input.source, recovery: "automatic" })}::jsonb)
  `);
  await publishIncidentActivity(tx, { ...input, severity: incident.severity }, incident.id, "resolved");
  return { incidentId: incident.id, transition: "resolved" as const };
}
