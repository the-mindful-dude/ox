"use client";

import { useCallback, useEffect, useState } from "react";
import { Activity, CheckCircle2, CircleAlert, Clock3, RefreshCw, ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

type IncidentEvent = {
  id: number; eventType: string; summary: string; actorUserId: string | null;
  createdAt: string; metadata: Record<string, unknown>;
};
type Incident = {
  id: string; automationId: string; automationName: string; title: string; description: string;
  severity: "info" | "warning" | "critical"; status: "open" | "acknowledged" | "resolved";
  firstSeenAt: string; lastSeenAt: string; occurrenceCount: number;
  acknowledgedAt: string | null; resolvedAt: string | null; resolutionReason: string | null;
  assignedTo: string | null; assignedAt: string | null; acknowledgementDueAt: string | null; escalatedAt: string | null;
  events: IncidentEvent[];
};
type Member = { id: string; name: string; role: string };
type Policy = { acknowledgementSlaMinutes: number; escalationAfterMinutes: number; minimumEscalationSeverity: "info" | "warning" | "critical"; escalationEnabled: boolean };
type Payload = { incidents: Incident[]; counts: { open: number; acknowledged: number; resolved: number }; members: Member[]; policy: Policy };

function relativeTime(value: string) {
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 1000));
  if (seconds < 60) return seconds + "s ago";
  if (seconds < 3600) return Math.floor(seconds / 60) + "m ago";
  if (seconds < 86400) return Math.floor(seconds / 3600) + "h ago";
  return Math.floor(seconds / 86400) + "d ago";
}

