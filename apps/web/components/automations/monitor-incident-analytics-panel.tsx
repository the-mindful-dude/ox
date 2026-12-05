"use client";

import { useEffect, useState } from "react";
import { Activity, BarChart3, Clock3, ShieldCheck, TrendingUp } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

type MonitorOption = { id: string; name: string };
type SloEvent = { id: number; sloId: string; sloName: string; eventType: string; summary: string; createdAt: string; metadata: Record<string, unknown> };
type Slo = {
  id: string; automationId: string; automationName: string; name: string;
  sliType: "availability" | "latency"; objectiveBasisPoints: number; rollingWindowDays: number;
  latencyThresholdMs: number | null; warningBudgetPercent: number; criticalBudgetPercent: number;
  fastBurnRateThresholdMilli: number; slowBurnRateThresholdMilli: number;
  fastBurnMinimumSamples: number; slowBurnMinimumSamples: number;
  excludeMaintenance: boolean; enabled: boolean; currentState: "no_data" | "healthy" | "warning" | "critical" | "exhausted" | null;
  fastBurnActive: boolean | null; slowBurnActive: boolean | null; totalChecks: number | null;
  actualSliBasisPoints: number | null; budgetConsumedBasisPoints: number | null;
  budgetRemainingBasisPoints: number | null; fastBurnRateMilli: number | null; slowBurnRateMilli: number | null;
  lastEvaluatedAt: string | null;
};
type Analytics = {
  days: number; generatedAt: string;
  metrics: {
    total: number; open: number; acknowledged: number; resolved: number; critical: number;
    observations: number; correlated: number; correlationGroups: number; overdueAcknowledgements: number;
    meanTimeToAcknowledgeMinutes: number | null; meanTimeToResolveMinutes: number | null;
    acknowledgementSlaPercent: number | null;
  };
  trend: Array<{ day: string; count: number }>;
  severity: Array<{ severity: string; count: number }>;
  correlationGroups: Array<{ id: string; incidents: number; active: number; services: number; severity: string; firstSeenAt: string; lastSeenAt: string; title: string; basis: string }>;
  services: Array<{ automationId: string; name: string; total: number; active: number; resolved: number; meanTimeToResolveMinutes: number | null; acknowledgementSlaPercent: number | null; checks: number; healthyChecks: number; uptimePercent: number | null; conditionHealthPercent: number | null; serverErrorPercent: number | null; meanLatencyMs: number | null; p50LatencyMs: number | null; p95LatencyMs: number | null }>;
};

function duration(value: number | null) {
  if (value === null || !Number.isFinite(value)) return "—";
  if (value < 60) return Math.round(value) + "m";
  if (value < 1440) return (value / 60).toFixed(1) + "h";
  return (value / 1440).toFixed(1) + "d";
}
function Metric({ label, value, detail }: { label: string; value: string | number; detail?: string }) {
  return <div className="rounded-lg border border-border/70 p-3"><div className="text-xs text-muted-foreground">{label}</div><div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>{detail && <div className="mt-1 text-[11px] text-muted-foreground">{detail}</div>}</div>;
}

