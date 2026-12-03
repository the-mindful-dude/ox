import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { activityEvents, workspaceAutomationDispatches, workspaceAutomations } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { isSameOriginRequest } from "@/lib/http-security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const [counts, recent] = await Promise.all([
    getDb().select({
      status: workspaceAutomationDispatches.status,
      count: sql<number>`count(*)::int`,
    }).from(workspaceAutomationDispatches)
      .where(eq(workspaceAutomationDispatches.workspaceId, workspace.id))
      .groupBy(workspaceAutomationDispatches.status),
    getDb().select({
      id: workspaceAutomationDispatches.id,
      automationId: workspaceAutomationDispatches.automationId,
      automationName: workspaceAutomations.name,
      automationVersion: workspaceAutomationDispatches.automationVersion,
      signalId: workspaceAutomationDispatches.signalId,
      status: workspaceAutomationDispatches.status,
      attemptCount: workspaceAutomationDispatches.attemptCount,
      maxAttempts: workspaceAutomationDispatches.maxAttempts,
      availableAt: workspaceAutomationDispatches.availableAt,
      claimedAt: workspaceAutomationDispatches.claimedAt,
      lastErrorCode: workspaceAutomationDispatches.lastErrorCode,
      createdAt: workspaceAutomationDispatches.createdAt,
      dispatchedAt: workspaceAutomationDispatches.dispatchedAt,
      deadLetteredAt: workspaceAutomationDispatches.deadLetteredAt,
    }).from(workspaceAutomationDispatches).innerJoin(
      workspaceAutomations, eq(workspaceAutomationDispatches.automationId, workspaceAutomations.id),
    ).where(eq(workspaceAutomationDispatches.workspaceId, workspace.id))
      .orderBy(desc(workspaceAutomationDispatches.createdAt)).limit(100),
  ]);
  return NextResponse.json({
    counts: Object.fromEntries(counts.map((item) => [item.status, Number(item.count)])),
    dispatches: recent,
  }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin"].includes(workspace.role)) {
    return NextResponse.json({ error: "Only workspace owners and admins can operate the dispatch queue." }, { status: 403 });
  }

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "A dispatch operation is required." }, { status: 400 });
  }
  const input = body as Record<string, unknown>;
  const id = typeof input.id === "number" && Number.isSafeInteger(input.id) && input.id > 0 ? input.id : null;
  const action = input.action;
  if (!id || (action !== "replay" && action !== "cancel")) {
    return NextResponse.json({ error: "A valid dispatch ID and replay/cancel action are required." }, { status: 400 });
  }

  const result = await getDb().transaction(async (tx) => {
    const [dispatch] = await tx.select({
      id: workspaceAutomationDispatches.id,
      automationId: workspaceAutomationDispatches.automationId,
      status: workspaceAutomationDispatches.status,
      attemptCount: workspaceAutomationDispatches.attemptCount,
    }).from(workspaceAutomationDispatches).where(and(
      eq(workspaceAutomationDispatches.id, id),
      eq(workspaceAutomationDispatches.workspaceId, workspace.id),
    )).for("update").limit(1);
    if (!dispatch) return { error: "not_found" as const };
    if (action === "replay" && dispatch.status !== "dead_lettered") return { error: "not_replayable" as const };
    if (action === "cancel" && !["queued", "dead_lettered"].includes(dispatch.status)) return { error: "not_cancellable" as const };

    const now = new Date();
    await tx.update(workspaceAutomationDispatches).set(action === "replay" ? {
      status: "queued",
      availableAt: now,
      claimedAt: null,
      claimToken: null,
      attemptCount: 0,
      lastErrorCode: null,
      deadLetteredAt: null,
      updatedAt: now,
    } : {
      status: "cancelled",
      claimedAt: null,
      claimToken: null,
      updatedAt: now,
    }).where(and(
      eq(workspaceAutomationDispatches.id, dispatch.id),
      eq(workspaceAutomationDispatches.workspaceId, workspace.id),
    ));

    await tx.insert(activityEvents).values({
      workspaceId: workspace.id,
      actorUserId: session.user.id,
      eventType: action === "replay" ? "automation.dispatch.replayed" : "automation.dispatch.cancelled",
      entityType: "automation_dispatch",
      entityId: String(dispatch.id),
      summary: action === "replay" ? "Dead-lettered automation dispatch replayed" : "Automation dispatch cancelled",
      metadata: { automationId: dispatch.automationId, previousStatus: dispatch.status, previousAttemptCount: dispatch.attemptCount },
    });
    return { id: dispatch.id, status: action === "replay" ? "queued" : "cancelled" };
  });

  if ("error" in result) {
    const issues: Record<string, { message: string; status: number }> = {
      not_found: { message: "Dispatch not found.", status: 404 },
      not_replayable: { message: "Only dead-lettered dispatches can be replayed.", status: 409 },
      not_cancellable: { message: "Only queued or dead-lettered dispatches can be cancelled.", status: 409 },
    };
    const issue = issues[result.error] ?? { message: "Invalid dispatch operation.", status: 400 };
    return NextResponse.json({ error: issue.message, code: result.error }, { status: issue.status });
  }
  return NextResponse.json({ dispatch: result });
}
