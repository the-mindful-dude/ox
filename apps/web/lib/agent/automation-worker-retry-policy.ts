const DEFAULT_RETRY_AFTER_SECONDS = 300;
const MIN_RETRY_AFTER_SECONDS = 30;
const MAX_RETRY_AFTER_SECONDS = 3600;

/** Returns a bounded scheduler retry hint only when a worker stage failed. */
export function getAutomationWorkerRetryAfterSeconds(
  failedStageCount: number,
  env: Record<string, string | undefined> = process.env,
) {
  if (!Number.isSafeInteger(failedStageCount) || failedStageCount <= 0) return null;
  const configured = env.AUTOMATION_WORKER_RETRY_AFTER_SECONDS;
  if (configured === undefined || configured.trim() === "") return DEFAULT_RETRY_AFTER_SECONDS;
  const parsed = Number(configured);
  return Number.isSafeInteger(parsed) && parsed >= MIN_RETRY_AFTER_SECONDS && parsed <= MAX_RETRY_AFTER_SECONDS
    ? parsed
    : DEFAULT_RETRY_AFTER_SECONDS;
}
