import { and, desc, eq, gte, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { workspaceAutomations, workspaceHttpMonitorHistory } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ automationId: string }> };

export async function GET(request: Request, context: RouteContext) {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { automationId } = await context.params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(automationId)) {
    return NextResponse.json({ error: "Invalid automation ID." }, { status: 400 });
  }
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const db = getDb();
  const [automation] = await db.select({ id: workspaceAutomations.id }).from(workspaceAutomations)
    .where(and(eq(workspaceAutomations.id, automationId), eq(workspaceAutomations.workspaceId, workspace.id))).limit(1);
  if (!automation) return NextResponse.json({ error: "Automation not found." }, { status: 404 });

  const params = new URL(request.url).searchParams;
  const rawLimit = Number(params.get("limit") ?? 50);
  const limit = Number.isInteger(rawLimit) ? Math.max(1, Math.min(100, rawLimit)) : 50;
  const rawDays = Number(params.get("days") ?? 7);
  const days = Number.isInteger(rawDays) ? Math.max(1, Math.min(30, rawDays)) : 7;
  const since = new Date(Date.now() - days * 86_400_000);
  const scope = and(
    eq(workspaceHttpMonitorHistory.workspaceId, workspace.id),
    eq(workspaceHttpMonitorHistory.automationId, automationId),
    gte(workspaceHttpMonitorHistory.checkedAt, since),
  );
  const [checks, aggregate] = await Promise.all([
    db.select({
      id: workspaceHttpMonitorHistory.id, checkedAt: workspaceHttpMonitorHistory.checkedAt,
      conditionMet: workspaceHttpMonitorHistory.conditionMet, statusCode: workspaceHttpMonitorHistory.statusCode,
      latencyMs: workspaceHttpMonitorHistory.latencyMs, errorCode: workspaceHttpMonitorHistory.errorCode,
    }).from(workspaceHttpMonitorHistory).where(scope)
      .orderBy(desc(workspaceHttpMonitorHistory.checkedAt)).limit(limit),
    db.execute(sql`
      SELECT
        count(*)::int AS total_checks,
        count(*) FILTER (WHERE condition_met = false)::int AS healthy_checks,
        count(*) FILTER (WHERE condition_met = true)::int AS alert_checks,
        round(avg(latency_ms))::int AS average_latency_ms,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms) AS p95_latency_ms,
        max(checked_at) AS last_checked_at,
        count(*) FILTER (WHERE error_code IS NOT NULL)::int AS failed_probes
      FROM workspace_http_monitor_history
      WHERE workspace_id = ${workspace.id} AND automation_id = ${automationId} AND checked_at >= ${since}
    `),
  ]);
  const row = (aggregate as unknown as { rows: Array<Record<string, unknown>> }).rows[0] ?? {};
  const totalChecks = Number(row.total_checks ?? 0);
  const healthyChecks = Number(row.healthy_checks ?? 0);
  const metrics = {
    totalChecks,
    healthyChecks,
    alertChecks: Number(row.alert_checks ?? 0),
    failedProbes: Number(row.failed_probes ?? 0),
    availabilityPercent: totalChecks ? Math.round((healthyChecks / totalChecks) * 10_000) / 100 : null,
    averageLatencyMs: row.average_latency_ms == null ? null : Number(row.average_latency_ms),
    p95LatencyMs: row.p95_latency_ms == null ? null : Math.round(Number(row.p95_latency_ms)),
    lastCheckedAt: row.last_checked_at instanceof Date ? row.last_checked_at.toISOString() : row.last_checked_at ?? null,
    windowDays: days,
  };
  return NextResponse.json({ checks, metrics, days }, { headers: { "Cache-Control": "private, no-store" } });
}
