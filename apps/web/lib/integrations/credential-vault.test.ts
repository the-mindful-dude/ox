import { describe, expect, it } from "vitest";
import { decryptCredential, encryptCredential, hasCredentialKeyVersion } from "./credential-vault";

describe("credential vault", () => {
  const key = Buffer.alloc(32, 7);
  it("encrypts and decrypts token envelopes", () => {
    const payload = { accessToken: "not-plaintext", refreshToken: "refresh", scopes: ["tweet.write"] };
    const encrypted = encryptCredential(payload, "workspace:1:x:account:2", key);
    expect(encrypted.toString("utf8")).not.toContain(payload.accessToken);
    expect(decryptCredential(encrypted, "workspace:1:x:account:2", key)).toEqual(payload);
  });
  it("binds encrypted values to their storage context", () => {
    const encrypted = encryptCredential({ token: "secret" }, "account:one", key);
    expect(() => decryptCredential(encrypted, "account:two", key)).toThrow();
  });
  it("continues to support the legacy single-key environment configuration", () => {
    const originalRing = process.env.OAUTH_ENCRYPTION_KEYS;
    const originalVersion = process.env.OAUTH_ENCRYPTION_KEY_VERSION;
    const originalLegacy = process.env.OAUTH_ENCRYPTION_KEY;
    try {
      delete process.env.OAUTH_ENCRYPTION_KEYS;
      delete process.env.OAUTH_ENCRYPTION_KEY_VERSION;
      process.env.OAUTH_ENCRYPTION_KEY = Buffer.alloc(32, 6).toString("base64");
      const envelope = encryptCredential({ token: "legacy-config" }, "legacy:account:1");
      expect(decryptCredential(envelope, "legacy:account:1")).toEqual({ token: "legacy-config" });
    } finally {
      if (originalRing === undefined) delete process.env.OAUTH_ENCRYPTION_KEYS;
      else process.env.OAUTH_ENCRYPTION_KEYS = originalRing;
      if (originalVersion === undefined) delete process.env.OAUTH_ENCRYPTION_KEY_VERSION;
      else process.env.OAUTH_ENCRYPTION_KEY_VERSION = originalVersion;
      if (originalLegacy === undefined) delete process.env.OAUTH_ENCRYPTION_KEY;
      else process.env.OAUTH_ENCRYPTION_KEY = originalLegacy;
    }
  });

  it("decrypts retained key versions while encrypting with the active key version", () => {
    const originalRing = process.env.OAUTH_ENCRYPTION_KEYS;
    const originalVersion = process.env.OAUTH_ENCRYPTION_KEY_VERSION;
    const originalLegacy = process.env.OAUTH_ENCRYPTION_KEY;
    const oldKey = Buffer.alloc(32, 3);
    const newKey = Buffer.alloc(32, 9);
    try {
      process.env.OAUTH_ENCRYPTION_KEYS = JSON.stringify({
        v1: oldKey.toString("base64"),
        v2: newKey.toString("base64"),
      });
      process.env.OAUTH_ENCRYPTION_KEY_VERSION = "v2";
      const oldEnvelope = encryptCredential({ token: "legacy" }, "rotation:account:1", oldKey);
      expect(hasCredentialKeyVersion("v1")).toBe(true);
      expect(hasCredentialKeyVersion("v2")).toBe(true);
      expect(decryptCredential(oldEnvelope, "rotation:account:1", undefined, "v1")).toEqual({ token: "legacy" });

      const newEnvelope = encryptCredential({ token: "rotated" }, "rotation:account:1");
      expect(decryptCredential(newEnvelope, "rotation:account:1", undefined, "v2")).toEqual({ token: "rotated" });
    } finally {
      if (originalRing === undefined) delete process.env.OAUTH_ENCRYPTION_KEYS;
      else process.env.OAUTH_ENCRYPTION_KEYS = originalRing;
      if (originalVersion === undefined) delete process.env.OAUTH_ENCRYPTION_KEY_VERSION;
      else process.env.OAUTH_ENCRYPTION_KEY_VERSION = originalVersion;
      if (originalLegacy === undefined) delete process.env.OAUTH_ENCRYPTION_KEY;
      else process.env.OAUTH_ENCRYPTION_KEY = originalLegacy;
    }
  });

  it("rejects a version that is not retained in the keyring", () => {
    const originalRing = process.env.OAUTH_ENCRYPTION_KEYS;
    const originalVersion = process.env.OAUTH_ENCRYPTION_KEY_VERSION;
    try {
      process.env.OAUTH_ENCRYPTION_KEYS = JSON.stringify({ v2: Buffer.alloc(32, 2).toString("base64") });
      process.env.OAUTH_ENCRYPTION_KEY_VERSION = "v2";
      expect(hasCredentialKeyVersion("v1")).toBe(false);
      const envelope = encryptCredential({ token: "old" }, "rotation:account:1", Buffer.alloc(32, 3));
      expect(() => decryptCredential(envelope, "rotation:account:1", undefined, "v1"))
        .toThrow("credential_key_version_unsupported");
    } finally {
      if (originalRing === undefined) delete process.env.OAUTH_ENCRYPTION_KEYS;
      else process.env.OAUTH_ENCRYPTION_KEYS = originalRing;
      if (originalVersion === undefined) delete process.env.OAUTH_ENCRYPTION_KEY_VERSION;
      else process.env.OAUTH_ENCRYPTION_KEY_VERSION = originalVersion;
    }
  });

  it("rejects malformed envelopes and keys", () => {
    expect(() => encryptCredential({}, "ctx", Buffer.alloc(16))).toThrow("oauth_encryption_key_invalid");
    expect(() => decryptCredential(Buffer.from("bad"), "ctx", key)).toThrow("credential_envelope_invalid");
  });
});
