export type MonitorEntry = { externalId: string; title: string; description: string; summary: string; contentHash?: string | null };
export function matchesMonitorCondition(config: unknown, sourceId: number, entry: MonitorEntry): boolean {
  if (!config || typeof config !== "object" || Array.isArray(config)) return false;
  const value = config as Record<string, unknown>;
  if (value.sourceId !== sourceId || !Array.isArray(value.keywords) || value.keywords.length < 1 || value.keywords.length > 20) return false;
  if (!value.keywords.every((word) => typeof word === "string" && word.trim().length > 0 && word.length <= 120)) return false;
  const haystack = [entry.title, entry.description, entry.summary].join("\n").toLocaleLowerCase();
  const words = value.keywords.map((word) => (word as string).trim().toLocaleLowerCase());
  return value.matchMode === "all" ? words.every((word) => haystack.includes(word)) : value.matchMode === "any" ? words.some((word) => haystack.includes(word)) : false;
}