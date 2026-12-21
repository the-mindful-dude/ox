export type AutomationRunTimelineItem = {
  key: string;
  kind: "signal" | "dispatch" | "agent" | "step" | "approval" | "checkpoint";
  label: string;
  at: string;
  detail: string | null;
};

type Timestamp = Date | string | null | undefined;

function timestamp(value: Timestamp) {
  if (value == null) return null;
  const milliseconds = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(milliseconds)
    ? { milliseconds, iso: new Date(milliseconds).toISOString() }
    : null;
}

function boundedText(value: string | null | undefined, max = 200) {
  const text = value?.trim();
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Compose a metadata-only, chronological view of one persisted automation run. */
export function buildAutomationRunTimeline(input: {
  signal?: { eventType: string; triggerType: string; status: string; receivedAt: Timestamp } | null;
  dispatches?: Array<{
    id: number; status: string; attemptCount: number; maxAttempts: number;
    lastErrorCode: string | null; createdAt: Timestamp; claimedAt: Timestamp; dispatchedAt: Timestamp; deadLetteredAt: Timestamp;
  }>;
  events?: Array<{ sequence: number; eventType: string; payload: Record<string, unknown> | null; createdAt: Timestamp }>;
  steps?: Array<{
    stepId: string; stepOrder: number; actionId: string; actionVersion: number; actionClass: string;
    inputHash: string; approvalRequired: boolean; status: string; attemptCount: number;
    errorCode: string | null; createdAt: Timestamp; startedAt: Timestamp; completedAt: Timestamp; updatedAt: Timestamp;
  }>;
  approvals?: Array<{
    stepId: string; actionId: string; decision: "approved" | "rejected"; comment?: string | null;
    expiresAt: Timestamp; createdAt: Timestamp;
  }>;
  checkpoints?: Array<{
    stepId: string; outcome: "succeeded" | "failed"; errorCode: string | null; createdAt: Timestamp;
  }>;
}): AutomationRunTimelineItem[] {
  const result: Array<AutomationRunTimelineItem & { milliseconds: number; ordinal: number }> = [];
  let ordinal = 0;
  const add = (entry: Omit<AutomationRunTimelineItem, "at"> & { at: Timestamp }) => {
    const parsed = timestamp(entry.at);
    if (!parsed) return;
    result.push({ ...entry, at: parsed.iso, milliseconds: parsed.milliseconds, ordinal: ordinal++ });
  };

  if (input.signal) add({
    key: "signal", kind: "signal", label: `Signal received · ${input.signal.eventType}`,
    at: input.signal.receivedAt, detail: `${input.signal.triggerType} · ${input.signal.status}`,
  });

  for (const dispatch of input.dispatches ?? []) {
    const attempt = `Attempt ${dispatch.attemptCount}/${dispatch.maxAttempts}`;
    const error = dispatch.lastErrorCode ? ` · ${dispatch.lastErrorCode}` : "";
    add({
      key: `dispatch-${dispatch.id}-queued`, kind: "dispatch",
      label: "Dispatch queued",
      at: dispatch.createdAt,
      detail: `Dispatch #${dispatch.id} · ${attempt}`,
    });
    if (dispatch.claimedAt) add({
      key: `dispatch-${dispatch.id}-claimed`, kind: "dispatch",
      label: "Dispatch claimed",
      at: dispatch.claimedAt,
      detail: `Dispatch #${dispatch.id} · ${attempt}`,
    });
    if (dispatch.dispatchedAt) add({
      key: `dispatch-${dispatch.id}-dispatched`, kind: "dispatch",
      label: "Dispatch handed off",
      at: dispatch.dispatchedAt,
      detail: `Dispatch #${dispatch.id} · ${attempt}${error}`,
    });
    if (dispatch.deadLetteredAt) add({
      key: `dispatch-${dispatch.id}-dead-lettered`, kind: "dispatch",
      label: "Dispatch dead-lettered",
      at: dispatch.deadLetteredAt,
      detail: `Dispatch #${dispatch.id} · ${attempt}${error}`,
    });
    if (!dispatch.claimedAt && !dispatch.dispatchedAt && !dispatch.deadLetteredAt && dispatch.status !== "queued") add({
      key: `dispatch-${dispatch.id}-status`, kind: "dispatch",
      label: `Dispatch ${dispatch.status.replaceAll("_", " ")}`,
      at: dispatch.createdAt,
      detail: `Dispatch #${dispatch.id} · ${attempt}${error}`,
    });
  }

  for (const event of input.events ?? []) add({
    key: `agent-${event.sequence}`, kind: "agent",
    label: event.eventType.replaceAll(".", " ").replaceAll("_", " "),
    at: event.createdAt,
    detail: typeof event.payload?.errorCode === "string" ? boundedText(event.payload.errorCode) : null,
  });

  for (const step of input.steps ?? []) {
    add({
      key: `step-${step.stepId}-created`, kind: "step",
      label: `Workflow step planned · ${step.actionId}`, at: step.createdAt,
      detail: `Step ${step.stepOrder + 1} · v${step.actionVersion} · ${step.actionClass} · input ${step.inputHash.slice(0, 12)}`,
    });
    if (step.startedAt) add({
      key: `step-${step.stepId}-started`, kind: "step",
      label: `Workflow step started · ${step.actionId}`, at: step.startedAt,
      detail: `Attempt ${step.attemptCount}`,
    });
    if (["succeeded", "failed", "blocked", "cancelled", "awaiting_approval"].includes(step.status)) add({
      key: `step-${step.stepId}-status`, kind: "step",
      label: `Workflow step ${step.status.replaceAll("_", " ")} · ${step.actionId}`,
      at: step.completedAt ?? step.updatedAt,
      detail: [
        `Attempt ${step.attemptCount}`,
        step.approvalRequired ? "approval required" : null,
        step.errorCode,
      ].filter((part): part is string => Boolean(part)).join(" · "),
    });
  }

  for (const approval of input.approvals ?? []) add({
    key: `approval-${approval.stepId}`, kind: "approval",
    label: `Approval ${approval.decision} · ${approval.actionId}`,
    at: approval.createdAt,
    detail: [
      boundedText(approval.comment, 160),
      approval.expiresAt ? `Expires ${timestamp(approval.expiresAt)?.iso ?? "at an invalid time"}` : null,
    ].filter((part): part is string => Boolean(part)).join(" · ") || null,
  });

  const actionByStep = new Map((input.steps ?? []).map((step) => [step.stepId, step.actionId]));
  for (const checkpoint of input.checkpoints ?? []) add({
    key: `checkpoint-${checkpoint.stepId}`, kind: "checkpoint",
    label: `Checkpoint ${checkpoint.outcome} · ${actionByStep.get(checkpoint.stepId) ?? checkpoint.stepId}`,
    at: checkpoint.createdAt,
    detail: checkpoint.errorCode ?? "Immutable step result recorded",
  });

  return result
    .sort((a, b) => a.milliseconds - b.milliseconds || a.ordinal - b.ordinal)
    .map(({ milliseconds: _milliseconds, ordinal: _ordinal, ...entry }) => entry);
}
export type AutomationRunTimingSummary = {
  signalToQueueMs: number | null;
  dispatches: Array<{ dispatchId: number; queueWaitMs: number | null; claimToHandoffMs: number | null }>;
  executionMs: number | null;
  endToEndMs: number | null;
};

function elapsedMilliseconds(start: Timestamp, end: Timestamp) {
  const from = timestamp(start)?.milliseconds;
  const to = timestamp(end)?.milliseconds;
  if (from == null || to == null || to < from) return null;
  return to - from;
}

/** Calculate durations only from persisted lifecycle timestamps; missing or reversed intervals stay null. */
export function buildAutomationRunTimingSummary(input: {
  signalReceivedAt?: Timestamp;
  dispatches?: Array<{ id: number; createdAt: Timestamp; claimedAt: Timestamp; dispatchedAt: Timestamp }>;
  runStartedAt?: Timestamp;
  runFinishedAt?: Timestamp;
}): AutomationRunTimingSummary {
  const dispatches = [...(input.dispatches ?? [])].sort((a, b) => {
    const left = timestamp(a.createdAt)?.milliseconds ?? Number.MAX_SAFE_INTEGER;
    const right = timestamp(b.createdAt)?.milliseconds ?? Number.MAX_SAFE_INTEGER;
    return left - right || a.id - b.id;
  });
  const firstQueuedAt = dispatches.find((dispatch) => timestamp(dispatch.createdAt))?.createdAt;
  return {
    signalToQueueMs: elapsedMilliseconds(input.signalReceivedAt, firstQueuedAt),
    dispatches: dispatches.map((dispatch) => ({
      dispatchId: dispatch.id,
      queueWaitMs: elapsedMilliseconds(dispatch.createdAt, dispatch.claimedAt),
      claimToHandoffMs: elapsedMilliseconds(dispatch.claimedAt, dispatch.dispatchedAt),
    })),
    executionMs: elapsedMilliseconds(input.runStartedAt, input.runFinishedAt),
    endToEndMs: elapsedMilliseconds(input.signalReceivedAt, input.runFinishedAt),
  };
}
