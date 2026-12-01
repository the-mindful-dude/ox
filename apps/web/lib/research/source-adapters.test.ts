import { describe, expect, it } from "vitest";
import { isSupportedResearchSourceType } from "./source-adapters";

describe("research source adapter registry", () => {
  it("supports only adapters that are currently implemented", () => {
    expect(isSupportedResearchSourceType("rss")).toBe(true);
    expect(isSupportedResearchSourceType("website")).toBe(true);
  });

  it("does not advertise unimplemented provider integrations", () => {
    expect(isSupportedResearchSourceType("reddit")).toBe(false);
    expect(isSupportedResearchSourceType("daily_dev")).toBe(false);
    expect(isSupportedResearchSourceType("x")).toBe(false);
    expect(isSupportedResearchSourceType("custom")).toBe(false);
  });
});
