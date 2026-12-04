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

  const [summaryResult, trendResult, severityResult, servicesResult] = await Promise.all([
    db.execute(sql`SELECT
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE status = 'open')::int AS open,
      COUNT(*) FILTER (WHERE status = 'acknowledged')::int AS acknowledged,
      COUNT(*) FILTER (WHERE status = 'resolved')::int AS resolved,
      COUNT(*) FILTER (WHERE severity = 'critical')::int AS critical,
      COALESCE(SUM(occurrence_count), 0)::int AS observations,
      COUNT(*) FILTER (WHERE correlation_group_id IS NOT NULL)::int AS correlated,
      COUNT(*) FILTER (WHERE status = 'open' AND acknowledgement_due_at < now())::int AS overdue_acknowledgements,
      AVG(EXTRACT(EPOCH FROM (acknowledged_at - first_seen_at)) / 60)
        FILTER (WHERE acknowledged_at IS NOT NULL)::float8 AS mean_time_to_acknowledge_minutes,
      AVG(EXTRACT(EPOCH FROM (resolved_at - first_seen_at)) / 60)
        FILTER (WHERE resolved_at IS NOT NULL)::float8 AS mean_time_to_resolve_minutes,
      COUNT(*) FILTER (WHERE acknowledged_at IS NOT NULL AND acknowledgement_due_at IS NOT NULL)::int AS acknowledged_with_sla,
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
    db.execute(sql`SELECT automation.id AS "automationId", automation.name,
      COUNT(incident.id)::int AS total,
      COUNT(incident.id) FILTER (WHERE incident.status IN ('open','acknowledged'))::int AS active,
      COUNT(incident.id) FILTER (WHERE incident.status = 'resolved')::int AS resolved,
      AVG(EXTRACT(EPOCH FROM (incident.resolved_at - incident.first_seen_at)) / 60)
        FILTER (WHERE incident.resolved_at IS NOT NULL)::float8 AS mean_time_to_resolve_minutes,
      COUNT(incident.id) FILTER (WHERE incident.acknowledged_at IS NOT NULL AND incident.acknowledgement_due_at IS NOT NULL)::int AS sla_total,
      COUNT(incident.id) FILTER (WHERE incident.acknowledged_at IS NOT NULL AND incident.acknowledgement_due_at IS NOT NULL AND incident.acknowledged_at <= incident.acknowledgement_due_at)::int AS sla_met
      FROM workspace_automations automation
      JOIN workspace_monitor_incidents incident
        ON incident.workspace_id = automation.workspace_id AND incident.automation_id = automation.id
      WHERE automation.workspace_id = ${workspace.id}
        AND incident.first_seen_at >= now() - make_interval(days => ${days})
      GROUP BY automation.id, automation.name
      ORDER BY total DESC, active DESC LIMIT 10`),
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
      correlated: Number(summary.correlated ?? 0), overdueAcknowledgements: Number(summary.overdue_acknowledgements ?? 0),
      meanTimeToAcknowledgeMinutes: summary.mean_time_to_acknowledge_minutes === null ? null : Number(summary.mean_time_to_acknowledge_minutes),
      meanTimeToResolveMinutes: summary.mean_time_to_resolve_minutes === null ? null : Number(summary.mean_time_to_resolve_minutes),
      acknowledgementSlaPercent: acknowledged ? Math.round(withinSla / acknowledged * 100) : null,
    },
    trend: rows(trendResult).map((row) => ({ day: String(row.day), count: Number(row.count) })),
    severity: rows(severityResult).map((row) => ({ severity: String(row.severity), count: Number(row.count) })),
    services: rows(servicesResult).map((row) => ({
      automationId: String(row.automationId), name: String(row.name), total: Number(row.total),
      active: Number(row.active), resolved: Number(row.resolved),
      meanTimeToResolveMinutes: row.mean_time_to_resolve_minutes === null ? null : Number(row.mean_time_to_resolve_minutes),
      acknowledgementSlaPercent: Number(row.sla_total) ? Math.round(Number(row.sla_met) / Number(row.sla_total) * 100) : null,
    })),
  }, { headers: { "Cache-Control": "private, no-store" } });
}
