import { AuthForm } from "@/components/auth/auth-form";
import { getAuthBaseURL } from "@/lib/auth";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/lib/session";

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  const authBaseURL = getAuthBaseURL();

  if (process.env.VERCEL_ENV === "preview") {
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
      redirect(canonicalSignIn.toString());
    }
  }

  const githubConfigured = Boolean(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET);
  const authSecretConfigured = Boolean(process.env.BETTER_AUTH_SECRET && process.env.BETTER_AUTH_SECRET.length >= 32);
  const databaseConfigured = Boolean(process.env.DATABASE_URL);
  const configurationError = !githubConfigured
    ? "GitHub OAuth credentials are missing for this deployment."
    : !authSecretConfigured
      ? "BETTER_AUTH_SECRET is missing or shorter than 32 characters."
      : !databaseConfigured
        ? "DATABASE_URL is missing for this deployment."
        : "";
  if (!configurationError && await getCurrentSession()) redirect("/workspace");

  const initialError = error === "github_oauth"
    ? "GitHub sign-in was not completed. Check the GitHub authorization and try again."
    : "";

  return <AuthForm githubConfigured={githubConfigured && authSecretConfigured && databaseConfigured} authBaseURL={authBaseURL} configurationError={configurationError} initialError={initialError} />;
}
