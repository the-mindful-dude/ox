export type AutomationTemplateTrigger = "manual" | "schedule" | "webhook" | "integration_event" | "monitor_condition" | "internal_event";
export type AutomationTemplateMonitorMode = "research" | "http" | "dns" | "tls";
export interface AutomationTemplate {
  id: string; name: string; title: string; description: string;
  triggerType: AutomationTemplateTrigger; autonomy: "observe" | "prepare";
  monitorMode?: AutomationTemplateMonitorMode; target?: string; intervalMinutes?: number;
  expectedStatus?: number; warningDays?: number; sourceId?: string; keywords?: string;
  scheduleExpression?: string; scheduleTimezone?: string; eventTypes?: string; setupNote: string;
}
/** Templates are draft-only configuration starters, never executable recipes. */
export const AUTOMATION_TEMPLATES: readonly AutomationTemplate[] = [
  { id: "http-service-health", title: "HTTP service health", name: "Monitor service availability", description: "Observe a public HTTPS endpoint for availability and latency regressions.", triggerType: "monitor_condition", autonomy: "observe", monitorMode: "http", target: "", intervalMinutes: 60, expectedStatus: 200, setupNote: "Enter the public HTTPS endpoint. Polling cadence depends on the configured worker; the current Vercel Hobby fallback runs daily." },
  { id: "tls-certificate-expiry", title: "TLS certificate expiry", name: "Watch TLS certificate expiry", description: "Observe a public hostname and surface certificates approaching expiry.", triggerType: "monitor_condition", autonomy: "observe", monitorMode: "tls", target: "", intervalMinutes: 60, warningDays: 30, setupNote: "Enter a public hostname without a scheme. The monitor does not renew certificates." },
  { id: "research-keyword-watch", title: "Research keyword watch", name: "Track important research signals", description: "Watch an existing research source for selected keywords and prepare findings for review.", triggerType: "monitor_condition", autonomy: "prepare", monitorMode: "research", sourceId: "", keywords: "", setupNote: "Enter an existing source ID and comma-separated keywords. This template does not create or connect a source." },
  { id: "weekday-operations-brief", title: "Weekday operations brief", name: "Prepare a weekday operations brief", description: "Queue a weekday review prompt for operational changes and outstanding work.", triggerType: "schedule", autonomy: "prepare", scheduleExpression: "0 9 * * 1-5", scheduleTimezone: "UTC", setupNote: "Confirm the IANA timezone. Current scheduled evaluation is daily and catches up only the latest due slot; it is not punctual hourly delivery." },
  { id: "content-approval-watch", title: "Content review watch", name: "Review new content drafts", description: "Observe newly created and revision-requested content events and prepare a review summary.", triggerType: "internal_event", autonomy: "prepare", eventTypes: "content.created,content.revision_requested", setupNote: "This subscribes only to the selected internal event. It cannot approve, publish or perform external writes." },
] as const;
export function getAutomationTemplate(id: string): AutomationTemplate | undefined {
  return AUTOMATION_TEMPLATES.find((template) => template.id === id);
}
