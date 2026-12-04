import { randomUUID } from "node:crypto";
import { and, eq, gt, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { activityEvents, workspaceNotificationDeliveries, workspaceNotificationDestinations } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { isSameOriginRequest } from "@/lib/http-security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ destinationId: string }> };

export async function POST(request: Request, context: Context) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin"].includes(workspace.role)) return NextResponse.json({ error: "Only workspace owners and admins can test notification destinations." }, { status: 403 });
  const { destinationId } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(destinationId)) return NextResponse.json({ error: "Invalid destination ID." }, { status: 400 });
  const [destination] = await getDb().select({ id: workspaceNotificationDestinations.id, enabled: workspaceNotificationDestinations.enabled })
    .from(workspaceNotificationDestinations).where(and(
      eq(workspaceNotificationDestinations.id, destinationId),
      eq(workspaceNotificationDestinations.workspaceId, workspace.id),
    )).limit(1);
  if (!destination || !destination.enabled) return NextResponse.json({ error: "Enabled destination not found." }, { status: 404 });
  const queued = await getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${workspace.id + ":" + destinationId + ":test"}, 0))`);
    const recentTests = await tx.select({ count: sql<number>`count(*)::int` }).from(workspaceNotificationDeliveries)
      .where(and(eq(workspaceNotificationDeliveries.workspaceId, workspace.id), eq(workspaceNotificationDeliveries.destinationId, destinationId), eq(workspaceNotificationDeliveries.eventType, "monitor.incident.test"), gt(workspaceNotificationDeliveries.createdAt, new Date(Date.now() - 60_000))));
    if (Number(recentTests[0]?.count ?? 0) >= 3) return null;
    const [delivery] = await tx.insert(workspaceNotificationDeliveries).values({
      workspaceId: workspace.id, destinationId, eventType: "monitor.incident.test",
      idempotencyKey: "test:" + randomUUID(),
      payload: { title: "OX test notification", severity: "info", message: "This is a test delivery from your OX workspace." },
    }).returning({ id: workspaceNotificationDeliveries.id });
    await tx.insert(activityEvents).values({
      workspaceId: workspace.id, actorUserId: session.user.id,
      eventType: "monitor.notification_destination.test_queued",
      entityType: "notification_destination", entityId: destinationId,
      summary: "Test notification queued", metadata: { deliveryId: delivery?.id },
    });
    return delivery;
  });
  if (!queued) return NextResponse.json({ error: "A destination can receive at most three test deliveries per minute." }, { status: 429 });
  return NextResponse.json({ queued: true, deliveryId: queued.id }, { status: 202 });
}
