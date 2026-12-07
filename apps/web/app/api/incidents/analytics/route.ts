import { sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const requested = Number(new URL(request.url).searchParams.get("days") ?? 30);
  const days = [7, 30, 90].includes(requested) ? requested : 30;
  const db = getDb();

  const [summaryResult, trendResult, severityResult, correlationResult, servicesResult] = await Promise.all([
    db.execute(sql`SELECT
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE status = 'open')::int AS open,
      COUNT(*) FILTER (WHERE status = 'acknowledged')::int AS acknowledged,
      COUNT(*) FILTER (WHERE status = 'resolved')::int AS resolved,
      COUNT(*) FILTER (WHERE severity = 'critical')::int AS critical,
      COALESCE(SUM(occurrence_count), 0)::int AS observations,
      COUNT(*) FILTER (WHERE correlation_group_id IS NOT NULL)::int AS correlated,
      COUNT(DISTINCT correlation_group_id) FILTER (WHERE correlation_group_id IS NOT NULL)::int AS correlation_groups,
      COUNT(*) FILTER (WHERE status = 'open' AND acknowledgement_due_at < now())::int AS overdue_acknowledgements,
      AVG(EXTRACT(EPOCH FROM (acknowledged_at - first_seen_at)) / 60)
        FILTER (WHERE acknowledged_at IS NOT NULL)::float8 AS mean_time_to_acknowledge_minutes,
      AVG(EXTRACT(EPOCH FROM (resolved_at - first_seen_at)) / 60)
        FILTER (WHERE resolved_at IS NOT NULL)::float8 AS mean_time_to_resolve_minutes,
      COUNT(*) FILTER (WHERE acknowledgement_due_at IS NOT NULL AND (acknowledged_at IS NOT NULL OR acknowledgement_due_at < now()))::int AS acknowledged_with_sla,
      COUNT(*) FILTER (WHERE acknowledged_at IS NOT NULL AND acknowledgement_due_at IS NOT NULL AND acknowledged_at <= acknowledgement_due_at)::int AS acknowledged_within_sla
      FROM workspace_monitor_incidents
      WHERE workspace_id = ${workspace.id}
        AND first_seen_at >= now() - make_interval(days => ${days})`),
    db.execute(sql`SELECT to_char(date_trunc('day', first_seen_at), 'YYYY-MM-DD') AS day, COUNT(*)::int AS count
      FROM workspace_monitor_incidents
      WHERE workspace_id = ${workspace.id} AND first_seen_at >= now() - make_interval(days => ${days})
      GROUP BY date_trunc('day', first_seen_at) ORDER BY date_trunc('day', first_seen_at)`),
    db.execute(sql`SELECT severity, COUNT(*)::int AS count
      FROM workspace_monitor_incidents
      WHERE workspace_id = ${workspace.id} AND first_seen_at >= now() - make_interval(days => ${days})
      GROUP BY severity ORDER BY CASE severity WHEN 'critical' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END`),
    db.execute(sql`SELECT correlation_group_id AS "groupId",
        COUNT(*)::int AS incident_count,
        COUNT(*) FILTER (WHERE status IN ('open','acknowledged'))::int AS active_count,
        COUNT(DISTINCT automation_id)::int AS service_count,
        CASE WHEN BOOL_OR(severity = 'critical') THEN 'critical'
          WHEN BOOL_OR(severity = 'warning') THEN 'warning' ELSE 'info' END AS highest_severity,
        MIN(first_seen_at) AS first_seen_at, MAX(last_seen_at) AS last_seen_at,
        (ARRAY_AGG(title ORDER BY first_seen_at ASC))[1] AS sample_title,
        (ARRAY_AGG(correlation_key ORDER BY first_seen_at ASC))[1] AS correlation_key
      FROM workspace_monitor_incidents
      WHERE workspace_id = ${workspace.id} AND correlation_group_id IS NOT NULL
        AND first_seen_at >= now() - make_interval(days => ${days})
      GROUP BY correlation_group_id
      ORDER BY active_count DESC, incident_count DESC, last_seen_at DESC LIMIT 10`),
    db.execute(sql`WITH incident_metrics AS (
      SELECT automation_id, COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE status IN ('open','acknowledged'))::int AS active,
        COUNT(*) FILTER (WHERE status = 'resolved')::int AS resolved,
        AVG(EXTRACT(EPOCH FROM (resolved_at - first_seen_at)) / 60)
          FILTER (WHERE resolved_at IS NOT NULL)::float8 AS mean_time_to_resolve_minutes,
        COUNT(*) FILTER (WHERE acknowledgement_due_at IS NOT NULL AND (acknowledged_at IS NOT NULL OR acknowledgement_due_at < now()))::int AS sla_total,
        COUNT(*) FILTER (WHERE acknowledged_at IS NOT NULL AND acknowledgement_due_at IS NOT NULL AND acknowledged_at <= acknowledgement_due_at)::int AS sla_met
      FROM workspace_monitor_incidents
      WHERE workspace_id = ${workspace.id} AND first_seen_at >= now() - make_interval(days => ${days})
      GROUP BY automation_id
    ), probe_metrics AS (
      SELECT automation_id, COUNT(*)::int AS checks,
        COUNT(*) FILTER (WHERE condition_met = false)::int AS healthy_checks,
        COUNT(*) FILTER (WHERE status_code >= 100 AND status_code < 500)::int AS available_checks,
        COUNT(*) FILTER (WHERE status_code >= 500)::int AS server_error_checks,
        AVG(latency_ms)::float8 AS mean_latency_ms,
        percentile_cont(0.50) WITHIN GROUP (ORDER BY latency_ms)::float8 AS p50_latency_ms,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms)::float8 AS p95_latency_ms
      FROM workspace_http_monitor_history
      WHERE workspace_id = ${workspace.id} AND checked_at >= now() - make_interval(days => ${days})
      GROUP BY automation_id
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
    LEFT JOIN incident_metrics ON incident_metrics.automation_id = automation.id
    LEFT JOIN probe_metrics ON probe_metrics.automation_id = automation.id
    WHERE automation.workspace_id = ${workspace.id}
      AND (COALESCE(incident_metrics.total, 0) > 0 OR COALESCE(probe_metrics.checks, 0) > 0)
    ORDER BY COALESCE(incident_metrics.active, 0) DESC, COALESCE(incident_metrics.total, 0) DESC LIMIT 10`),
  ]);
  const rows = (result: unknown) => (result as { rows?: Array<Record<string, unknown>> }).rows ?? [];
  const summary = rows(summaryResult)[0] ?? {};
  const acknowledged = Number(summary.acknowledged_with_sla ?? 0);
  const withinSla = Number(summary.acknowledged_within_sla ?? 0);
  return NextResponse.json({
    days,
    generatedAt: new Date().toISOString(),
    metrics: {
      total: Number(summary.total ?? 0), open: Number(summary.open ?? 0),
      acknowledged: Number(summary.acknowledged ?? 0), resolved: Number(summary.resolved ?? 0),
      critical: Number(summary.critical ?? 0), observations: Number(summary.observations ?? 0),
      correlated: Number(summary.correlated ?? 0), correlationGroups: Number(summary.correlation_groups ?? 0), overdueAcknowledgements: Number(summary.overdue_acknowledgements ?? 0),
      meanTimeToAcknowledgeMinutes: summary.mean_time_to_acknowledge_minutes === null ? null : Number(summary.mean_time_to_acknowledge_minutes),
      meanTimeToResolveMinutes: summary.mean_time_to_resolve_minutes === null ? null : Number(summary.mean_time_to_resolve_minutes),
      acknowledgementSlaPercent: acknowledged ? Math.round(withinSla / acknowledged * 100) : null,
    },
    trend: rows(trendResult).map((row) => ({ day: String(row.day), count: Number(row.count) })),
    severity: rows(severityResult).map((row) => ({ severity: String(row.severity), count: Number(row.count) })),
    correlationGroups: rows(correlationResult).map((row) => ({
      id: String(row.groupId), incidents: Number(row.incident_count), active: Number(row.active_count),
      services: Number(row.service_count), severity: String(row.highest_severity),
      firstSeenAt: row.first_seen_at instanceof Date ? row.first_seen_at.toISOString() : String(row.first_seen_at),
      lastSeenAt: row.last_seen_at instanceof Date ? row.last_seen_at.toISOString() : String(row.last_seen_at),
      title: String(row.sample_title), basis: String(row.correlation_key).startsWith("host:") ? "Shared hostname" : "Similar condition",
    })),
    services: rows(servicesResult).map((row) => ({
      automationId: String(row.automationId), name: String(row.name), total: Number(row.total),
      active: Number(row.active), resolved: Number(row.resolved),
      meanTimeToResolveMinutes: row.mean_time_to_resolve_minutes === null ? null : Number(row.mean_time_to_resolve_minutes),
      acknowledgementSlaPercent: Number(row.sla_total) ? Math.round(Number(row.sla_met) / Number(row.sla_total) * 100) : null,
      checks: Number(row.checks ?? 0), healthyChecks: Number(row.healthy_checks ?? 0),
      uptimePercent: Number(row.checks) ? Number((Number(row.available_checks) / Number(row.checks) * 100).toFixed(2)) : null,
      conditionHealthPercent: Number(row.checks) ? Number((Number(row.healthy_checks) / Number(row.checks) * 100).toFixed(2)) : null,
      serverErrorPercent: Number(row.checks) ? Number((Number(row.server_error_checks) / Number(row.checks) * 100).toFixed(2)) : null,
      meanLatencyMs: row.mean_latency_ms === null ? null : Number(row.mean_latency_ms),
      p50LatencyMs: row.p50_latency_ms === null ? null : Number(row.p50_latency_ms),
      p95LatencyMs: row.p95_latency_ms === null ? null : Number(row.p95_latency_ms),
    })),
  }, { headers: { "Cache-Control": "private, no-store" } });
}
