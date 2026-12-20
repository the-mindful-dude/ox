 
import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { decryptCredential } from "@/lib/integrations/credential-vault";
import { isMonitorAddressAllowed, validateHttpMonitorUrl } from "@/lib/agent/http-monitor";
import { createIncidentWebhookSignature, getIncidentDeliveryIdempotencyHeaders, getIncidentRetryAfterDelayMs, isIncidentDeliveryRetryable, planIncidentDeliveryRetry } from "@/lib/agent/incident-notification-policy";
import { getIncidentSuppressionState } from "@/lib/agent/incident-operations";
import { settleIncidentNotificationDelivery } from "./incident-notification-settlement";

type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];
export type IncidentNotificationEvent =
  | "monitor.incident.opened"
  | "monitor.incident.acknowledgement_overdue"
  | "monitor.incident.escalated"
  | "monitor.incident.resolved"
  | "monitor.slo.budget_warning"
  | "monitor.slo.budget_critical"
  | "monitor.slo.budget_exhausted"
  | "monitor.slo.budget_recovered"
  | "monitor.slo.fast_burn_started"
  | "monitor.slo.fast_burn_recovered"
  | "monitor.slo.slow_burn_started"
  | "monitor.slo.slow_burn_recovered";

export async function enqueueIncidentNotification(
  tx: Tx,
  input: { workspaceId: number; incidentId?: string | null; eventType: IncidentNotificationEvent; idempotencyKey: string; payload: Record<string, unknown> },
) {
  const suppression = input.incidentId
    ? await getIncidentSuppressionState(tx, { workspaceId: input.workspaceId, incidentId: input.incidentId })
    : { notifications: false, escalations: false };
  if (suppression.notifications) return;
  await tx.execute(sql`
    INSERT INTO workspace_notification_deliveries
      (workspace_id, destination_id, event_type, incident_id, idempotency_key, payload)
    SELECT d.workspace_id, d.id, ${input.eventType}, ${input.incidentId ?? null}::uuid,
      ${input.idempotencyKey}, ${JSON.stringify(input.payload)}::jsonb
    FROM workspace_notification_destinations d
    WHERE d.workspace_id = ${input.workspaceId}
      AND d.enabled = true
      AND ${input.eventType} = ANY(d.event_types)
    ON CONFLICT (destination_id, idempotency_key) DO NOTHING
  `);
}


type DestinationConfig = { url: string; signingSecret?: string; bearerToken?: string; apiKey?: string; to?: string; from?: string; accountSid?: string; authToken?: string };
type DeliveryPayload = { deliveryId: string; destinationId: string; idempotencyKey: string; event: string; incidentId: string; workspaceId: number; occurredAt: string; data: Record<string, unknown> };
type SendResult = { ok: boolean; statusCode: number | null; errorCode: string | null; responseExcerpt: string; retryAfterMs?: number | null };

function providerBody(provider: string, payload: DeliveryPayload, config: DestinationConfig) {
  const reference = payload.incidentId ? `incident ${payload.incidentId}` : typeof payload.data.alertKey === "string" ? `alert ${payload.data.alertKey}` : "test delivery";
  const text = `[${payload.event}] ${String(payload.data.title ?? "Monitor alert")} — ${reference}`;
  if (provider === "slack") return { text, blocks: [{ type: "section", text: { type: "mrkdwn", text } }, { type: "context", elements: [{ type: "mrkdwn", text: `Workspace ${payload.workspaceId} · ${payload.occurredAt}` }] }] };
  if (provider === "discord") return { content: text, allowed_mentions: { parse: [] } };
  if (provider === "email") return { from: config.from, to: [config.to], subject: `${payload.event.startsWith("automation.worker.") ? "OX automation alert" : payload.event.startsWith("monitor.slo.") ? "OX SLO alert" : "OX incident"}: ${String(payload.data.title ?? payload.data.sloName ?? payload.event)}`, text: text + `\nWorkspace: ${payload.workspaceId}\nSeverity: ${String(payload.data.severity ?? "info")}\nOccurred: ${payload.occurredAt}` };
  return payload;
}

