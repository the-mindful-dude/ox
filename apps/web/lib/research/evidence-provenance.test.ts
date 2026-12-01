import { describe, expect, it } from "vitest";
import { analyzeEvidenceProvenance } from "./evidence-provenance";

describe("analyzeEvidenceProvenance", () => {
  it("counts publisher hosts and identifies exact repeated canonical URLs", () => {
    const result = analyzeEvidenceProvenance([
      { id: 1, url: "https://news.example.test/a", canonicalUrl: "https://news.example.test/story", summary: "First excerpt." },
      { id: 2, url: "https://mirror.example.test/story", canonicalUrl: "https://news.example.test/story", summary: "Different excerpt." },
      { id: 3, url: "https://journal.example.test/paper", summary: "A distinct source." },
    ]);
    expect(result.evidenceCount).toBe(3);
    expect(result.publisherHostCount).toBe(2);
    expect(result.duplicateGroups).toContainEqual({ evidenceIds: [1, 2], basis: "canonical_url" });
  });

  it("detects identical retained text and content hashes", () => {
    const sharedText = "The same retained article text. ".repeat(12);
    const result = analyzeEvidenceProvenance([
      { id: 4, url: "https://one.example.test/a", contentHash: "abc", summary: sharedText },
      { id: 5, url: "https://two.example.test/b", contentHash: "abc", summary: sharedText },
    ]);
    expect(result.duplicateGroups).toContainEqual({ evidenceIds: [4, 5], basis: "content_hash" });
    expect(result.duplicateGroups).toContainEqual({ evidenceIds: [4, 5], basis: "same_text" });
  });

  it("does not infer duplicates from short excerpts or host diversity", () => {
    const result = analyzeEvidenceProvenance([
      { id: 6, url: "https://one.example.test/a", summary: "Short." },
      { id: 7, url: "https://two.example.test/b", summary: "Also short." },
    ]);
    expect(result.publisherHostCount).toBe(2);
    expect(result.duplicateGroups).toEqual([]);
    expect(result.notes.join(" ")).toContain("does not prove editorial");
  });
});
