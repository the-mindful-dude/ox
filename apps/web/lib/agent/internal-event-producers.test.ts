import { describe, expect, it } from "vitest";
import {
  isTrustedInternalEventProducer,
  nextInternalEventDepth,
} from "../../../../packages/agent-runtime/src/internal-event-producers";
import { MAX_INTERNAL_EVENT_DEPTH } from "../../../../packages/agent-runtime/src/automation-resolver";

describe("trusted internal event producer contracts", () => {
  it("allows only explicitly mapped producer and event pairs", () => {
    expect(isTrustedInternalEventProducer("content.lifecycle", "content.created")).toBe(true);
    expect(isTrustedInternalEventProducer("content.lifecycle", "content.approved")).toBe(true);
    expect(isTrustedInternalEventProducer("content.lifecycle", "content.scheduled")).toBe(true);
    expect(isTrustedInternalEventProducer("research.lifecycle", "research.ingested")).toBe(true);
    expect(isTrustedInternalEventProducer("research.lifecycle", "research.failed")).toBe(true);
    expect(isTrustedInternalEventProducer("agent.lifecycle", "agent.run.succeeded")).toBe(true);
    expect(isTrustedInternalEventProducer("publishing.lifecycle", "publishing.failed")).toBe(true);
    expect(isTrustedInternalEventProducer("content.lifecycle", "publishing.failed")).toBe(false);
    expect(isTrustedInternalEventProducer("user.input", "content.created")).toBe(false);
  });

  it("increments event depth and fails closed at the recursion boundary", () => {
    expect(nextInternalEventDepth(0)).toBe(1);
    expect(nextInternalEventDepth(MAX_INTERNAL_EVENT_DEPTH - 2)).toBe(MAX_INTERNAL_EVENT_DEPTH - 1);
    expect(nextInternalEventDepth(MAX_INTERNAL_EVENT_DEPTH - 1)).toBeNull();
    expect(nextInternalEventDepth(-1)).toBeNull();
    expect(nextInternalEventDepth(0.5)).toBeNull();
  });
});
