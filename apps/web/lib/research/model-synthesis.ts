export type EvidenceStance = "supporting" | "contradicting" | "contextual";
export type ModelFindingInput = {
  claim: string;
  assessment: EvidenceStance | "mixed" | "insufficient";
  citations: Array<{ evidenceId: number; quote: string; stance: EvidenceStance }>;
};
export type ValidatedFinding = ModelFindingInput & {
  citations: Array<{ evidenceId: number; quote: string; stance: EvidenceStance; verified: true }>;
};

type SourceExcerpt = { id: number; title: string; summary: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function boundedText(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function parseModelJson(value: string): unknown {
  const cleaned = value.trim().replace(/^\u0060\u0060\u0060(?:json)?\s*/i, "").replace(/\s*\u0060\u0060\u0060$/, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("The model response did not contain a JSON object.");
  return JSON.parse(cleaned.slice(start, end + 1)) as unknown;
}

/**
 * Parse a model-generated research analysis and retain only citations whose
 * quoted text is an exact, case-insensitive substring of the stored feed excerpt.
 */
export function validateModelSynthesis(raw: string, sources: SourceExcerpt[]) {
  const parsed = parseModelJson(raw);
  if (!isRecord(parsed)) throw new Error("The model response has an invalid structure.");

  const sourceById = new Map(sources.map((source) => [source.id, source]));
  const rawFindings = Array.isArray(parsed.findings) ? parsed.findings.slice(0, 12) : [];
  const findings: ValidatedFinding[] = rawFindings.flatMap((value): ValidatedFinding[] => {
    if (!isRecord(value)) return [];
    const claim = boundedText(value.claim, 1200);
    if (!claim) return [];
    const allowedAssessment = value.assessment === "supporting"
      || value.assessment === "contradicting"
      || value.assessment === "mixed"
      || value.assessment === "insufficient";
    const rawCitations = Array.isArray(value.citations) ? value.citations.slice(0, 12) : [];
    const citations = rawCitations.flatMap((candidate) => {
      if (!isRecord(candidate) || !Number.isSafeInteger(candidate.evidenceId)) return [];
      const source = sourceById.get(candidate.evidenceId as number);
      const quote = boundedText(candidate.quote, 700);
      const stance = candidate.stance;
      if (!source?.summary.trim() || quote.length < 20
        || !["supporting", "contradicting", "contextual"].includes(String(stance))
        || !source.summary.toLocaleLowerCase().includes(quote.toLocaleLowerCase())) return [];
      return [{
        evidenceId: source.id,
        quote,
        stance: stance as EvidenceStance,
        verified: true as const,
      }];
    });
    const assessment = allowedAssessment ? value.assessment as ModelFindingInput["assessment"] : "insufficient";
    return [{
      claim,
      assessment: citations.length ? assessment : "insufficient",
      citations,
    }];
  });

  return {
    synthesis: boundedText(parsed.synthesis, 12000),
    findings,
    limitations: Array.isArray(parsed.limitations)
      ? parsed.limitations.slice(0, 8).map((item) => boundedText(item, 500)).filter(Boolean)
      : [],
  };
}
