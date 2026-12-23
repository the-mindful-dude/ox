import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LandingOperatingModel } from "./landing-operating-model";

describe("landing operating model", () => {
  it("renders a controllable automatic-rotation control and all operating layers", () => {
    const markup = renderToStaticMarkup(createElement(LandingOperatingModel));

    expect(markup).toContain('aria-label="Pause automatic rotation"');
    expect(markup).toContain("Signals");
    expect(markup).toContain("Agents");
    expect(markup).toContain("Automations");
    expect(markup).toContain("Governance");
    expect(markup).toContain("aria-pressed=\"true\"");
  });
});