async function postPinned(urlInput: string, provider: string, config: DestinationConfig, payload: DeliveryPayload): Promise<SendResult> {
  const url = validateHttpMonitorUrl(urlInput);
  if (!url) return { ok: false, statusCode: null, errorCode: "invalid_target", responseExcerpt: "" };
  let addresses;
  try { addresses = await lookup(url.hostname, { all: true, verbatim: true }); }
  catch { return { ok: false, statusCode: null, errorCode: "dns_failed", responseExcerpt: "" }; }
  if (!addresses.length || addresses.some((entry) => !isMonitorAddressAllowed(entry.address, entry.family))) return { ok: false, statusCode: null, errorCode: "blocked_address", responseExcerpt: "" };
  const target = addresses[0]!;
  const timestamp = Math.floor(Date.now() / 1000).toString();
  let body: string;
  const headers: Record<string, string> = {
    "user-agent": "OX-Incident-Delivery/1.0",
    ...getIncidentDeliveryIdempotencyHeaders(provider, payload.idempotencyKey, payload.destinationId),
  };
  if (provider === "sms") {
    body = new URLSearchParams({ To: config.to ?? "", From: config.from ?? "", Body: `[${payload.event}] ${String(payload.data.title ?? "OX monitor alert")} — ${typeof payload.data.alertKey === "string" ? "alert " + payload.data.alertKey : "severity " + String(payload.data.severity ?? "info")}`.slice(0, 1400) }).toString();
    headers["content-type"] = "application/x-www-form-urlencoded";
    headers.authorization = "Basic " + Buffer.from((config.accountSid ?? "") + ":" + (config.authToken ?? "")).toString("base64");
  } else {
    body = JSON.stringify(providerBody(provider, payload, config));
    headers["content-type"] = "application/json";
    if (provider === "email" && config.apiKey) headers.authorization = "Bearer " + config.apiKey;
  }
  headers["content-length"] = String(Buffer.byteLength(body));
  if (provider === "webhook" && config.signingSecret) {
    headers["x-ox-timestamp"] = timestamp;
    headers["x-ox-signature"] = createIncidentWebhookSignature(config.signingSecret, timestamp, body);
    headers["x-ox-event"] = payload.event;
    headers["x-ox-delivery"] = payload.deliveryId;
  }
  if (provider === "custom_http" && config.bearerToken) headers.authorization = "Bearer " + config.bearerToken;
  return new Promise((resolve) => {
    let settled = false;
    let responseText = "";
    let responseBytes = 0;
    const finish = (result: SendResult) => { if (!settled) { settled = true; clearTimeout(timer); resolve(result); } };
    const request = httpsRequest(url, {
      method: "POST", agent: false, maxHeaderSize: 8 * 1024, headers,
      lookup: (_hostname, _options, callback) => callback(null, target.address, target.family),
      servername: url.hostname, rejectUnauthorized: true,
    }, (response) => {
      response.on("data", (chunk: Buffer) => {
        responseBytes += chunk.byteLength;
        if (responseBytes > 8 * 1024) { response.destroy(); finish({ ok: false, statusCode: response.statusCode ?? null, errorCode: "response_too_large", responseExcerpt: responseText.slice(0, 512) }); return; }
        if (responseText.length < 512) responseText += chunk.toString("utf8").slice(0, 512 - responseText.length);
      });
      response.on("end", () => {
        const statusCode = response.statusCode ?? 0;
        finish({ ok: statusCode >= 200 && statusCode < 300, statusCode, errorCode: statusCode >= 200 && statusCode < 300 ? null : statusCode === 429 ? "rate_limited" : statusCode >= 500 ? "remote_server_error" : "remote_rejected", responseExcerpt: responseText.replace(/[\r\n\t]+/g, " ").slice(0, 512) , retryAfterMs: getIncidentRetryAfterDelayMs(response.headers["retry-after"]) });
      });
      response.on("error", () => finish({ ok: false, statusCode: response.statusCode ?? null, errorCode: "response_failed", responseExcerpt: "" }));
    });
    const timer = setTimeout(() => { request.destroy(); finish({ ok: false, statusCode: null, errorCode: "timeout", responseExcerpt: "" }); }, 5_000);
    request.on("error", () => finish({ ok: false, statusCode: null, errorCode: "request_failed", responseExcerpt: "" }));
    request.end(body);
  });
}

