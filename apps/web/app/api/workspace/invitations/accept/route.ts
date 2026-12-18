import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { activityEvents, workspaceInvitations, workspaceMembers } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { readBoundedJson } from "@/lib/read-bounded-json";
import { isSameOriginRequest } from "@/lib/http-security";
import { hashWorkspaceInvitationToken, isWorkspaceInvitationToken, normalizeInvitationEmail } from "@/lib/workspace-invitations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const COOKIE_OPTIONS = {
  httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production",
  path: "/", maxAge: 60 * 60 * 24 * 180,
};

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsedBody = await readBoundedJson(request, 512);
  if (!parsedBody.ok) return NextResponse.json({ error: parsedBody.reason === "too_large" ? "Invitation request is too large." : "Request body must be valid JSON." }, { status: parsedBody.reason === "too_large" ? 413 : 400 });
  const body = parsedBody.value && typeof parsedBody.value === "object" && !Array.isArray(parsedBody.value)
    ? parsedBody.value as { token?: unknown } : null;
  if (!isWorkspaceInvitationToken(body?.token)) return NextResponse.json({ error: "Invitation link is invalid or expired." }, { status: 400 });
  if (!session.user.emailVerified) return NextResponse.json({ error: "Verify the email address on your GitHub account before accepting a workspace invitation." }, { status: 403 });
  const accountEmail = normalizeInvitationEmail(session.user.email);
  if (!accountEmail) return NextResponse.json({ error: "Your GitHub account does not have a usable email address." }, { status: 403 });
  const tokenHash = hashWorkspaceInvitationToken(body.token);
  const result = await getDb().transaction(async (tx) => {
    const selected = await tx.execute(sql`
      SELECT invitation.id, invitation.workspace_id, invitation.email, invitation.role,
        invitation.status, invitation.expires_at, invitation.expires_at > now() AS is_unexpired, invitation.accepted_by,
        workspace.slug, workspace.name
      FROM workspace_invitations invitation
      JOIN workspaces workspace ON workspace.id = invitation.workspace_id
      WHERE invitation.token_hash = ${tokenHash}
      FOR UPDATE OF invitation
    `);
    const invite = selected.rows[0] as {
      id: string; workspace_id: number; email: string; role: "admin" | "editor" | "reviewer" | "member";
      status: "pending" | "accepted" | "revoked" | "expired"; expires_at: Date | string; is_unexpired: boolean;
      accepted_by: string | null; slug: string; name: string;
    } | undefined;
    if (!invite) return { error: "not_found" as const };
    if (invite.status === "accepted" && invite.accepted_by === session.user.id) {
      return { accepted: true, slug: invite.slug, workspaceName: invite.name, alreadyAccepted: true };
    }
    if (invite.status !== "pending") return { error: invite.status as "accepted" | "revoked" | "expired" };
    if (!invite.is_unexpired) {
      await tx.update(workspaceInvitations).set({ status: "expired", updatedAt: new Date() })
        .where(eq(workspaceInvitations.id, invite.id));
      return { error: "expired" as const };
    }
    if (invite.email !== accountEmail) return { error: "email_mismatch" as const };
    await tx.insert(workspaceMembers).values({
      workspaceId: Number(invite.workspace_id), userId: session.user.id, role: invite.role,
    }).onConflictDoNothing();
    await tx.update(workspaceInvitations).set({
      status: "accepted", acceptedBy: session.user.id, acceptedAt: new Date(), updatedAt: new Date(),
    }).where(and(eq(workspaceInvitations.id, invite.id), eq(workspaceInvitations.status, "pending")));
    await tx.insert(activityEvents).values({
      workspaceId: Number(invite.workspace_id), actorUserId: session.user.id,
      eventType: "workspace.member.joined", entityType: "workspace_member", entityId: session.user.id,
      summary: "Workspace invitation accepted", metadata: { role: invite.role, invitationId: invite.id },
    });
    return { accepted: true, slug: invite.slug, workspaceName: invite.name, alreadyAccepted: false };
  });
  if ("error" in result) {
    const status = result.error === "email_mismatch" ? 403 : result.error === "not_found" ? 404 : 410;
    const message = result.error === "email_mismatch"
      ? "This invitation was sent to a different GitHub account email."
      : "This invitation is no longer available. Ask a workspace administrator for a new link.";
    return NextResponse.json({ error: message }, { status });
  }
  const response = NextResponse.json(result);
  response.cookies.set("ox-workspace", result.slug, COOKIE_OPTIONS);
  return response;
}
