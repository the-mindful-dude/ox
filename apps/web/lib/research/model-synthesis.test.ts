import { describe, expect, it } from "vitest";
import { validateModelSynthesis } from "./model-synthesis";

const source = {
  id: 7,
  title: "Rural clinic energy study",
  summary: "Reliable solar power improved vaccine refrigeration in rural clinics. Maintenance costs remained high after installation.",
};

describe("validateModelSynthesis", () => {
  it("keeps citations only when the quote exists in the retained source excerpt", () => {
    const result = validateModelSynthesis(JSON.stringify({
      synthesis: "Solar power improved refrigeration, but maintenance costs remained high.",
      findings: [{
        claim: "Solar power improved vaccine refrigeration.",
        assessment: "supporting",
        citations: [
          { evidenceId: 7, quote: "improved vaccine refrigeration in rural clinics", stance: "supporting" },
          { evidenceId: 7, quote: "Solar power eliminated all maintenance costs", stance: "contradicting" },
        ],
      }],
      limitations: ["The excerpt does not quantify long-term cost."],
    }), [source]);

    expect(result.findings[0]?.citations).toHaveLength(1);
    expect(result.findings[0]?.citations[0]?.verified).toBe(true);
    expect(result.findings[0]?.assessment).toBe("supporting");
  });

  it("downgrades findings without a verifiable citation", () => {
    const result = validateModelSynthesis(JSON.stringify({
      synthesis: "A claim without an excerpt citation.",
      findings: [{
        claim: "The intervention works everywhere.",
        assessment: "supporting",
        citations: [{ evidenceId: 999, quote: "A sufficiently long unsupported quotation", stance: "supporting" }],
      }],
    }), [source]);

    expect(result.findings[0]?.assessment).toBe("insufficient");
    expect(result.findings[0]?.citations).toEqual([]);
  });

  it("rejects malformed JSON and bounds malformed model fields", () => {
    expect(() => validateModelSynthesis("not json", [source])).toThrow();
    const result = validateModelSynthesis(JSON.stringify({
      synthesis: "A".repeat(13000),
      findings: [{ claim: "  ", assessment: "supporting", citations: [] }],
      limitations: ["B".repeat(800)],
    }), [source]);
    expect(result.synthesis).toHaveLength(12000);
    expect(result.findings).toEqual([]);
    expect(result.limitations[0]).toHaveLength(500);
  });
});
