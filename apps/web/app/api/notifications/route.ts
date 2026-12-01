import { and, count, desc, eq, isNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { activityEvents, workspaceNotifications } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { isSameOriginRequest } from "@/lib/http-security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const db = getDb();
  const [unread] = await db.select({ total: count() }).from(workspaceNotifications).where(and(
    eq(workspaceNotifications.workspaceId, workspace.id),
    eq(workspaceNotifications.userId, session.user.id),
    isNull(workspaceNotifications.readAt),
  ));
  const notifications = await db.select({
    id: workspaceNotifications.id,
    activityEventId: activityEvents.id,
    eventType: activityEvents.eventType,
    summary: activityEvents.summary,
    entityType: activityEvents.entityType,
    entityId: activityEvents.entityId,
    createdAt: workspaceNotifications.createdAt,
    readAt: workspaceNotifications.readAt,
  }).from(workspaceNotifications)
    .innerJoin(activityEvents, and(
      eq(activityEvents.id, workspaceNotifications.activityEventId),
      eq(activityEvents.workspaceId, workspaceNotifications.workspaceId),
    ))
    .where(and(
      eq(workspaceNotifications.workspaceId, workspace.id),
      eq(workspaceNotifications.userId, session.user.id),
    ))
    .orderBy(desc(workspaceNotifications.id))
    .limit(30);
  return NextResponse.json({ notifications, unreadCount: unread?.total ?? 0 }, {
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let payload: unknown;
  try { payload = await request.json(); } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  if (!payload || typeof payload !== "object") return NextResponse.json({ error: "A notification update is required." }, { status: 400 });
  const input = payload as { notificationId?: unknown; markAllRead?: unknown };
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const now = new Date();
  if (input.markAllRead === true) {
    const updated = await getDb().update(workspaceNotifications).set({ readAt: now }).where(and(
      eq(workspaceNotifications.workspaceId, workspace.id),
      eq(workspaceNotifications.userId, session.user.id),
      isNull(workspaceNotifications.readAt),
    )).returning({ id: workspaceNotifications.id });
    return NextResponse.json({ updated: updated.length });
  }
  const notificationId = Number(input.notificationId);
  if (!Number.isSafeInteger(notificationId) || notificationId <= 0) {
    return NextResponse.json({ error: "A valid notification ID is required." }, { status: 400 });
  }
  const [updated] = await getDb().update(workspaceNotifications).set({ readAt: now }).where(and(
    eq(workspaceNotifications.id, notificationId),
    eq(workspaceNotifications.workspaceId, workspace.id),
    eq(workspaceNotifications.userId, session.user.id),
    isNull(workspaceNotifications.readAt),
  )).returning({ id: workspaceNotifications.id });
  return NextResponse.json({ updated: Boolean(updated) });
}
