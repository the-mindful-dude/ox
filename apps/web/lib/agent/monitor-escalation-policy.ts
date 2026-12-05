export type MonitorSeverity = "info" | "warning" | "critical";

const severityRank: Record<MonitorSeverity, number> = { info: 0, warning: 1, critical: 2 };

export function isSeverityAtLeast(actual: MonitorSeverity, minimum: MonitorSeverity) {
  return severityRank[actual] >= severityRank[minimum];
}

export function isEscalationStageDue(input: {
  status: "open" | "acknowledged" | "resolved";
  severity: MonitorSeverity;
  minimumSeverity: MonitorSeverity;
  firstSeenAt: Date;
  now: Date;
  afterMinutes: number;
  alreadyExecuted: boolean;
}) {
  if (input.status !== "open" || input.alreadyExecuted) return false;
  if (!Number.isInteger(input.afterMinutes) || input.afterMinutes < 5 || input.afterMinutes > 10_080) return false;
  if (!Number.isFinite(input.firstSeenAt.getTime()) || !Number.isFinite(input.now.getTime())) return false;
  if (!isSeverityAtLeast(input.severity, input.minimumSeverity)) return false;
  return input.now.getTime() - input.firstSeenAt.getTime() >= input.afterMinutes * 60_000;
}
