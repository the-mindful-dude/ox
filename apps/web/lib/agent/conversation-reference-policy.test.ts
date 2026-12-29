import { describe, expect, it } from "vitest";
import { parseConversationReferenceIds } from "./conversation-reference-policy";

describe("parseConversationReferenceIds", () => {
  it("defaults omitted references to an empty list", () => {
    expect(parseConversationReferenceIds(undefined, 10)).toEqual([]);
  });

  it("accepts up to five unique positive safe integer IDs", () => {
    expect(parseConversationReferenceIds([2, 4, 6, 8, 10], 12)).toEqual([2, 4, 6, 8, 10]);
  });

  it("rejects more than five references", () => {
    expect(parseConversationReferenceIds([1, 2, 3, 4, 5, 6], 10)).toBeNull();
  });

  it("rejects duplicates, invalid IDs and self references", () => {
    expect(parseConversationReferenceIds([2, 2], 10)).toBeNull();
    expect(parseConversationReferenceIds([0], 10)).toBeNull();
    expect(parseConversationReferenceIds([1.5], 10)).toBeNull();
    expect(parseConversationReferenceIds([10], 10)).toBeNull();
  });
});
