export type SemanticEvidenceRanking = {
  evidenceId: number;
  relevanceScore: number;
  rationale: string;
};

export function validateSemanticRanking(raw: string, allowedEvidenceIds: number[]): SemanticEvidenceRanking[] {
  const normalized = raw.trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  const parsed = JSON.parse(normalized) as { rankings?: unknown };
  if (!parsed || !Array.isArray(parsed.rankings)) throw new Error("invalid_ranking_shape");
  const allowed = new Set(allowedEvidenceIds);
  const seen = new Set<number>();
  const rankings = parsed.rankings.map((entry) => {
    if (!entry || typeof entry !== "object") throw new Error("invalid_ranking_entry");
    const value = entry as Record<string, unknown>;
    const evidenceId = Number(value.evidenceId);
    const relevanceScore = Number(value.relevanceScore);
    const rationale = typeof value.rationale === "string" ? value.rationale.trim().slice(0, 500) : "";
    if (!Number.isSafeInteger(evidenceId) || !allowed.has(evidenceId) || seen.has(evidenceId) ||
        !Number.isFinite(relevanceScore) || relevanceScore < 0 || relevanceScore > 100 ||
        !Number.isInteger(relevanceScore) || !rationale) throw new Error("invalid_ranking_entry");
    seen.add(evidenceId);
    return { evidenceId, relevanceScore, rationale };
  });
  if (seen.size !== allowed.size) throw new Error("incomplete_ranking");
  return rankings.sort((a, b) => b.relevanceScore - a.relevanceScore || a.evidenceId - b.evidenceId);
}
