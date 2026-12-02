import { afterEach, describe, expect, it, vi } from "vitest";
import { publishSocialPost, SocialPublishError } from "./social-publishers";

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.LINKEDIN_API_VERSION;
});

describe("social text publishing adapters", () => {
  it("creates an X post and returns the canonical URL", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ data: { id: "189" } }, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await publishSocialPost({
      provider: "x", accessToken: "token", handle: "ox_app", providerMetadata: {}, body: "A test post",
    });
    expect(fetchMock).toHaveBeenCalledWith("https://api.x.com/2/tweets", expect.objectContaining({
      method: "POST", body: JSON.stringify({ text: "A test post" }),
    }));
    expect(result).toEqual({
      providerPostId: "189", canonicalUrl: "https://x.com/ox_app/status/189", metadata: {},
    });
  });

  it("retries an explicit provider rate limit but quarantines ambiguous server errors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({}, { status: 429 })));
    await expect(publishSocialPost({
      provider: "x", accessToken: "token", handle: "ox", providerMetadata: {}, body: "text",
    })).rejects.toMatchObject({ retryable: true, ambiguous: false, code: "provider_rate_limited" });

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({}, { status: 503 })));
    await expect(publishSocialPost({
      provider: "x", accessToken: "token", handle: "ox", providerMetadata: {}, body: "text",
    })).rejects.toMatchObject({ retryable: false, ambiguous: true, code: "provider_server_error" });
  });

  it("does not retry an unknown network outcome", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("socket closed")));
    await expect(publishSocialPost({
      provider: "x", accessToken: "token", handle: "ox", providerMetadata: {}, body: "text",
    })).rejects.toMatchObject({ retryable: false, ambiguous: true, code: "provider_outcome_unknown" });
  });

  it("uses the versioned LinkedIn Posts API for member text posts", async () => {
    process.env.LINKEDIN_API_VERSION = "202609";
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, {
      status: 201, headers: { "x-restli-id": "urn:li:share:456" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await publishSocialPost({
      provider: "linkedin", accessToken: "token", handle: "Member",
      providerMetadata: { authorUrn: "urn:li:person:abc" }, body: "Hello LinkedIn",
    });
    expect(fetchMock).toHaveBeenCalledWith("https://api.linkedin.com/rest/posts", expect.objectContaining({
      method: "POST",
      headers: expect.objectContaining({ "linkedin-version": "202609", "x-restli-protocol-version": "2.0.0" }),
    }));
    expect(result.providerPostId).toBe("urn:li:share:456");
  });

  it("fails closed when the LinkedIn API version is absent", async () => {
    await expect(publishSocialPost({
      provider: "linkedin", accessToken: "token", handle: "Member",
      providerMetadata: { authorUrn: "urn:li:person:abc" }, body: "text",
    })).rejects.toBeInstanceOf(SocialPublishError);
  });
});
