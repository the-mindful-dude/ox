import { describe, expect, it } from "vitest";
import { decryptCredential, encryptCredential } from "./credential-vault";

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
  it("rejects malformed envelopes and keys", () => {
    expect(() => encryptCredential({}, "ctx", Buffer.alloc(16))).toThrow("oauth_encryption_key_invalid");
    expect(() => decryptCredential(Buffer.from("bad"), "ctx", key)).toThrow("credential_envelope_invalid");
  });
});
