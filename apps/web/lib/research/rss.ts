import { fetchPublicHttps } from "./safe-http";

const MAX_FEED_BYTES = 1_500_000;
const MAX_ITEMS = 40;
const MAX_REDIRECTS = 3;

async function fetchFeed(initialUrl: string) {
  try {
    const response = await fetchPublicHttps(initialUrl, {
      maxBytes: MAX_FEED_BYTES,
      timeoutMs: 10_000,
      acceptContentType: /(xml|rss|atom)/i,
    });
    return response.body;
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    const mapped: Record<string, string> = {
      invalid_research_url: "invalid_feed_url",
      unsafe_research_url: "unsafe_feed_url",
      unsafe_research_host: "unsafe_feed_host",
      research_redirect_limit: "feed_redirect_limit",
      research_http_error: "feed_http_error",
      research_content_type: "feed_content_type",
      research_response_too_large: "feed_too_large",
      research_request_timeout: "feed_timeout",
    };
    throw new Error(mapped[code] ?? "feed_ingestion_failed");
  }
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
