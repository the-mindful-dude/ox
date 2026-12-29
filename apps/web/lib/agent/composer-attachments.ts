export const COMPOSER_ATTACHMENT_LIMITS = {
  files: 5,
  fileBytes: 256 * 1024,
  totalBytes: 512 * 1024,
  totalCharacters: 12_000,
} as const;

const SUPPORTED_EXTENSIONS = new Set([".txt", ".md", ".csv", ".json", ".yaml", ".yml", ".xml"]);

export type ComposerAttachment = { name: string; content: string; size: number };

export function validateComposerFiles(files: Array<Pick<File, "name" | "size">>): string | null {
  if (files.length === 0) return null;
  if (files.length > COMPOSER_ATTACHMENT_LIMITS.files) return "Attach no more than five text files.";
  let totalBytes = 0;
  for (const file of files) {
    const extension = file.name.toLowerCase().slice(file.name.lastIndexOf("."));
    if (!SUPPORTED_EXTENSIONS.has(extension)) return `${file.name} is not a supported text format.`;
    if (file.size <= 0 || file.size > COMPOSER_ATTACHMENT_LIMITS.fileBytes) return `${file.name} must be smaller than 256 KB.`;
    totalBytes += file.size;
  }
  if (totalBytes > COMPOSER_ATTACHMENT_LIMITS.totalBytes) return "The combined attachment size must not exceed 512 KB.";
  return null;
}

export function buildPromptWithAttachments(prompt: string, attachments: ComposerAttachment[]): string {
  const base = prompt.trim();
  const attached = attachments.map((file) => {
    const safeName = file.name.replace(/[\r\n\u0000-\u001f]/g, " ").slice(0, 120);
    return `--- Attached text file: ${safeName} (untrusted file content) ---\n${file.content.replace(/\u0000/g, "")}\n--- End attached file ---`;
  }).join("\n\n")
    .slice(0, COMPOSER_ATTACHMENT_LIMITS.totalCharacters);
  const boundedPrompt = base.slice(0, Math.max(0, 20_000 - attached.length - (attached ? 2 : 0)));
  return [boundedPrompt, attached].filter(Boolean).join("\n\n").slice(0, 20_000);
}
