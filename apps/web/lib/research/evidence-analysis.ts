const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "been", "by", "for", "from",
  "how", "in", "into", "is", "it", "of", "on", "or", "that", "the", "their",
  "this", "to", "was", "were", "what", "when", "where", "which", "who", "why",
  "will", "with", "would", "can", "could", "should", "about", "after", "before",
  "between", "does", "do", "has", "have", "had", "than", "then", "these", "those",
]);

function tokenize(value: string): string[] {
  return (value.toLowerCase().normalize("NFKD").match(/[\p{L}\p{N}]{2,}/gu) ?? [])
    .filter((token) => !STOP_WORDS.has(token));
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

export type EvidenceInput = {
  id: number;
  title: string;
  summary: string;
  url: string;
  sourceLabel: string;
  publishedAt: Date | string | null;
  extractionStatus?: "feed_excerpt" | "extracted" | "failed";
  description?: string | null;
  author?: string | null;
  canonicalUrl?: string | null;
  contentHash?: string | null;
};

export type EvidenceAnalysis = EvidenceInput & {
  relevanceScore: number;
  matchedTerms: string[];
  matchedPassages: string[];
  assessment: "unassessed";
  assessmentNote: string;
  excerptBasis: "feed_excerpt" | "article_text" | "title_only";
  metadataCompleteness: number;
  completenessSignals: string[];
};

function passageScore(passage: string, queryTerms: string[]) {
  const words = new Set(tokenize(passage));
  return queryTerms.filter((term) => words.has(term)).length;
}

/**
 * Transparent lexical baseline. Title matches carry 2x weight; summary matches
 * carry 1x. The score is weighted query-term coverage, not a probability or
 * a measure of factual support.
 */
export function analyzeEvidence(question: string, evidence: EvidenceInput[]): EvidenceAnalysis[] {
  const queryTerms = unique(tokenize(question));
  return evidence.map((item) => {
    const titleTerms = new Set(tokenize(item.title));
    const summaryTerms = new Set(tokenize(item.summary));
    const matchedTerms = queryTerms.filter((term) => titleTerms.has(term) || summaryTerms.has(term));
    const weightedCoverage = queryTerms.length === 0 ? 0 : queryTerms.reduce((total, term) => {
      return total + (titleTerms.has(term) ? 2 : summaryTerms.has(term) ? 1 : 0);
    }, 0) / (queryTerms.length * 2);
    const sentences = item.summary
      .split(/(?<=[.!?])\s+|\n+/)
      .map((sentence) => sentence.trim())
      .filter(Boolean);
    const matchedPassages = sentences
      .map((passage, index) => ({ passage, index, score: passageScore(passage, queryTerms) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .slice(0, 3)
      .map((entry) => entry.passage.slice(0, 700));
    const completenessSignals: string[] = [];
    let metadataCompleteness = 0;
    if (item.summary.trim().length >= 200) { metadataCompleteness += item.extractionStatus === "extracted" ? 45 : 30; completenessSignals.push(item.extractionStatus === "extracted" ? "Article text extracted" : "Feed excerpt retained"); }
    if (item.author?.trim()) { metadataCompleteness += 10; completenessSignals.push("Author metadata"); }
    if (item.publishedAt) { metadataCompleteness += 10; completenessSignals.push("Publication date"); }
    if (item.description?.trim()) { metadataCompleteness += 10; completenessSignals.push("Description metadata"); }
    if (item.canonicalUrl?.trim()) { metadataCompleteness += 10; completenessSignals.push("Canonical URL"); }
    if (item.contentHash?.trim()) { metadataCompleteness += 5; completenessSignals.push("Content hash"); }
    if (item.title.trim()) { metadataCompleteness += 10; completenessSignals.push("Title metadata"); }
    return {
      ...item,
      relevanceScore: Math.round(weightedCoverage * 100),
      matchedTerms,
      matchedPassages,
      assessment: "unassessed" as const,
      assessmentNote: "Lexical overlap cannot establish whether this source supports or contradicts the research question.",
      excerptBasis: !item.summary.trim() ? "title_only" as const : item.extractionStatus === "extracted" ? "article_text" as const : "feed_excerpt" as const,
      metadataCompleteness: Math.min(100, metadataCompleteness),
      completenessSignals,
    };
  }).sort((a, b) => b.relevanceScore - a.relevanceScore || a.id - b.id);
}
