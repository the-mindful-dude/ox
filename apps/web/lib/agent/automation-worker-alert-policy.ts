export const DEFAULT_DISPATCH_QUEUE_AGE_SECONDS = 900;
export const DEFAULT_STEP_QUEUE_AGE_SECONDS = 1800;
export const DEFAULT_DEAD_LETTER_ALERT_THRESHOLD = 1;
export const DEFAULT_NOTIFICATION_QUEUE_AGE_SECONDS = 900;
export const DEFAULT_NOTIFICATION_DEAD_LETTER_ALERT_THRESHOLD = 1;
export const DEFAULT_NOTIFICATION_ABANDONED_ATTEMPT_ALERT_THRESHOLD = 1;
export const DEFAULT_DISPATCH_ABANDONED_ATTEMPT_ALERT_THRESHOLD = 1;
export const DEFAULT_WORKFLOW_RECONCILIATION_AGE_SECONDS = 900;
export const DEFAULT_WORKFLOW_PROVIDER_UNAVAILABLE_THRESHOLD = 3;
export const DEFAULT_WORKFLOW_PROVIDER_UNRESOLVED_THRESHOLD = 1;
export const MIN_QUEUE_AGE_THRESHOLD_SECONDS = 60;
export const MAX_QUEUE_AGE_THRESHOLD_SECONDS = 604800;
export const MAX_DEAD_LETTER_ALERT_THRESHOLD = 10000;

