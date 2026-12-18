import { randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { activityEvents, user, workspaceInvitations } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { readBoundedJson } from "@/lib/read-bounded-json";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { isSameOriginRequest } from "@/lib/http-security";
import {
  createWorkspaceInvitationToken,
  hashWorkspaceInvitationToken,
  isWorkspaceInvitationRole,
  normalizeInvitationEmail,
} from "@/lib/workspace-invitations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const INVITATION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_PENDING_INVITATIONS = 25;

async function authorize() {
  const session = await getCurrentSession();
  if (!session) return { response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) } as const;
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (workspace.isPersonal) return { response: NextResponse.json({ error: "Invitations are available in team workspaces." }, { status: 409 }) } as const;
  if (workspace.role !== "owner" && workspace.role !== "admin") return { response: NextResponse.json({ error: "Only workspace owners and admins can manage invitations." }, { status: 403 }) } as const;
  return { session, workspace } as const;
}

export async function GET() {
  const auth = await authorize();
  if ("response" in auth) return auth.response;
  await getDb().execute(sql`
    UPDATE workspace_invitations
    SET status = 'expired', updated_at = now()
    WHERE workspace_id = ${auth.workspace.id}
      AND status = 'pending' AND expires_at <= now()
  `);
  const invitations = await getDb().select({
    id: workspaceInvitations.id,
    email: workspaceInvitations.email,
    role: workspaceInvitations.role,
    status: workspaceInvitations.status,
    expiresAt: workspaceInvitations.expiresAt,
    createdAt: workspaceInvitations.createdAt,
    invitedByName: user.name,
  }).from(workspaceInvitations)
    .leftJoin(user, eq(user.id, workspaceInvitations.invitedBy))
    .where(and(eq(workspaceInvitations.workspaceId, auth.workspace.id), eq(workspaceInvitations.status, "pending")))
    .orderBy(asc(workspaceInvitations.createdAt));
  return NextResponse.json({ invitations }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const auth = await authorize();
  if ("response" in auth) return auth.response;
  const parsedBody = await readBoundedJson(request, 2048);
  if (!parsedBody.ok) return NextResponse.json({ error: parsedBody.reason === "too_large" ? "Request body is too large." : "Request body must be valid JSON." }, { status: parsedBody.reason === "too_large" ? 413 : 400 });
  const body = parsedBody.value && typeof parsedBody.value === "object" && !Array.isArray(parsedBody.value)
    ? parsedBody.value as { email?: unknown; role?: unknown } : null;
  const email = normalizeInvitationEmail(body?.email);
  const role = body?.role;
  if (!email || !isWorkspaceInvitationRole(role)) return NextResponse.json({ error: "Provide a valid email address and workspace role." }, { status: 400 });
  if (role === "admin" && auth.workspace.role !== "owner") return NextResponse.json({ error: "Only the workspace owner can invite administrators." }, { status: 403 });
  if (email === auth.session.user.email.trim().toLowerCase()) return NextResponse.json({ error: "You are already a member of this workspace." }, { status: 409 });

  const token = createWorkspaceInvitationToken();
  const tokenHash = hashWorkspaceInvitationToken(token);
  const expiresAt = new Date(Date.now() + INVITATION_LIFETIME_MS);
  const inviteId = randomUUID();
  try {
    const result = await getDb().transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"workspace-invitations:" + auth.workspace.id}, 0))`);
      const membership = await tx.execute(sql`
        SELECT 1 FROM workspace_members member
        JOIN "user" account ON account.id = member.user_id
        WHERE member.workspace_id = ${auth.workspace.id}
          AND lower(account.email) = ${email}
        LIMIT 1
      `);
      if (membership.rows.length) return { error: "already_member" as const };
      await tx.execute(sql`
        UPDATE workspace_invitations SET status = 'expired', updated_at = now()
        WHERE workspace_id = ${auth.workspace.id} AND email = ${email}
          AND status = 'pending' AND expires_at <= now()
      `);
      const pending = await tx.execute(sql`
        SELECT count(*)::int AS total FROM workspace_invitations
        WHERE workspace_id = ${auth.workspace.id} AND status = 'pending' AND expires_at > now()
      `);
      if (Number(pending.rows[0]?.total ?? 0) >= MAX_PENDING_INVITATIONS) return { error: "pending_limit" as const };
      const existing = await tx.execute(sql`
        SELECT 1 FROM workspace_invitations
        WHERE workspace_id = ${auth.workspace.id} AND email = ${email} AND status = 'pending'
        LIMIT 1
      `);
      if (existing.rows.length) return { error: "pending_exists" as const };
      const [invitation] = await tx.insert(workspaceInvitations).values({
        id: inviteId, workspaceId: auth.workspace.id, email, role, tokenHash,
        status: "pending", invitedBy: auth.session.user.id, expiresAt,
      }).returning({ id: workspaceInvitations.id });
      if (!invitation) throw new Error("Invitation creation failed.");
      await tx.insert(activityEvents).values({
        workspaceId: auth.workspace.id,
        actorUserId: auth.session.user.id,
        eventType: "workspace.invitation.created",
        entityType: "workspace_invitation",
        entityId: inviteId,
        summary: "Workspace invitation created",
        metadata: { email, role, expiresAt: expiresAt.toISOString() },
      });
      return { id: invitation.id };
    });
    if ("error" in result) {
      const status = result.error === "already_member" || result.error === "pending_exists" ? 409 : 429;
      const message = result.error === "already_member" ? "That account already belongs to this workspace."
        : result.error === "pending_exists" ? "A pending invitation already exists for this email."
        : "This workspace has reached its pending invitation limit.";
      return NextResponse.json({ error: message }, { status });
    }
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "23505") {
      return NextResponse.json({ error: "A pending invitation already exists for this email." }, { status: 409 });
    }
    throw error;
  }
  return NextResponse.json({
    invitation: { id: inviteId, email, role, expiresAt: expiresAt.toISOString() },
    invitePath: `/invite/${token}`,
  }, { status: 201, headers: { "Cache-Control": "private, no-store" } });
}
