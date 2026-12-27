import { describe, expect, it } from "vitest";
import { parseDispatchLineageCursor } from "./automation-dispatch-lineage";

describe("dispatch lineage cursor", () => {
  it("accepts the first-page cursor absence", () => {
    expect(parseDispatchLineageCursor(undefined)).toBeNull();
    expect(parseDispatchLineageCursor(null)).toBeNull();
    expect(parseDispatchLineageCursor("")).toBeNull();
  });

  it("parses a bounded stable timestamp/source cursor", () => {
    const value = Buffer.from("2026-12-27T12:30:00.000Z~40~123", "utf8").toString("base64url");
    expect(parseDispatchLineageCursor(value)).toEqual({
      at: new Date("2026-12-27T12:30:00.000Z"),
      order: 40,
      sourceId: 123,
    });
  });

  it.each([
    42,
    "not-base64",
    Buffer.from("not-a-date~40~123").toString("base64url"),
    Buffer.from("2026-12-27T12:30:00.000Z~101~123").toString("base64url"),
    Buffer.from("2026-12-27T12:30:00.000Z~40~0").toString("base64url"),
    Buffer.from("2026-12-27T12:30:00.000Z~40~123~extra").toString("base64url"),
  ])("rejects malformed or out-of-range cursor %s", (value) => {
    expect(parseDispatchLineageCursor(value)).toBe("invalid");
  });

  it("rejects oversized cursors before decoding", () => {
    expect(parseDispatchLineageCursor("x".repeat(257))).toBe("invalid");
  });
});
