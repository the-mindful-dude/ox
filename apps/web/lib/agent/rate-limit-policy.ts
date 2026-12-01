import { createHash, createHmac } from "node:crypto";
import { isIP } from "node:net";

export const AGENT_USER_REQUESTS_PER_MINUTE = 12;
export const AGENT_IP_REQUESTS_PER_MINUTE = 60;

export function getTrustedClientIp(request: Request): string | null {
  const candidate = request.headers.get("x-real-ip")?.trim();
  if (!candidate || candidate.length > 64 || isIP(candidate) === 0) return null;
  return candidate;
}

export function createRateLimitBucketHash(scope: "user" | "ip", value: string, secret?: string): string {
  const material = `ox-agent-api-rate-limit:v1:${scope}:${value}`;
  return secret
    ? createHmac("sha256", secret).update(material).digest("hex")
    : createHash("sha256").update(material).digest("hex");
}
