import { describe, expect, it } from "vitest";
import {
  approveDraft,
  assertPublishable,
  editDraft,
  scheduleApprovedDraft,
  type ContentDraft,
} from "./index";

const draft: ContentDraft = {
  id: "draft-1",
  workspaceId: "workspace-1",
  brandProfileId: "brand-1",
  targetAccountId: "account-1",
  platform: "x",
  body: "A useful idea.",
  status: "needs_review",
  revision: 1,
  approvedRevision: null,
  sourceReferences: [],
  scheduledAt: null,
  publishedAt: null,
  createdAt: "2026-11-30T10:00:00.000Z",
  updatedAt: "2026-11-30T10:00:00.000Z",
};

describe("content approval invariants", () => {
  it("requires explicit approval before scheduling", () => {
    expect(() => scheduleApprovedDraft(draft, "2026-12-01T10:00:00.000Z", "2026-11-30T10:00:00.000Z"))
      .toThrow(/current approval is required/i);
  });

  it("binds approval to the exact draft revision", () => {
    const result = approveDraft(draft, "reviewer-1", "2026-11-30T11:00:00.000Z");
    expect(result.draft.status).toBe("approved");
    expect(result.draft.approvedRevision).toBe(1);
    expect(result.approval.revision).toBe(1);
    expect(() => assertPublishable(result.draft)).not.toThrow();
  });

  it("invalidates approval when the draft is edited", () => {
    const approved = approveDraft(draft, "reviewer-1", "2026-11-30T11:00:00.000Z").draft;
    const edited = editDraft(approved, "A revised idea.", "2026-11-30T12:00:00.000Z");
    expect(edited.revision).toBe(2);
    expect(edited.approvedRevision).toBeNull();
    expect(edited.status).toBe("needs_review");
    expect(() => assertPublishable(edited)).toThrow(/not approved/i);
  });

  it("schedules only a currently approved revision", () => {
    const approved = approveDraft(draft, "reviewer-1", "2026-11-30T11:00:00.000Z").draft;
    const scheduled = scheduleApprovedDraft(approved, "2026-12-01T10:00:00.000Z", "2026-11-30T11:00:00.000Z");
    expect(scheduled.status).toBe("scheduled");
    expect(scheduled.scheduledAt).toBe("2026-12-01T10:00:00.000Z");
  });
});
