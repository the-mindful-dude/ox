import { AuthForm } from "@/components/auth/auth-form";

export default function SignInPage() {
  const githubConfigured = Boolean(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET);
  return <AuthForm githubConfigured={githubConfigured} />;
}
