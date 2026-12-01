import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import {
  AGENT_IP_REQUESTS_PER_MINUTE,
  AGENT_USER_REQUESTS_PER_MINUTE,
  createRateLimitBucketHash,
  getTrustedClientIp,
} from "./rate-limit-policy";

type RateLimitBucketResult = { request_count: number; window_start: Date | string };

async function consumeBucket(
  tx: Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0],
  bucketHash: string,
): Promise<RateLimitBucketResult> {
  const result = await tx.execute(sql`
    INSERT INTO agent_api_rate_limits (bucket_hash, window_start, request_count)
    VALUES (${bucketHash}, date_trunc('minute', now()), 1)
    ON CONFLICT (bucket_hash, window_start)
    DO UPDATE SET request_count = agent_api_rate_limits.request_count + 1, updated_at = now()
    RETURNING request_count, window_start
  `);
  const row = result.rows[0] as RateLimitBucketResult | undefined;
  if (!row) throw new Error("agent_rate_limit_bucket_write_failed");
  return row;
}

export async function consumeAgentMessageRateLimit(input: {
  userId: string;
  request: Request;
}): Promise<{ allowed: boolean; retryAfterSeconds: number; limit: number; remaining: number; scope: "user" | "ip" | null }> {
  const secret = process.env.RATE_LIMIT_HASH_SECRET ?? process.env.BETTER_AUTH_SECRET;
  const userHash = createRateLimitBucketHash("user", input.userId, secret);
  const ip = getTrustedClientIp(input.request);
  const ipHash = ip && secret ? createRateLimitBucketHash("ip", ip, secret) : null;

  return getDb().transaction(async (tx) => {
    const userBucket = await consumeBucket(tx, userHash);
    const ipBucket = ipHash ? await consumeBucket(tx, ipHash) : null;
    const userAllowed = userBucket.request_count <= AGENT_USER_REQUESTS_PER_MINUTE;
    const ipAllowed = !ipBucket || ipBucket.request_count <= AGENT_IP_REQUESTS_PER_MINUTE;
    const windowStart = new Date(userBucket.window_start);
    const resetAt = Math.floor(windowStart.getTime() / 60_000) * 60_000 + 60_000;
    const retryAfterSeconds = Math.max(1, Math.ceil((resetAt - Date.now()) / 1000));

    if (!userAllowed) {
      return {
        allowed: false,
        retryAfterSeconds,
        limit: AGENT_USER_REQUESTS_PER_MINUTE,
        remaining: 0,
        scope: "user" as const,
      };
    }
    if (!ipAllowed) {
      return {
        allowed: false,
        retryAfterSeconds,
        limit: AGENT_IP_REQUESTS_PER_MINUTE,
        remaining: 0,
        scope: "ip" as const,
      };
    }
    return {
      allowed: true,
      retryAfterSeconds,
      limit: AGENT_USER_REQUESTS_PER_MINUTE,
      remaining: Math.max(0, AGENT_USER_REQUESTS_PER_MINUTE - userBucket.request_count),
      scope: null,
    };
  });
}
