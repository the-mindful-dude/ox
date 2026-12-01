export const MODEL_ATTEMPT_RETENTION_DAYS = 90;
export const MODEL_ATTEMPT_CLEANUP_BATCH_SIZE = 1000;

export function getModelAttemptRetentionCutoff(now: Date = new Date()): Date {
  return new Date(now.getTime() - MODEL_ATTEMPT_RETENTION_DAYS * 24 * 60 * 60 * 1000);
}
