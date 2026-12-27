import { sql } from "drizzle-orm";

/** Workspace-scoped service catalog projection with incident and monitor health aggregates. */
export function buildMonitorServiceCatalogQuery(workspaceId: number) {
  return sql`SELECT s.id, s.name, s.slug, s.description, s.tier, s.owner_user_id AS "ownerUserId",
      owner.name AS "ownerName", owner.email AS "ownerEmail",
      s.created_at AS "createdAt", s.updated_at AS "updatedAt",
      COUNT(DISTINCT sm.automation_id)::int AS "monitorCount",
      COUNT(DISTINCT i.id) FILTER (WHERE i.status IN ('open','acknowledged'))::int AS "activeIncidents",
      COUNT(DISTINCT i.id) FILTER (WHERE i.status='resolved')::int AS "resolvedIncidents",
      COALESCE(metrics.active_monitor_count,0)::int AS "activeMonitorCount",
      COALESCE(metrics.healthy_count,0)::int AS "healthyMonitorCount",
      COALESCE(metrics.failing_count,0)::int AS "failingMonitorCount",
      COALESCE(metrics.stale_count,0)::int AS "staleMonitorCount",
      COALESCE(metrics.uninitialized_count,0)::int AS "uninitializedMonitorCount",
      CASE
        WHEN COUNT(DISTINCT sm.automation_id)=0 OR COALESCE(metrics.active_monitor_count,0)=0 THEN 'unknown'
        WHEN COALESCE(metrics.failing_count,0)>0 THEN 'failing'
        WHEN COALESCE(metrics.stale_count,0)+COALESCE(metrics.uninitialized_count,0)>0 THEN 'stale'
        ELSE 'healthy'
      END AS "healthStatus"
      FROM workspace_monitor_services s
      LEFT JOIN "user" owner ON owner.id=s.owner_user_id
      LEFT JOIN workspace_monitor_service_monitors sm ON sm.workspace_id=s.workspace_id AND sm.service_id=s.id
      LEFT JOIN workspace_monitor_incidents i ON i.workspace_id=sm.workspace_id AND i.automation_id=sm.automation_id
      LEFT JOIN LATERAL (
        SELECT
          COUNT(*) FILTER (WHERE a.status='active')::int AS active_monitor_count,
          COUNT(*) FILTER (WHERE a.status='active' AND state.automation_id IS NULL)::int AS uninitialized_count,
          COUNT(*) FILTER (WHERE a.status='active' AND state.automation_id IS NOT NULL
            AND state.last_checked_at < now() - make_interval(mins => (CASE
              WHEN a.trigger_config->>'intervalMinutes' ~ '^[0-9]{1,5}$'
              THEN LEAST(GREATEST((a.trigger_config->>'intervalMinutes')::int,1),1440)
              ELSE 60 END) * 2))::int AS stale_count,
          COUNT(*) FILTER (WHERE a.status='active' AND state.automation_id IS NOT NULL
            AND state.last_checked_at >= now() - make_interval(mins => (CASE
              WHEN a.trigger_config->>'intervalMinutes' ~ '^[0-9]{1,5}$'
              THEN LEAST(GREATEST((a.trigger_config->>'intervalMinutes')::int,1),1440)
              ELSE 60 END) * 2)
            AND (state.last_error_code IS NOT NULL OR state.last_condition_met=false))::int AS failing_count,
          COUNT(*) FILTER (WHERE a.status='active' AND state.automation_id IS NOT NULL
            AND state.last_checked_at >= now() - make_interval(mins => (CASE
              WHEN a.trigger_config->>'intervalMinutes' ~ '^[0-9]{1,5}$'
              THEN LEAST(GREATEST((a.trigger_config->>'intervalMinutes')::int,1),1440)
              ELSE 60 END) * 2)
            AND state.last_error_code IS NULL AND state.last_condition_met=true)::int AS healthy_count
        FROM workspace_monitor_service_monitors service_link
        JOIN workspace_automations a ON a.workspace_id=service_link.workspace_id AND a.id=service_link.automation_id
        LEFT JOIN workspace_http_monitor_states state ON state.workspace_id=a.workspace_id AND state.automation_id=a.id
        WHERE service_link.workspace_id=s.workspace_id AND service_link.service_id=s.id
          AND a.trigger_config->>'monitorType' IN ('http_endpoint','dns_records','tls_certificate')
      ) metrics ON true
      WHERE s.workspace_id=${workspaceId}
      GROUP BY s.id,owner.name,owner.email,metrics.active_monitor_count,metrics.healthy_count,
        metrics.failing_count,metrics.stale_count,metrics.uninitialized_count
      ORDER BY CASE s.tier WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'standard' THEN 3 ELSE 4 END, s.name LIMIT 200`;
}
