import { createHash } from "node:crypto";

export type MonitorEntry = { externalId: string; title: string; description: string; summary: string; contentHash?: string | null };

export function parseMonitorExclusionTerms(value: string): string[] {
  return value.split(/\\r?\\n/).map((term) => term.trim()).filter(Boolean);
}

export function serializeMonitorExclusionTerms(terms: string[]): string {
  return terms.join("\\n");
}

export function fingerprintMonitorEntry(entry: MonitorEntry): string {
  // The adapter content hash can cover only the body. Include every field used
  // by matching so title/description-only edits are observable as changes.
  return createHash("sha256").update([
    entry.contentHash ?? "", entry.title, entry.description, entry.summary,
  ].join("\n")).digest("hex");
}
export function matchesMonitorCondition(config: unknown, sourceId: number, entry: MonitorEntry): boolean {
  if (!config || typeof config !== "object" || Array.isArray(config)) return false;
  const value = config as Record<string, unknown>;
  if (value.sourceId !== sourceId || !Array.isArray(value.keywords) || value.keywords.length < 1 || value.keywords.length > 20) return false;
  if (!value.keywords.every((word) => typeof word === "string" && word.trim().length > 0 && word.length <= 120)) return false;
  const excluded = value.excludeKeywords === undefined ? [] : value.excludeKeywords;
  if (!Array.isArray(excluded) || excluded.length > 20
    || !excluded.every((word) => typeof word === "string" && word.trim().length > 0 && word.length <= 120)) return false;
  const excludeMode = value.excludeMatchMode === undefined ? "any" : value.excludeMatchMode;
  if (excludeMode !== "any" && excludeMode !== "all") return false;
  const haystack = [entry.title, entry.description, entry.summary].join("\n").toLocaleLowerCase();
  const words = value.keywords.map((word) => (word as string).trim().toLocaleLowerCase());
  const excludedWords = excluded.map((word) => (word as string).trim().toLocaleLowerCase());
  const included = value.matchMode === "all" ? words.every((word) => haystack.includes(word))
    : value.matchMode === "any" ? words.some((word) => haystack.includes(word)) : false;
  const blocked = excludedWords.length > 0 && (excludeMode === "all"
    ? excludedWords.every((word) => haystack.includes(word))
    : excludedWords.some((word) => haystack.includes(word)));
  return included && !blocked;
}