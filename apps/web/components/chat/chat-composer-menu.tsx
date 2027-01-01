"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChatConnectedAccountsMenuItem } from "./chat-connected-accounts-dialog";
import { ChatApprovalsMenuItem } from "./chat-approvals-dialog";
import { ChatCapabilitiesMenuItem } from "./chat-capabilities-dialog";
import { ChevronDown, FileText, Plus, Settings2, Paperclip } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";

type GatewayOption = { id: string; label: string; configured: boolean };
type ModelOption = { id: string; name: string; providerId: string; providerLabel: string };

export function ChatComposerMenu({ onFilesSelected }: {
  onFilesSelected: (files: File[]) => void;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const pathname = usePathname();
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [gateways, setGateways] = useState<GatewayOption[]>([]);
  const [gateway, setGateway] = useState("demo");
  const [modelId, setModelId] = useState("");
  const [autonomyMode, setAutonomyMode] = useState<"observe" | "prepare">("prepare");
  const [operatingInstructions, setOperatingInstructions] = useState("");
  const [canManagePreferences, setCanManagePreferences] = useState(false);
  const [models, setModels] = useState<ModelOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const modelRequestRef = useRef(0);

  async function loadModels(gatewayId: string) {
    const requestId = ++modelRequestRef.current;
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/agent/models?gateway=${encodeURIComponent(gatewayId)}`, { cache: "no-store" });
      const payload = await response.json() as { models?: ModelOption[]; error?: string };
      if (!response.ok) throw new Error(payload.error || "Model catalog is unavailable.");
      if (requestId === modelRequestRef.current) setModels(payload.models ?? []);
    } catch (cause) {
      if (requestId === modelRequestRef.current) {
        setModels([]);
        setError(cause instanceof Error ? cause.message : "Model catalog is unavailable.");
      }
    } finally {
      if (requestId === modelRequestRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    if (!preferencesOpen) return;
    let active = true;
    async function loadPreferences() {
      const requestId = ++modelRequestRef.current;
      setLoading(true);
      setError(null);
      try {
        const response = await fetch("/api/agent/preferences", { cache: "no-store" });
        const payload = await response.json() as {
          preference?: { modelGateway?: string; modelId?: string; autonomyMode?: "observe" | "prepare"; operatingInstructions?: string };
          canManagePreferences?: boolean;
          gateways?: GatewayOption[];
          error?: string;
        };
        if (!response.ok) throw new Error(payload.error || "Agent preferences are unavailable.");
        if (!active) return;
        const selectedGateway = payload.preference?.modelGateway ?? "demo";
        setGateways(payload.gateways ?? []);
        setGateway(selectedGateway);
        setModelId(payload.preference?.modelId ?? "");
        setAutonomyMode(payload.preference?.autonomyMode === "observe" ? "observe" : "prepare");
        setOperatingInstructions(payload.preference?.operatingInstructions ?? "");
        setCanManagePreferences(payload.canManagePreferences === true);
        const catalogResponse = await fetch(`/api/agent/models?gateway=${encodeURIComponent(selectedGateway)}`, { cache: "no-store" });
        const catalog = await catalogResponse.json() as { models?: ModelOption[]; error?: string };
        if (!catalogResponse.ok) throw new Error(catalog.error || "Model catalog is unavailable.");
        if (active && requestId === modelRequestRef.current) setModels(catalog.models ?? []);
      } catch (cause) {
        if (active && requestId === modelRequestRef.current) setError(cause instanceof Error ? cause.message : "Agent preferences are unavailable.");
      } finally {
        if (active && requestId === modelRequestRef.current) setLoading(false);
      }
    }
    void loadPreferences();
    return () => { active = false; };
  }, [preferencesOpen]);

  async function savePreferences() {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/agent/preferences", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gatewayId: gateway, modelId, autonomyMode, operatingInstructions }),
      });
      const payload = await response.json() as { error?: string };
      if (!response.ok) throw new Error(payload.error || "Agent preferences could not be saved.");
      setNotice("Model preference saved for this workspace.");
      setPreferencesOpen(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Agent preferences could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  const selectedGateway = gateways.find((item) => item.id === gateway);
  return <>
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon" aria-label="Open composer resources" className="ox-chat-composer-plus">
          <Plus size={18} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="ox-chat-composer-menu">
        <DropdownMenuLabel>Resources</DropdownMenuLabel>
        <DropdownMenuItem onSelect={(event) => { event.preventDefault(); fileInput.current?.click(); }}>
          <Paperclip size={15} /> Add files <span className="ox-chat-menu-hint">Text · PDF · Images</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Workspace context</DropdownMenuLabel>
        <DropdownMenuItem disabled>
          <FileText size={15} /> Research source selection <span className="ox-chat-menu-hint">Not available in chat yet</span>
        </DropdownMenuItem>
        <ChatConnectedAccountsMenuItem />
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Agent</DropdownMenuLabel>
        <ChatCapabilitiesMenuItem />
        <ChatApprovalsMenuItem />
        <DropdownMenuItem asChild>
          <Link href={`/workspace/settings?returnTo=${encodeURIComponent(pathname || "/workspace/c")}`}>
            <Settings2 size={15} /> All agent settings
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => setPreferencesOpen(true)}>
          <Settings2 size={15} /> Quick model preferences
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    <Input ref={fileInput} type="file" multiple accept=".txt,.md,.csv,.json,.yaml,.yml,.xml,.pdf,.png,.jpg,.jpeg,.webp,text/plain,text/markdown,text/csv,application/json,application/xml,application/pdf,image/png,image/jpeg,image/webp" className="sr-only"
      aria-label="Choose text files" onChange={(event) => {
        const files = Array.from(event.currentTarget.files ?? []);
        if (files.length) onFilesSelected(files);
        event.currentTarget.value = "";
      }} />
    <Dialog open={preferencesOpen} onOpenChange={setPreferencesOpen}>
      <DialogContent className="ox-chat-preferences-dialog">
        <DialogHeader>
          <DialogTitle>Agent model preferences</DialogTitle>
          <DialogDescription>Configure the model, workspace operating instructions and the maximum autonomy allowed for new runs. These settings cannot grant permissions or bypass approvals.</DialogDescription>
        </DialogHeader>
        <div className="ox-chat-preferences-fields">
          <label>Model gateway
            <Select value={gateway} disabled={!canManagePreferences} onValueChange={(next) => {
              setGateway(next);
              setModelId("");
              void loadModels(next);
            }}>
              <SelectTrigger><SelectValue placeholder="Select a gateway" /></SelectTrigger>
              <SelectContent>
                {gateways.map((item) => <SelectItem key={item.id} value={item.id} disabled={!item.configured}>
                  {item.label}{item.configured ? "" : " — not configured"}
                </SelectItem>)}
              </SelectContent>
            </Select>
          </label>
          <label>Model
            <Select value={modelId} onValueChange={setModelId} disabled={!canManagePreferences || loading || models.length === 0}>
              <SelectTrigger><SelectValue placeholder={loading ? "Loading models…" : "Select a model"} /></SelectTrigger>
              <SelectContent>
                {models.map((model) => <SelectItem key={model.id} value={model.id}>{model.name} · {model.providerLabel}</SelectItem>)}
              </SelectContent>
            </Select>
          </label>
          <label>Autonomy mode
            <Select value={autonomyMode} disabled={!canManagePreferences} onValueChange={(value) => setAutonomyMode(value as "observe" | "prepare")}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="observe">Observe — read-only</SelectItem>
                <SelectItem value="prepare">Prepare — create workspace drafts</SelectItem>
              </SelectContent>
            </Select>
          </label>
          <p className="ox-chat-menu-hint">Observe disables workspace writes. Prepare permits only operations allowed by your current workspace role. Approval-bound internal writes pause for independent owner/admin review; external actions remain unavailable to this chat runtime.</p>
          <label>Operating instructions
            <Textarea rows={5} maxLength={4000} disabled={!canManagePreferences} value={operatingInstructions}
              onChange={(event) => setOperatingInstructions(event.currentTarget.value)}
              placeholder="Describe preferred response style, research depth, formatting or working conventions." />
          </label>
          <p className="ox-chat-menu-hint">Up to 4,000 characters. Instructions guide the agent but cannot change permissions, safety rules or approval requirements.</p>
          {!canManagePreferences && <p className="ox-chat-menu-hint">Only workspace owners, admins and editors can change agent preferences.</p>}
          {selectedGateway && !selectedGateway.configured && <p className="ox-chat-menu-hint">This gateway is not configured for the current OX deployment.</p>}
          {error && <p className="ox-chat-error" role="alert">{error}</p>}
          {notice && <p className="ox-chat-notice" role="status">{notice}</p>}
          <div className="ox-chat-preferences-actions">
            <Button type="button" variant="outline" onClick={() => setPreferencesOpen(false)}>Cancel</Button>
            <Button type="button" onClick={() => void savePreferences()} disabled={!canManagePreferences || saving || loading || !modelId || !selectedGateway?.configured}>
              {saving ? "Saving…" : "Save preferences"} <ChevronDown size={14} />
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  </>;
}
