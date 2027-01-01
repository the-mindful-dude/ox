import { describe, expect, it } from "vitest";
import { getCredentialLifecycleState } from "./credential-lifecycle";

describe("credential lifecycle classification", () => {
  const now = new Date("2026-12-31T12:00:00.000Z");

  it("distinguishes missing and revoked credentials before expiry", () => {
    expect(getCredentialLifecycleState(null, now)).toBe("missing");
    expect(getCredentialLifecycleState({
      revokedAt: new Date("2026-12-30T12:00:00.000Z"),
      expiresAt: new Date("2027-01-30T12:00:00.000Z"),
    }, now)).toBe("revoked");
  });

  it("marks expired credentials at the exact expiry boundary", () => {
    expect(getCredentialLifecycleState({
      revokedAt: null,
      expiresAt: now,
    }, now)).toBe("expired");
  });

  it("marks credentials expiring within seven days, including the boundary", () => {
    expect(getCredentialLifecycleState({
      revokedAt: null,
      expiresAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000),
    }, now)).toBe("expiring_soon");
    expect(getCredentialLifecycleState({
      revokedAt: null,
      expiresAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000 + 1),
    }, now)).toBe("active");
  });

  it("treats credentials without a provider expiry as active until revoked", () => {
    expect(getCredentialLifecycleState({ revokedAt: null, expiresAt: null }, now)).toBe("active");
  });
});
