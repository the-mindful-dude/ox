import { describe, expect, it } from "vitest";
import { createRequestGeneration } from "./async-request-generation";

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
    expect(requests.isCurrent(requests.begin())).toBe(false);
  });
});
