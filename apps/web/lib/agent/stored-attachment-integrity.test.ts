import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { validateStoredAttachmentIntegrity } from "./stored-attachment-integrity";

function fixture(input: Partial<Parameters<typeof validateStoredAttachmentIntegrity>[0]> = {}) {
  const content = new TextEncoder().encode("%PDF-1.7");
  return {
    fileName: "report.pdf",
    contentType: "application/pdf",
    byteSize: content.byteLength,
    sha256: createHash("sha256").update(content).digest("hex"),
    content,
    ...input,
  };
}

describe("stored attachment integrity", () => {
  it("accepts bytes whose size, digest, extension, MIME type and signature agree", () => {
    expect(validateStoredAttachmentIntegrity(fixture())).toBeNull();
  });
  it("rejects byte-count mismatches", () => {
    expect(validateStoredAttachmentIntegrity(fixture({ byteSize: 1 }))).toBe("attachment_byte_size_mismatch");
  });
  it("rejects missing or malformed digests", () => {
    expect(validateStoredAttachmentIntegrity(fixture({ sha256: "not-a-digest" }))).toBe("attachment_digest_invalid");
  });
  it("rejects content changed after its digest was persisted", () => {
    expect(validateStoredAttachmentIntegrity(fixture({ content: new TextEncoder().encode("%PDF-1.6") })))
      .toBe("attachment_digest_mismatch");
  });
  it("rejects mismatched filename extensions and stored MIME types", () => {
    expect(validateStoredAttachmentIntegrity(fixture({ fileName: "report.png" }))).toBe("attachment_content_type_mismatch");
    expect(validateStoredAttachmentIntegrity(fixture({ contentType: "application/octet-stream" })))
      .toBe("attachment_content_type_mismatch");
  });
  it("rejects bytes with a valid digest but an invalid file signature", () => {
    const content = new TextEncoder().encode("not a PDF");
    expect(validateStoredAttachmentIntegrity({
      fileName: "report.pdf", contentType: "application/pdf", byteSize: content.byteLength,
      sha256: createHash("sha256").update(content).digest("hex"), content,
    })).toBe("attachment_content_signature_mismatch");
  });
  it("validates image signatures before multimodal conversion", () => {
    const content = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(validateStoredAttachmentIntegrity({
      fileName: "image.png", contentType: "image/png", byteSize: content.byteLength,
      sha256: createHash("sha256").update(content).digest("hex"), content,
    })).toBeNull();
  });
});
