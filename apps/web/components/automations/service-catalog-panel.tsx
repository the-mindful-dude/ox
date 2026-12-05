"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Activity, Boxes, GitBranch, Link2, Plus, Server, Trash2, Unlink } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { getTransitiveServiceImpact } from "@/lib/agent/service-catalog-policy";

type Service = { id: string; name: string; slug: string; description: string; tier: "critical"|"high"|"standard"|"low"; ownerUserId: string|null; ownerName: string|null; ownerEmail: string|null; monitorCount: number; activeIncidents: number; resolvedIncidents: number; activeMonitorCount: number; healthyMonitorCount: number; failingMonitorCount: number; staleMonitorCount: number; uninitializedMonitorCount: number; healthStatus: "unknown"|"failing"|"stale"|"healthy" };
type Member = { id: string; name: string; email: string; role: string };
type Monitor = { id: string; name: string; status: string };
type MonitorLink = { id: string; serviceId: string; automationId: string; relationship: string; automationName: string; automationStatus: string; lastCheckedAt: string|null; lastConditionMet: boolean|null; lastErrorCode: string|null; lastStatusCode: number|null; lastLatencyMs: number|null };
type Dependency = { id: string; serviceId: string; dependsOnServiceId: string; relationship: string; serviceName: string; dependsOnServiceName: string };
type Catalog = { services: Service[]; monitors: Monitor[]; monitorLinks: MonitorLink[]; dependencies: Dependency[]; members: Member[] };

const tierLabel = (tier: Service["tier"]) => ({ critical: "Critical", high: "High", standard: "Standard", low: "Low" })[tier];
const healthLabel = (status: Service["healthStatus"]) => ({ healthy: "Healthy", failing: "Failing", stale: "Stale data", unknown: "Unknown" })[status];
const healthVariant = (status: Service["healthStatus"]) => status === "failing" ? "destructive" : status === "healthy" ? "default" : "outline";


