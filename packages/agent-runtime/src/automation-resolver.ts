export interface InternalEventSignal {
  id: string;
  workspaceId: number;
  eventType: string;
  depth: number;
}

export interface InternalEventSubscription {
  id: string;
  workspaceId: number;
  status: string;
  triggerType: string;
  currentVersion: number;
  triggerConfig: unknown;
}

export interface InternalEventMatch {
  automationId: string;
  version: number;
}

export const MAX_INTERNAL_EVENT_DEPTH = 8;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Resolve a trusted internal domain event against active, same-workspace
 * subscriptions. This function intentionally performs exact event-type
 * matching only: payload content never selects a tenant or grants authority.
 */
export function resolveInternalEventSubscriptions(
  signal: InternalEventSignal,
  subscriptions: readonly InternalEventSubscription[],
): InternalEventMatch[] {
  if (
    !Number.isSafeInteger(signal.workspaceId)
    || signal.workspaceId <= 0
    || typeof signal.id !== "string"
    || signal.id.length === 0
    || typeof signal.eventType !== "string"
    || signal.eventType.length === 0
    || !Number.isSafeInteger(signal.depth)
    || signal.depth < 0
    || signal.depth >= MAX_INTERNAL_EVENT_DEPTH
  ) return [];

  const matches = subscriptions.flatMap((subscription) => {
    if (
      subscription.workspaceId !== signal.workspaceId
      || subscription.status !== "active"
      || subscription.triggerType !== "internal_event"
      || !Number.isSafeInteger(subscription.currentVersion)
      || subscription.currentVersion < 1
      || !isRecord(subscription.triggerConfig)
    ) return [];

    const eventTypes = subscription.triggerConfig.eventTypes;
    if (
      !Array.isArray(eventTypes)
      || eventTypes.length === 0
      || !eventTypes.every((eventType) => typeof eventType === "string" && eventType.length > 0 && eventType.length <= 120)
      || !eventTypes.includes(signal.eventType)
    ) return [];

    return [{ automationId: subscription.id, version: subscription.currentVersion }];
  });

  // Stable ordering makes resolver output deterministic across database plans.
  return matches.sort((a, b) => a.automationId.localeCompare(b.automationId));
}

/** A stable logical-run key; retries of the same signal must not create a new run. */
export function internalEventRunIdempotencyKey(signalId: string, automationId: string): string {
  return `internal-event:${signalId}:${automationId}`;
}
