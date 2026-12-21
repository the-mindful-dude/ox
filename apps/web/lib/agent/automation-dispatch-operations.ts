export const MAX_AUTOMATION_DISPATCH_REPLAY_BATCH = 25;

export type AutomationDispatchReplaySelection =
  | { valid: true; ids: number[] }
  | { valid: false; reason: "empty" | "too_many" | "invalid_id" | "duplicate_id" };

/** Validate an operator-supplied replay batch before opening a database transaction. */
export function parseAutomationDispatchReplaySelection(value: unknown): AutomationDispatchReplaySelection {
  if (!Array.isArray(value) || value.length === 0) return { valid: false, reason: "empty" };
  if (value.length > MAX_AUTOMATION_DISPATCH_REPLAY_BATCH) return { valid: false, reason: "too_many" };
  const ids: number[] = [];
  const seen = new Set<number>();
  for (const candidate of value) {
    if (typeof candidate !== "number" || !Number.isSafeInteger(candidate) || candidate <= 0) {
      return { valid: false, reason: "invalid_id" };
    }
    if (seen.has(candidate)) return { valid: false, reason: "duplicate_id" };
    seen.add(candidate);
    ids.push(candidate);
  }
  return { valid: true, ids: ids.sort((a, b) => a - b) };
}
