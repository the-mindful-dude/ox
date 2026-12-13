import { describe, expect, it } from "vitest";
import { isAuthorizedAutomationWorkerRequest } from "./automation-worker-auth";

function request(authorization?: string) {
  return new Request("https://example.test/api/cron/automation-dispatch", {
    headers: authorization ? { authorization } : undefined,
  });
}

describe("automation worker request authentication", () => {
  it("accepts the worker secret and the legacy cron secret for execution", () => {
    const env = { AUTOMATION_WORKER_SECRET: "worker-secret", CRON_SECRET: "legacy-secret" };
    expect(isAuthorizedAutomationWorkerRequest(request("Bearer worker-secret"), "execute", env)).toBe(true);
    expect(isAuthorizedAutomationWorkerRequest(request("bearer legacy-secret"), "execute", env)).toBe(true);
  });

  it("uses a dedicated health secret exclusively when configured", () => {
    const env = {
      AUTOMATION_WORKER_SECRET: "worker-secret",
      AUTOMATION_WORKER_HEALTH_SECRET: "health-read-only-secret",
      CRON_SECRET: "legacy-secret",
    };
    expect(isAuthorizedAutomationWorkerRequest(request("Bearer health-read-only-secret"), "health", env)).toBe(true);
    expect(isAuthorizedAutomationWorkerRequest(request("Bearer health-read-only-secret"), "execute", env)).toBe(false);
    expect(isAuthorizedAutomationWorkerRequest(request("Bearer worker-secret"), "health", env)).toBe(false);
    expect(isAuthorizedAutomationWorkerRequest(request("Bearer legacy-secret"), "health", env)).toBe(false);
    expect(isAuthorizedAutomationWorkerRequest(request("Bearer worker-secret"), "execute", env)).toBe(true);
  });

  it("retains existing credentials for health checks when no dedicated secret is configured", () => {
    const env = { AUTOMATION_WORKER_SECRET: "worker-secret", CRON_SECRET: "legacy-secret" };
    expect(isAuthorizedAutomationWorkerRequest(request("Bearer worker-secret"), "health", env)).toBe(true);
    expect(isAuthorizedAutomationWorkerRequest(request("Bearer legacy-secret"), "health", env)).toBe(true);
  });

  it("rejects missing, malformed, empty and incorrect bearer credentials", () => {
    const env = { AUTOMATION_WORKER_SECRET: "worker-secret" };
    for (const authorization of [undefined, "", "Basic worker-secret", "Bearer ", "Bearer wrong"]) {
      expect(isAuthorizedAutomationWorkerRequest(request(authorization), "execute", env)).toBe(false);
    }
  });

  it("compares UTF-8 byte lengths safely before constant-time comparison", () => {
    const env = { AUTOMATION_WORKER_SECRET: "é" };
    expect(isAuthorizedAutomationWorkerRequest(request("Bearer é"), "execute", env)).toBe(true);
    expect(isAuthorizedAutomationWorkerRequest(request("Bearer a"), "execute", env)).toBe(false);
  });
});
