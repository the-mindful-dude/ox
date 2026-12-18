"use client";

import { useState } from "react";
import Link from "next/link";
import { Github, LoaderCircle, ShieldCheck } from "lucide-react";
import { authClient } from "@/lib/auth-client";
import { isGitHubAuthorizationURL } from "@/lib/auth-origin";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";

export function AuthForm({ githubConfigured, authBaseURL, configurationError, initialError, callbackURL = "/workspace" }: { githubConfigured: boolean; authBaseURL: string; configurationError?: string; initialError?: string; callbackURL?: string }) {
  const [error, setError] = useState(initialError ?? "");
  const [pending, setPending] = useState(false);

  async function continueWithGitHub() {
    if (pending || !githubConfigured) return;
    setError("");
    setPending(true);

    try {
      const errorURL = new URL("/sign-in", authBaseURL);
      errorURL.searchParams.set("error", "github_oauth");
      if (callbackURL !== "/workspace") errorURL.searchParams.set("callbackURL", callbackURL);
      const result = await authClient.signIn.social({
        provider: "github",
        callbackURL: new URL(callbackURL, authBaseURL).toString(),
        errorCallbackURL: errorURL.toString(),
        disableRedirect: true,
      });

      if (result.error) {
        setError("GitHub sign-in could not be started. Check your connection and try again.");
        setPending(false);
        return;
      }

      const authorizationUrl = result.data?.url;
      if (!authorizationUrl) throw new Error("Missing authorization URL.");
      if (!isGitHubAuthorizationURL(authorizationUrl)) {
        throw new Error("Unexpected authentication destination.");
      }
      window.location.assign(authorizationUrl);
    } catch {
      setError("Unable to start GitHub sign-in. Please try again or contact the workspace administrator.");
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
            Sign in with the GitHub identity connected to your OX workspace.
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
