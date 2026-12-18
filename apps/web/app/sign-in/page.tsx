import { AuthForm } from "@/components/auth/auth-form";
import { getAuthBaseURL } from "@/lib/auth";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/lib/session";

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; callbackURL?: string }>;
}) {
  const { error, callbackURL: requestedCallbackURL } = await searchParams;
  let authBaseURL = "";
  let originConfigurationError = "";
  try {
    authBaseURL = getAuthBaseURL();
  } catch (cause) {
    originConfigurationError = cause instanceof Error ? cause.message : "The canonical authentication origin is not configured.";
  }

  if (process.env.VERCEL_ENV === "preview" && authBaseURL) {
    const requestHeaders = await headers();
    const requestHost = (requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host") ?? "")
      .split(",").at(0)?.trim() ?? "";
    const requestProtocol = (requestHeaders.get("x-forwarded-proto") ?? "https")
      .split(",").at(0)?.trim() ?? "https";
    let requestOrigin = "";
    try {
      if (requestHost) requestOrigin = new URL(`${requestProtocol}://${requestHost}`).origin;
    } catch {
      requestOrigin = "";
    }

    if (requestOrigin !== authBaseURL) {
      const canonicalSignIn = new URL("/sign-in", authBaseURL);
      if (error === "github_oauth") canonicalSignIn.searchParams.set("error", error);
      if (requestedCallbackURL && /^\/invite\/[A-Za-z0-9_-]{43}$/.test(requestedCallbackURL)) {
        canonicalSignIn.searchParams.set("callbackURL", requestedCallbackURL);
      }
      redirect(canonicalSignIn.toString());
    }
  }

  let callbackURL = "/workspace";
  if (requestedCallbackURL && requestedCallbackURL.startsWith("/") && !requestedCallbackURL.startsWith("//") && !requestedCallbackURL.includes("\\")) {
    try {
      const candidate = new URL(requestedCallbackURL, authBaseURL || "https://ox.invalid");
      if (candidate.origin === (authBaseURL || "https://ox.invalid")) callbackURL = candidate.pathname + candidate.search + candidate.hash;
    } catch {
      // Fall back to the workspace root for malformed return paths.
    }
  }

  const githubConfigured = Boolean(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET);
  const authSecretConfigured = Boolean(process.env.BETTER_AUTH_SECRET && process.env.BETTER_AUTH_SECRET.length >= 32);
  const databaseConfigured = Boolean(process.env.DATABASE_URL);
  const configurationError = originConfigurationError
    ? originConfigurationError
    : !githubConfigured
      ? "GitHub OAuth credentials are missing for this deployment."
    : !authSecretConfigured
      ? "BETTER_AUTH_SECRET is missing or shorter than 32 characters."
      : !databaseConfigured
        ? "DATABASE_URL is missing for this deployment."
        : "";
  if (!configurationError && authBaseURL && await getCurrentSession()) redirect(callbackURL);

  const initialError = error === "github_oauth"
    ? "GitHub sign-in was not completed. Check the GitHub authorization and try again."
    : "";

  return <AuthForm githubConfigured={Boolean(authBaseURL) && githubConfigured && authSecretConfigured && databaseConfigured} authBaseURL={authBaseURL} configurationError={configurationError} initialError={initialError} callbackURL={callbackURL} />;
}
