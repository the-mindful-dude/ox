import { describe, expect, it } from "vitest";
import {
  deriveIncidentCorrelationKey, isMaintenanceWindowActive, isSuppressionRuleActive, normalizeIncidentCorrelationKey,
  sanitizeRunbookMarkdown, validateMaintenanceWindow,
} from "./incident-operations-policy";

describe("incident operations policy", () => {
  const now = new Date("2026-12-04T12:00:00.000Z");
  it("normalizes titles into stable correlation candidates", () => {
    expect(normalizeIncidentCorrelationKey("HTTP 503 — api.example.com")).toBe("http # api example com");
    expect(normalizeIncidentCorrelationKey("HTTP 504 — api.example.com")).toBe("http # api example com");
  });
  it("correlates different monitor types by a shared target host before falling back to title", () => {
    expect(deriveIncidentCorrelationKey("api HTTP monitor", { hostname: "API.Example.com." })).toEqual({ key: "host:api.example.com", reason: "shared_monitor_target" });
    expect(deriveIncidentCorrelationKey("TLS certificate warning", {})).toEqual({ key: "title:tls certificate warning", reason: "normalized_title" });
    expect(deriveIncidentCorrelationKey("monitor", { hostname: "127.0.0.1" }).key).toBe("title:monitor");
  });
  it("keeps maintenance windows half-open and disabled windows inactive", () => {
    expect(isMaintenanceWindowActive({ startsAt: new Date(now.getTime()-1000), endsAt: new Date(now.getTime()+1000), enabled: true, now })).toBe(true);
    expect(isMaintenanceWindowActive({ startsAt: now, endsAt: new Date(now.getTime()+1000), enabled: false, now })).toBe(false);
    expect(isMaintenanceWindowActive({ startsAt: new Date(now.getTime()-1000), endsAt: now, enabled: true, now })).toBe(false);
  });
  it("matches suppression by optional automation and severity scopes", () => {
    const rule = { startsAt: new Date(now.getTime()-1000), endsAt: new Date(now.getTime()+1000), enabled: true, automationId: "a", severity: "critical" as const, context: { automationId: "a", severity: "critical" as const }, now };
    expect(isSuppressionRuleActive(rule)).toBe(true);
    expect(isSuppressionRuleActive({ ...rule, context: { ...rule.context, severity: "warning" } })).toBe(false);
  });
  it("strips raw HTML from runbook markdown and bounds content", () => {
    expect(sanitizeRunbookMarkdown("## Steps\n<script>alert(1)</script>restart")).toBe("## Steps\nalert(1)restart");
    expect(sanitizeRunbookMarkdown("x".repeat(21_000))).toHaveLength(20_000);
  });
  it("rejects invalid maintenance intervals", () => {
    expect(validateMaintenanceWindow({ name: "DB upgrade", startsAt: new Date(now.getTime()+1000), endsAt: new Date(now.getTime()+2000) }, now)).toBeNull();
    expect(validateMaintenanceWindow({ name: "x", startsAt: now, endsAt: new Date(now.getTime()+1000) }, now)).toBe("invalid_name");
    expect(validateMaintenanceWindow({ name: "DB upgrade", startsAt: now, endsAt: new Date(now.getTime()+31*86400_000) }, now)).toBe("invalid_duration");
    expect(validateMaintenanceWindow({ name: "Old window", startsAt: new Date(now.getTime()-86400_000), endsAt: new Date(now.getTime()-1000) }, now)).toBe("window_expired");
  });
});