export function MonitorIncidentPanel({ role }: { role: string }) {
  const [payload, setPayload] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<"active" | "all">("active");
  const [query, setQuery] = useState("");
  const [severity, setSeverity] = useState<"all" | "critical" | "warning" | "info">("all");
  const [policy, setPolicy] = useState<Policy>({ acknowledgementSlaMinutes: 60, escalationAfterMinutes: 240, minimumEscalationSeverity: "warning", escalationEnabled: true });
  const [policyBusy, setPolicyBusy] = useState(false);
  const canResolve = ["owner", "admin", "editor"].includes(role);
  const canManage = ["owner", "admin"].includes(role);

  const refresh = useCallback(async () => {
    const response = await fetch("/api/incidents", { cache: "no-store" });
    const data = await response.json() as Payload & { error?: string };
    if (!response.ok) throw new Error(data.error || "Unable to load monitor incidents.");
    setPayload(data);
    if (data.policy) setPolicy(data.policy);
  }, []);

  useEffect(() => {
    let alive = true;
    void refresh().catch((cause) => { if (alive) setError(cause instanceof Error ? cause.message : "Unable to load incidents."); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [refresh]);

  async function operate(incident: Incident, action: "acknowledge" | "resolve" | "assign", assignedTo?: string | null) {
    setBusyId(incident.id); setError("");
    try {
      const response = await fetch("/api/incidents", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ incidentId: incident.id, action, ...(action === "assign" ? { assignedTo: assignedTo || null } : {}) }),
      });
      const data = await response.json() as { error?: string };
      if (!response.ok) throw new Error(data.error || "Unable to update incident.");
      await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to update incident."); }
    finally { setBusyId(null); }
  }

  async function savePolicy() {
    setPolicyBusy(true); setError("");
    try {
      const response = await fetch("/api/incidents", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ incidentId: "00000000-0000-4000-8000-000000000000", action: "update_policy", policy }) });
      const data = await response.json() as { error?: string };
      if (!response.ok) throw new Error(data.error || "Unable to save escalation policy.");
      await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to save escalation policy."); }
    finally { setPolicyBusy(false); }
  }

  const incidents = (payload?.incidents ?? []).filter((incident) => (filter === "all" || incident.status !== "resolved")
    && (severity === "all" || incident.severity === severity)
    && (!query.trim() || (incident.title + " " + incident.automationName + " " + incident.description).toLowerCase().includes(query.trim().toLowerCase())));
  return <div className="page-stack">
    <div className="page-intro"><div><div className="eyebrow">OPERATIONS / INCIDENTS</div><div className="page-title">Incident response</div><div className="page-description">A shared operational record of monitor failures, acknowledgement and recovery.</div></div></div>
    <Card className="automation-incident-panel">
    <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
      <div><CardTitle className="flex items-center gap-2"><Activity size={16} /> Monitor incidents</CardTitle>
        <CardDescription>Deduplicated failures, operator acknowledgement and automatic recovery.</CardDescription></div>
      <Button size="sm" variant="outline" onClick={() => { setLoading(true); void refresh().catch((cause) => setError(cause instanceof Error ? cause.message : "Unable to refresh incidents.")).finally(() => setLoading(false)); }} disabled={loading}>
        <RefreshCw size={13} /> Refresh
      </Button>
    </CardHeader>
    <CardContent className="space-y-4">
      <div className="grid grid-cols-3 gap-2">
        <div className="rounded-lg border border-border/70 p-3"><div className="text-xs text-muted-foreground">Open</div><div className="text-xl font-semibold tabular-nums">{payload?.counts.open ?? "—"}</div></div>
        <div className="rounded-lg border border-border/70 p-3"><div className="text-xs text-muted-foreground">Acknowledged</div><div className="text-xl font-semibold tabular-nums">{payload?.counts.acknowledged ?? "—"}</div></div>
        <div className="rounded-lg border border-border/70 p-3"><div className="text-xs text-muted-foreground">Resolved</div><div className="text-xl font-semibold tabular-nums">{payload?.counts.resolved ?? "—"}</div></div>
      </div>
      {canManage && <section className="rounded-lg border border-border/70 p-3 space-y-3">
        <div><h3 className="text-sm font-semibold">Escalation policy</h3><p className="text-xs text-muted-foreground">Unacknowledged incidents are escalated to workspace owners and admins after the configured delay.</p></div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-xs text-muted-foreground">Acknowledgement SLA (minutes)<Input type="number" min={5} max={10080} value={policy.acknowledgementSlaMinutes} onChange={(event) => setPolicy((current) => ({ ...current, acknowledgementSlaMinutes: Number(event.target.value) }))} /></label>
          <label className="space-y-1 text-xs text-muted-foreground">Escalate after (minutes)<Input type="number" min={5} max={10080} value={policy.escalationAfterMinutes} onChange={(event) => setPolicy((current) => ({ ...current, escalationAfterMinutes: Number(event.target.value) }))} /></label>
          <label className="space-y-1 text-xs text-muted-foreground">Minimum severity
            <Select value={policy.minimumEscalationSeverity} onValueChange={(value) => setPolicy((current) => ({ ...current, minimumEscalationSeverity: value as Policy["minimumEscalationSeverity"] }))}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="info">Info</SelectItem><SelectItem value="warning">Warning</SelectItem><SelectItem value="critical">Critical</SelectItem></SelectContent></Select>
          </label>
          <Button type="button" size="sm" variant={policy.escalationEnabled ? "secondary" : "outline"} onClick={() => setPolicy((current) => ({ ...current, escalationEnabled: !current.escalationEnabled }))}>{policy.escalationEnabled ? "Escalation enabled" : "Escalation disabled"}</Button>
        </div>
        <div className="flex justify-end"><Button size="sm" onClick={() => void savePolicy()} disabled={policyBusy}>{policyBusy ? "Saving…" : "Save policy"}</Button></div>
        <p className="text-[11px] text-muted-foreground">Worker cadence is currently daily on Vercel Hobby. SLA and escalation checks are evaluated when the worker runs; this is not real-time paging.</p>
      </section>}
      <div className="flex items-center gap-2">
        <Button size="sm" variant={filter === "active" ? "secondary" : "ghost"} onClick={() => setFilter("active")}>Active</Button>
        <Button size="sm" variant={filter === "all" ? "secondary" : "ghost"} onClick={() => setFilter("all")}>All incidents</Button>
      </div>
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_180px]">
        <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search incidents or monitors…" aria-label="Search incidents" />
        <Select value={severity} onValueChange={(value) => setSeverity(value as typeof severity)}><SelectTrigger aria-label="Filter by severity"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All severities</SelectItem><SelectItem value="critical">Critical</SelectItem><SelectItem value="warning">Warning</SelectItem><SelectItem value="info">Info</SelectItem></SelectContent></Select>
      </div>
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      {loading ? <p className="text-sm text-muted-foreground">Loading incident register…</p>
        : incidents.length === 0 ? <div className="rounded-lg border border-dashed border-border p-6 text-center">
          <ShieldCheck className="mx-auto mb-2 text-muted-foreground" size={22} />
          <p className="text-sm font-medium">No {filter === "active" ? "active " : ""}incidents</p>
          <p className="mt-1 text-xs text-muted-foreground">Monitor failures will create incidents automatically. Recovery resolves the active incident.</p>
        </div>
        : <div className="space-y-3">{incidents.map((incident) => <article key={incident.id} className="rounded-lg border border-border/70 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={incident.severity === "critical" ? "destructive" : incident.severity === "warning" ? "secondary" : "outline"}>{incident.severity}</Badge>
              <Badge variant={incident.status === "resolved" ? "success" : incident.status === "acknowledged" ? "secondary" : "outline"}>{incident.status}</Badge>
            </div>
            <span className="text-xs text-muted-foreground">{relativeTime(incident.lastSeenAt)}</span>
          </div>
          <h3 className="mt-2 text-sm font-semibold">{incident.title}</h3>
          <p className="mt-1 text-xs text-muted-foreground">{incident.description}</p>
          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span>{incident.automationName}</span><span>{incident.occurrenceCount} observations</span>
            {incident.assignedTo && <span>Assigned to {payload?.members.find((member) => member.id === incident.assignedTo)?.name ?? "workspace member"}</span>}
            {incident.acknowledgementDueAt && incident.status === "open" && <span>Acknowledge by {new Date(incident.acknowledgementDueAt).toLocaleString()}</span>}
            {incident.escalatedAt && <span className="text-destructive">Escalated {relativeTime(incident.escalatedAt)}</span>}
            <span>First seen {new Date(incident.firstSeenAt).toLocaleString()}</span>
          </div>
          <details className="mt-3 border-t border-border/60 pt-2">
            <summary className="cursor-pointer text-xs font-medium text-muted-foreground">Incident timeline ({incident.events.length})</summary>
            <div className="mt-2 space-y-2">{incident.events.map((event) => <div key={event.id} className="flex items-start gap-2 text-xs">
              <Clock3 size={12} className="mt-0.5 shrink-0 text-muted-foreground" />
              <div><span className="font-medium">{event.summary}</span><span className="ml-2 text-muted-foreground">{new Date(event.createdAt).toLocaleString()}</span></div>
            </div>)}</div>
            {incident.resolutionReason && <p className="mt-2 text-xs text-muted-foreground">Resolution: {incident.resolutionReason}</p>}
          </details>
          {incident.status !== "resolved" && <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
            {canManage && <Select value={incident.assignedTo ?? "unassigned"} onValueChange={(value) => void operate(incident, "assign", value === "unassigned" ? null : value)}><SelectTrigger className="w-[190px] h-8 text-xs"><SelectValue placeholder="Assign owner" /></SelectTrigger><SelectContent><SelectItem value="unassigned">Unassigned</SelectItem>{(payload?.members ?? []).map((member) => <SelectItem key={member.id} value={member.id}>{member.name} · {member.role}</SelectItem>)}</SelectContent></Select>}

            {incident.status === "open" && <Button size="sm" variant="outline" disabled={busyId === incident.id} onClick={() => void operate(incident, "acknowledge")}><CircleAlert size={13} /> Acknowledge</Button>}
            {canResolve && <Button size="sm" disabled={busyId === incident.id} onClick={() => void operate(incident, "resolve")}><CheckCircle2 size={13} /> Resolve</Button>}
          </div>}
        </article>)}</div>}
    </CardContent>
    </Card>
  </div>;
}
