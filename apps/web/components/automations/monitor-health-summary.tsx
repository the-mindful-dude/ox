"use client";

import { useEffect, useState } from "react";

type MonitorMetrics = {
  totalChecks: number;
  healthyChecks: number;
  alertChecks: number;
  failedProbes: number;
  availabilityPercent: number | null;
  averageLatencyMs: number | null;
  p95LatencyMs: number | null;
  lastCheckedAt: string | null;
  windowDays: number;
};

function Metric({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return <div className="rounded-lg border border-border/70 bg-muted/20 px-3 py-3">
    <div className="text-xs text-muted-foreground">{label}</div>
    <div className="mt-1 text-xl font-semibold tabular-nums">{value}</div>
    {detail && <div className="mt-1 text-xs text-muted-foreground">{detail}</div>}
  </div>;
}

export function MonitorHealthSummary({ automationId }: { automationId: string }) {
  const [metrics, setMetrics] = useState<MonitorMetrics | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void fetch("/api/automations/" + automationId + "/monitor-history?days=30&limit=1", { cache: "no-store" })
      .then(async (response) => {
        const payload = await response.json() as { metrics?: MonitorMetrics; error?: string };
        if (!response.ok || !payload.metrics) throw new Error(payload.error || "Unable to load monitor health.");
        if (active) setMetrics(payload.metrics);
      })
      .catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : "Unable to load monitor health."); });
    return () => { active = false; };
  }, [automationId]);

  if (error) return <p className="text-xs text-destructive">{error}</p>;
  if (!metrics) return <p className="text-xs text-muted-foreground">Calculating 30-day monitor health…</p>;
  if (!metrics.totalChecks) return <p className="text-xs text-muted-foreground">Health metrics will appear after the first monitor check.</p>;
  return <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
    <Metric label="Availability" value={metrics.availabilityPercent === null ? "—" : metrics.availabilityPercent.toFixed(2) + "%"} detail="Healthy checks / total" />
    <Metric label="Checks" value={String(metrics.totalChecks)} detail={metrics.healthyChecks + " healthy"} />
    <Metric label="Alert checks" value={String(metrics.alertChecks)} detail={metrics.failedProbes + " probe failures"} />
    <Metric label="Avg latency" value={metrics.averageLatencyMs === null ? "—" : metrics.averageLatencyMs + " ms"} />
    <Metric label="P95 latency" value={metrics.p95LatencyMs === null ? "—" : metrics.p95LatencyMs + " ms"} detail="95th percentile" />
    <Metric label="Last check" value={metrics.lastCheckedAt ? new Date(metrics.lastCheckedAt).toLocaleDateString() : "—"} detail={metrics.lastCheckedAt ? new Date(metrics.lastCheckedAt).toLocaleTimeString() : "No check yet"} />
  </div>;
}
