import { ingestRssFeed } from "@/lib/research/rss";
import { ingestWebsiteArticle } from "@/lib/research/website";

export type SupportedResearchSourceType = "rss" | "website";

export type IngestedResearchEntry = {
  externalId: string;
  title: string;
  url: string;
  summary: string;
  description: string;
  canonicalUrl: string | null;
  contentHash: string | null;
  extractionStatus: "feed_excerpt" | "extracted";
  extractionError: null;
  author: string | null;
  publishedAt: string | null;
};

type ResearchSourceAdapter = {
  sourceType: SupportedResearchSourceType;
  ingest(sourceUrl: string): Promise<IngestedResearchEntry[]>;
};

const rssAdapter: ResearchSourceAdapter = {
  sourceType: "rss",
  async ingest(sourceUrl) {
    const entries = await ingestRssFeed(sourceUrl);
    return entries.map((entry) => ({
      ...entry,
      description: "",
      canonicalUrl: null,
      contentHash: null,
      extractionStatus: "feed_excerpt",
      extractionError: null,
      publishedAt: entry.publishedAt?.toISOString() ?? null,
    }));
  },
};

const websiteAdapter: ResearchSourceAdapter = {
  sourceType: "website",
  async ingest(sourceUrl) {
    const article = await ingestWebsiteArticle(sourceUrl);
    return [{
      ...article,
      publishedAt: article.publishedAt?.toISOString() ?? null,
    }];
  },
};

const adapters: Record<SupportedResearchSourceType, ResearchSourceAdapter> = {
  rss: rssAdapter,
  website: websiteAdapter,
};

export function isSupportedResearchSourceType(value: string): value is SupportedResearchSourceType {
  return Object.hasOwn(adapters, value);
}

export async function ingestResearchSource(
  sourceType: SupportedResearchSourceType,
  sourceUrl: string,
): Promise<IngestedResearchEntry[]> {
  return adapters[sourceType].ingest(sourceUrl);
}
