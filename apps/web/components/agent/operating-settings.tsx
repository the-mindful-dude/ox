"use client";

import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

type OperatingPreference = {
  autonomyMode: "observe" | "prepare";
  operatingInstructions: string;
};

export function AgentOperatingSettings() {
  const [preference, setPreference] = useState<OperatingPreference>({
    autonomyMode: "prepare",
    operatingInstructions: "",
  });
  const [canManage, setCanManage] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const response = await fetch("/api/agent/preferences", { cache: "no-store" });
        const payload = await response.json() as {
          preference?: OperatingPreference;
          canManagePreferences?: boolean;
          error?: string;
        };
        if (!response.ok || !payload.preference) {
          throw new Error(payload.error || "Unable to load operating preferences.");
        }
        if (!active) return;
        setPreference({
          autonomyMode: payload.preference.autonomyMode === "observe" ? "observe" : "prepare",
          operatingInstructions: payload.preference.operatingInstructions ?? "",
        });
        setCanManage(payload.canManagePreferences === true);
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : "Unable to load operating preferences.");
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => { active = false; };
  }, []);

  async function save() {
    if (saving || !canManage) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/agent/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(preference),
      });
      const payload = await response.json() as { preference?: OperatingPreference; error?: string };
      if (!response.ok || !payload.preference) {
        throw new Error(payload.error || "Unable to save operating preferences.");
      }
      setPreference({
        autonomyMode: payload.preference.autonomyMode,
        operatingInstructions: payload.preference.operatingInstructions,
      });
      setNotice("Operating preferences saved for this workspace.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save operating preferences.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="settings-card">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle>Agent operating policy</CardTitle>
            <CardDescription>Set the maximum autonomy and working conventions for new OX runs.</CardDescription>
          </div>
          <Badge variant="outline">{preference.autonomyMode === "observe" ? "Read-only" : "Prepare mode"}</Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="max-w-xl space-y-2">
          <Label htmlFor="agent-autonomy-mode">Autonomy mode</Label>
          <Select
            value={preference.autonomyMode}
            disabled={loading || saving || !canManage}
            onValueChange={(value) => setPreference((current) => ({
              ...current,
              autonomyMode: value === "observe" ? "observe" : "prepare",
            }))}
          >
            <SelectTrigger id="agent-autonomy-mode"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="observe">Observe — read operations only</SelectItem>
              <SelectItem value="prepare">Prepare — propose permitted workspace changes</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="rounded-lg border border-border/70 bg-muted/20 p-3 text-sm">
          <p className="font-medium">Observe mode</p>
          <p className="mt-1 text-muted-foreground">The agent can inspect authorized workspace information. Workspace writes are excluded from model-visible tools and denied again at execution.</p>
          <p className="mt-3 font-medium">Prepare mode</p>
          <p className="mt-1 text-muted-foreground">The agent can prepare only actions allowed by the member's current workspace role. Actions requiring independent review remain paused until an eligible reviewer approves the exact input. This setting does not enable external publishing or bypass approval.</p>
        </div>

        <div className="max-w-3xl space-y-2">
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="agent-operating-instructions">Operating instructions</Label>
            <span className="text-xs tabular-nums text-muted-foreground">{preference.operatingInstructions.length}/4000</span>
          </div>
          <Textarea
            id="agent-operating-instructions"
            rows={7}
            maxLength={4000}
            disabled={loading || saving || !canManage}
            value={preference.operatingInstructions}
            onChange={(event) => setPreference((current) => ({
              ...current,
              operatingInstructions: event.currentTarget.value,
            }))}
            placeholder="Describe preferred response style, research depth, formatting or working conventions."
          />
          <p className="text-xs text-muted-foreground">Instructions are preferences, not policy. They cannot grant capabilities, change workspace permissions or override safety and approval requirements.</p>
        </div>

        {!canManage && !loading && <p className="text-sm text-muted-foreground">Only workspace owners, admins and editors can change agent preferences.</p>}
        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        {notice && <p className="text-sm text-emerald-400" role="status">{notice}</p>}
        <div className="flex justify-end">
          <Button onClick={save} disabled={loading || saving || !canManage}>
            {saving ? "Saving…" : "Save operating policy"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
