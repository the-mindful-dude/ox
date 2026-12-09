import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { automationWebhookDeliveries, automationWebhookEndpoints, workspaceAutomationDispatches, workspaceAutomationSignals, workspaceAutomationVersions, workspaceAutomations } from "@/lib/db/schema";
import { CREDENTIAL_KEY_VERSION, decryptCredential } from "@/lib/integrations/credential-vault";
import { processAutomationDispatchQueue } from "@/lib/agent/automation-dispatch-worker";
import { isFreshWebhookTimestamp, isValidGitHubDeliveryId, normalizeGitHubWebhookEvent, verifyGitHubWebhookSignature, verifyWebhookSignature, WEBHOOK_MAX_BODY_BYTES } from "@/lib/agent/webhook-signature";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 10;
type Context = { params: Promise<{ endpointId: string }> };
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
function aad(workspaceId: number, automationId: string, endpointId: string) { return `automation-webhook:${workspaceId}:${automationId}:${endpointId}`; }
function unauthorized() { return NextResponse.json({ error: "Invalid webhook authentication." }, { status: 401 }); }
async function readBoundedBody(request: Request): Promise<Buffer | null> {
  if (!request.body) return Buffer.alloc(0);
  const reader = request.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      total += chunk.byteLength;
      if (total > WEBHOOK_MAX_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  } finally {
    reader.releaseLock();
  }
}
export async function POST(request: Request, context: Context) {
  const { endpointId } = await context.params;
  if (!/^[a-f0-9]{64}$/.test(endpointId)) return unauthorized();
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (contentLength > WEBHOOK_MAX_BODY_BYTES) return NextResponse.json({ error: "Webhook payload exceeds 64 KiB." }, { status: 413 });
  const rawBody = await readBoundedBody(request);
  if (rawBody === null) return NextResponse.json({ error: "Webhook payload exceeds 64 KiB." }, { status: 413 });
  const githubEventHeader = request.headers.get("x-github-event");
  const githubDeliveryHeader = request.headers.get("x-github-delivery");
  const githubSignatureHeader = request.headers.get("x-hub-signature-256");
  const hasGitHubHeaders = Boolean(githubEventHeader || githubDeliveryHeader || githubSignatureHeader);
  const timestampText = request.headers.get("x-ox-timestamp") ?? "";
  const signatureHeader = request.headers.get("x-ox-signature") ?? "";
  let timestamp = Math.floor(Date.now() / 1000);
  let eventType: string | null = null;
  let deliveryKey: string;
  if (hasGitHubHeaders) {
    if (!githubEventHeader || !githubDeliveryHeader || !githubSignatureHeader || !isValidGitHubDeliveryId(githubDeliveryHeader)) return unauthorized();
    eventType = normalizeGitHubWebhookEvent(githubEventHeader);
    if (!eventType) return NextResponse.json({ error: "Unsupported GitHub webhook event." }, { status: 422 });
  } else {
    if (!isFreshWebhookTimestamp(timestampText)) return unauthorized();
    timestamp = Number(timestampText);
  }
  let payload: unknown;
  try { payload = JSON.parse(rawBody.toString("utf8")); } catch { return NextResponse.json({ error: "Webhook body must be valid JSON." }, { status: 400 }); }
  if (!isRecord(payload)) return NextResponse.json({ error: "Webhook body must be a JSON object." }, { status: 400 });
  const [endpoint] = await getDb().select({ workspaceId: automationWebhookEndpoints.workspaceId, automationId: automationWebhookEndpoints.automationId, encryptedSecret: automationWebhookEndpoints.encryptedSecret, keyVersion: automationWebhookEndpoints.keyVersion, revokedAt: automationWebhookEndpoints.revokedAt }).from(automationWebhookEndpoints).where(eq(automationWebhookEndpoints.endpointId, endpointId)).limit(1);
  if (!endpoint || endpoint.revokedAt || endpoint.keyVersion !== CREDENTIAL_KEY_VERSION) return unauthorized();
  let secret: string;
  try { secret = decryptCredential<{ secret: string }>(Buffer.from(endpoint.encryptedSecret), aad(endpoint.workspaceId, endpoint.automationId, endpointId)).secret; } catch { return NextResponse.json({ error: "Webhook endpoint is not available." }, { status: 503 }); }
  if (hasGitHubHeaders) {
    if (!verifyGitHubWebhookSignature(secret, rawBody, githubSignatureHeader!)) return unauthorized();
    deliveryKey = "github:" + githubDeliveryHeader!;
  } else {
    if (!verifyWebhookSignature(secret, timestampText, rawBody, signatureHeader)) return unauthorized();
    const deliveryHeader = request.headers.get("x-ox-delivery")?.trim();
    if (deliveryHeader && (deliveryHeader.length > 200 || !/^[A-Za-z0-9._:-]+$/.test(deliveryHeader))) return NextResponse.json({ error: "Invalid delivery identifier." }, { status: 400 });
    deliveryKey = deliveryHeader ?? createHash("sha256").update(timestampText + ".").update(rawBody).digest("hex");
    const eventTypeHeader = request.headers.get("x-ox-event")?.trim() ?? "webhook.received";
    eventType = /^[a-z][a-z0-9_.-]{2,79}$/.test(eventTypeHeader) ? eventTypeHeader : null;
  }
  if (!eventType) return NextResponse.json({ error: "Invalid event type." }, { status: 400 });
  if (hasGitHubHeaders && githubEventHeader === "ping") {
    const [automation] = await getDb().select({ triggerType: workspaceAutomations.triggerType, triggerConfig: workspaceAutomations.triggerConfig }).from(workspaceAutomations).where(and(eq(workspaceAutomations.id, endpoint.automationId), eq(workspaceAutomations.workspaceId, endpoint.workspaceId))).limit(1);
    if (!automation || automation.triggerType !== "integration_event" || !isRecord(automation.triggerConfig) || automation.triggerConfig.connectorId !== "github") {
      return NextResponse.json({ error: "This endpoint is not configured for GitHub deliveries." }, { status: 422 });
    }
    return NextResponse.json({ accepted: true, ignored: true, eventType: "github.ping" });
  }
  const result = await getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${endpointId}, 0))`);
    const [current] = await tx.select({ revokedAt: automationWebhookEndpoints.revokedAt, encryptedSecret: automationWebhookEndpoints.encryptedSecret, keyVersion: automationWebhookEndpoints.keyVersion }).from(automationWebhookEndpoints).where(eq(automationWebhookEndpoints.endpointId, endpointId)).for("update").limit(1);
    if (!current || current.revokedAt || current.keyVersion !== endpoint.keyVersion || !Buffer.from(current.encryptedSecret).equals(Buffer.from(endpoint.encryptedSecret))) return { error: "revoked" as const };
    const [automation] = await tx.select({ status: workspaceAutomations.status, currentVersion: workspaceAutomations.currentVersion, triggerType: workspaceAutomations.triggerType, triggerConfig: workspaceAutomations.triggerConfig }).from(workspaceAutomations).where(and(eq(workspaceAutomations.id, endpoint.automationId), eq(workspaceAutomations.workspaceId, endpoint.workspaceId))).limit(1);
    if (!automation || automation.status !== "active" || !["webhook", "integration_event"].includes(automation.triggerType)) return { error: "inactive" as const };
    if (automation.triggerType === "integration_event") {
      const config = automation.triggerConfig;
      if (!isRecord(config) || !Array.isArray(config.eventTypes) || !config.eventTypes.includes(eventType)) return { error: "event_not_subscribed" as const };
      if (hasGitHubHeaders && config.connectorId !== "github") return { error: "provider_mismatch" as const };
      if (!hasGitHubHeaders && config.connectorId === "github") return { error: "provider_signature_required" as const };
    } else if (hasGitHubHeaders) {
      return { error: "provider_mismatch" as const };
    }

    const [version] = await tx.select({ snapshot: workspaceAutomationVersions.snapshot }).from(workspaceAutomationVersions).where(and(eq(workspaceAutomationVersions.workspaceId, endpoint.workspaceId), eq(workspaceAutomationVersions.automationId, endpoint.automationId), eq(workspaceAutomationVersions.version, automation.currentVersion))).limit(1);
    const recent = await tx.execute(sql`select count(*)::int as count from automation_webhook_deliveries where endpoint_id = ${endpointId} and received_at >= now() - interval '1 minute'`);
    if (Number((recent.rows[0] as { count?: number } | undefined)?.count ?? 0) >= 120) return { error: "rate_limited" as const };
    if (!version || !isRecord(version.snapshot)) return { error: "version_missing" as const };
    const [delivery] = await tx.insert(automationWebhookDeliveries).values({ workspaceId: endpoint.workspaceId, endpointId, deliveryKey }).onConflictDoNothing().returning({ id: automationWebhookDeliveries.id });
    if (!delivery) return { duplicate: true as const };
    const occurredAt = new Date(timestamp * 1000);
    const [signal] = await tx.insert(workspaceAutomationSignals).values({ workspaceId: endpoint.workspaceId, automationId: endpoint.automationId, triggerId: endpointId, triggerType: automation.triggerType, schemaVersion: 1, eventType, sourceId: automation.triggerType === "integration_event" ? "integration:" + String(isRecord(automation.triggerConfig) ? automation.triggerConfig.connectorId : "unknown") : "webhook:" + endpointId, occurredAt, deduplicationKey: deliveryKey, provenance: "signed_webhook", payload: { body: payload, deliveryId: deliveryKey, receivedTimestamp: timestamp }, status: "matched" }).onConflictDoNothing().returning({ id: workspaceAutomationSignals.id, correlationId: workspaceAutomationSignals.correlationId, occurredAt: workspaceAutomationSignals.occurredAt, receivedAt: workspaceAutomationSignals.receivedAt });
    if (!signal) return { duplicate: true as const };
    const [dispatch] = await tx.insert(workspaceAutomationDispatches).values({ workspaceId: endpoint.workspaceId, signalId: signal.id, automationId: endpoint.automationId, automationVersion: automation.currentVersion, idempotencyKey: "webhook:" + deliveryKey, definitionSnapshot: version.snapshot }).onConflictDoNothing().returning({ id: workspaceAutomationDispatches.id });
    if (!dispatch) return { duplicate: true as const };
    await tx.update(automationWebhookDeliveries).set({ signalId: signal.id }).where(eq(automationWebhookDeliveries.id, delivery.id));
    await tx.update(automationWebhookEndpoints).set({ lastReceivedAt: new Date(), updatedAt: new Date() }).where(eq(automationWebhookEndpoints.endpointId, endpointId));
    return { accepted: true as const, signalId: signal.id, correlationId: signal.correlationId, occurredAt: signal.occurredAt.toISOString(), receivedAt: signal.receivedAt.toISOString(), deliveryLagMs: signal.receivedAt.getTime() - signal.occurredAt.getTime() };
  });
  if ("error" in result) {
    if (result.error === "inactive") return NextResponse.json({ error: "Automation is not active." }, { status: 409 });
    if (result.error === "version_missing") return NextResponse.json({ error: "Automation version is unavailable." }, { status: 503 });
    if (result.error === "event_not_subscribed") return NextResponse.json({ error: "This event is not subscribed by the automation." }, { status: 422 });
    if (result.error === "provider_mismatch") return NextResponse.json({ error: "This endpoint is configured for a different event provider." }, { status: 422 });
    if (result.error === "provider_signature_required") return NextResponse.json({ error: "GitHub deliveries must use GitHub native webhook signature headers." }, { status: 401 });
    if (result.error === "rate_limited") return NextResponse.json({ error: "Webhook endpoint rate limit exceeded. Retry later." }, { status: 429, headers: { "Retry-After": "60" } });
    return unauthorized();
  }
  if ("duplicate" in result) return NextResponse.json({ accepted: true, duplicate: true }, { status: 202 });
  let dispatchAttempted = false;
  try { await processAutomationDispatchQueue(); dispatchAttempted = true; }
  catch { /* The durable queue remains authoritative; the scheduled worker retries later. */ }
  return NextResponse.json({ accepted: true, signalId: result.signalId, correlationId: result.correlationId, occurredAt: result.occurredAt, receivedAt: result.receivedAt, deliveryLagMs: result.deliveryLagMs, dispatchAttempted }, { status: 202 });
}