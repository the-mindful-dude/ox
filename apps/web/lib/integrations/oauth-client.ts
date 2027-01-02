import { createHash } from "node:crypto";
import type { OAuthProviderConfig, SocialProvider } from "./provider-registry";

export type OAuthTokenSet = { access_token: string; refresh_token?: string; expires_in?: number; scope?: string; token_type?: string };
export type SocialProfile = { id: string; handle: string; displayName: string; imageUrl: string | null; metadata: Record<string, unknown> };

function parseToken(value: unknown): OAuthTokenSet {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("oauth_token_response_invalid");
  }
  const token = value as Record<string, unknown>;
  if (typeof token.access_token !== "string" || token.access_token.length === 0 || token.access_token.length > 16_384) {
    throw new Error("oauth_access_token_invalid");
  }
  if (token.refresh_token !== undefined && (
    typeof token.refresh_token !== "string" || token.refresh_token.length === 0 || token.refresh_token.length > 16_384
  )) {
    throw new Error("oauth_refresh_token_invalid");
  }
  if (token.token_type !== undefined && (
    typeof token.token_type !== "string" || token.token_type.toLowerCase() !== "bearer"
  )) {
    throw new Error("oauth_token_type_unsupported");
  }
  if (token.scope !== undefined && (
    typeof token.scope !== "string" || token.scope.length > 4_096
  )) {
    throw new Error("oauth_scope_invalid");
  }
  if (token.expires_in !== undefined && (
    typeof token.expires_in !== "number" || !Number.isSafeInteger(token.expires_in)
    || token.expires_in <= 0 || token.expires_in > 31_536_000
  )) {
    throw new Error("oauth_expiry_invalid");
  }
  return token as OAuthTokenSet;
}
async function readJson(response: Response): Promise<unknown> {
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(response.status === 429 ? "oauth_rate_limited" : response.status >= 500 ? "oauth_provider_unavailable" : "oauth_provider_rejected");
  return body;
}
function basicAuth(config: OAuthProviderConfig) {
  return `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64")}`;
}
async function tokenRequest(config: OAuthProviderConfig, body: URLSearchParams): Promise<OAuthTokenSet> {
  if (config.id === "linkedin") {
    body.set("client_id", config.clientId);
    body.set("client_secret", config.clientSecret);
  }
  const response = await fetch(config.tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...(config.id === "x" ? { authorization: basicAuth(config) } : {}) },
    body, signal: AbortSignal.timeout(12_000), cache: "no-store",
  });
  return parseToken(await readJson(response));
}
export async function exchangeAuthorizationCode(input: {
  config: OAuthProviderConfig; code: string; redirectUri: string; codeVerifier: string;
}): Promise<OAuthTokenSet> {
  const body = new URLSearchParams({
    grant_type: "authorization_code", code: input.code, redirect_uri: input.redirectUri,
  });
  if (input.config.supportsPkce) body.set("code_verifier", input.codeVerifier);
  return tokenRequest(input.config, body);
}
export async function refreshProviderToken(input: { config: OAuthProviderConfig; refreshToken: string }): Promise<OAuthTokenSet> {
  return tokenRequest(input.config, new URLSearchParams({ grant_type: "refresh_token", refresh_token: input.refreshToken }));
}
export async function fetchSocialProfile(provider: SocialProvider, accessToken: string): Promise<SocialProfile> {
  const endpoint = provider === "x"
    ? "https://api.x.com/2/users/me?user.fields=name,username,profile_image_url"
    : "https://api.linkedin.com/v2/userinfo";
  const response = await fetch(endpoint, {
    headers: { authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(10_000), cache: "no-store",
  });
  const payload = await readJson(response);
  if (!payload || typeof payload !== "object") throw new Error("oauth_profile_invalid");
  const data = provider === "x" ? (payload as { data?: Record<string, unknown> }).data : payload as Record<string, unknown>;
  if (!data || (typeof data.id !== "string" && typeof data.sub !== "string")) throw new Error("oauth_profile_id_missing");
  const id = String(data.id ?? data.sub);
  const handle = provider === "x" ? String(data.username ?? id) : String(data.name ?? id);
  const displayName = String(data.name ?? handle);
  const imageUrl = typeof data.profile_image_url === "string" ? data.profile_image_url : typeof data.picture === "string" ? data.picture : null;
  return { id, handle, displayName, imageUrl, metadata: provider === "linkedin" ? { authorUrn: `urn:li:person:${id}` } : {} };
}
export function createPkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}
export function normalizeScopes(scope: string | undefined, fallback: string[]): string[] {
  return scope === undefined ? fallback : [...new Set(scope.split(/[\s,]+/).filter(Boolean))].sort();
}
export function hasPublishScope(provider: SocialProvider, scopes: string[]): boolean {
  return provider === "x" ? scopes.includes("tweet.write") : scopes.includes("w_member_social");
}

export async function revokeProviderToken(input: {
  config: OAuthProviderConfig;
  token: string;
}): Promise<"revoked" | "unsupported"> {
  if (input.config.id !== "x") return "unsupported";
  if (!input.token || input.token.length > 16_384) {
    throw new Error("oauth_revocation_token_invalid");
  }
  const response = await fetch("https://api.x.com/2/oauth2/revoke", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization: basicAuth(input.config),
    },
    body: new URLSearchParams({ token: input.token }),
    signal: AbortSignal.timeout(12_000),
    cache: "no-store",
  });
  if (!response.ok) {
    if (response.status === 429) throw new Error("oauth_rate_limited");
    if (response.status >= 500) throw new Error("oauth_provider_unavailable");
    throw new Error("oauth_provider_rejected");
  }
  return "revoked";
}
