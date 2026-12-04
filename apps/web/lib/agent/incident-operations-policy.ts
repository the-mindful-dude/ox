import type { MonitorSeverity } from "@/lib/agent/monitor-escalation-policy";

export type IncidentSuppressionContext = {
  workspaceId: number;
  automationId: string;
  severity: MonitorSeverity;
  now?: Date;
};

export function normalizeIncidentCorrelationKey(title: string) {
  const normalized = title.normalize("NFKC").toLocaleLowerCase("en")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/g, " ")
    .replace(/\b\d+\b/g, "#")
    .replace(/[^\p{L}\p{N}#]+/gu, " ")
    .trim().replace(/\s+/g, " ");
  return normalized.slice(0, 180) || "unclassified_monitor_condition";
}

export function isMaintenanceWindowActive(input: { startsAt: Date; endsAt: Date; enabled: boolean; now: Date }) {
  return input.enabled && input.startsAt.getTime() <= input.now.getTime() && input.endsAt.getTime() > input.now.getTime();
}

export function isSuppressionRuleActive(input: {
  startsAt: Date; endsAt: Date; enabled: boolean; now: Date;
  automationId: string | null; severity: MonitorSeverity | null;
  context: Pick<IncidentSuppressionContext, "automationId" | "severity">;
}) {
  return input.enabled && input.startsAt.getTime() <= input.now.getTime() && input.endsAt.getTime() > input.now.getTime()
    && (input.automationId === null || input.automationId === input.context.automationId)
    && (input.severity === null || input.severity === input.context.severity);
}

export function sanitizeRunbookMarkdown(value: string) {
  return value.replace(/<\/?[a-z][^>]*>/gi, "").replace(/\u0000/g, "").trim().slice(0, 20_000);
}

export function validateMaintenanceWindow(input: { name: string; startsAt: Date; endsAt: Date; reason?: string }, now = new Date()) {
  if (input.name.trim().length < 2 || input.name.trim().length > 120) return "invalid_name" as const;
  if (!Number.isFinite(input.startsAt.getTime()) || !Number.isFinite(input.endsAt.getTime())) return "invalid_time" as const;
  if (input.endsAt <= input.startsAt || input.endsAt.getTime() - input.startsAt.getTime() > 30 * 24 * 60 * 60 * 1000) return "invalid_duration" as const;
  if (input.reason && input.reason.length > 500) return "invalid_reason" as const;
  if (input.startsAt.getTime() < now.getTime() - 5 * 60_000) return "start_in_past" as const;
  return null;
}
