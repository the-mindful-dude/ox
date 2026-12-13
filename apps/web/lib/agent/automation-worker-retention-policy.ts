export const DEFAULT_AUTOMATION_WORKER_RETENTION_DAYS = 90;
export const MIN_AUTOMATION_WORKER_RETENTION_DAYS = 30;
export const MAX_AUTOMATION_WORKER_RETENTION_DAYS = 365;
export const AUTOMATION_WORKER_RETENTION_BATCH_SIZE = 500;

export function getAutomationWorkerRetentionPolicy(value = process.env.AUTOMATION_WORKER_RUN_RETENTION_DAYS) {
  const configured = value === undefined || value.trim() === "" ? DEFAULT_AUTOMATION_WORKER_RETENTION_DAYS : Number(value);
  const retentionDays = Number.isSafeInteger(configured)
    && configured >= MIN_AUTOMATION_WORKER_RETENTION_DAYS
    && configured <= MAX_AUTOMATION_WORKER_RETENTION_DAYS
    ? configured
    : DEFAULT_AUTOMATION_WORKER_RETENTION_DAYS;

  return { retentionDays, batchSize: AUTOMATION_WORKER_RETENTION_BATCH_SIZE } as const;
}
