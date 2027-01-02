import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export const LEGACY_CREDENTIAL_KEY_VERSION = "aes-256-gcm-v1";
export function getCurrentCredentialKeyVersion(): string {
  return process.env.OAUTH_ENCRYPTION_KEY_VERSION?.trim() || LEGACY_CREDENTIAL_KEY_VERSION;
}
export const CREDENTIAL_KEY_VERSION = getCurrentCredentialKeyVersion();

const IV_BYTES = 12;
const TAG_BYTES = 16;

function decodeKey(encoded: string): Buffer {
  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32) throw new Error("oauth_encryption_key_invalid");
  return key;
}

function resolveKey(explicit?: Buffer, version = getCurrentCredentialKeyVersion()): Buffer {
  if (explicit) {
    if (explicit.length !== 32) throw new Error("oauth_encryption_key_invalid");
    return explicit;
  }

  const keyRingValue = process.env.OAUTH_ENCRYPTION_KEYS;
  if (keyRingValue) {
    let keyRing: unknown;
    try {
      keyRing = JSON.parse(keyRingValue);
    } catch {
      throw new Error("oauth_encryption_keyring_invalid");
    }
    if (!keyRing || typeof keyRing !== "object" || Array.isArray(keyRing)) {
      throw new Error("oauth_encryption_keyring_invalid");
    }
    const encoded = (keyRing as Record<string, unknown>)[version];
    if (typeof encoded !== "string") throw new Error("credential_key_version_unsupported");
    return decodeKey(encoded);
  }

  if (version !== LEGACY_CREDENTIAL_KEY_VERSION) {
    throw new Error("credential_key_version_unsupported");
  }
  const configured = process.env.OAUTH_ENCRYPTION_KEY;
  if (!configured) throw new Error("oauth_encryption_key_missing");
  return decodeKey(configured);
}

export function assertCredentialKeyVersion(version: string): void {
  resolveKey(undefined, version);
}

export function hasCredentialKeyVersion(version: string): boolean {
  try {
    assertCredentialKeyVersion(version);
    return true;
  } catch {
    return false;
  }
}

export function encryptCredential(value: unknown, context: string, explicitKey?: Buffer): Buffer {
  if (!context || context.length > 512) throw new Error("credential_context_invalid");
  const nonce = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", resolveKey(explicitKey), nonce);
  cipher.setAAD(Buffer.from(context, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from([1]), nonce, cipher.getAuthTag(), ciphertext]);
}

export function decryptCredential<T>(
  envelope: Buffer | Uint8Array,
  context: string,
  explicitKey?: Buffer,
  keyVersion = getCurrentCredentialKeyVersion(),
): T {
  const bytes = Buffer.from(envelope);
  if (bytes.length < 1 + IV_BYTES + TAG_BYTES + 1 || bytes[0] !== 1) {
    throw new Error("credential_envelope_invalid");
  }
  const nonce = bytes.subarray(1, 1 + IV_BYTES);
  const tag = bytes.subarray(1 + IV_BYTES, 1 + IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", resolveKey(explicitKey, keyVersion), nonce);
  decipher.setAAD(Buffer.from(context, "utf8"));
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([
    decipher.update(bytes.subarray(1 + IV_BYTES + TAG_BYTES)),
    decipher.final(),
  ]).toString("utf8");
  return JSON.parse(plaintext) as T;
}
