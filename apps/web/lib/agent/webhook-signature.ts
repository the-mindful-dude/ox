import { createHmac, timingSafeEqual } from "node:crypto";
export const WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS = 300;
export const WEBHOOK_MAX_BODY_BYTES = 64 * 1024;
export function isFreshWebhookTimestamp(timestamp: string, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  if (!/^\d{10}$/.test(timestamp)) return false;
  const value = Number(timestamp);
  return Number.isSafeInteger(value) && Math.abs(nowSeconds - value) <= WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS;
}
export function createWebhookSignature(secret: string, timestamp: string, rawBody: string | Buffer): string {
  return "sha256=" + createHmac("sha256", secret).update(timestamp + ".", "utf8").update(rawBody).digest("hex");
}
export function verifyWebhookSignature(secret: string, timestamp: string, rawBody: string | Buffer, signature: string): boolean {
  if (!/^sha256=[a-f0-9]{64}$/i.test(signature)) return false;
  const expected = Buffer.from(createWebhookSignature(secret, timestamp, rawBody).slice(7), "hex");
  const supplied = Buffer.from(signature.slice(7), "hex");
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}