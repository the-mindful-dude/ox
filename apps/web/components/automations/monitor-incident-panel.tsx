"use client";

import { useCallback, useEffect, useState } from "react";
import { Activity, CheckCircle2, CircleAlert, Clock3, RefreshCw, ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { MonitorIncidentAnalyticsPanel } from "@/components/automations/monitor-incident-analytics-panel";
import { getIncidentDeliveryOperatorActions } from "@/lib/agent/incident-delivery-operator-policy";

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
  correlationGroupId: string | null; runbookSnapshot: { id?: string; title?: string; bodyMarkdown?: string; severity?: string };
  events: IncidentEvent[];
  affectedServices: {
    direct: Array<{ id: string; name: string; tier: string; ownerUserId: string | null; ownerName: string | null }>;
    potentialDownstream: Array<{ id: string; name: string; tier: string; ownerUserId: string | null; ownerName: string | null }>;
  };
};
type Member = { id: string; name: string; role: string };
type Policy = { acknowledgementSlaMinutes: number; escalationAfterMinutes: number; minimumEscalationSeverity: "info" | "warning" | "critical"; escalationEnabled: boolean };
type EscalationStep = { afterMinutes: number; minimumSeverity: "info" | "warning" | "critical"; recipientType: "assignee" | "workspace_admins" | "workspace_owners" | "member" | "on_call_rotation" | "service_owners"; recipientUserId: string | null; recipientRotationId: string | null };
type Rotation = { id: string; name: string; rotationIntervalMinutes: number; startsAt: string; enabled: boolean; members: Array<{ userId: string; name: string; position: number }> };
type Destination = { id: string; name: string; provider: "webhook" | "slack" | "discord" | "custom_http" | "email" | "sms"; endpointUrl: string; eventTypes: string[]; enabled: boolean; lastDeliveryAt: string | null; lastDeliveryStatus: "succeeded" | "failed" | null };
type Delivery = {
  id: number; destinationId: string; destinationName: string; eventType: string; status: string;
  attemptCount: number; maxAttempts: number; availableAt: string; claimedAt: string | null;
  deliveredAt: string | null; updatedAt: string; lastErrorCode: string | null;
  lastStatusCode: number | null; createdAt: string;
  attempts: Array<{
    id: number; attemptNumber: number; budgetAttemptNumber: number;
    status: "started" | "succeeded" | "retrying" | "dead_lettered" | "abandoned";
    startedAt: string; completedAt: string | null; durationMs: number | null;
    statusCode: number | null; errorCode: string | null;
  }>;
};
type DeliveryHealth = {
  total: number; queued: number; retrying: number; claimed: number; succeeded: number;
  dead_lettered: number; cancelled: number; due: number; expired_claims: number;
  abandoned_last_hour: number; abandoned_last_24_hours: number; last_abandoned_at: string | null;
  next_or_overdue_at: string | null; oldest_claimed_at: string | null;
};
type Runbook = { id: string; title: string; bodyMarkdown: string; severity: "info" | "warning" | "critical"; enabled: boolean; automationId: string | null };
type MaintenanceWindow = { id: string; name: string; reason: string; startsAt: string; endsAt: string; suppressNotifications: boolean; suppressEscalations: boolean; enabled: boolean };
type SuppressionRule = { id: string; reason: string; severity: "info" | "warning" | "critical" | null; startsAt: string; endsAt: string; enabled: boolean };
type MaintenanceSchedule = { id: string; name: string; reason: string; timezone: string; recurrence: "daily" | "weekly" | "monthly"; monthlyMode: "day_of_month" | "last_day" | "nth_weekday"; dayOfMonth: number | null; monthEndPolicy: "skip" | "last_day"; weekday: number | null; weekOrdinal: number | null; monthInterval: number; daysOfWeek: number[]; localStartTime: string; durationMinutes: number; startsOn: string; endsOn: string | null; suppressNotifications: boolean; suppressEscalations: boolean; enabled: boolean };
const INCIDENT_EVENTS = [
  { value: "monitor.incident.opened", label: "Opened" },
  { value: "monitor.incident.acknowledgement_overdue", label: "Acknowledgement overdue" },
  { value: "monitor.incident.escalated", label: "Escalated" },
  { value: "monitor.incident.resolved", label: "Resolved" },
  { value: "monitor.slo.budget_warning", label: "SLO budget warning" },
  { value: "monitor.slo.budget_critical", label: "SLO budget critical" },
  { value: "monitor.slo.budget_exhausted", label: "SLO budget exhausted" },
  { value: "monitor.slo.budget_recovered", label: "SLO budget recovered" },
  { value: "monitor.slo.fast_burn_started", label: "SLO fast burn" },
  { value: "monitor.slo.fast_burn_recovered", label: "SLO fast burn recovered" },
  { value: "monitor.slo.slow_burn_started", label: "SLO slow burn" },
  { value: "monitor.slo.slow_burn_recovered", label: "SLO slow burn recovered" },
  { value: "automation.worker.alert.opened", label: "Automation worker alert opened" },
  { value: "automation.worker.alert.recovered", label: "Automation worker alert recovered" },
] as const;
type Payload = { incidents: Incident[]; counts: { open: number; acknowledged: number; resolved: number }; members: Member[]; policy: Policy; escalationSteps: EscalationStep[] };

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
  const [escalationSteps, setEscalationSteps] = useState<EscalationStep[]>([
    { afterMinutes: 240, minimumSeverity: "warning", recipientType: "workspace_admins", recipientUserId: null, recipientRotationId: null },
    { afterMinutes: 720, minimumSeverity: "critical", recipientType: "workspace_owners", recipientUserId: null, recipientRotationId: null },
  ]);
  const [destinations, setDestinations] = useState<Destination[]>([]);
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [deliveryHealth, setDeliveryHealth] = useState<DeliveryHealth | null>(null);
  const [busyDeliveryId, setBusyDeliveryId] = useState<number | null>(null);
  const [destinationName, setDestinationName] = useState("");
  const [destinationProvider, setDestinationProvider] = useState<Destination["provider"]>("webhook");
  const [destinationUrl, setDestinationUrl] = useState("");
  const [destinationBearer, setDestinationBearer] = useState("");
  const [destinationApiKey, setDestinationApiKey] = useState("");
  const [destinationAccountSid, setDestinationAccountSid] = useState("");
  const [destinationAuthToken, setDestinationAuthToken] = useState("");
  const [destinationFrom, setDestinationFrom] = useState("");
  const [destinationTo, setDestinationTo] = useState("");
  const [destinationBusy, setDestinationBusy] = useState(false);
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);
  const [rotations, setRotations] = useState<Rotation[]>([]);
  const [runbooks, setRunbooks] = useState<Runbook[]>([]);
  const [runbookTitle, setRunbookTitle] = useState("");
  const [runbookBody, setRunbookBody] = useState("");
  const [runbookSeverity, setRunbookSeverity] = useState<Runbook["severity"]>("warning");
  const [maintenanceWindows, setMaintenanceWindows] = useState<MaintenanceWindow[]>([]);
  const [suppressionRules, setSuppressionRules] = useState<SuppressionRule[]>([]);
  const [maintenanceSchedules, setMaintenanceSchedules] = useState<MaintenanceSchedule[]>([]);
  const [scheduleName, setScheduleName] = useState("");
  const [scheduleReason, setScheduleReason] = useState("");
  const [scheduleTimezone, setScheduleTimezone] = useState("UTC");
  const [scheduleRecurrence, setScheduleRecurrence] = useState<"daily" | "weekly" | "monthly">("weekly");
  const [scheduleDays, setScheduleDays] = useState<number[]>([1,2,3,4,5]);
  const [scheduleMonthlyMode, setScheduleMonthlyMode] = useState<"day_of_month" | "last_day" | "nth_weekday">("day_of_month");
  const [scheduleDayOfMonth, setScheduleDayOfMonth] = useState(1);
  const [scheduleMonthEndPolicy, setScheduleMonthEndPolicy] = useState<"skip" | "last_day">("last_day");
  const [scheduleWeekday, setScheduleWeekday] = useState(1);
  const [scheduleWeekOrdinal, setScheduleWeekOrdinal] = useState(1);
  const [scheduleMonthInterval, setScheduleMonthInterval] = useState(1);
  const [scheduleLocalTime, setScheduleLocalTime] = useState("02:00");
  const [scheduleDuration, setScheduleDuration] = useState(120);
  const [scheduleStartsOn, setScheduleStartsOn] = useState(() => new Date().toISOString().slice(0, 10));
  const [scheduleEndsOn, setScheduleEndsOn] = useState("");
  const [scheduleSuppressNotifications, setScheduleSuppressNotifications] = useState(true);
  const [scheduleSuppressEscalations, setScheduleSuppressEscalations] = useState(true);
  const [maintenanceName, setMaintenanceName] = useState("");
  const [maintenanceReason, setMaintenanceReason] = useState("");
  const [maintenanceStartsAt, setMaintenanceStartsAt] = useState("");
  const [maintenanceEndsAt, setMaintenanceEndsAt] = useState("");
  const [suppressionSeverity, setSuppressionSeverity] = useState<"all" | "info" | "warning" | "critical">("all");
  const [rotationName, setRotationName] = useState("");
  const [rotationInterval, setRotationInterval] = useState(1440);
  const [rotationStartsAt, setRotationStartsAt] = useState("");
  const [rotationMemberCandidate, setRotationMemberCandidate] = useState("");
  const [rotationMemberIds, setRotationMemberIds] = useState<string[]>([]);
  const [rotationBusy, setRotationBusy] = useState(false);
  const canResolve = ["owner", "admin", "editor"].includes(role);
  const canManage = ["owner", "admin"].includes(role);

  const refresh = useCallback(async () => {
    const response = await fetch("/api/incidents", { cache: "no-store" });
    const data = await response.json() as Payload & { error?: string };
    if (!response.ok) throw new Error(data.error || "Unable to load monitor incidents.");
    setPayload(data);
    if (data.policy) setPolicy(data.policy);
    if (Array.isArray(data.escalationSteps)) setEscalationSteps(data.escalationSteps);
  }, []);

  const refreshOperations = useCallback(async () => {
    const [runbookResponse, maintenanceResponse] = await Promise.all([
      fetch("/api/incidents/runbooks", { cache: "no-store" }),
      fetch("/api/incidents/maintenance", { cache: "no-store" }),
    ]);
    const [runbookData, maintenanceData] = await Promise.all([
      runbookResponse.json() as Promise<{ runbooks?: Runbook[]; error?: string }>,
      maintenanceResponse.json() as Promise<{ windows?: MaintenanceWindow[]; suppressions?: SuppressionRule[]; schedules?: MaintenanceSchedule[]; error?: string }>,
    ]);
    if (!runbookResponse.ok) throw new Error(runbookData.error || "Unable to load incident runbooks.");
    if (!maintenanceResponse.ok) throw new Error(maintenanceData.error || "Unable to load maintenance rules.");
    setRunbooks(runbookData.runbooks ?? []);
    setMaintenanceWindows(maintenanceData.windows ?? []);
    setSuppressionRules(maintenanceData.suppressions ?? []);
    setMaintenanceSchedules(maintenanceData.schedules ?? []);
  }, []);

  const refreshRotations = useCallback(async () => {
    const response = await fetch("/api/incidents/rotations", { cache: "no-store" });
    const data = await response.json() as { rotations?: Rotation[]; error?: string };
    if (!response.ok) throw new Error(data.error || "Unable to load on-call rotations.");
    setRotations(data.rotations ?? []);
  }, []);

  const refreshDestinations = useCallback(async () => {
    const response = await fetch("/api/incidents/destinations", { cache: "no-store" });
    const data = await response.json() as { destinations?: Destination[]; deliveries?: Delivery[]; deliveryHealth?: DeliveryHealth; error?: string };
    if (!response.ok) throw new Error(data.error || "Unable to load notification destinations.");
    setDestinations(data.destinations ?? []);
    setDeliveries(data.deliveries ?? []);
    setDeliveryHealth(data.deliveryHealth ?? null);
  }, []);

  useEffect(() => {
    const date = new Date();
    setScheduleTimezone(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
    setScheduleStartsOn([date.getFullYear(), String(date.getMonth()+1).padStart(2,"0"), String(date.getDate()).padStart(2,"0")].join("-"));
  }, []);

  useEffect(() => {
    let alive = true;
    void Promise.all([refresh(), ...(canManage ? [refreshDestinations(), refreshRotations(), refreshOperations()] : [])]).catch((cause) => { if (alive) setError(cause instanceof Error ? cause.message : "Unable to load incident operations."); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [refresh, refreshDestinations, refreshRotations, refreshOperations, canManage]);

  useEffect(() => {
    if (!canManage) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void refreshDestinations().catch((cause) => {
        setError(cause instanceof Error ? cause.message : "Unable to refresh notification delivery health.");
      });
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [canManage, refreshDestinations]);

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
      const response = await fetch("/api/incidents", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "update_policy", policy, escalationSteps }) });
      const data = await response.json() as { error?: string };
      if (!response.ok) throw new Error(data.error || "Unable to save escalation policy.");
      await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to save escalation policy."); }
    finally { setPolicyBusy(false); }
  }

  async function createRunbook() {
    setError("");
    try {
      const response = await fetch("/api/incidents/runbooks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: runbookTitle, bodyMarkdown: runbookBody, severity: runbookSeverity }) });
      const data = await response.json() as { error?: string };
      if (!response.ok) throw new Error(data.error || "Unable to create runbook.");
      setRunbookTitle(""); setRunbookBody("");
      const refreshed = await fetch("/api/incidents/runbooks", { cache: "no-store" });
      const payload = await refreshed.json() as { runbooks?: Runbook[] };
      setRunbooks(payload.runbooks ?? []);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to create runbook."); }
  }

  async function toggleRunbook(runbook: Runbook) {
    try {
      const response = await fetch("/api/incidents/runbooks", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: runbook.id, enabled: !runbook.enabled }) });
      const data = await response.json() as { error?: string };
      if (!response.ok) throw new Error(data.error || "Unable to update runbook.");
      await refreshOperations();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to update runbook."); }
  }

  async function createMaintenanceRule(kind: "window" | "suppression") {
    setError("");
    try {
      const response = await fetch("/api/incidents/maintenance", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        kind, name: maintenanceName, reason: maintenanceReason,
        startsAt: new Date(maintenanceStartsAt).toISOString(), endsAt: new Date(maintenanceEndsAt).toISOString(),
        ...(kind === "window" ? { suppressNotifications: true, suppressEscalations: true } : { severity: suppressionSeverity === "all" ? null : suppressionSeverity }),
      }) });
      const data = await response.json() as { error?: string };
      if (!response.ok) throw new Error(data.error || "Unable to create maintenance rule.");
      setMaintenanceName(""); setMaintenanceReason("");
      await refreshOperations();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to create maintenance rule."); }
  }

  async function toggleMaintenanceRule(kind: "window" | "suppression" | "schedule", id: string, enabled: boolean) {
    try {
      const response = await fetch("/api/incidents/maintenance", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, id, enabled }) });
      const data = await response.json() as { error?: string };
      if (!response.ok) throw new Error(data.error || "Unable to update maintenance rule.");
      await refreshOperations();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to update maintenance rule."); }
  }

  async function createRecurringMaintenance() {
    setError("");
    try {
      const response = await fetch("/api/incidents/maintenance", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        kind: "schedule", name: scheduleName, reason: scheduleReason, timezone: scheduleTimezone,
        recurrence: scheduleRecurrence, daysOfWeek: scheduleRecurrence === "weekly" ? scheduleDays : [],
        monthlyMode: scheduleMonthlyMode, dayOfMonth: scheduleMonthlyMode === "day_of_month" ? scheduleDayOfMonth : null,
        monthEndPolicy: scheduleMonthEndPolicy, weekday: scheduleMonthlyMode === "nth_weekday" ? scheduleWeekday : null,
        weekOrdinal: scheduleMonthlyMode === "nth_weekday" ? scheduleWeekOrdinal : null, monthInterval: scheduleMonthInterval,
        localStartTime: scheduleLocalTime, durationMinutes: scheduleDuration,
        startsOn: scheduleStartsOn, endsOn: scheduleEndsOn || null,
        suppressNotifications: scheduleSuppressNotifications, suppressEscalations: scheduleSuppressEscalations,
      }) });
      const data = await response.json() as { error?: string };
      if (!response.ok) throw new Error(data.error || "Unable to create recurring maintenance schedule.");
      setScheduleName(""); setScheduleReason("");
      await refreshOperations();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to create recurring maintenance schedule."); }
  }

  async function createRotation() {
    setRotationBusy(true); setError("");
    try {
      const response = await fetch("/api/incidents/rotations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: rotationName, rotationIntervalMinutes: rotationInterval, ...(rotationStartsAt ? { startsAt: new Date(rotationStartsAt).toISOString() } : {}), memberIds: rotationMemberIds }) });
      const data = await response.json() as { error?: string };
      if (!response.ok) throw new Error(data.error || "Unable to create on-call rotation.");
      setRotationName(""); setRotationStartsAt(""); setRotationMemberIds([]); setRotationMemberCandidate("");
      await refreshRotations();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to create on-call rotation."); }
    finally { setRotationBusy(false); }
  }

  async function toggleRotation(rotation: Rotation) {
    try {
      const response = await fetch("/api/incidents/rotations", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: rotation.id, enabled: !rotation.enabled }) });
      const data = await response.json() as { error?: string };
      if (!response.ok) throw new Error(data.error || "Unable to update on-call rotation.");
      await refreshRotations();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to update on-call rotation."); }
  }

  async function createDestination() {
    setDestinationBusy(true); setError(""); setRevealedSecret(null);
    try {
      const response = await fetch("/api/incidents/destinations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: destinationName, provider: destinationProvider, url: destinationUrl, bearerToken: destinationBearer, apiKey: destinationApiKey, accountSid: destinationAccountSid, authToken: destinationAuthToken, from: destinationFrom, to: destinationTo }) });
      const data = await response.json() as { error?: string; signingSecret?: string };
      if (!response.ok) throw new Error(data.error || "Unable to create notification destination.");
      setRevealedSecret(data.signingSecret ?? null);
      setDestinationName(""); setDestinationUrl(""); setDestinationBearer(""); setDestinationApiKey(""); setDestinationAccountSid(""); setDestinationAuthToken(""); setDestinationFrom(""); setDestinationTo("");
      await refreshDestinations();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to create notification destination."); }
    finally { setDestinationBusy(false); }
  }

  async function updateDestination(destination: Destination, enabled: boolean) {
    try {
      const response = await fetch("/api/incidents/destinations", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: destination.id, enabled }) });
      const data = await response.json() as { error?: string };
      if (!response.ok) throw new Error(data.error || "Unable to update destination.");
      await refreshDestinations();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to update destination."); }
  }

  async function operateDelivery(delivery: Delivery, action: "replay" | "retry_now" | "cancel") {
    setBusyDeliveryId(delivery.id); setError("");
    try {
      const response = await fetch(`/api/incidents/deliveries/${delivery.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }),
      });
      const data = await response.json() as { error?: string };
      if (!response.ok) throw new Error(data.error || "Unable to update delivery.");
      await refreshDestinations();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to update delivery."); }
    finally { setBusyDeliveryId(null); }
  }

  async function toggleDestinationEvent(destination: Destination, eventType: string) {
    const eventTypes = destination.eventTypes.includes(eventType)
      ? destination.eventTypes.filter((value) => value !== eventType)
      : [...destination.eventTypes, eventType];
    if (!eventTypes.length) { setError("Keep at least one event enabled for each destination."); return; }
    try {
      const response = await fetch("/api/incidents/destinations", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: destination.id, eventTypes }) });
      const data = await response.json() as { error?: string };
      if (!response.ok) throw new Error(data.error || "Unable to update event filters.");
      await refreshDestinations();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to update event filters."); }
  }

  async function rotateDestination(destination: Destination) {
    try {
      const response = await fetch(`/api/incidents/destinations/${destination.id}/rotate`, { method: "POST" });
      const data = await response.json() as { error?: string; signingSecret?: string };
      if (!response.ok) throw new Error(data.error || "Unable to rotate webhook secret.");
      setRevealedSecret(data.signingSecret ?? null);
      await refreshDestinations();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to rotate webhook secret."); }
  }

  async function testDestination(destination: Destination) {
    try {
      const response = await fetch(`/api/incidents/destinations/${destination.id}/test`, { method: "POST" });
      const data = await response.json() as { error?: string };
      if (!response.ok) throw new Error(data.error || "Unable to queue test notification.");
      await refreshDestinations();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to queue test notification."); }
  }

  async function disableDestination(destination: Destination) {
    try {
      const response = await fetch("/api/incidents/destinations", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: destination.id }) });
      const data = await response.json() as { error?: string };
      if (!response.ok) throw new Error(data.error || "Unable to disable destination.");
      await refreshDestinations();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to disable destination."); }
  }

  const incidents = (payload?.incidents ?? []).filter((incident) => (filter === "all" || incident.status !== "resolved")
    && (severity === "all" || incident.severity === severity)
    && (!query.trim() || (incident.title + " " + incident.automationName + " " + incident.description + " " + incident.affectedServices.direct.map((service) => service.name).join(" ") + " " + incident.affectedServices.potentialDownstream.map((service) => service.name).join(" ")).toLowerCase().includes(query.trim().toLowerCase())));
  return <div className="page-stack">
    <div className="page-intro"><div><div className="eyebrow">OPERATIONS / INCIDENTS</div><div className="page-title">Incident response</div><div className="page-description">A shared operational record of monitor failures, acknowledgement and recovery.</div></div></div>
    <MonitorIncidentAnalyticsPanel canManage={canManage} />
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
        <div><h3 className="text-sm font-semibold">Incident runbooks</h3><p className="text-xs text-muted-foreground">Create severity-specific operator instructions. The matching runbook is snapshotted when an incident opens, so later edits do not rewrite its history.</p></div>
        <div className="grid gap-2 sm:grid-cols-[1fr_140px]">
          <Input value={runbookTitle} onChange={(event) => setRunbookTitle(event.target.value)} placeholder="Runbook title" aria-label="Runbook title" />
          <Select value={runbookSeverity} onValueChange={(value) => setRunbookSeverity(value as Runbook["severity"])}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="info">Info</SelectItem><SelectItem value="warning">Warning</SelectItem><SelectItem value="critical">Critical</SelectItem></SelectContent></Select>
          <Textarea value={runbookBody} onChange={(event) => setRunbookBody(event.target.value)} placeholder={"## Triage\n1. Verify the affected service\n2. Check recent deployments\n3. Follow the recovery procedure"} className="sm:col-span-2 min-h-24" />
          <Button size="sm" onClick={() => void createRunbook()} disabled={runbookTitle.trim().length < 2 || !runbookBody.trim()} className="sm:col-span-2">Create runbook</Button>
        </div>
        <div className="space-y-2">{runbooks.map((runbook) => <div key={runbook.id} className="flex items-center justify-between gap-3 rounded-md bg-muted/40 px-3 py-2">
          <div className="min-w-0"><div className="text-sm font-medium">{runbook.title}</div><div className="text-xs text-muted-foreground">{runbook.severity} · {runbook.automationId ? "Automation-specific" : "Workspace default"}</div></div>
          <Button size="sm" variant="outline" onClick={() => void toggleRunbook(runbook)}>{runbook.enabled ? "Disable" : "Enable"}</Button>
        </div>)}</div>
      </section>}
      {canManage && <section className="rounded-lg border border-border/70 p-3 space-y-3">
        <div><h3 className="text-sm font-semibold">Maintenance windows and alert suppression</h3><p className="text-xs text-muted-foreground">Monitoring and incident history continue. Matching windows/rules suppress notifications and escalation only. One-time intervals entered in your local time and stored as UTC instants, up to 30 days.</p></div>
        <div className="grid gap-2 sm:grid-cols-2">
          <Input value={maintenanceName} onChange={(event) => setMaintenanceName(event.target.value)} placeholder="Window or rule name" aria-label="Maintenance window name" />
          <Input value={maintenanceReason} onChange={(event) => setMaintenanceReason(event.target.value)} placeholder="Reason (required for suppression)" aria-label="Maintenance reason" />
          <label className="space-y-1 text-xs text-muted-foreground">Starts at<Input type="datetime-local" value={maintenanceStartsAt} onChange={(event) => setMaintenanceStartsAt(event.target.value)} /></label>
          <label className="space-y-1 text-xs text-muted-foreground">Ends at<Input type="datetime-local" value={maintenanceEndsAt} onChange={(event) => setMaintenanceEndsAt(event.target.value)} /></label>
          <Button size="sm" onClick={() => void createMaintenanceRule("window")} disabled={!maintenanceName.trim() || !maintenanceStartsAt || !maintenanceEndsAt}>Create maintenance window</Button>
          <div className="flex gap-2"><Select value={suppressionSeverity} onValueChange={(value) => setSuppressionSeverity(value as typeof suppressionSeverity)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All severities</SelectItem><SelectItem value="info">Info</SelectItem><SelectItem value="warning">Warning</SelectItem><SelectItem value="critical">Critical</SelectItem></SelectContent></Select><Button size="sm" variant="outline" onClick={() => void createMaintenanceRule("suppression")} disabled={!maintenanceName.trim() || maintenanceReason.trim().length < 2 || !maintenanceStartsAt || !maintenanceEndsAt}>Add suppression</Button></div>
        </div>
        <div className="space-y-2">{maintenanceWindows.map((window) => <div key={window.id} className="flex items-center justify-between gap-3 rounded-md bg-muted/40 px-3 py-2"><div className="min-w-0"><div className="text-sm font-medium">{window.name}</div><div className="text-xs text-muted-foreground">{new Date(window.startsAt).toLocaleString()} – {new Date(window.endsAt).toLocaleString()} · {window.suppressNotifications ? "notifications" : ""}{window.suppressNotifications && window.suppressEscalations ? " + " : ""}{window.suppressEscalations ? "escalations" : ""}</div></div><Button size="sm" variant="outline" onClick={() => void toggleMaintenanceRule("window", window.id, !window.enabled)}>{window.enabled ? "Disable" : "Enable"}</Button></div>)}
          {suppressionRules.map((rule) => <div key={rule.id} className="flex items-center justify-between gap-3 rounded-md bg-muted/40 px-3 py-2"><div className="min-w-0"><div className="text-sm font-medium">{rule.reason}</div><div className="text-xs text-muted-foreground">{rule.severity ?? "All severities"} · {new Date(rule.startsAt).toLocaleString()} – {new Date(rule.endsAt).toLocaleString()}</div></div><Button size="sm" variant="outline" onClick={() => void toggleMaintenanceRule("suppression", rule.id, !rule.enabled)}>{rule.enabled ? "Disable" : "Enable"}</Button></div>)}
        </div>
      </section>}
      {canManage && <section className="rounded-lg border border-border/70 p-3 space-y-3">
        <div><h3 className="text-sm font-semibold">Recurring maintenance schedules</h3><p className="text-xs text-muted-foreground">Repeat maintenance in an IANA timezone. Local wall-clock times are preserved across daylight-saving changes; nonexistent spring-forward times are skipped and ambiguous fall-back times use the earlier instant.</p></div>
        <div className="grid gap-2 sm:grid-cols-2">
          <Input value={scheduleName} onChange={(event) => setScheduleName(event.target.value)} placeholder="Schedule name" aria-label="Recurring schedule name" />
          <Input value={scheduleReason} onChange={(event) => setScheduleReason(event.target.value)} placeholder="Reason (optional)" aria-label="Recurring schedule reason" />
          <Select value={scheduleRecurrence} onValueChange={(value) => setScheduleRecurrence(value as "daily" | "weekly" | "monthly")}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="daily">Every day</SelectItem><SelectItem value="weekly">Selected weekdays</SelectItem><SelectItem value="monthly">Monthly calendar</SelectItem></SelectContent></Select>
          <Input value={scheduleTimezone} onChange={(event) => setScheduleTimezone(event.target.value)} placeholder="Africa/Lagos" aria-label="IANA timezone" />
          <label className="space-y-1 text-xs text-muted-foreground">Local start time<Input type="time" value={scheduleLocalTime} onChange={(event) => setScheduleLocalTime(event.target.value)} /></label>
          <label className="space-y-1 text-xs text-muted-foreground">Duration (minutes)<Input type="number" min={5} max={10080} value={scheduleDuration} onChange={(event) => setScheduleDuration(Number(event.target.value))} /></label>
          <label className="space-y-1 text-xs text-muted-foreground">Starts on<Input type="date" value={scheduleStartsOn} onChange={(event) => setScheduleStartsOn(event.target.value)} /></label>
          <label className="space-y-1 text-xs text-muted-foreground">Ends on (optional)<Input type="date" value={scheduleEndsOn} min={scheduleStartsOn} onChange={(event) => setScheduleEndsOn(event.target.value)} /></label>
        </div>
        {scheduleRecurrence === "monthly" && <div className="grid gap-2 rounded-md border border-border/60 p-3 sm:grid-cols-2">
          <label className="space-y-1 text-xs text-muted-foreground">Monthly pattern<Select value={scheduleMonthlyMode} onValueChange={(value) => setScheduleMonthlyMode(value as typeof scheduleMonthlyMode)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="day_of_month">Day of month</SelectItem><SelectItem value="last_day">Last day of month</SelectItem><SelectItem value="nth_weekday">Nth weekday</SelectItem></SelectContent></Select></label>
          <label className="space-y-1 text-xs text-muted-foreground">Every N months<Input type="number" min={1} max={12} value={scheduleMonthInterval} onChange={(event) => setScheduleMonthInterval(Number(event.target.value))} /></label>
          {scheduleMonthlyMode === "day_of_month" && <><label className="space-y-1 text-xs text-muted-foreground">Day of month<Input type="number" min={1} max={31} value={scheduleDayOfMonth} onChange={(event) => setScheduleDayOfMonth(Number(event.target.value))} /></label><label className="space-y-1 text-xs text-muted-foreground">Short-month behavior<Select value={scheduleMonthEndPolicy} onValueChange={(value) => setScheduleMonthEndPolicy(value as "skip" | "last_day")}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="last_day">Use the last day (e.g. Feb 28)</SelectItem><SelectItem value="skip">Skip months without that date</SelectItem></SelectContent></Select></label></>}
          {scheduleMonthlyMode === "nth_weekday" && <><label className="space-y-1 text-xs text-muted-foreground">Weekday<Select value={String(scheduleWeekday)} onValueChange={(value) => setScheduleWeekday(Number(value))}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"].map((day,index)=><SelectItem key={day} value={String(index)}>{day}</SelectItem>)}</SelectContent></Select></label><label className="space-y-1 text-xs text-muted-foreground">Ordinal<Select value={String(scheduleWeekOrdinal)} onValueChange={(value) => setScheduleWeekOrdinal(Number(value))}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="1">First</SelectItem><SelectItem value="2">Second</SelectItem><SelectItem value="3">Third</SelectItem><SelectItem value="4">Fourth</SelectItem><SelectItem value="-1">Last</SelectItem></SelectContent></Select></label></>}
        </div>}
        {scheduleRecurrence === "weekly" && <div className="flex flex-wrap gap-1">{["Sun","Mon","Tue","Wed","Thu","Fri","Sat"].map((day, index) => <Button key={day} size="sm" type="button" variant={scheduleDays.includes(index) ? "secondary" : "outline"} onClick={() => setScheduleDays((days) => days.includes(index) ? days.filter((value) => value !== index) : [...days, index].sort())}>{day}</Button>)}</div>}
        <div className="flex flex-wrap gap-2"><Button size="sm" type="button" variant={scheduleSuppressNotifications ? "secondary" : "outline"} onClick={() => setScheduleSuppressNotifications((value) => !value)}>{scheduleSuppressNotifications ? "Suppress notifications" : "Allow notifications"}</Button><Button size="sm" type="button" variant={scheduleSuppressEscalations ? "secondary" : "outline"} onClick={() => setScheduleSuppressEscalations((value) => !value)}>{scheduleSuppressEscalations ? "Suppress escalation" : "Allow escalation"}</Button></div>
        <div className="flex justify-end"><Button size="sm" onClick={() => void createRecurringMaintenance()} disabled={scheduleName.trim().length < 2 || !scheduleTimezone.trim() || !scheduleLocalTime || !scheduleStartsOn || scheduleDuration < 5 || scheduleDuration > 10080 || (scheduleRecurrence === "weekly" && scheduleDays.length === 0) || (scheduleRecurrence === "monthly" && (scheduleMonthInterval < 1 || scheduleMonthInterval > 12 || (scheduleMonthlyMode === "day_of_month" && (scheduleDayOfMonth < 1 || scheduleDayOfMonth > 31))))}>Create recurring schedule</Button></div>
        <div className="space-y-2">{maintenanceSchedules.length === 0 ? <p className="text-xs text-muted-foreground">No recurring schedules configured.</p> : maintenanceSchedules.map((schedule) => <div key={schedule.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-muted/40 px-3 py-2">
          <div className="min-w-0"><div className="flex items-center gap-2"><span className="text-sm font-medium">{schedule.name}</span><Badge variant={schedule.enabled ? "secondary" : "outline"}>{schedule.enabled ? "Enabled" : "Paused"}</Badge></div>
            <p className="text-xs text-muted-foreground">{schedule.recurrence === "daily" ? "Daily" : schedule.recurrence === "weekly" ? ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"].filter((_, index) => schedule.daysOfWeek.includes(index)).join(", ") : schedule.monthlyMode === "last_day" ? "Last day of month" : schedule.monthlyMode === "nth_weekday" ? ["First","Second","Third","Fourth","Last"][schedule.weekOrdinal === -1 ? 4 : (schedule.weekOrdinal ?? 1)-1] + " " + ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"][schedule.weekday ?? 0] + " every " + schedule.monthInterval + " month(s)" : "Day " + schedule.dayOfMonth + " every " + schedule.monthInterval + " month(s)"} · {schedule.localStartTime} {schedule.timezone} · {schedule.durationMinutes} min · {schedule.suppressNotifications ? "notifications suppressed" : "notifications allowed"} · {schedule.suppressEscalations ? "escalations suppressed" : "escalations allowed"}</p></div>
          <Button size="sm" variant="outline" onClick={() => void toggleMaintenanceRule("schedule", schedule.id, !schedule.enabled)}>{schedule.enabled ? "Pause" : "Enable"}</Button>
        </div>)}</div>
        <p className="text-[11px] text-muted-foreground">The worker materializes upcoming occurrences 45 days ahead. The current daily cron refreshes that horizon once per day; an external scheduler is required for higher-frequency evaluation.</p>
      </section>}
      {canManage && <section className="rounded-lg border border-border/70 p-3 space-y-3">
        <div><h3 className="text-sm font-semibold">Escalation policy</h3><p className="text-xs text-muted-foreground">Unacknowledged incidents follow the ordered stages below; each stage has its own delay, severity threshold and recipient.</p></div>
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
          <label className="space-y-1 text-xs text-muted-foreground">Acknowledgement SLA (minutes)<Input type="number" min={5} max={10080} value={policy.acknowledgementSlaMinutes} onChange={(event) => setPolicy((current) => ({ ...current, acknowledgementSlaMinutes: Number(event.target.value) }))} /></label>
          <Button type="button" size="sm" variant={policy.escalationEnabled ? "secondary" : "outline"} onClick={() => setPolicy((current) => ({ ...current, escalationEnabled: !current.escalationEnabled }))}>{policy.escalationEnabled ? "Escalation enabled" : "Escalation disabled"}</Button>
        </div>
        <div className="flex justify-end"><Button size="sm" onClick={() => void savePolicy()} disabled={policyBusy}>{policyBusy ? "Saving…" : "Save policy"}</Button></div>
        <div className="space-y-3 border-t border-border/60 pt-3">
          <div className="flex items-center justify-between gap-2"><div><h4 className="text-sm font-medium">Escalation chain</h4><p className="text-xs text-muted-foreground">Each stage runs once after its delay while the incident remains open.</p></div><Button size="sm" variant="outline" disabled={escalationSteps.length >= 10} onClick={() => setEscalationSteps((steps) => [...steps, { afterMinutes: 1440, minimumSeverity: "critical", recipientType: "workspace_admins", recipientUserId: null, recipientRotationId: null }])}>Add stage</Button></div>
          {escalationSteps.map((step, index) => <div key={index} className="grid gap-2 rounded-md border border-border/60 p-2 sm:grid-cols-[100px_1fr_1fr_1fr_auto]">
            <label className="space-y-1 text-[11px] text-muted-foreground">After (min)<Input type="number" min={5} max={10080} value={step.afterMinutes} onChange={(event) => setEscalationSteps((steps) => steps.map((item, i) => i === index ? { ...item, afterMinutes: Number(event.target.value) } : item))} /></label>
            <label className="space-y-1 text-[11px] text-muted-foreground">Minimum severity<Select value={step.minimumSeverity} onValueChange={(value) => setEscalationSteps((steps) => steps.map((item, i) => i === index ? { ...item, minimumSeverity: value as EscalationStep["minimumSeverity"] } : item))}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="info">Info</SelectItem><SelectItem value="warning">Warning</SelectItem><SelectItem value="critical">Critical</SelectItem></SelectContent></Select></label>
            <label className="space-y-1 text-[11px] text-muted-foreground">Recipient<Select value={step.recipientType} onValueChange={(value) => setEscalationSteps((steps) => steps.map((item, i) => i === index ? { ...item, recipientType: value as EscalationStep["recipientType"], recipientUserId: value === "member" ? item.recipientUserId : null, recipientRotationId: value === "on_call_rotation" ? item.recipientRotationId : null } : item))}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="assignee">Assignee (admins if unassigned)</SelectItem><SelectItem value="workspace_admins">Workspace admins</SelectItem><SelectItem value="workspace_owners">Workspace owners</SelectItem><SelectItem value="member">Specific member</SelectItem><SelectItem value="on_call_rotation">On-call rotation</SelectItem><SelectItem value="service_owners">Service owners (admins if unassigned)</SelectItem></SelectContent></Select></label>
            {step.recipientType === "member" && <label className="space-y-1 text-[11px] text-muted-foreground">Member<Select value={step.recipientUserId ?? ""} onValueChange={(value) => setEscalationSteps((steps) => steps.map((item, i) => i === index ? { ...item, recipientUserId: value } : item))}><SelectTrigger><SelectValue placeholder="Choose member" /></SelectTrigger><SelectContent>{(payload?.members ?? []).map((member) => <SelectItem key={member.id} value={member.id}>{member.name}</SelectItem>)}</SelectContent></Select></label>}{step.recipientType === "on_call_rotation" && <label className="space-y-1 text-[11px] text-muted-foreground">Rotation<Select value={step.recipientRotationId ?? ""} onValueChange={(value) => setEscalationSteps((steps) => steps.map((item, i) => i === index ? { ...item, recipientRotationId: value } : item))}><SelectTrigger><SelectValue placeholder="Choose rotation" /></SelectTrigger><SelectContent>{rotations.filter((rotation) => rotation.enabled).map((rotation) => <SelectItem key={rotation.id} value={rotation.id}>{rotation.name} · {rotation.members.length} members</SelectItem>)}</SelectContent></Select></label>}
            <Button size="sm" variant="ghost" className="self-end" onClick={() => setEscalationSteps((steps) => steps.filter((_, i) => i !== index))}>Remove</Button>
          </div>)}
        </div>
        <p className="text-[11px] text-muted-foreground">Worker cadence is currently daily on Vercel Hobby. SLA and escalation checks are evaluated when the worker runs; this is not real-time paging.</p>
      </section>}
      {canManage && <section className="rounded-lg border border-border/70 p-3 space-y-3">
        <div><h3 className="text-sm font-semibold">On-call rotations</h3><p className="text-xs text-muted-foreground">Rotate the primary recipient across an ordered workspace roster on a repeating handoff interval. If no rotation member is active, escalation falls back to workspace admins.</p></div>
        <div className="grid gap-2 sm:grid-cols-2">
          <Input value={rotationName} onChange={(event) => setRotationName(event.target.value)} placeholder="Rotation name" aria-label="Rotation name" />
          <label className="space-y-1 text-xs text-muted-foreground">Handoff interval (minutes)<Input type="number" min={60} max={10080} value={rotationInterval} onChange={(event) => setRotationInterval(Number(event.target.value))} /></label>
          <label className="space-y-1 text-xs text-muted-foreground sm:col-span-2">Rotation starts at (optional)<Input type="datetime-local" value={rotationStartsAt} onChange={(event) => setRotationStartsAt(event.target.value)} /></label>
        </div>
        <div className="flex flex-wrap gap-2"><Select value={rotationMemberCandidate} onValueChange={setRotationMemberCandidate}><SelectTrigger className="min-w-[220px] flex-1"><SelectValue placeholder="Add workspace member" /></SelectTrigger><SelectContent>{(payload?.members ?? []).filter((member) => !rotationMemberIds.includes(member.id)).map((member) => <SelectItem key={member.id} value={member.id}>{member.name} · {member.role}</SelectItem>)}</SelectContent></Select><Button size="sm" variant="outline" disabled={!rotationMemberCandidate || rotationMemberIds.length >= 50} onClick={() => { setRotationMemberIds((ids) => [...ids, rotationMemberCandidate]); setRotationMemberCandidate(""); }}>Add member</Button></div>
        {rotationMemberIds.length > 0 && <div className="flex flex-wrap gap-1">{rotationMemberIds.map((id, index) => <Badge key={id} variant="secondary">{index + 1}. {payload?.members.find((member) => member.id === id)?.name ?? id}<Button size="sm" variant="ghost" className="ml-1 h-5 px-1" aria-label="Remove rotation member" onClick={() => setRotationMemberIds((ids) => ids.filter((item) => item !== id))}>×</Button></Badge>)}</div>}
        <div className="flex justify-end"><Button size="sm" onClick={() => void createRotation()} disabled={rotationBusy || rotationName.trim().length < 2 || rotationMemberIds.length < 1 || rotationInterval < 60 || rotationInterval > 10080}>{rotationBusy ? "Creating…" : "Create rotation"}</Button></div>
        <div className="space-y-2">{rotations.length === 0 ? <p className="text-xs text-muted-foreground">No on-call rotations configured.</p> : rotations.map((rotation) => <div key={rotation.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 p-2"><div><div className="flex items-center gap-2"><span className="text-sm font-medium">{rotation.name}</span><Badge variant={rotation.enabled ? "secondary" : "outline"}>{rotation.enabled ? "Enabled" : "Disabled"}</Badge></div><p className="text-xs text-muted-foreground">Handoff every {rotation.rotationIntervalMinutes} min · {rotation.members.map((member) => member.name).join(" → ")}</p></div><Button size="sm" variant="outline" onClick={() => void toggleRotation(rotation)}>{rotation.enabled ? "Pause" : "Enable"}</Button></div>)}</div>
      </section>}
      {canManage && <section className="rounded-lg border border-border/70 p-3 space-y-3">
        <div><h3 className="text-sm font-semibold">External notification destinations</h3><p className="text-xs text-muted-foreground">Deliver incident events to signed webhooks, Slack, Discord, Resend email or Twilio SMS. Custom HTTPS endpoints can use a bearer token.</p></div>
        <div className="grid gap-2 sm:grid-cols-2">
          <Input value={destinationName} onChange={(event) => setDestinationName(event.target.value)} placeholder="Destination name" aria-label="Destination name" />
          <Select value={destinationProvider} onValueChange={(value) => setDestinationProvider(value as Destination["provider"])}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="webhook">Signed webhook</SelectItem><SelectItem value="slack">Slack incoming webhook</SelectItem><SelectItem value="discord">Discord webhook</SelectItem><SelectItem value="custom_http">Custom HTTPS API</SelectItem><SelectItem value="email">Email · Resend</SelectItem><SelectItem value="sms">SMS · Twilio</SelectItem></SelectContent></Select>
          {["webhook","slack","discord","custom_http"].includes(destinationProvider) && <Input value={destinationUrl} onChange={(event) => setDestinationUrl(event.target.value)} placeholder="https://…" aria-label="Destination HTTPS URL" className="sm:col-span-2" />}
          {destinationProvider === "custom_http" && <Input type="password" value={destinationBearer} onChange={(event) => setDestinationBearer(event.target.value)} placeholder="Optional bearer token" aria-label="Optional bearer token" className="sm:col-span-2" />}
          {destinationProvider === "email" && <><Input type="password" value={destinationApiKey} onChange={(event) => setDestinationApiKey(event.target.value)} placeholder="Resend API key" aria-label="Resend API key" /><Input value={destinationFrom} onChange={(event) => setDestinationFrom(event.target.value)} placeholder="Verified sender email" aria-label="Verified sender email" /><Input value={destinationTo} onChange={(event) => setDestinationTo(event.target.value)} placeholder="Recipient email" aria-label="Recipient email" /></>}
          {destinationProvider === "sms" && <><Input value={destinationAccountSid} onChange={(event) => setDestinationAccountSid(event.target.value)} placeholder="Twilio Account SID" aria-label="Twilio Account SID" /><Input type="password" value={destinationAuthToken} onChange={(event) => setDestinationAuthToken(event.target.value)} placeholder="Twilio Auth Token" aria-label="Twilio Auth Token" /><Input value={destinationFrom} onChange={(event) => setDestinationFrom(event.target.value)} placeholder="From number (+E.164)" aria-label="From phone number" /><Input value={destinationTo} onChange={(event) => setDestinationTo(event.target.value)} placeholder="To number (+E.164)" aria-label="To phone number" /></>}
        </div>
        <div className="flex justify-end"><Button size="sm" onClick={() => void createDestination()} disabled={destinationBusy || destinationName.trim().length < 2 || (["webhook","slack","discord","custom_http"].includes(destinationProvider) && !destinationUrl.trim()) || (destinationProvider === "email" && (!destinationApiKey || !destinationFrom || !destinationTo)) || (destinationProvider === "sms" && (!destinationAccountSid || !destinationAuthToken || !destinationFrom || !destinationTo))}>{destinationBusy ? "Adding…" : "Add destination"}</Button></div>
        {revealedSecret && <div className="rounded-md border border-border p-3 space-y-2"><p className="text-xs font-medium">Webhook signing secret — shown once</p><code className="block break-all text-xs">{revealedSecret}</code><Button size="sm" variant="outline" onClick={() => void navigator.clipboard.writeText(revealedSecret)}>Copy signing secret</Button></div>}
        <div className="space-y-2">{destinations.length === 0 ? <p className="text-xs text-muted-foreground">No external destinations configured.</p> : destinations.map((destination) => <div key={destination.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 p-2">
          <div className="min-w-0"><div className="flex items-center gap-2"><span className="text-sm font-medium">{destination.name}</span><Badge variant={destination.enabled ? "secondary" : "outline"}>{destination.enabled ? "Enabled" : "Disabled"}</Badge></div><p className="text-xs text-muted-foreground">{destination.provider} · {destination.endpointUrl} · {destination.lastDeliveryStatus ?? "No delivery yet"}</p>
            <details className="mt-1"><summary className="cursor-pointer text-[11px] text-muted-foreground">Event filters ({destination.eventTypes.length})</summary><div className="mt-2 flex flex-wrap gap-1">{INCIDENT_EVENTS.map((event) => <Button key={event.value} size="sm" variant={destination.eventTypes.includes(event.value) ? "secondary" : "outline"} onClick={() => void toggleDestinationEvent(destination, event.value)}>{event.label}</Button>)}</div></details>
          </div>
          <div className="flex gap-1">{destination.enabled && <Button size="sm" variant="outline" onClick={() => void testDestination(destination)}>Test</Button>}{destination.enabled && destination.provider === "webhook" && <Button size="sm" variant="outline" onClick={() => void rotateDestination(destination)}>Rotate secret</Button>}<Button size="sm" variant="outline" onClick={() => void updateDestination(destination, !destination.enabled)}>{destination.enabled ? "Pause" : "Enable"}</Button>{destination.enabled && <Button size="sm" variant="ghost" onClick={() => void disableDestination(destination)}>Disable</Button>}</div>
        </div>)}</div>
        <div className="border-t border-border/60 pt-3 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div><h4 className="text-xs font-semibold">Delivery pipeline</h4><p className="text-[11px] text-muted-foreground">Workspace-scoped queue state and worker lease diagnostics.</p></div>
            <Button size="sm" variant="outline" onClick={() => void refreshDestinations()} disabled={busyDeliveryId !== null}><RefreshCw size={12} /> Refresh queue</Button>
          </div>
          {deliveryHealth && <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
            {[
              { label: "Due now", value: deliveryHealth.due, emphasis: deliveryHealth.due > 0 },
              { label: "Queued", value: deliveryHealth.queued },
              { label: "Retrying", value: deliveryHealth.retrying },
              { label: "In flight", value: deliveryHealth.claimed },
              { label: "Dead letter", value: deliveryHealth.dead_lettered, emphasis: deliveryHealth.dead_lettered > 0 },
              { label: "Expired claims", value: deliveryHealth.expired_claims, emphasis: deliveryHealth.expired_claims > 0 },
              { label: "Abandoned · 1h", value: deliveryHealth.abandoned_last_hour, emphasis: deliveryHealth.abandoned_last_hour > 0 },
              { label: "Succeeded", value: deliveryHealth.succeeded },
            ].map((metric) => <div key={metric.label} className="rounded-md border border-border/60 bg-muted/20 px-2 py-2">
              <div className="text-[10px] text-muted-foreground">{metric.label}</div>
              <div className={`mt-1 text-lg font-semibold tabular-nums ${metric.emphasis ? "text-amber-600 dark:text-amber-400" : ""}`}>{metric.value}</div>
            </div>)}
          </div>}
          {deliveryHealth && <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
            <span>Next scheduled retry: {deliveryHealth.next_or_overdue_at ? new Date(deliveryHealth.next_or_overdue_at).toLocaleString() : "None scheduled"}</span>
            <span>Oldest active claim: {deliveryHealth.oldest_claimed_at ? new Date(deliveryHealth.oldest_claimed_at).toLocaleString() : "None"}</span>
            <span>{deliveryHealth.abandoned_last_24_hours} abandoned attempts in 24h</span>
            <span>Last abandoned: {deliveryHealth.last_abandoned_at ? new Date(deliveryHealth.last_abandoned_at).toLocaleString() : "None"}</span>
            <span>{deliveryHealth.cancelled} cancelled · {deliveryHealth.total} retained deliveries</span>
          </div>}
          <div>
            <h4 className="mb-2 text-xs font-semibold">Recent delivery attempts</h4>
            {deliveries.length === 0 ? <p className="text-xs text-muted-foreground">No outbound attempts yet.</p> : <div className="space-y-2">
              {deliveries.slice(0,12).map((delivery) => {
                const destination = destinations.find((item) => item.id === delivery.destinationId);
                const busy = busyDeliveryId === delivery.id;
                const actions = getIncidentDeliveryOperatorActions(delivery.status, destination?.enabled === true);
                return <div key={delivery.id} className="rounded-md border border-border/60 px-3 py-2">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-medium">{delivery.destinationName || destination?.name || "Destination"}</span>
                        <Badge variant={delivery.status === "succeeded" ? "success" : delivery.status === "dead_lettered" ? "destructive" : delivery.status === "claimed" ? "secondary" : "outline"}>{delivery.status.replace("_"," ")}</Badge>
                        {delivery.lastStatusCode && <span className="text-[10px] text-muted-foreground">HTTP {delivery.lastStatusCode}</span>}
                      </div>
                      <p className="mt-1 break-all text-[11px] text-muted-foreground">{delivery.eventType} · attempt {delivery.attemptCount}/{delivery.maxAttempts} · created {new Date(delivery.createdAt).toLocaleString()}</p>
                      {delivery.status === "retrying" && <p className="mt-1 text-[11px] text-muted-foreground">Scheduled: {new Date(delivery.availableAt).toLocaleString()}{new Date(delivery.availableAt).getTime() <= Date.now() ? " · overdue" : ""}</p>}
                      {delivery.status === "claimed" && delivery.claimedAt && <p className="mt-1 text-[11px] text-muted-foreground">Claimed: {new Date(delivery.claimedAt).toLocaleString()}{Date.now() - new Date(delivery.claimedAt).getTime() > 5 * 60_000 ? " · lease expired; awaiting worker recovery" : ""}</p>}
                      {delivery.lastErrorCode && <p className="mt-1 text-[11px] text-muted-foreground">Last error: {delivery.lastErrorCode}</p>}
                      {delivery.attempts.length > 0 && <details className="mt-2 rounded border border-border/50 px-2 py-1.5">
                        <summary className="cursor-pointer text-[11px] font-medium text-muted-foreground">Attempt history · {delivery.attempts.length}</summary>
                        <ol className="mt-2 space-y-2">
                          {delivery.attempts.map((attempt) => <li key={attempt.id} className="flex flex-wrap items-start justify-between gap-2 border-t border-border/40 pt-2 first:border-0 first:pt-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <Badge variant={attempt.status === "succeeded" ? "success" : attempt.status === "dead_lettered" ? "destructive" : attempt.status === "abandoned" ? "outline" : "secondary"}>{attempt.status.replace("_", " ")}</Badge>
                              <span className="text-[10px] text-muted-foreground">Attempt {attempt.attemptNumber} · retry budget {attempt.budgetAttemptNumber}/{delivery.maxAttempts}</span>
                              {attempt.statusCode && <span className="text-[10px] text-muted-foreground">HTTP {attempt.statusCode}</span>}
                              {attempt.errorCode && <span className="text-[10px] text-muted-foreground">{attempt.errorCode}</span>}
                            </div>
                            <span className="text-[10px] text-muted-foreground">
                              {new Date(attempt.startedAt).toLocaleString()}
                              {attempt.durationMs !== null ? ` · ${attempt.durationMs} ms` : " · still running"}
                            </span>
                          </li>)}
                        </ol>
                        {delivery.attempts.some((attempt) => attempt.status === "abandoned") && <p className="mt-2 text-[10px] text-muted-foreground">An abandoned attempt lost its worker lease before settlement. The remote receiver may or may not have processed that request.</p>}
                      </details>}
                      {delivery.status === "succeeded" && delivery.deliveredAt && <p className="mt-1 text-[11px] text-muted-foreground">Delivered: {new Date(delivery.deliveredAt).toLocaleString()}</p>}
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      {actions.replay && <Button size="sm" variant="outline" disabled={busy} onClick={() => void operateDelivery(delivery, "replay")}>{busy ? "Working…" : "Replay"}</Button>}
                      {actions.retryNow && <Button size="sm" variant="outline" disabled={busy} onClick={() => void operateDelivery(delivery, "retry_now")}>{busy ? "Working…" : "Retry now"}</Button>}
                      {actions.cancel && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void operateDelivery(delivery, "cancel")}>Cancel</Button>}
                      {delivery.status === "dead_lettered" && !destination?.enabled && <span className="text-[10px] text-muted-foreground">Enable destination to replay</span>}
                    </div>
                  </div>
                </div>;
              })}
            </div>}
          </div>
        </div>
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
          {(incident.affectedServices.direct.length > 0 || incident.affectedServices.potentialDownstream.length > 0) && <div className="mt-2 rounded-md border border-border/60 p-2">
            {incident.affectedServices.direct.length > 0 && <div><p className="text-[11px] font-semibold text-muted-foreground">Affected services</p><div className="mt-1 flex flex-wrap gap-1.5">{incident.affectedServices.direct.map((service) => <Badge key={service.id} variant={service.tier === "critical" ? "destructive" : "outline"}>{service.name}{service.ownerName ? " · " + service.ownerName : ""}</Badge>)}</div></div>}
            {incident.affectedServices.potentialDownstream.length > 0 && <div className={incident.affectedServices.direct.length > 0 ? "mt-2" : ""}><p className="text-[11px] font-semibold text-muted-foreground">Potential downstream impact · not confirmed outages</p><div className="mt-1 flex flex-wrap gap-1.5">{incident.affectedServices.potentialDownstream.map((service) => <Badge key={service.id} variant="secondary">{service.name}{service.ownerName ? " · " + service.ownerName : ""}</Badge>)}</div></div>}
          </div>}
          {incident.correlationGroupId && <details className="mt-2 rounded-md border border-border/70 p-3"><summary className="cursor-pointer text-xs font-semibold">Related incidents ({(payload?.incidents ?? []).filter((item) => item.correlationGroupId === incident.correlationGroupId).length})</summary><div className="mt-2 space-y-2">{(payload?.incidents ?? []).filter((item) => item.correlationGroupId === incident.correlationGroupId && item.id !== incident.id).map((related) => <div key={related.id} className="flex flex-wrap items-center justify-between gap-2 text-xs"><span className="font-medium">{related.title}</span><span className="text-muted-foreground">{related.severity} · {related.status} · {related.automationName}</span></div>)}</div></details>}
          {incident.runbookSnapshot?.bodyMarkdown && <details className="mt-2 rounded-md border border-border/70 p-3"><summary className="cursor-pointer text-xs font-semibold">Runbook: {incident.runbookSnapshot.title ?? "Incident instructions"}</summary><pre className="mt-2 whitespace-pre-wrap break-words font-sans text-xs text-muted-foreground">{incident.runbookSnapshot.bodyMarkdown}</pre></details>}
          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span>{incident.automationName}</span><span>{incident.occurrenceCount} observations</span>
            {incident.correlationGroupId && <span>Correlated incident group</span>}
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
