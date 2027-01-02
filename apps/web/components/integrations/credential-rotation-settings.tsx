"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

type RotationResult = {
  keyVersion: string;
  rotatedCredentials: number;
  rotatedOAuthStates: number;
  hasMore: boolean;
};

export function CredentialRotationSettings() {
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<RotationResult | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function rotate() {
    if (running) return;
    setRunning(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/integrations/credentials/rotate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
      });
      const payload = await response.json() as RotationResult & { error?: string };
      if (!response.ok || typeof payload.keyVersion !== "string") {
        throw new Error(payload.error || "Credential rotation could not be completed.");
      }
      setResult(payload);
      setNotice(payload.hasMore
        ? "This batch completed. Additional records remain; run another batch after outstanding credential refresh leases have cleared."
        : payload.rotatedCredentials + payload.rotatedOAuthStates > 0
          ? "All eligible provider credentials and unconsumed OAuth states now use the active key version."
          : "No provider credentials or unconsumed OAuth states require rotation.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Credential rotation could not be completed.");
    } finally {
      setRunning(false);
    }
  }

  return (
    <Card className="settings-card">
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <CardTitle>Credential encryption</CardTitle>
            <CardDescription>
              Re-encrypt stored X and LinkedIn credentials with the active key version. This does not change provider-issued tokens or revoke provider access.
            </CardDescription>
          </div>
          <Badge variant="outline">Owner / admin</Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="rounded-lg border border-border/70 bg-muted/20 p-3 text-sm text-muted-foreground">
          Configure the old and new keys in <code>OAUTH_ENCRYPTION_KEYS</code>, set <code>OAUTH_ENCRYPTION_KEY_VERSION</code> to the new version, then process batches here. Keep old keys configured until the operation reports that no records remain.
        </div>

        {result && (
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-lg border border-border/70 p-3">
              <p className="text-xs text-muted-foreground">Active key version</p>
              <p className="mt-1 font-medium">{result.keyVersion}</p>
            </div>
            <div className="rounded-lg border border-border/70 p-3">
              <p className="text-xs text-muted-foreground">Provider credentials rotated</p>
              <p className="mt-1 font-medium tabular-nums">{result.rotatedCredentials}</p>
            </div>
            <div className="rounded-lg border border-border/70 p-3">
              <p className="text-xs text-muted-foreground">OAuth states rotated</p>
              <p className="mt-1 font-medium tabular-nums">{result.rotatedOAuthStates}</p>
            </div>
          </div>
        )}

        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        {notice && <p className="text-sm text-muted-foreground" role="status">{notice}</p>}

        <div className="flex justify-end">
          <Button onClick={rotate} disabled={running}>
            {running ? "Rotating credentials…" : result?.hasMore ? "Rotate next batch" : "Run credential rotation"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
