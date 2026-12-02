import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { activityEvents, workspaceAgentBudgets, workspaceAgentModelAttempts, workspaceAgentRuns, workspaceAgentUsage } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { isSameOriginRequest } from "@/lib/http-security";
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

  const telemetrySince = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const [attemptSummary] = await db.select({
    total: sql<number>`count(*)::int`,
    succeeded: sql<number>`count(*) filter (where ${workspaceAgentModelAttempts.status} = 'succeeded')::int`,
    failed: sql<number>`count(*) filter (where ${workspaceAgentModelAttempts.status} = 'failed')::int`,
    abandoned: sql<number>`count(*) filter (where ${workspaceAgentModelAttempts.status} = 'abandoned')::int`,
    averageDurationMs: sql<number | null>`round(avg(${workspaceAgentModelAttempts.durationMs}) filter (where ${workspaceAgentModelAttempts.status} IN ('succeeded', 'failed')))::int`,
  }).from(workspaceAgentModelAttempts).where(and(
    eq(workspaceAgentModelAttempts.workspaceId, workspace.id),
    gte(workspaceAgentModelAttempts.startedAt, telemetrySince),
  ));
  const recentRuns = await db.select({
    id: workspaceAgentRuns.id,
    traceId: workspaceAgentRuns.traceId,
    status: workspaceAgentRuns.status,
    createdAt: workspaceAgentRuns.createdAt,
    startedAt: workspaceAgentRuns.startedAt,
    finishedAt: workspaceAgentRuns.finishedAt,
  }).from(workspaceAgentRuns).where(eq(workspaceAgentRuns.workspaceId, workspace.id))
    .orderBy(desc(workspaceAgentRuns.createdAt)).limit(8);
  const recentAttempts = await db.select({
    id: workspaceAgentModelAttempts.id,
    gatewayId: workspaceAgentModelAttempts.gatewayId,
    providerId: workspaceAgentModelAttempts.providerId,
    modelId: workspaceAgentModelAttempts.modelId,
    modelRound: workspaceAgentModelAttempts.modelRound,
    status: workspaceAgentModelAttempts.status,
    startedAt: workspaceAgentModelAttempts.startedAt,
    durationMs: workspaceAgentModelAttempts.durationMs,
    errorCode: workspaceAgentModelAttempts.errorCode,
  }).from(workspaceAgentModelAttempts).where(eq(workspaceAgentModelAttempts.workspaceId, workspace.id))
    .orderBy(desc(workspaceAgentModelAttempts.startedAt)).limit(12);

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
    traces: { recentRuns },
    modelTelemetry: {
      periodDays: 30,
      totalAttempts: attemptSummary?.total ?? 0,
      succeededAttempts: attemptSummary?.succeeded ?? 0,
      failedAttempts: attemptSummary?.failed ?? 0,
      abandonedAttempts: attemptSummary?.abandoned ?? 0,
      averageLatencyMs: attemptSummary?.averageDurationMs ?? null,
      recentAttempts,
    },
  }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  }
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (workspace.role !== "owner" && workspace.role !== "admin") {
    return NextResponse.json({ error: "Only workspace owners and admins can change agent limits." }, { status: 403 });
  }

  let payload: unknown;
  try { payload = await request.json(); } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return NextResponse.json({ error: "A budget object is required." }, { status: 400 });
  }
  const input = payload as Record<string, unknown>;
  const dailyRunLimit = input.dailyRunLimit;
  const concurrentRunLimit = input.concurrentRunLimit;
  if (!Number.isSafeInteger(dailyRunLimit) || (dailyRunLimit as number) < 1 || (dailyRunLimit as number) > 10000
    || !Number.isSafeInteger(concurrentRunLimit) || (concurrentRunLimit as number) < 1 || (concurrentRunLimit as number) > 100) {
    return NextResponse.json({ error: "Daily runs must be 1–10,000 and concurrent runs must be 1–100." }, { status: 400 });
  }

  const db = getDb();
  await db.transaction(async (tx) => {
    await tx.insert(workspaceAgentBudgets).values({
      workspaceId: workspace.id,
      dailyRunLimit: dailyRunLimit as number,
      concurrentRunLimit: concurrentRunLimit as number,
      updatedBy: session.user.id,
      updatedAt: new Date(),
    }).onConflictDoUpdate({
      target: workspaceAgentBudgets.workspaceId,
      set: {
        dailyRunLimit: dailyRunLimit as number,
        concurrentRunLimit: concurrentRunLimit as number,
        updatedBy: session.user.id,
        updatedAt: new Date(),
      },
    });
    await tx.insert(activityEvents).values({
      workspaceId: workspace.id,
      actorUserId: session.user.id,
      eventType: "agent.budget.updated",
      entityType: "workspace",
      entityId: String(workspace.id),
      summary: "Agent run budgets updated",
      metadata: {
        dailyRunLimit: dailyRunLimit as number,
        concurrentRunLimit: concurrentRunLimit as number,
      },
    });
  });
  return NextResponse.json({ limits: { dailyRuns: dailyRunLimit, concurrentRuns: concurrentRunLimit } });
}
