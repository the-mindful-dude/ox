import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { activityEvents, workspaceInvitations } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { isSameOriginRequest } from "@/lib/http-security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ invitationId: string }> };

export async function DELETE(request: Request, context: Context) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (workspace.isPersonal) return NextResponse.json({ error: "Team workspace required." }, { status: 409 });
  if (workspace.role !== "owner" && workspace.role !== "admin") return NextResponse.json({ error: "Insufficient workspace role." }, { status: 403 });
  const { invitationId } = await context.params;
  const [updated] = await getDb().update(workspaceInvitations).set({
    status: "revoked", revokedAt: new Date(), updatedAt: new Date(),
  }).where(and(
    eq(workspaceInvitations.id, invitationId),
    eq(workspaceInvitations.workspaceId, workspace.id),
    eq(workspaceInvitations.status, "pending"),
  )).returning({ id: workspaceInvitations.id, email: workspaceInvitations.email });
  if (!updated) return NextResponse.json({ error: "Pending invitation not found." }, { status: 404 });
  await getDb().insert(activityEvents).values({
    workspaceId: workspace.id, actorUserId: session.user.id,
    eventType: "workspace.invitation.revoked", entityType: "workspace_invitation", entityId: updated.id,
    summary: "Workspace invitation revoked", metadata: { email: updated.email },
  });
  return NextResponse.json({ revoked: true });
}
