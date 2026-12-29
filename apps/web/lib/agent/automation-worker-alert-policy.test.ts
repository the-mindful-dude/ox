import { describe, expect, it } from "vitest";
import { deriveAutomationWorkerAlertSignals, getAutomationWorkerAlertPolicy, planAutomationWorkerAlertTransition } from "./automation-worker-alert-policy";

describe("automation worker alert policy", () => {
  it("uses bounded defaults and rejects out-of-range configuration", () => {
    expect(getAutomationWorkerAlertPolicy({}).dispatchQueueAgeSeconds).toBe(900);
    expect(getAutomationWorkerAlertPolicy({ AUTOMATION_DISPATCH_QUEUE_AGE_ALERT_SECONDS: "60" }).dispatchQueueAgeSeconds).toBe(60);
    expect(getAutomationWorkerAlertPolicy({ AUTOMATION_DISPATCH_QUEUE_AGE_ALERT_SECONDS: "59" }).dispatchQueueAgeSeconds).toBe(900);
    expect(getAutomationWorkerAlertPolicy({ AUTOMATION_STEP_QUEUE_AGE_ALERT_SECONDS: "604801" }).stepQueueAgeSeconds).toBe(1800);
    expect(getAutomationWorkerAlertPolicy({ AUTOMATION_DISPATCH_DEAD_LETTER_ALERT_THRESHOLD: "0" }).deadLetterThreshold).toBe(1);
    expect(getAutomationWorkerAlertPolicy({}).notificationQueueAgeSeconds).toBe(900);
    expect(getAutomationWorkerAlertPolicy({}).notificationAbandonedAttemptThreshold).toBe(1);
    expect(getAutomationWorkerAlertPolicy({}).dispatchAbandonedAttemptThreshold).toBe(1);
    expect(getAutomationWorkerAlertPolicy({}).workflowReconciliationAgeSeconds).toBe(900);
    expect(getAutomationWorkerAlertPolicy({}).workflowProviderUnavailableThreshold).toBe(3);
    expect(getAutomationWorkerAlertPolicy({}).workflowProviderUnresolvedThreshold).toBe(1);
    expect(getAutomationWorkerAlertPolicy({ AUTOMATION_WORKFLOW_PROVIDER_UNRESOLVED_ALERT_THRESHOLD: "4" }).workflowProviderUnresolvedThreshold).toBe(4);
    expect(getAutomationWorkerAlertPolicy({ AUTOMATION_WORKFLOW_PROVIDER_UNRESOLVED_ALERT_THRESHOLD: "0" }).workflowProviderUnresolvedThreshold).toBe(1);
    expect(getAutomationWorkerAlertPolicy({ AUTOMATION_WORKFLOW_RECONCILIATION_AGE_ALERT_SECONDS: "60" }).workflowReconciliationAgeSeconds).toBe(60);
    expect(getAutomationWorkerAlertPolicy({ AUTOMATION_WORKFLOW_RECONCILIATION_AGE_ALERT_SECONDS: "30" }).workflowReconciliationAgeSeconds).toBe(900);
    expect(getAutomationWorkerAlertPolicy({ AUTOMATION_WORKFLOW_PROVIDER_UNAVAILABLE_ALERT_THRESHOLD: "5" }).workflowProviderUnavailableThreshold).toBe(5);
    expect(getAutomationWorkerAlertPolicy({ AUTOMATION_WORKFLOW_PROVIDER_UNAVAILABLE_ALERT_THRESHOLD: "0" }).workflowProviderUnavailableThreshold).toBe(3);
    expect(getAutomationWorkerAlertPolicy({ AUTOMATION_DISPATCH_ABANDONED_ATTEMPT_ALERT_THRESHOLD: "5" }).dispatchAbandonedAttemptThreshold).toBe(5);
    expect(getAutomationWorkerAlertPolicy({ AUTOMATION_DISPATCH_ABANDONED_ATTEMPT_ALERT_THRESHOLD: "0" }).dispatchAbandonedAttemptThreshold).toBe(1);
    expect(getAutomationWorkerAlertPolicy({ INCIDENT_NOTIFICATION_ABANDONED_ATTEMPT_ALERT_THRESHOLD: "4" }).notificationAbandonedAttemptThreshold).toBe(4);
    expect(getAutomationWorkerAlertPolicy({ INCIDENT_NOTIFICATION_ABANDONED_ATTEMPT_ALERT_THRESHOLD: "0" }).notificationAbandonedAttemptThreshold).toBe(1);
    expect(getAutomationWorkerAlertPolicy({ INCIDENT_NOTIFICATION_QUEUE_AGE_ALERT_SECONDS: "60" }).notificationQueueAgeSeconds).toBe(60);
    expect(getAutomationWorkerAlertPolicy({ INCIDENT_NOTIFICATION_QUEUE_AGE_ALERT_SECONDS: "604801" }).notificationQueueAgeSeconds).toBe(900);
    expect(getAutomationWorkerAlertPolicy({ INCIDENT_NOTIFICATION_DEAD_LETTER_ALERT_THRESHOLD: "0" }).notificationDeadLetterThreshold).toBe(1);
  });

  it("raises alerts only when queue conditions cross their thresholds", () => {
    const policy = getAutomationWorkerAlertPolicy({});
    expect(deriveAutomationWorkerAlertSignals({
      workerStatus: "healthy",
      dispatch: { due: 2, oldest_due_age_seconds: 899, stale_claims: 0, dead_lettered: 0 },
      steps: { pending: 3, oldest_pending_age_seconds: 1799, stale_leases: 0 },
      policy,
    })).toEqual([]);
    const signals = deriveAutomationWorkerAlertSignals({
      workerStatus: "healthy",
      dispatch: { due: 2, oldest_due_age_seconds: 3600, stale_claims: 1, dead_lettered: 2 },
      steps: { pending: 3, oldest_pending_age_seconds: 1800, stale_leases: 1 },
      policy,
    });
    expect(signals.map((signal) => signal.key)).toEqual([
      "dispatch_queue_age", "step_queue_age", "stale_dispatch_claims", "expired_step_leases", "dead_lettered_dispatches",
    ]);
    expect(signals.find((signal) => signal.key === "dispatch_queue_age")?.severity).toBe("critical");
  });

  it("alerts on stale workflow reconciliation and repeated provider lookup failures", () => {
    const policy = getAutomationWorkerAlertPolicy({});
    expect(deriveAutomationWorkerAlertSignals({
      workerStatus: "healthy", dispatch: {}, steps: {}, policy,
      workflowReconciliation: {
        activeRuns: 4, oldestInspectionAgeSeconds: 899,
        providerUnavailableLastHour: 2, checkingRuns: 0,
      },
    })).toEqual([]);

    const signals = deriveAutomationWorkerAlertSignals({
      workerStatus: "healthy", dispatch: {}, steps: {}, policy,
      workflowReconciliation: {
        activeRuns: 12, oldestInspectionAgeSeconds: 3600,
        providerUnavailableLastHour: 9, checkingRuns: 2,
      },
    });
    expect(signals.map((signal) => signal.key)).toEqual([
      "workflow_reconciliation_backlog", "workflow_provider_unavailable",
    ]);
    expect(signals[0]).toMatchObject({
      severity: "critical", observedValue: 3600, thresholdValue: 900,
      metadata: { activeRuns: 12, oldestInspectionAgeSeconds: 3600, checkingRuns: 2 },
    });
    expect(signals[1]).toMatchObject({
      severity: "critical", observedValue: 9, thresholdValue: 3,
      metadata: { windowSeconds: 3600, unavailableLastHour: 9, activeRuns: 12 },
    });
    expect(deriveAutomationWorkerAlertSignals({
      workerStatus: "healthy", dispatch: {}, steps: {}, policy,
      workflowReconciliation: {
        activeRuns: 0, oldestInspectionAgeSeconds: 7200,
        providerUnavailableLastHour: 0, checkingRuns: 0,
      },
    })).toEqual([]);
  });

  it("alerts on missing, expired and provider-completed Workflows without agent results", () => {
    const policy = getAutomationWorkerAlertPolicy({});
    expect(deriveAutomationWorkerAlertSignals({
      workerStatus: "healthy", dispatch: {}, steps: {}, policy,
      workflowReconciliation: {
        activeRuns: 3, oldestInspectionAgeSeconds: 30,
        providerUnavailableLastHour: 0, providerNotFoundLastHour: 1,
        providerExpiredLastHour: 1, completedWithoutAgentResultLastHour: 1,
        providerUnresolvedLastHour: 3, checkingRuns: 0,
      },
    })).toEqual([expect.objectContaining({
      key: "workflow_provider_run_unresolved",
      severity: "critical",
      observedValue: 3,
      thresholdValue: 1,
      metadata: {
        windowSeconds: 3600, unresolvedLastHour: 3,
        notFoundLastHour: 1, expiredLastHour: 1,
        completedWithoutAgentResultLastHour: 1,
        activeRuns: 3, automaticReplay: false,
      },
    })]);
    expect(deriveAutomationWorkerAlertSignals({
      workerStatus: "healthy", dispatch: {}, steps: {}, policy,
      workflowReconciliation: {
        activeRuns: 1, oldestInspectionAgeSeconds: 30,
        providerUnavailableLastHour: 0, providerNotFoundLastHour: 0,
        providerExpiredLastHour: 0, completedWithoutAgentResultLastHour: 0,
        providerUnresolvedLastHour: 0, checkingRuns: 0,
      },
    })).toEqual([]);
  });

  it("raises notification queue, expired-claim and dead-letter alerts from delivery lifecycle metrics", () => {
    const policy = getAutomationWorkerAlertPolicy({});
    expect(deriveAutomationWorkerAlertSignals({
      workerStatus: "healthy", dispatch: {}, steps: {}, policy,
      notifications: { due: 2, retry_due: 1, oldest_due_age_seconds: 899, expired_claims: 0, dead_lettered: 0, exhausted_worker_leases: 0 },
    })).toEqual([]);
    const signals = deriveAutomationWorkerAlertSignals({
      workerStatus: "healthy", dispatch: {}, steps: {}, policy,
      notifications: {
        due: 2, retry_due: 1, oldest_due_age_seconds: 3_600,
        expired_claims: 2, dead_lettered: 3, exhausted_worker_leases: 1,
      },
    });
    expect(signals.map((signal) => signal.key)).toEqual([
      "notification_delivery_queue_age", "notification_expired_claims",
      "notification_dead_lettered", "notification_worker_lease_exhaustion",
    ]);
    expect(signals.every((signal) => signal.severity === "critical")).toBe(true);
    expect(signals.find((signal) => signal.key === "notification_delivery_queue_age")?.metadata)
      .toEqual({ dueDeliveries: 2, dueRetries: 1 });
  });

  it("alerts on recent abandoned notification attempts and escalates repeated interruptions", () => {
    const policy = getAutomationWorkerAlertPolicy({});
    const signals = deriveAutomationWorkerAlertSignals({
      workerStatus: "healthy", dispatch: {}, steps: {}, policy,
      notifications: { abandoned_last_hour: 1, abandoned_last_24_hours: 3 },
    });
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({
      key: "notification_abandoned_attempts",
      severity: "warning",
      observedValue: 1,
      thresholdValue: 1,
      metadata: { windowSeconds: 3600, abandonedLastHour: 1, abandonedLast24Hours: 3 },
    });
    const repeated = deriveAutomationWorkerAlertSignals({
      workerStatus: "healthy", dispatch: {}, steps: {}, policy,
      notifications: { abandoned_last_hour: 3, abandoned_last_24_hours: 8 },
    });
    expect(repeated[0]?.severity).toBe("critical");
    expect(deriveAutomationWorkerAlertSignals({
      workerStatus: "healthy", dispatch: {}, steps: {}, policy,
      notifications: { abandoned_last_hour: 0, abandoned_last_24_hours: 9 },
    })).toEqual([]);
  });

  it("alerts on dispatch claim-history mismatches and recent abandoned attempts", () => {
    const policy = getAutomationWorkerAlertPolicy({});
    const signals = deriveAutomationWorkerAlertSignals({
      workerStatus: "healthy", steps: {}, policy,
      dispatch: {
        claimed_without_started_attempt: 1,
        started_attempts_without_active_claim: 2,
        abandoned_last_hour: 1,
        abandoned_last_24_hours: 4,
        oldest_abandoned_age_seconds: 900,
      },
    });
    expect(signals.map((signal) => signal.key)).toEqual([
      "dispatch_attempt_history_inconsistent", "dispatch_abandoned_attempts",
    ]);
    expect(signals[0]).toMatchObject({
      severity: "critical", observedValue: 3, thresholdValue: 0,
      metadata: { claimedWithoutStartedAttempt: 1, startedAttemptsWithoutActiveClaim: 2 },
    });
    expect(signals[1]).toMatchObject({
      severity: "warning", observedValue: 1, thresholdValue: 1,
      metadata: { abandonedLastHour: 1, abandonedLast24Hours: 4, oldestAbandonedAgeSeconds: 900 },
    });
    expect(signals[1]?.summary).toContain("workspace pause");
    expect(signals[1]?.summary).not.toContain("lost their worker lease");
    const repeated = deriveAutomationWorkerAlertSignals({
      workerStatus: "healthy", steps: {}, policy,
      dispatch: { abandoned_last_hour: 3, abandoned_last_24_hours: 7 },
    });
    expect(repeated.find((signal) => signal.key === "dispatch_abandoned_attempts")?.severity).toBe("critical");
    expect(deriveAutomationWorkerAlertSignals({
      workerStatus: "healthy", steps: {}, policy,
      dispatch: { abandoned_last_hour: 0, abandoned_last_24_hours: 9 },
    })).toEqual([]);
  });

  it("raises a critical alert when delivery claims and started attempt history diverge", () => {
    const policy = getAutomationWorkerAlertPolicy({});
    const signals = deriveAutomationWorkerAlertSignals({
      workerStatus: "healthy", dispatch: {}, steps: {}, policy,
      notifications: {
        claimed_without_started_attempt: 1,
        started_attempts_without_active_claim: 2,
      },
    });
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({
      key: "notification_attempt_history_inconsistent",
      severity: "critical",
      observedValue: 3,
      thresholdValue: 0,
      metadata: {
        claimedWithoutStartedAttempt: 1,
        startedAttemptsWithoutActiveClaim: 2,
      },
    });
    expect(deriveAutomationWorkerAlertSignals({
      workerStatus: "healthy", dispatch: {}, steps: {}, policy,
      notifications: {
        claimed_without_started_attempt: 0,
        started_attempts_without_active_claim: 0,
      },
    })).toEqual([]);
  });

  it("opens a monitor freshness alert only for overdue monitors and includes bounded diagnostics", () => {
    const base = { workerStatus: "healthy", dispatch: {}, steps: {}, policy: getAutomationWorkerAlertPolicy({}) };
    expect(deriveAutomationWorkerAlertSignals({ ...base, monitoring: {
      staleMonitors: 0, oldestStaleAgeSeconds: 0, staleMonitorDetails: [],
    } })).toEqual([]);
    const signals = deriveAutomationWorkerAlertSignals({ ...base, monitoring: {
      staleMonitors: 2,
      oldestStaleAgeSeconds: 172800,
      staleMonitorDetails: [
        { id: "monitor-never-checked", name: "New monitor", monitorType: "tls_certificate", lastCheckedAt: null, ageSeconds: null, staleAfterSeconds: 172800 },
        { id: "monitor-a", name: "Primary DNS", monitorType: "dns_records", lastCheckedAt: "2026-12-18T00:00:00.000Z", ageSeconds: 172800, staleAfterSeconds: 86400 },
      ],
    } });
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({
      key: "stale_monitors",
      severity: "critical",
      observedValue: 2,
      thresholdValue: 0,
      metadata: expect.objectContaining({
        oldestStaleAgeSeconds: 172800,
        staleMonitorDetails: expect.arrayContaining([expect.objectContaining({ id: "monitor-a", monitorType: "dns_records" })]),
      }),
    });
  });

  it("maps degraded worker states into actionable alerts but ignores unobserved and running", () => {
    const base = { dispatch: {}, steps: {}, policy: getAutomationWorkerAlertPolicy({}) };
    expect(deriveAutomationWorkerAlertSignals({ ...base, workerStatus: "unobserved" })).toEqual([]);
    expect(deriveAutomationWorkerAlertSignals({ ...base, workerStatus: "running" })).toEqual([]);
    expect(deriveAutomationWorkerAlertSignals({ ...base, workerStatus: "degraded" })[0]?.severity).toBe("warning");
    expect(deriveAutomationWorkerAlertSignals({ ...base, workerStatus: "overdue" })[0]?.severity).toBe("critical");
  });
});

