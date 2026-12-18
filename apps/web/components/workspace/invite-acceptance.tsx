"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, LoaderCircle, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export function InviteAcceptance({ token, email, emailVerified }: { token: string; email: string; emailVerified: boolean }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function accept() {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/workspace/invitations/accept", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }),
      });
      const payload = await response.json().catch(() => ({})) as { error?: string; workspaceName?: string };
      if (!response.ok) throw new Error(payload.error ?? "Unable to accept this invitation.");
      router.replace("/workspace");
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to accept this invitation.");
      setPending(false);
    }
  }
  return (
    <main className="auth-page" data-theme="dark">
      <section className="auth-brand"><div className="auth-logo">OX<span>.</span></div></section>
      <Card className="auth-card">
        <CardHeader>
          <div className="auth-icon"><ShieldCheck size={18} /></div>
          <CardTitle>Join a workspace</CardTitle>
          <CardDescription>This invitation is being accepted with your signed-in GitHub identity.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="auth-form">
            <p className="invite-identity">{email}</p>
            {!emailVerified && <div className="auth-error" role="status">This GitHub account email is not verified. Verify it with GitHub before accepting this invitation.</div>}
            {error && <div className="auth-error" role="alert">{error}</div>}
            <Button className="auth-submit" onClick={() => void accept()} disabled={pending || !emailVerified}>
              {pending ? <LoaderCircle className="auth-spinner" size={16} /> : <ArrowRight size={16} />}
              {pending ? "Accepting invitation…" : "Accept invitation"}
            </Button>
          </div>
          <p className="auth-provider-note">The invitation is bound to the email address above. If it does not match, switch to the invited GitHub account.</p>
        </CardContent>
      </Card>
    </main>
  );
}
