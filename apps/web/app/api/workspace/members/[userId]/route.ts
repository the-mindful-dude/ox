import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { activityEvents, workspaceMembers } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { readBoundedJson } from "@/lib/read-bounded-json";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { isSameOriginRequest } from "@/lib/http-security";
import { canManageWorkspaceMember, isWorkspaceInvitationRole, type WorkspaceMemberRole } from "@/lib/workspace-invitations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ userId: string }> };

export async function PATCH(request: Request, context: Context) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (workspace.isPersonal) return NextResponse.json({ error: "Team workspace required." }, { status: 409 });
  const { userId } = await context.params;
  if (!userId || userId.length > 128) return NextResponse.json({ error: "Invalid member identifier." }, { status: 400 });
  const parsedBody = await readBoundedJson(request, 512);
  if (!parsedBody.ok) return NextResponse.json({ error: parsedBody.reason === "too_large" ? "Member request is too large." : "Request body must be valid JSON." }, { status: parsedBody.reason === "too_large" ? 413 : 400 });
  const body = parsedBody.value && typeof parsedBody.value === "object" && !Array.isArray(parsedBody.value)
    ? parsedBody.value as { action?: unknown; role?: unknown } : null;
  const action = body?.action;
  if (action !== "remove" && action !== "change_role") return NextResponse.json({ error: "Choose a valid member action." }, { status: 400 });
  if (action === "change_role" && !isWorkspaceInvitationRole(body?.role)) return NextResponse.json({ error: "Choose a valid member role." }, { status: 400 });
  if (action === "remove" && workspace.role !== "owner" && workspace.role !== "admin") {
    return NextResponse.json({ error: "Only workspace owners and admins can remove other members." }, { status: 403 });
  }
  const result = await getDb().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${workspace.id + ":" + userId}, 0))`);
    const [target] = await tx.select({ role: workspaceMembers.role })
      .from(workspaceMembers).where(and(eq(workspaceMembers.workspaceId, workspace.id), eq(workspaceMembers.userId, userId))).limit(1);
    if (!target) return { error: "not_found" as const };
    const targetRole = target.role as WorkspaceMemberRole;
    if (action === "change_role") {
      if (userId === session.user.id || !canManageWorkspaceMember({
        actorRole: workspace.role as WorkspaceMemberRole, targetRole, action: "change_role", nextRole: body!.role as "admin" | "editor" | "reviewer" | "member",
      })) return { error: "forbidden" as const };
      const nextRole = body!.role as "admin" | "editor" | "reviewer" | "member";
      await tx.update(workspaceMembers).set({ role: nextRole })
        .where(and(eq(workspaceMembers.workspaceId, workspace.id), eq(workspaceMembers.userId, userId)));
      await tx.insert(activityEvents).values({
        workspaceId: workspace.id, actorUserId: session.user.id,
        eventType: "workspace.member.role_changed", entityType: "workspace_member", entityId: userId,
        summary: "Workspace member role changed", metadata: { from: targetRole, to: nextRole },
      });
      return { updated: true, role: nextRole };
    }
    if (userId === workspace.ownerUserId || !canManageWorkspaceMember({
      actorRole: workspace.role as WorkspaceMemberRole, targetRole, action: "remove",
    })) return { error: "forbidden" as const };
    await tx.delete(workspaceMembers).where(and(
      eq(workspaceMembers.workspaceId, workspace.id), eq(workspaceMembers.userId, userId),
    ));
    await tx.insert(activityEvents).values({
      workspaceId: workspace.id, actorUserId: session.user.id,
      eventType: "workspace.member.removed", entityType: "workspace_member", entityId: userId,
      summary: "Workspace member removed", metadata: { removedUserId: userId, previousRole: targetRole },
    });
    return { removed: true };
  });
  if ("error" in result) {
    if (result.error === "not_found") return NextResponse.json({ error: "Workspace member not found." }, { status: 404 });
    return NextResponse.json({ error: "This member cannot be changed with your current workspace role." }, { status: 403 });
  }
  return NextResponse.json(result);
}
