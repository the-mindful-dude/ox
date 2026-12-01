import { describe, expect, it } from "vitest";
import { normalizeCanonicalUrl } from "./website";

describe("normalizeCanonicalUrl", () => {
  it("removes fragments and common tracking parameters and sorts retained query parameters", () => {
    expect(normalizeCanonicalUrl("https://example.com/story/?utm_source=feed&b=2&a=1#section"))
      .toBe("https://example.com/story?a=1&b=2");
  });

  it("resolves relative canonical URLs against the fetched page", () => {
    expect(normalizeCanonicalUrl("../article?fbclid=abc", "https://example.com/news/today"))
      .toBe("https://example.com/article");
  });

  it("rejects non-HTTPS URLs, credentials, localhost and non-standard ports", () => {
    for (const value of [
      "http://example.com/article",
      "https://user:pass@example.com/article",
      "https://localhost/article",
      "https://127.0.0.1/article",
      "https://example.com:8443/article",
    ]) expect(() => normalizeCanonicalUrl(value)).toThrow();
  });

  it("preserves meaningful query parameters and root paths", () => {
    expect(normalizeCanonicalUrl("https://example.com/?page=2&lang=en"))
      .toBe("https://example.com/?lang=en&page=2");
  });
});
