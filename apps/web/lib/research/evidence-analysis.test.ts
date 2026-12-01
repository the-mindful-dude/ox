import { describe, expect, it } from "vitest";
import { analyzeEvidence } from "./evidence-analysis";

describe("analyzeEvidence", () => {
  it("ranks title matches above summary-only matches and extracts matching excerpts", () => {
    const result = analyzeEvidence("How does solar energy affect rural healthcare?", [
      {
        id: 1, title: "Solar energy and rural healthcare access",
        summary: "Reliable electricity can improve vaccine storage in rural clinics. Funding remains a challenge.",
        url: "https://example.test/solar", sourceLabel: "Energy journal", publishedAt: null,
      },
      {
        id: 2, title: "A report about public infrastructure",
        summary: "Solar energy can improve healthcare access in rural communities.",
        url: "https://example.test/report", sourceLabel: "Policy report", publishedAt: null,
      },
    ]);

    expect(result[0]?.id).toBe(1);
    expect(result[0]?.relevanceScore).toBeGreaterThan(result[1]?.relevanceScore ?? 0);
    expect(result[0]?.matchedTerms).toEqual(expect.arrayContaining(["solar", "energy", "rural", "healthcare"]));
    expect(result[0]?.matchedPassages[0]).toContain("vaccine storage");
  });

  it("marks evidence as unassessed and never labels lexical overlap as support", () => {
    const [result] = analyzeEvidence("Does the intervention reduce costs?", [{
      id: 3, title: "Intervention costs increase", summary: "The programme increased costs in the first year.",
      url: "https://example.test/costs", sourceLabel: "Study", publishedAt: null,
    }]);

    expect(result?.assessment).toBe("unassessed");
    expect(result?.assessmentNote).toContain("cannot establish");
  });

  it("handles questions without meaningful tokens and summaries without sentences", () => {
    const [result] = analyzeEvidence("How is it?", [{
      id: 4, title: "Untitled", summary: "", url: "https://example.test/empty",
      sourceLabel: "Feed", publishedAt: null,
    }]);

    expect(result?.relevanceScore).toBe(0);
    expect(result?.matchedTerms).toEqual([]);
    expect(result?.matchedPassages).toEqual([]);
    expect(result?.excerptBasis).toBe("title_only");
  });

  it("returns deterministic ordering for equal scores", () => {
    const result = analyzeEvidence("climate policy", [2, 1].map((id) => ({
      id, title: "Climate policy", summary: "Climate policy update.",
      url: "https://example.test/" + id, sourceLabel: "Feed", publishedAt: null,
    })));
    expect(result.map((item) => item.id)).toEqual([1, 2]);
  });

  it("reports metadata completeness without presenting it as credibility", () => {
    const [complete] = analyzeEvidence("solar health", [{
      id: 8, title: "Solar energy and health", summary: "A".repeat(300), description: "A study description",
      author: "Research team", canonicalUrl: "https://example.test/canonical",
      contentHash: "abc123", extractionStatus: "extracted",
      url: "https://example.test/source", sourceLabel: "Journal",
      publishedAt: "2026-11-30T00:00:00.000Z",
    }]);
    const [sparse] = analyzeEvidence("solar health", [{
      id: 9, title: "Solar energy and health", summary: "Short excerpt",
      url: "https://example.test/source", sourceLabel: "Feed", publishedAt: null,
    }]);
    expect(complete?.metadataCompleteness).toBe(100);
    expect(complete?.completenessSignals).toContain("Content hash");
    expect(sparse?.metadataCompleteness).toBe(10);
    expect(sparse?.completenessSignals).not.toContain("Author metadata");
  });

});
