import { describe, expect, it } from "vitest";
import { resolveWebhookOccurredAt } from "./automation-webhook-intake";

describe("signed webhook producer occurrence time", () => {
  const fallback = new Date("2026-12-10T09:00:00.000Z");

  it("uses a valid UTC producer timestamp independently from the fallback", () => {
    expect(resolveWebhookOccurredAt(
      { occurredAt: "2026-12-10T08:45:12.345Z" },
      fallback,
    )?.toISOString()).toBe("2026-12-10T08:45:12.345Z");
  });

  it("normalizes valid offsets to UTC", () => {
    expect(resolveWebhookOccurredAt(
      { occurredAt: "2026-12-10T10:45:12+02:00" },
      fallback,
    )?.toISOString()).toBe("2026-12-10T08:45:12.000Z");
  });

  it("uses the authenticated fallback only when occurredAt is absent", () => {
    expect(resolveWebhookOccurredAt({}, fallback)?.toISOString()).toBe(fallback.toISOString());
    expect(resolveWebhookOccurredAt({}, new Date(Number.NaN))).toBeNull();
  });

  it.each([
    "not-a-date",
    "2026-02-30T08:00:00Z",
    "2025-02-29T08:00:00Z",
    "2026-13-01T08:00:00Z",
    "2026-12-10T24:00:00Z",
    "2026-12-10T08:60:00Z",
    "2026-12-10T08:00:60Z",
    "2026-12-10T08:00:00+24:00",
    "2026-12-10T08:00:00+02:60",
    "2026-12-10",
  ])("rejects malformed or impossible timestamp %s", (occurredAt) => {
    expect(resolveWebhookOccurredAt({ occurredAt }, fallback)).toBeNull();
  });

  it("accepts leap days only in Gregorian leap years", () => {
    expect(resolveWebhookOccurredAt(
      { occurredAt: "2024-02-29T12:00:00Z" },
      fallback,
    )?.toISOString()).toBe("2024-02-29T12:00:00.000Z");
    expect(resolveWebhookOccurredAt(
      { occurredAt: "2026-02-29T12:00:00Z" },
      fallback,
    )).toBeNull();
  });

  it("does not coerce numbers or other non-string values", () => {
    expect(resolveWebhookOccurredAt({ occurredAt: 1796300000 }, fallback)).toBeNull();
    expect(resolveWebhookOccurredAt({ occurredAt: null }, fallback)).toBeNull();
  });
});
