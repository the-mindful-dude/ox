export function parseConversationReferenceIds(value: unknown, currentConversationId: number): number[] | null {
  const references = value === undefined ? [] : value;
  if (!Array.isArray(references) || references.length > 5
    || references.some((id) => !Number.isSafeInteger(id) || Number(id) <= 0)
    || new Set(references).size !== references.length
    || references.includes(currentConversationId)) {
    return null;
  }
  return references as number[];
}
