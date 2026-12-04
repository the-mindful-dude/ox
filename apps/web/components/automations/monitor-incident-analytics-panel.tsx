"use client";

import { useEffect, useState } from "react";
import { BarChart3, Clock3, ShieldCheck, TrendingUp } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

type Analytics = {
  days: number; generatedAt: string;
  metrics: {
    total: number; open: number; acknowledged: number; resolved: number; critical: number;
    observations: number; correlated: number; overdueAcknowledgements: number;
    meanTimeToAcknowledgeMinutes: number | null; meanTimeToResolveMinutes: number | null;
    acknowledgementSlaPercent: number | null;
  };
  trend: Array<{ day: string; count: number }>;
  severity: Array<{ severity: string; count: number }>;
  services: Array<{ automationId: string; name: string; total: number; active: number; resolved: number; meanTimeToResolveMinutes: number | null; acknowledgementSlaPercent: number | null; checks: number; healthyChecks: number; uptimePercent: number | null; meanLatencyMs: number | null; p95LatencyMs: number | null }>;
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

export function MonitorIncidentAnalyticsPanel() {
  const [days, setDays] = useState("30");
  const [data, setData] = useState<Analytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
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
  const maxTrend = Math.max(1, ...(data?.trend.map((point) => point.count) ?? [1]));
  const maxSeverity = Math.max(1, ...(data?.severity.map((item) => item.count) ?? [1]));
  return <Card>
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
          <div className="mb-3 flex items-center gap-2 text-sm font-medium"><Clock3 size={14} /> Monitor service performance</div>
          {data.services.length === 0 ? <p className="text-xs text-muted-foreground">No monitor incidents in this period.</p> : <div className="overflow-x-auto"><table className="w-full min-w-[600px] text-left text-xs"><thead className="text-muted-foreground"><tr><th className="pb-2 font-medium">Monitor</th><th className="pb-2 font-medium">Incidents</th><th className="pb-2 font-medium">Active</th><th className="pb-2 font-medium">Uptime</th><th className="pb-2 font-medium">P95 latency</th><th className="pb-2 font-medium">MTTR</th><th className="pb-2 font-medium">Ack SLA</th></tr></thead><tbody>{data.services.map((service) => <tr key={service.automationId} className="border-t border-border/60"><td className="py-2 pr-3 font-medium">{service.name}</td><td className="py-2 tabular-nums">{service.total}</td><td className="py-2 tabular-nums">{service.active}</td><td className="py-2 tabular-nums">{service.uptimePercent === null ? "—" : service.uptimePercent + "%"}</td><td className="py-2 tabular-nums">{service.p95LatencyMs === null ? "—" : Math.round(service.p95LatencyMs) + "ms"}</td><td className="py-2 tabular-nums">{duration(service.meanTimeToResolveMinutes)}</td><td className="py-2 tabular-nums">{service.acknowledgementSlaPercent === null ? "—" : service.acknowledgementSlaPercent + "%"}</td></tr>)}</tbody></table></div>}
        </section>
        <p className="text-[10px] text-muted-foreground">Window: {data.days} days · Uptime is healthy probes divided by recorded probes; response-time percentiles use recorded monitor checks. SLA counts acknowledged incidents and unacknowledged incidents whose deadline has passed. Updated {new Date(data.generatedAt).toLocaleString()}.</p>
      </>}
    </CardContent>
  </Card>;
}
