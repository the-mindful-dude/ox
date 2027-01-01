"use client";

import { useCallback, useEffect, useState } from "react";
import { ShieldCheck, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";

type Capability = {
  id: string;
  name: string;
  description: string;
  category: "research" | "content";
  action: "read" | "workspace_write";
  availability: "available" | "approval_required" | "autonomy_restricted" | "restricted";
  available: boolean;
  approvalRequired: boolean;
  approvalPolicy: string;
  reason: string | null;
  parameters: {
    required?: string[];
    properties?: Record<string, { type?: string; description?: string; enum?: string[]; minimum?: number; maximum?: number }>;
  };
};

export function ChatCapabilitiesMenuItem() {
  const [open, setOpen] = useState(false);
  const [capabilities, setCapabilities] = useState<Capability[]>([]);
  const [autonomyMode, setAutonomyMode] = useState<"observe" | "prepare">("prepare");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadCapabilities = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/agent/capabilities", { cache: "no-store" });
      const payload = await response.json() as { capabilities?: Capability[]; autonomyMode?: "observe" | "prepare"; error?: string };
      if (!response.ok) throw new Error(payload.error || "Agent capabilities could not be loaded.");
      setCapabilities(payload.capabilities ?? []);
      setAutonomyMode(payload.autonomyMode === "observe" ? "observe" : "prepare");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Agent capabilities could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) void loadCapabilities();
  }, [loadCapabilities, open]);

  return <>
    <DropdownMenuItem onSelect={(event) => { event.preventDefault(); setOpen(true); }}>
      <Wrench size={15} /> Available capabilities
    </DropdownMenuItem>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="ox-chat-preferences-dialog">
        <DialogHeader>
          <DialogTitle>Available capabilities</DialogTitle>
          <DialogDescription>These are the agent operations currently registered for this workspace. OX selects them from your request; this panel does not grant additional permissions. The current autonomy mode is {autonomyMode === "observe" ? "Observe" : "Prepare"}. Observe mode excludes workspace writes. Prepare mode can propose approval-bound changes, but cannot execute them until an independent reviewer approves the exact input.</DialogDescription>
        </DialogHeader>
        <div className="ox-chat-capabilities-list">
          {loading && <p className="ox-chat-menu-hint">Loading capability catalog…</p>}
          {!loading && capabilities.length === 0 && !error && <p className="ox-chat-menu-hint">No capabilities are currently registered.</p>}
          {capabilities.map((capability) => <section className="ox-chat-capability" key={capability.id}>
            <div className="ox-chat-capability-heading">
              <strong>{capability.name}</strong>
              <span className={[
                "ox-chat-capability-state",
                capability.availability === "available" ? "is-available" : "",
                capability.availability === "approval_required" ? "is-approval-required" : "",
                capability.availability === "autonomy_restricted" ? "is-approval-required" : "",
              ].filter(Boolean).join(" ")}>
                {capability.availability === "available"
                  ? "Available"
                  : capability.availability === "approval_required"
                    ? "Approval required"
                    : capability.availability === "autonomy_restricted"
                      ? "Disabled in Observe mode"
                      : "Restricted"}
              </span>
            </div>
            <p>{capability.description}</p>
            <div className="ox-chat-capability-meta">
              <span>{capability.category === "research" ? "Research" : "Content"}</span>
              <span>{capability.action === "read" ? "Read-only" : "Workspace write"}</span>
              {capability.availability !== "restricted" && <span><ShieldCheck size={12} /> Permission checked</span>}
            </div>
            {capability.reason && <p className="ox-chat-menu-hint">{capability.reason}</p>}
            {Object.keys(capability.parameters.properties ?? {}).length > 0 && <details>
              <summary>Input requirements</summary>
              <ul>
                {Object.entries(capability.parameters.properties ?? {}).map(([key, value]) => <li key={key}>
                  <code>{key}</code>{capability.parameters.required?.includes(key) ? " · required" : " · optional"}
                  {value.description ? ` — ${value.description}` : ""}
                </li>)}
              </ul>
            </details>}
          </section>)}
          {error && <p className="ox-chat-error" role="alert">{error}</p>}
          <div className="ox-chat-preferences-actions">
            <Button type="button" variant="outline" onClick={() => void loadCapabilities()} disabled={loading}>Refresh</Button>
            <Button type="button" onClick={() => setOpen(false)}>Close</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  </>;
}
