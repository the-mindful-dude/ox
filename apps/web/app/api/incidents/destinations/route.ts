import { randomBytes, randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { activityEvents, workspaceNotificationDeliveries, workspaceNotificationDestinations } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { isSameOriginRequest } from "@/lib/http-security";
import { CREDENTIAL_KEY_VERSION, encryptCredential } from "@/lib/integrations/credential-vault";
import { validateHttpMonitorUrl } from "@/lib/agent/http-monitor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const EVENT_TYPES = ["monitor.incident.opened","monitor.incident.acknowledgement_overdue","monitor.incident.escalated","monitor.incident.resolved"] as const;
type Provider = "webhook" | "slack" | "discord" | "custom_http";
type DestinationConfig = { url: string; signingSecret?: string; bearerToken?: string };
async function authorize() {
  const session = await getCurrentSession();
  if (!session) return { response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) } as const;
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner","admin"].includes(workspace.role)) return { response: NextResponse.json({ error: "Only workspace owners and admins can manage outbound notification destinations." }, { status: 403 }) } as const;
  return { session, workspace } as const;
}
async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = []; let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 8 * 1024) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch { return null; }
}
function providerHostAllowed(provider: Provider, hostname: string) {
  if (provider === "slack") return hostname === "hooks.slack.com";
  if (provider === "discord") return hostname === "discord.com" || hostname === "discordapp.com";
  return true;
}

