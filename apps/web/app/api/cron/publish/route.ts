import { randomUUID, timingSafeEqual } from "node:crypto";
import { and, asc, desc, eq, lte, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { activityEvents, contentApprovals, contentDrafts, integrationCredentials, publishedPosts, publishingJobAttempts, publishingJobs, socialAccounts } from "@/lib/db/schema";
import { getValidSocialAccessToken } from "@/lib/integrations/credential-store";
import { updateSocialAccountStateForCredentialFailure } from "@/lib/integrations/credential-failure-state";
import { publishSocialPost, SocialPublishError } from "@/lib/integrations/social-publishers";
import { isSocialProvider } from "@/lib/integrations/provider-registry";
import { validateDraftContent } from "@/lib/content/platform-constraints";
import { startAgentTraceSpan, finishAgentTraceSpan } from "@/lib/agent/agent-tracing";
import { recordTrustedInternalEvent } from "@/lib/agent/trusted-internal-events";
import { assertPublishedPostIdentity } from "@/lib/content/published-post-identity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const BATCH_SIZE = 3;
const LEASE_MS = 90_000;

function authorized(request: Request) {
  const expected = process.env.CRON_SECRET;
  const supplied = request.headers.get("authorization")?.replace(/^Bearer\\s+/i, "");
  if (!expected || !supplied) return false;
  const a = Buffer.from(expected), b = Buffer.from(supplied);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function claimJob() {
  return getDb().transaction(async (tx) => {
    const [candidate] = await tx.select({ id: publishingJobs.id }).from(publishingJobs)
      .where(and(eq(publishingJobs.status, "queued"), lte(publishingJobs.availableAt, new Date())))
      .orderBy(asc(publishingJobs.availableAt), asc(publishingJobs.id))
      .limit(1).for("update", { skipLocked: true });
    if (!candidate) return null;
    const leaseToken = randomUUID();
    const [claimed] = await tx.update(publishingJobs).set({
      status: "publishing",
      leaseToken,
      leaseExpiresAt: new Date(Date.now() + LEASE_MS),
      attemptCount: sql`${publishingJobs.attemptCount}+1`,
      totalAttemptCount: sql`${publishingJobs.totalAttemptCount}+1`,
      startedAt: new Date(),
    }).where(and(eq(publishingJobs.id, candidate.id), eq(publishingJobs.status, "queued")))
      .returning({
        id: publishingJobs.id, workspaceId: publishingJobs.workspaceId,
        leaseToken: publishingJobs.leaseToken, traceId: publishingJobs.traceId,
        totalAttemptCount: publishingJobs.totalAttemptCount,
      });
    if (!claimed) return null;
    await tx.insert(publishingJobAttempts).values({
      workspaceId: claimed.workspaceId,
      publishingJobId: claimed.id,
      attemptNumber: claimed.totalAttemptCount,
      leaseToken,
      state: "started",
    });
    return { ...claimed, leaseToken };
  });
}

async function finishFailure(input: {
  id: number; workspaceId: number; draftId: number; token: string;
  code: string; retryable: boolean; ambiguous: boolean; attempt: number; maxAttempts: number;
}) {
  const retry = input.retryable && input.attempt < input.maxAttempts;
  const uncertain = input.ambiguous;
  const status = uncertain ? "uncertain" : retry ? "queued" : "failed";
  const delay = Math.min(60, 2 ** Math.max(1, input.attempt));
  const now = new Date();
  await getDb().transaction(async (tx) => {
    const [updated] = await tx.update(publishingJobs).set({
      status, errorCode: input.code,
      availableAt: retry ? new Date(now.getTime() + delay * 60_000) : now,
      leaseToken: null, leaseExpiresAt: null, ...(!retry ? { finishedAt: now } : {}),
    }).where(and(
      eq(publishingJobs.id, input.id), eq(publishingJobs.workspaceId, input.workspaceId),
      eq(publishingJobs.status, "publishing"), eq(publishingJobs.leaseToken, input.token),
    )).returning({ id: publishingJobs.id });
    if (!updated) return;
    await tx.update(publishingJobAttempts).set({
      state: uncertain ? "uncertain" : retry ? "retry_scheduled" : "failed",
      errorCode: input.code,
      finishedAt: now,
    }).where(and(
      eq(publishingJobAttempts.workspaceId, input.workspaceId),
      eq(publishingJobAttempts.publishingJobId, input.id),
      eq(publishingJobAttempts.leaseToken, input.token),
      eq(publishingJobAttempts.state, "started"),
    ));
    if (!retry && !uncertain) {
      await tx.execute(sql`UPDATE content_drafts SET status='failed',updated_at=${now}
        WHERE id=${input.draftId} AND workspace_id=${input.workspaceId} AND status IN ('scheduled','publishing')`);
    } else if (retry) {
      await tx.update(contentDrafts).set({ status: "scheduled", updatedAt: now }).where(and(
        eq(contentDrafts.id, input.draftId), eq(contentDrafts.workspaceId, input.workspaceId),
        eq(contentDrafts.status, "publishing"),
      ));
    }
    await recordTrustedInternalEvent(tx, {
      workspaceId: input.workspaceId,
      producer: "publishing.lifecycle",
      eventType: uncertain ? "publishing.uncertain" : retry ? "publishing.retry_scheduled" : "publishing.failed",
      sourceId: String(input.id),
      deduplicationKey: `publishing.${status}:${input.id}:${input.attempt}`,
      payload: { publishingJobId: input.id, errorCode: input.code, attempt: input.attempt, status },
    });
    await tx.insert(activityEvents).values({
      workspaceId: input.workspaceId,
      eventType: uncertain ? "publishing.uncertain" : retry ? "publishing.retry_scheduled" : "publishing.failed",
      entityType: "publishing_job", entityId: String(input.id),
      summary: uncertain ? "Publishing outcome requires reconciliation" : retry ? "Publishing retry scheduled" : "Publishing failed",
      metadata: { code: input.code, attempt: input.attempt, retryDelayMinutes: retry ? delay : null },
    });
  });
}

async function processJob(claim: { id: number; workspaceId: number; leaseToken: string; traceId: string }) {
  const [job] = await getDb().select({
    id: publishingJobs.id, workspaceId: publishingJobs.workspaceId, draftId: publishingJobs.draftId,
    accountId: publishingJobs.targetAccountId, attempt: publishingJobs.attemptCount,
    maxAttempts: publishingJobs.maxAttempts, draftStatus: contentDrafts.status,
    revision: contentDrafts.revision, approvedRevision: contentDrafts.approvedRevision,
    platform: contentDrafts.platform, body: contentDrafts.body,
    approvalRevision: contentApprovals.revision, decision: contentApprovals.decision,
    providerAccountId: socialAccounts.providerAccountId, handle: socialAccounts.handle,
    providerMetadata: socialAccounts.providerMetadata, capabilities: socialAccounts.capabilities,
    accountStatus: socialAccounts.status,
    credentialId: integrationCredentials.id,
    credentialUpdatedAt: sql<string>`${integrationCredentials.updatedAt}::text`,
  }).from(publishingJobs)
    .innerJoin(contentDrafts, and(
      eq(contentDrafts.id, publishingJobs.draftId), eq(contentDrafts.workspaceId, publishingJobs.workspaceId),
    ))
    .innerJoin(contentApprovals, and(
      eq(contentApprovals.id, publishingJobs.approvalId),
      eq(contentApprovals.workspaceId, publishingJobs.workspaceId),
      eq(contentApprovals.draftId, publishingJobs.draftId),
    ))
    .innerJoin(socialAccounts, and(
      eq(socialAccounts.id, publishingJobs.targetAccountId), eq(socialAccounts.workspaceId, publishingJobs.workspaceId),
    ))
    .leftJoin(integrationCredentials, and(
      eq(integrationCredentials.socialAccountId, socialAccounts.id),
      eq(integrationCredentials.workspaceId, socialAccounts.workspaceId),
      sql`${integrationCredentials.revokedAt} IS NULL`,
    ))
    .where(and(
      eq(publishingJobs.id, claim.id), eq(publishingJobs.workspaceId, claim.workspaceId),
      eq(publishingJobs.status, "publishing"), eq(publishingJobs.leaseToken, claim.leaseToken),
    )).orderBy(desc(integrationCredentials.updatedAt), desc(integrationCredentials.id))
    .limit(1).for("share", { of: socialAccounts });
  if (!job) return "lost_lease";

  const accountHasPublishCapability = (job.capabilities as Record<string, unknown> | null)?.publish === true;
  const accountEligibleForRefresh = job.accountStatus === "expired";
  const accountReady = accountEligibleForRefresh
    || (job.accountStatus === "connected" && accountHasPublishCapability);

  if (!isSocialProvider(job.platform) || job.draftStatus !== "scheduled"
    || job.revision !== job.approvedRevision || job.approvalRevision !== job.revision
    || job.decision !== "approved" || !accountReady) {
    await finishFailure({
      id: job.id, workspaceId: job.workspaceId, draftId: job.draftId, token: claim.leaseToken,
      code: "publishing_precondition_failed", retryable: false, ambiguous: false,
      attempt: job.attempt, maxAttempts: job.maxAttempts,
    });
    return "failed";
  }

  const [transition] = await getDb().update(contentDrafts).set({ status: "publishing", updatedAt: new Date() })
    .where(and(
      eq(contentDrafts.id, job.draftId), eq(contentDrafts.workspaceId, job.workspaceId),
      eq(contentDrafts.status, "scheduled"), eq(contentDrafts.revision, job.revision),
      eq(contentDrafts.approvedRevision, job.revision),
    )).returning({ id: contentDrafts.id });
  if (!transition) {
    await finishFailure({
      id: job.id, workspaceId: job.workspaceId, draftId: job.draftId, token: claim.leaseToken,
      code: "publishing_draft_transition_conflict", retryable: false, ambiguous: false,
      attempt: job.attempt, maxAttempts: job.maxAttempts,
    });
    return "failed";
  }

  let published: { providerPostId: string; canonicalUrl: string | null; metadata: Record<string, unknown> };
  try {
    const preflight = validateDraftContent(job.platform, job.body);
    if (!preflight.ok) throw new SocialPublishError(preflight.error ?? "Platform content validation failed.", "content_platform_limit_exceeded", false, false);
    const accessToken = await getValidSocialAccessToken({
      workspaceId: job.workspaceId, accountId: job.accountId, provider: job.platform,
    });
    const [refreshedAccount] = await getDb().select({
      status: socialAccounts.status, capabilities: socialAccounts.capabilities,
    }).from(socialAccounts).where(and(
      eq(socialAccounts.id, job.accountId), eq(socialAccounts.workspaceId, job.workspaceId),
    )).limit(1);
    if (!refreshedAccount || refreshedAccount.status !== "connected"
      || (refreshedAccount.capabilities as Record<string, unknown>).publish !== true) {
      throw new SocialPublishError("The refreshed token no longer has publish permission.", "social_publish_scope_missing", false, false);
    }
    let providerSpan: { spanId: string; startedAtMs: number } | null = null;
    try {
      providerSpan = await startAgentTraceSpan({
        traceId: claim.traceId,
        workspaceId: job.workspaceId,
        publishingJobId: job.id,
        name: "publishing.provider_request",
        kind: "workflow",
        attributes: { provider: job.platform, attempt: job.attempt },
      });
    } catch { /* tracing is best-effort */ }
    try {
      published = await publishSocialPost({
        provider: job.platform, accessToken, handle: job.handle,
        providerMetadata: job.providerMetadata as Record<string, unknown>, body: job.body,
      });
      if (providerSpan) {
        try { await finishAgentTraceSpan({ ...providerSpan, status: "succeeded" }); } catch { /* best-effort */ }
      }
    } catch (providerError) {
      if (providerSpan) {
        try { await finishAgentTraceSpan({
          ...providerSpan,
          status: "failed",
          attributes: {
            provider: job.platform,
            error_code: providerError instanceof SocialPublishError ? providerError.code : "provider_request_failed",
          },
        }); } catch { /* best-effort */ }
      }
      throw providerError;
    }
  } catch (error) {
    if (error instanceof Error && error.message === "social_credential_reauthorization_required") {
      await updateSocialAccountStateForCredentialFailure({
        workspaceId: job.workspaceId,
        accountId: job.accountId,
        credentialId: job.credentialId,
        credentialUpdatedAt: job.credentialUpdatedAt,
        status: "reauthorization_required",
      });
    } else if (error instanceof Error && [
      "social_credential_expired", "social_credential_missing", "social_credential_decryption_failed",
      "social_credential_key_version_unsupported", "oauth_provider_rejected", "provider_authorization_failed",
    ].includes(error.message)) {
      await updateSocialAccountStateForCredentialFailure({
        workspaceId: job.workspaceId,
        accountId: job.accountId,
        credentialId: job.credentialId,
        credentialUpdatedAt: job.credentialUpdatedAt,
        status: "expired",
      });
    }
    const failure = error instanceof SocialPublishError
      ? error
      : new SocialPublishError(
        "Credentials could not be prepared for publishing.",
        error instanceof Error ? error.message : "credential_refresh_failed",
        error instanceof Error && ["oauth_rate_limited", "oauth_provider_unavailable", "social_credential_refresh_in_progress"].includes(error.message),
        false,
      );
    await finishFailure({
      id: job.id, workspaceId: job.workspaceId, draftId: job.draftId, token: claim.leaseToken,
      code: failure.code, retryable: failure.retryable, ambiguous: failure.ambiguous,
      attempt: job.attempt, maxAttempts: job.maxAttempts,
    });
    return failure.ambiguous ? "uncertain" : failure.retryable ? "retry" : "failed";
  }

  try {
    const now = new Date();
    await getDb().transaction(async (tx) => {
      const [locked] = await tx.select({ id: publishingJobs.id }).from(publishingJobs).where(and(
        eq(publishingJobs.id, job.id), eq(publishingJobs.workspaceId, job.workspaceId),
        eq(publishingJobs.status, "publishing"), eq(publishingJobs.leaseToken, claim.leaseToken),
      )).for("update").limit(1);
      if (!locked) throw new Error("publishing_lease_lost_after_provider_success");
      const insertedPost = await tx.insert(publishedPosts).values({
        workspaceId: job.workspaceId, draftId: job.draftId, socialAccountId: job.accountId,
        providerPostId: published.providerPostId, canonicalUrl: published.canonicalUrl,
        publishedAt: now, providerMetadata: published.metadata,
      }).onConflictDoNothing().returning({ id: publishedPosts.id });
      if (!insertedPost.length) {
        await assertPublishedPostIdentity(
          (query) => tx.execute(query) as unknown as Promise<{ rows: unknown[] }>,
          {
            workspaceId: job.workspaceId,
            draftId: job.draftId,
            socialAccountId: job.accountId,
            providerPostId: published.providerPostId,
          },
        );
      }
      await tx.update(publishingJobAttempts).set({
        state: "succeeded",
        providerPostId: published.providerPostId,
        canonicalUrl: published.canonicalUrl,
        finishedAt: now,
      }).where(and(
        eq(publishingJobAttempts.workspaceId, job.workspaceId),
        eq(publishingJobAttempts.publishingJobId, job.id),
        eq(publishingJobAttempts.leaseToken, claim.leaseToken),
        eq(publishingJobAttempts.state, "started"),
      ));
      await tx.update(publishingJobs).set({
        status: "succeeded",
        providerResult: { providerPostId: published.providerPostId, canonicalUrl: published.canonicalUrl },
        errorCode: null, finishedAt: now, leaseToken: null, leaseExpiresAt: null,
      }).where(and(eq(publishingJobs.id, job.id), eq(publishingJobs.leaseToken, claim.leaseToken)));
      await tx.update(contentDrafts).set({ status: "published", publishedAt: now, updatedAt: now }).where(and(
        eq(contentDrafts.id, job.draftId), eq(contentDrafts.workspaceId, job.workspaceId),
        eq(contentDrafts.revision, job.revision), eq(contentDrafts.status, "publishing"),
      ));
      await recordTrustedInternalEvent(tx, {
        workspaceId: job.workspaceId,
        producer: "publishing.lifecycle",
        eventType: "publishing.succeeded",
        sourceId: String(job.id),
        deduplicationKey: `publishing.succeeded:${job.id}`,
        payload: { publishingJobId: job.id, draftId: job.draftId, platform: job.platform, providerPostId: published.providerPostId, canonicalUrl: published.canonicalUrl },
      });
      await tx.insert(activityEvents).values({
        workspaceId: job.workspaceId, eventType: "content.published", entityType: "content_draft",
        entityId: String(job.draftId), summary: "Approved content published",
        metadata: { provider: job.platform, publishingJobId: job.id, providerPostId: published.providerPostId, canonicalUrl: published.canonicalUrl },
      });
    });
    return "published";
  } catch {
    // The provider has confirmed creation. A local persistence failure must never
    // be treated as a failed post or retried automatically.
    await finishFailure({
      id: job.id, workspaceId: job.workspaceId, draftId: job.draftId, token: claim.leaseToken,
      code: "provider_succeeded_persistence_failed", retryable: false, ambiguous: true,
      attempt: job.attempt, maxAttempts: job.maxAttempts,
    });
    return "uncertain";
  }
}

export async function GET(request: Request) {
  if (!process.env.CRON_SECRET) return NextResponse.json({ error: "Publishing worker is not configured." }, { status: 503 });
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  if (process.env.OX_ENABLE_LIVE_PUBLISHING !== "1") {
    return NextResponse.json({ disabled: true, reason: "publishing_safety_gate_closed", claimed: 0 });
  }

  // An expired in-flight lease may already have reached the provider. Quarantine it
  // transactionally rather than replaying a non-idempotent external write.
  const staleCandidates = await getDb().select({
    id: publishingJobs.id,
    workspaceId: publishingJobs.workspaceId,
    attemptCount: publishingJobs.attemptCount,
    totalAttemptCount: publishingJobs.totalAttemptCount,
  }).from(publishingJobs).where(and(
    eq(publishingJobs.status, "publishing"),
    lte(publishingJobs.leaseExpiresAt, new Date()),
  )).orderBy(asc(publishingJobs.leaseExpiresAt)).limit(100);

  for (const candidate of staleCandidates) {
    await getDb().transaction(async (tx) => {
      const now = new Date();
      const [stale] = await tx.update(publishingJobs).set({
        status: "uncertain",
        errorCode: "publishing_lease_expired",
        leaseToken: null,
        leaseExpiresAt: null,
        finishedAt: now,
      }).where(and(
        eq(publishingJobs.id, candidate.id),
        eq(publishingJobs.workspaceId, candidate.workspaceId),
        eq(publishingJobs.status, "publishing"),
        lte(publishingJobs.leaseExpiresAt, now),
      )).returning({ id: publishingJobs.id, attemptCount: publishingJobs.attemptCount });
      if (!stale) return;
      await tx.update(publishingJobAttempts).set({
        state: "uncertain",
        errorCode: "publishing_lease_expired",
        finishedAt: now,
      }).where(and(
        eq(publishingJobAttempts.workspaceId, candidate.workspaceId),
        eq(publishingJobAttempts.publishingJobId, candidate.id),
        eq(publishingJobAttempts.attemptNumber, candidate.totalAttemptCount),
        eq(publishingJobAttempts.state, "started"),
      ));

      await recordTrustedInternalEvent(tx, {
        workspaceId: candidate.workspaceId,
        producer: "publishing.lifecycle",
        eventType: "publishing.uncertain",
        sourceId: String(candidate.id),
        deduplicationKey: `publishing.uncertain:${candidate.id}:${stale.attemptCount}`,
        payload: { publishingJobId: candidate.id, attempt: stale.attemptCount, errorCode: "publishing_lease_expired" },
      });
      await tx.insert(activityEvents).values({
        workspaceId: candidate.workspaceId,
        eventType: "publishing.uncertain",
        entityType: "publishing_job",
        entityId: String(candidate.id),
        summary: "Publishing lease expired; provider outcome needs reconciliation",
        metadata: { code: "publishing_lease_expired" },
      });
    });
  }

  const outcomes: string[] = [];
  for (let index = 0; index < BATCH_SIZE; index += 1) {
    const claim = await claimJob();
    if (!claim) break;
    outcomes.push(await processJob(claim));
  }
  return NextResponse.json({
    claimed: outcomes.length,
    published: outcomes.filter((value) => value === "published").length,
    failed: outcomes.filter((value) => value === "failed").length,
    retryScheduled: outcomes.filter((value) => value === "retry").length,
    uncertain: outcomes.filter((value) => value === "uncertain").length,
  });
}
