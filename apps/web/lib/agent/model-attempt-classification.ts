export function classifyModelAttemptError(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && /^[a-zA-Z0-9_.:-]{1,100}$/.test(code)) return code;
  }
  return "provider_request_failed";
}
