import { AuthForm } from "@/components/auth/auth-form";
import { getAuthBaseURL } from "@/lib/auth";

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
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
  const initialError = error === "github_oauth"
    ? "GitHub sign-in was not completed. Check the GitHub authorization and try again."
    : "";

  return <AuthForm githubConfigured={githubConfigured && authSecretConfigured && databaseConfigured} authBaseURL={getAuthBaseURL()} configurationError={configurationError} initialError={initialError} />;
}
