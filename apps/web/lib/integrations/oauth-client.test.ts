import { afterEach, describe, expect, it, vi } from "vitest";
import { createPkceChallenge, hasPublishScope, normalizeScopes, refreshProviderToken } from "./oauth-client";
import { isSocialProvider } from "./provider-registry";

describe("social OAuth policy", () => {
  it("generates the RFC 7636 S256 challenge", () => {
    expect(createPkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"))
      .toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });
  it("normalizes provider scopes and derives publish capability from explicit permission", () => {
    expect(normalizeScopes("tweet.read tweet.write tweet.write", [])).toEqual(["tweet.read", "tweet.write"]);
    expect(hasPublishScope("x", ["tweet.read"])).toBe(false);
    expect(hasPublishScope("x", ["tweet.write"])).toBe(true);
    expect(hasPublishScope("linkedin", ["openid", "w_member_social"])).toBe(true);
    expect(hasPublishScope("linkedin", ["openid"])).toBe(false);
  });
  it("accepts only implemented social provider identifiers", () => {
    expect(isSocialProvider("x")).toBe(true);
    expect(isSocialProvider("linkedin")).toBe(true);
    expect(isSocialProvider("facebook_page")).toBe(false);
    expect(isSocialProvider("daily_dev")).toBe(false);
  });
});

describe("OAuth token refresh", () => {
  afterEach(() => vi.unstubAllGlobals());

  const config = {
    id: "x" as const,
    label: "X",
    clientId: "client-id",
    clientSecret: "client-secret",
    authorizationUrl: "https://provider.example/authorize",
    tokenUrl: "https://provider.example/token",
    profileUrl: "https://provider.example/me",
    scopes: ["users.read", "tweet.write", "offline.access"],
    supportsPkce: true,
  };

  it("uses the refresh-token grant and accepts rotated token credentials", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.method).toBe("POST");
      expect(String(init?.body)).toContain("grant_type=refresh_token");
      expect(String(init?.body)).toContain("refresh_token=old-refresh");
      return new Response(JSON.stringify({
        access_token: "new-access",
        refresh_token: "new-refresh",
        expires_in: 3600,
        scope: "users.read tweet.write",
      }), { status: 200, headers: { "content-type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(refreshProviderToken({ config, refreshToken: "old-refresh" })).resolves.toMatchObject({
      access_token: "new-access",
      refresh_token: "new-refresh",
      expires_in: 3600,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])("rejects invalid provider expiry values: %s", async (expiresIn) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      access_token: "new-access",
      expires_in: expiresIn,
    }), { status: 200, headers: { "content-type": "application/json" } })));

    await expect(refreshProviderToken({ config, refreshToken: "refresh" })).rejects.toThrow("oauth_expiry_invalid");
  });
});
