import { randomUUID } from "node:crypto";

import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { queueIncidentDestinationTest } from "@/lib/agent/incident-notification-destination-persistence";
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
  const queued = await getDb().transaction((tx) => queueIncidentDestinationTest(tx, {
    workspaceId: workspace.id, actorUserId: session.user.id, destinationId,
    idempotencyKey: "test:" + randomUUID(),
  }));
  if (queued.kind === "not_found") return NextResponse.json({ error: "Enabled destination not found." }, { status: 404 });
  if (queued.kind === "rate_limited") return NextResponse.json({ error: "A destination can receive at most three test deliveries per minute." }, { status: 429 });
  return NextResponse.json({ queued: true, deliveryId: queued.id }, { status: 202 });
}
