import {
  approveDraft,
  assertPublishable,
  scheduleApprovedDraft,
  type ApprovalRecord,
  type BrandProfile,
  type ContentDraft,
  type SocialAccount,
  type SocialPlatform,
  type SourceReference,
} from "@ox/domain";

export interface DraftRepository {
  findById(workspaceId: string, draftId: string): Promise<ContentDraft | null>;
  save(draft: ContentDraft): Promise<void>;
  appendApproval(approval: ApprovalRecord): Promise<void>;
}

export interface BrandRepository {
  findById(workspaceId: string, brandProfileId: string): Promise<BrandProfile | null>;
}

export interface SocialAccountRepository {
  findById(workspaceId: string, accountId: string): Promise<SocialAccount | null>;
}

export interface ContentGenerationProvider {
  generateVariant(input: {
    idea: string;
    platform: SocialPlatform;
    brand: BrandProfile;
    sourceReferences: SourceReference[];
  }): Promise<{ body: string; model: string; generatedAt: string }>;
}

export interface Clock {
  now(): string;
}

export class ApproveDraft {
  constructor(private readonly drafts: DraftRepository, private readonly clock: Clock) {}

  async execute(input: { workspaceId: string; draftId: string; reviewerId: string }) {
    const draft = await this.drafts.findById(input.workspaceId, input.draftId);
    if (!draft) throw new Error("Draft not found.");
    const result = approveDraft(draft, input.reviewerId, this.clock.now());
    await this.drafts.save(result.draft);
    await this.drafts.appendApproval(result.approval);
    return result;
  }
}

export class ScheduleDraft {
  constructor(private readonly drafts: DraftRepository, private readonly clock: Clock) {}

  async execute(input: { workspaceId: string; draftId: string; scheduledAt: string }) {
    const draft = await this.drafts.findById(input.workspaceId, input.draftId);
    if (!draft) throw new Error("Draft not found.");
    const scheduled = scheduleApprovedDraft(draft, input.scheduledAt, this.clock.now());
    assertPublishable(scheduled);
    await this.drafts.save(scheduled);
    return scheduled;
  }
}

export class GeneratePlatformDraft {
  constructor(
    private readonly brands: BrandRepository,
    private readonly accounts: SocialAccountRepository,
    private readonly drafts: DraftRepository,
    private readonly generator: ContentGenerationProvider,
    private readonly clock: Clock,
  ) {}

  async execute(input: {
    workspaceId: string;
    brandProfileId: string;
    targetAccountId: string;
    idea: string;
    sourceReferences: SourceReference[];
  }) {
    const [brand, account] = await Promise.all([
      this.brands.findById(input.workspaceId, input.brandProfileId),
      this.accounts.findById(input.workspaceId, input.targetAccountId),
    ]);
    if (!brand || !account) throw new Error("Brand or account not found in this workspace.");
    const generated = await this.generator.generateVariant({
      idea: input.idea,
      platform: account.platform,
      brand,
      sourceReferences: input.sourceReferences,
    });
    const now = this.clock.now();
    const draft: ContentDraft = {
      id: crypto.randomUUID(),
      workspaceId: input.workspaceId,
      brandProfileId: brand.id,
      targetAccountId: account.id,
      platform: account.platform,
      body: generated.body,
      status: "needs_review",
      revision: 1,
      approvedRevision: null,
      sourceReferences: input.sourceReferences,
      scheduledAt: null,
      publishedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.drafts.save(draft);
    return draft;
  }
}
