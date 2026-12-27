"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronUp, Clock3, History, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

type LineageEvent = {
  key: string;
  at: string;
  source: string;
  authority: string;
  eventType: string;
  title: string;
  detail: string | null;
  actor: string | null;
  sourceId: number;
};
type LineageResponse = {
  dispatch: { id: number; status: string; automationName: string; attemptCount: number; maxAttempts: number; lastErrorCode: string | null };
  coverage: {
    attemptsSampled: number;
    attemptsTruncated: boolean;
    agentRunsIncluded: number;
    conflicts: Array<{
      attemptId: number;
      agentRunId: number | null;
      attemptWorkflowRunId: string | null;
      agentWorkflowRunId: string | null;
      state: string;
    }>;
  };
  events: LineageEvent[];
  hasMore: boolean;
  nextCursor: string | null;
  evidenceLegend: Array<{ authority: string; meaning: string }>;
};

const authorityLabels: Record<string, string> = {
  append_only_activity_audit: "Activity audit",
  durable_agent_event: "Agent event",
  persisted_provider_observation: "Provider observation",
  immutable_workflow_link_timestamp: "Immutable link timestamp",
  mutable_agent_lifecycle_context: "Lifecycle context",
  dispatch_attempt_ledger: "Attempt ledger",
  dispatch_creation_record: "Dispatch record",
};

export function DispatchLineagePanel({ dispatchId }: { dispatchId: number }) {
  const [data, setData] = useState<LineageResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async (cursor?: string) => {
    if (cursor) setLoadingMore(true);
    else setLoading(true);
    setError("");
    try {
      const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
      const response = await fetch(`/api/automations/dispatches/${dispatchId}/lineage${query}`, { cache: "no-store" });
      const payload = await response.json() as LineageResponse & { error?: string };
      if (!response.ok) throw new Error(payload.error || "Unable to load dispatch lineage.");
      setData((current) => cursor && current
        ? { ...payload, events: [...current.events, ...payload.events] }
        : payload);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load dispatch lineage.");
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, [dispatchId]);

  useEffect(() => { void load(); }, [load]);

  if (loading) return <div className="rounded-lg border p-4 text-sm text-muted-foreground"><Loader2 className="mr-2 inline h-4 w-4 animate-spin" />Building evidence timeline…</div>;
  if (error && !data) return <div className="rounded-lg border p-4 text-sm text-destructive" role="alert">{error}<Button size="sm" variant="ghost" onClick={() => void load()}>Retry</Button></div>;
  if (!data) return null;

  return <section className="col-span-full space-y-3 rounded-xl border bg-muted/20 p-4" aria-label={`Dispatch ${dispatchId} lineage investigation`}>
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="space-y-1">
        <div className="flex items-center gap-2"><History className="h-4 w-4 text-muted-foreground" /><strong className="text-sm">Dispatch lineage</strong><Badge variant="outline">{data.events.length} events loaded</Badge></div>
        <p className="text-xs text-muted-foreground">Correlated database records, agent lifecycle events, provider observations and actor-attributed audit entries. This view does not trigger a provider lookup or change execution state.</p>
      </div>
      <Button size="sm" variant="ghost" onClick={() => void load()}><Clock3 className="mr-1 h-3.5 w-3.5" /> Refresh evidence</Button>
    </div>

    {data.coverage.conflicts.length > 0 && <div className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
      <div className="flex items-center gap-2 text-sm font-medium"><AlertTriangle className="h-4 w-4 text-amber-500" /> Conflicting lineage evidence</div>
      {data.coverage.conflicts.map((conflict) => <div key={conflict.attemptId} className="space-y-1 text-xs">
        <strong>Attempt #{conflict.attemptId} · {conflict.state.replaceAll("_", " ")}</strong>
        <p className="break-all text-muted-foreground">Attempt Workflow ID: {conflict.attemptWorkflowRunId ?? "none"} · Agent-run Workflow ID: {conflict.agentWorkflowRunId ?? "none"} · Agent run: {conflict.agentRunId ?? "not linked"}</p>
      </div>)}
      <p className="text-xs text-muted-foreground">Conflicting identifiers are shown side by side. The investigation view never chooses one as authoritative.</p>
    </div>}

    <div className="space-y-0">
      {data.events.map((event, index) => <div key={event.key} className="grid grid-cols-[12px_minmax(0,1fr)] gap-3">
        <div className="flex flex-col items-center"><span className="mt-1.5 h-2.5 w-2.5 rounded-full border-2 border-current text-muted-foreground" />{index < data.events.length - 1 && <span className="my-1 min-h-8 w-px flex-1 bg-border" />}</div>
        <div className="min-w-0 pb-4">
          <div className="flex flex-wrap items-center gap-2">
            <strong className="text-sm">{event.title}</strong>
            <Badge variant="outline" className="text-[10px]">{authorityLabels[event.authority] ?? event.authority}</Badge>
            <time className="text-xs text-muted-foreground">{new Date(event.at).toLocaleString()}</time>
          </div>
          {event.detail && <p className="mt-1 break-words text-xs text-muted-foreground">{event.detail}</p>}
          {event.actor && <p className="mt-1 text-xs text-muted-foreground">Actor: {event.actor}</p>}
          <p className="mt-1 text-[10px] uppercase tracking-wide text-muted-foreground/70">{event.source.replaceAll("_", " ")} · {event.eventType}</p>
        </div>
      </div>)}
      {data.events.length === 0 && <p className="py-4 text-sm text-muted-foreground">No persisted lineage evidence is available for this dispatch.</p>}
    </div>

    {data.coverage.attemptsTruncated && <p className="text-xs text-amber-600">Attempt linkage scan is capped at 500 records. Older attempt-to-agent associations may not be represented in the conflict summary.</p>}
    <details className="rounded-lg border p-3">
      <summary className="cursor-pointer text-xs font-medium">Evidence authority guide</summary>
      <div className="mt-2 space-y-2">{data.evidenceLegend.map((item) => <div key={item.authority} className="text-xs"><strong>{authorityLabels[item.authority] ?? item.authority}</strong><p className="text-muted-foreground">{item.meaning}</p></div>)}</div>
    </details>
    {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
    {data.hasMore && <div className="flex justify-center"><Button size="sm" variant="outline" disabled={loadingMore || !data.nextCursor} onClick={() => data.nextCursor && void load(data.nextCursor)}>{loadingMore ? "Loading…" : "Load older evidence"}<ChevronDown className="ml-1 h-3.5 w-3.5" /></Button></div>}
    {!data.hasMore && data.events.length > 0 && <p className="text-center text-xs text-muted-foreground">End of available evidence for this dispatch.</p>}
  </section>;
}
