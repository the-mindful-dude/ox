import { asc, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { researchSources } from "@/lib/db/schema";

/**
 * Select a bounded refresh window without starving sources that have never
 * been attempted. PostgreSQL sorts NULL values last for ascending order
 * unless explicitly overridden, which would otherwise keep untouched sources
 * behind the same previously-attempted window.
 */
export async function listResearchRefreshCandidates(limit = 250) {
  const boundedLimit = Math.min(250, Math.max(1, Math.trunc(limit)));

  return getDb().select({
    id: researchSources.id,
    workspaceId: researchSources.workspaceId,
    sourceType: researchSources.sourceType,
    sourceUrl: researchSources.sourceUrl,
    pollIntervalMinutes: researchSources.pollIntervalMinutes,
    lastAttemptAt: researchSources.lastAttemptAt,
  }).from(researchSources)
    .where(sql`${researchSources.isEnabled} = true AND ${researchSources.sourceType} IN ('rss', 'website')`)
    .orderBy(
      sql`${researchSources.lastAttemptAt} ASC NULLS FIRST`,
      asc(researchSources.id),
    )
    .limit(boundedLimit);
}
