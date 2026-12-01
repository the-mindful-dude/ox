import { lookup } from "node:dns/promises";
import { createHash } from "node:crypto";
import { isIP } from "node:net";

const MAX_HTML_BYTES = 2_000_000;
const MAX_REDIRECTS = 4;
const MAX_TEXT_LENGTH = 24_000;
const TRACKING_PARAMS = /^(utm_[a-z0-9_]+|fbclid|gclid|dclid|mc_cid|mc_eid|ref_src)$/i;

function isPrivateAddress(address: string) {
  if (isIP(address) === 4) {
    const [a = 0, b = 0] = address.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 0 || b === 168)) ||
      (a === 198 && (b === 18 || b === 19 || b === 51)) || (a === 203 && b === 0);
  }
  const value = address.toLowerCase();
  return value === "::" || value === "::1" || value.startsWith("fc") || value.startsWith("fd") ||
    value.startsWith("fe8") || value.startsWith("fe9") || value.startsWith("fea") ||
    value.startsWith("feb") || value.startsWith("::ffff:") || value.startsWith("2001:db8:") || value.startsWith("ff");
}

export function normalizeCanonicalUrl(input: string, base?: string) {
  const url = new URL(input, base);
  if (url.protocol !== "https:" || url.username || url.password || !url.hostname ||
      url.hostname === "localhost" || url.hostname.endsWith(".localhost") || url.hostname.endsWith(".local") ||
      (url.port && url.port !== "443") || (isIP(url.hostname) !== 0 && isPrivateAddress(url.hostname))) throw new Error("unsafe_website_url");
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) if (TRACKING_PARAMS.test(key)) url.searchParams.delete(key);
  url.searchParams.sort();
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString();
}

async function validatePublicUrl(input: string) {
  const canonical = normalizeCanonicalUrl(input);
  const url = new URL(canonical);
  const literal = isIP(url.hostname);
  const addresses = literal ? [{ address: url.hostname }] :
    await lookup(url.hostname, { all: true, verbatim: true }).catch(() => []);
  if (!addresses.length || addresses.some(({ address }) => isPrivateAddress(address))) throw new Error("unsafe_website_host");
  return url;
}

async function fetchHtml(initialUrl: string) {
  let current = initialUrl;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    const url = await validatePublicUrl(current);
    const response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(12_000),
      headers: {
        accept: "text/html,application/xhtml+xml;q=0.9",
        "user-agent": "OX-Research/0.1 (+https://ox-ebon.vercel.app)",
      },
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => undefined);
      if (!location || redirects === MAX_REDIRECTS) throw new Error("website_redirect_limit");
      current = new URL(location, url).toString();
      continue;
    }
    if (!response.ok) throw new Error("website_http_error");
    const contentType = response.headers.get("content-type") || "";
    if (!/^(text\/html|application\/xhtml\+xml)(?:;|$)/i.test(contentType)) throw new Error("website_content_type");
    const declaredLength = Number(response.headers.get("content-length") || 0);
    if (declaredLength > MAX_HTML_BYTES) throw new Error("website_too_large");
    if (!response.body) throw new Error("website_empty");
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_HTML_BYTES) { await reader.cancel(); throw new Error("website_too_large"); }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return { html: new TextDecoder().decode(bytes), fetchedUrl: url.toString() };
  }
  throw new Error("website_redirect_limit");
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
  const initial = await validatePublicUrl(inputUrl);
  const { html, fetchedUrl } = await fetchHtml(initial.toString());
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