export function ServiceCatalogPanel({ canManage }: { canManage: boolean }) {
  const [catalog, setCatalog] = useState<Catalog>({ services: [], monitors: [], monitorLinks: [], dependencies: [], members: [] });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [tier, setTier] = useState<Service["tier"]>("standard");
  const [ownerUserId, setOwnerUserId] = useState("unassigned");
  const [selectedService, setSelectedService] = useState("");
  const [selectedMonitor, setSelectedMonitor] = useState("");
  const [dependencySource, setDependencySource] = useState("");
  const [dependencyTarget, setDependencyTarget] = useState("");
  const [relationship, setRelationship] = useState("depends_on");

  const refresh = useCallback(async () => {
    const response = await fetch("/api/incidents/services", { cache: "no-store" });
    const data = await response.json() as Catalog & { error?: string };
    if (!response.ok) throw new Error(data.error || "Unable to load the service catalog.");
    setCatalog(data);
    setSelectedService((current) => current && data.services.some((item) => item.id === current) ? current : data.services[0]?.id ?? "");
    setDependencySource((current) => current && data.services.some((item) => item.id === current) ? current : data.services[0]?.id ?? "");
    setDependencyTarget((current) => current && data.services.some((item) => item.id === current) ? current : data.services[1]?.id ?? "");
    setSelectedMonitor((current) => current && data.monitors.some((item) => item.id === current) ? current : data.monitors[0]?.id ?? "");
  }, []);

  useEffect(() => {
    let alive = true;
    void refresh().catch((cause) => { if (alive) setError(cause instanceof Error ? cause.message : "Unable to load the service catalog."); }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [refresh]);

  const edges = useMemo(() => catalog.dependencies.map((item) => ({ serviceId: item.serviceId, dependsOnServiceId: item.dependsOnServiceId })), [catalog.dependencies]);
  const dependents = (serviceId: string) => getTransitiveServiceImpact(edges, serviceId)
    .map((id) => catalog.services.find((service) => service.id === id)?.name).filter(Boolean) as string[];

  async function mutate(action: string, payload: Record<string, unknown>) {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/incidents/services", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...payload }) });
      const data = await response.json() as { error?: string };
      if (!response.ok) throw new Error(data.error || "Service catalog action failed.");
      await refresh();
      return true;
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Service catalog action failed."); return false; }
    finally { setBusy(false); }
  }

  async function createService() {
    if (!name.trim()) return;
    if (await mutate("create_service", { name, description, tier, ownerUserId })) { setName(""); setDescription(""); setTier("standard"); setOwnerUserId("unassigned"); }
  }

  async function assignOwner(service: Service, nextOwner: string) {
    await mutate("update_service", { serviceId: service.id, name: service.name, description: service.description, tier: service.tier, ownerUserId: nextOwner === "unassigned" ? null : nextOwner });
  }

  const activeService = catalog.services.find((service) => service.id === selectedService);
  const activeLinks = catalog.monitorLinks.filter((link) => link.serviceId === selectedService);
  const activeDependencies = catalog.dependencies.filter((item) => item.serviceId === selectedService);

  return <Card>
    <CardHeader>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><div className="mb-1 flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-muted-foreground"><Boxes size={13} /> Service topology</div><CardTitle>Service catalog</CardTitle><CardDescription>Map monitor coverage and explicit dependencies. Impact is a candidate set for operator review, not an automatic outage declaration.</CardDescription></div>
        <Badge variant="outline">{catalog.services.length} services</Badge>
      </div>
    </CardHeader>
    <CardContent className="space-y-5">
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      {canManage && <div className="grid gap-3 rounded-lg border border-border/70 p-3 md:grid-cols-[1fr_160px]">
        <div className="space-y-2"><Label htmlFor="service-name">New service</Label><Input id="service-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. Checkout API" maxLength={100} /><Textarea value={description} onChange={(event) => setDescription(event.target.value)} placeholder="What this service is responsible for…" rows={2} maxLength={2000} /></div>
        <div className="flex flex-col justify-end gap-2"><Label>Criticality</Label><Select value={tier} onValueChange={(value) => setTier(value as Service["tier"])}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="critical">Critical</SelectItem><SelectItem value="high">High</SelectItem><SelectItem value="standard">Standard</SelectItem><SelectItem value="low">Low</SelectItem></SelectContent></Select><Label>Service owner</Label><Select value={ownerUserId} onValueChange={setOwnerUserId}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="unassigned">Unassigned</SelectItem>{catalog.members.map((member) => <SelectItem key={member.id} value={member.id}>{member.name}</SelectItem>)}</SelectContent></Select><Button onClick={() => void createService()} disabled={busy || name.trim().length < 2}><Plus size={14} /> Add service</Button></div>
      </div>}
      {loading ? <p className="text-sm text-muted-foreground">Loading service topology…</p> : catalog.services.length === 0 ? <div className="rounded-lg border border-dashed border-border p-6 text-center"><Server className="mx-auto mb-2 text-muted-foreground" size={22} /><p className="text-sm font-medium">No services registered</p><p className="mt-1 text-xs text-muted-foreground">Create a service, then connect the monitors that represent its health.</p></div> : <>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">{catalog.services.map((service) => {
          const impacted = dependents(service.id);
          return <button key={service.id} type="button" onClick={() => setSelectedService(service.id)} className={"rounded-lg border p-3 text-left transition-colors " + (selectedService === service.id ? "border-primary bg-primary/5" : "border-border/70 hover:bg-muted/40")}>
            <div className="flex items-center justify-between gap-2"><span className="truncate text-sm font-semibold">{service.name}</span><Badge variant={service.tier === "critical" ? "destructive" : "outline"}>{tierLabel(service.tier)}</Badge></div><div className="mt-2 flex flex-wrap items-center gap-2"><Badge variant={healthVariant(service.healthStatus)}>{healthLabel(service.healthStatus)}</Badge><span className="text-[11px] text-muted-foreground">{service.ownerName ? "Owner: " + service.ownerName : "No owner assigned"}</span></div>
            <p className="mt-1 line-clamp-2 min-h-8 text-xs text-muted-foreground">{service.description || "No service description."}</p>
            <div className="mt-3 flex flex-wrap gap-2 text-xs"><span className="inline-flex items-center gap-1"><Activity size={12} /> {service.activeIncidents} active</span><span>{service.monitorCount} monitors</span></div>
            {service.monitorCount === 0 && <p className="mt-2 text-[11px] text-amber-600">Unmonitored</p>}
            {service.activeIncidents > 0 && impacted.length > 0 && <p className="mt-2 text-[11px] text-muted-foreground">Potential downstream impact: {impacted.slice(0,3).join(", ")}{impacted.length > 3 ? " +" + (impacted.length-3) : ""}</p>}
          </button>;
        })}</div>
        {activeService && <section className="space-y-4 border-t border-border/70 pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2"><div><h3 className="text-sm font-semibold">{activeService.name}</h3><p className="text-xs text-muted-foreground">{activeService.slug} · {activeService.activeMonitorCount} active monitors · {activeService.activeIncidents} active incidents</p><div className="mt-2 flex flex-wrap items-center gap-2"><Badge variant={healthVariant(activeService.healthStatus)}>{healthLabel(activeService.healthStatus)}</Badge><span className="text-xs text-muted-foreground">{activeService.healthyMonitorCount} healthy · {activeService.failingMonitorCount} failing · {activeService.staleMonitorCount + activeService.uninitializedMonitorCount} stale/uninitialized</span></div></div>{canManage && <div className="flex min-w-[190px] items-center gap-2"><Label className="text-xs">Owner</Label><Select value={activeService.ownerUserId ?? "unassigned"} onValueChange={(value) => void assignOwner(activeService, value)}><SelectTrigger className="h-8"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="unassigned">Unassigned</SelectItem>{catalog.members.map((member) => <SelectItem key={member.id} value={member.id}>{member.name}</SelectItem>)}</SelectContent></Select></div>}{canManage && <Button size="sm" variant="ghost" className="text-destructive" disabled={busy} onClick={() => void mutate("delete_service", { serviceId: activeService.id })}><Trash2 size={13} /> Delete service</Button>}</div>
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="space-y-2"><div className="flex items-center justify-between"><h4 className="text-xs font-semibold">Monitor coverage</h4><Badge variant="outline">{activeLinks.length}</Badge></div>
              {activeLinks.length === 0 ? <p className="text-xs text-muted-foreground">No monitors linked. Service health is unknown.</p> : activeLinks.map((link) => <div key={link.id} className="flex items-center justify-between gap-2 rounded-md bg-muted/40 px-3 py-2 text-xs"><span className="min-w-0 truncate">{link.automationName} <span className="text-muted-foreground">· {link.relationship}</span></span>{canManage && <Button size="icon" variant="ghost" className="h-7 w-7" disabled={busy} onClick={() => void mutate("detach_monitor", { linkId: link.id })}><Unlink size={13} /></Button>}</div>)}
              {canManage && <div className="flex gap-2"><Select value={selectedMonitor} onValueChange={setSelectedMonitor}><SelectTrigger className="min-w-0 flex-1"><SelectValue placeholder="Select monitor" /></SelectTrigger><SelectContent>{catalog.monitors.filter((monitor) => !activeLinks.some((link) => link.automationId === monitor.id)).map((monitor) => <SelectItem key={monitor.id} value={monitor.id}>{monitor.name}</SelectItem>)}</SelectContent></Select><Button size="sm" variant="outline" disabled={busy || !selectedMonitor} onClick={() => void mutate("attach_monitor", { serviceId: activeService.id, automationId: selectedMonitor })}><Link2 size={13} /> Link</Button></div>}
            </div>
            <div className="space-y-2"><div className="flex items-center justify-between"><h4 className="text-xs font-semibold">Dependencies</h4><Badge variant="outline">{activeDependencies.length}</Badge></div>
              {activeDependencies.length === 0 ? <p className="text-xs text-muted-foreground">No dependencies recorded.</p> : activeDependencies.map((item) => <div key={item.id} className="flex items-center justify-between gap-2 rounded-md bg-muted/40 px-3 py-2 text-xs"><span className="min-w-0 truncate">{item.relationship.replaceAll("_"," ")} <strong>{item.dependsOnServiceName}</strong></span>{canManage && <Button size="icon" variant="ghost" className="h-7 w-7" disabled={busy} onClick={() => void mutate("remove_dependency", { dependencyId: item.id })}><Unlink size={13} /></Button>}</div>)}
              {canManage && catalog.services.length > 1 && <div className="grid gap-2 sm:grid-cols-[1fr_140px_auto]"><Select value={dependencyTarget} onValueChange={setDependencyTarget}><SelectTrigger><SelectValue placeholder="Service dependency" /></SelectTrigger><SelectContent>{catalog.services.filter((service) => service.id !== activeService.id && !activeDependencies.some((item) => item.dependsOnServiceId === service.id)).map((service) => <SelectItem key={service.id} value={service.id}>{service.name}</SelectItem>)}</SelectContent></Select><Select value={relationship} onValueChange={setRelationship}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="depends_on">Depends on</SelectItem><SelectItem value="calls">Calls</SelectItem><SelectItem value="hosted_on">Hosted on</SelectItem><SelectItem value="data_from">Data from</SelectItem></SelectContent></Select><Button size="sm" variant="outline" disabled={busy || !dependencyTarget} onClick={() => void mutate("add_dependency", { serviceId: activeService.id, dependsOnServiceId: dependencyTarget, relationship })}><GitBranch size={13} /> Add</Button></div>}
            </div>
          </div>
          <div className="rounded-md border border-border/60 p-3"><div className="mb-1 flex items-center gap-2 text-xs font-semibold"><GitBranch size={13} /> Impact path</div><p className="text-xs text-muted-foreground">{dependents(activeService.id).length ? "If " + activeService.name + " fails, these dependent services may be affected: " + dependents(activeService.id).map((id) => catalog.services.find((service) => service.id === id)?.name).filter(Boolean).join(", ") + "." : "No downstream dependents are recorded for this service."}</p></div>
        </section>}
      </>}
    </CardContent>
  </Card>;
}
