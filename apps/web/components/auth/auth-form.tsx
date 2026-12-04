"use client";

import { useState } from "react";
import Link from "next/link";
import { Github, LoaderCircle, ShieldCheck } from "lucide-react";
import { authClient } from "@/lib/auth-client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";

export function AuthForm({ githubConfigured, authBaseURL, configurationError, initialError }: { githubConfigured: boolean; authBaseURL: string; configurationError?: string; initialError?: string }) {
  const [error, setError] = useState(initialError ?? "");
  const [pending, setPending] = useState(false);

  async function continueWithGitHub() {
    if (pending || !githubConfigured) return;
    setError("");
    setPending(true);

    try {
      const result = await authClient.signIn.social({
        provider: "github",
        callbackURL: new URL("/workspace", authBaseURL).toString(),
        errorCallbackURL: new URL("/sign-in?error=github_oauth", authBaseURL).toString(),
        disableRedirect: true,
      });

      if (result.error) {
        setError(result.error.message ?? "GitHub authentication could not be started.");
        setPending(false);
        return;
      }

      const authorizationUrl = result.data?.url;
      if (!authorizationUrl) throw new Error("GitHub did not return an authorization URL.");
      const destination = new URL(authorizationUrl);
      if (destination.protocol !== "https:" || destination.hostname !== "github.com") {
        throw new Error("The authentication provider returned an unexpected destination.");
      }
      window.location.assign(destination.toString());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to start GitHub authentication. Check the OAuth configuration and try again.");
      setPending(false);
    }
  }

  return (
    <main className="auth-page" data-theme="dark">
      <Link className="auth-home-link" href="/">← Back to OX</Link>
      <section className="auth-brand">
        <div className="auth-logo">OX<span>.</span></div>
        <Badge variant="outline">PRIVATE WORKSPACE</Badge>
      </section>
      <Card className="auth-card">
        <CardHeader>
          <div className="auth-icon"><ShieldCheck size={18} /></div>
          <CardTitle>Continue to your workspace</CardTitle>
          <CardDescription>
            Your OX workspace is connected to your GitHub identity. Sign in to continue where your work left off.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="auth-form">
            {error && <div className="auth-error" role="alert">{error}</div>}
            <Button className="auth-submit auth-github-submit" type="button" onClick={continueWithGitHub} disabled={pending || !githubConfigured}>
              {pending ? <LoaderCircle className="auth-spinner" size={16} /> : <Github size={17} />}
              {pending ? "Redirecting to GitHub…" : "Continue with GitHub"}
            </Button>
          </div>
          {!githubConfigured && (
            <div className="auth-error" role="status">
              {configurationError || "Authentication is not configured for this deployment."} Check the Vercel environment variables for this deployment and redeploy after correcting them.
            </div>
          )}
          <div className="auth-provider-note">
            <span className="auth-provider-dot" />
            GitHub is the only authentication provider
          </div>
        </CardContent>
      </Card>
      <p className="auth-footnote">Your workspace data is private and isolated from other OX accounts.</p>
    </main>
  );
}
