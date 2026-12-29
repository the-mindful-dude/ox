"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Activity, ArrowRight, Bot, Clock3, Copy, History, Pause, Play, Plus, Radio, RefreshCw, RotateCcw, ShieldCheck, Webhook, Workflow, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { MonitorHealthSummary } from "./monitor-health-summary";
import { DispatchLineagePanel } from "./dispatch-lineage-panel";
import { AUTOMATION_TEMPLATES, getAutomationTemplate } from "@/lib/agent/automation-templates";
import { getAutomationAction, listAutomationActions, type AutomationWorkflowStep } from "@/lib/agent/automation-actions";
import { instantToLocalDateTime, localDateTimeToInstant } from "@/lib/agent/automation-schedule";
import { parseMonitorExclusionTerms, serializeMonitorExclusionTerms } from "@/lib/agent/automation-monitor-matching";

type TriggerType = "manual" | "schedule" | "webhook" | "integration_event" | "monitor_condition" | "internal_event";
type Automation = {
  id: string; name: string; description: string; status: "draft" | "active" | "paused" | "archived";
  triggerType: TriggerType; triggerConfig: Record<string, unknown>; autonomy: string;
  currentVersion: number; createdAt: string; updatedAt: string; monitorState?: MonitorState | null; workflow?: { version: 1; steps: AutomationWorkflowStep[] }; allowedActionIds?: string[];
};
type MonitorActivityEvent = { id: string; title: string; runId: number | null; receivedAt: string; cursorReceivedAt: string; status: string; eventType: string; automationVersion: number | null; reason: string | null; sourceId: number | null; externalId: string | null; contentHash: string | null; matched: boolean; ingestion?: { id: number; status: string; itemsFound: number; errorCode: string | null; startedAt: string; finishedAt: string | null; workflowRunId: string | null } | null; correlationId?: string; causationId?: string | null; dispatch?: { id: number; status: string; attemptCount: number; maxAttempts: number; lastErrorCode: string | null; availableAt: string; claimedAt: string | null; dispatchedAt: string | null; deadLetteredAt: string | null; createdAt: string; updatedAt: string; attemptTrajectory?: { sampledAttempts: number; firstAttemptNumber: number | null; lastAttemptNumber: number | null; retryCount: number; succeededCount: number; failedCount: number; abandonedCount: number; inProgressCount: number; totalAttemptDurationMs: number; scheduledBackoffMs: number; observedRetryWaitMs: number; lastFailureCode: string | null; latestOutcome: string | null }; failureAttribution?: { phase: string; summary: string; operatorAction: string } | null; attempts?: Array<{ id: number; number: number; budgetNumber: number; status: string; startedAt: string; completedAt: string | null; durationMs: number | null; errorCode: string | null; failureAttribution?: { phase: string; summary: string; operatorAction: string } | null; workflowRunId: string | null; agentRunId: number | null; retryAvailableAt: string | null }> } | null; execution?: { automationRunId: number; automationRunCreatedAt: string; agentRunId: number; status: string; workflowRunId: string | null; errorCode: string | null; failureAttribution?: { phase: string; summary: string; operatorAction: string } | null; resultSummary: string | null; attemptCount: number; maxAttempts: number; traceId: string; startedAt: string | null; finishedAt: string | null; durationMs: number | null } | null; timeline?: Array<{ key: string; kind: string; label: string; at: string; detail: string | null; durationMs: number | null }> };
type MonitorActivityPage = { events: MonitorActivityEvent[]; nextCursor: { before: string; beforeId: string } | null; hasMore: boolean };
type MonitorState = {
  sourceId: number;
  baselineStatus: "established" | "awaiting_first_scan";
  baselineVersion: number | null;
  baselineCompletedAt: string | null;
  lastSignalAt: string | null;
  quietPeriodMinutes: number;
  quietPeriodEndsAt: string | null;
  observedEntryCount: number;
  baselineEntryCount: number;
  quietPeriodSuppressedCount: number;
  lastObservedAt: string | null;
  lastSuppressedAt: string | null;
  recentSignals: MonitorActivityEvent[];
};
type SignalCounts = Record<string, number>;
type Dispatch = { id: number; automationId: string; automationName: string; automationVersion: number; signalId: string; status: string; held: boolean; handoffReconciliationEligible: boolean; handoffRetryEligible: boolean; recoveryState: string; attemptCount: number; maxAttempts: number; availableAt: string; claimedAt: string | null; lastErrorCode: string | null; createdAt: string; dispatchedAt: string | null; deadLetteredAt: string | null; replayCount: number; lastReplayedAt: string | null; lastReplayActorName: string | null; handoffReconciliationCount: number; lastHandoffReconciledAt: string | null; lastHandoffReconciledBy: string | null; recentAttempts: Array<{ id: number; number: number; budgetNumber: number; status: string; startedAt: string; completedAt: string | null; durationMs: number | null; errorCode: string | null; workflowRunId: string | null; legacyWorkflowLinkReviewEligible: boolean; legacyAgentRunStatus: string | null; legacyAgentRunCreatedAt: string | null; legacyAgentRunStartedAt: string | null; legacyAgentRunFinishedAt: string | null; agentRunId: number | null; retryAvailableAt: string | null }> };
type AutomationRunEvent = { sequence: number; eventType: string; payload: Record<string, unknown> | null; createdAt: string };
type AutomationRunTimelineItem = { key: string; kind: string; label: string; at: string; detail: string | null };
type AutomationRunStep = {
  stepId: string; stepOrder: number; actionId: string; actionVersion: number; actionClass: string;
  inputHash: string; approvalRequired: boolean;
  status: string; attemptCount: number; errorCode: string | null; createdAt: string;
  startedAt: string | null; completedAt: string | null; updatedAt: string;
};
type AutomationRunApproval = {
  stepId: string; actionId: string; decision: "approved" | "rejected";
  expiresAt: string | null; createdAt: string;
};
type AutomationRunCheckpoint = {
  stepId: string; outcome: "succeeded" | "failed"; errorCode: string | null; createdAt: string;
};
type AutomationRun = {
  id: number; agentRunId: number; version: number; status: string; resultSummary: string | null;
  traceContext?: { signalId: string | null; correlationId: string | null; causationId: string | null; dispatchIds: number[]; timings: { signalToQueueMs: number | null; dispatches: Array<{ dispatchId: number; queueWaitMs: number | null; claimToHandoffMs: number | null }>; executionMs: number | null; endToEndMs: number | null }; agentRunId: number; workflowRunId: string | null };
  errorCode: string | null; createdAt: string; startedAt: string | null; finishedAt: string | null;
  events?: AutomationRunEvent[]; timeline?: AutomationRunTimelineItem[];
  steps?: AutomationRunStep[]; approvals?: AutomationRunApproval[]; checkpoints?: AutomationRunCheckpoint[];
};
type MonitorCheck = { id: number; checkedAt: string; conditionMet: boolean; statusCode: number | null; latencyMs: number; errorCode: string | null };
type WorkerAlert = { id: string; alert_key: string; title: string; summary: string; severity: "warning" | "critical"; observed_value: number | string | null; threshold_value: number | string | null; occurrence_count: number; opened_at: string; last_seen_at: string };
type WorkerAlertSweep = {
  status: string; lastStartedAt: string | null; lastFinishedAt: string | null; lastSuccessAt: string | null;
  lastSuccessAgeSeconds: number | null; lastAttemptAgeSeconds: number | null; leaseExpiresAt: string | null;
  lastLeaseExpiredAt: string | null; expectedIntervalSeconds: number; graceSeconds: number;
  lastWorkspaceCount: number; lastOpenedCount: number; lastRecoveredCount: number; lastUpdatedCount: number;
  lastFailedWorkspaceCount: number; consecutiveFailures: number; leaseExpirationsTotal: number; lastErrorCode: string | null;
};
type WorkerHealth = {
  health: { status: string; alertStatus: string; activeAlerts: WorkerAlert[]; expectedIntervalSeconds: number; latestRun: { invokedBy: string; status: string; startedAt: string; durationMs: number | null; failedStages: string[]; stages: Array<{ name: string; status: string; durationMs: number }> } | null; lastSuccessfulAt: string | null };
  alertSweep: WorkerAlertSweep;
  execution: {
    invocations_last_24_hours: number | string; succeeded_last_24_hours: number | string;
    partial_failures_last_24_hours: number | string; failed_last_24_hours: number | string;
    still_running_last_24_hours: number | string; success_rate_percent: number | string;
    p50_duration_ms: number | string | null; p95_duration_ms: number | string | null;
    last_success_at: string | null; last_failure_at: string | null;
  };
  stagePerformance: Array<{ name: string; runs: number; failed: number; average_duration_ms: number | null; p95_duration_ms: number | null }>;
  monitoring: {
    activeMonitors: number; staleMonitors: number; neverChecked: number; oldestStaleAgeSeconds: number;
    staleMonitorDetails: Array<{ id: string; name: string; monitorType: string; lastCheckedAt: string | null; ageSeconds: number | null; staleAfterSeconds: number }>;
    notificationSuppressions: { activeCount: number; workspaceWideCount: number; automationScopedCount: number; notificationSuppressionCount: number; escalationSuppressionCount: number; details: Array<{ id: string; source: string; name: string; reason: string; automationId: string | null; severity: string | null; startsAt: string; endsAt: string; suppressNotifications: boolean; suppressEscalations: boolean }> };
  };
  retention: { retentionDays: number; batchSize: number; expiredCompletedCount: number; oldestExpiredCompletedAt: string | null; oldRunningCount: number };
  queues: {
    dispatch: Record<string, number>;
    steps: Record<string, number>;
    notifications: Record<string, number | string | null>;
    workflowReconciliation: {
      active_runs: number;
      oldest_inspection_age_seconds: number;
      provider_unavailable_last_hour: number;
      provider_not_found_last_hour: number;
      provider_expired_last_hour: number;
      completed_without_agent_result_last_hour: number;
      provider_unresolved_last_hour: number;
      checking_runs: number;
      workflow_link_repairable: number;
      workflow_link_mismatches: number;
    };
  };
};

const triggerLabels: Record<TriggerType, string> = {
  manual: "Manual", schedule: "Schedule", webhook: "Webhook", integration_event: "Integration event",
  monitor_condition: "Monitor condition", internal_event: "Internal event",
};
const triggerIcons: Record<TriggerType, typeof Workflow> = {
  manual: Workflow, schedule: Clock3, webhook: Webhook, integration_event: Radio,
  monitor_condition: Activity, internal_event: Bot,
};

function formatDuration(milliseconds: number | null) {
  if (milliseconds == null) return "—";
  if (milliseconds < 1000) return `${Math.round(milliseconds)}ms`;
  if (milliseconds < 60_000) return `${(milliseconds / 1000).toFixed(1)}s`;
  return `${(milliseconds / 60_000).toFixed(1)}m`;
}

