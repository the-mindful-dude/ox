import { describe, expect, it } from "vitest";
import { validateSemanticRanking } from "./semantic-ranking";

describe("validateSemanticRanking", () => {
  it("sorts valid rankings and preserves bounded grounded rationales", () => {
    const result = validateSemanticRanking(JSON.stringify({ rankings: [
      { evidenceId: 2, relevanceScore: 81, rationale: "The excerpt directly addresses the mechanism." },
      { evidenceId: 1, relevanceScore: 32, rationale: "The excerpt mentions the topic but not the outcome." },
    ] }), [1, 2]);
    expect(result.map((item) => item.evidenceId)).toEqual([2, 1]);
  });

  it("accepts fenced JSON output", () => {
    const result = validateSemanticRanking('```json\n{"rankings":[{"evidenceId":4,"relevanceScore":50,"rationale":"Partial topical relevance."}]}\n```', [4]);
    expect(result[0]?.relevanceScore).toBe(50);
  });

  it("rejects invented, duplicate, missing and invalid evidence IDs", () => {
    expect(() => validateSemanticRanking(JSON.stringify({ rankings: [
      { evidenceId: 9, relevanceScore: 90, rationale: "Invented evidence." },
    ] }), [1])).toThrow();
    expect(() => validateSemanticRanking(JSON.stringify({ rankings: [
      { evidenceId: 1, relevanceScore: 90, rationale: "First." },
      { evidenceId: 1, relevanceScore: 80, rationale: "Duplicate." },
    ] }), [1])).toThrow();
    expect(() => validateSemanticRanking(JSON.stringify({ rankings: [] }), [1])).toThrow();
    expect(() => validateSemanticRanking(JSON.stringify({ rankings: [
      { evidenceId: 1, relevanceScore: 101, rationale: "Out of range." },
    ] }), [1])).toThrow();
  });

  it("rejects malformed JSON and missing rationales", () => {
    expect(() => validateSemanticRanking("not json", [1])).toThrow();
    expect(() => validateSemanticRanking(JSON.stringify({ rankings: [
      { evidenceId: 1, relevanceScore: 40, rationale: "" },
    ] }), [1])).toThrow();
  });
});
