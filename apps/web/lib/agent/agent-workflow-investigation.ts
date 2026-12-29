export type AgentWorkflowInvestigation = {
  classification:
    | "locally_settled"
    | "dispatch_recovery_available"
    | "awaiting_approval"
    | "workflow_handoff_unlinked"
    | "provider_inspection_pending"
    | "provider_inspection_unavailable"
    | "provider_history_unavailable"
    | "workflow_completed_without_agent_result"
    | "provider_still_running"
    | "provider_terminal_local_active"
    | "provider_observation_missing";
  executionEvidence: "none" | "model_activity" | "tool_activity" | "checkpoint" | "terminal_event";
  eventEvidence: {
    total: number;
    modelEvents: number;
    toolEvents: number;
    checkpointEvents: number;
    terminalEvents: number;
    latest: { sequence: number; eventType: string; createdAt: string } | null;
  };
  lease: { state: "active" | "expired" | "absent" | "not_applicable"; expiresAt: string | null };
  provider: { workflowRunLinked: boolean; observation: string | null; checkedAt: string | null };
  recovery: {
    automaticReplay: false;
    operatorDispatchRetryEligible: boolean;
    action: string;
    rationale: string;
  };
};

export type AgentWorkflowRecoveryHistoryEntry = {
  requestedAt: string;
  requestedBy: string;
  previousDispatchAttempts: number;
  executionReplay: "deterministic_hook_reuse" | "unknown";
  currentOutcome: "queued" | "running" | "waiting_for_approval" | "succeeded" | "failed" | "cancelled";
  outcomeAt: string | null;
  errorCode: string | null;
  resultSummary: string | null;
  workflowRunId: string | null;
  providerObservation: string | null;
};

type Timestamp = Date | string | null | undefined;

function toIso(value: Timestamp): string | null {
  if (value == null) return null;
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
}

function isActiveRun(status: string) {
  return status === "queued" || status === "running";
}


/**
 * Project immutable operator authorization records alongside the current run
 * outcome. The outcome is a live snapshot, not a claim that the dispatch
 * handoff or agent execution succeeded.
 */
export function deriveAgentWorkflowRecoveryHistory(input: {
  events: Array<{
    createdAt: Timestamp;
    actorNameSnapshot?: string | null;
    metadata: Record<string, unknown>;
  }>;
  run: {
    status: string;
    finishedAt: Timestamp;
    errorCode: string | null;
    resultSummary: string | null;
    workflowRunId: string | null;
    providerObservation: string | null;
  };
}): AgentWorkflowRecoveryHistoryEntry[] {
  const validStatuses = new Set(["queued", "running", "waiting_for_approval", "succeeded", "failed", "cancelled"]);
  if (!validStatuses.has(input.run.status)) return [];
  return [...input.events]
    .sort((a, b) => {
      const left = toIso(a.createdAt);
      const right = toIso(b.createdAt);
      return (left ? Date.parse(left) : 0) - (right ? Date.parse(right) : 0);
    })
    .flatMap((event) => {
      const requestedAt = toIso(event.createdAt);
      if (!requestedAt) return [];
      const attempts = event.metadata.previousDispatchAttempts;
      return [{
        requestedAt,
        requestedBy: event.actorNameSnapshot?.trim() || "Workspace operator",
        previousDispatchAttempts: typeof attempts === "number" && Number.isSafeInteger(attempts) && attempts >= 0
          ? attempts
          : 0,
        executionReplay: event.metadata.executionReplay === "deterministic_hook_reuse"
          ? "deterministic_hook_reuse" as const
          : "unknown" as const,
        currentOutcome: input.run.status as AgentWorkflowRecoveryHistoryEntry["currentOutcome"],
        outcomeAt: toIso(input.run.finishedAt),
        errorCode: input.run.errorCode,
        resultSummary: input.run.resultSummary,
        workflowRunId: input.run.workflowRunId,
        providerObservation: input.run.providerObservation,
      }];
    });
}

/**
 * Classify persisted agent events and the latest provider observation without
 * changing execution state. The result is investigation guidance, never
 * authorization to replay or mutate a run.
 */
