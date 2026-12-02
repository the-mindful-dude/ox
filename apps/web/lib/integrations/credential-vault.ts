import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export const CREDENTIAL_KEY_VERSION = "aes-256-gcm-v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;

function resolveKey(explicit?: Buffer): Buffer {
  if (explicit) {
    if (explicit.length !== 32) throw new Error("oauth_encryption_key_invalid");
    return explicit;
  }
  const configured = process.env.OAUTH_ENCRYPTION_KEY;
  if (!configured) throw new Error("oauth_encryption_key_missing");
  const key = Buffer.from(configured, "base64");
  if (key.length !== 32) throw new Error("oauth_encryption_key_invalid");
  return key;
}

export function encryptCredential(value: unknown, context: string, explicitKey?: Buffer): Buffer {
  if (!context || context.length > 512) throw new Error("credential_context_invalid");
  const nonce = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", resolveKey(explicitKey), nonce);
  cipher.setAAD(Buffer.from(context, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from([1]), nonce, cipher.getAuthTag(), ciphertext]);
}

export function decryptCredential<T>(envelope: Buffer | Uint8Array, context: string, explicitKey?: Buffer): T {
  const bytes = Buffer.from(envelope);
  if (bytes.length < 1 + IV_BYTES + TAG_BYTES + 1 || bytes[0] !== 1) throw new Error("credential_envelope_invalid");
  const nonce = bytes.subarray(1, 1 + IV_BYTES);
  const tag = bytes.subarray(1 + IV_BYTES, 1 + IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", resolveKey(explicitKey), nonce);
  decipher.setAAD(Buffer.from(context, "utf8"));
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(bytes.subarray(1 + IV_BYTES + TAG_BYTES)), decipher.final()]).toString("utf8");
  return JSON.parse(plaintext) as T;
}
