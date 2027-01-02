"use client";

import { useCallback, useEffect, useState } from "react";
import { ExternalLink, Link2, Loader2, RefreshCw, Unplug } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";

type ConnectedAccount = {
  id: number;
  platform: string;
  handle: string;
  displayName: string | null;
  status: string;
  capabilities: { read?: boolean; publish?: boolean } | null;
  connectedAt: string | null;
  lastSyncedAt: string | null;
  credential: {
    status: "missing" | "revoked" | "expired" | "expiring_soon" | "active";
    scopes: string[];
    expiresAt: string | null;
    updatedAt: string | null;
    lastRefreshAttemptAt: string | null;
    refreshErrorCode: string | null;
    providerRevocationStatus: "not_requested" | "pending" | "succeeded" | "unsupported" | "failed";
    providerRevocationAttemptedAt: string | null;
    providerRevocationErrorCode: string | null;
  };
};

type Provider = { id: "x" | "linkedin"; configured: boolean };
type AccountPayload = { accounts: ConnectedAccount[]; providers: Provider[]; canManageAccounts: boolean };

const PROVIDER_LABELS: Record<Provider["id"], string> = { x: "X", linkedin: "LinkedIn" };

function credentialLabel(status: ConnectedAccount["credential"]["status"]) {
  switch (status) {
    case "active": return "Credential active";
    case "expiring_soon": return "Credential expires within 7 days";
    case "expired": return "Credential expired";
    case "revoked": return "Credential revoked";
    default: return "Credential record missing";
  }
}

function credentialVariant(status: ConnectedAccount["credential"]["status"]): "default" | "secondary" | "destructive" | "outline" {
  if (status === "active") return "secondary";
  if (status === "expiring_soon") return "outline";
  if (status === "expired" || status === "revoked" || status === "missing") return "destructive";
  return "outline";
}

