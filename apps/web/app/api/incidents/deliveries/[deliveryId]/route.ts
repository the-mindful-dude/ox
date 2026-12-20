import { and, eq, inArray, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { activityEvents, workspaceNotificationDeliveries } from "@/lib/db/schema";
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
  if (action !== "replay" && action !== "retry_now" && action !== "cancel") return NextResponse.json({ error: "Action must be replay, retry_now or cancel." }, { status: 400 });
  const outcome = await getDb().transaction(async (tx) => {
    if (action !== "cancel") {
      const eligibility = await tx.execute(sql`
        SELECT destination.enabled, delivery.status
        FROM workspace_notification_deliveries delivery
        JOIN workspace_notification_destinations destination
          ON destination.workspace_id=delivery.workspace_id
         AND destination.id=delivery.destination_id
        WHERE delivery.id=${id} AND delivery.workspace_id=${workspace.id}
        FOR UPDATE OF delivery, destination
      `);
      const row = eligibility.rows[0] as { enabled: boolean; status: string } | undefined;
      if (!row) return { kind: "not_found" as const };
      if (!row.enabled) return { kind: "destination_disabled" as const };
      if (action === "replay" && row.status !== "dead_lettered") return { kind: "ineligible" as const };
      if (action === "retry_now" && row.status !== "retrying") return { kind: "ineligible" as const };
    }

    const allowed: Array<"dead_lettered" | "queued" | "retrying"> = action === "replay"
      ? ["dead_lettered"] : action === "retry_now" ? ["retrying"] : ["queued", "retrying"];
    const update = action === "replay" ? {
      status: "queued" as const, attemptCount: 0, availableAt: new Date(), claimedAt: null, claimToken: null,
      lastStatusCode: null, lastErrorCode: null, responseExcerpt: null, updatedAt: new Date(),
    } : action === "retry_now" ? {
      status: "queued" as const, availableAt: new Date(), claimedAt: null, claimToken: null, updatedAt: new Date(),
    } : { status: "cancelled" as const, claimToken: null, claimedAt: null, updatedAt: new Date() };
    const updated = await tx.update(workspaceNotificationDeliveries).set(update)
      .where(and(eq(workspaceNotificationDeliveries.id, id), eq(workspaceNotificationDeliveries.workspaceId, workspace.id), inArray(workspaceNotificationDeliveries.status, allowed)))
      .returning({ id: workspaceNotificationDeliveries.id, destinationId: workspaceNotificationDeliveries.destinationId });
    if (!updated.length) return { kind: "ineligible" as const };

    await tx.insert(activityEvents).values({
      workspaceId: workspace.id, actorUserId: session.user.id,
      eventType: action === "replay" ? "monitor.notification_delivery.replayed"
        : action === "retry_now" ? "monitor.notification_delivery.retry_requested" : "monitor.notification_delivery.cancelled",
      entityType: "notification_delivery", entityId: String(id),
      summary: action === "replay" ? "Incident notification delivery replayed"
        : action === "retry_now" ? "Incident notification retry requested" : "Incident notification delivery cancelled",
      metadata: { destinationId: updated[0]!.destinationId },
    });
    return { kind: "updated" as const };
  });

  if (outcome.kind === "not_found") return NextResponse.json({ error: "Delivery not found." }, { status: 404 });
  if (outcome.kind === "destination_disabled") return NextResponse.json({ error: "Enable the destination before retrying or replaying this delivery." }, { status: 409 });
  if (outcome.kind === "ineligible") return NextResponse.json({ error: "Delivery not found or no longer eligible for this action." }, { status: 409 });
  return NextResponse.json({ updated: true, action });
}
