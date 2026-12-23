import { describe, expect, it } from "vitest";
import { landingRevealSelectors } from "./landing-motion";

describe("landing viewport reveal targets", () => {
  it("reveals operating-model content without hiding its structural section", () => {
    expect(landingRevealSelectors).toContain(".modules-heading");
    expect(landingRevealSelectors).toContain(".module-experience");
    expect(landingRevealSelectors).not.toContain(".landing-modules");
  });

  it("does not apply hidden-until-visible behavior to structural landing sections", () => {
    expect(landingRevealSelectors).not.toContain(".landing-positioning");
    expect(landingRevealSelectors).not.toContain(".landing-how");
    expect(landingRevealSelectors).not.toContain(".landing-capabilities");
    expect(landingRevealSelectors).not.toContain(".landing-applications");
    expect(landingRevealSelectors).not.toContain(".landing-principles");
    expect(landingRevealSelectors).not.toContain(".landing-cta");
    expect(landingRevealSelectors).not.toContain(".landing-footer");
  });
});
