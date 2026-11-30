"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowRight, LoaderCircle, ShieldCheck } from "lucide-react";
import { authClient } from "@/lib/auth-client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";

type AuthMode = "sign-in" | "sign-up";

export function AuthForm({ mode }: { mode: AuthMode }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setPending(true);

    try {
      const result = mode === "sign-up"
        ? await authClient.signUp.email({ name: name.trim(), email: email.trim(), password, callbackURL: "/" })
        : await authClient.signIn.email({ email: email.trim(), password, callbackURL: "/" });

      if (result.error) {
        setError(result.error.message ?? "Authentication failed. Check your details and try again.");
        return;
      }

      router.replace("/");
      router.refresh();
    } catch {
      setError("Unable to reach the authentication service. Check the database configuration and try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="auth-page" data-theme="dark">
      <section className="auth-brand">
        <div className="auth-logo">OX<span>.</span></div>
        <Badge variant="outline">PRIVATE WORKSPACE</Badge>
      </section>
      <Card className="auth-card">
        <CardHeader>
          <div className="auth-icon"><ShieldCheck size={18} /></div>
          <CardTitle>{mode === "sign-up" ? "Create your workspace" : "Welcome back"}</CardTitle>
          <CardDescription>{mode === "sign-up" ? "Create your OX account. Your personal workspace will be provisioned automatically." : "Sign in to continue to your OX workspace."}</CardDescription>
        </CardHeader>
        <CardContent>
          <form className="auth-form" onSubmit={submit}>
            {mode === "sign-up" && (
              <div className="auth-field">
                <Label htmlFor="auth-name">Full name</Label>
                <Input id="auth-name" autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Your name" required minLength={2} maxLength={80} />
              </div>
            )}
            <div className="auth-field">
              <label htmlFor="auth-email">Email address</Label>
              <Input id="auth-email" type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" required maxLength={254} />
            </div>
            <div className="auth-field">
              <Label htmlFor="auth-password">Password</Label>
              <Input id="auth-password" type="password" autoComplete={mode === "sign-up" ? "new-password" : "current-password"} value={password} onChange={(event) => setPassword(event.target.value)} placeholder={mode === "sign-up" ? "At least 12 characters" : "Your password"} required minLength={mode === "sign-up" ? 12 : 1} maxLength={128} />
            </div>
            {error && <div className="auth-error" role="alert">{error}</div>}
            <Button className="auth-submit" type="submit" disabled={pending}>
              {pending ? <LoaderCircle className="auth-spinner" size={16} /> : mode === "sign-up" ? "Create account" : "Sign in"}
              {!pending && <ArrowRight size={15} />}
            </Button>
          </form>
          <div className="auth-switch">
            {mode === "sign-up" ? "Already have an account?" : "New to OX?"}
            <Link href={mode === "sign-up" ? "/sign-in" : "/sign-up"}>{mode === "sign-up" ? "Sign in" : "Create an account"}</Link>
          </div>
        </CardContent>
      </Card>
      <p className="auth-footnote">Your workspace data is private and isolated from other OX accounts.</p>
    </main>
  );
}
