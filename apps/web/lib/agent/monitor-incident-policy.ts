export type MonitorIncidentSeverity = "info" | "warning" | "critical";
export type MonitorIncidentStatus = "open" | "acknowledged" | "resolved";
export type MonitorIncidentAction = "acknowledge" | "resolve";

export function classifyMonitorSeverity(input: {
  source: "http_endpoint" | "dns_records" | "tls_certificate";
  conditionMet: boolean;
  errorCode: string | null;
  statusCode?: number | null;
  expectedStatus?: number;
  expired?: boolean;
}): MonitorIncidentSeverity {
  if (!input.conditionMet) return "info";
  if (input.errorCode || input.expired) return "critical";
  if (input.source === "http_endpoint" && input.statusCode !== (input.expectedStatus ?? 200)) return "critical";
  return "warning";
}

export function canTransitionIncident(status: MonitorIncidentStatus, action: MonitorIncidentAction): boolean {
  if (action === "acknowledge") return status === "open";
  return status === "open" || status === "acknowledged";
}

export function incidentStatusAfterAction(action: MonitorIncidentAction): MonitorIncidentStatus {
  return action === "acknowledge" ? "acknowledged" : "resolved";
}
