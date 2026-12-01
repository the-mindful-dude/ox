import { createHash } from "node:crypto";

export type ProvenanceEvidence = {
  id: number;
  url: string;
  canonicalUrl?: string | null;
  contentHash?: string | null;
  summary: string;
};

export type EvidenceDuplicateGroup = {
  evidenceIds: number[];
  basis: "canonical_url" | "content_hash" | "same_text";
};

export function analyzeEvidenceProvenance(evidence: ProvenanceEvidence[]) {
  const hosts = new Set<string>();
  const groups = new Map<string, { ids: Set<number>; basis: EvidenceDuplicateGroup["basis"] }>();
  for (const item of evidence) {
    try { hosts.add(new URL(item.canonicalUrl || item.url).hostname.toLowerCase()); } catch { /* Invalid source URL is not a publisher host. */ }
    const normalizedText = item.summary.toLowerCase().replace(/\s+/g, " ").trim();
    const candidates: Array<[string, EvidenceDuplicateGroup["basis"]]> = [];
    const canonical = item.canonicalUrl?.trim().toLowerCase();
    if (canonical) candidates.push(["canonical:" + canonical, "canonical_url"]);
    if (item.contentHash?.trim()) candidates.push(["hash:" + item.contentHash.trim().toLowerCase(), "content_hash"]);
    if (normalizedText.length >= 200) {
      const fingerprint = createHash("sha256").update(normalizedText).digest("hex");
      candidates.push(["text:" + fingerprint, "same_text"]);
    }
    for (const [key, basis] of candidates) {
      const group = groups.get(key) ?? { ids: new Set<number>(), basis };
      group.ids.add(item.id);
      groups.set(key, group);
    }
  }
  const duplicateGroups: EvidenceDuplicateGroup[] = [...groups.values()]
    .filter((group) => group.ids.size > 1)
    .map((group) => ({ evidenceIds: [...group.ids].sort((a, b) => a - b), basis: group.basis }))
    .sort((a, b) => a.evidenceIds[0]! - b.evidenceIds[0]!);
  return {
    evidenceCount: evidence.length,
    publisherHostCount: hosts.size,
    duplicateGroups,
    notes: [
      "Publisher host diversity is descriptive only; different hosts do not prove editorial or ownership independence.",
      "Duplicate groups use exact canonical URLs, content hashes or normalized identical retained text; they do not detect paraphrased syndication.",
    ],
  };
}
