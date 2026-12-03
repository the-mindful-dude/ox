import { and, eq, sql } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { activityEvents, workspaceMembers, workspaces } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ACTIVE_WORKSPACE_COOKIE, ensurePersonalWorkspace, getWorkspacesForUser } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const COOKIE_OPTIONS = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/",
  maxAge: 60 * 60 * 24 * 180,
};

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const [active, workspacesForUser] = await Promise.all([
    ensurePersonalWorkspace(session.user.id),
    getWorkspacesForUser(session.user.id),
  ]);

  return NextResponse.json({
    workspace: active,
    workspaces: workspacesForUser,
  }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: NextRequest) {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const payload = await request.json().catch(() => null) as
    | { action?: "create" | "switch"; name?: string; slug?: string }
    | null;
  if (!payload || !["create", "switch"].includes(payload.action ?? "")) {
    return NextResponse.json({ error: "Choose a valid workspace action." }, { status: 400 });
  }

  const db = getDb();

  if (payload.action === "switch") {
    const slug = typeof payload.slug === "string" ? payload.slug.trim() : "";
    if (!slug || slug.length > 100) {
      return NextResponse.json({ error: "Select a valid workspace." }, { status: 400 });
    }

    const [membership] = await db
      .select({ slug: workspaces.slug })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
      .where(and(eq(workspaceMembers.userId, session.user.id), eq(workspaces.slug, slug)))
      .limit(1);

    if (!membership) return NextResponse.json({ error: "Workspace not found or access denied." }, { status: 404 });

    const response = NextResponse.json({ success: true, slug: membership.slug });
    response.cookies.set(ACTIVE_WORKSPACE_COOKIE, membership.slug, COOKIE_OPTIONS);
    return response;
  }

  const name = typeof payload.name === "string" ? payload.name.trim().replace(/\s+/g, " ") : "";
  if (name.length < 2 || name.length > 64) {
    return NextResponse.json({ error: "Workspace name must be between 2 and 64 characters." }, { status: 400 });
  }

  const [count] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(workspaceMembers)
    .where(eq(workspaceMembers.userId, session.user.id));
  if (Number(count?.count ?? 0) >= 20) {
    return NextResponse.json({ error: "This account has reached the 20-workspace limit." }, { status: 409 });
  }

  const baseSlug = name.toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48) || "workspace";
  const slug = baseSlug + "-" + crypto.randomUUID().slice(0, 8);

  const created = await db.transaction(async (tx) => {
    const [workspace] = await tx.insert(workspaces).values({
      name,
      slug,
      ownerUserId: session.user.id,
      isPersonal: false,
    }).returning({
      id: workspaces.id,
      name: workspaces.name,
      slug: workspaces.slug,
      timezone: workspaces.timezone,
    });
    if (!workspace) throw new Error("Workspace creation did not return a record.");

    await tx.insert(workspaceMembers).values({
      workspaceId: workspace.id,
      userId: session.user.id,
      role: "owner",
    });

    await tx.insert(activityEvents).values({
      workspaceId: workspace.id,
      actorUserId: session.user.id,
      eventType: "workspace.created",
      entityType: "workspace",
      entityId: String(workspace.id),
      summary: "Workspace created",
      metadata: { name: workspace.name },
    });

    return { ...workspace, role: "owner" as const, isPersonal: false };
  });

  const response = NextResponse.json({ workspace: created }, { status: 201 });
  response.cookies.set(ACTIVE_WORKSPACE_COOKIE, created.slug, COOKIE_OPTIONS);
  return response;
}
