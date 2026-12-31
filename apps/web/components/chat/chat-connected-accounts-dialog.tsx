"use client";

import { useCallback, useEffect, useState } from "react";
import { ExternalLink, Link2, Loader2, RefreshCw, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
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
};

type Provider = { id: "x" | "linkedin"; configured: boolean };
type AccountPayload = { accounts: ConnectedAccount[]; providers: Provider[]; canManageAccounts: boolean };

const PROVIDER_LABELS: Record<Provider["id"], string> = { x: "X", linkedin: "LinkedIn" };

export function ChatConnectedAccountsMenuItem() {
  const [open, setOpen] = useState(false);
  const [accounts, setAccounts] = useState<ConnectedAccount[]>([]);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [canManageAccounts, setCanManageAccounts] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busyProvider, setBusyProvider] = useState<string | null>(null);
  const [busyAccount, setBusyAccount] = useState<number | null>(null);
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
    if (open) void loadAccounts();
  }, [loadAccounts, open]);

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

  async function disconnect(account: ConnectedAccount) {
    setBusyAccount(account.id);
    setError(null);
    try {
      const response = await fetch(`/api/integrations/accounts/${account.id}`, { method: "DELETE" });
      const payload = await response.json() as { error?: string };
      if (!response.ok) throw new Error(payload.error || "The account could not be disconnected.");
      setAccounts((current) => current.filter((item) => item.id !== account.id));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The account could not be disconnected.");
    } finally {
      setBusyAccount(null);
    }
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
          <div className="ox-chat-connected-account-heading">
            <strong>Workspace accounts</strong>
            <Button type="button" size="sm" variant="ghost" onClick={() => void loadAccounts()} disabled={loading}>
              <RefreshCw size={14} /> Refresh
            </Button>
          </div>
          {loading && <p className="ox-chat-menu-hint">Loading connected accounts…</p>}
          {!loading && accounts.length === 0 && <p className="ox-chat-menu-hint">No social accounts are connected to this workspace.</p>}
          {accounts.map((account) => <div className="ox-chat-connected-account" key={account.id}>
            <div className="ox-chat-connected-account-copy">
              <strong>{account.displayName || account.handle}</strong>
              <span>{account.platform.toUpperCase()} · @{account.handle}</span>
              <small>{account.status.replaceAll("_", " ")} · {account.capabilities?.publish ? "Publishing enabled" : "Read-only or unavailable"}</small>
            </div>
            <Button type="button" size="sm" variant="outline" onClick={() => void disconnect(account)}
              disabled={!canManageAccounts || busyAccount === account.id || account.status === "revoked"}>
              {busyAccount === account.id ? <Loader2 size={14} className="animate-spin" /> : <Unplug size={14} />}
              Disconnect
            </Button>
          </div>)}
          <div className="ox-chat-connected-providers">
            <strong>Available providers</strong>
            {providers.map((provider) => <div className="ox-chat-connected-provider" key={provider.id}>
              <span>{PROVIDER_LABELS[provider.id]}</span>
              <Button type="button" size="sm" onClick={() => void connect(provider)}
                disabled={!canManageAccounts || !provider.configured || busyProvider !== null}>
                {busyProvider === provider.id ? <Loader2 size={14} className="animate-spin" /> : <ExternalLink size={14} />}
                {!canManageAccounts ? "Owner/admin only" : provider.configured ? "Connect" : "Not configured"}
              </Button>
            </div>)}
          </div>
          {!canManageAccounts && <p className="ox-chat-menu-hint">Only workspace owners and admins can connect or disconnect accounts.</p>}
          {error && <p className="ox-chat-error" role="alert">{error}</p>}
        </div>
      </DialogContent>
    </Dialog>
  </>;
}
