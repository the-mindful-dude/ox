import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { workspaceAgentBudgets, workspaceAgentRuns, workspaceAgentUsage } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const db = getDb();
  const now = new Date();
  const dayStart = new Date(now);
  dayStart.setUTCHours(0, 0, 0, 0);
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

  const [budget] = await db.select({
    dailyRunLimit: workspaceAgentBudgets.dailyRunLimit,
    concurrentRunLimit: workspaceAgentBudgets.concurrentRunLimit,
  }).from(workspaceAgentBudgets)
    .where(eq(workspaceAgentBudgets.workspaceId, workspace.id)).limit(1);

  const [daily] = await db.select({ runs: sql<number>`count(*)::int` })
    .from(workspaceAgentRuns).where(and(
      eq(workspaceAgentRuns.workspaceId, workspace.id),
      gte(workspaceAgentRuns.createdAt, dayStart),
    ));
  const [active] = await db.select({ runs: sql<number>`count(*)::int` })
    .from(workspaceAgentRuns).where(and(
      eq(workspaceAgentRuns.workspaceId, workspace.id),
      inArray(workspaceAgentRuns.status, ["queued", "running"]),
    ));
  const [monthly] = await db.select({
    inputTokens: sql<string>`coalesce(sum(${workspaceAgentUsage.inputTokens}), 0)::text`,
    outputTokens: sql<string>`coalesce(sum(${workspaceAgentUsage.outputTokens}), 0)::text`,
    totalTokens: sql<string>`coalesce(sum(${workspaceAgentUsage.totalTokens}), 0)::text`,
    measuredRounds: sql<number>`count(*) filter (where ${workspaceAgentUsage.usageReported})::int`,
    unreportedRounds: sql<number>`count(*) filter (where not ${workspaceAgentUsage.usageReported})::int`,
  }).from(workspaceAgentUsage).where(and(
    eq(workspaceAgentUsage.workspaceId, workspace.id),
    gte(workspaceAgentUsage.createdAt, monthStart),
  ));

  return NextResponse.json({
    period: { startsAt: monthStart.toISOString(), timezone: "UTC" },
    limits: {
      dailyRuns: budget?.dailyRunLimit ?? 50,
      concurrentRuns: budget?.concurrentRunLimit ?? 3,
    },
    usage: {
      dailyRuns: daily?.runs ?? 0,
      activeRuns: active?.runs ?? 0,
      inputTokens: monthly?.inputTokens ?? "0",
      outputTokens: monthly?.outputTokens ?? "0",
      totalTokens: monthly?.totalTokens ?? "0",
      measuredModelRounds: monthly?.measuredRounds ?? 0,
      roundsWithoutProviderUsage: monthly?.unreportedRounds ?? 0,
    },
    cost: {
      amount: null,
      currency: null,
      explanation: "Provider token usage is recorded where returned. Monetary cost is not estimated because provider pricing, discounts and billing terms are not authoritative in OX.",
    },
  }, { headers: { "Cache-Control": "private, no-store" } });
}
