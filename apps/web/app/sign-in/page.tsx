import { AuthForm } from "@/components/auth/auth-form";

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  const githubConfigured = Boolean(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET);
  const initialError = error === "github_oauth"
    ? "GitHub sign-in was not completed. Check the GitHub authorization and try again."
    : "";

  return <AuthForm githubConfigured={githubConfigured} initialError={initialError} />;
}