describe("automation worker alert transitions", () => {
  it("opens once, updates while active, reopens after recovery, and resolves once", () => {
    expect(planAutomationWorkerAlertTransition(null, true)).toBe("open");
    expect(planAutomationWorkerAlertTransition("active", true)).toBe("update");
    expect(planAutomationWorkerAlertTransition("active", false)).toBe("recover");
    expect(planAutomationWorkerAlertTransition("resolved", false)).toBe("unchanged");
    expect(planAutomationWorkerAlertTransition("resolved", true)).toBe("reopen");
  });
  it("raises recovery-backlog and critical mismatch alerts for dispatch Workflow links", () => {
    const policy = getAutomationWorkerAlertPolicy({});
    const signals = deriveAutomationWorkerAlertSignals({
      workerStatus: "healthy",
      dispatch: {},
      steps: {},
      policy,
      workflowReconciliation: {
        activeRuns: 2,
        oldestInspectionAgeSeconds: 0,
        providerUnavailableLastHour: 0,
        checkingRuns: 0,
        workflowLinkRepairable: 26,
        workflowLinkMismatches: 2,
      },
    });
    expect(signals.map((signal) => signal.key)).toEqual([
      "workflow_dispatch_link_repair_backlog",
      "workflow_dispatch_link_mismatch",
    ]);
    expect(signals[0]).toMatchObject({
      severity: "critical", observedValue: 26, thresholdValue: 1,
      metadata: { repairableLinks: 26 },
    });
    expect(signals[1]).toMatchObject({
      severity: "critical", observedValue: 2, thresholdValue: 0,
      metadata: { conflictingLinks: 2 },
    });
  });

});
