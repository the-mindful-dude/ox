import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { automationWebhookDeliveries, automationWebhookEndpoints, workspaceAutomationDispatches, workspaceAutomationSignals, workspaceAutomationVersions, workspaceAutomations } from "@/lib/db/schema";
import { CREDENTIAL_KEY_VERSION, decryptCredential } from "@/lib/integrations/credential-vault";
import { processAutomationDispatchQueue } from "@/lib/agent/automation-dispatch-worker";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 10;
const MAX_BODY_BYTES = 64 * 1024;
const MAX_CLOCK_SKEW_SECONDS = 5 * 60;
type Context = { params: Promise<{ endpointId: string }> };
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
function aad(workspaceId: number, automationId: string, endpointId: string) { return `automation-webhook:${workspaceId}:${automationId}:${endpointId}`; }
function unauthorized() { return NextResponse.json({ error: "Invalid webhook authentication." }, { status: 401 }); }
export async function POST(request: Request, context: Context) {
  const { endpointId } = await context.params;
  if (!/^[a-f0-9]{64}$/.test(endpointId)) return unauthorized();
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (contentLength > MAX_BODY_BYTES) return NextResponse.json({ error: "Webhook payload exceeds 64 KiB." }, { status: 413 });
  const rawBody = await request.text();
  if (Buffer.byteLength(rawBody, "utf8") > MAX_BODY_BYTES) return NextResponse.json({ error: "Webhook payload exceeds 64 KiB." }, { status: 413 });
  const timestampText = request.headers.get("x-ox-timestamp") ?? "";
  const signatureHeader = request.headers.get("x-ox-signature") ?? "";
  if (!/^\d{10}$/.test(timestampText)) return unauthorized();
  const timestamp = Number(timestampText);
  if (!Number.isSafeInteger(timestamp) || Math.abs(Math.floor(Date.now() / 1000) - timestamp) > MAX_CLOCK_SKEW_SECONDS) return unauthorized();
  const signature = signatureHeader.match(/^sha256=([a-f0-9]{64})$/i)?.[1];
  if (!signature) return unauthorized();
  let payload: unknown;
  try { payload = JSON.parse(rawBody); } catch { return NextResponse.json({ error: "Webhook body must be valid JSON." }, { status: 400 }); }
  if (!isRecord(payload)) return NextResponse.json({ error: "Webhook body must be a JSON object." }, { status: 400 });
  const [endpoint] = await getDb().select({ workspaceId: automationWebhookEndpoints.workspaceId, automationId: automationWebhookEndpoints.automationId, encryptedSecret: automationWebhookEndpoints.encryptedSecret, keyVersion: automationWebhookEndpoints.keyVersion, revokedAt: automationWebhookEndpoints.revokedAt }).from(automationWebhookEndpoints).where(eq(automationWebhookEndpoints.endpointId, endpointId)).limit(1);
  if (!endpoint || endpoint.revokedAt || endpoint.keyVersion !== CREDENTIAL_KEY_VERSION) return unauthorized();
  let secret: string;
  try { secret = decryptCredential<{ secret: string }>(Buffer.from(endpoint.encryptedSecret), aad(endpoint.workspaceId, endpoint.automationId, endpointId)).secret; } catch { return NextResponse.json({ error: "Webhook endpoint is not available." }, { status: 503 }); }
  const expected = createHmac("sha256", secret).update(timestampText + "." + rawBody, "utf8").digest();
  const supplied = Buffer.from(signature, "hex");
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return unauthorized();
  const deliveryHeader = request.headers.get("x-ox-delivery")?.trim();
  if (deliveryHeader && (deliveryHeader.length > 200 || !/^[A-Za-z0-9._:-]+$/.test(deliveryHeader))) return NextResponse.json({ error: "Invalid delivery identifier." }, { status: 400 });
  const deliveryKey = deliveryHeader ?? createHash("sha256").update(timestampText + "." + rawBody).digest("hex");
  const eventTypeHeader = request.headers.get("x-ox-event")?.trim() ?? "webhook.received";
  const eventType = /^[a-z][a-z0-9_.-]{2,79}$/.test(eventTypeHeader) ? eventTypeHeader : null;
  if (!eventType) return NextResponse.json({ error: "Invalid event type." }, { status: 400 });
  const result = await getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${endpointId}, 0))`);
    const [current] = await tx.select({ revokedAt: automationWebhookEndpoints.revokedAt }).from(automationWebhookEndpoints).where(eq(automationWebhookEndpoints.endpointId, endpointId)).for("update").limit(1);
    if (!current || current.revokedAt) return { error: "revoked" as const };
    const [automation] = await tx.select({ status: workspaceAutomations.status, currentVersion: workspaceAutomations.currentVersion }).from(workspaceAutomations).where(and(eq(workspaceAutomations.id, endpoint.automationId), eq(workspaceAutomations.workspaceId, endpoint.workspaceId))).limit(1);
    if (!automation || automation.status !== "active") return { error: "inactive" as const };
    const [delivery] = await tx.insert(automationWebhookDeliveries).values({ workspaceId: endpoint.workspaceId, endpointId, deliveryKey }).onConflictDoNothing().returning({ id: automationWebhookDeliveries.id });
    if (!delivery) return { duplicate: true as const };
    const [version] = await tx.select({ snapshot: workspaceAutomationVersions.snapshot }).from(workspaceAutomationVersions).where(and(eq(workspaceAutomationVersions.workspaceId, endpoint.workspaceId), eq(workspaceAutomationVersions.automationId, endpoint.automationId), eq(workspaceAutomationVersions.version, automation.currentVersion))).limit(1);
    if (!version || !isRecord(version.snapshot)) return { error: "version_missing" as const };
    const occurredAt = new Date(timestamp * 1000);
    const [signal] = await tx.insert(workspaceAutomationSignals).values({ workspaceId: endpoint.workspaceId, automationId: endpoint.automationId, triggerId: endpointId, triggerType: "webhook", schemaVersion: 1, eventType, sourceId: "webhook:" + endpointId, occurredAt, deduplicationKey: deliveryKey, provenance: "signed_webhook", payload: { body: payload, deliveryId: deliveryKey, receivedTimestamp: timestamp }, status: "matched" }).onConflictDoNothing().returning({ id: workspaceAutomationSignals.id });
    if (!signal) return { duplicate: true as const };
    const [dispatch] = await tx.insert(workspaceAutomationDispatches).values({ workspaceId: endpoint.workspaceId, signalId: signal.id, automationId: endpoint.automationId, automationVersion: automation.currentVersion, idempotencyKey: "webhook:" + deliveryKey, definitionSnapshot: version.snapshot }).onConflictDoNothing().returning({ id: workspaceAutomationDispatches.id });
    if (!dispatch) return { duplicate: true as const };
    await tx.update(automationWebhookDeliveries).set({ signalId: signal.id }).where(eq(automationWebhookDeliveries.id, delivery.id));
    await tx.update(automationWebhookEndpoints).set({ lastReceivedAt: new Date(), updatedAt: new Date() }).where(eq(automationWebhookEndpoints.endpointId, endpointId));
    return { accepted: true as const, signalId: signal.id };
  });
  if ("error" in result) {
    if (result.error === "inactive") return NextResponse.json({ error: "Automation is not active." }, { status: 409 });
    if (result.error === "version_missing") return NextResponse.json({ error: "Automation version is unavailable." }, { status: 503 });
    return unauthorized();
  }
  if ("duplicate" in result) return NextResponse.json({ accepted: true, duplicate: true }, { status: 202 });
  let dispatchAttempted = false;
  try { await processAutomationDispatchQueue(); dispatchAttempted = true; }
  catch { /* The durable queue remains authoritative; the scheduled worker retries later. */ }
  return NextResponse.json({ accepted: true, signalId: result.signalId, dispatchAttempted }, { status: 202 });
}