import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { fetchPublicHttps, isPublicInternetAddress } from "./safe-http";

const MAX_HTML_BYTES = 2_000_000;
const MAX_REDIRECTS = 4;
const MAX_TEXT_LENGTH = 24_000;
const TRACKING_PARAMS = /^(utm_[a-z0-9_]+|fbclid|gclid|dclid|mc_cid|mc_eid|ref_src)$/i;

export function normalizeCanonicalUrl(input: string, base?: string) {
  const url = new URL(input, base);
  if (url.protocol !== "https:" || url.username || url.password || !url.hostname ||
      url.hostname === "localhost" || url.hostname.endsWith(".localhost") || url.hostname.endsWith(".local") ||
      (url.port && url.port !== "443") || (isIP(url.hostname) !== 0 && !isPublicInternetAddress(url.hostname))) throw new Error("unsafe_website_url");
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) if (TRACKING_PARAMS.test(key)) url.searchParams.delete(key);
  url.searchParams.sort();
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString();
}

async function fetchHtml(initialUrl: string) {
  try {
    const response = await fetchPublicHttps(initialUrl, {
      maxBytes: MAX_HTML_BYTES,
      timeoutMs: 12_000,
      acceptContentType: /^(text\\/html|application\\/xhtml\\+xml)(?:;|$)/i,
    });
    return { html: response.body, fetchedUrl: response.fetchedUrl };
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    const mapped: Record<string, string> = {
      invalid_research_url: "unsafe_website_url",
      unsafe_research_url: "unsafe_website_url",
      unsafe_research_host: "unsafe_website_host",
      research_redirect_limit: "website_redirect_limit",
      research_http_error: "website_http_error",
      research_content_type: "website_content_type",
      research_response_too_large: "website_too_large",
      research_request_timeout: "website_timeout",
    };
    throw new Error(mapped[code] ?? "website_extraction_failed");
  }
}

function decodeEntities(value: string) {
  return value
    .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (match, digits: string) => {
      const point = Number(digits);
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match;
    })
    .replace(/&#x([\da-f]+);/gi, (match, digits: string) => {
      const point = Number.parseInt(digits, 16);
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match;
    });
}

function metaContent(html: string, key: string) {
  const tags = html.match(/<meta\b[^>]*>/gi) || [];
  for (const tag of tags) {
    const name = tag.match(/\b(?:name|property)\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase();
    if (name !== key.toLowerCase()) continue;
    return decodeEntities(tag.match(/\bcontent\s*=\s*["']([^"']*)["']/i)?.[1] || "").trim();
  }
  return "";
}

export function extractWebsiteArticle(html: string) {
  const title = metaContent(html, "og:title") ||
    decodeEntities(html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "").replace(/<[^>]*>/g, " ").trim();
  const description = metaContent(html, "description") || metaContent(html, "og:description");
  const author = metaContent(html, "author") || metaContent(html, "article:author");
  const published = metaContent(html, "article:published_time") || metaContent(html, "datePublished");
  const canonicalHref = html.match(/<link\b(?=[^>]*\brel\s*=\s*["'][^"']*canonical[^"']*["'])[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>/i)?.[1] || "";
  const article = html.match(/<(?:article|main)\b[^>]*>([\s\S]*?)<\/(?:article|main)\s*>/i)?.[1] || html.match(/<body\b[^>]*>([\s\S]*?)<\/body\s*>/i)?.[1] || html;
  const text = decodeEntities(article
    .replace(/<(script|style|noscript|svg|nav|footer|header|aside|form|button|iframe|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<(?:br|hr)\b[^>]*>/gi, "\n")
    .replace(/<\/(?:p|div|section|article|h[1-6]|li|blockquote|tr)\s*>/gi, "\n")
    .replace(/<[^>]+>/g, " "))
    .replace(/[\t\f\v ]+/g, " ")
    .replace(/\n\s*/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, MAX_TEXT_LENGTH);
  if (text.length < 200) throw new Error("website_article_too_short");
  const parsedDate = published ? new Date(published) : null;
  return {
    title: (title || "Untitled article").slice(0, 500),
    description: description.slice(0, 2000),
    author: author.slice(0, 300) || null,
    publishedAt: parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate : null,
    canonicalHref,
    text,
  };
}

export type WebsiteArticle = {
  externalId: string;
  canonicalUrl: string;
  url: string;
  title: string;
  summary: string;
  description: string;
  author: string | null;
  publishedAt: Date | null;
  contentHash: string;
  extractionStatus: "extracted";
  extractionError: null;
};

export async function ingestWebsiteArticle(inputUrl: string): Promise<WebsiteArticle> {
  const { html, fetchedUrl } = await fetchHtml(inputUrl);
  const article = extractWebsiteArticle(html);
  let canonicalUrl = normalizeCanonicalUrl(fetchedUrl);
  if (article.canonicalHref) {
    try {
      const candidate = normalizeCanonicalUrl(article.canonicalHref, fetchedUrl);
      if (new URL(candidate).hostname === new URL(fetchedUrl).hostname) canonicalUrl = candidate;
    } catch {
      // Ignore invalid or cross-host canonical declarations; retain the fetched URL.
    }
  }
  const contentHash = createHash("sha256").update(article.text).digest("hex");
  return {
    externalId: canonicalUrl,
    canonicalUrl,
    url: normalizeCanonicalUrl(fetchedUrl),
    title: article.title,
    summary: article.text,
    description: article.description,
    author: article.author,
    publishedAt: article.publishedAt,
    contentHash,
    extractionStatus: "extracted",
    extractionError: null,
  };
}
