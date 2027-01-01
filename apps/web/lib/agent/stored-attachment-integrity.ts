import { createHash } from "node:crypto";
import { resolveStoredFileType, validateFileBytes } from "./file-storage-policy";

export type StoredAttachmentIntegrityInput = {
  fileName: string;
  contentType: string;
  byteSize: number;
  sha256: string;
  content: Uint8Array;
};

/** Validates persisted attachment metadata against bytes before extraction or model inference. */
export function validateStoredAttachmentIntegrity(
  attachment: StoredAttachmentIntegrityInput,
): string | null {
  if (!Number.isSafeInteger(attachment.byteSize)
    || attachment.byteSize < 1
    || attachment.content.byteLength !== attachment.byteSize) {
    return "attachment_byte_size_mismatch";
  }
  if (!/^[a-f0-9]{64}$/i.test(attachment.sha256)) return "attachment_digest_invalid";

  const actualDigest = createHash("sha256").update(attachment.content).digest("hex");
  if (actualDigest !== attachment.sha256.toLowerCase()) return "attachment_digest_mismatch";

  const storedType = resolveStoredFileType(attachment.fileName);
  if (!storedType || storedType.contentType !== attachment.contentType) {
    return "attachment_content_type_mismatch";
  }
  if (validateFileBytes(storedType, attachment.content)) return "attachment_content_signature_mismatch";
  return null;
}
