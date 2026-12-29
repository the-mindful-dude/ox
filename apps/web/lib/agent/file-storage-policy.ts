export const AGENT_FILE_LIMITS = {
  filesPerUpload: 5,
  bytesPerFile: 5 * 1024 * 1024,
  bytesPerBatch: 20 * 1024 * 1024,
  bytesPerWorkspace: 100 * 1024 * 1024,
} as const;

const FILE_TYPES: Record<string, { contentType: string; kind: "text" | "binary" }> = {
  ".txt": { contentType: "text/plain; charset=utf-8", kind: "text" },
  ".md": { contentType: "text/markdown; charset=utf-8", kind: "text" },
  ".csv": { contentType: "text/csv; charset=utf-8", kind: "text" },
  ".json": { contentType: "application/json", kind: "text" },
  ".yaml": { contentType: "application/yaml", kind: "text" },
  ".yml": { contentType: "application/yaml", kind: "text" },
  ".xml": { contentType: "application/xml", kind: "text" },
  ".pdf": { contentType: "application/pdf", kind: "binary" },
  ".png": { contentType: "image/png", kind: "binary" },
  ".jpg": { contentType: "image/jpeg", kind: "binary" },
  ".jpeg": { contentType: "image/jpeg", kind: "binary" },
  ".webp": { contentType: "image/webp", kind: "binary" },
};

export type UploadMetadata = { name: string; size: number };
export type StoredFileType = { contentType: string; kind: "text" | "binary" };

export function sanitizeStoredFileName(value: string): string {
  const leaf = value.replace(/\\/g, "/").split("/").pop() ?? "attachment";
  const safe = leaf.replace(/[\\u0000-\\u001f\\u007f]/g, " ").replace(/[<>:"|?*]/g, "_").trim();
  return (safe || "attachment").slice(0, 180);
}

export function resolveStoredFileType(fileName: string): StoredFileType | null {
  const dot = fileName.lastIndexOf(".");
  const extension = dot >= 0 ? fileName.slice(dot).toLowerCase() : "";
  return FILE_TYPES[extension] ?? null;
}

export function validateUploadBatch(files: UploadMetadata[]): string | null {
  if (files.length === 0) return "Choose at least one file.";
  if (files.length > AGENT_FILE_LIMITS.filesPerUpload) return "Attach no more than five files at a time.";
  let total = 0;
  for (const file of files) {
    if (!resolveStoredFileType(file.name)) return `${file.name} is not a supported file type.`;
    if (!Number.isSafeInteger(file.size) || file.size < 1 || file.size > AGENT_FILE_LIMITS.bytesPerFile) {
      return `${file.name} must be between 1 byte and 5 MB.`;
    }
    total += file.size;
  }
  if (total > AGENT_FILE_LIMITS.bytesPerBatch) return "The combined upload size must not exceed 20 MB.";
  return null;
}

export function validateFileBytes(type: StoredFileType, bytes: Uint8Array): string | null {
  if (type.kind === "text") {
    if (bytes.includes(0)) return "Text files cannot contain null bytes.";
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return "Text files must use valid UTF-8 encoding.";
    }
    return null;
  }

  const startsWith = (...signature: number[]) => signature.every((byte, index) => bytes[index] === byte);
  if (type.contentType === "application/pdf" && !new TextDecoder().decode(bytes.slice(0, 5)).startsWith("%PDF-")) {
    return "The file content does not match its PDF extension.";
  }
  if (type.contentType === "image/png" && !startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) {
    return "The file content does not match its PNG extension.";
  }
  if (type.contentType === "image/jpeg" && !startsWith(0xff, 0xd8, 0xff)) {
    return "The file content does not match its JPEG extension.";
  }
  if (type.contentType === "image/webp"
    && !(new TextDecoder().decode(bytes.slice(0, 4)) === "RIFF"
      && new TextDecoder().decode(bytes.slice(8, 12)) === "WEBP")) {
    return "The file content does not match its WebP extension.";
  }
  return null;
}

export function parseAgentFileIds(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > AGENT_FILE_LIMITS.filesPerUpload) return null;
  const ids = value as unknown[];
  if (ids.some((id) => typeof id !== "string"
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))) return null;
  const normalized = ids.map((id) => (id as string).toLowerCase());
  return new Set(normalized).size === normalized.length ? normalized : null;
}
