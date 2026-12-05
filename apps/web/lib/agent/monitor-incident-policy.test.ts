import { describe, expect, it } from "vitest";
import {
  canTransitionIncident,
  classifyMonitorSeverity,
  incidentStatusAfterAction,
} from "./monitor-incident-policy";

describe("monitor incident policy", () => {
  it("classifies failed probes and expired TLS certificates as critical", () => {
    expect(classifyMonitorSeverity({
      source: "http_endpoint", conditionMet: true, errorCode: "probe_timeout", statusCode: null,
    })).toBe("critical");
    expect(classifyMonitorSeverity({
      source: "tls_certificate", conditionMet: true, errorCode: null, expired: true,
    })).toBe("critical");
  });

  it("classifies a configured health-condition breach as warning when the probe itself succeeds", () => {
    expect(classifyMonitorSeverity({
      source: "http_endpoint", conditionMet: true, errorCode: null, statusCode: 200, expectedStatus: 200,
    })).toBe("warning");
  });

  it("does not classify healthy checks as incidents", () => {
    expect(classifyMonitorSeverity({
      source: "dns_records", conditionMet: false, errorCode: null,
    })).toBe("info");
  });

  it("only acknowledges open incidents", () => {
    expect(canTransitionIncident("open", "acknowledge")).toBe(true);
    expect(canTransitionIncident("acknowledged", "acknowledge")).toBe(false);
    expect(canTransitionIncident("resolved", "acknowledge")).toBe(false);
  });

  it("allows resolution of open or acknowledged incidents only", () => {
    expect(canTransitionIncident("open", "resolve")).toBe(true);
    expect(canTransitionIncident("acknowledged", "resolve")).toBe(true);
    expect(canTransitionIncident("resolved", "resolve")).toBe(false);
  });

  it("maps operator actions to their resulting lifecycle status", () => {
    expect(incidentStatusAfterAction("acknowledge")).toBe("acknowledged");
    expect(incidentStatusAfterAction("resolve")).toBe("resolved");
  });
});
