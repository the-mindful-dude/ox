"use client";

import { useEffect, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { GatewayOption, ModelCatalogEntry, ModelGatewayId } from "@/lib/agent/model-gateways";

type Preference = {
  modelGateway: ModelGatewayId;
  modelProvider: string;
  modelId: string;
};

const fallbackPreference: Preference = {
  modelGateway: "demo",
  modelProvider: "ox",
  modelId: "ox-deterministic-demo-v1",
};

export function AgentModelSettings() {
  const [preference, setPreference] = useState<Preference>(fallbackPreference);
  const [gatewayId, setGatewayId] = useState<ModelGatewayId>("demo");
  const [providerId, setProviderId] = useState("ox");
  const [modelId, setModelId] = useState("ox-deterministic-demo-v1");
  const [customModelId, setCustomModelId] = useState("");
  const [gateways, setGateways] = useState<GatewayOption[]>([]);
  const [models, setModels] = useState<ModelCatalogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingModels, setLoadingModels] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [canManagePreferences, setCanManagePreferences] = useState(false);

  const providers = useMemo(
    () => [...new Map(models.map((model) => [model.providerId, model.providerLabel])).entries()],
    [models],
  );
  const filteredModels = useMemo(
    () => models.filter((model) => model.providerId === providerId),
    [models, providerId],
  );

  async function loadModels(nextGateway: ModelGatewayId, preferredModel?: string, preferredProvider?: string) {
    setLoadingModels(true);
    setError("");
    try {
      const response = await fetch("/api/agent/models?gateway=" + encodeURIComponent(nextGateway), {
        cache: "no-store",
      });
      const payload = await response.json() as {
        models?: ModelCatalogEntry[];
        error?: string;
      };
      if (!response.ok || !payload.models) {
        throw new Error(payload.error || "Unable to load models for this gateway.");
      }

      setModels(payload.models);
      const isSavedCloudflareCustomModel = nextGateway === "cloudflare"
        && Boolean(preferredModel)
        && !payload.models.some((model) => model.id === preferredModel)
        && /^[a-z0-9][a-z0-9._-]{0,63}\/[A-Za-z0-9][A-Za-z0-9._:/+-]{0,159}$/i.test(preferredModel ?? "");

      if (isSavedCloudflareCustomModel && preferredModel) {
        setProviderId("custom");
        setModelId("__custom__");
        setCustomModelId(preferredModel);
        return;
      }

      const nextProvider = preferredProvider && payload.models.some((model) => model.providerId === preferredProvider)
        ? preferredProvider
        : payload.models[0]?.providerId ?? "";
      setProviderId(nextProvider);
      const nextModel = preferredModel && payload.models.some((model) => model.id === preferredModel)
        ? preferredModel
        : payload.models.find((model) => model.providerId === nextProvider)?.id ?? "";
      setModelId(nextModel);
      if (nextModel !== "__custom__") setCustomModelId("");
    } catch (loadError) {
      setModels([]);
      setModelId("");
      setError(loadError instanceof Error ? loadError.message : "Unable to load model catalog.");
    } finally {
      setLoadingModels(false);
    }
  }

  useEffect(() => {
    let active = true;
    async function loadPreferences() {
      try {
        const response = await fetch("/api/agent/preferences", { cache: "no-store" });
        const payload = await response.json() as {
          preference?: Preference;
          gateways?: GatewayOption[];
          canManagePreferences?: boolean;
          error?: string;
        };
        if (!response.ok || !payload.preference || !payload.gateways) {
          throw new Error(payload.error || "Unable to load agent preferences.");
        }
        if (!active) return;

        setPreference(payload.preference);
        setGateways(payload.gateways);
        setCanManagePreferences(payload.canManagePreferences === true);
        const savedGateway = payload.gateways.find((item) => item.id === payload.preference?.modelGateway);
        const selectedGateway = savedGateway?.configured ? payload.preference.modelGateway : "demo";
        setGatewayId(selectedGateway);
        await loadModels(selectedGateway, selectedGateway === payload.preference.modelGateway ? payload.preference.modelId : undefined,
          selectedGateway === payload.preference.modelGateway ? payload.preference.modelProvider : undefined);
      } catch (loadError) {
        if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load agent settings.");
      } finally {
        if (active) setLoading(false);
      }
    }
    void loadPreferences();
    return () => { active = false; };
  }, []);

  async function changeGateway(value: string) {
    if (value !== "demo" && value !== "vercel" && value !== "cloudflare") return;
    const nextGateway = value as ModelGatewayId;
    setGatewayId(nextGateway);
    setProviderId("");
    setModelId("");
    setNotice("");
    await loadModels(nextGateway);
  }

  const usesCustomCloudflareModel = gatewayId === "cloudflare" && modelId === "__custom__";
  const effectiveModelId = usesCustomCloudflareModel ? customModelId.trim() : modelId;

  async function savePreference() {
    if (!effectiveModelId || saving) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/agent/preferences", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gatewayId, modelId: effectiveModelId }),
      });
      const payload = await response.json() as { preference?: Preference; error?: string };
      if (!response.ok || !payload.preference) {
        throw new Error(payload.error || "Unable to save the model preference.");
      }
      setPreference(payload.preference);
      setNotice("Default model saved for this workspace.");
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Unable to save the model preference.");
    } finally {
      setSaving(false);
    }
  }

  const selectedGateway = gateways.find((gateway) => gateway.id === gatewayId);
  const selectedModel = filteredModels.find((model) => model.id === modelId);
  const imageInputStatus = gatewayId === "vercel"
    ? "Vercel Gateway vision filter enforced per request"
    : selectedModel?.imageInput === true
      ? "Supported by gateway metadata"
      : selectedModel?.imageInput === false
        ? "Not supported by this model"
        : "Not confirmed by the gateway";
  const selectionChanged = preference.modelGateway !== gatewayId
    || preference.modelId !== effectiveModelId;

  return (
    <Card className="settings-card">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle>Agent model</CardTitle>
            <CardDescription>Choose the gateway, upstream provider and model used for new OX runs.</CardDescription>
          </div>
          <Badge variant="outline">{selectionChanged ? "Unsaved changes" : "Workspace default"}</Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="grid gap-4 md:grid-cols-3">
          <div className="space-y-2">
            <Label htmlFor="agent-gateway">Model gateway</Label>
            <Select value={gatewayId} onValueChange={changeGateway} disabled={loading || saving || !canManagePreferences}>
              <SelectTrigger id="agent-gateway"><SelectValue placeholder="Select a gateway" /></SelectTrigger>
              <SelectContent>
                {gateways.map((gateway) => (
                  <SelectItem key={gateway.id} value={gateway.id} disabled={!gateway.configured}>
                    {gateway.configured ? gateway.label : gateway.label + " · not configured"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="agent-model-provider">Model provider</Label>
            <Select value={providerId} onValueChange={(value) => {
              setProviderId(value);
              const firstModel = models.find((model) => model.providerId === value);
              setModelId(firstModel?.id ?? "");
            }} disabled={loading || loadingModels || providers.length === 0 || saving || !canManagePreferences}>
              <SelectTrigger id="agent-model-provider"><SelectValue placeholder="Select a provider" /></SelectTrigger>
              <SelectContent>
                {providers.map(([id, label]) => <SelectItem key={id} value={id}>{label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="agent-model-id">Model</Label>
            <Select value={modelId} onValueChange={setModelId} disabled={loading || loadingModels || filteredModels.length === 0 || saving || !canManagePreferences}>
              <SelectTrigger id="agent-model-id"><SelectValue placeholder="Select a model" /></SelectTrigger>
              <SelectContent>
                {filteredModels.map((model) => (
                  <SelectItem key={model.id} value={model.id}>{model.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="rounded-lg border border-border/70 bg-muted/20 p-3 text-sm">
          <p className="font-medium">Image attachment capability: {imageInputStatus}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            OX enforces image support on the server. Vercel requests require a vision-capable serving provider; Cloudflare models must explicitly report image support. Unknown or unsupported Cloudflare models can still handle text and extracted PDF content, but image attachments are rejected.
          </p>
        </div>

        {usesCustomCloudflareModel && (
          <div className="max-w-xl space-y-2">
            <Label htmlFor="agent-custom-model">Third-party model ID</Label>
            <Input
              id="agent-custom-model"
              value={customModelId}
              onChange={(event) => setCustomModelId(event.target.value)}
              placeholder="e.g. openai/gpt-4.1"
              autoComplete="off"
              disabled={!canManagePreferences || saving}
            />
            <p className="text-xs text-muted-foreground">Enter the exact provider/model ID supported by Cloudflare AI Gateway. Cloudflare's account model search currently lists Workers AI models; third-party IDs are entered explicitly.</p>
          </div>
        )}

        <div className="rounded-lg border border-border/70 bg-muted/20 p-3 text-sm text-muted-foreground">
          {loading ? "Loading workspace model settings…" : loadingModels ? "Loading the selected gateway's model catalog…" : selectedGateway?.description}
          <p className="mt-2">Gateway credentials are managed by the OX deployment. They are never sent to the browser or stored in workspace preferences.</p>
          <p className="mt-2">When you use a hosted model, conversation content is sent to the selected gateway and its upstream provider for inference. Review their data handling terms before enabling a gateway for a workspace.</p>
          <p className="mt-2">To enable Vercel, configure AI_GATEWAY_API_KEY or deployment OIDC. To enable Cloudflare, configure CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN on the server, then redeploy.</p>
        </div>

        {!loading && !canManagePreferences && <p className="text-sm text-muted-foreground">Only workspace owners, admins and editors can change agent model preferences.</p>}
        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        {notice && <p className="text-sm text-emerald-400" role="status">{notice}</p>}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">
            This selection applies to new conversations and runs. Existing runs retain their original model snapshot.
          </p>
          <Button onClick={savePreference} disabled={loading || loadingModels || saving || !canManagePreferences || !effectiveModelId || !selectionChanged}>
            {saving ? "Saving…" : "Save model preference"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
