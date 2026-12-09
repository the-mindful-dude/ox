import { describe, expect, it } from "vitest";
import { isGitHubAuthorizationURL, normalizeAuthOrigin, resolveAuthBaseURL, resolveTrustedOrigins } from "./auth-origin";

describe("authentication origin configuration", () => {
  it("uses the stable branch domain for Preview instead of the production origin", () => {
    expect(resolveAuthBaseURL({
      VERCEL_ENV: "preview",
      VERCEL_BRANCH_URL: "ox-git-feature-example.vercel.app",
      BETTER_AUTH_URL: "https://ox.example.com",
      VERCEL_URL: "deployment-123.vercel.app",
    })).toBe("https://ox-git-feature-example.vercel.app");
  });

  it("fails closed when a Preview deployment has no stable branch domain", () => {
    expect(() => resolveAuthBaseURL({
      VERCEL_ENV: "preview",
      BETTER_AUTH_URL: "https://ox.example.com",
      VERCEL_URL: "deployment-123.vercel.app",
    })).toThrow("VERCEL_BRANCH_URL");
  });

  it("uses the explicit canonical production origin", () => {
    expect(resolveAuthBaseURL({
      VERCEL_ENV: "production",
      BETTER_AUTH_URL: "https://ox.example.com/",
      VERCEL_PROJECT_PRODUCTION_URL: "ox-project.vercel.app",
      VERCEL_URL: "deployment-123.vercel.app",
    })).toBe("https://ox.example.com");
  });

  it("uses Vercel's production domain when the explicit origin is absent", () => {
    expect(resolveAuthBaseURL({
      VERCEL_ENV: "production",
      VERCEL_PROJECT_PRODUCTION_URL: "ox-project.vercel.app",
      VERCEL_URL: "deployment-123.vercel.app",
    })).toBe("https://ox-project.vercel.app");
  });

  it("does not add per-deployment Vercel URLs to the trusted-origin allowlist", () => {
    const baseURL = resolveAuthBaseURL({
      VERCEL_ENV: "preview",
      VERCEL_BRANCH_URL: "ox-git-feature-example.vercel.app",
      VERCEL_URL: "deployment-123.vercel.app",
    });
    expect(resolveTrustedOrigins(baseURL, {
      VERCEL_BRANCH_URL: "ox-git-feature-example.vercel.app",
      VERCEL_URL: "deployment-123.vercel.app",
    })).toEqual(["https://ox-git-feature-example.vercel.app"]);
  });

  it("normalizes and deduplicates explicitly trusted HTTPS origins", () => {
    expect(resolveTrustedOrigins("https://ox.example.com", {
      BETTER_AUTH_TRUSTED_ORIGINS: "https://console.example.com/, console.example.com",
    })).toEqual(["https://ox.example.com", "https://console.example.com"]);
  });

  it("rejects non-HTTPS, path-bearing and malformed trusted origins", () => {
    expect(() => resolveTrustedOrigins("https://ox.example.com", {
      BETTER_AUTH_TRUSTED_ORIGINS: "http://attacker.example",
    })).toThrow("invalid origin");
    expect(() => resolveTrustedOrigins("https://ox.example.com", {
      BETTER_AUTH_TRUSTED_ORIGINS: "https://console.example.com/unexpected-path",
    })).toThrow("invalid origin");
    expect(() => resolveTrustedOrigins("https://ox.example.com", {
      BETTER_AUTH_TRUSTED_ORIGINS: "http://localhost:3000",
    })).toThrow("invalid origin");
    expect(normalizeAuthOrigin("not a valid host")).toBeNull();
  });

  it("accepts only the exact HTTPS GitHub OAuth authorization endpoint", () => {
    expect(isGitHubAuthorizationURL("https://github.com/login/oauth/authorize?client_id=abc")).toBe(true);
    expect(isGitHubAuthorizationURL("https://github.com.evil.example/login/oauth/authorize")).toBe(false);
    expect(isGitHubAuthorizationURL("https://github.com:444/login/oauth/authorize")).toBe(false);
    expect(isGitHubAuthorizationURL("https://github.com/logout")).toBe(false);
    expect(isGitHubAuthorizationURL("javascript:alert(1)")).toBe(false);
  });

  it("uses localhost only as the non-deployment development fallback", () => {
    expect(resolveAuthBaseURL({ NODE_ENV: "development" })).toBe("http://localhost:3000");
  });
});