export async function processIncidentNotificationDeliveries(limit = 4) {
  const db = getDb();
  const bounded = Math.max(1, Math.min(limit, 8));
  const claimed = await db.execute(sql`
    WITH candidates AS (
      SELECT q.id, q.status AS previous_status, destination.enabled AS destination_enabled,
        CASE
          WHEN destination.enabled = false THEN 'cancelled'
          WHEN q.status = 'claimed' AND q.attempt_count >= q.max_attempts THEN 'dead_lettered'
          ELSE 'claimed'
        END AS recovery_status
      FROM workspace_notification_deliveries q
      JOIN workspace_notification_destinations destination
        ON destination.workspace_id = q.workspace_id AND destination.id = q.destination_id
      WHERE (
        (q.status IN ('queued','retrying') AND (q.available_at <= now() OR destination.enabled = false))
        OR (q.status = 'claimed' AND q.claimed_at < now() - interval '5 minutes')
      )
      ORDER BY q.available_at ASC, q.id ASC
      LIMIT ${bounded}
      FOR UPDATE OF q, destination SKIP LOCKED
    ), updated AS (
      UPDATE workspace_notification_deliveries d
      SET status = c.recovery_status,
          claimed_at = CASE WHEN c.recovery_status = 'claimed' THEN now() ELSE NULL END,
          claim_token = CASE WHEN c.recovery_status = 'claimed' THEN gen_random_uuid() ELSE NULL END,
          attempt_count = CASE WHEN c.recovery_status = 'claimed' THEN d.attempt_count + 1 ELSE d.attempt_count END,
          last_error_code = CASE
            WHEN c.recovery_status = 'cancelled' THEN 'destination_disabled'
            WHEN c.recovery_status = 'dead_lettered' THEN 'worker_lease_expired_attempts_exhausted'
            ELSE d.last_error_code
          END,
          updated_at = now()
      FROM candidates c
      WHERE d.id = c.id
      RETURNING d.*, c.previous_status, c.recovery_status
    )
    SELECT u.*, destination.provider, destination.endpoint_url, destination.encrypted_secret,
      destination.key_version, destination.enabled AS destination_enabled
    FROM updated u
    JOIN workspace_notification_destinations destination
      ON destination.workspace_id = u.workspace_id AND destination.id = u.destination_id
  `);
  const rows = (claimed as unknown as { rows?: Array<Record<string, unknown>> }).rows ?? [];
  let succeeded = 0, retrying = 0, deadLettered = 0, reclaimed = 0, cancelled = 0;
  for (const row of rows) {
    if (row.recovery_status === "cancelled") { cancelled++; continue; }
    if (row.recovery_status === "dead_lettered") { deadLettered++; continue; }
    if (row.previous_status === "claimed") reclaimed++;
    if (row.status !== "claimed") continue;

    const id = Number(row.id), workspaceId = Number(row.workspace_id);
    const destinationId = String(row.destination_id), claimToken = String(row.claim_token);
    const provider = String(row.provider), attemptCount = Number(row.attempt_count), maxAttempts = Number(row.max_attempts);
    let result: SendResult;
    try {
      const config = decryptCredential<DestinationConfig>(row.encrypted_secret as Buffer, `incident-notification:${workspaceId}:${destinationId}`);
      const payload = {
        deliveryId: String(id), destinationId, idempotencyKey: String(row.idempotency_key),
        event: String(row.event_type), incidentId: String(row.incident_id ?? ""),
        workspaceId, occurredAt: new Date(String(row.created_at)).toISOString(),
        data: row.payload as Record<string, unknown>,
      };
      result = await postPinned(config.url, provider, config, payload);
    } catch {
      result = { ok: false, statusCode: null, errorCode: "delivery_configuration_invalid", responseExcerpt: "" };
    }

    if (result.ok) {
      const settled = await settleIncidentNotificationDelivery({
        id, claimToken, status: "succeeded", availableAt: null,
        statusCode: result.statusCode, errorCode: null, responseExcerpt: result.responseExcerpt,
      });
      if (settled) succeeded++;
    } else {
      const plan = planIncidentDeliveryRetry(attemptCount, maxAttempts, isIncidentDeliveryRetryable(result), new Date(), result.retryAfterMs ?? null);
      const settled = await settleIncidentNotificationDelivery({
        id, claimToken, status: plan.status, availableAt: plan.availableAt,
        statusCode: result.statusCode, errorCode: result.errorCode, responseExcerpt: result.responseExcerpt,
      });
      if (settled) {
        if (plan.status === "retrying") retrying++; else deadLettered++;
      }
    }
  }
  return { claimed: rows.filter((row) => row.status === "claimed").length, reclaimed, cancelled, succeeded, retrying, deadLettered };
}
