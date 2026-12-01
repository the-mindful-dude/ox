import { describe, expect, it } from "vitest";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  isNotificationCategory,
  parseNotificationPreferenceUpdate,
} from "./notification-preferences";

describe("notification preferences", () => {
  it("defaults every category to enabled", () => {
    expect(Object.values(DEFAULT_NOTIFICATION_PREFERENCES).every(Boolean)).toBe(true);
  });

  it("accepts only supported categories", () => {
    expect(isNotificationCategory("publishing")).toBe(true);
    expect(isNotificationCategory("billing")).toBe(false);
    expect(isNotificationCategory(null)).toBe(false);
  });

  it("parses a strict single-category update", () => {
    expect(parseNotificationPreferenceUpdate({ category: "agent", enabled: false }))
      .toEqual({ ok: true, category: "agent", enabled: false });
    expect(parseNotificationPreferenceUpdate({ category: "agent", enabled: "false" })).toEqual({ ok: false });
    expect(parseNotificationPreferenceUpdate({ category: "unknown", enabled: false })).toEqual({ ok: false });
    expect(parseNotificationPreferenceUpdate([])).toEqual({ ok: false });
  });
});
