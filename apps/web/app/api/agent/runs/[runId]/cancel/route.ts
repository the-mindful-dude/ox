import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import {
  workspaceAgentOutbox,
  workspaceAgentRunEvents,
  workspaceAgentRuns,
  workspaceAgentToolApprovals,
} from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { isSameOriginRequest } from "@/lib/http-security";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ runId: string }> }) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  }
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { runId: rawId } = await context.params;
  const runId = Number(rawId);
  if (!Number.isSafeInteger(runId) || runId <= 0) {
    return NextResponse.json({ error: "Invalid agent run ID." }, { status: 400 });
  }

  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin", "editor"].includes(workspace.role)) {
    return NextResponse.json({ error: "Your workspace role cannot cancel agent runs." }, { status: 403 });
  }

  const result = await getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${runId}::bigint)`);
    const [run] = await tx.select({
      status: workspaceAgentRuns.status,
      cancelRequestedAt: workspaceAgentRuns.cancelRequestedAt,
    }).from(workspaceAgentRuns).where(and(
      eq(workspaceAgentRuns.id, runId),
      eq(workspaceAgentRuns.workspaceId, workspace.id),
    )).limit(1);

    if (!run) return { error: "not_found" as const };
    if (!["queued", "running", "waiting_for_approval"].includes(run.status)) return { error: "not_active" as const };
    if (run.cancelRequestedAt) return { status: "cancellation_requested" as const };

    const [lastEvent] = await tx.select({
      sequence: workspaceAgentRunEvents.sequence,
    }).from(workspaceAgentRunEvents).where(and(
      eq(workspaceAgentRunEvents.runId, runId),
      eq(workspaceAgentRunEvents.workspaceId, workspace.id),
    )).orderBy(desc(workspaceAgentRunEvents.sequence)).limit(1);
    const sequence = (lastEvent?.sequence ?? 0) + 1;
    const now = new Date();

    if (run.status !== "running") {
      const [updated] = await tx.update(workspaceAgentRuns).set({
        status: "cancelled",
        cancelRequestedAt: now,
        finishedAt: now,
        updatedAt: now,
      }).where(and(
        eq(workspaceAgentRuns.id, runId),
        eq(workspaceAgentRuns.workspaceId, workspace.id),
        inArray(workspaceAgentRuns.status, ["queued", "waiting_for_approval"]),
        isNull(workspaceAgentRuns.cancelRequestedAt),
      )).returning({ id: workspaceAgentRuns.id });
      if (!updated) return { error: "changed" as const };

      await tx.update(workspaceAgentToolApprovals).set({
        status: "expired",
        decidedAt: now,
      }).where(and(
        eq(workspaceAgentToolApprovals.workspaceId, workspace.id),
        eq(workspaceAgentToolApprovals.runId, runId),
        eq(workspaceAgentToolApprovals.status, "pending"),
      ));
      await tx.update(workspaceAgentOutbox).set({
        completedAt: now,
        lastError: "cancelled_before_execution",
      }).where(and(
        eq(workspaceAgentOutbox.runId, runId),
        eq(workspaceAgentOutbox.workspaceId, workspace.id),
        isNull(workspaceAgentOutbox.completedAt),
      ));
      await tx.insert(workspaceAgentRunEvents).values({
        workspaceId: workspace.id,
        runId,
        sequence,
        eventType: "run.cancelled",
        payload: { requestedBy: session.user.id },
      });
      return { status: "cancelled" as const };
    }

    const [updated] = await tx.update(workspaceAgentRuns).set({
      cancelRequestedAt: now,
      updatedAt: now,
    }).where(and(
      eq(workspaceAgentRuns.id, runId),
      eq(workspaceAgentRuns.workspaceId, workspace.id),
      eq(workspaceAgentRuns.status, "running"),
      isNull(workspaceAgentRuns.cancelRequestedAt),
    )).returning({ id: workspaceAgentRuns.id });
    if (!updated) return { error: "changed" as const };

    await tx.insert(workspaceAgentRunEvents).values({
      workspaceId: workspace.id,
      runId,
      sequence,
      eventType: "run.cancel_requested",
      payload: { requestedBy: session.user.id },
    });
    return { status: "cancellation_requested" as const };
  });

  if ("error" in result) {
    if (result.error === "not_found") return NextResponse.json({ error: "Agent run not found." }, { status: 404 });
    if (result.error === "not_active") return NextResponse.json({ error: "Only queued, running or approval-waiting agent runs can be cancelled." }, { status: 409 });
    return NextResponse.json({ error: "The agent run changed state before cancellation completed." }, { status: 409 });
  }

  return NextResponse.json({ runId, status: result.status }, {
    status: result.status === "cancellation_requested" ? 202 : 200,
    headers: { "Cache-Control": "private, no-store" },
  });
}
