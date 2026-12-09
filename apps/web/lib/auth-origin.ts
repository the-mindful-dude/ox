const LOCAL_ORIGIN = "http://localhost:3000";

export function normalizeAuthOrigin(value: string | undefined): string | null {
  if (!value?.trim()) return null;

  try {
    const candidate = value.includes("://") ? value : `https://${value}`;
    const url = new URL(candidate);
    const isLocalHttp = url.protocol === "http:" && url.hostname === "localhost";
    if (url.protocol !== "https:" && !isLocalHttp) return null;
    if (!url.hostname || url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function resolveAuthBaseURL(env: NodeJS.ProcessEnv): string {
  if (env.VERCEL_ENV === "preview") {
    const branchOrigin = normalizeAuthOrigin(env.VERCEL_BRANCH_URL);
    if (!branchOrigin) {
      throw new Error("VERCEL_BRANCH_URL must be configured with the stable Preview branch domain for GitHub OAuth.");
    }
    return branchOrigin;
  }

  if (env.BETTER_AUTH_URL) {
    const configuredOrigin = normalizeAuthOrigin(env.BETTER_AUTH_URL);
    if (!configuredOrigin) throw new Error("BETTER_AUTH_URL must be a valid HTTPS origin (or localhost for development).");
    return configuredOrigin;
  }

  if (env.VERCEL_ENV === "production") {
    const productionOrigin = normalizeAuthOrigin(env.VERCEL_PROJECT_PRODUCTION_URL);
    if (!productionOrigin) {
      throw new Error("BETTER_AUTH_URL or VERCEL_PROJECT_PRODUCTION_URL must identify the canonical production origin.");
    }
    return productionOrigin;
  }

  return normalizeAuthOrigin(env.VERCEL_URL) ?? LOCAL_ORIGIN;
}

export function resolveTrustedOrigins(baseURL: string, env: NodeJS.ProcessEnv): string[] {
  const configured = (env.BETTER_AUTH_TRUSTED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  const additionalOrigins = configured.map((origin) => {
    const normalized = normalizeAuthOrigin(origin);
    if (!normalized || !normalized.startsWith("https://")) {
      throw new Error(`BETTER_AUTH_TRUSTED_ORIGINS contains an invalid origin: ${origin}`);
    }
    return normalized;
  });

  return [...new Set([baseURL, ...additionalOrigins])];
}

export function isGitHubAuthorizationURL(value: string): boolean {
  try {
    const url = new URL(value);
    return url.origin === "https://github.com"
      && url.pathname === "/login/oauth/authorize"
      && !url.username
      && !url.password
      && !url.hash;
  } catch {
    return false;
  }
}
