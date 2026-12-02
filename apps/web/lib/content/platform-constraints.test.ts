import { describe, expect, it } from "vitest";
import { countContentCodePoints, getPlatformPolicy, validateDraftContent } from "./platform-constraints";
describe("platform-aware content preflight", () => {
  it("applies conservative X and LinkedIn text caps", () => {
    expect(validateDraftContent("x", "x".repeat(280)).ok).toBe(true);
    expect(validateDraftContent("x", "x".repeat(281)).ok).toBe(false);
    expect(validateDraftContent("linkedin", "x".repeat(3000)).ok).toBe(true);
    expect(validateDraftContent("linkedin", "x".repeat(3001)).ok).toBe(false);
  });
  it("counts Unicode code points rather than UTF-16 code units", () => {
    expect(countContentCodePoints("A😀B")).toBe(3);
    expect(validateDraftContent("x", "😀".repeat(280)).ok).toBe(true);
    expect(validateDraftContent("x", "😀".repeat(281)).ok).toBe(false);
  });
  it("keeps Facebook Page and daily.dev drafts-only", () => {
    expect(getPlatformPolicy("facebook_page")?.publishSupported).toBe(false);
    expect(getPlatformPolicy("daily_dev")?.publishSupported).toBe(false);
    expect(getPlatformPolicy("x")?.publishSupported).toBe(true);
    expect(getPlatformPolicy("linkedin")?.publishSupported).toBe(true);
  });
  it("rejects empty and unknown platform content", () => {
    expect(validateDraftContent("x", "  ").ok).toBe(false);
    expect(validateDraftContent("mastodon", "hello").error).toBe("Unsupported publishing platform.");
  });
});
