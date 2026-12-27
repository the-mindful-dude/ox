import { sql } from "drizzle-orm";

/**
 * Builds the workspace-level incident and monitor performance aggregation.
 * Workspace identity remains part of every CTE key and join, even though
 * automation IDs are globally unique today.
 */
export function buildIncidentServiceMetricsQuery(workspaceId: number, days: 7 | 30 | 90) {
  return sql`WITH incident_metrics AS (
      SELECT workspace_id, automation_id, COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE status IN ('open','acknowledged'))::int AS active,
        COUNT(*) FILTER (WHERE status = 'resolved')::int AS resolved,
        AVG(EXTRACT(EPOCH FROM (resolved_at - first_seen_at)) / 60)
          FILTER (WHERE resolved_at IS NOT NULL)::float8 AS mean_time_to_resolve_minutes,
        COUNT(*) FILTER (WHERE acknowledgement_due_at IS NOT NULL AND (acknowledged_at IS NOT NULL OR acknowledgement_due_at < now()))::int AS sla_total,
        COUNT(*) FILTER (WHERE acknowledged_at IS NOT NULL AND acknowledgement_due_at IS NOT NULL AND acknowledged_at <= acknowledgement_due_at)::int AS sla_met
      FROM workspace_monitor_incidents
      WHERE workspace_id = ${workspace.id} AND first_seen_at >= now() - make_interval(days => ${days})
      GROUP BY workspace_id, automation_id
    ), probe_metrics AS (
      SELECT workspace_id, automation_id, COUNT(*)::int AS checks,
        COUNT(*) FILTER (WHERE condition_met = false)::int AS healthy_checks,
        COUNT(*) FILTER (WHERE status_code >= 100 AND status_code < 500)::int AS available_checks,
        COUNT(*) FILTER (WHERE status_code >= 500)::int AS server_error_checks,
        AVG(latency_ms)::float8 AS mean_latency_ms,
        percentile_cont(0.50) WITHIN GROUP (ORDER BY latency_ms)::float8 AS p50_latency_ms,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms)::float8 AS p95_latency_ms
      FROM workspace_http_monitor_history
      WHERE workspace_id = ${workspace.id} AND checked_at >= now() - make_interval(days => ${days})
      GROUP BY workspace_id, automation_id
    )
    SELECT automation.id AS "automationId", automation.name,
      COALESCE(incident_metrics.total, 0)::int AS total,
      COALESCE(incident_metrics.active, 0)::int AS active,
      COALESCE(incident_metrics.resolved, 0)::int AS resolved,
      incident_metrics.mean_time_to_resolve_minutes,
      incident_metrics.sla_total, incident_metrics.sla_met,
      COALESCE(probe_metrics.checks, 0)::int AS checks,
      COALESCE(probe_metrics.healthy_checks, 0)::int AS healthy_checks,
      COALESCE(probe_metrics.available_checks, 0)::int AS available_checks,
      COALESCE(probe_metrics.server_error_checks, 0)::int AS server_error_checks,
      probe_metrics.mean_latency_ms, probe_metrics.p50_latency_ms, probe_metrics.p95_latency_ms
    FROM workspace_automations automation
    LEFT JOIN incident_metrics ON incident_metrics.workspace_id = automation.workspace_id
      AND incident_metrics.automation_id = automation.id
    LEFT JOIN probe_metrics ON probe_metrics.workspace_id = automation.workspace_id
      AND probe_metrics.automation_id = automation.id
    WHERE automation.workspace_id = ${workspace.id}
      AND (COALESCE(incident_metrics.total, 0) > 0 OR COALESCE(probe_metrics.checks, 0) > 0)
    ORDER BY COALESCE(incident_metrics.active, 0) DESC, COALESCE(incident_metrics.total, 0) DESC LIMIT 10`;
}
