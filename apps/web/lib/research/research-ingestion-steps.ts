import { and, eq, inArray } from "drizzle-orm";
import { FatalError, RetryableError } from "workflow";
import { getDb } from "@/lib/db";
import {
  activityEvents,
  researchItems,
  researchRuns,
  researchSources,
} from "@/lib/db/schema";
import { ingestRssFeed } from "@/lib/research/rss";
import { ingestWebsiteArticle } from "@/lib/research/website";

export type ResearchRunSource = {
  runId: number;
  workspaceId: number;
  sourceId: number;
  sourceType: "rss" | "website";
  sourceUrl: string;
  sourceLabel: string;
  requestedBy: string | null;
};

export type IngestedResearchEntry = {
  externalId: string;
  title: string;
  url: string;
  summary: string;
  description: string;
  canonicalUrl: string | null;
  contentHash: string | null;
  extractionStatus: "feed_excerpt" | "extracted";
  extractionError: null;
  author: string | null;
  publishedAt: string | null;
};

export async function loadResearchRunSource(runId: number): Promise<ResearchRunSource> {
  "use step";
  const [record] = await getDb().select({
    runId: researchRuns.id,
    workspaceId: researchRuns.workspaceId,
    sourceId: researchSources.id,
    sourceType: researchSources.sourceType,
    sourceUrl: researchSources.sourceUrl,
    sourceLabel: researchSources.label,
    requestedBy: researchRuns.requestedBy,
    runStatus: researchRuns.status,
    sourceEnabled: researchSources.isEnabled,
  }).from(researchRuns)
    .innerJoin(researchSources, and(
      eq(researchRuns.sourceId, researchSources.id),
      eq(researchRuns.workspaceId, researchSources.workspaceId),
    ))
    .where(eq(researchRuns.id, runId))
    .limit(1);

  if (!record) throw new FatalError("research_run_not_found");
  if (record.runStatus === "cancelled") throw new FatalError("research_run_cancelled");
  if (!record.sourceEnabled) throw new FatalError("research_source_disabled");
  if ((record.sourceType !== "rss" && record.sourceType !== "website") || !record.sourceUrl) {
    throw new FatalError("unsupported_research_source");
  }

  const [claimed] = await getDb().update(researchRuns).set({
    status: "running",
    startedAt: new Date(),
  }).where(and(
    eq(researchRuns.id, runId),
    eq(researchRuns.workspaceId, record.workspaceId),
    inArray(researchRuns.status, ["queued", "running"]),
  )).returning({ id: researchRuns.id });
  if (!claimed) throw new FatalError("research_run_cancelled");

  return {
    runId: record.runId,
    workspaceId: record.workspaceId,
    sourceId: record.sourceId,
    sourceType: record.sourceType,
    sourceUrl: record.sourceUrl,
    sourceLabel: record.sourceLabel,
    requestedBy: record.requestedBy,
  };
}

export async function fetchResearchEntries(source: ResearchRunSource): Promise<IngestedResearchEntry[]> {
  "use step";
  try {
    if (source.sourceType === "rss") {
      const entries = await ingestRssFeed(source.sourceUrl);
      return entries.map((entry) => ({
        ...entry,
        description: "",
        canonicalUrl: null,
        contentHash: null,
        extractionStatus: "feed_excerpt" as const,
        extractionError: null,
        publishedAt: entry.publishedAt?.toISOString() ?? null,
      }));
    }

    const article = await ingestWebsiteArticle(source.sourceUrl);
    return [{
      ...article,
      publishedAt: article.publishedAt?.toISOString() ?? null,
    }];
  } catch (error) {
    const code = error instanceof Error ? error.message : "research_fetch_failed";
    if (code === "feed_timeout" || code === "website_timeout") {
      throw new RetryableError(code, { retryAfter: "30s" });
    }
    throw new FatalError(code);
  }
}

export async function persistResearchEntries(
  source: ResearchRunSource,
  entries: IngestedResearchEntry[],
) {
  "use step";
  return getDb().transaction(async (tx) => {
    const [run] = await tx.select({
      status: researchRuns.status,
      itemsFound: researchRuns.itemsFound,
    })
      .from(researchRuns)
      .where(and(
        eq(researchRuns.id, source.runId),
        eq(researchRuns.workspaceId, source.workspaceId),
      ))
      .limit(1);

    if (!run || run.status === "cancelled") {
      return { runId: source.runId, status: "cancelled" as const, itemsFound: 0 };
    }
    if (run.status === "succeeded") {
      return { runId: source.runId, status: "succeeded" as const, itemsFound: run.itemsFound };
    }
    if (run.status !== "running") throw new FatalError("research_run_not_active");

    for (const entry of entries) {
      await tx.insert(researchItems).values({
        workspaceId: source.workspaceId,
        sourceId: source.sourceId,
        runId: source.runId,
        externalId: entry.externalId,
        title: entry.title,
        url: entry.url,
        canonicalUrl: entry.canonicalUrl,
        description: entry.description,
        contentHash: entry.contentHash,
        extractionStatus: entry.extractionStatus,
        extractionError: entry.extractionError,
        summary: entry.summary,
        author: entry.author,
        publishedAt: entry.publishedAt ? new Date(entry.publishedAt) : null,
      }).onConflictDoUpdate({
        target: [researchItems.workspaceId, researchItems.sourceId, researchItems.externalId],
        set: {
          runId: source.runId,
          title: entry.title,
          url: entry.url,
          canonicalUrl: entry.canonicalUrl,
          description: entry.description,
          contentHash: entry.contentHash,
          extractionStatus: entry.extractionStatus,
          extractionError: entry.extractionError,
          summary: entry.summary,
          author: entry.author,
          publishedAt: entry.publishedAt ? new Date(entry.publishedAt) : null,
          fetchedAt: new Date(),
        },
      });
    }

    const [completed] = await tx.update(researchRuns).set({
      status: "succeeded",
      itemsFound: entries.length,
      errorCode: null,
      finishedAt: new Date(),
    }).where(and(
      eq(researchRuns.id, source.runId),
      eq(researchRuns.workspaceId, source.workspaceId),
      eq(researchRuns.status, "running"),
    )).returning({ id: researchRuns.id });
    if (!completed) throw new FatalError("research_run_cancelled");
    await tx.update(researchSources).set({
      lastCheckedAt: new Date(),
      updatedAt: new Date(),
    }).where(and(
      eq(researchSources.id, source.sourceId),
      eq(researchSources.workspaceId, source.workspaceId),
    ));
    await tx.insert(activityEvents).values({
      workspaceId: source.workspaceId,
      actorUserId: source.requestedBy,
      eventType: source.sourceType === "rss" ? "research.rss_ingested" : "research.website_ingested",
      entityType: "research_run",
      entityId: String(source.runId),
      summary: source.sourceType === "rss" ? "RSS feed ingested" : "Website article ingested",
      metadata: { sourceId: source.sourceId, sourceLabel: source.sourceLabel, itemsFound: entries.length },
    });

    return { runId: source.runId, status: "succeeded" as const, itemsFound: entries.length };
  });
}

export async function markResearchRunFailed(runId: number, errorCode: string) {
  "use step";
  await getDb().update(researchRuns).set({
    status: "failed",
    errorCode: /^[a-z0-9_]+$/.test(errorCode) ? errorCode : "research_workflow_failed",
    finishedAt: new Date(),
  }).where(and(
    eq(researchRuns.id, runId),
    // A cancellation request is authoritative and must not be overwritten by
    // a late step failure.
    inArray(researchRuns.status, ["queued", "running"]),
  ));
}
