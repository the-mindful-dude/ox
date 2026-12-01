import { and, eq, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getWorld } from "workflow/runtime";
import { getDb } from "@/lib/db";
import { researchRuns } from "@/lib/db/schema";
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
    return NextResponse.json({ error: "Invalid research run ID." }, { status: 400 });
  }

  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin", "editor"].includes(workspace.role)) {
    return NextResponse.json({ error: "Your workspace role cannot cancel research runs." }, { status: 403 });
  }

  const [record] = await getDb().select({
    id: researchRuns.id,
    status: researchRuns.status,
    workflowRunId: researchRuns.workflowRunId,
  }).from(researchRuns).where(and(
    eq(researchRuns.id, runId),
    eq(researchRuns.workspaceId, workspace.id),
  )).limit(1);

  if (!record) return NextResponse.json({ error: "Research run not found." }, { status: 404 });
  if (record.status !== "queued" && record.status !== "running") {
    return NextResponse.json({ error: "Only queued or running research runs can be cancelled." }, { status: 409 });
  }

  try {
    if (record.workflowRunId) {
      const world = await getWorld();
      await world.events.create(record.workflowRunId, { eventType: "run_cancelled" });
    }
    const [updated] = await getDb().update(researchRuns).set({
      status: "cancelled",
      errorCode: null,
      finishedAt: new Date(),
    }).where(and(
      eq(researchRuns.id, runId),
      eq(researchRuns.workspaceId, workspace.id),
      inArray(researchRuns.status, ["queued", "running"]),
    )).returning({ id: researchRuns.id });

    if (!updated) {
      return NextResponse.json({ error: "The research run changed state before cancellation completed." }, { status: 409 });
    }
    return NextResponse.json({ runId, status: "cancelled" }, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch {
    return NextResponse.json({
      error: "The Workflow runtime could not confirm cancellation. The run was not marked cancelled.",
      code: "workflow_cancel_failed",
    }, { status: 503 });
  }
}
