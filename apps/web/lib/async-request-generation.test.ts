import { describe, expect, it } from "vitest";
import { createRequestGeneration, isConversationRouteChange } from "./async-request-generation";

describe("request generation", () => {
  it("allows only the latest overlapping request to publish results", () => {
    const requests = createRequestGeneration();
    const first = requests.begin();
    const second = requests.begin();
    expect(requests.isCurrent(first)).toBe(false);
    expect(requests.isCurrent(second)).toBe(true);
  });

  it("invalidates in-flight work when the owning view changes", () => {
    const requests = createRequestGeneration();
    const pending = requests.begin();
    requests.invalidate();
    expect(requests.isCurrent(pending)).toBe(false);
  });

  it("keeps a completed request current until another request begins", () => {
    const requests = createRequestGeneration();
    const current = requests.begin();
    expect(requests.isCurrent(current)).toBe(true);
    const next = requests.begin();
    expect(requests.isCurrent(current)).toBe(false);
    expect(requests.isCurrent(next)).toBe(true);
  });
});

describe("conversation route synchronization", () => {
  it("does not reset state when the first-message route confirms the active conversation", () => {
    expect(isConversationRouteChange(42, 42)).toBe(false);
  });

  it("resets state when navigating between persisted conversations", () => {
    expect(isConversationRouteChange(41, 42)).toBe(true);
  });

  it("recognizes navigation between a conversation and the new-chat route", () => {
    expect(isConversationRouteChange(41, null)).toBe(true);
    expect(isConversationRouteChange(null, 41)).toBe(true);
  });
});
