import { afterEach, describe, expect, it, vi } from "vitest";
import { createPkceChallenge, hasPublishScope, normalizeScopes, refreshProviderToken, revokeProviderToken } from "./oauth-client";
import { isSocialProvider } from "./provider-registry";

describe("social OAuth policy", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("generates the RFC 7636 S256 challenge", () => {
    expect(createPkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"))
      .toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });
  it("normalizes provider scopes and derives publish capability from explicit permission", () => {
    expect(normalizeScopes("tweet.read tweet.write tweet.write", [])).toEqual(["tweet.read", "tweet.write"]);
    expect(normalizeScopes("", ["tweet.write"])).toEqual([]);
    expect(normalizeScopes(undefined, ["tweet.write"])).toEqual(["tweet.write"]);
    expect(hasPublishScope("x", ["tweet.read"])).toBe(false);
    expect(hasPublishScope("x", ["tweet.write"])).toBe(true);
    expect(hasPublishScope("linkedin", ["openid", "w_member_social"])).toBe(true);
    expect(hasPublishScope("linkedin", ["openid"])).toBe(false);
  });
  it("revokes X user tokens through the confidential OAuth 2.0 endpoint", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(_input)).toBe("https://api.x.com/2/oauth2/revoke");
      expect(init?.method).toBe("POST");
      expect(new Headers(init?.headers).get("authorization")).toBe(
        `Basic ${Buffer.from("client-id:client-secret").toString("base64")}`,
      );
      expect(String(init?.body)).toContain("token=refresh-token");
      return new Response(null, { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(revokeProviderToken({ config: {
      id: "x", label: "X", clientId: "client-id", clientSecret: "client-secret",
      authorizationUrl: "https://provider.example/authorize", tokenUrl: "https://provider.example/token",
      profileUrl: "https://provider.example/me", scopes: [], supportsPkce: true,
    }, token: "refresh-token" })).resolves.toBe("revoked");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not claim provider-side revocation for LinkedIn without a supported contract", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(revokeProviderToken({ config: {
      id: "linkedin", label: "LinkedIn", clientId: "client-id", clientSecret: "client-secret",
      authorizationUrl: "https://provider.example/authorize", tokenUrl: "https://provider.example/token",
      profileUrl: "https://provider.example/me", scopes: [], supportsPkce: false,
    }, token: "access-token" })).resolves.toBe("unsupported");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [429, "oauth_rate_limited"],
    [503, "oauth_provider_unavailable"],
    [401, "oauth_provider_rejected"],
  ])("maps X revocation HTTP %s to a safe error", async (status, errorCode) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status })));
    await expect(revokeProviderToken({ config: {
      id: "x", label: "X", clientId: "client-id", clientSecret: "client-secret",
      authorizationUrl: "https://provider.example/authorize", tokenUrl: "https://provider.example/token",
      profileUrl: "https://provider.example/me", scopes: [], supportsPkce: true,
    }, token: "refresh-token" })).rejects.toThrow(errorCode);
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

  it.each([
    [{ access_token: "" }, "oauth_access_token_invalid"],
    [{ access_token: "new-access", refresh_token: "" }, "oauth_refresh_token_invalid"],
    [{ access_token: "new-access", refresh_token: null }, "oauth_refresh_token_invalid"],
    [{ access_token: "new-access", token_type: "MAC" }, "oauth_token_type_unsupported"],
    [{ access_token: "new-access", scope: ["users.read"] }, "oauth_scope_invalid"],
    [{ access_token: "new-access", expires_in: 1.5 }, "oauth_expiry_invalid"],
    [{ access_token: "new-access", expires_in: 31_536_001 }, "oauth_expiry_invalid"],
  ] as const)("rejects malformed or unsupported token fields", async (payload, errorCode) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(payload), {
      status: 200, headers: { "content-type": "application/json" },
    })));

    await expect(refreshProviderToken({ config, refreshToken: "refresh" })).rejects.toThrow(errorCode);
  });

  it("rejects array-shaped token responses", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", {
      status: 200, headers: { "content-type": "application/json" },
    })));

    await expect(refreshProviderToken({ config, refreshToken: "refresh" }))
      .rejects.toThrow("oauth_token_response_invalid");
  });
});