export function MonitorIncidentAnalyticsPanel({ canManage }: { canManage: boolean }) {
  const [days, setDays] = useState("30");
  const [data, setData] = useState<Analytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [slos, setSlos] = useState<Slo[]>([]);
  const [sloEvents, setSloEvents] = useState<SloEvent[]>([]);
  const [monitors, setMonitors] = useState<MonitorOption[]>([]);
  const [editingSloId, setEditingSloId] = useState<string | null>(null);
  const [sloLoading, setSloLoading] = useState(true);
  const [sloBusy, setSloBusy] = useState(false);
  const [sloError, setSloError] = useState("");
  const [sloName, setSloName] = useState("");
  const [sloAutomationId, setSloAutomationId] = useState("");
  const [sloType, setSloType] = useState<"availability" | "latency">("availability");
  const [sloObjective, setSloObjective] = useState("99.9");
  const [sloWindow, setSloWindow] = useState("30");
  const [sloLatency, setSloLatency] = useState(500);
  const [sloWarning, setSloWarning] = useState(50);
  const [sloCritical, setSloCritical] = useState(80);
  const [sloFastBurn, setSloFastBurn] = useState(14);
  const [sloSlowBurn, setSloSlowBurn] = useState(6);
  const [sloFastSamples, setSloFastSamples] = useState(5);
  const [sloSlowSamples, setSloSlowSamples] = useState(20);
  const [sloExcludeMaintenance, setSloExcludeMaintenance] = useState(false);
  async function refresh(range = days) {
    setLoading(true); setError("");
    try {
      const response = await fetch("/api/incidents/analytics?days=" + range, { cache: "no-store" });
      const payload = await response.json() as Analytics & { error?: string };
      if (!response.ok) throw new Error(payload.error || "Unable to load incident analytics.");
      setData(payload);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to load incident analytics."); }
    finally { setLoading(false); }
  }
  useEffect(() => { void refresh(days); }, [days]);
  async function refreshSlos() {
    setSloLoading(true); setSloError("");
    try {
      const response = await fetch("/api/incidents/slos", { cache: "no-store" });
      const payload = await response.json() as { slos?: Slo[]; monitors?: MonitorOption[]; events?: SloEvent[]; error?: string };
      if (!response.ok) throw new Error(payload.error || "Unable to load SLO definitions.");
      setSlos(payload.slos ?? []); setMonitors(payload.monitors ?? []); setSloEvents(payload.events ?? []);
      if (!sloAutomationId && payload.monitors?.[0]) setSloAutomationId(payload.monitors[0].id);
    } catch (cause) { setSloError(cause instanceof Error ? cause.message : "Unable to load SLO definitions."); }
    finally { setSloLoading(false); }
  }
  useEffect(() => { void refreshSlos(); }, []);

  async function createSlo() {
    const target = Number(sloObjective);
    const objectiveBasisPoints = Math.round(target * 100);
    if (!Number.isFinite(target) || target < 90 || target > 99.99) {
      setSloError("Choose an objective between 90% and 99.99%."); return;
    }
    setSloBusy(true); setSloError("");
    try {
      const response = await fetch("/api/incidents/slos", {
        method: editingSloId ? "PATCH" : "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(editingSloId ? { id: editingSloId } : {}),
          name: sloName, automationId: sloAutomationId, sliType: sloType,
          objectiveBasisPoints, rollingWindowDays: Number(sloWindow),
          latencyThresholdMs: sloType === "latency" ? sloLatency : null,
          warningBudgetPercent: sloWarning, criticalBudgetPercent: sloCritical,
          fastBurnRateThresholdMilli: Math.round(sloFastBurn * 1000),
          slowBurnRateThresholdMilli: Math.round(sloSlowBurn * 1000),
          fastBurnMinimumSamples: sloFastSamples, slowBurnMinimumSamples: sloSlowSamples,
          excludeMaintenance: sloExcludeMaintenance,
        }),
      });
      const payload = await response.json() as { error?: string };
      if (!response.ok) throw new Error(payload.error || "Unable to create SLO.");
      setSloName(""); setEditingSloId(null); await refreshSlos();
    } catch (cause) { setSloError(cause instanceof Error ? cause.message : "Unable to create SLO."); }
    finally { setSloBusy(false); }
  }

  function editSlo(slo: Slo) {
    setEditingSloId(slo.id); setSloName(slo.name); setSloAutomationId(slo.automationId);
    setSloType(slo.sliType); setSloObjective((slo.objectiveBasisPoints / 100).toString());
    setSloWindow(String(slo.rollingWindowDays)); setSloLatency(slo.latencyThresholdMs ?? 500);
    setSloWarning(slo.warningBudgetPercent); setSloCritical(slo.criticalBudgetPercent);
    setSloFastBurn(slo.fastBurnRateThresholdMilli / 1000); setSloSlowBurn(slo.slowBurnRateThresholdMilli / 1000);
    setSloFastSamples(slo.fastBurnMinimumSamples); setSloSlowSamples(slo.slowBurnMinimumSamples);
    setSloExcludeMaintenance(slo.excludeMaintenance);
    setSloError("");
  }

  function cancelSloEdit() {
    setEditingSloId(null); setSloName(""); setSloError("");
  }

  async function toggleSlo(slo: Slo) {
    setSloError("");
    try {
      const response = await fetch("/api/incidents/slos", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: slo.id, enabled: !slo.enabled }),
      });
      const payload = await response.json() as { error?: string };
      if (!response.ok) throw new Error(payload.error || "Unable to update SLO.");
      await refreshSlos();
    } catch (cause) { setSloError(cause instanceof Error ? cause.message : "Unable to update SLO."); }
  }

  function budgetStateLabel(state: Slo["currentState"]) {
    return state ? state.replace("_", " ") : "awaiting evaluation";
  }
  function burnRateLabel(value: number | null) {
    return value === null ? "—" : (value / 1000).toFixed(1) + "x";
  }
  const maxTrend = Math.max(1, ...(data?.trend.map((point) => point.count) ?? [1]));
  const maxSeverity = Math.max(1, ...(data?.severity.map((item) => item.count) ?? [1]));
  return <><Card>
    <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
      <div><CardTitle className="flex items-center gap-2"><BarChart3 size={16} /> Operational analytics</CardTitle>
        <CardDescription>Incident volume, response performance and monitor-level service signals.</CardDescription></div>
      <div className="flex items-center gap-2"><Select value={days} onValueChange={setDays}><SelectTrigger className="w-[110px]"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="7">7 days</SelectItem><SelectItem value="30">30 days</SelectItem><SelectItem value="90">90 days</SelectItem></SelectContent></Select><Button size="sm" variant="outline" onClick={() => void refresh()} disabled={loading}>Refresh</Button></div>
    </CardHeader>
    <CardContent className="space-y-4">
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      {loading && !data ? <p className="text-sm text-muted-foreground">Loading operational metrics…</p> : data && <>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Metric label="Incidents" value={data.metrics.total} detail={data.metrics.observations + " monitor observations"} />
          <Metric label="Mean time to acknowledge" value={duration(data.metrics.meanTimeToAcknowledgeMinutes)} detail={data.metrics.acknowledged + " currently acknowledged"} />
          <Metric label="Mean time to resolve" value={duration(data.metrics.meanTimeToResolveMinutes)} detail={data.metrics.resolved + " resolved"} />
          <Metric label="Acknowledgement SLA" value={data.metrics.acknowledgementSlaPercent === null ? "—" : data.metrics.acknowledgementSlaPercent + "%"} detail={data.metrics.overdueAcknowledgements + " currently overdue"} />
        </div>
        <div className="grid gap-3 lg:grid-cols-[minmax(0,1.5fr)_minmax(220px,1fr)]">
          <section className="rounded-lg border border-border/70 p-3">
            <div className="mb-3 flex items-center gap-2 text-sm font-medium"><TrendingUp size={14} /> Incident trend</div>
            {data.trend.length === 0 ? <p className="text-xs text-muted-foreground">No incidents in this period.</p> : <div className="flex h-36 items-end gap-1 overflow-x-auto">{data.trend.map((point) => <div key={point.day} className="flex h-full min-w-[10px] flex-1 flex-col items-center justify-end gap-1" title={point.day + ": " + point.count}>
              <span className="text-[9px] tabular-nums text-muted-foreground">{point.count || ""}</span><div className="w-full rounded-t-sm bg-primary/75" style={{ height: Math.max(point.count ? 5 : 1, point.count / maxTrend * 100) + "%" }} /><span className="text-[9px] text-muted-foreground">{point.day.slice(8)}</span>
            </div>)}</div>}
          </section>
          <section className="rounded-lg border border-border/70 p-3">
            <div className="mb-3 flex items-center gap-2 text-sm font-medium"><ShieldCheck size={14} /> Severity distribution</div>
            <div className="space-y-3">{["critical","warning","info"].map((severity) => {
              const count = data.severity.find((item) => item.severity === severity)?.count ?? 0;
              return <div key={severity}><div className="mb-1 flex justify-between text-xs"><span className="capitalize">{severity}</span><span className="tabular-nums">{count}</span></div><div className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{ width: count / maxSeverity * 100 + "%" }} /></div></div>;
            })}</div>
            <div className="mt-4 grid grid-cols-2 gap-2 text-xs"><div className="rounded-md bg-muted/50 p-2"><div className="text-muted-foreground">Open now</div><div className="text-lg font-semibold">{data.metrics.open}</div></div><div className="rounded-md bg-muted/50 p-2"><div className="text-muted-foreground">Correlated</div><div className="text-lg font-semibold">{data.metrics.correlated}</div></div></div>
          </section>
        </div>
        <section className="rounded-lg border border-border/70 p-3">
          <div className="mb-3 flex items-center gap-2 text-sm font-medium"><Activity size={14} /> Related incident groups</div>
          {data.correlationGroups.length === 0 ? <p className="text-xs text-muted-foreground">No correlated incidents in this period.</p> : <div className="space-y-2">{data.correlationGroups.map((group) => <div key={group.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-muted/40 px-3 py-2">
            <div className="min-w-0"><div className="truncate text-sm font-medium">{group.title}</div><div className="text-xs text-muted-foreground">{group.basis} · {group.services} monitors · {group.incidents} incidents · {new Date(group.firstSeenAt).toLocaleDateString()} – {new Date(group.lastSeenAt).toLocaleDateString()}</div></div>
            <div className="flex items-center gap-2"><Badge variant={group.severity === "critical" ? "destructive" : "secondary"}>{group.severity}</Badge><span className="text-xs tabular-nums">{group.active} active</span></div>
          </div>)}</div>}
        </section>
        <section className="rounded-lg border border-border/70 p-3">
          <div className="mb-3 flex items-center gap-2 text-sm font-medium"><Clock3 size={14} /> Monitor service performance</div>
          {data.services.length === 0 ? <p className="text-xs text-muted-foreground">No monitor incidents in this period.</p> : <div className="overflow-x-auto"><table className="w-full min-w-[600px] text-left text-xs"><thead className="text-muted-foreground"><tr><th className="pb-2 font-medium">Monitor</th><th className="pb-2 font-medium">Incidents</th><th className="pb-2 font-medium">Active</th><th className="pb-2 font-medium">Availability</th><th className="pb-2 font-medium">Condition health</th><th className="pb-2 font-medium">5xx rate</th><th className="pb-2 font-medium">P50 / P95</th><th className="pb-2 font-medium">MTTR</th><th className="pb-2 font-medium">Ack SLA</th></tr></thead><tbody>{data.services.map((service) => <tr key={service.automationId} className="border-t border-border/60"><td className="py-2 pr-3 font-medium">{service.name}</td><td className="py-2 tabular-nums">{service.total}</td><td className="py-2 tabular-nums">{service.active}</td><td className="py-2 tabular-nums">{service.uptimePercent === null ? "—" : service.uptimePercent + "%"}</td><td className="py-2 tabular-nums">{service.conditionHealthPercent === null ? "—" : service.conditionHealthPercent + "%"}</td><td className="py-2 tabular-nums">{service.serverErrorPercent === null ? "—" : service.serverErrorPercent + "%"}</td><td className="py-2 tabular-nums">{service.p50LatencyMs === null || service.p95LatencyMs === null ? "—" : Math.round(service.p50LatencyMs) + " / " + Math.round(service.p95LatencyMs) + "ms"}</td><td className="py-2 tabular-nums">{duration(service.meanTimeToResolveMinutes)}</td><td className="py-2 tabular-nums">{service.acknowledgementSlaPercent === null ? "—" : service.acknowledgementSlaPercent + "%"}</td></tr>)}</tbody></table></div>}
        </section>
        <p className="text-[10px] text-muted-foreground">Window: {data.days} days · Availability is HTTP 2xx–3xx responses / recorded checks; condition health reflects configured monitor conditions; latency percentiles use recorded checks. SLA counts acknowledged incidents and unacknowledged incidents whose deadline has passed. Updated {new Date(data.generatedAt).toLocaleString()}.</p>
      </>}
    </CardContent>
  </Card>
  <Card>
    <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
      <div><CardTitle>Service-level objectives</CardTitle>
        <CardDescription>Rolling event-based SLI, remaining error budget and fast/slow burn alerts for HTTP endpoint monitors.</CardDescription></div>
      <Button size="sm" variant="outline" onClick={() => void refreshSlos()} disabled={sloLoading}>Refresh</Button>
    </CardHeader>
    <CardContent className="space-y-4">
      {sloError && <p className="text-sm text-destructive" role="alert">{sloError}</p>}
      {canManage && <div className="space-y-3 rounded-lg border border-border/70 p-3">
        <div className="text-xs font-semibold">{editingSloId ? "Edit service-level objective" : "Create service-level objective"}</div>
        <div className="grid gap-2 sm:grid-cols-2">
          <Input value={sloName} onChange={(event) => setSloName(event.target.value)} placeholder="SLO name (e.g. Checkout availability)" aria-label="SLO name" />
          <Select value={sloAutomationId} onValueChange={setSloAutomationId}><SelectTrigger><SelectValue placeholder="Choose HTTP monitor" /></SelectTrigger><SelectContent>{monitors.map((monitor) => <SelectItem key={monitor.id} value={monitor.id}>{monitor.name}</SelectItem>)}</SelectContent></Select>
          <Select value={sloType} onValueChange={(value) => setSloType(value as "availability" | "latency")}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="availability">Availability SLI</SelectItem><SelectItem value="latency">Latency SLI</SelectItem></SelectContent></Select>
          <label className="space-y-1 text-xs text-muted-foreground">Target objective (%)<Input type="number" min={90} max={99.99} step="0.01" value={sloObjective} onChange={(event) => setSloObjective(event.target.value)} /></label>
          <Select value={sloWindow} onValueChange={setSloWindow}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="7">7-day window</SelectItem><SelectItem value="30">30-day window</SelectItem><SelectItem value="90">90-day window</SelectItem></SelectContent></Select>
          {sloType === "latency" && <label className="space-y-1 text-xs text-muted-foreground">Maximum good-check latency (ms)<Input type="number" min={50} max={30000} value={sloLatency} onChange={(event) => setSloLatency(Number(event.target.value))} /></label>}
          <label className="space-y-1 text-xs text-muted-foreground">Warn when budget consumed (%)<Input type="number" min={1} max={99} value={sloWarning} onChange={(event) => setSloWarning(Number(event.target.value))} /></label>
          <label className="space-y-1 text-xs text-muted-foreground">Critical when consumed (%)<Input type="number" min={2} max={99} value={sloCritical} onChange={(event) => setSloCritical(Number(event.target.value))} /></label>
          <label className="space-y-1 text-xs text-muted-foreground">Fast burn threshold (x)<Input type="number" min={1} max={100} step="0.5" value={sloFastBurn} onChange={(event) => setSloFastBurn(Number(event.target.value))} /></label>
          <label className="space-y-1 text-xs text-muted-foreground">Slow burn threshold (x)<Input type="number" min={1} max={100} step="0.5" value={sloSlowBurn} onChange={(event) => setSloSlowBurn(Number(event.target.value))} /></label>
          <label className="space-y-1 text-xs text-muted-foreground">Fast burn minimum samples<Input type="number" min={1} max={10000} value={sloFastSamples} onChange={(event) => setSloFastSamples(Number(event.target.value))} /></label>
          <label className="space-y-1 text-xs text-muted-foreground">Slow burn minimum samples<Input type="number" min={1} max={100000} value={sloSlowSamples} onChange={(event) => setSloSlowSamples(Number(event.target.value))} /></label>
        </div>
        <Button type="button" size="sm" variant={sloExcludeMaintenance ? "secondary" : "outline"} onClick={() => setSloExcludeMaintenance((value) => !value)}>{sloExcludeMaintenance ? "Exclude scheduled maintenance from SLI" : "Include scheduled maintenance in SLI"}</Button>
        <div className="flex justify-end gap-2">{editingSloId && <Button size="sm" variant="outline" onClick={cancelSloEdit}>Cancel</Button>}<Button size="sm" onClick={() => void createSlo()} disabled={sloBusy || sloName.trim().length < 2 || !sloAutomationId || (sloType === "latency" && (sloLatency < 50 || sloLatency > 30000)) || sloWarning < 1 || sloWarning >= sloCritical || sloCritical > 99 || sloFastBurn < 1 || sloFastBurn > 100 || sloSlowBurn < 1 || sloSlowBurn > 100 || sloFastSamples < 1 || sloSlowSamples < sloFastSamples}>{sloBusy ? "Saving…" : editingSloId ? "Save SLO" : "Create SLO"}</Button></div>
        <p className="text-[11px] text-muted-foreground">SLOs use recorded HTTP monitor checks, not incident durations. Availability counts successful expected-condition probes; latency also requires the configured latency threshold. At least five eligible samples are required before a budget state is classified. Fast burn is evaluated over 1 hour and slow burn over 6 hours, using the configured burn-rate thresholds and minimum-sample guards.</p>
      </div>}
      {sloLoading ? <p className="text-sm text-muted-foreground">Loading SLOs…</p> : slos.length === 0 ? <p className="text-xs text-muted-foreground">No SLOs configured yet.</p> : <div className="space-y-3">{slos.map((slo) => {
        const consumed = slo.budgetConsumedBasisPoints === null ? null : slo.budgetConsumedBasisPoints / 100;
        const remaining = slo.budgetRemainingBasisPoints === null ? null : slo.budgetRemainingBasisPoints / 100;
        const actual = slo.actualSliBasisPoints === null ? null : slo.actualSliBasisPoints / 100;
        return <div key={slo.id} className="rounded-lg border border-border/70 p-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><span className="text-sm font-semibold">{slo.name}</span><span className="rounded-full border px-2 py-0.5 text-[10px] capitalize">{budgetStateLabel(slo.currentState)}</span>{slo.fastBurnActive && <span className="text-[10px] text-destructive">Fast burn</span>}{slo.slowBurnActive && <span className="text-[10px] text-destructive">Slow burn</span>}</div>
              <p className="mt-1 text-xs text-muted-foreground">{slo.automationName} · {slo.sliType} · target {(slo.objectiveBasisPoints/100).toFixed(2)}% · rolling {slo.rollingWindowDays} days{slo.sliType === "latency" ? " · " + slo.latencyThresholdMs + " ms threshold" : ""}</p>
            </div>
            {canManage && <div className="flex gap-1"><Button size="sm" variant="outline" onClick={() => editSlo(slo)}>Edit</Button><Button size="sm" variant="outline" onClick={() => void toggleSlo(slo)}>{slo.enabled ? "Pause" : "Enable"}</Button></div>}
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Metric label="Observed SLI" value={actual === null ? "No data" : actual.toFixed(3) + "%"} detail={(slo.totalChecks ?? 0) + " samples"} />
            <Metric label="Budget consumed" value={consumed === null ? "—" : consumed.toFixed(1) + "%"} />
            <Metric label="Budget remaining" value={remaining === null ? "—" : remaining.toFixed(1) + "%"} />
            <Metric label="Burn rate (fast / slow)" value={burnRateLabel(slo.fastBurnRateMilli) + " / " + burnRateLabel(slo.slowBurnRateMilli)} />
          </div>
          {consumed !== null && <div className="mt-3 h-2 overflow-hidden rounded-full bg-muted"><div className={"h-full rounded-full " + (consumed >= 100 ? "bg-destructive" : consumed >= slo.criticalBudgetPercent ? "bg-destructive/80" : "bg-primary")} style={{ width: Math.min(100, consumed) + "%" }} /></div>}
          <p className="mt-2 text-[10px] text-muted-foreground">{slo.excludeMaintenance ? "Scheduled maintenance excluded" : "Scheduled maintenance included"} · {slo.lastEvaluatedAt ? "Evaluated " + new Date(slo.lastEvaluatedAt).toLocaleString() : "Waiting for first worker evaluation"}</p>
        </div>;
      })}</div>}
      <div className="border-t border-border/60 pt-3">
        <div className="mb-2 text-sm font-medium">Recent SLO events</div>
        {sloEvents.length === 0 ? <p className="text-xs text-muted-foreground">No budget or burn-rate transitions recorded.</p> : <div className="space-y-2">{sloEvents.slice(0,10).map((event) => <div key={event.id} className="flex flex-wrap items-start justify-between gap-2 text-xs"><div><div className="font-medium">{event.sloName} · {event.summary}</div><div className="mt-0.5 text-muted-foreground">{event.eventType.replace("monitor.slo.", "").replaceAll("_", " ")}</div></div><time className="text-muted-foreground">{new Date(event.createdAt).toLocaleString()}</time></div>)}</div>}
      </div>
    </CardContent>
  </Card></>;
}