function ConnectedAccountsSettings({ standalone = false }: { standalone?: boolean }) {
  const [open, setOpen] = useState(false);
  const [accounts, setAccounts] = useState<ConnectedAccount[]>([]);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [canManageAccounts, setCanManageAccounts] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busyProvider, setBusyProvider] = useState<string | null>(null);
  const [busyAccount, setBusyAccount] = useState<number | null>(null);
  const [refreshingAccount, setRefreshingAccount] = useState<number | null>(null);
  const [revokingAccount, setRevokingAccount] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadAccounts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/integrations/accounts", { cache: "no-store" });
      const payload = await response.json() as AccountPayload & { error?: string };
      if (!response.ok) throw new Error(payload.error || "Connected accounts could not be loaded.");
      setAccounts(payload.accounts ?? []);
      setProviders(payload.providers ?? []);
      setCanManageAccounts(payload.canManageAccounts === true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Connected accounts could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open || standalone) void loadAccounts();
  }, [loadAccounts, open, standalone]);

  async function connect(provider: Provider) {
    setBusyProvider(provider.id);
    setError(null);
    try {
      const response = await fetch(`/api/integrations/${provider.id}/connect`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const payload = await response.json() as { authorizationUrl?: string; error?: string };
      if (!response.ok || !payload.authorizationUrl) {
        throw new Error(payload.error || "The provider connection could not be started.");
      }
      window.location.assign(payload.authorizationUrl);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The provider connection could not be started.");
      setBusyProvider(null);
    }
  }

  async function refreshCredential(account: ConnectedAccount) {
    setRefreshingAccount(account.id);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/integrations/accounts/${account.id}/refresh`, { method: "POST" });
      const payload = await response.json() as { error?: string };
      if (!response.ok) throw new Error(payload.error || "The credential could not be refreshed.");
      setNotice(`Credentials refreshed for ${account.displayName || account.handle}.`);
      await loadAccounts();
    } catch (cause) {
      await loadAccounts();
      setError(cause instanceof Error ? cause.message : "The credential could not be refreshed.");
    } finally {
      setRefreshingAccount(null);
    }
  }

  async function disconnect(account: ConnectedAccount) {
    setBusyAccount(account.id);
    setError(null);
    try {
      const response = await fetch(`/api/integrations/accounts/${account.id}`, { method: "DELETE" });
      const payload = await response.json() as {
        error?: string;
        providerRevocation?: { status?: string; errorCode?: string; retryable?: boolean };
      };
      if (!response.ok) throw new Error(payload.error || "The account could not be disconnected.");
      await loadAccounts();
      if (payload.providerRevocation?.status === "revoked" || payload.providerRevocation?.status === "already_revoked") {
        setNotice("Disconnected " + (account.displayName || account.handle) + " and revoked its provider token.");
      } else if (payload.providerRevocation?.status === "unsupported") {
        setNotice("The account is disconnected locally. LinkedIn provider-side revocation is not supported by this adapter; remove OX from LinkedIn's authorized-app settings.");
      } else if (payload.providerRevocation?.status === "failed") {
        setNotice("The account is disconnected locally, but provider revocation failed. Retry it from this account's settings.");
      } else if (payload.providerRevocation?.status === "not_available") {
        setNotice("The account is disconnected locally. No stored provider credential was available to revoke.");
      } else {
        setNotice("The account is disconnected locally. Provider token revocation is pending.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The account could not be disconnected.");
    } finally {
      setBusyAccount(null);
    }
  }

  async function retryProviderRevocation(account: ConnectedAccount) {
    setRevokingAccount(account.id);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/integrations/accounts/" + account.id + "/revoke", { method: "POST" });
      const payload = await response.json() as { providerRevocation?: string; error?: string };
      if (!response.ok) throw new Error(payload.error || "Provider token revocation could not be retried.");
      await loadAccounts();
      setNotice(payload.providerRevocation === "revoked" || payload.providerRevocation === "already_revoked"
        ? "Provider token revoked for " + (account.displayName || account.handle) + "."
        : "Provider revocation is not supported for this account.");
    } catch (cause) {
      await loadAccounts();
      setError(cause instanceof Error ? cause.message : "Provider token revocation could not be retried.");
    } finally {
      setRevokingAccount(null);
    }
  }

  const accountList = (
    <div className="space-y-3">
      {loading && <p className="text-sm text-muted-foreground">Loading connected accounts…</p>}
      {!loading && accounts.length === 0 && <p className="text-sm text-muted-foreground">No social accounts are connected to this workspace.</p>}
      {accounts.map((account) => (
        <div className="flex flex-col gap-3 rounded-lg border border-border/70 p-3 sm:flex-row sm:items-start sm:justify-between" key={account.id}>
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <strong className="text-sm">{account.displayName || account.handle}</strong>
              <Badge variant={account.status === "reauthorization_required" ? "destructive" : credentialVariant(account.credential.status)}>{account.status === "reauthorization_required" ? "Reconnect required" : credentialLabel(account.credential.status)}</Badge>
            </div>
            <p className="text-xs text-muted-foreground">{account.platform.toUpperCase()} · @{account.handle} · {account.status.replaceAll("_", " ")}</p>
            <p className="text-xs text-muted-foreground">{account.capabilities?.publish ? "Publishing capability recorded" : "Read-only or unavailable capability"}</p>
            <p className="text-xs text-muted-foreground">
              {account.credential.expiresAt
                ? `Credential expiry: ${new Date(account.credential.expiresAt).toLocaleString()}`
                : "Credential expiry: not provided by provider"}
            </p>
            <p className="break-words text-xs text-muted-foreground">
              Granted scopes: {account.credential.scopes.length ? account.credential.scopes.join(", ") : "Not recorded"}
            </p>
            {account.credential.lastRefreshAttemptAt && <p className="text-xs text-muted-foreground">Last refresh attempt: {new Date(account.credential.lastRefreshAttemptAt).toLocaleString()}</p>}
            {account.credential.refreshErrorCode && <p className="text-xs text-destructive">Last refresh error: {account.credential.refreshErrorCode.replaceAll("_", " ")}</p>}
            {account.status === "revoked" && account.credential.providerRevocationStatus === "succeeded" && (
              <p className="text-xs text-muted-foreground">Provider authorization revoked.</p>
            )}
            {account.status === "revoked" && account.credential.providerRevocationStatus === "unsupported" && (
              <p className="text-xs text-muted-foreground">Provider-side revocation is unsupported. Remove OX from the provider's authorized-app settings.</p>
            )}
            {account.status === "revoked" && account.credential.providerRevocationStatus === "pending" && (
              <p className="text-xs text-muted-foreground">Provider token revocation pending.</p>
            )}
            {account.credential.providerRevocationAttemptedAt && (
              <p className="text-xs text-muted-foreground">Last provider revocation attempt: {new Date(account.credential.providerRevocationAttemptedAt).toLocaleString()}</p>
            )}
            {account.credential.providerRevocationErrorCode && (
              <p className="text-xs text-destructive">Provider revocation error: {account.credential.providerRevocationErrorCode.replaceAll("_", " ")}</p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
          {(account.credential.status === "expired" || account.credential.status === "expiring_soon") && account.status !== "reauthorization_required" && <Button type="button" size="sm" variant="outline" onClick={() => void refreshCredential(account)}
            disabled={!canManageAccounts || refreshingAccount === account.id || busyAccount === account.id}>
            {refreshingAccount === account.id ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
            Refresh credential
          </Button>}
          {account.status === "revoked" && account.credential.status === "revoked" && account.platform === "x" && ["not_requested", "pending", "failed"].includes(account.credential.providerRevocationStatus) && (
            <Button type="button" size="sm" variant="outline" onClick={() => void retryProviderRevocation(account)}
              disabled={!canManageAccounts || revokingAccount === account.id || busyAccount === account.id}>
              {revokingAccount === account.id ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
              Retry provider revocation
            </Button>
          )}
          {account.status === "revoked" && account.credential.status === "revoked" && account.platform === "linkedin" && account.credential.providerRevocationStatus === "not_requested" && (
            <Button type="button" size="sm" variant="outline" onClick={() => void retryProviderRevocation(account)}
              disabled={!canManageAccounts || revokingAccount === account.id || busyAccount === account.id}>
              {revokingAccount === account.id ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
              Finalize local revocation
            </Button>
          )}
          <Button type="button" size="sm" variant="outline" onClick={() => void disconnect(account)}
            disabled={!canManageAccounts || busyAccount === account.id || refreshingAccount === account.id || account.status === "revoked"}>
            {busyAccount === account.id ? <Loader2 size={14} className="animate-spin" /> : <Unplug size={14} />}
            Disconnect
          </Button>
          </div>
        </div>
      ))}
    </div>
  );

  const providerList = (
    <div className="space-y-3">
      <strong className="text-sm">Available providers</strong>
      {providers.map((provider) => (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border/70 p-3" key={provider.id}>
          <span className="text-sm">{PROVIDER_LABELS[provider.id]}</span>
          <Button type="button" size="sm" onClick={() => void connect(provider)}
            disabled={!canManageAccounts || !provider.configured || busyProvider !== null}>
            {busyProvider === provider.id ? <Loader2 size={14} className="animate-spin" /> : <ExternalLink size={14} />}
            {!canManageAccounts ? "Owner/admin only" : provider.configured ? "Connect" : "Not configured"}
          </Button>
        </div>
      ))}
    </div>
  );

  const errors = <>
    {!canManageAccounts && !loading && <p className="text-sm text-muted-foreground">Only workspace owners and admins can connect or disconnect accounts.</p>}
    {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
    {notice && <p className="text-sm text-muted-foreground" role="status">{notice}</p>}
  </>;

  if (standalone) {
    return (
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle>Connected accounts</CardTitle>
              <CardDescription>Review workspace connections, granted scopes and credential lifecycle. Tokens remain encrypted and server-side.</CardDescription>
            </div>
            <Button type="button" size="sm" variant="outline" onClick={() => void loadAccounts()} disabled={loading}>
              <RefreshCw size={14} /> Refresh
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-6">
          <section aria-label="Workspace accounts" className="space-y-3">
            <h3 className="text-sm font-medium">Workspace accounts</h3>
            {accountList}
          </section>
          <section aria-label="Available providers" className="space-y-3">
            {providerList}
          </section>
          {errors}
        </CardContent>
      </Card>
    );
  }

  return <>
    <DropdownMenuItem onSelect={(event) => { event.preventDefault(); setOpen(true); }}>
      <Link2 size={15} /> Manage connected accounts
    </DropdownMenuItem>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="ox-chat-preferences-dialog">
        <DialogHeader>
          <DialogTitle>Connected accounts</DialogTitle>
          <DialogDescription>Review workspace social connections. Credentials remain server-side; account actions are checked against your workspace role.</DialogDescription>
        </DialogHeader>
        <div className="ox-chat-preferences-fields">
          <div className="flex items-center justify-between gap-3">
            <strong className="text-sm">Workspace accounts</strong>
            <Button type="button" size="sm" variant="ghost" onClick={() => void loadAccounts()} disabled={loading}>
              <RefreshCw size={14} /> Refresh
            </Button>
          </div>
          {accountList}
          {providerList}
          {errors}
        </div>
      </DialogContent>
    </Dialog>
  </>;
}


export function ChatConnectedAccountsMenuItem() {
  return <ConnectedAccountsSettings />;
}

export function WorkspaceConnectedAccountsSettings() {
  return <ConnectedAccountsSettings standalone />;
}
