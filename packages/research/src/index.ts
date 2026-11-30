import type { SourceReference } from "@ox/domain";

export interface NormalizedFinding {
  canonicalUrl: string;
  title: string;
  sourceName: string;
  publishedAt: string | null;
  retrievedAt: string;
  excerpt: string | null;
  contentHash: string;
}

export function normalizeSourceReference(source: SourceReference): NormalizedFinding {
  const canonicalUrl = new URL(source.url);
  canonicalUrl.hash = "";
  canonicalUrl.searchParams.sort();
  return {
    canonicalUrl: canonicalUrl.toString(),
    title: source.title.trim(),
    sourceName: source.sourceName.trim(),
    publishedAt: source.publishedAt,
    retrievedAt: source.retrievedAt,
    excerpt: source.excerpt?.trim() ?? null,
    // Persistence adapter supplies a cryptographic hash.
    contentHash: "",
  };
}

export function rankFinding(input: {
  nicheRelevance: number;
  recency: number;
  novelty: number;
  evidenceQuality: number;
}): number {
  const values = Object.values(input);
  if (values.some(value => !Number.isFinite(value) || value < 0 || value > 1)) {
    throw new Error("Research ranking dimensions must be between 0 and 1.");
  }
  return Number((
    input.nicheRelevance * 0.35 +
    input.evidenceQuality * 0.3 +
    input.recency * 0.2 +
    input.novelty * 0.15
  ).toFixed(4));
}
