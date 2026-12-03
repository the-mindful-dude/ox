import { describe, expect, it } from "vitest";
import { createWorkspaceSlug, normalizeWorkspaceName } from "./workspace-naming";

describe("workspace naming", () => {
  it("normalizes user-entered names without changing their intended words", () => {
    expect(normalizeWorkspaceName("  Product   Operations  ")).toBe("Product Operations");
    expect(normalizeWorkspaceName(null)).toBe("");
    expect(normalizeWorkspaceName(42)).toBe("");
  });

  it("creates URL-safe slugs and preserves a unique suffix", () => {
    expect(createWorkspaceSlug("Product Operations", "a1b2c3d4")).toBe("product-operations-a1b2c3d4");
    expect(createWorkspaceSlug("Café & Research", "12345678")).toBe("cafe-research-12345678");
  });

  it("bounds the human-readable slug segment", () => {
    const slug = createWorkspaceSlug("A".repeat(90), "12345678");
    expect(slug.length).toBeLessThanOrEqual(57);
    expect(slug).toMatch(/^[a-z0-9-]+$/);
  });

  it("uses a stable fallback for names without URL-safe characters", () => {
    expect(createWorkspaceSlug("✨", "12345678")).toBe("workspace-12345678");
  });
});
