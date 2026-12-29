import { describe, expect, it } from "vitest";
import { decodeConversationHistoryCursor, encodeConversationHistoryCursor } from "./conversation-history";

describe("conversation history cursor", () => {
  it("round-trips an exact timestamp and id tie-breaker", () => {
    const cursor = { updatedAt: new Date("2026-12-29T12:30:45.123Z"), id: 928 };
    expect(decodeConversationHistoryCursor(encodeConversationHistoryCursor(cursor))).toEqual(cursor);
  });

  it.each(["", "not-base64-json", "bnVsbA", "e30", "eyJ1cGRhdGVkQXQiOiIyMDI2LTEyLTI5VDEyOjMwOjQ1LjEyM1oiLCJpZCI6MH0"])(
    "rejects malformed or out-of-range cursor values (%s)", (value) => {
      expect(decodeConversationHistoryCursor(value)).toBeNull();
    },
  );

  it("rejects non-canonical and invalid timestamps", () => {
    for (const updatedAt of ["not-a-date", "2026-12-29T12:30:45Z"]) {
      const encoded = Buffer.from(JSON.stringify({ updatedAt, id: 1 })).toString("base64url");
      expect(decodeConversationHistoryCursor(encoded)).toBeNull();
    }
  });
});
