import { describe, expect, it } from "vitest";
import {
  AGENT_FILE_LIMITS,
  sanitizeStoredFileName,
  resolveStoredFileType,
  validateFileBytes,
  validateUploadBatch,
  parseAgentFileIds,
} from "./file-storage-policy";

describe("durable agent file policy", () => {
  it("accepts supported text, PDF and image files", () => {
    expect(validateUploadBatch([
      { name: "notes.md", size: 12 },
      { name: "report.pdf", size: 1024 },
      { name: "photo.webp", size: 2048 },
    ])).toBeNull();
  });

  it("enforces count, per-file and aggregate byte limits", () => {
    expect(validateUploadBatch(Array.from({ length: 6 }, (_, index) => ({
      name: `${index}.txt`, size: 1,
    })))).toContain("five");
    expect(validateUploadBatch([{ name: "large.pdf", size: AGENT_FILE_LIMITS.bytesPerFile + 1 }])).toContain("5 MB");
    expect(validateUploadBatch([
      { name: "a.pdf", size: AGENT_FILE_LIMITS.bytesPerFile },
      { name: "b.pdf", size: AGENT_FILE_LIMITS.bytesPerFile },
      { name: "c.pdf", size: AGENT_FILE_LIMITS.bytesPerFile },
      { name: "d.pdf", size: AGENT_FILE_LIMITS.bytesPerFile },
      { name: "e.pdf", size: 1 },
    ])).toContain("20 MB");
  });

  it("rejects unsupported extensions and unsafe sizes", () => {
    expect(validateUploadBatch([{ name: "program.exe", size: 100 }])).toContain("not a supported");
    expect(validateUploadBatch([{ name: "empty.txt", size: 0 }])).toContain("1 byte");
    expect(validateUploadBatch([{ name: "fraction.txt", size: 1.5 }])).toContain("1 byte");
  });

  it("accepts only bounded, unique UUID attachment references", () => {
    const first = "123e4567-e89b-42d3-a456-426614174000";
    const second = "123e4567-e89b-42d3-a456-426614174001";
    expect(parseAgentFileIds(undefined)).toEqual([]);
    expect(parseAgentFileIds([first, second])).toEqual([first, second]);
    expect(parseAgentFileIds([first, first])).toBeNull();
    expect(parseAgentFileIds(["not-a-uuid"])).toBeNull();
    expect(parseAgentFileIds(Array.from({ length: 6 }, () => first))).toBeNull();
  });

  it("removes path components and control characters from filenames", () => {
    expect(sanitizeStoredFileName("../folder/notes\n.md")).toBe("notes .md");
    expect(sanitizeStoredFileName("")).toBe("attachment");
    expect(sanitizeStoredFileName("x".repeat(220) + ".txt")).toHaveLength(180);
  });

  it("requires valid UTF-8 text without null bytes", () => {
    const type = resolveStoredFileType("notes.txt")!;
    expect(validateFileBytes(type, new TextEncoder().encode("valid text"))).toBeNull();
    expect(validateFileBytes(type, new Uint8Array([0x61, 0x00, 0x62]))).toContain("null bytes");
    expect(validateFileBytes(type, new Uint8Array([0xff, 0xfe]))).toContain("UTF-8");
  });

  it("checks binary signatures instead of trusting file extensions", () => {
    expect(validateFileBytes(resolveStoredFileType("report.pdf")!, new TextEncoder().encode("%PDF-1.7"))).toBeNull();
    expect(validateFileBytes(resolveStoredFileType("report.pdf")!, new TextEncoder().encode("not a PDF"))).toContain("does not match");
    expect(validateFileBytes(resolveStoredFileType("photo.png")!, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBeNull();
    expect(validateFileBytes(resolveStoredFileType("photo.jpg")!, new Uint8Array([0xff, 0xd8, 0xff]))).toBeNull();
    const webp = new Uint8Array(12);
    webp.set([0x52, 0x49, 0x46, 0x46], 0);
    webp.set([0x57, 0x45, 0x42, 0x50], 8);
    expect(validateFileBytes(resolveStoredFileType("photo.webp")!, webp)).toBeNull();
  });
});
