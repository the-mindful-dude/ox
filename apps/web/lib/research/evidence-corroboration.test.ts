import { describe, expect, it } from "vitest";
import { analyzeFindingCorroboration } from "./evidence-corroboration";

describe("analyzeFindingCorroboration", () => {
  it("distinguishes multiple publisher hosts without claiming independence", () => {
    const [result] = analyzeFindingCorroboration([{
      claim: "A cautious claim",
      assessment: "supporting",
      citations: [{ evidenceId: 1 }, { evidenceId: 2 }],
    }], [
      { evidenceId: 1, url: "https://www.one.example/story" },
      { evidenceId: 2, url: "https://two.example/report" },
    ]);
    expect(result).toMatchObject({
      distinctEvidenceCount: 2,
      distinctPublisherHostCount: 2,
      signal: "multiple_hosts",
    });
    expect(result?.note).toContain("not proof of independent ownership");
  });

  it("flags multiple records from the same publisher", () => {
    const [result] = analyzeFindingCorroboration([{
      claim: "Repeated publisher",
      assessment: "mixed",
      citations: [{ evidenceId: 1 }, { evidenceId: 2 }],
    }], [
      { evidenceId: 1, url: "https://news.example/a" },
      { evidenceId: 2, url: "https://news.example/b" },
    ]);
    expect(result?.signal).toBe("same_publisher");
  });

  it("deduplicates evidence IDs and flags repeated canonical URLs", () => {
    const [result] = analyzeFindingCorroboration([{
      claim: "Same URL",
      assessment: "supporting",
      citations: [{ evidenceId: 1 }, { evidenceId: 1 }, { evidenceId: 2 }],
    }], [
      { evidenceId: 1, url: "https://www.example.test/story/#section" },
      { evidenceId: 2, url: "https://example.test/story" },
    ]);
    expect(result).toMatchObject({
      citationCount: 3,
      distinctEvidenceCount: 2,
      containsRepeatedCanonicalUrl: true,
      signal: "same_publisher",
    });
  });

  it("does not count missing or unsafe source URLs", () => {
    const [result] = analyzeFindingCorroboration([{
      claim: "Unresolvable",
      assessment: "insufficient",
      citations: [{ evidenceId: 99 }],
    }], []);
    expect(result?.signal).toBe("no_citations");
    expect(result?.distinctEvidenceCount).toBe(0);
  });
});
