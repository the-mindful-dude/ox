import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:dns/promises", () => ({
  lookup: vi.fn(async (hostname: string) => [{
    address: hostname === "private.example" ? "10.0.0.8" : "93.184.216.34",
    family: 4,
  }]),
}));

import { lookup } from "node:dns/promises";
import { ingestRssFeed } from "./rss";

const feedUrl = "https://feeds.example.test/research.xml";
const publicAddress = [{ address: "93.184.216.34", family: 4 as const }];

function respondWith(xml: string, headers: Record<string, string> = { "content-type": "application/rss+xml" }) {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(xml, { status: 200, headers })));
}

describe("ingestRssFeed", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    vi.stubGlobal("fetch", vi.fn());
    vi.mocked(lookup).mockResolvedValue(publicAddress);
  });

  it("parses RSS items, CDATA summaries, publication dates and stable GUIDs", async () => {
    respondWith(`<?xml version="1.0"?>
      <rss><channel><item>
        <title>Research update</title>
        <link>https://publisher.example.test/story/1</link>
        <guid isPermaLink="false">story-1</guid>
        <description><![CDATA[<p>Useful <strong>research</strong> &amp; context</p>]]></description>
        <author>Editor</author>
        <pubDate>Tue, 01 Dec 2026 08:00:00 GMT</pubDate>
      </item></channel></rss>`);

    await expect(ingestRssFeed(feedUrl)).resolves.toEqual([{
      externalId: "story-1",
      title: "Research update",
      url: "https://publisher.example.test/story/1",
      summary: "Useful research & context",
      author: "Editor",
      publishedAt: new Date("2026-12-01T08:00:00.000Z"),
    }]);
  });

  it("prefers an Atom alternate link over self links", async () => {
    respondWith(`<feed xmlns="http://www.w3.org/2005/Atom"><entry>
      <id>tag:publisher.example.test,2026:2</id>
      <title>Atom story</title>
      <link rel="self" href="https://feeds.example.test/items/2"/>
      <link rel="alternate" type="text/html" href="https://publisher.example.test/story/2"/>
      <summary type="html">&lt;p&gt;A concise summary&lt;/p&gt;</summary>
      <author><name>Researcher</name></author>
      <updated>2026-12-01T09:30:00Z</updated>
    </entry></feed>`, { "content-type": "application/atom+xml" });

    const [item] = await ingestRssFeed(feedUrl);
    expect(item).toMatchObject({
      externalId: "tag:publisher.example.test,2026:2",
      title: "Atom story",
      url: "https://publisher.example.test/story/2",
      summary: "A concise summary",
      author: "Researcher",
      publishedAt: new Date("2026-12-01T09:30:00.000Z"),
    });
  });

  it("reads namespaced RSS creator and content:encoded fields", async () => {
    respondWith(`<rss xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:content="http://purl.org/rss/1.0/modules/content/">
      <channel><item><title>Namespaced item</title>
        <link>https://publisher.example.test/story/3</link>
        <dc:creator>Analyst</dc:creator>
        <content:encoded><![CDATA[<p>Full article body</p>]]></content:encoded>
      </item></channel>
    </rss>`);

    const [item] = await ingestRssFeed(feedUrl);
    expect(item.author).toBe("Analyst");
    expect(item.summary).toBe("Full article body");
  });

  it("drops non-HTTPS item links and keeps malformed numeric entities from crashing the feed", async () => {
    respondWith(`<rss><channel>
      <item><title>Unsafe</title><link>http://publisher.example.test/story</link></item>
      <item><title>Safe &#x110000; item</title><link>https://publisher.example.test/story</link></item>
    </channel></rss>`);

    const items = await ingestRssFeed(feedUrl);
    expect(items).toHaveLength(1);
    expect(items[0]?.title).toContain("&#x110000;");
  });

  it("caps parsed feed entries at forty", async () => {
    const items = Array.from({ length: 45 }, (_, index) =>
      `<item><guid>${index}</guid><title>Story ${index}</title><link>https://publisher.example.test/${index}</link></item>`,
    ).join("");
    respondWith(`<rss><channel>${items}</channel></rss>`);

    await expect(ingestRssFeed(feedUrl)).resolves.toHaveLength(40);
  });

  it("rejects non-standard HTTPS ports before making a request", async () => {
    await expect(ingestRssFeed("https://feeds.example.test:8443/feed.xml")).rejects.toThrow("unsafe_feed_url");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects private IP literals and private DNS results", async () => {
    await expect(ingestRssFeed("https://127.0.0.1/feed.xml")).rejects.toThrow("unsafe_feed_host");
    await expect(ingestRssFeed("https://private.example/feed.xml")).rejects.toThrow("unsafe_feed_host");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("revalidates redirect destinations before following them", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, {
      status: 302,
      headers: { location: "https://private.example/internal" },
    })));

    await expect(ingestRssFeed(feedUrl)).rejects.toThrow("unsafe_feed_host");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("rejects responses that do not identify as XML feeds", async () => {
    respondWith("<html>not a feed</html>", { "content-type": "text/html" });
    await expect(ingestRssFeed(feedUrl)).rejects.toThrow("feed_content_type");
  });
});
