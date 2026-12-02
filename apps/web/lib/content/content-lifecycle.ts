export type ContentStatus =
  | "idea"
  | "draft"
  | "needs_review"
  | "revision_requested"
  | "approved"
  | "scheduled"
  | "publishing"
  | "published"
  | "rejected"
  | "failed"
  | "cancelled";

export function canScheduleContent(input: {
  status: ContentStatus;
  revision: number;
  approvedRevision: number | null;
  hasRecordedApproval: boolean;
}): boolean {
  return input.status === "approved"
    && input.approvedRevision !== null
    && input.approvedRevision === input.revision
    && input.hasRecordedApproval;
}

export function parseScheduleDate(input: {
  scheduledAt: unknown;
  timezone: unknown;
  now?: Date;
}): { ok: true; scheduledAt: Date; timezone: string } | { ok: false; error: string } {
  if (typeof input.scheduledAt !== "string" || !/(Z|[+-]\d{2}:\d{2})$/i.test(input.scheduledAt)) {
    return { ok: false, error: "scheduledAt must be an ISO-8601 timestamp with an explicit UTC offset." };
  }
  const scheduledAt = new Date(input.scheduledAt);
  if (!Number.isFinite(scheduledAt.getTime())) {
    return { ok: false, error: "scheduledAt is not a valid date." };
  }
  const now = input.now ?? new Date();
  if (scheduledAt.getTime() <= now.getTime()) {
    return { ok: false, error: "scheduledAt must be in the future." };
  }
  if (scheduledAt.getTime() > now.getTime() + 366 * 24 * 60 * 60 * 1000) {
    return { ok: false, error: "Content cannot be scheduled more than 366 days ahead." };
  }
  if (typeof input.timezone !== "string" || input.timezone.length > 100) {
    return { ok: false, error: "A valid IANA timezone is required." };
  }
  try {
    new Intl.DateTimeFormat("en", { timeZone: input.timezone }).format(now);
  } catch {
    return { ok: false, error: "A valid IANA timezone is required." };
  }
  return { ok: true, scheduledAt, timezone: input.timezone };
}