function boundedInteger(value: string | undefined, fallback: number, min: number, max: number) {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

export function getAutomationWorkerAlertPolicy(env: Record<string, string | undefined> = process.env) {
  return {
    dispatchQueueAgeSeconds: boundedInteger(env.AUTOMATION_DISPATCH_QUEUE_AGE_ALERT_SECONDS, DEFAULT_DISPATCH_QUEUE_AGE_SECONDS, MIN_QUEUE_AGE_THRESHOLD_SECONDS, MAX_QUEUE_AGE_THRESHOLD_SECONDS),
    stepQueueAgeSeconds: boundedInteger(env.AUTOMATION_STEP_QUEUE_AGE_ALERT_SECONDS, DEFAULT_STEP_QUEUE_AGE_SECONDS, MIN_QUEUE_AGE_THRESHOLD_SECONDS, MAX_QUEUE_AGE_THRESHOLD_SECONDS),
    deadLetterThreshold: boundedInteger(env.AUTOMATION_DISPATCH_DEAD_LETTER_ALERT_THRESHOLD, DEFAULT_DEAD_LETTER_ALERT_THRESHOLD, 1, MAX_DEAD_LETTER_ALERT_THRESHOLD),
    notificationQueueAgeSeconds: boundedInteger(env.INCIDENT_NOTIFICATION_QUEUE_AGE_ALERT_SECONDS, DEFAULT_NOTIFICATION_QUEUE_AGE_SECONDS, MIN_QUEUE_AGE_THRESHOLD_SECONDS, MAX_QUEUE_AGE_THRESHOLD_SECONDS),
    notificationDeadLetterThreshold: boundedInteger(env.INCIDENT_NOTIFICATION_DEAD_LETTER_ALERT_THRESHOLD, DEFAULT_NOTIFICATION_DEAD_LETTER_ALERT_THRESHOLD, 1, MAX_DEAD_LETTER_ALERT_THRESHOLD),
    notificationAbandonedAttemptThreshold: boundedInteger(env.INCIDENT_NOTIFICATION_ABANDONED_ATTEMPT_ALERT_THRESHOLD, DEFAULT_NOTIFICATION_ABANDONED_ATTEMPT_ALERT_THRESHOLD, 1, MAX_DEAD_LETTER_ALERT_THRESHOLD),
    dispatchAbandonedAttemptThreshold: boundedInteger(env.AUTOMATION_DISPATCH_ABANDONED_ATTEMPT_ALERT_THRESHOLD, DEFAULT_DISPATCH_ABANDONED_ATTEMPT_ALERT_THRESHOLD, 1, MAX_DEAD_LETTER_ALERT_THRESHOLD),
    workflowReconciliationAgeSeconds: boundedInteger(env.AUTOMATION_WORKFLOW_RECONCILIATION_AGE_ALERT_SECONDS, DEFAULT_WORKFLOW_RECONCILIATION_AGE_SECONDS, MIN_QUEUE_AGE_THRESHOLD_SECONDS, MAX_QUEUE_AGE_THRESHOLD_SECONDS),
    workflowProviderUnavailableThreshold: boundedInteger(env.AUTOMATION_WORKFLOW_PROVIDER_UNAVAILABLE_ALERT_THRESHOLD, DEFAULT_WORKFLOW_PROVIDER_UNAVAILABLE_THRESHOLD, 1, MAX_DEAD_LETTER_ALERT_THRESHOLD),
    workflowProviderUnresolvedThreshold: boundedInteger(env.AUTOMATION_WORKFLOW_PROVIDER_UNRESOLVED_ALERT_THRESHOLD, DEFAULT_WORKFLOW_PROVIDER_UNRESOLVED_THRESHOLD, 1, MAX_DEAD_LETTER_ALERT_THRESHOLD),
    workspaceBatchSize: 100,
  } as const;
}

export type AutomationWorkerAlertSignal = {
  key: string;
  title: string;
  summary: string;
  severity: "warning" | "critical";
  observedValue: number | null;
  thresholdValue: number | null;
  metadata: Record<string, unknown>;
};

export function deriveAutomationWorkerAlertSignals(input: {
  workerStatus: string;
  dispatch: Record<string, number>;
  steps: Record<string, number>;
  notifications?: Record<string, number | string | null>;
  workflowReconciliation?: {
    activeRuns: number;
    oldestInspectionAgeSeconds: number;
    providerUnavailableLastHour: number;
    providerNotFoundLastHour?: number;
    providerExpiredLastHour?: number;
    completedWithoutAgentResultLastHour?: number;
    providerUnresolvedLastHour?: number;
    checkingRuns: number;
    workflowLinkRepairable?: number;
    workflowLinkMismatches?: number;
  };
  monitoring?: {
    staleMonitors: number;
    oldestStaleAgeSeconds: number;
    staleMonitorDetails: Array<{ id: string; name: string; monitorType: string; lastCheckedAt: string | null; ageSeconds: number | null; staleAfterSeconds: number }>;
  };
  policy: ReturnType<typeof getAutomationWorkerAlertPolicy>;
}): AutomationWorkerAlertSignal[] {
  const signals: AutomationWorkerAlertSignal[] = [];
  const dispatchDue = Number(input.dispatch.due ?? 0);
  const dispatchAge = Number(input.dispatch.oldest_due_age_seconds ?? 0);
  const stepPending = Number(input.steps.pending ?? 0);
  const stepAge = Number(input.steps.oldest_pending_age_seconds ?? 0);
  const staleClaims = Number(input.dispatch.stale_claims ?? 0);
  const expiredLeases = Number(input.steps.stale_leases ?? 0);
  const deadLettered = Number(input.dispatch.dead_lettered ?? 0);
  const dispatchClaimHistoryViolations = Number(input.dispatch.claimed_without_started_attempt ?? 0) + Number(input.dispatch.started_attempts_without_active_claim ?? 0);
  const abandonedDispatchAttemptsLastHour = Number(input.dispatch.abandoned_last_hour ?? 0);
  const abandonedDispatchAttemptsLast24Hours = Number(input.dispatch.abandoned_last_24_hours ?? 0);
  const notifications = input.notifications ?? {};
  const notificationDue = Number(notifications.due ?? 0) + Number(notifications.retry_due ?? 0);
  const notificationDueAge = Number(notifications.oldest_due_age_seconds ?? 0);
  const notificationExpiredClaims = Number(notifications.expired_claims ?? 0);
  const notificationDeadLettered = Number(notifications.dead_lettered ?? 0);
  const exhaustedNotificationLeases = Number(notifications.exhausted_worker_leases ?? 0);
  const claimedWithoutStartedAttempt = Number(notifications.claimed_without_started_attempt ?? 0);
  const startedAttemptsWithoutActiveClaim = Number(notifications.started_attempts_without_active_claim ?? 0);
  const abandonedNotificationAttemptsLastHour = Number(notifications.abandoned_last_hour ?? 0);
  const abandonedNotificationAttemptsLast24Hours = Number(notifications.abandoned_last_24_hours ?? 0);

  const monitoring = input.monitoring;
  const staleMonitorCount = Math.max(0, Number(monitoring?.staleMonitors ?? 0));
  const oldestStaleAgeSeconds = Math.max(0, Number(monitoring?.oldestStaleAgeSeconds ?? 0));

  const workflowReconciliation = input.workflowReconciliation;
  const activeWorkflowRuns = Math.max(0, Number(workflowReconciliation?.activeRuns ?? 0));
  const oldestWorkflowInspectionAge = Math.max(0, Number(workflowReconciliation?.oldestInspectionAgeSeconds ?? 0));
  const unavailableWorkflowInspections = Math.max(0, Number(workflowReconciliation?.providerUnavailableLastHour ?? 0));
  const checkingWorkflowRuns = Math.max(0, Number(workflowReconciliation?.checkingRuns ?? 0));
  if (activeWorkflowRuns > 0 && oldestWorkflowInspectionAge >= input.policy.workflowReconciliationAgeSeconds) {
    signals.push({
      key: "workflow_reconciliation_backlog",
      title: "Agent workflow reconciliation is falling behind",
      summary: "One or more active agent Workflows have not received a provider status inspection within the configured freshness window.",
      severity: oldestWorkflowInspectionAge >= input.policy.workflowReconciliationAgeSeconds * 4 ? "critical" : "warning",
      observedValue: oldestWorkflowInspectionAge,
      thresholdValue: input.policy.workflowReconciliationAgeSeconds,
      metadata: {
        activeRuns: activeWorkflowRuns,
        oldestInspectionAgeSeconds: oldestWorkflowInspectionAge,
        checkingRuns: checkingWorkflowRuns,
      },
    });
  }
  if (unavailableWorkflowInspections >= input.policy.workflowProviderUnavailableThreshold) {
    signals.push({
      key: "workflow_provider_unavailable",
      title: "Workflow provider status checks are failing",
      summary: "Repeated workflow provider status inspections failed during the last hour. Local agent runs were left unchanged and remain eligible for a later check.",
      severity: unavailableWorkflowInspections >= input.policy.workflowProviderUnavailableThreshold * 3 ? "critical" : "warning",
      observedValue: unavailableWorkflowInspections,
      thresholdValue: input.policy.workflowProviderUnavailableThreshold,
      metadata: {
        windowSeconds: 3600,
        unavailableLastHour: unavailableWorkflowInspections,
        activeRuns: activeWorkflowRuns,
      },
    });
  }

  const providerNotFound = Math.max(0, Number(workflowReconciliation?.providerNotFoundLastHour ?? 0));
  const providerExpired = Math.max(0, Number(workflowReconciliation?.providerExpiredLastHour ?? 0));
  const completedWithoutAgentResult = Math.max(0, Number(workflowReconciliation?.completedWithoutAgentResultLastHour ?? 0));
  const unresolvedProviderRuns = Math.max(0, Number(
    workflowReconciliation?.providerUnresolvedLastHour
      ?? providerNotFound + providerExpired + completedWithoutAgentResult,
  ));
  if (unresolvedProviderRuns >= input.policy.workflowProviderUnresolvedThreshold) {
    signals.push({
      key: "workflow_provider_run_unresolved",
      title: "Workflow runs require operator investigation",
      summary: "The provider reports missing or expired Workflow records, or a Workflow completed without a valid terminal agent result. OX has not replayed these runs or changed their local execution state.",
      severity: unresolvedProviderRuns >= input.policy.workflowProviderUnresolvedThreshold * 3 ? "critical" : "warning",
      observedValue: unresolvedProviderRuns,
      thresholdValue: input.policy.workflowProviderUnresolvedThreshold,
      metadata: {
        windowSeconds: 3600,
        unresolvedLastHour: unresolvedProviderRuns,
        notFoundLastHour: providerNotFound,
        expiredLastHour: providerExpired,
        completedWithoutAgentResultLastHour: completedWithoutAgentResult,
        activeRuns: activeWorkflowRuns,
        automaticReplay: false,
      },
    });
  }

  const workflowLinkRepairable = Math.max(0, Number(workflowReconciliation?.workflowLinkRepairable ?? 0));
  const workflowLinkMismatches = Math.max(0, Number(workflowReconciliation?.workflowLinkMismatches ?? 0));
  if (workflowLinkRepairable > 0) {
    signals.push({
      key: "workflow_dispatch_link_repair_backlog",
      title: "Automation dispatch Workflow links need recovery",
      summary: "The latest dispatch attempt is missing a Workflow ID already persisted on its linked agent run. The worker will repair the link without rewriting earlier attempts.",
      severity: workflowLinkRepairable >= 25 ? "critical" : "warning",
      observedValue: workflowLinkRepairable,
      thresholdValue: 1,
      metadata: { repairableLinks: workflowLinkRepairable },
    });
  }
  if (workflowLinkMismatches > 0) {
    signals.push({
      key: "workflow_dispatch_link_mismatch",
      title: "Automation dispatch and agent Workflow IDs disagree",
      summary: "A dispatch attempt and its linked agent run contain different non-empty Workflow IDs. Automatic repair is intentionally blocked to preserve both records for operator investigation.",
      severity: "critical",
      observedValue: workflowLinkMismatches,
      thresholdValue: 0,
      metadata: { conflictingLinks: workflowLinkMismatches },
    });
  }

  if (["degraded", "stale", "overdue"].includes(input.workerStatus)) {
    const critical = input.workerStatus === "stale" || input.workerStatus === "overdue";
    signals.push({
      key: "worker_health",
      title: "Automation worker health degraded",
      summary: input.workerStatus === "degraded"
        ? "The latest completed worker invocation reported one or more failed stages."
        : input.workerStatus === "stale"
          ? "One or more worker invocations exceeded the stale-running threshold."
          : "The worker has not completed successfully within its configured expected interval.",
      severity: critical ? "critical" : "warning",
      observedValue: null,
      thresholdValue: null,
      metadata: { workerStatus: input.workerStatus },
    });
  }
  if (dispatchDue > 0 && dispatchAge >= input.policy.dispatchQueueAgeSeconds) {
    signals.push({
      key: "dispatch_queue_age",
      title: "Automation dispatch queue is delayed",
      summary: "Due automation dispatches have exceeded the configured queue-age threshold.",
      severity: dispatchAge >= input.policy.dispatchQueueAgeSeconds * 4 ? "critical" : "warning",
      observedValue: dispatchAge,
      thresholdValue: input.policy.dispatchQueueAgeSeconds,
      metadata: { dueDispatches: dispatchDue },
    });
  }
  if (stepPending > 0 && stepAge >= input.policy.stepQueueAgeSeconds) {
    signals.push({
      key: "step_queue_age",
      title: "Automation step queue is delayed",
      summary: "Pending workflow steps have exceeded the configured queue-age threshold.",
      severity: stepAge >= input.policy.stepQueueAgeSeconds * 4 ? "critical" : "warning",
      observedValue: stepAge,
      thresholdValue: input.policy.stepQueueAgeSeconds,
      metadata: { pendingSteps: stepPending },
    });
  }
  if (staleClaims > 0) signals.push({
    key: "stale_dispatch_claims",
    title: "Stale automation dispatch claims detected",
    summary: "One or more dispatch claims exceeded the worker claim-age threshold.",
    severity: "critical", observedValue: staleClaims, thresholdValue: 0, metadata: {},
  });
  if (expiredLeases > 0) signals.push({
    key: "expired_step_leases",
    title: "Expired automation step leases detected",
    summary: "One or more running workflow steps have expired execution leases.",
    severity: "critical", observedValue: expiredLeases, thresholdValue: 0, metadata: {},
  });
  if (deadLettered >= input.policy.deadLetterThreshold) signals.push({
    key: "dead_lettered_dispatches",
    title: "Automation dispatches are dead-lettered",
    summary: "The dead-letter queue has reached its configured alert threshold.",
    severity: "critical", observedValue: deadLettered, thresholdValue: input.policy.deadLetterThreshold, metadata: {},
  });
  if (dispatchClaimHistoryViolations > 0) signals.push({
    key: "dispatch_attempt_history_inconsistent",
    title: "Dispatch attempt history does not match active claims",
    summary: "A claimed dispatch is missing its matching started attempt, or a started attempt no longer owns an active claim. Inspect the dispatch timeline before replaying affected work.",
    severity: "critical", observedValue: dispatchClaimHistoryViolations, thresholdValue: 0,
    metadata: {
      claimedWithoutStartedAttempt: Number(input.dispatch.claimed_without_started_attempt ?? 0),
      startedAttemptsWithoutActiveClaim: Number(input.dispatch.started_attempts_without_active_claim ?? 0),
    },
  });
  if (abandonedDispatchAttemptsLastHour >= input.policy.dispatchAbandonedAttemptThreshold) signals.push({
    key: "dispatch_abandoned_attempts",
    title: "Automation dispatch worker attempts were interrupted",
    summary: "One or more dispatch attempts were abandoned during the last hour. Inspect each attempt's recorded reason to distinguish worker interruption, workspace pause, and other causes; an abandoned attempt alone does not establish whether an external handoff occurred.",
    severity: abandonedDispatchAttemptsLastHour >= input.policy.dispatchAbandonedAttemptThreshold * 3 ? "critical" : "warning",
    observedValue: abandonedDispatchAttemptsLastHour,
    thresholdValue: input.policy.dispatchAbandonedAttemptThreshold,
    metadata: {
      windowSeconds: 3600,
      abandonedLastHour: abandonedDispatchAttemptsLastHour,
      abandonedLast24Hours: abandonedDispatchAttemptsLast24Hours,
      oldestAbandonedAgeSeconds: Number(input.dispatch.oldest_abandoned_age_seconds ?? 0),
    },
  });
  if (notificationDue > 0 && notificationDueAge >= input.policy.notificationQueueAgeSeconds) signals.push({
    key: "notification_delivery_queue_age",
    title: "Incident notification deliveries are delayed",
    summary: "Due notification deliveries or retries have exceeded the configured queue-age threshold.",
    severity: notificationDueAge >= input.policy.notificationQueueAgeSeconds * 4 ? "critical" : "warning",
    observedValue: notificationDueAge, thresholdValue: input.policy.notificationQueueAgeSeconds,
    metadata: { dueDeliveries: Number(notifications.due ?? 0), dueRetries: Number(notifications.retry_due ?? 0) },
  });
  if (notificationExpiredClaims > 0) signals.push({
    key: "notification_expired_claims",
    title: "Expired incident notification claims detected",
    summary: "One or more notification deliveries remained claimed beyond the five-minute worker lease.",
    severity: "critical", observedValue: notificationExpiredClaims, thresholdValue: 0, metadata: {},
  });
  if (notificationDeadLettered >= input.policy.notificationDeadLetterThreshold) signals.push({
    key: "notification_dead_lettered",
    title: "Incident notification deliveries are dead-lettered",
    summary: "The notification dead-letter queue has reached its configured alert threshold.",
    severity: "critical", observedValue: notificationDeadLettered,
    thresholdValue: input.policy.notificationDeadLetterThreshold, metadata: {},
  });
  if (abandonedNotificationAttemptsLastHour >= input.policy.notificationAbandonedAttemptThreshold) signals.push({
    key: "notification_abandoned_attempts",
    title: "Incident notification worker attempts were interrupted",
    summary: "One or more notification attempts lost their worker lease during the last hour; remote receiver acceptance may be unknown.",
    severity: abandonedNotificationAttemptsLastHour >= input.policy.notificationAbandonedAttemptThreshold * 3 ? "critical" : "warning",
    observedValue: abandonedNotificationAttemptsLastHour,
    thresholdValue: input.policy.notificationAbandonedAttemptThreshold,
    metadata: {
      windowSeconds: 3600,
      abandonedLastHour: abandonedNotificationAttemptsLastHour,
      abandonedLast24Hours: abandonedNotificationAttemptsLast24Hours,
    },
  });
  if (exhaustedNotificationLeases > 0) signals.push({
    key: "notification_worker_lease_exhaustion",
    title: "Notification worker leases exhausted delivery attempts",
    summary: "One or more deliveries were dead-lettered after repeated worker interruptions before settlement.",
    severity: "critical", observedValue: exhaustedNotificationLeases, thresholdValue: 0, metadata: {},
  });
  const attemptHistoryViolations = claimedWithoutStartedAttempt + startedAttemptsWithoutActiveClaim;
  if (staleMonitorCount > 0) {
    const oldestCheckedMonitor = monitoring?.staleMonitorDetails.find((monitor) => monitor.ageSeconds !== null);
    const oldestThreshold = Number(oldestCheckedMonitor?.staleAfterSeconds ?? 0);
    signals.push({
      key: "stale_monitors",
      title: "Automation monitors are overdue",
      summary: `${staleMonitorCount} active monitor(s) have not completed a check within the allowed freshness window.`,
      severity: oldestThreshold > 0 && oldestStaleAgeSeconds >= oldestThreshold * 2 ? "critical" : "warning",
      observedValue: staleMonitorCount,
      thresholdValue: 0,
      metadata: {
        oldestStaleAgeSeconds,
        staleMonitorDetails: (monitoring?.staleMonitorDetails ?? []).slice(0, 20),
      },
    });
  }
  if (attemptHistoryViolations > 0) signals.push({
    key: "notification_attempt_history_inconsistent",
    title: "Notification attempt history does not match active claims",
    summary: "A claimed delivery is missing its matching started attempt, or a started attempt no longer owns an active claim. Investigate the affected deliveries before replaying them.",
    severity: "critical", observedValue: attemptHistoryViolations, thresholdValue: 0,
    metadata: { claimedWithoutStartedAttempt, startedAttemptsWithoutActiveClaim },
  });
  return signals;
}

export function planAutomationWorkerAlertTransition(
  currentStatus: "active" | "resolved" | null,
  conditionActive: boolean,
): "open" | "reopen" | "update" | "recover" | "unchanged" {
  if (conditionActive) {
    if (currentStatus === null) return "open";
    if (currentStatus === "resolved") return "reopen";
    return "update";
  }
  return currentStatus === "active" ? "recover" : "unchanged";
}