export function deriveAgentWorkflowInvestigation(input: {
  runStatus: string;
  workflowRunId: string | null;
  providerObservation: string | null;
  providerCheckedAt: Timestamp;
  leaseExpiresAt: Timestamp;
  events: Array<{ sequence: number; eventType: string; createdAt: Timestamp }>;
  dispatchRecoveryEligible?: boolean;
  now?: Date;
}): AgentWorkflowInvestigation {
  const events = [...input.events].sort((a, b) => a.sequence - b.sequence);
  const modelEvents = events.filter((event) => /(^|[._])model([._]|$)/i.test(event.eventType));
  const toolEvents = events.filter((event) => /(^|[._])tool([._]|$)/i.test(event.eventType));
  const checkpointEvents = events.filter((event) => /checkpoint/i.test(event.eventType));
  const terminalEvents = events.filter((event) => /(^|[._])run[._](succeeded|failed|cancelled)$/.test(event.eventType));
  const latest = events.at(-1);
  const now = input.now ?? new Date();
  const leaseExpiresAt = toIso(input.leaseExpiresAt);
  const leaseTime = leaseExpiresAt ? Date.parse(leaseExpiresAt) : null;
  const leaseState: AgentWorkflowInvestigation["lease"]["state"] = !isActiveRun(input.runStatus)
    ? "not_applicable"
    : leaseTime === null ? "absent" : leaseTime > now.getTime() ? "active" : "expired";

  let classification: AgentWorkflowInvestigation["classification"];
  let action: string;
  let rationale: string;
  if (input.dispatchRecoveryEligible) {
    classification = "dispatch_recovery_available";
    action = "An owner or admin may authorize one retry. The dispatcher reuses the deterministic 30-day Workflow hook token, so an earlier ambiguous start is recovered instead of duplicated.";
    rationale = "The run failed specifically because Workflow enqueue attempts were exhausted, no Workflow ID was linked, the outbox is idle and the original hook remains inside its guarded recovery window.";
  } else if (input.runStatus === "waiting_for_approval") {
    classification = "awaiting_approval";
    action = "Resolve the pending approval through the normal approval workflow; do not replay the agent run.";
    rationale = "The agent run is paused at an explicit approval boundary.";
  } else if (!isActiveRun(input.runStatus)) {
    classification = "locally_settled";
    action = "Review the persisted terminal result and event history; no recovery action is indicated.";
    rationale = "The local agent run already has a terminal state.";
  } else if (!input.workflowRunId) {
    classification = "workflow_handoff_unlinked";
    action = "Inspect the dispatch attempt and deterministic Workflow hook history before considering any retry.";
    rationale = "No provider Workflow ID is linked. Persisted model or tool events may prove execution began, but do not prove that no external Workflow exists.";
  } else if (input.providerObservation === "checking") {
    classification = "provider_inspection_pending";
    action = "Allow the in-progress provider inspection to finish, then refresh this investigation.";
    rationale = "A provider inspection has been claimed but no final observation is persisted yet.";
  } else if (input.providerObservation === "unavailable" || input.providerObservation === "unknown") {
    classification = "provider_inspection_unavailable";
    action = "Retry read-only provider inspection after the provider or credentials recover.";
    rationale = "The latest observation cannot establish provider execution state.";
  } else if (input.providerObservation === "not_found" || input.providerObservation === "expired") {
    classification = "provider_history_unavailable";
    action = "Verify provider-side run history, retention and hook idempotency records before any manual recovery.";
    rationale = "A missing or expired provider record does not prove that external execution never started.";
  } else if (input.providerObservation === "completed_without_agent_result") {
    classification = "workflow_completed_without_agent_result";
    action = "Inspect the latest agent events and trace for a partial result; do not mark the run successful or replay it automatically.";
    rationale = "The orchestration completed without a validated terminal agent result.";
  } else if (input.providerObservation === "running") {
    classification = "provider_still_running";
    action = leaseState === "active"
      ? "Wait for the current execution lease and provider Workflow; refresh after the next inspection."
      : "Inspect provider execution and lease ownership; do not start a replacement Workflow while this provider run remains active.";
    rationale = "The provider still reports an active Workflow, regardless of whether the local lease is current.";
  } else if (input.providerObservation === "completed" || input.providerObservation === "failed") {
    classification = "provider_terminal_local_active";
    action = leaseState === "active"
      ? "Wait for the active local lease to settle; the reconciler must not revoke it based on an older Workflow observation."
      : "Inspect the terminal Workflow return value and event timeline; allow the fenced lifecycle reconciler to settle the local run.";
    rationale = "The provider reports a terminal Workflow while the local agent record remains active.";
  } else {
    classification = "provider_observation_missing";
    action = "Request a read-only provider inspection before deciding whether recovery is necessary.";
    rationale = "No usable provider observation is stored for the linked Workflow.";
  }

  const executionEvidence = terminalEvents.length
    ? "terminal_event"
    : checkpointEvents.length
      ? "checkpoint"
      : toolEvents.length
        ? "tool_activity"
        : modelEvents.length
          ? "model_activity"
          : "none";

  return {
    classification,
    executionEvidence,
    eventEvidence: {
      total: events.length,
      modelEvents: modelEvents.length,
      toolEvents: toolEvents.length,
      checkpointEvents: checkpointEvents.length,
      terminalEvents: terminalEvents.length,
      latest: latest && toIso(latest.createdAt)
        ? { sequence: latest.sequence, eventType: latest.eventType, createdAt: toIso(latest.createdAt)! }
        : null,
    },
    lease: { state: leaseState, expiresAt: leaseExpiresAt },
    provider: {
      workflowRunLinked: Boolean(input.workflowRunId),
      observation: input.providerObservation,
      checkedAt: toIso(input.providerCheckedAt),
    },
    recovery: { automaticReplay: false, operatorDispatchRetryEligible: Boolean(input.dispatchRecoveryEligible), action, rationale },
  };
}
