export type SocialProvider = "x" | "linkedin";
export type OAuthProviderConfig = {
  id: SocialProvider; label: string; clientId: string; clientSecret: string;
  authorizationUrl: string; tokenUrl: string; profileUrl: string; scopes: string[]; supportsPkce: boolean;
};
const definitions: Record<SocialProvider, Omit<OAuthProviderConfig, "clientId" | "clientSecret"> & {
  clientIdEnv: string; clientSecretEnv: string;
}> = {
  x: {
    id: "x", label: "X", clientIdEnv: "X_CLIENT_ID", clientSecretEnv: "X_CLIENT_SECRET",
    authorizationUrl: "https://twitter.com/i/oauth2/authorize",
    tokenUrl: "https://api.x.com/2/oauth2/token",
    profileUrl: "https://api.x.com/2/users/me?user.fields=name,username,profile_image_url",
    scopes: ["tweet.read", "tweet.write", "users.read", "offline.access"], supportsPkce: true,
  },
  linkedin: {
    id: "linkedin", label: "LinkedIn", clientIdEnv: "LINKEDIN_CLIENT_ID", clientSecretEnv: "LINKEDIN_CLIENT_SECRET",
    authorizationUrl: "https://www.linkedin.com/oauth/v2/authorization",
    tokenUrl: "https://www.linkedin.com/oauth/v2/accessToken",
    profileUrl: "https://api.linkedin.com/v2/userinfo",
    scopes: ["openid", "profile", "w_member_social"], supportsPkce: false,
  },
};
export function isSocialProvider(value: string): value is SocialProvider {
  return value === "x" || value === "linkedin";
}
export function getOAuthProvider(provider: SocialProvider): OAuthProviderConfig | null {
  const definition = definitions[provider];
  const clientId = process.env[definition.clientIdEnv]?.trim();
  const clientSecret = process.env[definition.clientSecretEnv]?.trim();
  if (!clientId || !clientSecret) return null;
  return { ...definition, clientId, clientSecret };
}
export function getApplicationBaseUrl(): string {
  const previewOrigin = process.env.VERCEL_ENV === "preview" && process.env.VERCEL_URL
    ? `https://${process.env.VERCEL_URL}`
    : null;
  const configured = process.env.SOCIAL_OAUTH_BASE_URL || previewOrigin || process.env.BETTER_AUTH_URL || process.env.APP_BASE_URL;
  const value = configured || (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "http://localhost:3000");
  const url = new URL(value);
  if (process.env.NODE_ENV === "production" && url.protocol !== "https:") throw new Error("oauth_application_origin_must_use_https");
  return url.origin;
}
export function getOAuthCallbackUrl(provider: SocialProvider): string {
  return `${getApplicationBaseUrl()}/api/integrations/${provider}/callback`;
}