export async function GET() {
  const auth = await authorize(); if ("response" in auth) return auth.response;
  const db = getDb();
  const destinations = await db.select({
    id: workspaceNotificationDestinations.id, name: workspaceNotificationDestinations.name,
    provider: workspaceNotificationDestinations.provider, endpointUrl: workspaceNotificationDestinations.endpointUrl,
    eventTypes: workspaceNotificationDestinations.eventTypes, enabled: workspaceNotificationDestinations.enabled,
    lastDeliveryAt: workspaceNotificationDestinations.lastDeliveryAt, lastDeliveryStatus: workspaceNotificationDestinations.lastDeliveryStatus,
    createdAt: workspaceNotificationDestinations.createdAt,
  }).from(workspaceNotificationDestinations)
    .where(eq(workspaceNotificationDestinations.workspaceId, auth.workspace.id))
    .orderBy(desc(workspaceNotificationDestinations.createdAt));
  const deliveries = await db.select({
    id: workspaceNotificationDeliveries.id, destinationId: workspaceNotificationDeliveries.destinationId,
    eventType: workspaceNotificationDeliveries.eventType, status: workspaceNotificationDeliveries.status,
    attemptCount: workspaceNotificationDeliveries.attemptCount, lastErrorCode: workspaceNotificationDeliveries.lastErrorCode,
    lastStatusCode: workspaceNotificationDeliveries.lastStatusCode, createdAt: workspaceNotificationDeliveries.createdAt,
  }).from(workspaceNotificationDeliveries).where(eq(workspaceNotificationDeliveries.workspaceId, auth.workspace.id))
    .orderBy(desc(workspaceNotificationDeliveries.createdAt)).limit(30);
  return NextResponse.json({ destinations, deliveries }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const auth = await authorize(); if ("response" in auth) return auth.response;
  const body = await readBody(request);
  if (!body) return NextResponse.json({ error: "Request body must be a JSON object under 8 KB." }, { status: 400 });
  const name = typeof body.name === "string" ? body.name.trim().slice(0,80) : "";
  const provider = body.provider as Provider;
  const urlInput = typeof body.url === "string" ? body.url.trim() : "";
  const eventTypes = Array.isArray(body.eventTypes) ? body.eventTypes : [...EVENT_TYPES];
  if (name.length < 2 || !["webhook","slack","discord","custom_http"].includes(provider) || eventTypes.length < 1 || eventTypes.length > EVENT_TYPES.length || eventTypes.some((event) => !EVENT_TYPES.includes(event as typeof EVENT_TYPES[number]))) {
    return NextResponse.json({ error: "Provide a valid name, provider and at least one supported incident event." }, { status: 400 });
  }
  const url = validateHttpMonitorUrl(urlInput);
  if (!url || !providerHostAllowed(provider, url.hostname)) return NextResponse.json({ error: "Destination must be a public HTTPS URL. Slack and Discord destinations must use their official webhook hosts." }, { status: 400 });
  const bearerToken = typeof body.bearerToken === "string" ? body.bearerToken : "";
  if (bearerToken.length > 512) return NextResponse.json({ error: "Credential is too long." }, { status: 400 });
  const signingSecret = provider === "webhook" ? randomBytes(32).toString("base64url") : undefined;
  const config: DestinationConfig = { url: url.toString(), ...(signingSecret ? { signingSecret } : {}), ...(bearerToken ? { bearerToken } : {}) };
  const id = randomUUID();
  const encrypted = encryptCredential(config, `incident-notification:${auth.workspace.id}:${id}`);
  const db = getDb();
  await db.insert(workspaceNotificationDestinations).values({
    id, workspaceId: auth.workspace.id, name, provider, endpointUrl: url.origin,
    encryptedSecret: encrypted, keyVersion: CREDENTIAL_KEY_VERSION,
    eventTypes: eventTypes as string[], createdBy: auth.session.user.id,
  });
  await db.insert(activityEvents).values({ workspaceId: auth.workspace.id, actorUserId: auth.session.user.id, eventType: "monitor.notification_destination.created", entityType: "notification_destination", entityId: id, summary: "Incident notification destination created", metadata: { provider, name, hostname: url.hostname } });
  return NextResponse.json({ destination: { id, name, provider, endpointUrl: url.origin, eventTypes, enabled: true }, ...(signingSecret ? { signingSecret } : {}), ...(provider === "webhook" ? { signature: "X-OX-Signature: sha256=<hex HMAC-SHA256 of timestamp + '.' + raw JSON body>", timestampHeader: "X-OX-Timestamp" } : {}) }, { status: 201, headers: { "Cache-Control": "no-store" } });
}

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const auth = await authorize(); if ("response" in auth) return auth.response;
  const body = await readBody(request);
  if (!body || typeof body.id !== "string") return NextResponse.json({ error: "A destination ID is required." }, { status: 400 });
  const set: Record<string, unknown> = { updatedAt: new Date() };
  if (typeof body.enabled === "boolean") set.enabled = body.enabled;
  if (typeof body.name === "string" && body.name.trim().length >= 2 && body.name.trim().length <= 80) set.name = body.name.trim();
  if (Array.isArray(body.eventTypes) && body.eventTypes.length > 0 && body.eventTypes.length <= EVENT_TYPES.length && body.eventTypes.every((event) => EVENT_TYPES.includes(event as typeof EVENT_TYPES[number]))) set.eventTypes = body.eventTypes;
  const result = await getDb().update(workspaceNotificationDestinations).set(set)
    .where(and(eq(workspaceNotificationDestinations.id, body.id), eq(workspaceNotificationDestinations.workspaceId, auth.workspace.id)))
    .returning({ id: workspaceNotificationDestinations.id });
  if (!result.length) return NextResponse.json({ error: "Destination not found." }, { status: 404 });
  return NextResponse.json({ updated: true });
}

export async function DELETE(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const auth = await authorize(); if ("response" in auth) return auth.response;
  const body = await readBody(request);
  if (!body || typeof body.id !== "string") return NextResponse.json({ error: "A destination ID is required." }, { status: 400 });
  const result = await getDb().update(workspaceNotificationDestinations).set({ enabled: false, updatedAt: new Date() })
    .where(and(eq(workspaceNotificationDestinations.id, body.id), eq(workspaceNotificationDestinations.workspaceId, auth.workspace.id)))
    .returning({ id: workspaceNotificationDestinations.id });
  if (!result.length) return NextResponse.json({ error: "Destination not found." }, { status: 404 });
  return NextResponse.json({ disabled: true });
}
