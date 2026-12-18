import { AuthForm } from "@/components/auth/auth-form";
import { getAuthBaseURL } from "@/lib/auth";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/lib/session";

const AUTH_ERROR_MESSAGES: Record<string, string> = {
  account_not_linked: "GitHub returned an email that OX could not verify against the existing account. Sign in with the GitHub account previously connected to OX, or contact an OX administrator.",
  account_already_linked_to_different_user: "This GitHub account is already connected to a different OX account. Contact an OX administrator to resolve the account ownership conflict.",
  email_not_found: "GitHub did not provide a primary verified email. Check that the GitHub App has Email Addresses set to Read-only, then try again.",
  email_not_verified: "GitHub did not confirm the email address as verified. Verify your primary GitHub email and try again.",
  github_oauth: "GitHub sign-in was not completed. Check the GitHub authorization and try again.",
  state_mismatch: "The sign-in session expired or could not be verified. Start GitHub sign-in again.",
};

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[]; callbackURL?: string | string[] }>; 
}) {
  const params = await searchParams;
  const rawError = Array.isArray(params.error) ? params.error.at(-1) : params.error;
  const errorCode = typeof rawError === "string" && /^[a-z0-9_]{1,80}$/i.test(rawError) ? rawError : "";
  const rawCallbackURL = Array.isArray(params.callbackURL) ? params.callbackURL.at(-1) : params.callbackURL;
  const requestedCallbackURL = typeof rawCallbackURL === "string" ? rawCallbackURL : "";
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
      if (AUTH_ERROR_MESSAGES[errorCode]) canonicalSignIn.searchParams.set("error", errorCode);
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

  const initialError = errorCode
    ? AUTH_ERROR_MESSAGES[errorCode] ?? "GitHub sign-in failed. Try again, and contact an OX administrator if the problem continues."
    : "";

  return <AuthForm githubConfigured={Boolean(authBaseURL) && githubConfigured && authSecretConfigured && databaseConfigured} authBaseURL={authBaseURL} configurationError={configurationError} initialError={initialError} callbackURL={callbackURL} />;
}