export function AutomationsPage({ role }: { role: string }) {
  const [items, setItems] = useState<Automation[]>([]);
  const [signalCounts, setSignalCounts] = useState<SignalCounts>({});
  const [executionEnabled, setExecutionEnabled] = useState(false);
  const [executionReason, setExecutionReason] = useState("");
  const [workspaceExecutionEnabled, setWorkspaceExecutionEnabled] = useState(true);
  const [workspaceExecutionReason, setWorkspaceExecutionReason] = useState<string | null>(null);
  const [workspaceExecutionUpdatedAt, setWorkspaceExecutionUpdatedAt] = useState<string | null>(null);
  const [workspaceExecutionBusy, setWorkspaceExecutionBusy] = useState(false);
  const [dispatches, setDispatches] = useState<Dispatch[]>([]);
  const [dispatchCounts, setDispatchCounts] = useState<Record<string, number>>({});
  const [dispatchHealth, setDispatchHealth] = useState<{ dueQueued: number; scheduledQueued: number; oldestQueuedAt: string | null; oldestDueAt: string | null; oldestClaimedAt: string | null; oldestDeadLetteredAt: string | null; oldestDueAgeMs: number | null; oldestClaimAgeMs: number | null; oldestDeadLetterAgeMs: number | null }>({ dueQueued: 0, scheduledQueued: 0, oldestQueuedAt: null, oldestDueAt: null, oldestClaimedAt: null, oldestDeadLetteredAt: null, oldestDueAgeMs: null, oldestClaimAgeMs: null, oldestDeadLetterAgeMs: null });
  const [dispatchLoading, setDispatchLoading] = useState(false);
  const [dispatchActionId, setDispatchActionId] = useState<number | null>(null);
  const [expandedLineageDispatchId, setExpandedLineageDispatchId] = useState<number | null>(null);
  const [handoffWorkflowRunIds, setHandoffWorkflowRunIds] = useState<Record<number, string>>({});
  const [legacyWorkflowRunIds, setLegacyWorkflowRunIds] = useState<Record<number, string>>({});
  const [workflowVerifications, setWorkflowVerifications] = useState<Record<number, { status: string; checkedAt: string; workflowRunId: string }>>({});
  const [selectedDispatchIds, setSelectedDispatchIds] = useState<number[]>([]);
  const [bulkReplayBusy, setBulkReplayBusy] = useState(false);
  const [approvalComments, setApprovalComments] = useState<Record<string, string>>({});
  const [approvalActionKey, setApprovalActionKey] = useState<string | null>(null);
  const [workerHealth, setWorkerHealth] = useState<WorkerHealth | null>(null);
  const canOperateQueue = ["owner", "admin"].includes(role);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [filter, setFilter] = useState("all");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingAutomation, setEditingAutomation] = useState<Automation | null>(null);
  const [saving, setSaving] = useState(false);
  const [changingId, setChangingId] = useState<string | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [historyOpenId, setHistoryOpenId] = useState<string | null>(null);
  const [monitorHistoryOpenId, setMonitorHistoryOpenId] = useState<string | null>(null);
  const [expandedMonitorEventId, setExpandedMonitorEventId] = useState<string | null>(null);
  const [monitorActivityByAutomation, setMonitorActivityByAutomation] = useState<Record<string, MonitorActivityPage>>({});
  const [monitorActivityBusyId, setMonitorActivityBusyId] = useState<string | null>(null);
  const [monitorHistoryByAutomation, setMonitorHistoryByAutomation] = useState<Record<string, MonitorCheck[]>>({});
  const [monitorHistoryBusyId, setMonitorHistoryBusyId] = useState<string | null>(null);
  const [webhookOpenId, setWebhookOpenId] = useState<string | null>(null);
  const [webhookEndpoint, setWebhookEndpoint] = useState<{ url: string; revokedAt: string | null; lastReceivedAt: string | null } | null>(null);
  const [webhookSecret, setWebhookSecret] = useState<string | null>(null);
  const [webhookBusy, setWebhookBusy] = useState(false);
  const [historyByAutomation, setHistoryByAutomation] = useState<Record<string, AutomationRun[]>>({});
  const [historyStreamStatus, setHistoryStreamStatus] = useState<"disconnected" | "connecting" | "live" | "reconnecting">("disconnected");
  const [selectedTemplateId, setSelectedTemplateId] = useState("blank");
  const [workflowSteps, setWorkflowSteps] = useState<AutomationWorkflowStep[]>([]);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [triggerType, setTriggerType] = useState<TriggerType>("manual");
  const [autonomy, setAutonomy] = useState("observe");
  const [scheduleMode, setScheduleMode] = useState<"once" | "recurring">("recurring");
  const [scheduleRunAtLocal, setScheduleRunAtLocal] = useState("");
  const [scheduleExpression, setScheduleExpression] = useState("0 9 * * *");
  const [schedulePreset, setSchedulePreset] = useState("daily");
  const [scheduleMissedRunPolicy, setScheduleMissedRunPolicy] = useState<"run_once" | "latest_due_slot" | "skip">("latest_due_slot");
  const [scheduleGracePeriodMinutes, setScheduleGracePeriodMinutes] = useState("1440");
  const [triggerTimezone, setTriggerTimezone] = useState("UTC");
  const [connectorId, setConnectorId] = useState("");
  const [eventTypes, setEventTypes] = useState("");
  const [monitorId, setMonitorId] = useState("");
  const [conditionId, setConditionId] = useState("");
  const [monitorMatchMode, setMonitorMatchMode] = useState<"any" | "all">("any");
  const [monitorExcludedKeywords, setMonitorExcludedKeywords] = useState("");
  const [monitorExcludeMatchMode, setMonitorExcludeMatchMode] = useState<"any" | "all">("any");
  const [monitorBaselineMode, setMonitorBaselineMode] = useState<"suppress_existing" | "emit_existing">("suppress_existing");
  const [monitorQuietPeriodMinutes, setMonitorQuietPeriodMinutes] = useState("0");
  const [monitorMode, setMonitorMode] = useState<"research" | "http" | "dns" | "tls">("research");
  const [dnsRecordTypes, setDnsRecordTypes] = useState("A,AAAA,CNAME");
  const [tlsWarningDays, setTlsWarningDays] = useState("30");
  const [httpMonitorUrl, setHttpMonitorUrl] = useState("");
  const [httpMonitorInterval, setHttpMonitorInterval] = useState("60");
  const [httpExpectedStatus, setHttpExpectedStatus] = useState("200");
  const [httpMaxLatency, setHttpMaxLatency] = useState("");
  const [httpContainsText, setHttpContainsText] = useState("");
  const [httpJsonPath, setHttpJsonPath] = useState("");
  const [httpJsonExpected, setHttpJsonExpected] = useState("");
  const [httpAlertOnChange, setHttpAlertOnChange] = useState(false);
  const [httpFailureThreshold, setHttpFailureThreshold] = useState("1");
  const [httpRecoveryThreshold, setHttpRecoveryThreshold] = useState("1");
  const canManage = ["owner", "admin", "editor"].includes(role);

  const refresh = useCallback(async () => {
    const response = await fetch("/api/automations", { cache: "no-store" });
    const payload = await response.json() as {
      automations?: Automation[]; signalCounts?: SignalCounts;
      execution?: { enabled: boolean; reason: string };
      workspaceControl?: { enabled: boolean; reason: string | null; updatedAt: string | null };
      error?: string;
    };
    if (!response.ok) throw new Error(payload.error || "Unable to load automation definitions.");
    setItems(payload.automations ?? []);
    setMonitorActivityByAutomation({});
    setSignalCounts(payload.signalCounts ?? {});
    setExecutionEnabled(payload.execution?.enabled === true);
    setExecutionReason(payload.execution?.reason ?? "");
    setWorkspaceExecutionEnabled(payload.workspaceControl?.enabled === true);
    setWorkspaceExecutionReason(payload.workspaceControl?.reason ?? null);
    setWorkspaceExecutionUpdatedAt(payload.workspaceControl?.updatedAt ?? null);
    const queueResponse = await fetch("/api/automations/dispatches", { cache: "no-store" });
    if (queueResponse.ok) {
      const queuePayload = await queueResponse.json() as {
        dispatches?: Dispatch[];
        counts?: Record<string, number>;
        queueHealth?: typeof dispatchHealth;
        workspaceControl?: { enabled: boolean; updatedAt: string | null; reason: string | null };
      };
      if (queuePayload.workspaceControl) {
        setWorkspaceExecutionEnabled(queuePayload.workspaceControl.enabled);
        setWorkspaceExecutionReason(queuePayload.workspaceControl.reason);
        setWorkspaceExecutionUpdatedAt(queuePayload.workspaceControl.updatedAt);
      }
      setDispatches(queuePayload.dispatches ?? []);
      setDispatchCounts(queuePayload.counts ?? {});
      setDispatchHealth(queuePayload.queueHealth ?? { dueQueued: 0, scheduledQueued: 0, oldestQueuedAt: null, oldestDueAt: null, oldestClaimedAt: null, oldestDeadLetteredAt: null, oldestDueAgeMs: null, oldestClaimAgeMs: null, oldestDeadLetterAgeMs: null });
    }
    if (canOperateQueue) {
      const healthResponse = await fetch("/api/automations/worker-health", { cache: "no-store" });
      if (healthResponse.ok) setWorkerHealth(await healthResponse.json() as WorkerHealth);
    }
  }, [canOperateQueue]);

  useEffect(() => {
    let alive = true;
    void refresh().catch((cause) => {
      if (alive) setError(cause instanceof Error ? cause.message : "Unable to load automations.");
    }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [refresh]);

  useEffect(() => {
    const automationId = historyOpenId;
    if (!automationId) {
      setHistoryStreamStatus("disconnected");
      return;
    }
    setHistoryStreamStatus("connecting");
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    let refreshing = false;
    let refreshQueued = false;
    const refreshHistory = async () => {
      if (refreshing) { refreshQueued = true; return; }
      refreshing = true;
      try {
        const response = await fetch(`/api/automations/${automationId}/runs`, { cache: "no-store" });
        const payload = await response.json() as { runs?: AutomationRun[]; error?: string };
        if (response.ok) setHistoryByAutomation((current) => ({ ...current, [automationId]: payload.runs ?? [] }));
      } catch {
        // EventSource reconnects independently; retain the last successful snapshot.
      } finally {
        refreshing = false;
        if (refreshQueued) { refreshQueued = false; void refreshHistory(); }
      }
    };
    const scheduleRefresh = () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => { void refreshHistory(); }, 250);
    };
    const stream = new EventSource(`/api/automations/${automationId}/runs/stream`);
    stream.addEventListener("ready", () => { setHistoryStreamStatus("live"); scheduleRefresh(); });
    stream.addEventListener("run_event", scheduleRefresh);
    stream.onopen = () => setHistoryStreamStatus("live");
    stream.onerror = () => setHistoryStreamStatus("reconnecting");
    return () => {
      stream.close();
      if (refreshTimer) clearTimeout(refreshTimer);
    };
  }, [historyOpenId]);

  const visible = useMemo(() => items.filter((item) => filter === "all" || item.status === filter), [items, filter]);
  const activeCount = items.filter((item) => item.status === "active").length;
  const draftCount = items.filter((item) => item.status === "draft").length;
  const signalCount = Object.values(signalCounts).reduce((sum, count) => sum + count, 0);

  async function loadWebhook(item: Automation) {
    setWebhookBusy(true); setWebhookSecret(null); setError('');
    try {
      const response = await fetch('/api/automations/' + item.id + '/webhook', { cache: 'no-store' });
      const payload = await response.json() as { endpoint?: { url: string; revokedAt: string | null; lastReceivedAt: string | null } | null; error?: string };
      if (!response.ok) throw new Error(payload.error || 'Unable to load webhook endpoint.');
      setWebhookEndpoint(payload.endpoint ?? null); setWebhookOpenId(item.id);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to load webhook endpoint.'); }
    finally { setWebhookBusy(false); }
  }
  async function rotateWebhook(item: Automation) {
    setWebhookBusy(true); setError(''); setWebhookSecret(null);
    try {
      const response = await fetch('/api/automations/' + item.id + '/webhook', { method: 'POST' });
      const payload = await response.json() as { endpoint?: { url: string }; signingSecret?: string; error?: string };
      if (!response.ok || !payload.endpoint || !payload.signingSecret) throw new Error(payload.error || 'Unable to provision webhook endpoint.');
      setWebhookEndpoint({ url: payload.endpoint.url, revokedAt: null, lastReceivedAt: null }); setWebhookSecret(payload.signingSecret); setWebhookOpenId(item.id);
      setNotice('Webhook secret created. Copy it now; OX will not display it again.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to provision webhook endpoint.'); }
    finally { setWebhookBusy(false); }
  }
  async function revokeWebhook(item: Automation) {
    setWebhookBusy(true); setError('');
    try {
      const response = await fetch('/api/automations/' + item.id + '/webhook', { method: 'DELETE' });
      const payload = await response.json() as { error?: string };
      if (!response.ok) throw new Error(payload.error || 'Unable to revoke webhook endpoint.');
      setWebhookEndpoint((current) => current ? { ...current, revokedAt: new Date().toISOString() } : null); setWebhookSecret(null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to revoke webhook endpoint.'); }
    finally { setWebhookBusy(false); }
  }
  function applyTemplate(templateId: string) {
    setSelectedTemplateId(templateId);
    if (templateId === "blank") {
      setName(""); setDescription(""); setTriggerType("manual"); setAutonomy("observe"); setWorkflowSteps([]);
      setMonitorMode("research"); setHttpMonitorUrl(""); setHttpMonitorInterval("60");
      setHttpExpectedStatus("200"); setTlsWarningDays("30"); setMonitorId(""); setConditionId("");
      setScheduleMode("recurring"); setScheduleRunAtLocal(""); setScheduleExpression("0 9 * * *");
      setTriggerTimezone("UTC"); setSchedulePreset("daily"); setScheduleMissedRunPolicy("latest_due_slot"); setScheduleGracePeriodMinutes("1440");
      setConnectorId(""); setEventTypes(""); setDnsRecordTypes("A,AAAA,CNAME"); setHttpMaxLatency("");
      setHttpContainsText(""); setHttpJsonPath(""); setHttpJsonExpected(""); setHttpAlertOnChange(false);
      setMonitorExcludedKeywords(""); setMonitorExcludeMatchMode("any"); setMonitorBaselineMode("suppress_existing"); setMonitorQuietPeriodMinutes("0");
      return;
    }
    const template = getAutomationTemplate(templateId);
    if (!template) return;
    setName(template.name); setDescription(template.description); setTriggerType(template.triggerType); setAutonomy(template.autonomy);
    setMonitorMode(template.monitorMode ?? "research"); setHttpMonitorUrl(template.target ?? "");
    setMonitorExcludedKeywords(""); setMonitorExcludeMatchMode("any"); setMonitorBaselineMode("suppress_existing"); setMonitorQuietPeriodMinutes("0");
    setHttpMonitorInterval(String(template.intervalMinutes ?? 60)); setHttpExpectedStatus(String(template.expectedStatus ?? 200));
    setTlsWarningDays(String(template.warningDays ?? 30)); setMonitorId(template.sourceId ?? ""); setConditionId(template.keywords ?? "");
    setScheduleMode("recurring"); setScheduleRunAtLocal("");
    setScheduleExpression(template.scheduleExpression ?? "0 9 * * *"); setTriggerTimezone(template.scheduleTimezone ?? "UTC");
    setScheduleMissedRunPolicy("latest_due_slot"); setScheduleGracePeriodMinutes("1440");
    setEventTypes(template.eventTypes ?? ""); setSchedulePreset(template.scheduleExpression === "0 9 * * 1-5" ? "weekdays" : "custom");
    setNotice("Template applied. Review its settings and required workspace-specific values before saving.");
  }

  function openEditor(item?: Automation) {
    setEditingAutomation(item ?? null);
    setSelectedTemplateId("blank");
    setWorkflowSteps(item?.workflow?.steps ?? []);
    if (!item) { applyTemplate("blank"); }
    else {
      setName(item.name); setDescription(item.description); setTriggerType(item.triggerType); setAutonomy(item.autonomy);
      const config = item.triggerConfig ?? {};
      if (item.triggerType === "schedule") {
        const timezone = String(config.timezone ?? "UTC");
        const mode = config.mode === "once" ? "once" : "recurring";
        setScheduleMode(mode); setScheduleRunAtLocal(typeof config.runAt === "string" ? instantToLocalDateTime(new Date(config.runAt), timezone) : "");
        setScheduleExpression(String(config.expression ?? "0 9 * * *")); setTriggerTimezone(timezone);
        setScheduleMissedRunPolicy(config.missedRunPolicy === "skip" ? "skip" : mode === "once" ? "run_once" : "latest_due_slot");
        setScheduleGracePeriodMinutes(String(config.gracePeriodMinutes ?? (mode === "once" ? 60 : 1440)));
        setSchedulePreset("custom");
      } else if (item.triggerType === "integration_event") {
        setConnectorId(String(config.connectorId ?? "")); setEventTypes(Array.isArray(config.eventTypes) ? config.eventTypes.join(", ") : "");
      } else if (item.triggerType === "internal_event") {
        setEventTypes(Array.isArray(config.eventTypes) ? config.eventTypes.join(", ") : "");
      } else if (item.triggerType === "monitor_condition") {
        const mode = config.monitorType === "http_endpoint" ? "http" : config.monitorType === "dns_records" ? "dns" : config.monitorType === "tls_certificate" ? "tls" : "research";
        setMonitorMode(mode);
        setHttpMonitorUrl(String(config.url ?? config.hostname ?? ""));
        setHttpMonitorInterval(String(config.intervalMinutes ?? 60));
        setHttpExpectedStatus(String(config.expectedStatus ?? 200));
        setTlsWarningDays(String(config.warningDays ?? 30));
        setDnsRecordTypes(Array.isArray(config.recordTypes) ? config.recordTypes.join(",") : "A,AAAA,CNAME");
        setMonitorId(String(config.sourceId ?? ""));
        setConditionId(Array.isArray(config.keywords) ? config.keywords.join(", ") : "");
        setMonitorMatchMode(config.matchMode === "all" ? "all" : "any");
        setMonitorExcludedKeywords(Array.isArray(config.excludeKeywords) ? serializeMonitorExclusionTerms(config.excludeKeywords as string[]) : "");
        setMonitorExcludeMatchMode(config.excludeMatchMode === "all" ? "all" : "any");
        setMonitorBaselineMode(config.baselineMode === "suppress_existing" ? "suppress_existing" : "emit_existing");
        setMonitorQuietPeriodMinutes(String(Number.isSafeInteger(config.quietPeriodMinutes) ? config.quietPeriodMinutes : 0));
        setHttpMaxLatency(String(config.maxLatencyMs ?? ""));
        setHttpContainsText(String(config.containsText ?? ""));
        setHttpJsonPath(String(config.jsonPath ?? "")); setHttpJsonExpected(String(config.jsonExpected ?? ""));
        setHttpAlertOnChange(config.alertOnContentChange === true);
        setHttpFailureThreshold(String(config.failureThreshold ?? 1));
        setHttpRecoveryThreshold(String(config.recoveryThreshold ?? 1));
      }
    }
    setError(""); setDialogOpen(true);
  }

  function addWorkflowStep(actionId: string) {
    const action = getAutomationAction(actionId);
    if (!action || action.status !== "available") return;
    const input = actionId === "research.search_saved_evidence" ? { query: "" }
      : actionId === "research.create_brief" ? { title: "", researchQuestion: "" }
      : actionId === "content.create_draft" ? { platform: "x", body: "" } : {};
    setWorkflowSteps((current) => [...current, {
      id: crypto.randomUUID().replaceAll("-", "").slice(0, 24),
      actionId, actionVersion: action.version, actionClass: action.actionClass,
      input, approvalRequired: action.approvalRequired, timeoutMs: action.timeoutMs,
    }]);
  }
  function updateWorkflowStep(stepId: string, input: Record<string, unknown>) {
    setWorkflowSteps((current) => current.map((step) => step.id === stepId ? { ...step, input: { ...step.input, ...input } } : step));
  }

  async function createAutomation() {
    setSaving(true); setError(""); setNotice("");
    try {
      const eventTypeList = eventTypes.split(",").map((value) => value.trim()).filter(Boolean).slice(0, 20);
      const positiveTerms = conditionId.split(",").map((value) => value.trim()).filter(Boolean);
      const exclusionTerms = parseMonitorExclusionTerms(monitorExcludedKeywords);
      if (triggerType === "monitor_condition" && monitorMode === "research" && positiveTerms.length > 20) {
        throw new Error("Use no more than 20 matching keywords. No terms were discarded.");
      }
      if (triggerType === "monitor_condition" && monitorMode === "research" && exclusionTerms.length > 20) {
        throw new Error("Use no more than 20 exclusion keywords. No terms were discarded.");
      }
      const triggerConfig = triggerType === "schedule" ? (() => {
        const timezone = triggerTimezone.trim();
        const gracePeriodMinutes = Number(scheduleGracePeriodMinutes);
        if (!Number.isInteger(gracePeriodMinutes) || gracePeriodMinutes < 1 || gracePeriodMinutes > 10080) {
          throw new Error("Grace period must be between 1 minute and 7 days.");
        }
        if (scheduleMode === "once") {
          const runAt = localDateTimeToInstant(scheduleRunAtLocal, timezone);
          if (!runAt) throw new Error("Choose a valid local date and time. Times skipped by daylight-saving changes are not valid.");
          if (runAt.getTime() <= Date.now()) throw new Error("The one-time schedule must be in the future.");
          return { mode: "once", runAt: runAt.toISOString(), timezone, missedRunPolicy: scheduleMissedRunPolicy === "skip" ? "skip" : "run_once", gracePeriodMinutes };
        }
        return { mode: "recurring", expression: scheduleExpression.trim(), timezone, missedRunPolicy: scheduleMissedRunPolicy === "skip" ? "skip" : "latest_due_slot", gracePeriodMinutes };
      })()
        : triggerType === "integration_event" ? { connectorId: connectorId.trim(), eventTypes: eventTypeList }
        : triggerType === "monitor_condition" ? monitorMode === "http" ? {
          monitorType: "http_endpoint", url: httpMonitorUrl.trim(), intervalMinutes: Number(httpMonitorInterval),
          expectedStatus: Number(httpExpectedStatus), failureThreshold: Number(httpFailureThreshold), recoveryThreshold: Number(httpRecoveryThreshold), ...(httpMaxLatency.trim() ? { maxLatencyMs: Number(httpMaxLatency) } : {}),
          ...(httpContainsText.trim() ? { containsText: httpContainsText.trim() } : {}), ...(httpJsonPath.trim() && httpJsonExpected.trim() ? { jsonPath: httpJsonPath.trim(), jsonExpected: httpJsonExpected.trim() } : {}), alertOnContentChange: httpAlertOnChange,
        } : monitorMode === "dns" ? { monitorType: "dns_records", hostname: httpMonitorUrl.trim(), recordTypes: dnsRecordTypes.split(",").map((value) => value.trim().toUpperCase()).filter(Boolean), intervalMinutes: Number(httpMonitorInterval), failureThreshold: Number(httpFailureThreshold), recoveryThreshold: Number(httpRecoveryThreshold) }
        : monitorMode === "tls" ? { monitorType: "tls_certificate", hostname: httpMonitorUrl.trim(), warningDays: Number(tlsWarningDays), intervalMinutes: Number(httpMonitorInterval), failureThreshold: Number(httpFailureThreshold), recoveryThreshold: Number(httpRecoveryThreshold) }
        : { sourceId: Number(monitorId), keywords: positiveTerms, matchMode: monitorMatchMode,
          excludeKeywords: exclusionTerms, excludeMatchMode: monitorExcludeMatchMode,
          baselineMode: monitorBaselineMode, quietPeriodMinutes: Number(monitorQuietPeriodMinutes) }
        : triggerType === "internal_event" ? { eventTypes: eventTypeList } : {};
      const response = await fetch("/api/automations", {
        method: editingAutomation ? "PATCH" : "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(editingAutomation
          ? { operation: "update_definition", id: editingAutomation.id, expectedVersion: editingAutomation.currentVersion, name, description, triggerType, triggerConfig, autonomy, workflow: { version: 1, steps: workflowSteps } }
          : { name, description, triggerType, triggerConfig, autonomy, workflow: { version: 1, steps: workflowSteps } }),
      });
      const payload = await response.json() as { automation?: Automation; error?: string };
      if (!response.ok) { if (response.status === 409) await refresh(); throw new Error(payload.error || (editingAutomation ? "Unable to update automation." : "Unable to create automation.")); }
      await refresh();
      setName(""); setDescription(""); setTriggerType("manual"); setAutonomy("observe"); setSelectedTemplateId("blank"); setWorkflowSteps([]); setMonitorMatchMode("any"); setMonitorExcludedKeywords(""); setMonitorExcludeMatchMode("any"); setMonitorBaselineMode("suppress_existing"); setMonitorQuietPeriodMinutes("0");
      setScheduleMode("recurring"); setScheduleRunAtLocal(""); setSchedulePreset("daily"); setScheduleExpression("0 9 * * *");
      setScheduleMissedRunPolicy("latest_due_slot"); setScheduleGracePeriodMinutes("1440"); setTriggerTimezone("UTC"); setConnectorId("");
      setEventTypes(""); setMonitorId(""); setConditionId(""); setHttpMonitorUrl(""); setHttpJsonPath(""); setHttpJsonExpected(""); setDnsRecordTypes("A,AAAA,CNAME"); setTlsWarningDays("30"); setHttpAlertOnChange(false); setMonitorMode("research");
      setDialogOpen(false); setEditingAutomation(null); setNotice(editingAutomation ? "A new immutable automation version was saved." : "Automation definition saved as a draft.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save automation.");
    } finally { setSaving(false); }
  }

  async function loadRunHistory(item: Automation) {
    if (historyOpenId === item.id) { setHistoryOpenId(null); return; }
    setHistoryOpenId(item.id);
    try {
      const response = await fetch(`/api/automations/${item.id}/runs`, { cache: "no-store" });
      const payload = await response.json() as { runs?: AutomationRun[]; error?: string };
      if (!response.ok) throw new Error(payload.error || "Unable to load run history.");
      setHistoryByAutomation((current) => ({ ...current, [item.id]: payload.runs ?? [] }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load run history.");
    }
  }

  async function loadOlderMonitorActivity(item: Automation) {
    const current = monitorActivityByAutomation[item.id];
    const initialEvents = item.monitorState?.recentSignals ?? [];
    const oldestInitialEvent = initialEvents[initialEvents.length - 1];
    const cursor = current ? current.nextCursor : oldestInitialEvent
      ? { before: oldestInitialEvent.cursorReceivedAt, beforeId: oldestInitialEvent.id }
      : null;
    if (monitorActivityBusyId === item.id || current?.hasMore === false) return;

    setMonitorActivityBusyId(item.id);
    setError("");
    try {
      const query = cursor ? `?${new URLSearchParams({ before: cursor.before, beforeId: cursor.beforeId }).toString()}` : "";
      const response = await fetch(`/api/automations/${item.id}/monitor-activity${query}`, { cache: "no-store" });
      const payload = await response.json() as { events?: MonitorActivityEvent[]; nextCursor?: MonitorActivityPage["nextCursor"]; hasMore?: boolean; error?: string };
      if (!response.ok) throw new Error(payload.error || "Unable to load older monitor activity.");
      setMonitorActivityByAutomation((previous) => {
        const existing = previous[item.id];
        const knownIds = new Set([...(existing?.events ?? []), ...initialEvents].map((event) => event.id));
        const appended = (payload.events ?? []).filter((event) => !knownIds.has(event.id));
        return {
          ...previous,
          [item.id]: {
            events: [...(existing?.events ?? []), ...appended],
            nextCursor: payload.nextCursor ?? null,
            hasMore: payload.hasMore === true,
          },
        };
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load older monitor activity.");
    } finally {
      setMonitorActivityBusyId(null);
    }
  }

  async function loadMonitorHistory(item: Automation) {
    if (monitorHistoryOpenId === item.id) { setMonitorHistoryOpenId(null); return; }
    setMonitorHistoryOpenId(item.id); setMonitorHistoryBusyId(item.id); setError("");
    try {
      const response = await fetch("/api/automations/" + item.id + "/monitor-history?days=30&limit=100", { cache: "no-store" });
      const payload = await response.json() as { checks?: MonitorCheck[]; error?: string };
      if (!response.ok) throw new Error(payload.error || "Unable to load monitor history.");
      setMonitorHistoryByAutomation((current) => ({ ...current, [item.id]: payload.checks ?? [] }));
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to load monitor history."); }
    finally { setMonitorHistoryBusyId(null); }
  }
  async function operateDispatch(dispatch: Dispatch, action: "replay" | "cancel") {
    setDispatchActionId(dispatch.id); setError(""); setNotice("");
    try {
      const response = await fetch("/api/automations/dispatches", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: dispatch.id, action }),
      });
      const payload = await response.json() as { error?: string };
      if (!response.ok) throw new Error(payload.error || "Unable to update dispatch.");
      await refresh();
      setNotice(action === "replay" ? "Dispatch replayed." : "Dispatch cancelled.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to update dispatch.");
    } finally { setDispatchActionId(null); }
  }


  async function retryAmbiguousDispatchHandoff(dispatch: Dispatch) {
    setDispatchActionId(dispatch.id); setError(""); setNotice("");
    try {
      const response = await fetch("/api/automations/dispatches", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: dispatch.id, action: "retry_ambiguous_handoff" }),
      });
      const payload = await response.json() as { retry?: { agentRunId: number }; error?: string };
      if (!response.ok || !payload.retry) throw new Error(payload.error || "Unable to authorize the idempotent handoff retry.");
      await refresh();
      setNotice(`Dispatch #${dispatch.id} returned to the queue using existing agent run #${payload.retry.agentRunId}. The same Workflow hook token will recover an accepted run or safely start the handoff within the retention window.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to authorize the idempotent handoff retry.");
    } finally { setDispatchActionId(null); }
  }

  async function reconcileDispatchHandoff(dispatch: Dispatch) {
    const workflowRunId = handoffWorkflowRunIds[dispatch.id]?.trim();
    if (!workflowRunId) {
      setError("Enter the workflow run ID after verifying the existing run in the workflow provider.");
      return;
    }
    setDispatchActionId(dispatch.id); setError(""); setNotice("");
    try {
      const response = await fetch("/api/automations/dispatches", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: dispatch.id, action: "reconcile_handoff", workflowRunId }),
      });
      const payload = await response.json() as { dispatch?: { workflowRunId: string }; error?: string };
      if (!response.ok || !payload.dispatch) {
        throw new Error(payload.error || "Unable to reconcile the workflow handoff.");
      }
      setHandoffWorkflowRunIds((current) => { const next = { ...current }; delete next[dispatch.id]; return next; });
      await refresh();
      setNotice(`Dispatch #${dispatch.id} reconciled to existing workflow run ${payload.dispatch.workflowRunId}. The operator confirmation was recorded in the activity log.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to reconcile the workflow handoff.");
    } finally { setDispatchActionId(null); }
  }

  async function reconcileLegacyDispatchWorkflowLink(dispatch: Dispatch, attempt: Dispatch["recentAttempts"][number]) {
    const workflowRunId = legacyWorkflowRunIds[attempt.id]?.trim();
    if (!workflowRunId) {
      setError("Enter the existing Workflow ID already shown on the linked agent run.");
      return;
    }
    setDispatchActionId(dispatch.id); setError(""); setNotice("");
    try {
      const response = await fetch("/api/automations/dispatches", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: dispatch.id, attemptId: attempt.id, action: "reconcile_legacy_workflow_link", workflowRunId }),
      });
      const payload = await response.json() as { reconciliation?: { workflowRunId: string; providerStatus: string }; error?: string };
      if (!response.ok || !payload.reconciliation) throw new Error(payload.error || "Unable to reconcile the legacy Workflow link.");
      setLegacyWorkflowRunIds((current) => { const next = { ...current }; delete next[attempt.id]; return next; });
      await refresh();
      setNotice(`Legacy attempt #${attempt.number} linked to verified Workflow run ${payload.reconciliation.workflowRunId} (${payload.reconciliation.providerStatus}). No execution was replayed.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to reconcile the legacy Workflow link.");
    } finally { setDispatchActionId(null); }
  }

  async function verifyDispatchWorkflow(dispatch: Dispatch) {
    setDispatchActionId(dispatch.id); setError(""); setNotice("");
    try {
      const response = await fetch("/api/automations/dispatches", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: dispatch.id, action: "verify_workflow" }),
      });
      const payload = await response.json() as { verification?: { status: string; checkedAt: string; workflowRunId: string }; error?: string };
      if (!response.ok || !payload.verification) {
        throw new Error(payload.error || "Unable to verify the workflow provider status.");
      }
      setWorkflowVerifications((current) => ({ ...current, [dispatch.id]: payload.verification! }));
      setNotice(`Provider reports workflow ${payload.verification.workflowRunId} as ${payload.verification.status.replaceAll("_", " ")}.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to verify the workflow provider status.");
    } finally { setDispatchActionId(null); }
  }

  async function replaySelectedDispatches() {
    const ids = [...new Set(selectedDispatchIds)].filter((id) => dispatches.some((dispatch) => dispatch.id === id && dispatch.status === "dead_lettered"));
    if (ids.length === 0) { setSelectedDispatchIds([]); return; }
    setBulkReplayBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/automations/dispatches", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "replay_many", ids }) });
      const payload = await response.json() as { replay?: { count: number }; error?: string };
      if (!response.ok || !payload.replay) throw new Error(payload.error || "Unable to replay the selected dispatches.");
      setSelectedDispatchIds([]); await refresh();
      setNotice(`${payload.replay.count} dead-lettered dispatches returned to the queue. Each replay was recorded in the workspace activity log.`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to replay the selected dispatches."); }
    finally { setBulkReplayBusy(false); }
  }

  function toggleDispatchSelection(id: number) {
    setSelectedDispatchIds((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id]);
  }

  async function decideAutomationStepApproval(
    automationId: string,
    runId: number,
    stepId: string,
    decision: "approved" | "rejected",
  ) {
    const actionKey = `${runId}:${stepId}`;
    setApprovalActionKey(actionKey); setError(""); setNotice("");
    try {
      const response = await fetch(
        `/api/automations/${automationId}/runs/${runId}/steps/${stepId}/approval`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ decision, comment: approvalComments[actionKey]?.trim() || undefined }),
        },
      );
      const payload = await response.json() as { approval?: AutomationRunApproval; error?: string; code?: string };
      if (!response.ok || !payload.approval) {
        throw new Error(payload.error || "Unable to record the approval decision.");
      }
      setApprovalComments((current) => { const next = { ...current }; delete next[actionKey]; return next; });
      const historyResponse = await fetch(`/api/automations/${automationId}/runs`, { cache: "no-store" });
      const historyPayload = await historyResponse.json() as { runs?: AutomationRun[]; error?: string };
      if (!historyResponse.ok) throw new Error(historyPayload.error || "Decision recorded, but run history could not be refreshed.");
      setHistoryByAutomation((current) => ({ ...current, [automationId]: historyPayload.runs ?? [] }));
      setNotice(decision === "approved"
        ? `Step approval recorded for run #${runId}. The worker may resume it when eligible.`
        : `Step rejection recorded for run #${runId}. The workflow will not execute this step.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to record the approval decision.");
    } finally {
      setApprovalActionKey(null);
    }
  }

  async function changeWorkspaceExecution(enabled: boolean) {
    setWorkspaceExecutionBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/automations/execution-control", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled, reason: enabled ? null : "Paused from the Automations workspace control." }),
      });
      const payload = await response.json() as {
        workspaceControl?: { enabled: boolean; reason: string | null; updatedAt: string | null };
        error?: string;
      };
      if (!response.ok || !payload.workspaceControl) {
        throw new Error(payload.error || "Unable to update workspace execution control.");
      }
      setWorkspaceExecutionEnabled(payload.workspaceControl.enabled);
      setWorkspaceExecutionReason(payload.workspaceControl.reason);
      setWorkspaceExecutionUpdatedAt(payload.workspaceControl.updatedAt);
      setNotice(enabled
        ? "Background automation execution resumed. Retained work is eligible for the next worker run."
        : "Background automation execution paused. Queued work is retained; already-running work is not cancelled.");
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to update workspace execution control.");
    } finally {
      setWorkspaceExecutionBusy(false);
    }
  }

  async function runAutomation(item: Automation) {
    setRunningId(item.id); setError(""); setNotice("");
    try {
      const response = await fetch(`/api/automations/${item.id}/runs`, {
        method: "POST",
        headers: { "Idempotency-Key": crypto.randomUUID() },
      });
      const payload = await response.json() as { run?: AutomationRun; error?: string };
      if (!response.ok) throw new Error(payload.error || "Unable to start automation.");
      setNotice(`Run #${payload.run?.id ?? "—"} queued. OX is processing the request.`);
      const historyResponse = await fetch(`/api/automations/${item.id}/runs`, { cache: "no-store" });
      const historyPayload = await historyResponse.json() as { runs?: AutomationRun[] };
      if (historyResponse.ok) setHistoryByAutomation((current) => ({ ...current, [item.id]: historyPayload.runs ?? [] }));
      setHistoryOpenId(item.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to start automation.");
    } finally { setRunningId(null); }
  }

  async function changeStatus(item: Automation, status: Automation["status"]) {
    setChangingId(item.id); setError(""); setNotice("");
    try {
      const response = await fetch("/api/automations", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id, status }),
      });
      const payload = await response.json() as { automation?: Automation; error?: string };
      if (!response.ok) throw new Error(payload.error || "Unable to update automation.");
      await refresh();
      setNotice("Automation definition updated.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to update automation.");
    } finally { setChangingId(null); }
  }

  return <div className="page-stack automation-page">
    <div className="page-intro">
      <div><div className="eyebrow">OPERATIONS / AUTOMATIONS</div>
        <div className="page-title">Work that moves <span className="title-accent">without being asked.</span></div>
        <div className="page-description">Define what OX should watch for, how work should be prepared and which operating boundaries apply.</div>
      </div>
      {canManage && <Button onClick={() => openEditor()}><Plus size={15} /> New automation</Button>}
    </div>

    <div className="automation-metrics">
      <Card><CardContent><span>Definitions</span><strong>{items.length}</strong><small>Saved in this workspace</small></CardContent></Card>
      <Card><CardContent><span>Active definitions</span><strong>{activeCount}</strong><small>Configured as active</small></CardContent></Card>
      <Card><CardContent><span>Drafts</span><strong>{draftCount}</strong><small>Not yet activated</small></CardContent></Card>
      <Card><CardContent><span>Signals received</span><strong>{signalCount}</strong><small>Persisted trigger ledger</small></CardContent></Card>
    </div>

    <Card className="automation-runtime-notice">
      <CardContent><span className="automation-runtime-icon"><ShieldCheck size={17} /></span>
        <div><strong>{!workspaceExecutionEnabled ? "Workspace background execution is paused" : executionEnabled ? "Manual and internal-event runs are available" : "Definitions are available; trigger execution is not enabled"}</strong>
          <p>{!workspaceExecutionEnabled ? "The workspace pause is holding new dispatch, manual-run and workflow-step claims. Queued work is retained. " : executionReason || "No background worker is currently configured for these definitions."} External writes remain unavailable. Definitions can be authored and governed without implying that triggers are being delivered.</p>
        </div>
        <Badge variant="outline">{executionEnabled ? "Event + manual" : "Registry only"}</Badge>
      </CardContent>
    </Card>

    <Card className="automation-execution-control">
      <CardContent>
        <div>
          <strong>Workspace background execution</strong>
          <p>{workspaceExecutionEnabled
            ? "New automation dispatches, manual runs and workflow steps are allowed."
            : "New dispatches, manual runs and workflow steps are paused. Incoming signals and queued dispatches remain stored."}</p>
          {workspaceExecutionReason && !workspaceExecutionEnabled && <small>{workspaceExecutionReason}</small>}
          {workspaceExecutionUpdatedAt && <small>Updated {new Date(workspaceExecutionUpdatedAt).toLocaleString()}</small>}
          <p>Pausing does not cancel workflows or adapter calls that are already running. Use run cancellation separately for in-flight work.</p>
        </div>
        <Badge variant={workspaceExecutionEnabled ? "success" : "warning"}>
          {workspaceExecutionEnabled ? "Execution enabled" : "Execution paused"}
        </Badge>
        {canOperateQueue && <Button size="sm" variant={workspaceExecutionEnabled ? "outline" : "default"}
          disabled={workspaceExecutionBusy || loading}
          onClick={() => void changeWorkspaceExecution(!workspaceExecutionEnabled)}>
          {workspaceExecutionBusy ? "Saving…" : workspaceExecutionEnabled ? <><Pause size={13} /> Pause execution</> : <><Play size={13} /> Resume execution</>}
        </Button>}
      </CardContent>
    </Card>

    {canOperateQueue && <Card className="automation-dispatch-card">
      <CardHeader className="section-card-header">
        <div><CardTitle>Worker health</CardTitle><CardDescription>Scheduler invocation history, execution-stage outcomes and durable queue lag.</CardDescription></div>
        <Badge variant={workerHealth?.health.status === "healthy" ? "success" : workerHealth?.health.status === "running" ? "outline" : "warning"}>{workerHealth?.health.status ?? "unavailable"}</Badge>
      </CardHeader>
      <CardContent>
        {!workerHealth ? <p className="connection-muted">Worker diagnostics are not available yet.</p> : <>
          <div className="automation-dispatch-metrics">
            <div><span>Invocations · 24h</span><strong>{Number(workerHealth.execution.invocations_last_24_hours ?? 0).toLocaleString()}</strong></div>
            <div><span>Success rate · 24h</span><strong>{Number(workerHealth.execution.success_rate_percent ?? 0).toFixed(1)}%</strong></div>
            <div><span>Succeeded</span><strong>{Number(workerHealth.execution.succeeded_last_24_hours ?? 0).toLocaleString()}</strong></div>
            <div><span>Partial failures</span><strong>{Number(workerHealth.execution.partial_failures_last_24_hours ?? 0).toLocaleString()}</strong></div>
            <div><span>Failed</span><strong>{Number(workerHealth.execution.failed_last_24_hours ?? 0).toLocaleString()}</strong></div>
            <div><span>Still running</span><strong>{Number(workerHealth.execution.still_running_last_24_hours ?? 0).toLocaleString()}</strong></div>
            <div><span>P50 duration</span><strong>{workerHealth.execution.p50_duration_ms == null ? "—" : Math.round(Number(workerHealth.execution.p50_duration_ms)).toLocaleString() + "ms"}</strong></div>
            <div><span>P95 duration</span><strong>{workerHealth.execution.p95_duration_ms == null ? "—" : Math.round(Number(workerHealth.execution.p95_duration_ms)).toLocaleString() + "ms"}</strong></div>
          </div>
          <div className="automation-dispatch-list">
            <div className="automation-dispatch-row">
              <div className="automation-dispatch-main">
                <strong>Monitor freshness</strong>
                <span>{workerHealth.monitoring.activeMonitors.toLocaleString()} active · {workerHealth.monitoring.staleMonitors.toLocaleString()} overdue · {workerHealth.monitoring.neverChecked.toLocaleString()} never checked</span>
                <small>Freshness threshold is the greater of twice the configured check interval or twice the scheduler cadence, accounting for the current daily worker schedule.</small>
                {workerHealth.monitoring.oldestStaleAgeSeconds > 0 ? <small>Oldest overdue check: {Math.floor(workerHealth.monitoring.oldestStaleAgeSeconds / 3600)}h {Math.floor((workerHealth.monitoring.oldestStaleAgeSeconds % 3600) / 60)}m</small> : null}
              </div>
              <Badge variant={workerHealth.monitoring.staleMonitors + workerHealth.monitoring.neverChecked > 0 ? "warning" : "success"}>{workerHealth.monitoring.staleMonitors + workerHealth.monitoring.neverChecked > 0 ? "Checks need attention" : "Checks current"}</Badge>
            </div>
            {workerHealth.monitoring.notificationSuppressions.activeCount > 0 ? <div className="automation-dispatch-row">
              <div className="automation-dispatch-main">
                <strong>Active maintenance and alert suppressions</strong>
                <span>{workerHealth.monitoring.notificationSuppressions.activeCount.toLocaleString()} active · {workerHealth.monitoring.notificationSuppressions.workspaceWideCount.toLocaleString()} workspace-wide · {workerHealth.monitoring.notificationSuppressions.automationScopedCount.toLocaleString()} automation-scoped</span>
                <small>{workerHealth.monitoring.notificationSuppressions.notificationSuppressionCount.toLocaleString()} suppress notification delivery · {workerHealth.monitoring.notificationSuppressions.escalationSuppressionCount.toLocaleString()} pause escalation. Monitor checks and incident state transitions continue normally.</small>
              </div>
              <Badge variant="warning">Suppression active</Badge>
            </div> : null}
            {workerHealth.monitoring.notificationSuppressions.details.map((suppression) => <div className="automation-dispatch-row" key={suppression.source + ":" + suppression.id}>
              <div className="automation-dispatch-main">
                <strong>{suppression.name}</strong>
                <span>{suppression.source.replaceAll("_", " ")} · {suppression.automationId ? "Automation-specific" : "Workspace-wide"}{suppression.severity ? " · " + suppression.severity + " only" : ""}</span>
                <small>{suppression.reason || "No reason supplied"} · {suppression.suppressNotifications ? "Notifications paused" : "Notifications continue"} · {suppression.suppressEscalations ? "Escalations paused" : "Escalations continue"} · Ends {new Date(suppression.endsAt).toLocaleString()}</small>
              </div>
              <Badge variant="outline">Quiet period</Badge>
            </div>)}
            {workerHealth.monitoring.staleMonitorDetails.map((monitor) => <div className="automation-dispatch-row" key={monitor.id}>
              <div className="automation-dispatch-main">
                <strong>{monitor.name}</strong>
                <span>{monitor.monitorType.replaceAll("_", " ")} · {monitor.lastCheckedAt ? "Last check " + new Date(monitor.lastCheckedAt).toLocaleString() : "Never checked"}</span>
                <small>{monitor.ageSeconds === null ? "No successful check has been recorded." : "Last check " + Math.floor(monitor.ageSeconds / 3600) + "h " + Math.floor((monitor.ageSeconds % 3600) / 60) + "m ago · stale after " + Math.floor(monitor.staleAfterSeconds / 3600) + "h " + Math.floor((monitor.staleAfterSeconds % 3600) / 60) + "m"}</small>
              </div>
              <Badge variant="warning">{monitor.ageSeconds === null ? "Unobserved" : "Overdue"}</Badge>
            </div>)}
          </div>
          <div className="automation-dispatch-list">
            <div className="automation-dispatch-row">
              <div className="automation-dispatch-main">
                <strong>Execution window · last 24 hours</strong>
                <span>
                  {workerHealth.execution.last_success_at
                    ? `Last successful invocation ${new Date(workerHealth.execution.last_success_at).toLocaleString()}`
                    : "No successful invocation in this window"}
                  {" · "}
                  {workerHealth.execution.last_failure_at
                    ? `Last failed invocation ${new Date(workerHealth.execution.last_failure_at).toLocaleString()}`
                    : "No failed invocation in this window"}
                </span>
                <small>Percentiles use completed invocations with recorded durations. Running invocations are excluded from the success-rate denominator.</small>
              </div>
            </div>
          </div>
          {workerHealth.stagePerformance.length > 0 ? <div className="automation-dispatch-list">
            <div className="automation-dispatch-row">
              <div className="automation-dispatch-main">
                <strong>Stage performance · 24 hours</strong>
                <span>Aggregated from durable worker stage results; stages are ordered by name.</span>
              </div>
              <Badge variant="outline">{workerHealth.stagePerformance.length} stages</Badge>
            </div>
            {workerHealth.stagePerformance.map((stage) => <div className="automation-dispatch-row" key={stage.name}>
              <div className="automation-dispatch-main">
                <strong>{stage.name.replaceAll("_", " ")}</strong>
                <span>{stage.runs.toLocaleString()} runs · {stage.failed.toLocaleString()} failed · {stage.runs > 0 ? ((stage.failed / stage.runs) * 100).toFixed(1) : "0.0"}% failure rate</span>
                <small>Average {stage.average_duration_ms == null ? "—" : Math.round(stage.average_duration_ms).toLocaleString() + "ms"} · P95 {stage.p95_duration_ms == null ? "—" : Math.round(stage.p95_duration_ms).toLocaleString() + "ms"}</small>
              </div>
              <Badge variant={stage.failed > 0 ? "warning" : "success"}>{stage.failed > 0 ? "Failures observed" : "No failures"}</Badge>
            </div>)}
          </div> : <p className="automation-dispatch-empty">Stage performance will appear after the next invocation records stage results.</p>}
          <div className="automation-dispatch-list">
            <div className="automation-dispatch-row">
              <div className="automation-dispatch-main">
                <strong>Invocation retention</strong>
                <span>{workerHealth.retention.expiredCompletedCount.toLocaleString()} expired completed records awaiting cleanup · {workerHealth.retention.oldRunningCount.toLocaleString()} old running records preserved</span>
                <small>{workerHealth.retention.retentionDays}-day retention · {workerHealth.retention.batchSize.toLocaleString()} records maximum per cleanup pass</small>
                {workerHealth.retention.oldestExpiredCompletedAt ? <small>Oldest expired record {new Date(workerHealth.retention.oldestExpiredCompletedAt).toLocaleString()}</small> : null}
              </div>
              <Badge variant={workerHealth.retention.expiredCompletedCount > workerHealth.retention.batchSize ? "warning" : "outline"}>{workerHealth.retention.expiredCompletedCount > workerHealth.retention.batchSize ? "Cleanup backlog" : "Within batch"}</Badge>
            </div>
          </div>
          <div className="automation-dispatch-list">
            <div className="automation-dispatch-row">
              <div className="automation-dispatch-main">
                <strong>Dispatch and workflow-step pressure</strong>
                <span>Dispatches: {workerHealth.queues.dispatch.queued ?? 0} queued · {workerHealth.queues.dispatch.due ?? 0} due · {workerHealth.queues.dispatch.claimed ?? 0} claimed · {workerHealth.queues.dispatch.dead_lettered ?? 0} dead-lettered</span>
                <small>Oldest queued {workerHealth.queues.dispatch.oldest_queued_age_seconds ?? 0}s · oldest due {workerHealth.queues.dispatch.oldest_due_age_seconds ?? 0}s · stale claims {workerHealth.queues.dispatch.stale_claims ?? 0}</small>
                <small>Dispatch claim integrity: {workerHealth.queues.dispatch.claimed_without_started_attempt ?? 0} claimed without a matching started attempt · {workerHealth.queues.dispatch.started_attempts_without_active_claim ?? 0} started attempts without an active claim</small>
                <small>Abandoned dispatch attempts: {workerHealth.queues.dispatch.abandoned_last_hour ?? 0} in the last hour · {workerHealth.queues.dispatch.abandoned_last_24_hours ?? 0} in 24 hours · oldest {workerHealth.queues.dispatch.oldest_abandoned_age_seconds ?? 0}s</small>
                <span>Workflow steps: {workerHealth.queues.steps.pending ?? 0} pending · {workerHealth.queues.steps.running ?? 0} running · {workerHealth.queues.steps.awaiting_approval ?? 0} awaiting approval · {workerHealth.queues.steps.blocked ?? 0} blocked</span>
                <small>Oldest pending {workerHealth.queues.steps.oldest_pending_age_seconds ?? 0}s · expired leases {workerHealth.queues.steps.stale_leases ?? 0} · failed steps {workerHealth.queues.steps.failed ?? 0}</small>
              </div>
              <Badge variant={Number(workerHealth.queues.dispatch.stale_claims ?? 0) > 0 || Number(workerHealth.queues.dispatch.claimed_without_started_attempt ?? 0) > 0 || Number(workerHealth.queues.dispatch.started_attempts_without_active_claim ?? 0) > 0 || Number(workerHealth.queues.steps.stale_leases ?? 0) > 0 || Number(workerHealth.queues.dispatch.dead_lettered ?? 0) > 0 ? "warning" : "outline"}>
                {Number(workerHealth.queues.dispatch.stale_claims ?? 0) > 0 || Number(workerHealth.queues.steps.stale_leases ?? 0) > 0 ? "Lease recovery needed" : Number(workerHealth.queues.dispatch.dead_lettered ?? 0) > 0 ? "Dead letters present" : "Queue state recorded"}
              </Badge>
            </div>
          </div>
          <div className="automation-dispatch-metrics">
            <div><span>Notifications due</span><strong>{workerHealth.queues.notifications.due ?? 0}</strong></div>
            <div><span>Retrying due</span><strong>{workerHealth.queues.notifications.retry_due ?? 0}</strong></div>
            <div><span>Active claims</span><strong>{workerHealth.queues.notifications.claimed ?? 0}</strong></div>
            <div><span>Expired claims</span><strong>{workerHealth.queues.notifications.expired_claims ?? 0}</strong></div>
            <div><span>Dead-lettered</span><strong>{workerHealth.queues.notifications.dead_lettered ?? 0}</strong></div>
            <div><span>Lease exhaustion</span><strong>{workerHealth.queues.notifications.exhausted_worker_leases ?? 0}</strong></div>
            <div><span>Abandoned attempts · 24h</span><strong>{workerHealth.queues.notifications.abandoned_last_24_hours ?? 0}</strong></div>
            <div><span>Claim integrity anomalies</span><strong>{Number(workerHealth.queues.notifications.claimed_without_started_attempt ?? 0) + Number(workerHealth.queues.notifications.started_attempts_without_active_claim ?? 0)}</strong></div>
          </div>
          <div className="automation-dispatch-list">
            <div className="automation-dispatch-row">
              <div className="automation-dispatch-main">
                <strong>Notification attempt integrity</strong>
                <span>{workerHealth.queues.notifications.claimed_without_started_attempt ?? 0} claimed deliveries without a matching started attempt · {workerHealth.queues.notifications.started_attempts_without_active_claim ?? 0} started attempts without a matching active claim</span>
                <small>Abandoned attempts: {workerHealth.queues.notifications.abandoned_last_hour ?? 0} in the last hour · {workerHealth.queues.notifications.abandoned_last_24_hours ?? 0} in 24 hours · oldest abandoned {workerHealth.queues.notifications.oldest_abandoned_age_seconds ?? 0}s</small>
              </div>
              <Badge variant={Number(workerHealth.queues.notifications.claimed_without_started_attempt ?? 0) + Number(workerHealth.queues.notifications.started_attempts_without_active_claim ?? 0) > 0 ? "destructive" : Number(workerHealth.queues.notifications.abandoned_last_24_hours ?? 0) > 0 ? "warning" : "success"}>
                {Number(workerHealth.queues.notifications.claimed_without_started_attempt ?? 0) + Number(workerHealth.queues.notifications.started_attempts_without_active_claim ?? 0) > 0 ? "Integrity mismatch" : Number(workerHealth.queues.notifications.abandoned_last_24_hours ?? 0) > 0 ? "Abandoned attempts recorded" : "Claims consistent"}
              </Badge>
            </div>
          </div>
          <div className="automation-dispatch-list">
            <div className="automation-dispatch-row">
              <div className="automation-dispatch-main">
                <strong>Notification delivery pipeline</strong>
                <span>
                  {workerHealth.queues.notifications.total ?? 0} retained deliveries · {workerHealth.queues.notifications.queued ?? 0} queued · {workerHealth.queues.notifications.retrying ?? 0} retrying · {workerHealth.queues.notifications.succeeded ?? 0} succeeded · {workerHealth.queues.notifications.cancelled ?? 0} cancelled
                </span>
                <small>
                  Oldest waiting {workerHealth.queues.notifications.oldest_waiting_age_seconds ?? 0}s · oldest due {workerHealth.queues.notifications.oldest_due_age_seconds ?? 0}s · oldest claim {workerHealth.queues.notifications.oldest_claim_age_seconds ?? 0}s
                </small>
                <small>
                  {workerHealth.queues.notifications.next_or_overdue_at
                    ? `Next / overdue eligibility ${new Date(String(workerHealth.queues.notifications.next_or_overdue_at)).toLocaleString()}`
                    : "No queued or retrying deliveries"}
                  {" · "}
                  {workerHealth.queues.notifications.oldest_claimed_at
                    ? `Oldest active claim ${new Date(String(workerHealth.queues.notifications.oldest_claimed_at)).toLocaleString()}`
                    : "No active claims"}
                </small>
                <small>
                  {workerHealth.queues.notifications.last_succeeded_at
                    ? `Last success ${new Date(String(workerHealth.queues.notifications.last_succeeded_at)).toLocaleString()}`
                    : "No successful delivery recorded"}
                  {" · "}
                  {workerHealth.queues.notifications.last_dead_lettered_at
                    ? `Last dead-letter ${new Date(String(workerHealth.queues.notifications.last_dead_lettered_at)).toLocaleString()}`
                    : "No dead-letter transition recorded"}
                </small>
              </div>
              <Badge variant={Number(workerHealth.queues.notifications.expired_claims ?? 0) > 0 || Number(workerHealth.queues.notifications.due ?? 0) > 0 || Number(workerHealth.queues.notifications.dead_lettered ?? 0) > 0 ? "warning" : "success"}>
                {Number(workerHealth.queues.notifications.expired_claims ?? 0) > 0 ? "stale claims" : Number(workerHealth.queues.notifications.due ?? 0) > 0 ? "backlog due" : Number(workerHealth.queues.notifications.dead_lettered ?? 0) > 0 ? "dead letters" : "clear"}
              </Badge>
            </div>
          </div>
          <div className="automation-dispatch-list">
            <div className="automation-dispatch-row"><div className="automation-dispatch-main"><strong>Alert evaluation</strong><span>Based on the latest completed worker invocation and this workspace's queue state.</span></div><Badge variant={workerHealth.health.alertStatus === "healthy" ? "success" : workerHealth.health.alertStatus === "unobserved" ? "outline" : "warning"}>{workerHealth.health.alertStatus}</Badge></div>
            <div className="automation-dispatch-row">
              <div className="automation-dispatch-main">
                <strong>Alert reconciliation sweep</strong>
                <span>
                  {workerHealth.alertSweep.lastSuccessAt
                    ? `Last success ${new Date(workerHealth.alertSweep.lastSuccessAt).toLocaleString()}`
                    : "No successful sweep recorded"}
                  {" · "}{workerHealth.alertSweep.lastWorkspaceCount} workspaces checked
                  {" · "}{workerHealth.alertSweep.lastOpenedCount} opened / {workerHealth.alertSweep.lastRecoveredCount} recovered / {workerHealth.alertSweep.lastUpdatedCount} updated
                  {workerHealth.alertSweep.lastFailedWorkspaceCount > 0
                    ? ` · ${workerHealth.alertSweep.lastFailedWorkspaceCount} failed workspaces`
                    : ""}
                </span>
                {workerHealth.alertSweep.consecutiveFailures > 0
                  ? <small>{workerHealth.alertSweep.consecutiveFailures} consecutive failed attempts</small>
                  : null}
                {workerHealth.alertSweep.leaseExpirationsTotal > 0
                  ? <small>{workerHealth.alertSweep.leaseExpirationsTotal} expired sweep leases recorded</small>
                  : null}
              </div>
              <Badge variant={workerHealth.alertSweep.status === "healthy" ? "success" : workerHealth.alertSweep.status === "running" || workerHealth.alertSweep.status === "unobserved" ? "outline" : "destructive"}>
                {workerHealth.alertSweep.status}
              </Badge>
            </div>
            {workerHealth.health.activeAlerts.length === 0 ? <p className="automation-dispatch-empty">No active worker or queue alerts.</p> : workerHealth.health.activeAlerts.map((alert) => <div className="automation-dispatch-row" key={alert.id}><div className="automation-dispatch-main"><strong>{alert.title}</strong><span>{alert.summary}</span><small>Opened {new Date(alert.opened_at).toLocaleString()} · seen {new Date(alert.last_seen_at).toLocaleString()} · occurrence {alert.occurrence_count}</small></div><Badge variant={alert.severity === "critical" ? "destructive" : "warning"}>{alert.severity}</Badge></div>)}
          </div>
          <div className="automation-dispatch-list">
            <div className="automation-dispatch-row"><div className="automation-dispatch-main"><strong>Last invocation</strong><span>{workerHealth.health.latestRun ? workerHealth.health.latestRun.invokedBy.replaceAll("_", " ") + " · " + new Date(workerHealth.health.latestRun.startedAt).toLocaleString() : "No worker invocation has been recorded."}</span></div><Badge variant={workerHealth.health.latestRun?.status === "succeeded" ? "success" : workerHealth.health.latestRun?.status === "partial_failure" || workerHealth.health.latestRun?.status === "failed" ? "destructive" : "outline"}>{workerHealth.health.latestRun?.status ?? "unobserved"}</Badge></div>
            <div className="automation-dispatch-row"><div className="automation-dispatch-main"><strong>Queue age</strong><span>Oldest due dispatch: {workerHealth.queues.dispatch.oldest_due_age_seconds ?? 0}s · oldest pending step: {workerHealth.queues.steps.oldest_pending_age_seconds ?? 0}s</span></div><span className="automation-dispatch-attempts">Expected interval {Math.round(workerHealth.health.expectedIntervalSeconds / 60)} min</span></div>
            <div className="automation-dispatch-row">
              <div className="automation-dispatch-main">
                <strong>Workflow provider reconciliation</strong>
                <span>{Number(workerHealth.queues.workflowReconciliation.active_runs ?? 0).toLocaleString()} active agent Workflows · oldest inspection {Math.floor(Number(workerHealth.queues.workflowReconciliation.oldest_inspection_age_seconds ?? 0) / 60)}m · {Number(workerHealth.queues.workflowReconciliation.provider_unavailable_last_hour ?? 0).toLocaleString()} provider outages in 1h</span>
                <span>{Number(workerHealth.queues.workflowReconciliation.provider_unresolved_last_hour ?? 0).toLocaleString()} unresolved provider observations in 1h: {Number(workerHealth.queues.workflowReconciliation.provider_not_found_last_hour ?? 0).toLocaleString()} missing · {Number(workerHealth.queues.workflowReconciliation.provider_expired_last_hour ?? 0).toLocaleString()} expired · {Number(workerHealth.queues.workflowReconciliation.completed_without_agent_result_last_hour ?? 0).toLocaleString()} completed without agent result</span>
                <span>{Number(workerHealth.queues.workflowReconciliation.workflow_link_repairable ?? 0).toLocaleString()} missing dispatch links · {Number(workerHealth.queues.workflowReconciliation.workflow_link_mismatches ?? 0).toLocaleString()} conflicting Workflow IDs</span>
                {Number(workerHealth.queues.workflowReconciliation.checking_runs ?? 0) > 0
                  ? <small>{Number(workerHealth.queues.workflowReconciliation.checking_runs).toLocaleString()} inspections have remained in checking for more than five minutes.</small>
                  : <small>Provider inspection failures do not change agent execution status; later checks can recover automatically.</small>}
              </div>
              <Badge variant={workerHealth.health.activeAlerts.some((alert) => ["workflow_dispatch_link_mismatch", "workflow_provider_run_unresolved"].includes(alert.alert_key) && alert.severity === "critical") ? "destructive" : workerHealth.health.activeAlerts.some((alert) => ["workflow_reconciliation_backlog", "workflow_provider_unavailable", "workflow_provider_run_unresolved", "workflow_dispatch_link_repair_backlog", "workflow_dispatch_link_mismatch"].includes(alert.alert_key)) ? "warning" : "success"}>
                {workerHealth.health.activeAlerts.some((alert) => alert.alert_key === "workflow_dispatch_link_mismatch") ? "Link conflict" : workerHealth.health.activeAlerts.some((alert) => alert.alert_key === "workflow_provider_run_unresolved") ? "Provider run unresolved" : workerHealth.health.activeAlerts.some((alert) => ["workflow_reconciliation_backlog", "workflow_provider_unavailable", "workflow_dispatch_link_repair_backlog", "workflow_dispatch_link_mismatch"].includes(alert.alert_key)) ? "Alert active" : "Monitored"}
              </Badge>
            </div>
          </div>
          {workerHealth.health.latestRun?.stages.length ? <div className="automation-dispatch-list">{workerHealth.health.latestRun.stages.map((stage) => <div className="automation-dispatch-row" key={stage.name}><div className="automation-dispatch-main"><strong>{stage.name.replaceAll("_", " ")}</strong><span>{stage.durationMs}ms</span></div><Badge variant={stage.status === "succeeded" ? "success" : "destructive"}>{stage.status}</Badge></div>)}</div> : null}
          {workerHealth.health.latestRun?.failedStages.length ? <p className="connection-error">Failed worker stages: {workerHealth.health.latestRun.failedStages.join(", ")}</p> : null}
          <p className="automation-dispatch-footnote">Last successful completion: {workerHealth.health.lastSuccessfulAt ? new Date(workerHealth.health.lastSuccessfulAt).toLocaleString() : "none recorded"}. Invocation health is platform-wide; queue metrics are scoped to this workspace. Alert thresholds default to 15 minutes for due dispatches and 30 minutes for pending steps. Configure AUTOMATION_DISPATCH_QUEUE_AGE_ALERT_SECONDS and AUTOMATION_STEP_QUEUE_AGE_ALERT_SECONDS to match operational SLOs. Worker health uses AUTOMATION_WORKER_EXPECTED_INTERVAL_SECONDS.</p>
          {workerHealth.alertSweep.lastErrorCode ? <p className="connection-error">Alert sweep error: {workerHealth.alertSweep.lastErrorCode}</p> : null}
        </>}
      </CardContent>
    </Card>}

    <Card className="automation-dispatch-card">
      <CardHeader className="section-card-header">
        <div><CardTitle>Event dispatch queue</CardTitle><CardDescription>{workspaceExecutionEnabled
          ? "Internal events matched to active definitions and waiting for durable execution."
          : `${dispatchCounts.held ?? 0} queued or claimed dispatches are held by the workspace pause. They remain persisted and become eligible again after resume.`}</CardDescription></div>
        <Button size="sm" variant="outline" disabled={dispatchLoading} onClick={() => { setDispatchLoading(true); void refresh().catch((cause) => setError(cause instanceof Error ? cause.message : "Unable to refresh the dispatch queue.")).finally(() => setDispatchLoading(false)); }}><RefreshCw size={13} /> Refresh</Button>
      </CardHeader>
      <CardContent>
        <div className="automation-dispatch-metrics">
          {["queued", "held", "claimed", "dispatched", "dead_lettered", "cancelled"].map((status) => <div key={status}><span>{status === "held" ? "held (subset)" : status.replace("_", " ")}</span><strong>{dispatchCounts[status] ?? 0}</strong></div>)}
        </div>
        <div className="grid gap-2 rounded-lg border p-3 text-sm sm:grid-cols-2 xl:grid-cols-4">
          <div><span className="text-muted-foreground">Ready backlog</span><strong className="ml-2">{dispatchHealth.dueQueued}</strong>{dispatchHealth.oldestDueAt && <small className="block text-muted-foreground">Oldest due {new Date(dispatchHealth.oldestDueAt).toLocaleString()}{dispatchHealth.oldestDueAgeMs === null ? "" : ` · waiting ${formatDuration(dispatchHealth.oldestDueAgeMs)}`}</small>}</div>
          <div><span className="text-muted-foreground">Scheduled retries</span><strong className="ml-2">{dispatchHealth.scheduledQueued}</strong>{dispatchHealth.scheduledQueued > 0 && dispatchHealth.oldestQueuedAt && <small className="block text-muted-foreground">Oldest queued {new Date(dispatchHealth.oldestQueuedAt).toLocaleString()}</small>}</div>
          <div><span className="text-muted-foreground">In-flight claims</span><strong className="ml-2">{dispatchCounts.claimed ?? 0}</strong>{dispatchHealth.oldestClaimedAt && <small className="block text-muted-foreground">Oldest claim {new Date(dispatchHealth.oldestClaimedAt).toLocaleString()}{dispatchHealth.oldestClaimAgeMs === null ? "" : ` · in flight ${formatDuration(dispatchHealth.oldestClaimAgeMs)}`}</small>}</div>
          <div><span className="text-muted-foreground">Dead-letter backlog</span><strong className="ml-2">{dispatchCounts.dead_lettered ?? 0}</strong>{dispatchHealth.oldestDeadLetteredAt && <small className="block text-muted-foreground">Oldest failure {new Date(dispatchHealth.oldestDeadLetteredAt).toLocaleString()}{dispatchHealth.oldestDeadLetterAgeMs === null ? "" : ` · unresolved ${formatDuration(dispatchHealth.oldestDeadLetterAgeMs)}`}</small>}</div>
        </div>
        {dispatches.length === 0 ? <p className="automation-dispatch-empty">No internal-event dispatches have been recorded in this workspace.</p> : <>
          {canOperateQueue && dispatches.some((dispatch) => dispatch.status === "dead_lettered") && <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
            <div className="text-sm text-muted-foreground">Select failed dispatches and replay them as one atomic operation. Maximum 25 per batch.</div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="ghost" disabled={bulkReplayBusy} onClick={() => setSelectedDispatchIds(dispatches.filter((dispatch) => dispatch.status === "dead_lettered").slice(0, 25).map((dispatch) => dispatch.id))}>Select dead-lettered</Button>
              <Button size="sm" variant="ghost" disabled={bulkReplayBusy || selectedDispatchIds.length === 0} onClick={() => setSelectedDispatchIds([])}>Clear</Button>
              <Button size="sm" disabled={bulkReplayBusy || selectedDispatchIds.length === 0 || selectedDispatchIds.length > 25} onClick={() => void replaySelectedDispatches()}><RotateCcw size={12} /> {bulkReplayBusy ? "Replaying…" : `Replay selected (${selectedDispatchIds.length})`}</Button>
            </div>
          </div>}
          <div className="automation-dispatch-list">
          {dispatches.map((dispatch) => <div className="space-y-2" key={dispatch.id}>
            <div className="automation-dispatch-row">
            <div className="automation-dispatch-main"><strong>{dispatch.automationName}</strong><span>Dispatch #{dispatch.id} · v{dispatch.automationVersion} · {new Date(dispatch.createdAt).toLocaleString()}</span>{dispatch.lastErrorCode && <small>{dispatch.lastErrorCode}</small>}<small>Recovery state: {dispatch.recoveryState.replaceAll("_", " ")}</small>{dispatch.recentAttempts.length > 0 && <small>Recent attempts: {dispatch.recentAttempts.slice().reverse().map((attempt) => `#${attempt.number} ${attempt.status}${attempt.errorCode ? ` (${attempt.errorCode})` : ""}${attempt.durationMs !== null ? ` · ${Math.round(attempt.durationMs)}ms` : ""}`).join(" → ")}</small>}{dispatch.status === "queued" && <small>{new Date(dispatch.availableAt).getTime() > Date.now() ? `Next retry eligible ${new Date(dispatch.availableAt).toLocaleString()}` : "Eligible for dispatch"}</small>}{dispatch.replayCount > 0 && <small>Replayed {dispatch.replayCount} {dispatch.replayCount === 1 ? "time" : "times"} · latest {dispatch.lastReplayedAt ? new Date(dispatch.lastReplayedAt).toLocaleString() : "timestamp unavailable"}{dispatch.lastReplayActorName ? ` · by ${dispatch.lastReplayActorName}` : ""}</small>}{dispatch.handoffReconciliationCount > 0 && <small>Workflow handoff reconciled {dispatch.handoffReconciliationCount} {dispatch.handoffReconciliationCount === 1 ? "time" : "times"} · latest {dispatch.lastHandoffReconciledAt ? new Date(dispatch.lastHandoffReconciledAt).toLocaleString() : "timestamp unavailable"}{dispatch.lastHandoffReconciledBy ? ` · by ${dispatch.lastHandoffReconciledBy}` : ""}</small>}</div>
            <Badge variant={dispatch.held ? "warning" : dispatch.status === "dispatched" ? "success" : dispatch.status === "dead_lettered" ? "destructive" : "outline"}>{dispatch.held ? "held" : dispatch.status.replaceAll("_", " ")}</Badge>
            <span className="automation-dispatch-attempts">{dispatch.attemptCount}/{dispatch.maxAttempts} attempts</span>
            <Button size="sm" variant={expandedLineageDispatchId === dispatch.id ? "secondary" : "ghost"} aria-expanded={expandedLineageDispatchId === dispatch.id}
              onClick={() => setExpandedLineageDispatchId((current) => current === dispatch.id ? null : dispatch.id)}>
              <History size={12} /> {expandedLineageDispatchId === dispatch.id ? "Hide lineage" : "Investigate"}
            </Button>
            {canOperateQueue && <div className="automation-dispatch-actions">\n              {dispatch.status === "dead_lettered" && <Button size="sm" variant={selectedDispatchIds.includes(dispatch.id) ? "secondary" : "ghost"} disabled={bulkReplayBusy || dispatchActionId === dispatch.id} aria-pressed={selectedDispatchIds.includes(dispatch.id)} onClick={() => toggleDispatchSelection(dispatch.id)}>{selectedDispatchIds.includes(dispatch.id) ? "Selected" : "Select"}</Button>}

              {dispatch.handoffRetryEligible && <div className="flex flex-wrap items-center gap-2 rounded-md border border-dashed p-2">
                <small className="basis-full text-muted-foreground">Retry reuses the existing agent run and deterministic Workflow hook token. Available only within the provider retention safety window; one retry-budget slot is restored and your authorization is audited.</small>
                <Button size="sm" variant="outline" disabled={dispatchActionId === dispatch.id} onClick={() => void retryAmbiguousDispatchHandoff(dispatch)}>
                  {dispatchActionId === dispatch.id ? "Authorizing…" : "Retry existing handoff safely"}
                </Button>
              </div>}
              {dispatch.status === "dead_lettered" && <Button size="sm" variant="outline" disabled={dispatchActionId === dispatch.id} onClick={() => void operateDispatch(dispatch, "replay")}><RotateCcw size={12} /> Replay</Button>}
              {dispatch.recentAttempts.filter((attempt) => attempt.legacyWorkflowLinkReviewEligible && attempt.agentRunId).map((attempt) => <div key={attempt.id} className="flex flex-wrap items-center gap-2 rounded-md border border-dashed p-2">
                <small className="basis-full text-muted-foreground">Legacy attempt #{attempt.number}: provider link timestamp unavailable. Confirm only the exact Workflow ID already persisted on agent run #{attempt.agentRunId}.</small>
                <small className="basis-full text-muted-foreground">
                  Execution context only — not proof of link time: agent run {attempt.legacyAgentRunStatus ?? "unknown"}; created {attempt.legacyAgentRunCreatedAt ? new Date(attempt.legacyAgentRunCreatedAt).toLocaleString() : "unknown"}; started {attempt.legacyAgentRunStartedAt ? new Date(attempt.legacyAgentRunStartedAt).toLocaleString() : "not recorded"}; finished {attempt.legacyAgentRunFinishedAt ? new Date(attempt.legacyAgentRunFinishedAt).toLocaleString() : "not recorded"}.
                </small>
                <Input
                  className="h-8 w-56"
                  aria-label={`Existing Workflow run ID for legacy attempt #${attempt.number}`}
                  placeholder="Existing Workflow run ID"
                  value={legacyWorkflowRunIds[attempt.id] ?? ""}
                  onChange={(event) => setLegacyWorkflowRunIds((current) => ({ ...current, [attempt.id]: event.target.value }))}
                  disabled={dispatchActionId === dispatch.id}
                />
                <Button size="sm" variant="outline" disabled={dispatchActionId === dispatch.id || !legacyWorkflowRunIds[attempt.id]?.trim()} onClick={() => void reconcileLegacyDispatchWorkflowLink(dispatch, attempt)}>
                  {dispatchActionId === dispatch.id ? "Verifying…" : "Verify and link legacy attempt"}
                </Button>
              </div>)}
              {dispatch.recentAttempts.some((attempt) => Boolean(attempt.workflowRunId)) && <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="ghost" disabled={dispatchActionId === dispatch.id} onClick={() => void verifyDispatchWorkflow(dispatch)}>
                  {dispatchActionId === dispatch.id ? "Checking provider…" : "Verify workflow status"}
                </Button>
                {workflowVerifications[dispatch.id] && <small className="text-muted-foreground">
                  Provider: {workflowVerifications[dispatch.id]?.status.replaceAll("_", " ")} · checked {workflowVerifications[dispatch.id]?.checkedAt ? new Date(workflowVerifications[dispatch.id]!.checkedAt).toLocaleTimeString() : "just now"}
                </small>}
              </div>}
              {dispatch.handoffReconciliationEligible && <div className="flex flex-wrap items-center gap-2">
                <Input
                  className="h-8 w-56"
                  aria-label={`Verified workflow run ID for dispatch #${dispatch.id}`}
                  placeholder="Verified workflow run ID"
                  value={handoffWorkflowRunIds[dispatch.id] ?? ""}
                  onChange={(event) => setHandoffWorkflowRunIds((current) => ({ ...current, [dispatch.id]: event.target.value }))}
                  disabled={dispatchActionId === dispatch.id}
                />
                <Button size="sm" variant="outline" disabled={dispatchActionId === dispatch.id || !handoffWorkflowRunIds[dispatch.id]?.trim()} onClick={() => void reconcileDispatchHandoff(dispatch)}>
                  {dispatchActionId === dispatch.id ? "Reconciling…" : "Confirm existing run"}
                </Button>
                <small className="basis-full text-muted-foreground">Use only after verifying that this workflow run already exists and is the execution for this agent run.</small>
              </div>}
              {["queued", "dead_lettered"].includes(dispatch.status) && <Button size="sm" variant="ghost" disabled={dispatchActionId === dispatch.id} onClick={() => void operateDispatch(dispatch, "cancel")}><XCircle size={12} /> Cancel</Button>}
            </div>}
            </div>
            {expandedLineageDispatchId === dispatch.id && <DispatchLineagePanel dispatchId={dispatch.id} />}
          </div>)}
          </div>
        </>}
        <p className="automation-dispatch-footnote">Held is an overlay on queued/claimed work, not a new persisted dispatch status. Schedules, research monitors and internal events are evaluated on the configured daily worker cadence. Signed webhook and integration deliveries also attempt immediate queue dispatch.</p>
      </CardContent>
    </Card>

    {error && <p className="connection-error" role="alert">{error}</p>}
    {notice && <p className="automation-notice" role="status">{notice}</p>}

    <Card>
      <CardHeader className="section-card-header">
        <div><CardTitle>Automation registry</CardTitle><CardDescription>Versioned workspace definitions and their current lifecycle state.</CardDescription></div>
        <Select value={filter} onValueChange={setFilter}>
          <SelectTrigger className="automation-filter"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="all">All definitions</SelectItem><SelectItem value="draft">Draft</SelectItem><SelectItem value="active">Active</SelectItem><SelectItem value="paused">Paused</SelectItem><SelectItem value="archived">Archived</SelectItem></SelectContent>
        </Select>
      </CardHeader>
      <CardContent>
        {loading ? <p className="connection-muted">Loading automation registry…</p> : visible.length === 0
          ? <div className="automation-empty"><span><Workflow size={20} /></span><strong>No automation definitions here yet.</strong><p>Create a definition to establish its trigger, operating mode and policy boundary. Runtime adapters will be enabled as they are implemented and verified.</p>{canManage && <Button variant="outline" onClick={() => setDialogOpen(true)}><Plus size={14} /> Create first automation</Button>}</div>
          : <div className="automation-list">{visible.map((item) => {
            const Icon = triggerIcons[item.triggerType] ?? Workflow;
            return <div className="automation-row" key={item.id}>
              <span className="automation-row-icon"><Icon size={17} /></span>
              <div className="automation-row-main"><div className="automation-row-title"><strong>{item.name}</strong><Badge variant={item.status === "active" ? "success" : "outline"}>{item.status}</Badge></div>
                <p>{item.description || "No description supplied."}</p>
                <div className="automation-row-meta"><span>{triggerLabels[item.triggerType]}</span><span>Version {item.currentVersion}</span><span>{item.autonomy.replaceAll("_", " ")}</span><span>Updated {new Date(item.updatedAt).toLocaleDateString()}</span></div>
                {item.monitorState && <div className="automation-history" aria-label="Research monitor state">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={item.monitorState.baselineStatus === "established" ? "success" : "outline"}>
                      {item.monitorState.baselineStatus === "established" ? `Baseline established · v${item.monitorState.baselineVersion}` : "Awaiting first scan"}
                    </Badge>
                    {item.monitorState.quietPeriodEndsAt && new Date(item.monitorState.quietPeriodEndsAt).getTime() > Date.now()
                      ? <Badge variant="secondary">Quiet until {new Date(item.monitorState.quietPeriodEndsAt).toLocaleString()}</Badge>
                      : <Badge variant="outline">{item.monitorState.quietPeriodMinutes > 0 ? `${item.monitorState.quietPeriodMinutes}m quiet period` : "Quiet period off"}</Badge>}
                  </div>
                  <div className="automation-row-meta">
                    <span>{item.monitorState.observedEntryCount.toLocaleString()} entries scanned</span>
                    <span>{item.monitorState.baselineEntryCount.toLocaleString()} baseline entries suppressed</span>
                    <span>{item.monitorState.quietPeriodSuppressedCount.toLocaleString()} quiet-period suppressions</span>
                    <span>{item.monitorState.lastObservedAt ? `Last scan ${new Date(item.monitorState.lastObservedAt).toLocaleString()}` : "No scan recorded"}</span>
                    <span>{item.monitorState.lastSignalAt ? `Last signal ${new Date(item.monitorState.lastSignalAt).toLocaleString()}` : "No signal emitted"}</span>
                    <span>{item.monitorState.lastSuppressedAt ? `Last suppression ${new Date(item.monitorState.lastSuppressedAt).toLocaleString()}` : "No quiet-period suppression"}</span>
                  </div>
                  <div className="mt-3 space-y-2 border-t pt-3">
                    <p className="text-xs font-medium text-muted-foreground">Recent monitor activity</p>
                    {[...item.monitorState.recentSignals, ...(monitorActivityByAutomation[item.id]?.events ?? [])].length === 0
                      ? <p className="text-xs text-muted-foreground">{monitorActivityByAutomation[item.id]?.hasMore === false ? "No lifecycle events have been recorded yet." : "No activity has been loaded yet."}</p>
                      : [...item.monitorState.recentSignals, ...(monitorActivityByAutomation[item.id]?.events ?? [])].map((signal) => <div key={signal.id} className="rounded-lg border p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                        <span className="min-w-0 flex-1 truncate font-medium">{signal.title}</span>
                        <Badge variant={signal.reason === "quiet_period" ? "secondary" : signal.reason === "baseline" ? "outline" : "success"}>
                          {signal.reason === "baseline" ? "Baseline" : signal.reason === "quiet_period" ? "Suppressed" : "Detected"}
                        </Badge>
                        <span className="text-xs text-muted-foreground">{new Date(signal.receivedAt).toLocaleString()}</span>
                        <Button size="sm" variant="ghost" aria-expanded={expandedMonitorEventId === signal.id}
                          onClick={() => setExpandedMonitorEventId((current) => current === signal.id ? null : signal.id)}>
                          {expandedMonitorEventId === signal.id ? "Hide evidence" : "Inspect event"}
                        </Button>
                      </div>
                      {expandedMonitorEventId === signal.id && <dl className="mt-3 grid gap-2 border-t pt-3 text-xs sm:grid-cols-2">
                        <div><dt className="text-muted-foreground">Event type</dt><dd className="font-mono">{signal.eventType}</dd></div>
                        <div><dt className="text-muted-foreground">Definition version</dt><dd>{signal.automationVersion === null ? "Unavailable" : `v${signal.automationVersion}`}</dd></div>
                        <div><dt className="text-muted-foreground">Signal status</dt><dd>{signal.status}</dd></div>
                        <div><dt className="text-muted-foreground">Research source</dt><dd>{signal.sourceId ?? "Unavailable"}</dd></div>
                        <div><dt className="text-muted-foreground">Ingestion run</dt><dd>{signal.runId ?? "Unavailable"}</dd></div>
                        <div><dt className="text-muted-foreground">External entry ID</dt><dd className="break-all font-mono">{signal.externalId ?? "Unavailable"}</dd></div>
                        <div><dt className="text-muted-foreground">Content fingerprint</dt><dd className="break-all font-mono">{signal.contentHash ?? "Unavailable"}</dd></div>
                        <div><dt className="text-muted-foreground">Condition matched</dt><dd>{signal.matched ? "Yes" : "No"}</dd></div>
                        <div><dt className="text-muted-foreground">Decision reason</dt><dd>{signal.reason ?? (signal.matched ? "Condition matched and emitted" : "Condition did not match")}</dd></div>
                        <div className="sm:col-span-2 rounded-md bg-muted/40 p-2">
                          <dt className="font-medium">Research ingestion</dt>
                          {signal.ingestion ? <dd className="mt-1 space-y-1">
                            <p>Ingestion run #{signal.ingestion.id} · {signal.ingestion.status} · {signal.ingestion.itemsFound} items found</p>
                            {signal.ingestion.errorCode && <p className="text-destructive">Ingestion error: {signal.ingestion.errorCode}</p>}
                            <p className="text-muted-foreground">Started {new Date(signal.ingestion.startedAt).toLocaleString()}{signal.ingestion.finishedAt ? ` · Finished ${new Date(signal.ingestion.finishedAt).toLocaleString()}` : ""}</p>
                            {signal.ingestion.workflowRunId && <p className="break-all font-mono text-muted-foreground">Workflow run: {signal.ingestion.workflowRunId}</p>}
                          </dd> : <dd className="mt-1 text-muted-foreground">{signal.runId ? `Ingestion run #${signal.runId} is not available in this workspace or has been removed.` : "No ingestion run was attached to this lifecycle event."}</dd>}
                        </div>
                        <div><dt className="text-muted-foreground">Correlation ID</dt><dd className="break-all font-mono">{signal.correlationId ?? "Unavailable"}</dd></div>
                        <div><dt className="text-muted-foreground">Causation ID</dt><dd className="break-all font-mono">{signal.causationId ?? "None"}</dd></div>
                        <div className="sm:col-span-2 rounded-md bg-muted/40 p-2">
                          <dt className="font-medium">Automation dispatch</dt>
                          {signal.dispatch ? <dd className="mt-1 space-y-1">
                            <p>Dispatch #{signal.dispatch.id} · {signal.dispatch.status} · {signal.dispatch.attemptCount}/{signal.dispatch.maxAttempts} attempts</p>
                            {signal.dispatch.lastErrorCode && <p className="text-destructive">Last error: {signal.dispatch.lastErrorCode}</p>}
                            <p className="text-muted-foreground">Queued {new Date(signal.dispatch.createdAt).toLocaleString()}{signal.dispatch.claimedAt ? ` · Last claimed ${new Date(signal.dispatch.claimedAt).toLocaleString()}` : ""}{signal.dispatch.dispatchedAt ? ` · Handed off ${new Date(signal.dispatch.dispatchedAt).toLocaleString()}` : ""}{signal.dispatch.deadLetteredAt ? ` · Dead-lettered ${new Date(signal.dispatch.deadLetteredAt).toLocaleString()}` : ""}</p>
                            {signal.dispatch.status === "queued" && <p className="text-muted-foreground">Next eligible attempt: {new Date(signal.dispatch.availableAt).toLocaleString()}</p>}
                            {signal.dispatch.updatedAt !== signal.dispatch.createdAt && <p className="text-muted-foreground">Last dispatch update: {new Date(signal.dispatch.updatedAt).toLocaleString()}</p>}
                            {signal.dispatch.attemptTrajectory && <div className="mt-2 rounded-md border bg-background/60 p-2 text-xs">
                              <p className="font-medium">Retry trajectory{signal.dispatch.attemptTrajectory.lastAttemptNumber !== null && signal.dispatch.attemptTrajectory.lastAttemptNumber > signal.dispatch.attemptTrajectory.sampledAttempts ? " · recent window" : ""}</p>
                              <p className="mt-1 text-muted-foreground">
                                {signal.dispatch.attemptTrajectory.retryCount} retries · {signal.dispatch.attemptTrajectory.succeededCount} succeeded · {signal.dispatch.attemptTrajectory.failedCount} failed · {signal.dispatch.attemptTrajectory.abandonedCount} abandoned · {signal.dispatch.attemptTrajectory.inProgressCount} in progress
                              </p>
                              <p className="text-muted-foreground">
                                {formatDuration(signal.dispatch.attemptTrajectory.totalAttemptDurationMs)} active attempt time · {formatDuration(signal.dispatch.attemptTrajectory.scheduledBackoffMs)} scheduled backoff · {formatDuration(signal.dispatch.attemptTrajectory.observedRetryWaitMs)} waiting after eligibility
                              </p>
                              {signal.dispatch.failureAttribution && <div className="mt-2 border-t pt-2">
                                <p className="font-medium text-destructive">Failure phase: {signal.dispatch.failureAttribution.phase.replaceAll("_", " ")}</p>
                                <p>{signal.dispatch.failureAttribution.summary}</p>
                                <p className="text-muted-foreground">Suggested investigation: {signal.dispatch.failureAttribution.operatorAction}</p>
                              </div>}
                              {signal.dispatch.attemptCount > signal.dispatch.attemptTrajectory.sampledAttempts && <p className="text-muted-foreground">Showing the latest {signal.dispatch.attemptTrajectory.sampledAttempts} of {signal.dispatch.attemptTrajectory.lastAttemptNumber} lifetime attempts.</p>}
                            </div>}
                            {(signal.dispatch.attempts?.length ?? 0) > 0 && <div className="mt-2 border-t pt-2">
                              <p className="font-medium">Delivery attempt history</p>
                              <ol className="mt-1 space-y-2">
                                {(signal.dispatch.attempts ?? []).map((attempt) => <li key={attempt.id} className="rounded-md border bg-background/60 p-2">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span>Attempt {attempt.number} · retry budget {attempt.budgetNumber} · {attempt.status}</span>
                                    <span className="text-muted-foreground">{formatDuration(attempt.durationMs)}</span>
                                  </div>
                                  <p className="text-muted-foreground">Started {new Date(attempt.startedAt).toLocaleString()}{attempt.completedAt ? ` · Finished ${new Date(attempt.completedAt).toLocaleString()}` : " · Still in progress"}</p>
                                  {attempt.errorCode && <div className="text-destructive">
                                    <p>Failure: {attempt.errorCode}{attempt.failureAttribution ? " · " + attempt.failureAttribution.phase.replaceAll("_", " ") : ""}</p>
                                    {attempt.failureAttribution && <p className="text-muted-foreground">{attempt.failureAttribution.summary} {attempt.failureAttribution.operatorAction}</p>}
                                  </div>}
                                  {attempt.agentRunId && <p className="font-mono text-muted-foreground">Agent run: #{attempt.agentRunId}</p>}
                                  {attempt.retryAvailableAt && <p className="text-muted-foreground">Retry scheduled: {new Date(attempt.retryAvailableAt).toLocaleString()}</p>}
                                  {attempt.workflowRunId && <p className="break-all font-mono text-muted-foreground">Workflow: {attempt.workflowRunId}</p>}
                                </li>)}
                              </ol>
                            </div>}
                          </dd> : <dd className="mt-1 text-muted-foreground">{signal.reason === "baseline" ? "No dispatch: this entry established the initial baseline." : signal.reason === "quiet_period" ? "No dispatch: the entry was suppressed by the active quiet period." : signal.status === "ignored" ? "No dispatch: this lifecycle event was intentionally ignored." : "No dispatch record is linked to this event."}</dd>}
                        </div>
                        <div className="sm:col-span-2 rounded-md bg-muted/40 p-2">
                          <dt className="font-medium">Automation execution</dt>
                          {signal.execution ? <dd className="mt-1 space-y-1">
                            <p>Automation run #{signal.execution.automationRunId} · Agent run #{signal.execution.agentRunId} · {signal.execution.status}</p>
                            <p>{signal.execution.attemptCount}/{signal.execution.maxAttempts} agent attempts{signal.execution.durationMs === null ? "" : ` · ${formatDuration(signal.execution.durationMs)} execution time`}</p>
                            <p className="text-muted-foreground">Created {new Date(signal.execution.automationRunCreatedAt).toLocaleString()}{signal.execution.startedAt ? ` · Started ${new Date(signal.execution.startedAt).toLocaleString()}` : ""}{signal.execution.finishedAt ? ` · Finished ${new Date(signal.execution.finishedAt).toLocaleString()}` : ""}</p>
                            {signal.execution.workflowRunId && <p className="break-all font-mono text-muted-foreground">Workflow run: {signal.execution.workflowRunId}</p>}
                            <p className="break-all font-mono text-muted-foreground">Trace ID: {signal.execution.traceId}</p>
                            {signal.execution.resultSummary && <p className="text-muted-foreground">{signal.execution.resultSummary}</p>}
                            {signal.execution.errorCode && <div className="text-destructive">
                              <p>Execution error: {signal.execution.errorCode}{signal.execution.failureAttribution ? " · " + signal.execution.failureAttribution.phase.replaceAll("_", " ") : ""}</p>
                              {signal.execution.failureAttribution && <p className="text-muted-foreground">{signal.execution.failureAttribution.summary} {signal.execution.failureAttribution.operatorAction}</p>}
                            </div>}
                          </dd> : <dd className="mt-1 text-muted-foreground">{signal.dispatch ? "Dispatch has not created an automation execution yet." : "No execution exists because this event has no dispatch."}</dd>}
                        </div>
                        {(signal.timeline?.length ?? 0) > 0 && <div className="sm:col-span-2 rounded-md border p-3">
                          <dt className="font-medium">Unified execution timeline</dt>
                          <dd className="mt-2">
                            <ol className="space-y-2">
                              {signal.timeline?.map((entry) => <li key={entry.key} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 border-l-2 border-muted pl-3">
                                <div className="min-w-0">
                                  <p className="text-sm font-medium capitalize">{entry.label}</p>
                                  {entry.detail && <p className="break-words text-xs text-muted-foreground">{entry.detail}</p>}
                                  <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
                                    {entry.kind}{entry.durationMs === null ? "" : ` · ${formatDuration(entry.durationMs)}`}
                                  </p>
                                </div>
                                <time className="whitespace-nowrap text-xs text-muted-foreground" dateTime={entry.at}>{new Date(entry.at).toLocaleString()}</time>
                              </li>)}
                            </ol>
                          </dd>
                        </div>}
                      </dl>}
                    </div>)}
                    {monitorActivityByAutomation[item.id]?.hasMore !== false && <div className="flex justify-center pt-1">
                      <Button size="sm" variant="outline" disabled={monitorActivityBusyId === item.id}
                        onClick={() => void loadOlderMonitorActivity(item)}>
                        {monitorActivityBusyId === item.id ? "Loading activity…" : item.monitorState.recentSignals.length === 0 && !monitorActivityByAutomation[item.id] ? "Load activity" : "Load older activity"}
                      </Button>
                    </div>}
                  </div>
                </div>}
              </div>
              <div className="automation-row-actions"><Button size="sm" variant="outline" disabled={!canManage || item.status === "archived"} onClick={() => openEditor(item)}>Edit definition</Button>
                {canManage && item.status === "active" && item.triggerType === "manual" && <Button size="sm" disabled={runningId === item.id} onClick={() => void runAutomation(item)}>{runningId === item.id ? "Starting…" : "Run now"} <ArrowRight size={13} /></Button>}
                <Button size="sm" variant="ghost" disabled={runningId === item.id} onClick={() => void loadRunHistory(item)}><History size={13} /> {historyOpenId === item.id ? "Hide runs" : "History"}</Button>
                {item.triggerType === "monitor_condition" && ["http_endpoint", "dns_records", "tls_certificate"].includes(String(item.triggerConfig.monitorType)) && item.status !== "archived" && <Button size="sm" variant="ghost" disabled={monitorHistoryBusyId === item.id} onClick={() => void loadMonitorHistory(item)}><Activity size={13} /> {monitorHistoryOpenId === item.id ? "Hide checks" : "Checks"}</Button>}
                {canOperateQueue && ["webhook", "integration_event"].includes(item.triggerType) && <Button size="sm" variant="outline" disabled={webhookBusy} onClick={() => void loadWebhook(item)}><Webhook size={13} /> Endpoint</Button>}
                {canManage && item.status !== "archived" && <>

                {item.status === "active"
                  ? <Button size="sm" variant="outline" disabled={changingId === item.id} onClick={() => void changeStatus(item, "paused")}><Pause size={13} /> Pause</Button>
                  : <Button size="sm" variant="outline" disabled={changingId === item.id} onClick={() => void changeStatus(item, "active")}><Play size={13} /> Activate</Button>}
                <Button size="sm" variant="ghost" disabled={changingId === item.id} onClick={() => void changeStatus(item, "archived")}>Archive</Button>
                </>}
              </div>
              {webhookOpenId === item.id && <div className="automation-history">
                <div><strong>Signed inbound endpoint</strong><small>HMAC-SHA256 · 5-minute timestamp window · 64 KiB payload limit</small></div>
                {webhookEndpoint ? <><code>{webhookEndpoint.url}</code><Badge variant={webhookEndpoint.revokedAt ? "destructive" : "success"}>{webhookEndpoint.revokedAt ? "Revoked" : "Active"}</Badge>{webhookEndpoint.lastReceivedAt && <small>Last received {new Date(webhookEndpoint.lastReceivedAt).toLocaleString()}</small>}</> : <span>No endpoint provisioned.</span>}
                {webhookSecret && <div><strong>Signing secret — shown once</strong><code>{webhookSecret}</code><Button size="sm" variant="outline" onClick={() => void navigator.clipboard.writeText(webhookSecret)}>Copy secret</Button><small>Store this secret in the sending system. Rotating it invalidates the previous secret.</small></div>}
                <div className="automation-row-actions">{!webhookEndpoint || webhookEndpoint.revokedAt ? <Button size="sm" disabled={webhookBusy} onClick={() => void rotateWebhook(item)}>Generate signing secret</Button> : <Button size="sm" variant="outline" disabled={webhookBusy} onClick={() => void rotateWebhook(item)}>Rotate secret</Button>}{webhookEndpoint && !webhookEndpoint.revokedAt && <Button size="sm" variant="ghost" disabled={webhookBusy} onClick={() => void revokeWebhook(item)}>Revoke</Button>}<Button size="sm" variant="ghost" onClick={() => { setWebhookOpenId(null); setWebhookSecret(null); }}>Close</Button></div>
              </div>}
              {monitorHistoryOpenId === item.id && <div className="automation-history">
                <div><strong>Monitor check history</strong><small>Last 30 days · up to 100 checks · workspace-scoped</small></div>
                <MonitorHealthSummary automationId={item.id} />
                {(monitorHistoryByAutomation[item.id] ?? []).length === 0 ? <span>No monitor checks recorded in this period.</span> : (monitorHistoryByAutomation[item.id] ?? []).map((check) => <div key={check.id}>
                  <span><strong>{check.conditionMet ? "Condition met / unhealthy" : "Condition clear"}</strong><small>{new Date(check.checkedAt).toLocaleString()} · {check.latencyMs} ms{check.statusCode ? " · HTTP " + check.statusCode : ""}</small></span>
                  <Badge variant={check.errorCode ? "destructive" : check.conditionMet ? "secondary" : "success"}>{check.errorCode ?? (check.conditionMet ? "Alert" : "Healthy")}</Badge>
                </div>)}
              </div>}
              {historyOpenId === item.id && <div className="automation-history">
                <div className="flex items-center justify-between gap-2">
                  <small className="text-muted-foreground">Run history · live event updates</small>
                  <Badge variant={historyStreamStatus === "live" ? "success" : "outline"}>
                    {historyStreamStatus === "live" ? "Live" : historyStreamStatus === "reconnecting" ? "Reconnecting" : "Connecting"}
                  </Badge>
                </div>
                {(historyByAutomation[item.id] ?? []).length === 0
                  ? <span>No runs recorded yet.</span>
                  : (historyByAutomation[item.id] ?? []).map((run) => <div key={run.id}>
                    <span><strong>Run #{run.id}</strong><small>Version {run.version} · {new Date(run.createdAt).toLocaleString()}{run.startedAt ? ` · started ${new Date(run.startedAt).toLocaleTimeString()}` : ""}{run.finishedAt ? ` · finished ${new Date(run.finishedAt).toLocaleTimeString()}` : ""}</small></span>
                    <Badge variant={run.status === "succeeded" ? "success" : run.status === "failed" ? "destructive" : "outline"}>{run.status.replaceAll("_", " ")}</Badge>
                    {run.traceContext && <div className="automation-run-trace">
                      <div><small>Correlation</small><code>{run.traceContext.correlationId ?? "Unavailable"}</code></div>
                      <div><small>Causation</small><code>{run.traceContext.causationId ?? "Root event"}</code></div>
                      <div><small>Signal / dispatch</small><code>{run.traceContext.signalId ?? "No signal"}{run.traceContext.dispatchIds.length ? ` · #${run.traceContext.dispatchIds.join(", #")}` : ""}</code></div>
                      <div><small>Agent / workflow</small><code>{run.traceContext.agentRunId}{run.traceContext.workflowRunId ? ` · ${run.traceContext.workflowRunId}` : " · no workflow ID"}</code></div>
                      <div><small>Signal to queue</small><code>{formatDuration(run.traceContext.timings.signalToQueueMs)}</code></div>
                      <div><small>Execution / end-to-end</small><code>{formatDuration(run.traceContext.timings.executionMs)} / {formatDuration(run.traceContext.timings.endToEndMs)}</code></div>
                      {run.traceContext.timings.dispatches.map((timing) => <div key={timing.dispatchId}><small>Dispatch #{timing.dispatchId} · queue / handoff</small><code>{formatDuration(timing.queueWaitMs)} / {formatDuration(timing.claimToHandoffMs)}</code></div>)}
                      <Button type="button" size="sm" variant="ghost" onClick={() => void navigator.clipboard.writeText(JSON.stringify(run.traceContext, null, 2))}><Copy size={12} /> Copy trace context</Button>
                    </div>}
                    {run.resultSummary && <p>{run.resultSummary}</p>}
                    {run.errorCode && <small>{run.errorCode}</small>}
                    {(run.steps ?? []).length > 0 && <div className="automation-run-timeline">
                      <strong>Workflow steps</strong>
                      {run.steps!.map((step) => {
                        const approval = (run.approvals ?? []).find((item) => item.stepId === step.stepId);
                        const checkpoint = (run.checkpoints ?? []).find((item) => item.stepId === step.stepId);
                        return <div key={step.stepId} className="space-y-1">
                          <span className="flex items-center justify-between gap-2">
                            <strong>{step.stepOrder + 1}. {step.actionId}</strong>
                            <Badge variant={step.status === "succeeded" ? "success" : ["failed", "blocked", "cancelled"].includes(step.status) ? "destructive" : "outline"}>{step.status.replaceAll("_", " ")}</Badge>
                          </span>
                          <small>v{step.actionVersion} · {step.actionClass.replaceAll("_", " ")} · attempt {step.attemptCount} · input {step.inputHash.slice(0, 12)}</small>
                          {step.approvalRequired && <small>Approval required{approval ? ` · ${approval.decision}` : ""}</small>}
                          {step.status === "awaiting_approval" && !approval && canOperateQueue && (() => {
                            const actionKey = `${run.id}:${step.stepId}`;
                            const busy = approvalActionKey === actionKey;
                            return <div className="space-y-2 rounded-md border p-3">
                              <p className="text-sm font-medium">Review this exact workflow-step input</p>
                              <p className="text-xs text-muted-foreground">Approval is bound to the immutable run version and input hash. The server enforces requester separation-of-duties and rechecks eligibility when the decision is submitted.</p>
                              <Textarea
                                value={approvalComments[actionKey] ?? ""}
                                onChange={(event) => setApprovalComments((current) => ({ ...current, [actionKey]: event.target.value.slice(0, 2000) }))}
                                placeholder="Optional decision note (max 2,000 characters)"
                                maxLength={2000}
                                rows={2}
                                disabled={busy}
                              />
                              <div className="flex flex-wrap gap-2">
                                <Button type="button" size="sm" disabled={busy} onClick={() => void decideAutomationStepApproval(item.id, run.id, step.stepId, "approved")}>
                                  {busy ? "Saving…" : "Approve step"}
                                </Button>
                                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void decideAutomationStepApproval(item.id, run.id, step.stepId, "rejected")}>
                                  Reject step
                                </Button>
                              </div>
                            </div>;
                          })()}
                          {checkpoint && <small>Checkpoint {checkpoint.outcome}{checkpoint.errorCode ? " · " + checkpoint.errorCode : ""}</small>}
                          {step.errorCode && <small className="text-destructive">{step.errorCode}</small>}
                        </div>;
                      })}
                    </div>}
                    {(run.timeline ?? []).length > 0 && <div className="automation-run-timeline"><strong>Execution timeline</strong>{run.timeline!.map((event) => <div key={event.key}><span><Badge variant="outline">{event.kind}</Badge> {event.label}</span><small>{new Date(event.at).toLocaleString()}{event.detail ? " · " + event.detail : ""}</small></div>)}</div>}
                  </div>)}
              </div>}
            </div>;
          })}</div>}
      </CardContent>
    </Card>

    <div className="automation-bottom-grid">
      <Card><CardHeader><CardTitle>Trigger catalogue</CardTitle><CardDescription>Typed entry points share one normalized signal contract.</CardDescription></CardHeader><CardContent className="automation-catalogue">
        {(["manual", "schedule", "webhook", "integration_event", "monitor_condition", "internal_event"] as TriggerType[]).map((type) => {
          const Icon = triggerIcons[type];
          return <div key={type}><Icon size={15} /><span><strong>{triggerLabels[type]}</strong><small>{type === "manual" ? "Operator-initiated work" : type === "schedule" ? "Time-based recurring work" : type === "webhook" ? "Signed external event intake" : type === "integration_event" ? "Connector-originated changes" : type === "monitor_condition" ? "Thresholds and observed changes" : "Content, research, agent and publishing lifecycle events"}</small></span><Badge variant={type === "manual" || type === "internal_event" || type === "schedule" || type === "webhook" || type === "integration_event" ? "outline" : "secondary"}>{type === "manual" ? "Available" : type === "schedule" ? "Daily worker" : type === "webhook" || type === "integration_event" ? "Signed endpoint" : type === "monitor_condition" ? "Research / HTTPS" : type === "internal_event" ? "Daily dispatch" : "Planned"}</Badge></div>;
        })}
      </CardContent></Card>
      <Card><CardHeader><CardTitle>Execution policy</CardTitle><CardDescription>Autonomy is an explicit permission boundary, not a prompt instruction.</CardDescription></CardHeader><CardContent className="automation-policy-list">
        <div><Badge variant="outline">Observe</Badge><span>Read and report; no writes.</span></div>
        <div><Badge variant="outline">Prepare</Badge><span>Create internal drafts and recommendations.</span></div>
        <div><Badge variant="secondary">Execute approved</Badge><span>Reserved until revision-bound approvals are wired to actions.</span></div>
        <div><Badge variant="secondary">Bounded autonomous</Badge><span>Reserved until reversible action allowlists and limits exist.</span></div>
        <div><Badge variant="secondary">Restricted</Badge><span>Privileged operator only.</span></div>
      </CardContent></Card>
    </div>

    <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
      <DialogContent className="automation-dialog">
        <DialogHeader><DialogTitle>{editingAutomation ? "Edit automation definition" : "Create an automation definition"}</DialogTitle><DialogDescription>{editingAutomation ? `Saving creates version ${(editingAutomation.currentVersion ?? 0) + 1}; existing run snapshots remain unchanged.` : "Start with a narrow purpose and an explicit trigger. New definitions are saved as drafts; no background action is started."}</DialogDescription></DialogHeader>
        <div className="automation-form">
          {!editingAutomation && <><div><Label>Start from a template</Label><Select value={selectedTemplateId} onValueChange={applyTemplate}><SelectTrigger><SelectValue placeholder="Choose a starter or start blank" /></SelectTrigger><SelectContent><SelectItem value="blank">Start from blank</SelectItem>{AUTOMATION_TEMPLATES.map((template) => <SelectItem key={template.id} value={template.id}>{template.title}</SelectItem>)}</SelectContent></Select></div>
          {selectedTemplateId !== "blank" && <p className="automation-form-note">{getAutomationTemplate(selectedTemplateId)?.setupNote}</p>}</>}
          <div><Label htmlFor="automation-name">Name</Label><Input id="automation-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={100} placeholder="e.g. Monitor service availability" /></div>
          <div><Label htmlFor="automation-description">Purpose</Label><Textarea id="automation-description" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={2000} rows={3} placeholder="What should OX observe or prepare, and why?" /></div>
          <div><Label>Trigger type</Label><Select value={triggerType} onValueChange={(value) => setTriggerType(value as TriggerType)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{Object.entries(triggerLabels).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent></Select></div>
          {triggerType === "schedule" && <>
            <div><Label>Schedule type</Label><Select value={scheduleMode} onValueChange={(value) => {
              const mode = value as "once" | "recurring";
              setScheduleMode(mode);
              setScheduleMissedRunPolicy(mode === "once" ? "run_once" : "latest_due_slot");
              setScheduleGracePeriodMinutes(mode === "once" ? "60" : "1440");
            }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="once">One-time schedule</SelectItem><SelectItem value="recurring">Recurring schedule</SelectItem></SelectContent></Select></div>
            {scheduleMode === "once" ? <>
              <div><Label htmlFor="automation-schedule-once">Run at (selected timezone)</Label><Input id="automation-schedule-once" type="datetime-local" value={scheduleRunAtLocal} onChange={(event) => setScheduleRunAtLocal(event.target.value)} /></div>
            </> : <>
              <div><Label>Schedule preset</Label><Select value={schedulePreset} onValueChange={(value) => { setSchedulePreset(value); const expressions: Record<string, string> = { daily: "0 9 * * *", weekdays: "0 9 * * 1-5", weekly: "0 9 * * 1", hourly: "0 * * * *" }; if (expressions[value]) setScheduleExpression(expressions[value]); }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="daily">Daily at 09:00</SelectItem><SelectItem value="weekdays">Weekdays at 09:00</SelectItem><SelectItem value="weekly">Weekly on Monday at 09:00</SelectItem><SelectItem value="hourly">Hourly</SelectItem><SelectItem value="custom">Custom cron expression</SelectItem></SelectContent></Select></div>
              <div><Label htmlFor="automation-schedule">Cron expression</Label><Input id="automation-schedule" value={scheduleExpression} onChange={(event) => { setSchedulePreset("custom"); setScheduleExpression(event.target.value); }} placeholder="0 9 * * *" /></div>
            </>}
            <div><Label htmlFor="automation-timezone">IANA timezone</Label><Input id="automation-timezone" value={triggerTimezone} onChange={(event) => setTriggerTimezone(event.target.value)} placeholder="Africa/Lagos" /></div>
            <div><Label>Missed-run policy</Label><Select value={scheduleMissedRunPolicy} onValueChange={(value) => setScheduleMissedRunPolicy(value as "run_once" | "latest_due_slot" | "skip")}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{scheduleMode === "once" ? <><SelectItem value="run_once">Run once on the next worker tick</SelectItem><SelectItem value="skip">Skip after the grace period</SelectItem></> : <><SelectItem value="latest_due_slot">Queue only the latest due slot</SelectItem><SelectItem value="skip">Skip when the latest slot is too late</SelectItem></>}</SelectContent></Select></div>
            {scheduleMissedRunPolicy === "skip" && <div><Label htmlFor="automation-schedule-grace">Maximum lateness (minutes)</Label><Input id="automation-schedule-grace" type="number" min="1" max="10080" value={scheduleGracePeriodMinutes} onChange={(event) => setScheduleGracePeriodMinutes(event.target.value)} /></div>}
            <p className="automation-form-note">{scheduleMode === "once"
              ? "The selected wall-clock time is converted using this IANA timezone. Ambiguous fall-back times use the earlier occurrence; nonexistent spring-forward times are rejected. Run-once catch-up is evaluated on the next worker tick."
              : "Recurring schedules follow the IANA timezone across daylight-saving changes. The worker queues the latest due occurrence, or records it as missed when it exceeds the configured grace period."} The current worker cadence is daily; use an external higher-frequency scheduler when punctual delivery is required.</p>
          </>}
          {triggerType === "integration_event" && <>
            <div><Label htmlFor="automation-connector">Connector ID</Label><Input id="automation-connector" value={connectorId} onChange={(event) => setConnectorId(event.target.value)} placeholder="Connector identifier" /></div>
            <div><Label htmlFor="automation-events">Event types</Label><Input id="automation-events" value={eventTypes} onChange={(event) => setEventTypes(event.target.value)} placeholder="github.push, github.pull_request" /></div>
            <p className="automation-form-note">For native GitHub webhooks, set Connector ID to <code>github</code> and subscribe to events such as <code>github.push</code>, <code>github.pull_request</code>, <code>github.issues</code> or <code>github.release</code>. Create the automation, provision its webhook endpoint, then add that URL and the one-time signing secret in the GitHub repository Settings → Webhooks. OX verifies GitHub HMAC signature and delivery ID.</p>
          </>}
          {triggerType === "monitor_condition" && <>
            <div><Label>Monitor type</Label><Select value={monitorMode} onValueChange={(value) => setMonitorMode(value as "research" | "http")}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="research">Research source keywords</SelectItem><SelectItem value="http">HTTPS endpoint</SelectItem><SelectItem value="dns">DNS records</SelectItem><SelectItem value="tls">TLS certificate</SelectItem></SelectContent></Select></div>
            {monitorMode === "research" ? <>
              <div><Label htmlFor="automation-monitor">Research source ID</Label><Input id="automation-monitor" inputMode="numeric" value={monitorId} onChange={(event) => setMonitorId(event.target.value)} placeholder="e.g. 12" /></div>
              <div><Label htmlFor="automation-condition">Keywords (comma-separated)</Label><Input id="automation-condition" value={conditionId} onChange={(event) => setConditionId(event.target.value)} placeholder="outage, vulnerability, release" /><Label>Match policy</Label><Select value={monitorMatchMode} onValueChange={(value) => setMonitorMatchMode(value as "any" | "all")}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="any">Any keyword matches</SelectItem><SelectItem value="all">All keywords match</SelectItem></SelectContent></Select></div>
              <div><Label htmlFor="automation-monitor-exclusions">Exclude entries containing (one term per line)</Label><Textarea id="automation-monitor-exclusions" rows={3} value={monitorExcludedKeywords} onChange={(event) => setMonitorExcludedKeywords(event.target.value)} placeholder={"scheduled maintenance\ntest environment"} /><p className="automation-form-note">An entry is ignored when it matches the selected exclusion policy. Exclusions take precedence over positive keyword matches.</p></div>
              <div><Label>Exclusion policy</Label><Select value={monitorExcludeMatchMode} onValueChange={(value) => setMonitorExcludeMatchMode(value as "any" | "all")}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="any">Exclude when any term matches</SelectItem><SelectItem value="all">Exclude only when all terms match</SelectItem></SelectContent></Select></div>
              <div><Label>Initial scan</Label><Select value={monitorBaselineMode} onValueChange={(value) => setMonitorBaselineMode(value as "suppress_existing" | "emit_existing")}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="suppress_existing">Establish baseline without triggering</SelectItem><SelectItem value="emit_existing">Trigger for existing matches</SelectItem></SelectContent></Select><p className="automation-form-note">Baseline is reset when this automation's definition changes.</p></div>
              <div><Label htmlFor="automation-monitor-quiet-period">Quiet period (minutes)</Label><Input id="automation-monitor-quiet-period" type="number" min="0" max="10080" value={monitorQuietPeriodMinutes} onChange={(event) => setMonitorQuietPeriodMinutes(event.target.value)} /><p className="automation-form-note">After a signal, further changed matches from this source are suppressed for this interval. Use 0 to disable.</p></div>
            </> : monitorMode === "dns" || monitorMode === "tls" ? <>
              <div><Label htmlFor="http-monitor-url">Public hostname</Label><Input id="http-monitor-url" value={httpMonitorUrl} onChange={(event) => setHttpMonitorUrl(event.target.value)} placeholder="status.example.com" /></div>
              <div><Label htmlFor="http-monitor-interval">Check interval (minutes)</Label><Input id="http-monitor-interval" type="number" min="5" max="1440" value={httpMonitorInterval} onChange={(event) => setHttpMonitorInterval(event.target.value)} /></div>
              {monitorMode === "dns" ? <div><Label htmlFor="dns-record-types">Record types</Label><Input id="dns-record-types" value={dnsRecordTypes} onChange={(event) => setDnsRecordTypes(event.target.value)} placeholder="A,AAAA,CNAME,MX,TXT" /></div> : <div><Label htmlFor="tls-warning-days">Certificate warning threshold (days)</Label><Input id="tls-warning-days" type="number" min="1" max="365" value={tlsWarningDays} onChange={(event) => setTlsWarningDays(event.target.value)} /></div>}
              <div className="grid grid-cols-2 gap-3"><div><Label htmlFor="dns-tls-failure-threshold">Failures before incident</Label><Input id="dns-tls-failure-threshold" type="number" min="1" max="10" value={httpFailureThreshold} onChange={(event) => setHttpFailureThreshold(event.target.value)} /></div><div><Label htmlFor="dns-tls-recovery-threshold">Healthy checks before recovery</Label><Input id="dns-tls-recovery-threshold" type="number" min="1" max="10" value={httpRecoveryThreshold} onChange={(event) => setHttpRecoveryThreshold(event.target.value)} /></div></div><p className="automation-form-note">Consecutive failed probes open incidents; consecutive healthy probes resolve them. DNS record-change events remain independent of health incidents. Public hostnames only, standard HTTPS port. The current worker runs daily unless an external scheduler is configured.</p>
            </> : <>
              <div><Label htmlFor="http-monitor-url">HTTPS endpoint URL</Label><Input id="http-monitor-url" type="url" value={httpMonitorUrl} onChange={(event) => setHttpMonitorUrl(event.target.value)} placeholder="https://status.example.com/health" /></div>
              <div className="grid grid-cols-2 gap-3"><div><Label htmlFor="http-monitor-interval">Check interval (minutes)</Label><Input id="http-monitor-interval" type="number" min="5" max="1440" value={httpMonitorInterval} onChange={(event) => setHttpMonitorInterval(event.target.value)} /></div><div><Label htmlFor="http-monitor-status">Expected HTTP status</Label><Input id="http-monitor-status" type="number" min="100" max="599" value={httpExpectedStatus} onChange={(event) => setHttpExpectedStatus(event.target.value)} /></div></div>
              <div className="grid grid-cols-2 gap-3"><div><Label htmlFor="http-monitor-latency">Maximum latency (ms, optional)</Label><Input id="http-monitor-latency" type="number" min="100" max="30000" value={httpMaxLatency} onChange={(event) => setHttpMaxLatency(event.target.value)} placeholder="e.g. 2000" /></div><div><Label htmlFor="http-monitor-text">Required response text (optional)</Label><Input id="http-monitor-text" value={httpContainsText} onChange={(event) => setHttpContainsText(event.target.value)} placeholder="healthy" /></div></div>
              <div className="grid grid-cols-2 gap-3"><div><Label htmlFor="http-json-path">JSONPath (optional)</Label><Input id="http-json-path" value={httpJsonPath} onChange={(event) => setHttpJsonPath(event.target.value)} placeholder="$.status" /></div><div><Label htmlFor="http-json-expected">Expected JSON value</Label><Input id="http-json-expected" value={httpJsonExpected} onChange={(event) => setHttpJsonExpected(event.target.value)} placeholder='"healthy"' /></div></div><div className="grid grid-cols-2 gap-3"><div><Label htmlFor="http-failure-threshold">Failures before incident</Label><Input id="http-failure-threshold" type="number" min="1" max="10" value={httpFailureThreshold} onChange={(event) => setHttpFailureThreshold(event.target.value)} /></div><div><Label htmlFor="http-recovery-threshold">Healthy checks before recovery</Label><Input id="http-recovery-threshold" type="number" min="1" max="10" value={httpRecoveryThreshold} onChange={(event) => setHttpRecoveryThreshold(event.target.value)} /></div></div><div className="flex items-center"><Button type="button" size="sm" variant={httpAlertOnChange ? "secondary" : "outline"} aria-pressed={httpAlertOnChange} onClick={() => setHttpAlertOnChange((current) => !current)}>Alert when response content changes: {httpAlertOnChange ? "On" : "Off"}</Button></div><p className="automation-form-note">Hysteresis uses consecutive checks. A failed check increments the failure streak and resets recovery; a healthy check does the reverse. Existing monitors default to one check for both transitions.</p>
              <p className="automation-form-note">HTTPS only. OX blocks private, loopback and link-local destinations, resolves and pins public DNS addresses, refuses redirects, limits response bodies to 64 KiB and applies a 5-second timeout. Minimum interval is 5 minutes when a higher-frequency worker is configured; the current Vercel cron runs daily.</p>
            </>}
          </>}
          {triggerType === "internal_event" && <><div><Label htmlFor="automation-internal-events">Event types</Label><Input id="automation-internal-events" value={eventTypes} onChange={(event) => setEventTypes(event.target.value)} placeholder="content.created, content.approved, research.ingested, publishing.succeeded" /></div><p className="automation-form-note">Connected events are emitted by content, research, agent and publishing operations. Queue processing currently runs on the daily schedule.</p></>}
          {triggerType === "webhook" && <p className="automation-form-note">After saving and activating the definition, use its Endpoint action to generate a one-time signing secret. Signed requests are dispatched immediately when accepted.</p>}
          <section className="space-y-3 rounded-lg border p-3">
            <div><Label>Workflow steps</Label><p className="automation-form-note">Compose a versioned workflow from the typed action catalog. These definitions are saved for review; execution adapters are not enabled yet.</p></div>
            {workflowSteps.length === 0 && <p className="text-sm text-muted-foreground">No steps configured. Add an action to define the workflow.</p>}
            {workflowSteps.map((step, index) => {
              const action = getAutomationAction(step.actionId);
              return <div key={step.id} className="space-y-2 rounded-md border p-3">
                <div className="flex items-center justify-between gap-2"><div><strong className="text-sm">{index + 1}. {action?.title ?? step.actionId}</strong><p className="text-xs text-muted-foreground">{action?.actionClass.replaceAll("_", " ")} · {action?.timeoutMs ?? step.timeoutMs} ms · {action?.runtimeReady ? "Runtime available" : "Definition only"}</p></div><Button type="button" size="sm" variant="ghost" onClick={() => setWorkflowSteps((current) => current.filter((item) => item.id !== step.id))}>Remove</Button></div>
                {step.actionId === "research.search_saved_evidence" && <div><Label>Search query</Label><Input value={String(step.input.query ?? "")} onChange={(event) => updateWorkflowStep(step.id, { query: event.target.value })} placeholder="e.g. security release" /></div>}
                {step.actionId === "research.create_brief" && <><div><Label>Brief title</Label><Input value={String(step.input.title ?? "")} onChange={(event) => updateWorkflowStep(step.id, { title: event.target.value })} /></div><div><Label>Research question</Label><Textarea value={String(step.input.researchQuestion ?? "")} onChange={(event) => updateWorkflowStep(step.id, { researchQuestion: event.target.value })} rows={2} /></div></>}
                {step.actionId === "content.create_draft" && <><div><Label>Platform</Label><Select value={String(step.input.platform ?? "x")} onValueChange={(value) => updateWorkflowStep(step.id, { platform: value })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="x">X</SelectItem><SelectItem value="linkedin">LinkedIn</SelectItem><SelectItem value="facebook_page">Facebook Page</SelectItem><SelectItem value="daily_dev">daily.dev</SelectItem></SelectContent></Select></div><div><Label>Draft body</Label><Textarea value={String(step.input.body ?? "")} onChange={(event) => updateWorkflowStep(step.id, { body: event.target.value })} rows={3} /></div></>}
              </div>;
            })}
            <div className="flex flex-wrap gap-2">{listAutomationActions().filter((action) => action.status === "available").map((action) => <Button key={action.id} type="button" size="sm" variant="outline" disabled={!action.allowedAutonomy.includes(autonomy as "observe" | "prepare")} onClick={() => addWorkflowStep(action.id)}>Add {action.title}</Button>)}</div>
            <p className="automation-form-note">External publishing is reserved and excluded. Current action definitions are not dispatched; the existing agent runner remains separately restricted to observe/prepare tools.</p>
          </section>
          <div><Label>Autonomy mode</Label><Select value={autonomy} onValueChange={setAutonomy}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="observe">Observe — read and report</SelectItem><SelectItem value="prepare">Prepare — create internal work</SelectItem></SelectContent></Select></div>
          <p className="automation-form-note">External writes and autonomous execution are unavailable. Trigger configuration and workflow steps can be added in a later editor revision.</p>
        </div>
        <div className="automation-dialog-footer"><Button variant="outline" onClick={() => { setDialogOpen(false); setEditingAutomation(null); }} disabled={saving}>Cancel</Button><Button onClick={() => void createAutomation()} disabled={saving || name.trim().length < 2}>{saving ? "Saving…" : editingAutomation ? "Save new version" : "Save draft"} <ArrowRight size={14} /></Button></div>
      </DialogContent>
    </Dialog>
  </div>;
}
