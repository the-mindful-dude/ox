import { betterAuth } from "better-auth";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { nextCookies } from "better-auth/next-js";
import { getDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { resolveAuthBaseURL, resolveTrustedOrigins } from "@/lib/auth-origin";
import { getGitHubUserInfo } from "@/lib/auth-github";

export function getAuthBaseURL() {
  return resolveAuthBaseURL(process.env);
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
    trustedOrigins: resolveTrustedOrigins(baseURL, process.env),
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
    emailAndPassword: {
      enabled: false,
    },
    account: {
      accountLinking: {
        enabled: true,
        // GitHub is the only identity provider and its verified primary email is
        // checked in getGitHubUserInfo. This permits recovery of legacy OX rows
        // created before GitHub email verification was resolved correctly.
        // Re-evaluate before enabling any additional sign-in method.
        requireLocalEmailVerified: false,
        allowDifferentEmails: false,
      },
    },
    socialProviders: {
      github: {
        clientId: process.env.GITHUB_CLIENT_ID ?? "",
        clientSecret: process.env.GITHUB_CLIENT_SECRET ?? "",
        scope: ["read:user", "user:email"],
        getUserInfo: async (tokens) => getGitHubUserInfo(tokens.accessToken),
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
