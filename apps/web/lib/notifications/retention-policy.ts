export const NOTIFICATION_READ_RETENTION_DAYS = 180;
export const NOTIFICATION_CLEANUP_BATCH_SIZE = 500;

export function getNotificationReadRetentionCutoff(now: Date): Date {
  return new Date(now.getTime() - NOTIFICATION_READ_RETENTION_DAYS * 24 * 60 * 60 * 1000);
}
