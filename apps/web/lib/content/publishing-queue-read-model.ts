import { and, desc, eq, inArray } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "@/lib/db/schema";
import { publishingJobAttempts } from "@/lib/db/schema";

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
