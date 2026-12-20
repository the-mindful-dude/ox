import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isMonitorAddressAllowed, validateHttpMonitorUrl } from "@/lib/agent/http-monitor";
import {
  createIncidentWebhookSignature,
  getIncidentDeliveryIdempotencyHeaders,
  getIncidentRetryAfterDelayMs,
} from "@/lib/agent/incident-notification-policy";

export type IncidentNotificationDestinationConfig = {
  url: string;
  signingSecret?: string;
  bearerToken?: string;
  apiKey?: string;
  to?: string;
  from?: string;
  accountSid?: string;
  authToken?: string;
};
export type IncidentNotificationPayload = {
  deliveryId: string;
  destinationId: string;
  idempotencyKey: string;
  event: string;
  incidentId: string;
  workspaceId: number;
  occurredAt: string;
  data: Record<string, unknown>;
};
export type IncidentNotificationSendResult = {
  ok: boolean;
  statusCode: number | null;
  errorCode: string | null;
  responseExcerpt: string;
  retryAfterMs?: number | null;
};
type ResolvedAddress = { address: string; family: number };
type PinnedRequest = { url: URL; address: string; family: number; headers: Record<string, string>; body: string; timeoutMs: number };
type TransportDependencies = {
  resolveAddresses: (hostname: string) => Promise<ResolvedAddress[]>;
  sendRequest: (input: PinnedRequest) => Promise<IncidentNotificationSendResult>;
};

function providerBody(provider: string, payload: IncidentNotificationPayload, config: IncidentNotificationDestinationConfig) {
  const reference = payload.incidentId ? `incident ${payload.incidentId}` : typeof payload.data.alertKey === "string" ? `alert ${payload.data.alertKey}` : "test delivery";
  const text = `[${payload.event}] ${String(payload.data.title ?? "Monitor alert")} — ${reference}`;
  if (provider === "slack") return { text, blocks: [{ type: "section", text: { type: "mrkdwn", text } }, { type: "context", elements: [{ type: "mrkdwn", text: `Workspace ${payload.workspaceId} · ${payload.occurredAt}` }] }] };
  if (provider === "discord") return { content: text, allowed_mentions: { parse: [] } };
  if (provider === "email") return {
    from: config.from,
    to: [config.to],
    subject: `${payload.event.startsWith("automation.worker.") ? "OX automation alert" : payload.event.startsWith("monitor.slo.") ? "OX SLO alert" : "OX incident"}: ${String(payload.data.title ?? payload.data.sloName ?? payload.event)}`,
    text: text + `\nWorkspace: ${payload.workspaceId}\nSeverity: ${String(payload.data.severity ?? "info")}\nOccurred: ${payload.occurredAt}`,
  };
  return payload;
}

async function resolvePublicAddresses(hostname: string) {
  return lookup(hostname, { all: true, verbatim: true });
}

function sendPinnedHttpsRequest(input: PinnedRequest): Promise<IncidentNotificationSendResult> {
  return new Promise((resolve) => {
    let settled = false;
    let responseText = "";
    let responseBytes = 0;
    let timer: ReturnType<typeof setTimeout>;
    const finish = (result: IncidentNotificationSendResult) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(result);
      }
    };
    const request = httpsRequest(input.url, {
      method: "POST",
      agent: false,
      maxHeaderSize: 8 * 1024,
      headers: input.headers,
      lookup: (_hostname, _options, callback) => callback(null, input.address, input.family),
      servername: input.url.hostname,
      rejectUnauthorized: true,
    }, (response) => {
      response.on("data", (chunk: Buffer) => {
        responseBytes += chunk.byteLength;
        if (responseBytes > 8 * 1024) {
          response.destroy();
          finish({ ok: false, statusCode: response.statusCode ?? null, errorCode: "response_too_large", responseExcerpt: responseText.slice(0, 512) });
          return;
        }
        if (responseText.length < 512) responseText += chunk.toString("utf8").slice(0, 512 - responseText.length);
      });
      response.on("end", () => {
        const statusCode = response.statusCode ?? 0;
        finish({
          ok: statusCode >= 200 && statusCode < 300,
          statusCode,
          errorCode: statusCode >= 200 && statusCode < 300 ? null : statusCode === 429 ? "rate_limited" : statusCode >= 500 ? "remote_server_error" : "remote_rejected",
          responseExcerpt: responseText.replace(/[\r\n\t]+/g, " ").slice(0, 512),
          retryAfterMs: getIncidentRetryAfterDelayMs(response.headers["retry-after"]),
        });
      });
      response.on("error", () => finish({ ok: false, statusCode: response.statusCode ?? null, errorCode: "response_failed", responseExcerpt: "" }));
    });
    timer = setTimeout(() => {
      request.destroy();
      finish({ ok: false, statusCode: null, errorCode: "timeout", responseExcerpt: "" });
    }, input.timeoutMs);
    request.on("error", () => finish({ ok: false, statusCode: null, errorCode: "request_failed", responseExcerpt: "" }));
    request.end(input.body);
  });
}
const productionDependencies: TransportDependencies = { resolveAddresses: resolvePublicAddresses, sendRequest: sendPinnedHttpsRequest };

/**
 * Executes the same pinned, SSRF-checked send path in production and tests.
 * Tests substitute DNS/transport boundaries without weakening production
 * public-address validation, TLS verification, timeout or response-size limits.
 */
export async function postPinnedIncidentNotification(
  urlInput: string,
  provider: string,
  config: IncidentNotificationDestinationConfig,
  payload: IncidentNotificationPayload,
  dependencies: TransportDependencies = productionDependencies,
): Promise<IncidentNotificationSendResult> {
  const url = validateHttpMonitorUrl(urlInput);
  if (!url) return { ok: false, statusCode: null, errorCode: "invalid_target", responseExcerpt: "" };
  let addresses: ResolvedAddress[];
  try { addresses = await dependencies.resolveAddresses(url.hostname); }
  catch { return { ok: false, statusCode: null, errorCode: "dns_failed", responseExcerpt: "" }; }
  if (!addresses.length || addresses.some((entry) => !isMonitorAddressAllowed(entry.address, entry.family))) {
    return { ok: false, statusCode: null, errorCode: "blocked_address", responseExcerpt: "" };
  }

  const target = addresses[0]!;
  const timestamp = Math.floor(Date.now() / 1000).toString();
  let body: string;
  const headers: Record<string, string> = {
    "user-agent": "OX-Incident-Delivery/1.0",
    ...getIncidentDeliveryIdempotencyHeaders(provider, payload.idempotencyKey, payload.destinationId),
  };
  if (provider === "sms") {
    body = new URLSearchParams({
      To: config.to ?? "",
      From: config.from ?? "",
      Body: `[${payload.event}] ${String(payload.data.title ?? "OX monitor alert")} — ${typeof payload.data.alertKey === "string" ? "alert " + payload.data.alertKey : "severity " + String(payload.data.severity ?? "info")}`.slice(0, 1400),
    }).toString();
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
  return dependencies.sendRequest({ url, address: target.address, family: target.family, headers, body, timeoutMs: 5_000 });
}
