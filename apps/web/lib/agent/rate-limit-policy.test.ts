import { describe, expect, it } from "vitest";
import {
  AGENT_IP_REQUESTS_PER_MINUTE,
  AGENT_USER_REQUESTS_PER_MINUTE,
  createRateLimitBucketHash,
  getTrustedClientIp,
} from "./rate-limit-policy";

describe("agent API rate-limit policy", () => {
  it("uses bounded user and shared-IP windows", () => {
    expect(AGENT_USER_REQUESTS_PER_MINUTE).toBe(12);
    expect(AGENT_IP_REQUESTS_PER_MINUTE).toBe(60);
  });

  it("accepts only a single valid trusted proxy IP header", () => {
    expect(getTrustedClientIp(new Request("https://ox.invalid", { headers: { "x-real-ip": "203.0.113.4" } }))).toBe("203.0.113.4");
    expect(getTrustedClientIp(new Request("https://ox.invalid", { headers: { "x-real-ip": "203.0.113.4, 10.0.0.1" } }))).toBeNull();
    expect(getTrustedClientIp(new Request("https://ox.invalid", { headers: { "x-real-ip": "not-an-ip" } }))).toBeNull();
    expect(getTrustedClientIp(new Request("https://ox.invalid"))).toBeNull();
  });

  it("hashes scope values without retaining raw user IDs or IP addresses", () => {
    const a = createRateLimitBucketHash("ip", "203.0.113.4", "test-secret");
    expect(a).toMatch(/^[a-f0-9]{64}$/);
    expect(a).not.toContain("203.0.113.4");
    expect(createRateLimitBucketHash("ip", "203.0.113.4", "other-secret")).not.toBe(a);
    expect(createRateLimitBucketHash("user", "user-1")).not.toBe(createRateLimitBucketHash("ip", "user-1"));
  });
});
