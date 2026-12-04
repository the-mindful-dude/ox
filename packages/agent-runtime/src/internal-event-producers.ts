import { MAX_INTERNAL_EVENT_DEPTH } from "./automation-resolver";

export const TRUSTED_INTERNAL_EVENT_PRODUCERS = {
  "content.lifecycle": ["content.created", "content.revised", "content.approved", "content.rejected", "content.revision_requested", "content.scheduled", "content.unscheduled"],
  "agent.lifecycle": ["agent.run.succeeded", "agent.run.failed", "agent.run.cancelled"],
  "research.lifecycle": ["research.ingested", "research.failed"],
  "publishing.lifecycle": [
    "publishing.uncertain",
    "publishing.retry_scheduled",
    "publishing.failed",
    "publishing.succeeded",
  ],
} as const;

export type TrustedInternalEventProducer = keyof typeof TRUSTED_INTERNAL_EVENT_PRODUCERS;

export function isTrustedInternalEventProducer(
  producer: string,
  eventType: string,
): producer is TrustedInternalEventProducer {
  return Object.prototype.hasOwnProperty.call(TRUSTED_INTERNAL_EVENT_PRODUCERS, producer)
    && (TRUSTED_INTERNAL_EVENT_PRODUCERS[producer as TrustedInternalEventProducer] as readonly string[])
      .includes(eventType);
}

/** Return null when emitting another event would exceed the recursion budget. */
export function nextInternalEventDepth(parentDepth: number): number | null {
  if (!Number.isSafeInteger(parentDepth) || parentDepth < 0 || parentDepth + 1 >= MAX_INTERNAL_EVENT_DEPTH) return null;
  return parentDepth + 1;
}
