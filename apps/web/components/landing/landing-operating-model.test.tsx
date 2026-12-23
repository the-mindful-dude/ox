import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { getNextOperatingModuleIndex, isOperatingModelRotationPaused, LandingOperatingModel } from "./landing-operating-model";

describe("landing operating model", () => {
  it("cycles through all four layers and wraps back to the first", () => {
    expect([0, 1, 2, 3].map(getNextOperatingModuleIndex)).toEqual([1, 2, 3, 0]);
  });


  it("keeps user pause and system reduced-motion as independent pause reasons", () => {
    expect(isOperatingModelRotationPaused(false, false)).toBe(false);
    expect(isOperatingModelRotationPaused(true, false)).toBe(true);
    expect(isOperatingModelRotationPaused(false, true)).toBe(true);
    expect(isOperatingModelRotationPaused(true, true)).toBe(true);
  });

  it("renders a controllable automatic-rotation control and all operating layers", () => {
    const markup = renderToStaticMarkup(createElement(LandingOperatingModel));

    expect(markup).toContain('class="landing-modules"');
    expect(markup).toContain('<h2 id="modules-title">One system.<br/><em>Work in motion.</em></h2>');
    expect(markup).toContain('aria-label="Pause automatic rotation"');
    expect(markup).toContain("Signals");
    expect(markup).toContain("Agents");
    expect(markup).toContain("Automations");
    expect(markup).toContain("Governance");
    expect(markup).toContain("aria-pressed=\"true\"");
  });
});
