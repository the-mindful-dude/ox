import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const MAX_FEED_BYTES = 1_500_000;
const MAX_ITEMS = 40;
const MAX_REDIRECTS = 3;

function isPrivateAddress(address: string) {
  if (isIP(address) === 4) {
    const parts = address.split(".").map(Number);
    const [a = 0, b = 0] = parts;
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 0 || b === 168)) ||
      (a === 198 && (b === 18 || b === 19 || b === 51)) ||
      (a === 203 && b === 0);
  }
  const value = address.toLowerCase();
  return value === "::" || value === "::1" || value.startsWith("fc") ||
    value.startsWith("fd") || value.startsWith("fe8") || value.startsWith("fe9") ||
    value.startsWith("fea") || value.startsWith("feb") || value.startsWith("::ffff:") ||
    value.startsWith("2001:db8:") || value.startsWith("ff");
}

async function validatePublicHttpsUrl(input: string) {
  let url: URL;
  try { url = new URL(input); } catch { throw new Error("invalid_feed_url"); }
  if (url.protocol !== "https:" || (url.port && url.port !== "443") || url.username || url.password || !url.hostname ||
      url.hostname === "localhost" || url.hostname.endsWith(".localhost") ||
      url.hostname.endsWith(".local")) throw new Error("unsafe_feed_url");
  const literalIp = isIP(url.hostname);
  const addresses = literalIp
    ? [{ address: url.hostname }]
    : await lookup(url.hostname, { all: true, verbatim: true }).catch(() => []);
  if (!addresses.length || addresses.some((entry) => isPrivateAddress(entry.address))) {
    throw new Error("unsafe_feed_host");
  }
  return url;
}

async function fetchFeed(initialUrl: string) {
  let current = initialUrl;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    const url = await validatePublicHttpsUrl(current);
    const response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
      headers: { accept: "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9", "user-agent": "OX-Research/0.1 (+https://ox-ebon.vercel.app)" },
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => undefined);
      if (!location || redirects === MAX_REDIRECTS) throw new Error("feed_redirect_limit");
      current = new URL(location, url).toString();
      continue;
    }
    if (!response.ok) throw new Error("feed_http_error");
    const contentType = response.headers.get("content-type") || "";
    if (!/(xml|rss|atom)/i.test(contentType)) throw new Error("feed_content_type");
    const declaredLength = Number(response.headers.get("content-length") || 0);
    if (declaredLength > MAX_FEED_BYTES) throw new Error("feed_too_large");
    if (!response.body) throw new Error("feed_empty");
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_FEED_BYTES) { await reader.cancel(); throw new Error("feed_too_large"); }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return new TextDecoder().decode(bytes);
  }
  throw new Error("feed_redirect_limit");
}

function decodeCodePoint(entity: string, digits: string, radix: number) {
  const point = parseInt(digits, radix);
  if (!Number.isInteger(point) || point < 0 || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) {
    return entity;
  }
  return String.fromCodePoint(point);
}

function decodeXml(value: string) {
  return value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#(\d+);/g, (entity, digits: string) => decodeCodePoint(entity, digits, 10))
    .replace(/&#x([\da-f]+);/gi, (entity, digits: string) => decodeCodePoint(entity, digits, 16))
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function tag(block: string, name: string) {
  const match = block.match(new RegExp("<(?:[\\w.-]+:)?" + name + "\\b[^>]*>([\\s\\S]*?)</(?:[\\w.-]+:)?" + name + "\\s*>", "i"));
  return match?.[1] ? decodeXml(match[1]) : "";
}

function itemLink(block: string, feedUrl: string) {
  const linkTags = [...block.matchAll(/<(?:[\w.-]+:)?link\b([^>]*)\/?\s*>/gi)];
  const candidates = linkTags.map((match) => {
    const attributes = match[1] || "";
    const href = attributes.match(/\bhref=["']([^"']+)["']/i)?.[1];
    const rel = attributes.match(/\brel=["']([^"']+)["']/i)?.[1]?.toLowerCase();
    return { href, rel };
  });
  const selected = candidates.find((candidate) => candidate.href && (!candidate.rel || candidate.rel === "alternate"))
    || candidates.find((candidate) => candidate.href && candidate.rel !== "self" && candidate.rel !== "enclosure");
  const rawLink = selected?.href || tag(block, "link");
  try {
    const parsed = new URL(rawLink, feedUrl);
    return parsed.protocol === "https:" ? parsed.toString() : "";
  } catch {
    return "";
  }
}

export type ParsedFeedItem = { externalId: string; title: string; url: string; summary: string; author: string | null; publishedAt: Date | null };

export async function ingestRssFeed(feedUrl: string): Promise<ParsedFeedItem[]> {
  const xml = await fetchFeed(feedUrl);
  const blocks = [...xml.matchAll(/<(item|entry)\b[^>]*>[\s\S]*?<\/\1\s*>/gi)].slice(0, MAX_ITEMS);
  return blocks.map(([block]) => {
    const title = tag(block, "title").slice(0, 500);
    const url = itemLink(block, feedUrl);
    const id = tag(block, "guid") || tag(block, "id") || url;
    const summary = (tag(block, "description") || tag(block, "summary") || tag(block, "content") || tag(block, "encoded")).slice(0, 6000);
    const author = tag(block, "author") || tag(block, "creator") || null;
    const dateText = tag(block, "pubDate") || tag(block, "published") || tag(block, "updated");
    const parsedDate = dateText ? new Date(dateText) : null;
    return {
      externalId: (id || url || title).slice(0, 1500),
      title: title || "Untitled feed item",
      url,
      summary,
      author: author?.slice(0, 300) || null,
      publishedAt: parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate : null,
    };
  }).filter((item) => item.url && item.externalId);
}
