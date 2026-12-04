import { and, eq, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { activityEvents, workspaceNotificationDeliveries, workspaceNotificationDestinations } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { isSameOriginRequest } from "@/lib/http-security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ deliveryId: string }> };

export async function PATCH(request: Request, context: Context) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin"].includes(workspace.role)) return NextResponse.json({ error: "Only workspace owners and admins can manage delivery attempts." }, { status: 403 });
  const { deliveryId } = await context.params;
  const id = Number(deliveryId);
  if (!Number.isSafeInteger(id) || id < 1) return NextResponse.json({ error: "Invalid delivery ID." }, { status: 400 });
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 }); }
  const action = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).action : null;
  if (action !== "replay" && action !== "cancel") return NextResponse.json({ error: "Action must be replay or cancel." }, { status: 400 });
  if (action === "replay") {
    const [delivery] = await getDb().select({ destinationId: workspaceNotificationDeliveries.destinationId })
      .from(workspaceNotificationDeliveries).where(and(eq(workspaceNotificationDeliveries.id, id), eq(workspaceNotificationDeliveries.workspaceId, workspace.id))).limit(1);
    if (!delivery) return NextResponse.json({ error: "Delivery not found." }, { status: 404 });
    const [destination] = await getDb().select({ enabled: workspaceNotificationDestinations.enabled })
      .from(workspaceNotificationDestinations).where(and(eq(workspaceNotificationDestinations.id, delivery.destinationId), eq(workspaceNotificationDestinations.workspaceId, workspace.id))).limit(1);
    if (!destination?.enabled) return NextResponse.json({ error: "Enable the destination before replaying this delivery." }, { status: 409 });
  }
  const allowed: Array<"dead_lettered" | "queued" | "retrying"> = action === "replay" ? ["dead_lettered"] : ["queued", "retrying"];
  const result = await getDb().update(workspaceNotificationDeliveries).set(action === "replay" ? {
    status: "queued", attemptCount: 0, availableAt: new Date(), claimedAt: null, claimToken: null,
    lastStatusCode: null, lastErrorCode: null, responseExcerpt: null, updatedAt: new Date(),
  } : { status: "cancelled", claimToken: null, updatedAt: new Date() })
    .where(and(eq(workspaceNotificationDeliveries.id, id), eq(workspaceNotificationDeliveries.workspaceId, workspace.id), inArray(workspaceNotificationDeliveries.status, allowed)))
    .returning({ id: workspaceNotificationDeliveries.id, destinationId: workspaceNotificationDeliveries.destinationId });
  if (!result.length) return NextResponse.json({ error: "Delivery not found or no longer eligible for this action." }, { status: 409 });
  await getDb().insert(activityEvents).values({
    workspaceId: workspace.id, actorUserId: session.user.id,
    eventType: action === "replay" ? "monitor.notification_delivery.replayed" : "monitor.notification_delivery.cancelled",
    entityType: "notification_delivery", entityId: String(id),
    summary: action === "replay" ? "Incident notification delivery replayed" : "Incident notification delivery cancelled",
    metadata: { destinationId: result[0]!.destinationId },
  });
  return NextResponse.json({ updated: true, action });
}
