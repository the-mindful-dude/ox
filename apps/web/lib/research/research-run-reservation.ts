import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { researchRuns, researchSources } from "@/lib/db/schema";
import { sql } from "drizzle-orm";

export type ResearchRunReservation =
  | { kind: "source_unavailable" }
  | { kind: "unsupported_source" }
  | { kind: "not_due" }
  | { kind: "active"; runId: number }
  | { kind: "creation_failed" }
  | { kind: "reserved"; runId: number; sourceType: "rss" | "website" };

type ReserveResearchRunInput = {
  workspaceId: number;
  sourceId: number;
  requestedBy: string | null;
  now?: Date;
  respectPollInterval?: boolean;
};

/**
 * Reserve one durable ingestion run while serializing with both manual and
 * scheduled requests and with concurrent source configuration changes.
 */
export async function reserveResearchRun(
  input: ReserveResearchRunInput,
): Promise<ResearchRunReservation> {
  const now = input.now ?? new Date();

  return getDb().transaction(async (tx): Promise<ResearchRunReservation> => {
    // Source IDs are globally unique, so this advisory key is shared by
    // manual and scheduled callers for the same source.
    await tx.execute(sql`select pg_advisory_xact_lock(${input.sourceId}::bigint)`);

    const sourceResult = await tx.execute(sql`
      SELECT is_enabled, source_type, source_url, poll_interval_minutes, last_attempt_at
      FROM research_sources
      WHERE id = ${input.sourceId} AND workspace_id = ${input.workspaceId}
      FOR UPDATE
    `);
    const source = sourceResult.rows[0] as {
      is_enabled: boolean;
      source_type: string;
      source_url: string | null;
      poll_interval_minutes: number;
      last_attempt_at: Date | string | null;
    } | undefined;

    if (!source?.is_enabled) return { kind: "source_unavailable" };
    if (!source.source_url || !["rss", "website"].includes(source.source_type)) {
      return { kind: "unsupported_source" };
    }

    if (input.respectPollInterval && source.last_attempt_at) {
      const intervalMs = Math.max(15, source.poll_interval_minutes) * 60_000;
      // Raw SQL results may expose timestamptz as an ISO string depending on\n      // the driver/parser path; normalize before comparing poll deadlines.\n      const lastAttemptAt = source.last_attempt_at instanceof Date\n        ? source.last_attempt_at.getTime()\n        : new Date(source.last_attempt_at).getTime();\n      if (Number.isFinite(lastAttemptAt) && now.getTime() - lastAttemptAt < intervalMs) {
        return { kind: "not_due" };
      }
    }

    const [active] = await tx.select({ id: researchRuns.id })
      .from(researchRuns)
      .where(and(
        eq(researchRuns.workspaceId, input.workspaceId),
        eq(researchRuns.sourceId, input.sourceId),
        inArray(researchRuns.status, ["queued", "running"]),
      ))
      .limit(1);
    if (active) return { kind: "active", runId: active.id };

    const [created] = await tx.insert(researchRuns).values({
      workspaceId: input.workspaceId,
      sourceId: input.sourceId,
      requestedBy: input.requestedBy,
      status: "queued",
    }).returning({ id: researchRuns.id });
    if (!created) return { kind: "creation_failed" };

    await tx.update(researchSources).set({
      lastAttemptAt: now,
      updatedAt: now,
    }).where(and(
      eq(researchSources.id, input.sourceId),
      eq(researchSources.workspaceId, input.workspaceId),
    ));

    return {
      kind: "reserved",
      runId: created.id,
      sourceType: source.source_type as "rss" | "website",
    };
  });
}
