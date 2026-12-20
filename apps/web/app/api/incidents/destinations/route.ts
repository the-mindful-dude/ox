import { randomBytes, randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { activityEvents, workspaceNotificationDeliveryAttempts, workspaceNotificationDeliveries, workspaceNotificationDestinations } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { isSameOriginRequest } from "@/lib/http-security";
import { CREDENTIAL_KEY_VERSION, encryptCredential } from "@/lib/integrations/credential-vault";
import { validateHttpMonitorUrl } from "@/lib/agent/http-monitor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const DEFAULT_EVENT_TYPES = ["monitor.incident.opened","monitor.incident.acknowledgement_overdue","monitor.incident.escalated","monitor.incident.resolved"] as const;
const EVENT_TYPES = [
  ...DEFAULT_EVENT_TYPES,
  "monitor.slo.budget_warning", "monitor.slo.budget_critical", "monitor.slo.budget_exhausted", "monitor.slo.budget_recovered",
  "monitor.slo.fast_burn_started", "monitor.slo.fast_burn_recovered", "monitor.slo.slow_burn_started", "monitor.slo.slow_burn_recovered",
  "automation.worker.alert.opened", "automation.worker.alert.recovered",
] as const;
type Provider = "webhook" | "slack" | "discord" | "custom_http" | "email" | "sms";
type DestinationConfig = { url: string; signingSecret?: string; bearerToken?: string; apiKey?: string; to?: string; from?: string; accountSid?: string; authToken?: string };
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
    destinationName: workspaceNotificationDestinations.name,
    eventType: workspaceNotificationDeliveries.eventType, status: workspaceNotificationDeliveries.status,
    attemptCount: workspaceNotificationDeliveries.attemptCount, maxAttempts: workspaceNotificationDeliveries.maxAttempts,
    availableAt: workspaceNotificationDeliveries.availableAt, claimedAt: workspaceNotificationDeliveries.claimedAt,
    deliveredAt: workspaceNotificationDeliveries.deliveredAt, updatedAt: workspaceNotificationDeliveries.updatedAt,
    lastErrorCode: workspaceNotificationDeliveries.lastErrorCode,
    lastStatusCode: workspaceNotificationDeliveries.lastStatusCode,
    createdAt: workspaceNotificationDeliveries.createdAt,
  }).from(workspaceNotificationDeliveries)
    .innerJoin(workspaceNotificationDestinations, and(
      eq(workspaceNotificationDestinations.id, workspaceNotificationDeliveries.destinationId),
      eq(workspaceNotificationDestinations.workspaceId, workspaceNotificationDeliveries.workspaceId),
    ))
    .where(eq(workspaceNotificationDeliveries.workspaceId, auth.workspace.id))
    .orderBy(desc(workspaceNotificationDeliveries.createdAt)).limit(30);
  const attemptHistory = deliveries.length ? await db.select({
    id: workspaceNotificationDeliveryAttempts.id,
    deliveryId: workspaceNotificationDeliveryAttempts.deliveryId,
    attemptNumber: workspaceNotificationDeliveryAttempts.attemptNumber,
    budgetAttemptNumber: workspaceNotificationDeliveryAttempts.budgetAttemptNumber,
    status: workspaceNotificationDeliveryAttempts.status,
    startedAt: workspaceNotificationDeliveryAttempts.startedAt,
    completedAt: workspaceNotificationDeliveryAttempts.completedAt,
    durationMs: workspaceNotificationDeliveryAttempts.durationMs,
    statusCode: workspaceNotificationDeliveryAttempts.statusCode,
    errorCode: workspaceNotificationDeliveryAttempts.errorCode,
  }).from(workspaceNotificationDeliveryAttempts)
    .where(and(
      eq(workspaceNotificationDeliveryAttempts.workspaceId, auth.workspace.id),
      inArray(workspaceNotificationDeliveryAttempts.deliveryId, deliveries.map((delivery) => delivery.id)),
    ))
    .orderBy(asc(workspaceNotificationDeliveryAttempts.attemptNumber)) : [];
  const attemptsByDelivery = new Map<number, typeof attemptHistory>();
  for (const attempt of attemptHistory) {
    const current = attemptsByDelivery.get(attempt.deliveryId) ?? [];
    current.push(attempt);
    attemptsByDelivery.set(attempt.deliveryId, current);
  }
  const deliveriesWithAttempts = deliveries.map((delivery) => ({
    ...delivery,
    attempts: attemptsByDelivery.get(delivery.id) ?? [],
  }));
  const healthResult = await db.execute(sql`
    SELECT
      count(*)::int AS total,
      count(*) FILTER (WHERE status='queued')::int AS queued,
      count(*) FILTER (WHERE status='retrying')::int AS retrying,
      count(*) FILTER (WHERE status='claimed')::int AS claimed,
      count(*) FILTER (WHERE status='succeeded')::int AS succeeded,
      count(*) FILTER (WHERE status='dead_lettered')::int AS dead_lettered,
      count(*) FILTER (WHERE status='cancelled')::int AS cancelled,
      count(*) FILTER (WHERE status IN ('queued','retrying') AND available_at <= now())::int AS due,
      count(*) FILTER (WHERE status='claimed' AND claimed_at < now() - interval '5 minutes')::int AS expired_claims,
      min(available_at) FILTER (WHERE status IN ('queued','retrying')) AS next_or_overdue_at,
      min(claimed_at) FILTER (WHERE status='claimed') AS oldest_claimed_at,
      COALESCE(MAX(attempt_health.abandoned_last_hour), 0)::int AS abandoned_last_hour,
      COALESCE(MAX(attempt_health.abandoned_last_24_hours), 0)::int AS abandoned_last_24_hours,
      MAX(attempt_health.last_abandoned_at) AS last_abandoned_at
    FROM workspace_notification_deliveries
    LEFT JOIN LATERAL (
      SELECT
        count(*) FILTER (WHERE completed_at >= now() - interval '1 hour')::int AS abandoned_last_hour,
        count(*)::int AS abandoned_last_24_hours,
        max(completed_at) AS last_abandoned_at
      FROM workspace_notification_delivery_attempts
      WHERE workspace_id = ${auth.workspace.id}
        AND status = 'abandoned'
        AND completed_at >= now() - interval '24 hours'
    ) attempt_health ON true
    WHERE workspace_id=${auth.workspace.id}
  `);
  const health = healthResult.rows[0] ?? {};
  return NextResponse.json({ destinations, deliveries: deliveriesWithAttempts, deliveryHealth: health }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const auth = await authorize(); if ("response" in auth) return auth.response;
  const body = await readBody(request);
  if (!body) return NextResponse.json({ error: "Request body must be a JSON object under 8 KB." }, { status: 400 });
  const name = typeof body.name === "string" ? body.name.trim().slice(0,80) : "";
  const provider = body.provider as Provider;
  const urlInput = typeof body.url === "string" ? body.url.trim() : "";
  const eventTypes = Array.isArray(body.eventTypes) ? body.eventTypes : [...DEFAULT_EVENT_TYPES];
  if (name.length < 2 || !["webhook","slack","discord","custom_http","email","sms"].includes(provider) || eventTypes.length < 1 || eventTypes.length > EVENT_TYPES.length || new Set(eventTypes).size !== eventTypes.length || eventTypes.some((event) => !EVENT_TYPES.includes(event as typeof EVENT_TYPES[number]))) {
    return NextResponse.json({ error: "Provide a valid name, provider and at least one supported incident event." }, { status: 400 });
  }
  let url: URL;
  let config: DestinationConfig;
  let signingSecret: string | undefined;
  if (provider === "email") {
    const apiKey = typeof body.apiKey === "string" ? body.apiKey : "";
    const from = typeof body.from === "string" ? body.from.trim() : "";
    const to = typeof body.to === "string" ? body.to.trim() : "";
    if (apiKey.length < 10 || apiKey.length > 512 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(from) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return NextResponse.json({ error: "Email delivery requires a Resend API key and valid from/to email addresses." }, { status: 400 });
    url = new URL("https://api.resend.com/emails");
    config = { url: url.toString(), apiKey, from, to };
  } else if (provider === "sms") {
    const accountSid = typeof body.accountSid === "string" ? body.accountSid.trim() : "";
    const authToken = typeof body.authToken === "string" ? body.authToken : "";
    const from = typeof body.from === "string" ? body.from.trim() : "";
    const to = typeof body.to === "string" ? body.to.trim() : "";
    if (!/^[A-Z0-9]{20,40}$/.test(accountSid) || authToken.length < 20 || authToken.length > 128 || !/^\+[1-9]\d{7,14}$/.test(from) || !/^\+[1-9]\d{7,14}$/.test(to)) return NextResponse.json({ error: "SMS delivery requires Twilio account credentials and E.164 from/to numbers." }, { status: 400 });
    url = new URL(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`);
    config = { url: url.toString(), accountSid, authToken, from, to };
  } else {
    const parsed = validateHttpMonitorUrl(urlInput);
    if (!parsed || !providerHostAllowed(provider, parsed.hostname)
      || (provider === "slack" && !parsed.pathname.startsWith("/services/"))
      || (provider === "discord" && !parsed.pathname.startsWith("/api/webhooks/"))) return NextResponse.json({ error: "Destination must be a public HTTPS URL. Slack and Discord destinations must use their official incoming-webhook paths." }, { status: 400 });
    url = parsed;
    const bearerToken = typeof body.bearerToken === "string" ? body.bearerToken : "";
    if (bearerToken.length > 512) return NextResponse.json({ error: "Credential is too long." }, { status: 400 });
    signingSecret = provider === "webhook" ? randomBytes(32).toString("base64url") : undefined;
    config = { url: url.toString(), ...(signingSecret ? { signingSecret } : {}), ...(bearerToken ? { bearerToken } : {}) };
  }
  const id = randomUUID();
  const encrypted = encryptCredential(config, `incident-notification:${auth.workspace.id}:${id}`);
  const db = getDb();
  const created = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${auth.workspace.id + ":incident-notification-destinations"}, 0))`);
    const [activeCount] = await tx.select({ count: sql<number>`count(*)::int` }).from(workspaceNotificationDestinations)
      .where(and(eq(workspaceNotificationDestinations.workspaceId, auth.workspace.id), eq(workspaceNotificationDestinations.enabled, true)));
    if (Number(activeCount?.count ?? 0) >= 20) return false;
    await tx.insert(workspaceNotificationDestinations).values({
      id, workspaceId: auth.workspace.id, name, provider, endpointUrl: url.origin,
      encryptedSecret: encrypted, keyVersion: CREDENTIAL_KEY_VERSION,
      eventTypes: eventTypes as string[], createdBy: auth.session.user.id,
    });
    await tx.insert(activityEvents).values({ workspaceId: auth.workspace.id, actorUserId: auth.session.user.id, eventType: "monitor.notification_destination.created", entityType: "notification_destination", entityId: id, summary: "Incident notification destination created", metadata: { provider, name, hostname: url.hostname } });
    return true;
  });
  if (!created) return NextResponse.json({ error: "A workspace can have at most 20 active notification destinations." }, { status: 409 });
  return NextResponse.json({ destination: { id, name, provider, endpointUrl: url.origin, eventTypes, enabled: true }, ...(signingSecret ? { signingSecret } : {}), ...(["webhook","custom_http"].includes(provider) ? { idempotencyHeader: "X-OX-Idempotency-Key", idempotencyNotice: "A stable destination-scoped key is derived from the persisted delivery key and reused on every retry; receivers may use it to deduplicate side effects." } : {}),
    ...(provider === "webhook" ? { signature: "X-OX-Signature: sha256=<hex HMAC-SHA256 of timestamp + '.' + raw JSON body>", timestampHeader: "X-OX-Timestamp" } : {}), ...(provider === "email" ? { provider: "Resend", credentialNotice: "API key is encrypted and never returned." } : {}), ...(provider === "sms" ? { provider: "Twilio", credentialNotice: "Account credentials are encrypted and never returned." } : {}) }, { status: 201, headers: { "Cache-Control": "no-store" } });
}

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const auth = await authorize(); if ("response" in auth) return auth.response;
  const body = await readBody(request);
  if (!body || typeof body.id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.id)) return NextResponse.json({ error: "A valid destination ID is required." }, { status: 400 });
  const set: Record<string, unknown> = { updatedAt: new Date() };
  if (typeof body.enabled === "boolean") set.enabled = body.enabled;
  if (body.name !== undefined) {
    if (typeof body.name !== "string" || body.name.trim().length < 2 || body.name.trim().length > 80) return NextResponse.json({ error: "Destination name must be 2–80 characters." }, { status: 400 });
    set.name = body.name.trim();
  }
  if (body.eventTypes !== undefined) {
    if (!Array.isArray(body.eventTypes) || body.eventTypes.length < 1 || body.eventTypes.length > EVENT_TYPES.length || new Set(body.eventTypes).size !== body.eventTypes.length || !body.eventTypes.every((event) => EVENT_TYPES.includes(event as typeof EVENT_TYPES[number]))) return NextResponse.json({ error: "Invalid destination event filter." }, { status: 400 });
    set.eventTypes = body.eventTypes;
  }
  const updateResult = await getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${auth.workspace.id + ":incident-notification-destinations"}, 0))`);
    const [existing] = await tx.select({ id: workspaceNotificationDestinations.id, enabled: workspaceNotificationDestinations.enabled })
      .from(workspaceNotificationDestinations).where(and(eq(workspaceNotificationDestinations.id, body.id as string), eq(workspaceNotificationDestinations.workspaceId, auth.workspace.id))).limit(1);
    if (!existing) return "not_found" as const;
    if (set.enabled === true && !existing.enabled) {
      const [activeCount] = await tx.select({ count: sql<number>`count(*)::int` }).from(workspaceNotificationDestinations)
        .where(and(eq(workspaceNotificationDestinations.workspaceId, auth.workspace.id), eq(workspaceNotificationDestinations.enabled, true)));
      if (Number(activeCount?.count ?? 0) >= 20) return "limit" as const;
    }
    await tx.update(workspaceNotificationDestinations).set(set)
      .where(and(eq(workspaceNotificationDestinations.id, body.id as string), eq(workspaceNotificationDestinations.workspaceId, auth.workspace.id)));

    let cancelledPendingDeliveries = 0;
    if (set.enabled === false) {
      // PATCH disablement must have the same queue semantics as DELETE. Keep
      // this in the destination transaction so re-enabling cannot revive stale work.
      const cancelled = await tx.update(workspaceNotificationDeliveries).set({
        status: "cancelled", claimToken: null, claimedAt: null, updatedAt: new Date(),
      }).where(and(
        eq(workspaceNotificationDeliveries.destinationId, body.id as string),
        eq(workspaceNotificationDeliveries.workspaceId, auth.workspace.id),
        inArray(workspaceNotificationDeliveries.status, ["queued", "retrying"]),
      )).returning({ id: workspaceNotificationDeliveries.id });
      cancelledPendingDeliveries = cancelled.length;
    }
    const disabled = set.enabled === false;
    await tx.insert(activityEvents).values({
      workspaceId: auth.workspace.id, actorUserId: auth.session.user.id,
      eventType: disabled ? "monitor.notification_destination.disabled" : "monitor.notification_destination.updated",
      entityType: "notification_destination", entityId: body.id as string,
      summary: disabled ? "Incident notification destination disabled" : "Incident notification destination updated",
      metadata: { enabled: body.enabled ?? null, ...(disabled ? { cancelledPendingDeliveries } : {}) },
    });
    return { status: "updated" as const, cancelledPendingDeliveries };
  });
  if (updateResult === "not_found") return NextResponse.json({ error: "Destination not found." }, { status: 404 });
  if (updateResult === "limit") return NextResponse.json({ error: "A workspace can have at most 20 active notification destinations." }, { status: 409 });
  return NextResponse.json({ updated: true, ...(updateResult.status === "updated" ? { cancelledPendingDeliveries: updateResult.cancelledPendingDeliveries } : {}) });
}

export async function DELETE(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const auth = await authorize(); if ("response" in auth) return auth.response;
  const body = await readBody(request);
  if (!body || typeof body.id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.id)) return NextResponse.json({ error: "A valid destination ID is required." }, { status: 400 });
  const destinationId = body.id as string;
  const outcome = await getDb().transaction(async (tx) => {
    // Serialize with destination creation/reactivation and keep the destination
    // state, pending-delivery cancellation and audit event in one commit.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${auth.workspace.id + ":incident-notification-destinations"}, 0))`);
    const disabled = await tx.update(workspaceNotificationDestinations).set({ enabled: false, updatedAt: new Date() })
      .where(and(eq(workspaceNotificationDestinations.id, destinationId), eq(workspaceNotificationDestinations.workspaceId, auth.workspace.id)))
      .returning({ id: workspaceNotificationDestinations.id });
    if (!disabled.length) return null;

    // Already-claimed requests may be in flight and cannot be recalled safely.
    // Fenced settlement prevents those workers from reviving cancelled queue rows.
    const cancelled = await tx.update(workspaceNotificationDeliveries).set({
      status: "cancelled", claimToken: null, claimedAt: null, updatedAt: new Date(),
    }).where(and(
      eq(workspaceNotificationDeliveries.destinationId, destinationId),
      eq(workspaceNotificationDeliveries.workspaceId, auth.workspace.id),
      inArray(workspaceNotificationDeliveries.status, ["queued", "retrying"]),
    )).returning({ id: workspaceNotificationDeliveries.id });

    await tx.insert(activityEvents).values({
      workspaceId: auth.workspace.id, actorUserId: auth.session.user.id,
      eventType: "monitor.notification_destination.disabled",
      entityType: "notification_destination", entityId: destinationId,
      summary: "Incident notification destination disabled",
      metadata: { cancelledPendingDeliveries: cancelled.length },
    });
    return { cancelled: cancelled.length };
  });
  if (!outcome) return NextResponse.json({ error: "Destination not found." }, { status: 404 });
  return NextResponse.json({ disabled: true, cancelledPendingDeliveries: outcome.cancelled });
}
