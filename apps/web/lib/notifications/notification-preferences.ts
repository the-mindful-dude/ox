export const NOTIFICATION_CATEGORIES = ["content", "publishing", "agent", "research", "system", "monitoring"] as const;

export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];
export type NotificationPreferences = Record<NotificationCategory, boolean>;

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  content: true,
  publishing: true,
  agent: true,
  research: true,
  system: true,
  monitoring: true,
};

export function isNotificationCategory(value: unknown): value is NotificationCategory {
  return typeof value === "string" && (NOTIFICATION_CATEGORIES as readonly string[]).includes(value);
}

export function parseNotificationPreferenceUpdate(value: unknown):
  | { ok: true; category: NotificationCategory; enabled: boolean }
  | { ok: false } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false };
  const input = value as Record<string, unknown>;
  if (!isNotificationCategory(input.category) || typeof input.enabled !== "boolean") return { ok: false };
  return { ok: true, category: input.category, enabled: input.enabled };
}
