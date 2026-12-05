import { describe, expect, it } from "vitest";
import { isMonitorAddressAllowed, isSafeJsonPath, parseHttpMonitorConfig, readSafeJsonPath, validateHttpMonitorUrl } from "./http-monitor";
describe("HTTP monitor configuration and target validation", () => {
  it("accepts bounded HTTPS monitor configurations", () => {
    expect(parseHttpMonitorConfig({ monitorType: "http_endpoint", url: "https://status.example.com/health", intervalMinutes: 5, expectedStatus: 204, maxLatencyMs: 2_000, containsText: "healthy", alertOnContentChange: true })).toMatchObject({ intervalMinutes: 5, expectedStatus: 204 });
  });
  it("rejects malformed or excessive monitor settings", () => {
    expect(parseHttpMonitorConfig({ monitorType: "http_endpoint", url: "https://status.example.com", intervalMinutes: 1 })).toBeNull();
    expect(parseHttpMonitorConfig({ monitorType: "http_endpoint", url: "https://status.example.com", intervalMinutes: 60, maxLatencyMs: 99 })).toBeNull();
    expect(parseHttpMonitorConfig({ monitorType: "http_endpoint", url: "https://status.example.com", intervalMinutes: 60, containsText: "x".repeat(501) })).toBeNull();
  });
  it("rejects private, loopback, link-local and special-use DNS answers", () => {
    for (const address of ["0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "169.254.1.1", "172.16.0.1", "192.168.1.1", "198.18.0.1", "224.0.0.1"]) expect(isMonitorAddressAllowed(address, 4)).toBe(false);
    for (const address of ["::", "::1", "::ffff:127.0.0.1", "fc00::1", "fe80::1", "ff02::1", "2001:db8::1"]) expect(isMonitorAddressAllowed(address, 6)).toBe(false);
    expect(isMonitorAddressAllowed("8.8.8.8", 4)).toBe(true);
    expect(isMonitorAddressAllowed("2606:4700:4700::1111", 6)).toBe(true);
  });
  it("allows only HTTPS public hostnames on the default port", () => {
    expect(validateHttpMonitorUrl("https://status.example.com/health")?.hostname).toBe("status.example.com");
    for (const url of ["http://status.example.com", "https://localhost", "https://service.local", "https://127.0.0.1", "https://[::1]", "https://10.0.0.1", "https://status.example.com:8443", "https://user:pass@status.example.com"]) expect(validateHttpMonitorUrl(url)).toBeNull();
  });
});

describe("bounded JSONPath conditions", () => {
  it("accepts a safe property and array-index path", () => {
    expect(isSafeJsonPath("$.checks[0].state")).toBe(true);
    expect(readSafeJsonPath({ checks: [{ state: "ready" }] }, "$.checks[0].state")).toEqual({ found: true, value: "ready" });
  });
  it("rejects filters, wildcards, recursive descent and expressions", () => {
    for (const path of ["$..token", "$.items[*]", "$[?(@.x)]", "$.x;process.exit()", "$.a-b"]) expect(isSafeJsonPath(path)).toBe(false);
  });
  it("requires a valid expected JSON literal when a path is configured", () => {
    expect(parseHttpMonitorConfig({ monitorType: "http_endpoint", url: "https://status.example.com", jsonPath: "$.status", jsonExpected: '"ok"' })).not.toBeNull();
    expect(parseHttpMonitorConfig({ monitorType: "http_endpoint", url: "https://status.example.com", jsonPath: "$.status", jsonExpected: "undefined" })).toBeNull();
  });
});
