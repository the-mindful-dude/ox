import { describe, expect, it } from "vitest";
import { hashPublishingReconciliationRequest } from "@/lib/content/publishing-reconciliation";

describe("publishing reconciliation idempotency", () => {
  it("hashes equivalent normalized requests deterministically", () => {
    const request = {
      decision: "published" as const,
      comment: "Confirmed in the provider account.",
      providerPostId: "post-123",
      canonicalUrl: "https://x.com/account/status/123",
    };

    expect(hashPublishingReconciliationRequest(request))
      .toBe(hashPublishingReconciliationRequest({ ...request }));
  });

  it("distinguishes decisions, comments and provider identities", () => {
    const request = {
      decision: "published" as const,
      comment: "Confirmed in the provider account.",
      providerPostId: "post-123",
      canonicalUrl: "https://x.com/account/status/123",
    };
    const baseline = hashPublishingReconciliationRequest(request);

    expect(hashPublishingReconciliationRequest({ ...request, decision: "not_published" })).not.toBe(baseline);
    expect(hashPublishingReconciliationRequest({ ...request, comment: "Different verified outcome." })).not.toBe(baseline);
    expect(hashPublishingReconciliationRequest({ ...request, providerPostId: "post-456" })).not.toBe(baseline);
    expect(hashPublishingReconciliationRequest({ ...request, canonicalUrl: "https://x.com/account/status/456" })).not.toBe(baseline);
  });
});
