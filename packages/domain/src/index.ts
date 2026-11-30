export type SocialPlatform = "x" | "linkedin" | "facebook_page" | "daily_dev";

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

export interface SourceReference {
  url: string;
  title: string;
  sourceName: string;
  publishedAt: string | null;
  retrievedAt: string;
  excerpt?: string;
}

export interface BrandProfile {
  id: string;
  workspaceId: string;
  name: string;
  niche: string;
  audience: string;
  voice: string[];
  contentPillars: string[];
  prohibitedTopics: string[];
  styleGuide: string;
  version: number;
}

export interface SocialAccount {
  id: string;
  workspaceId: string;
  platform: SocialPlatform;
  providerAccountId: string;
  handle: string;
  displayName: string;
  status: "connected" | "expired" | "revoked" | "mock";
  capabilities: {
    readProfile: boolean;
    readAnalytics: boolean;
    publishText: boolean;
    publishMedia: boolean;
  };
}

export interface ContentDraft {
  id: string;
  workspaceId: string;
  brandProfileId: string;
  targetAccountId: string;
  platform: SocialPlatform;
  body: string;
  status: ContentStatus;
  revision: number;
  approvedRevision: number | null;
  sourceReferences: SourceReference[];
  scheduledAt: string | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApprovalRecord {
  id: string;
  workspaceId: string;
  draftId: string;
  revision: number;
  reviewerId: string;
  decision: "approved" | "rejected" | "revision_requested";
  comment: string | null;
  createdAt: string;
}

export class DomainError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = "DomainError";
  }
}

export function editDraft(draft: ContentDraft, body: string, now: string): ContentDraft {
  if (["published", "publishing", "cancelled"].includes(draft.status)) {
    throw new DomainError("This draft can no longer be edited.", "DRAFT_LOCKED");
  }
  const nextBody = body.trim();
  if (!nextBody) throw new DomainError("Draft content cannot be empty.", "EMPTY_DRAFT");
  return {
    ...draft,
    body: nextBody,
    revision: draft.revision + 1,
    approvedRevision: null,
    status: "needs_review",
    scheduledAt: null,
    updatedAt: now,
  };
}

export function approveDraft(draft: ContentDraft, reviewerId: string, now: string): {
  draft: ContentDraft;
  approval: ApprovalRecord;
} {
  if (draft.status !== "needs_review" && draft.status !== "revision_requested" && draft.status !== "draft") {
    throw new DomainError("Only a draft awaiting review can be approved.", "INVALID_APPROVAL_STATE");
  }
  const approval: ApprovalRecord = {
    id: crypto.randomUUID(),
    workspaceId: draft.workspaceId,
    draftId: draft.id,
    revision: draft.revision,
    reviewerId,
    decision: "approved",
    comment: null,
    createdAt: now,
  };
  return {
    draft: { ...draft, status: "approved", approvedRevision: draft.revision, updatedAt: now },
    approval,
  };
}

export function scheduleApprovedDraft(draft: ContentDraft, scheduledAt: string, now: string): ContentDraft {
  if (draft.status !== "approved" || draft.approvedRevision !== draft.revision) {
    throw new DomainError("A current approval is required before scheduling.", "APPROVAL_REQUIRED");
  }
  if (!Number.isFinite(Date.parse(scheduledAt)) || Date.parse(scheduledAt) <= Date.parse(now)) {
    throw new DomainError("Scheduled time must be a valid future timestamp.", "INVALID_SCHEDULE_TIME");
  }
  return { ...draft, status: "scheduled", scheduledAt, updatedAt: now };
}

export function assertPublishable(draft: ContentDraft): void {
  if (draft.status !== "scheduled" && draft.status !== "approved") {
    throw new DomainError("Draft is not approved for publishing.", "APPROVAL_REQUIRED");
  }
  if (draft.approvedRevision === null || draft.approvedRevision !== draft.revision) {
    throw new DomainError("Approval does not match the current content revision.", "STALE_APPROVAL");
  }
}
