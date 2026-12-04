import { betterAuth } from "better-auth";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { nextCookies } from "better-auth/next-js";
import { getDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";

function asOrigin(value: string | undefined) {
  if (!value) return null;
  try {
    const url = new URL(value.includes("://") ? value : `https://${value}`);
    if (url.protocol !== "https:" && url.hostname !== "localhost") return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function getAuthBaseURL() {
  // Prefer the explicitly configured canonical origin. On Vercel previews,
  // VERCEL_BRANCH_URL is the stable branch alias; VERCEL_URL is a one-off
  // deployment hostname and must not silently become the OAuth callback URI.
  if (process.env.VERCEL_ENV === "preview") {
    const branchOrigin = asOrigin(process.env.VERCEL_BRANCH_URL);
    if (branchOrigin) return branchOrigin;
  }
  const configured = asOrigin(process.env.BETTER_AUTH_URL);
  if (configured) return configured;
  const productionOrigin = asOrigin(process.env.VERCEL_PROJECT_PRODUCTION_URL);
  if (process.env.VERCEL_ENV === "production" && productionOrigin) return productionOrigin;
  return asOrigin(process.env.VERCEL_URL) ?? "http://localhost:3000";
}

function resolveTrustedOrigins(baseURL: string) {
  const additionalOrigins = (process.env.BETTER_AUTH_TRUSTED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  const deploymentOrigins = [asOrigin(process.env.VERCEL_BRANCH_URL), asOrigin(process.env.VERCEL_URL)].filter((value): value is string => Boolean(value));
  return [...new Set([baseURL, ...deploymentOrigins, ...additionalOrigins])];
}

export function getAuth() {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("BETTER_AUTH_SECRET must be configured with at least 32 characters.");
  }

  const baseURL = getAuthBaseURL();

  return betterAuth({
    appName: "OX",
    baseURL,
    basePath: "/api/auth",
    trustedOrigins: resolveTrustedOrigins(baseURL),
    secret,
    database: drizzleAdapter(getDb(), {
      provider: "pg",
      transaction: true,
      schema: {
        user: schema.user,
        session: schema.session,
        account: schema.account,
        verification: schema.verification,
        rateLimit: schema.rateLimit,
      },
    }),
    // GitHub is the only supported identity provider. Password-based
    // registration and sign-in are intentionally disabled.
    emailAndPassword: {
      enabled: false,
    },
    socialProviders: {
      github: {
        clientId: process.env.GITHUB_CLIENT_ID ?? "",
        clientSecret: process.env.GITHUB_CLIENT_SECRET ?? "",
        scope: ["read:user", "user:email"],
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 14,
      updateAge: 60 * 60 * 24,
      cookieCache: {
        enabled: true,
        maxAge: 60 * 5,
      },
    },
    rateLimit: {
      enabled: true,
      window: 60,
      max: 10,
      storage: "database",
    },
    advanced: {
      useSecureCookies: process.env.NODE_ENV === "production",
    },
    plugins: [nextCookies()],
  });
}
