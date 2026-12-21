import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { request as httpsRequest } from "node:https";
import { createHash } from "node:crypto";
export const HTTP_MONITOR_MAX_BODY_BYTES = 64 * 1024;
export const HTTP_MONITOR_TIMEOUT_MS = 5_000;
export const HTTP_MONITOR_MIN_INTERVAL_MINUTES = 5;
export const HTTP_MONITOR_MAX_INTERVAL_MINUTES = 1_440;
const blockedIPv4 = new BlockList();
const blockedIPv6 = new BlockList();
for (const [subnet, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blockedIPv4.addSubnet(subnet, prefix, "ipv4");
for (const [subnet, prefix] of [
  ["::", 128], ["::1", 128], ["::ffff:0:0", 96], ["64:ff9b::", 96], ["100::", 64],
  ["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
] as const) blockedIPv6.addSubnet(subnet, prefix, "ipv6");
export type HttpMonitorConfig = { monitorType: "http_endpoint"; url: string; intervalMinutes: number; expectedStatus?: number; maxLatencyMs?: number; containsText?: string; alertOnContentChange?: boolean; jsonPath?: string; jsonExpected?: string; failureThreshold: number; recoveryThreshold: number };
export function parseHttpMonitorConfig(value: unknown): HttpMonitorConfig | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const config = value as Record<string, unknown>;
  if (config.monitorType !== "http_endpoint" || typeof config.url !== "string" || config.url.length > 2_048) return null;
  const interval = config.intervalMinutes ?? 60;
  if (!Number.isInteger(interval) || (interval as number) < 5 || (interval as number) > 1_440) return null;
  const failureThreshold = config.failureThreshold ?? 1;
  const recoveryThreshold = config.recoveryThreshold ?? 1;
  if (!Number.isInteger(failureThreshold) || (failureThreshold as number) < 1 || (failureThreshold as number) > 10) return null;
  if (!Number.isInteger(recoveryThreshold) || (recoveryThreshold as number) < 1 || (recoveryThreshold as number) > 10) return null;
  if (config.expectedStatus !== undefined && (!Number.isInteger(config.expectedStatus) || (config.expectedStatus as number) < 100 || (config.expectedStatus as number) > 599)) return null;
  if (config.maxLatencyMs !== undefined && (!Number.isInteger(config.maxLatencyMs) || (config.maxLatencyMs as number) < 100 || (config.maxLatencyMs as number) > 30_000)) return null;
  if (config.containsText !== undefined && (typeof config.containsText !== "string" || config.containsText.length < 1 || config.containsText.length > 500)) return null;
  if (config.alertOnContentChange !== undefined && typeof config.alertOnContentChange !== "boolean") return null;
  if (config.jsonPath !== undefined && (typeof config.jsonPath !== "string" || !isSafeJsonPath(config.jsonPath))) return null;
  if (config.jsonExpected !== undefined && (typeof config.jsonExpected !== "string" || config.jsonExpected.length > 500)) return null;
  if ((config.jsonPath === undefined) !== (config.jsonExpected === undefined)) return null;
  if (config.jsonExpected !== undefined) { try { JSON.parse(config.jsonExpected); } catch { return null; } }
  return { monitorType: "http_endpoint", url: config.url, intervalMinutes: interval as number,
    ...(config.expectedStatus !== undefined ? { expectedStatus: config.expectedStatus as number } : {}),
    ...(config.maxLatencyMs !== undefined ? { maxLatencyMs: config.maxLatencyMs as number } : {}),
    ...(config.containsText !== undefined ? { containsText: config.containsText as string } : {}),
    ...(config.alertOnContentChange !== undefined ? { alertOnContentChange: config.alertOnContentChange } : {}),
    ...(config.jsonPath !== undefined ? { jsonPath: config.jsonPath as string, jsonExpected: JSON.stringify(JSON.parse(config.jsonExpected as string)) } : {}), failureThreshold: failureThreshold as number, recoveryThreshold: recoveryThreshold as number };
}
export function validateHttpMonitorUrl(input: string): URL | null {
  try {
    const url = new URL(input);
    if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) return null;
    if (!url.hostname || url.hostname.endsWith(".") || url.hostname === "localhost" || url.hostname.endsWith(".localhost") || url.hostname.endsWith(".local") || isIP(url.hostname)) return null;
    if (url.hostname.length > 253 || !url.hostname.includes(".")) return null;
    url.hash = ""; return url;
  } catch { return null; }
}
export function isMonitorAddressAllowed(address: string, family: number): boolean {
  if (family !== 4 && family !== 6) return false;
  return family === 4 ? !blockedIPv4.check(address, "ipv4") : !blockedIPv6.check(address, "ipv6");
}
/** Restricted JSONPath: root, dot properties and numeric array indexes only. */
export function isSafeJsonPath(path: string): boolean {
  return path.length >= 2 && path.length <= 200 && /^\$(?:\.[A-Za-z_][A-Za-z0-9_]{0,63}|\[(?:0|[1-9][0-9]{0,5})\])*$/.test(path);
}
export function readSafeJsonPath(value: unknown, path: string): { found: boolean; value?: unknown } {
  if (!isSafeJsonPath(path)) return { found: false };
  const tokens = path.slice(1).match(/\.[A-Za-z_][A-Za-z0-9_]*|\[\d+\]/g) ?? [];
  let current: unknown = value;
  for (const token of tokens) {
    const key = token.startsWith(".") ? token.slice(1) : Number(token.slice(1, -1));
    if (Array.isArray(current) && typeof key === "number" && key < current.length) current = current[key];
    else if (current !== null && typeof current === "object" && typeof key === "string" && Object.hasOwn(current, key)) current = (current as Record<string, unknown>)[key];
    else return { found: false };
  }
  return { found: true, value: current };
}
export type HttpProbeResult = { ok: boolean; statusCode: number | null; latencyMs: number; contentHash: string | null; bodyText: string; errorCode: string | null };
/** Resolve and validate all DNS answers, then pin the HTTPS request to a validated address. */
export async function probeHttpEndpoint(input: string): Promise<HttpProbeResult> {
  const url = validateHttpMonitorUrl(input);
  if (!url) return { ok: false, statusCode: null, latencyMs: 0, contentHash: null, bodyText: "", errorCode: "invalid_target" };
  let addresses;
  try { addresses = await lookup(url.hostname, { all: true, verbatim: true }); }
  catch { return { ok: false, statusCode: null, latencyMs: 0, contentHash: null, bodyText: "", errorCode: "dns_failed" }; }
  if (!addresses.length || addresses.some((entry) => !isMonitorAddressAllowed(entry.address, entry.family))) return { ok: false, statusCode: null, latencyMs: 0, contentHash: null, bodyText: "", errorCode: "blocked_address" };
  const target = addresses[0]!;
  const started = performance.now();
  return new Promise((resolve) => {
    let settled = false; let body = Buffer.alloc(0); let deadline: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: HttpProbeResult) => { if (!settled) { settled = true; if (deadline) clearTimeout(deadline); resolve(result); } };
    const request = httpsRequest(url, {
      method: "GET", agent: false, maxHeaderSize: 8 * 1024,
      headers: { accept: "text/html,application/json,text/plain;q=0.9,*/*;q=0.1", "accept-encoding": "identity", "user-agent": "OX-Monitor/1.0" },
      lookup: (_hostname, _options, callback) => callback(null, target.address, target.family),
      servername: url.hostname, rejectUnauthorized: true,
    }, (response) => {
      if (response.statusCode && response.statusCode >= 300 && response.statusCode < 400) {
        response.destroy(); finish({ ok: false, statusCode: response.statusCode, latencyMs: Math.round(performance.now() - started), contentHash: null, bodyText: "", errorCode: "redirect_blocked" }); return;
      }
      response.on("data", (chunk: Buffer) => {
        body = Buffer.concat([body, chunk]);
        if (body.byteLength > HTTP_MONITOR_MAX_BODY_BYTES) { response.destroy(); finish({ ok: false, statusCode: response.statusCode ?? null, latencyMs: Math.round(performance.now() - started), contentHash: null, bodyText: "", errorCode: "response_too_large" }); }
      });
      response.on("end", () => finish({ ok: true, statusCode: response.statusCode ?? null, latencyMs: Math.round(performance.now() - started), contentHash: createHash("sha256").update(body).digest("hex"), bodyText: body.toString("utf8"), errorCode: null }));
      response.on("error", () => finish({ ok: false, statusCode: response.statusCode ?? null, latencyMs: Math.round(performance.now() - started), contentHash: null, bodyText: "", errorCode: "response_failed" }));
    });
    deadline = setTimeout(() => { request.destroy(new Error("timeout")); finish({ ok: false, statusCode: null, latencyMs: Math.round(performance.now() - started), contentHash: null, bodyText: "", errorCode: "timeout" }); }, HTTP_MONITOR_TIMEOUT_MS);
    request.on("error", (error: NodeJS.ErrnoException) => finish({ ok: false, statusCode: null, latencyMs: Math.round(performance.now() - started), contentHash: null, bodyText: "", errorCode: error.code === "CERT_HAS_EXPIRED" || error.code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE" ? "tls_invalid" : error.message === "timeout" ? "timeout" : "request_failed" }));
    request.end();
  });
}
