import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { automationWebhookEndpoints, workspaceAutomations } from "@/lib/db/schema";
import { CREDENTIAL_KEY_VERSION, decryptCredential } from "@/lib/integrations/credential-vault";
import { processAutomationDispatchQueue } from "@/lib/agent/automation-dispatch-worker";
import { isFreshWebhookTimestamp, isValidGitHubDeliveryId, normalizeGitHubWebhookEvent, verifyGitHubWebhookSignature, verifyWebhookSignature, WEBHOOK_MAX_BODY_BYTES } from "@/lib/agent/webhook-signature";
import { recordAuthenticatedWebhookDelivery, resolveWebhookOccurredAt } from "@/lib/agent/automation-webhook-intake";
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
  const occurredAt = resolveWebhookOccurredAt(payload, new Date(timestamp * 1000));
  if (!occurredAt) return NextResponse.json({ error: "Webhook occurredAt must be a valid RFC3339 timestamp." }, { status: 400 });

  const result = await getDb().transaction((tx) => recordAuthenticatedWebhookDelivery(tx, {
    endpoint: {
      endpointId,
      workspaceId: endpoint.workspaceId,
      automationId: endpoint.automationId,
      encryptedSecret: Buffer.from(endpoint.encryptedSecret),
      keyVersion: endpoint.keyVersion,
    },
    deliveryKey,
    eventType,
    provider: hasGitHubHeaders ? "github" : "ox",
    timestamp,
    occurredAt,
    payload,
  }));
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