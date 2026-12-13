import { eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { activityEvents, workspaces } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { isSameOriginRequest } from "@/lib/http-security";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin"].includes(workspace.role)) {
    return NextResponse.json({ error: "Only workspace owners and admins can change background execution." }, { status: 403 });
  }

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  if (!isRecord(body) || typeof body.enabled !== "boolean") {
    return NextResponse.json({ error: "An enabled boolean is required." }, { status: 400 });
  }
  const enabled = body.enabled;
  const suppliedReason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (suppliedReason.length > 300) return NextResponse.json({ error: "The execution-control reason must be at most 300 characters." }, { status: 400 });
  const reason = enabled ? null : suppliedReason || "Paused by a workspace administrator";
  const changedAt = new Date();

  const result = await getDb().transaction(async (tx) => {
    // Workers take this lock before committing dispatch or workflow-step claims.
    await tx.execute(sql`select pg_advisory_xact_lock(${workspace.id}::bigint)`);
    const [current] = await tx.select({
      enabled: workspaces.automationExecutionEnabled,
      reason: workspaces.automationExecutionReason,
      updatedAt: workspaces.automationExecutionUpdatedAt,
    }).from(workspaces).where(eq(workspaces.id, workspace.id)).for("update").limit(1);
    if (!current) return { missing: true as const };
    if (current.enabled === enabled && current.reason === reason) {
      return { workspaceControl: { enabled: current.enabled, reason: current.reason, updatedAt: current.updatedAt }, changed: false };
    }
    const [updated] = await tx.update(workspaces).set({
      automationExecutionEnabled: enabled,
      automationExecutionReason: reason,
      automationExecutionUpdatedAt: changedAt,
      automationExecutionUpdatedBy: session.user.id,
      updatedAt: changedAt,
    }).where(eq(workspaces.id, workspace.id)).returning({
      enabled: workspaces.automationExecutionEnabled,
      reason: workspaces.automationExecutionReason,
      updatedAt: workspaces.automationExecutionUpdatedAt,
    });
    if (!updated) return { missing: true as const };
    await tx.insert(activityEvents).values({
      workspaceId: workspace.id, actorUserId: session.user.id,
      eventType: enabled ? "automation.execution.resumed" : "automation.execution.paused",
      entityType: "workspace", entityId: String(workspace.id),
      summary: enabled ? "Workspace automation execution resumed" : "Workspace automation execution paused",
      metadata: { previousEnabled: current.enabled, enabled, reason },
    });
    return { workspaceControl: updated, changed: true };
  });
  if ("missing" in result) return NextResponse.json({ error: "Workspace not found." }, { status: 404 });
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}
