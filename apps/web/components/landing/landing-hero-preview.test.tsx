import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { getFloatingCardDragOffset, LandingHeroPreview } from "./landing-hero-preview";

describe("landing hero workspace preview", () => {
  it("renders the five distinct operational activity cards", () => {
    const markup = renderToStaticMarkup(createElement(LandingHeroPreview));
    const cards = markup.match(/class="[^"]*stage-floating-card/g) ?? [];

    expect(cards).toHaveLength(5);
    expect(markup).not.toContain("INTERFACE PREVIEW · ILLUSTRATIVE DATA");
    expect(markup).not.toContain("Drag any floating activity item to explore it.");
    expect(markup).toContain("Signal received");
    expect(markup).toContain("Execution activity");
    expect(markup).toContain("Approval required");
    expect(markup).toContain("Outcome recorded");
    expect(markup).toContain("Monitor recovered");
    expect(markup).toContain('aria-pressed="false"');
  });

  it("preserves the drag origin while applying pointer movement", () => {
    expect(
      getFloatingCardDragOffset(
        { x: 100, y: 80, offset: { x: 12, y: -8 } },
        { x: 128, y: 94 },
      ),
    ).toEqual({ x: 40, y: 6 });
  });

  it("keeps the existing offset when the pointer has not moved", () => {
    expect(
      getFloatingCardDragOffset(
        { x: 42, y: 18, offset: { x: -12, y: 9 } },
        { x: 42, y: 18 },
      ),
    ).toEqual({ x: -12, y: 9 });
  });

  it("bounds dragged cards so they cannot be moved out of the preview", () => {
    expect(
      getFloatingCardDragOffset(
        { x: 0, y: 0, offset: { x: 0, y: 0 } },
        { x: 900, y: -900 },
      ),
    ).toEqual({ x: 110, y: -86 });
  });
});
