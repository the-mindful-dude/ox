import { and, desc, eq, inArray } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "@/lib/db/schema";
import { activityEvents, publishingJobAttempts } from "@/lib/db/schema";

type Database = NodePgDatabase<typeof schema>;

export async function listLatestPublishingAttempts(
  db: Database,
  workspaceId: number,
  publishingJobIds: number[],
) {
  if (publishingJobIds.length === 0) return [];

  return db.selectDistinctOn([publishingJobAttempts.publishingJobId], {
    publishingJobId: publishingJobAttempts.publishingJobId,
    attemptNumber: publishingJobAttempts.attemptNumber,
    state: publishingJobAttempts.state,
    errorCode: publishingJobAttempts.errorCode,
    providerPostId: publishingJobAttempts.providerPostId,
    canonicalUrl: publishingJobAttempts.canonicalUrl,
    actorUserId: publishingJobAttempts.actorUserId,
    startedAt: publishingJobAttempts.startedAt,
    finishedAt: publishingJobAttempts.finishedAt,
  }).from(publishingJobAttempts)
    .where(and(
      eq(publishingJobAttempts.workspaceId, workspaceId),
      inArray(publishingJobAttempts.publishingJobId, publishingJobIds),
    ))
    .orderBy(
      publishingJobAttempts.publishingJobId,
      desc(publishingJobAttempts.attemptNumber),
    );
}

const publishingReconciliationEventTypes = [
  "publishing.reconciled_published",
  "publishing.reconciled_not_published",
] as const;

export async function listPublishingReconciliationEvents(
  db: Database,
  workspaceId: number,
  publishingJobId: number,
  limit = 50,
) {
  const boundedLimit = Number.isFinite(limit)
    ? Math.min(100, Math.max(1, Math.floor(limit)))
    : 50;

  const events = await db.select({
    id: activityEvents.id,
    eventType: activityEvents.eventType,
    actorUserId: activityEvents.actorUserId,
    actorNameSnapshot: activityEvents.actorNameSnapshot,
    summary: activityEvents.summary,
    metadata: activityEvents.metadata,
    createdAt: activityEvents.createdAt,
  }).from(activityEvents)
    .where(and(
      eq(activityEvents.workspaceId, workspaceId),
      eq(activityEvents.entityType, "publishing_job"),
      eq(activityEvents.entityId, String(publishingJobId)),
      inArray(activityEvents.eventType, [...publishingReconciliationEventTypes]),
    ))
    .orderBy(desc(activityEvents.createdAt), desc(activityEvents.id))
    .limit(boundedLimit);

  return events.reverse();
}
