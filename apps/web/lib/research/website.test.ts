import { describe, expect, it } from "vitest";
import { extractWebsiteArticle, normalizeCanonicalUrl } from "./website";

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

describe("extractWebsiteArticle", () => {
  it("prefers article content and captures standard metadata", () => {
    const html = `<!doctype html><html><head>
      <title>Fallback title</title>
      <meta property="og:title" content="A useful article">
      <meta name="description" content="Article summary">
      <meta name="author" content="Research Desk">
      <meta property="article:published_time" content="2026-11-30T10:00:00Z">
      <link rel="canonical" href="https://example.com/reports/article?utm_source=rss">
    </head><body><nav>Navigation noise</nav><article><h1>Heading</h1>
      <p>${"A substantial article paragraph about evidence and research. ".repeat(8)}</p>
      <script>ignoreThis()</script></article><footer>Footer noise</footer></body></html>`;
    const article = extractWebsiteArticle(html);
    expect(article.title).toBe("A useful article");
    expect(article.description).toBe("Article summary");
    expect(article.author).toBe("Research Desk");
    expect(article.text).toContain("substantial article paragraph");
    expect(article.text).not.toContain("Navigation noise");
    expect(article.text).not.toContain("ignoreThis");
    expect(article.canonicalHref).toContain("example.com/reports/article");
    expect(article.publishedAt?.toISOString()).toBe("2026-11-30T10:00:00.000Z");
  });

  it("rejects pages with too little extractable article text", () => {
    expect(() => extractWebsiteArticle("<html><body><nav>Menu</nav><p>Short</p></body></html>"))
      .toThrow("website_article_too_short");
  });
});
