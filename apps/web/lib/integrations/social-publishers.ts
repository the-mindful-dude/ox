import type { SocialProvider } from "./provider-registry";
import { validateDraftContent } from "@/lib/content/platform-constraints";

export class SocialPublishError extends Error {
  constructor(message: string, readonly code: string, readonly retryable: boolean, readonly ambiguous: boolean) {
    super(message); this.name = "SocialPublishError";
  }
}
async function parseResponse(response: Response): Promise<Record<string, unknown>> {
  const data = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (response.ok) return data;
  if (response.status === 429) throw new SocialPublishError("Provider rate limit reached.", "provider_rate_limited", true, false);
  if (response.status >= 500) throw new SocialPublishError("Provider server error.", "provider_server_error", false, true);
  if (response.status === 401 || response.status === 403) throw new SocialPublishError("Provider authorization failed.", "provider_authorization_failed", false, false);
  throw new SocialPublishError("Provider rejected the post.", `provider_http_${response.status}`, false, false);
}
export async function publishSocialPost(input: {
  provider: SocialProvider; accessToken: string; handle: string;
  providerMetadata: Record<string, unknown>; body: string;
}): Promise<{ providerPostId: string; canonicalUrl: string | null; metadata: Record<string, unknown> }> {
  try {
    const preflight = validateDraftContent(input.provider, input.body);
    if (!preflight.ok) throw new SocialPublishError(preflight.error ?? "Platform content validation failed.", "content_platform_limit_exceeded", false, false);
    if (input.provider === "x") {
      const response = await fetch("https://api.x.com/2/tweets", {
        method: "POST", headers: { authorization: `Bearer ${input.accessToken}`, "content-type": "application/json" },
        body: JSON.stringify({ text: input.body }), signal: AbortSignal.timeout(15_000), cache: "no-store",
      });
      const payload = await parseResponse(response);
      const id = (payload.data as Record<string, unknown> | undefined)?.id;
      if (typeof id !== "string") throw new SocialPublishError("X returned no post identifier.", "provider_response_invalid", false, true);
      return { providerPostId: id, canonicalUrl: `https://x.com/${encodeURIComponent(input.handle)}/status/${id}`, metadata: {} };
    }
    const version = process.env.LINKEDIN_API_VERSION;
    if (!version || !/^20\d{4}$/.test(version)) throw new SocialPublishError("LinkedIn API version is not configured.", "linkedin_api_version_missing", false, false);
    const author = input.providerMetadata.authorUrn;
    if (typeof author !== "string" || !author.startsWith("urn:li:person:")) throw new SocialPublishError("LinkedIn member identity is unavailable.", "linkedin_author_missing", false, false);
    const response = await fetch("https://api.linkedin.com/rest/posts", {
      method: "POST",
      headers: { authorization: `Bearer ${input.accessToken}`, "content-type": "application/json",
        "linkedin-version": version, "x-restli-protocol-version": "2.0.0" },
      body: JSON.stringify({
        author, commentary: input.body, visibility: "PUBLIC",
        distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
        lifecycleState: "PUBLISHED", isReshareDisabledByAuthor: false,
      }),
      signal: AbortSignal.timeout(15_000), cache: "no-store",
    });
    const payload = await parseResponse(response);
    const id = response.headers.get("x-restli-id") || (typeof payload.id === "string" ? payload.id : null);
    if (!id) throw new SocialPublishError("LinkedIn returned no post identifier.", "provider_response_invalid", false, true);
    return { providerPostId: id, canonicalUrl: `https://www.linkedin.com/feed/update/${encodeURIComponent(id)}`, metadata: {} };
  } catch (error) {
    if (error instanceof SocialPublishError) throw error;
    throw new SocialPublishError("Provider request outcome is unknown.", "provider_outcome_unknown", false, true);
  }
}
