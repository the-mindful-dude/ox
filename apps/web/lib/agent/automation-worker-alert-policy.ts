export const DEFAULT_DISPATCH_QUEUE_AGE_SECONDS = 900;
export const DEFAULT_STEP_QUEUE_AGE_SECONDS = 1800;
export const DEFAULT_DEAD_LETTER_ALERT_THRESHOLD = 1;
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
