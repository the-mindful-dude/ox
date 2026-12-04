import { and, desc, eq, gte } from "drizzle-orm";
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
  const [automation] = await getDb().select({ id: workspaceAutomations.id }).from(workspaceAutomations)
    .where(and(eq(workspaceAutomations.id, automationId), eq(workspaceAutomations.workspaceId, workspace.id))).limit(1);
  if (!automation) return NextResponse.json({ error: "Automation not found." }, { status: 404 });

  const params = new URL(request.url).searchParams;
  const rawLimit = Number(params.get("limit") ?? 50);
  const limit = Number.isInteger(rawLimit) ? Math.max(1, Math.min(100, rawLimit)) : 50;
  const rawDays = Number(params.get("days") ?? 7);
  const days = Number.isInteger(rawDays) ? Math.max(1, Math.min(30, rawDays)) : 7;
  const since = new Date(Date.now() - days * 86_400_000);
  const checks = await getDb().select({
    id: workspaceHttpMonitorHistory.id, checkedAt: workspaceHttpMonitorHistory.checkedAt,
    conditionMet: workspaceHttpMonitorHistory.conditionMet, statusCode: workspaceHttpMonitorHistory.statusCode,
    latencyMs: workspaceHttpMonitorHistory.latencyMs, errorCode: workspaceHttpMonitorHistory.errorCode,
  }).from(workspaceHttpMonitorHistory).where(and(
    eq(workspaceHttpMonitorHistory.workspaceId, workspace.id),
    eq(workspaceHttpMonitorHistory.automationId, automationId),
    gte(workspaceHttpMonitorHistory.checkedAt, since),
  )).orderBy(desc(workspaceHttpMonitorHistory.checkedAt)).limit(limit);
  return NextResponse.json({ checks, days }, { headers: { "Cache-Control": "private, no-store" } });
}
