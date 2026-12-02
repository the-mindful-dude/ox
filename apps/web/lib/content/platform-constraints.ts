export type ContentPlatform = "x" | "linkedin" | "facebook_page" | "daily_dev";
export type PlatformPolicy = {
  id: ContentPlatform; label: string; maxCharacters: number;
  publishSupported: boolean; authoringNote: string;
};
const POLICIES: Record<ContentPlatform, PlatformPolicy> = {
  x: { id: "x", label: "X", maxCharacters: 280, publishSupported: true,
    authoringNote: "280-code-point authoring cap. X applies weighted character accounting; emoji, CJK text and URLs may be counted differently, so its API remains authoritative. X applies weighted character accounting, including special handling for URLs and some Unicode, so its API remains authoritative." },
  linkedin: { id: "linkedin", label: "LinkedIn", maxCharacters: 3000, publishSupported: true,
    authoringNote: "Text-only member posts are supported. Media and organization-page publishing are not implemented." },
  facebook_page: { id: "facebook_page", label: "Facebook Page", maxCharacters: 20000, publishSupported: false,
    authoringNote: "Draft-only for now. A Facebook publishing adapter and permissions have not been implemented." },
  daily_dev: { id: "daily_dev", label: "daily.dev", maxCharacters: 20000, publishSupported: false,
    authoringNote: "Draft-only for now. A daily.dev publishing adapter has not been implemented." },
};
export function getPlatformPolicy(platform: string): PlatformPolicy | null {
  return Object.prototype.hasOwnProperty.call(POLICIES, platform) ? POLICIES[platform as ContentPlatform] : null;
}
export function countContentCodePoints(body: string): number { return Array.from(body).length; }
export function validateDraftContent(platform: string, body: string): {
  ok: boolean; error: string | null; count: number; remaining: number; policy: PlatformPolicy | null;
} {
  const policy = getPlatformPolicy(platform);
  const count = countContentCodePoints(body);
  if (!policy) return { ok: false, error: "Unsupported publishing platform.", count, remaining: 0, policy: null };
  if (!body.trim()) return { ok: false, error: "Draft content cannot be empty.", count, remaining: policy.maxCharacters, policy };
  const remaining = policy.maxCharacters - count;
  if (remaining < 0) return {
    ok: false,
    error: policy.id === "x" ? "This draft exceeds X's 280-code-point authoring cap."
      : `This draft exceeds the ${policy.maxCharacters.toLocaleString()}-character ${policy.label} authoring limit.`,
    count, remaining, policy,
  };
  return { ok: true, error: null, count, remaining, policy };
}
