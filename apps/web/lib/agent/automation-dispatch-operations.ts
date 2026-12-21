import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "../db";
import { activityEvents, workspaceAutomationDispatches } from "../db/schema";

export const MAX_AUTOMATION_DISPATCH_REPLAY_BATCH = 25;

export type AutomationDispatchReplaySelection =
  | { valid: true; ids: number[] }
  | { valid: false; reason: "empty" | "too_many" | "invalid_id" | "duplicate_id" };

/** Validate an operator-supplied replay batch before opening a database transaction. */
export function parseAutomationDispatchReplaySelection(value: unknown): AutomationDispatchReplaySelection {
  if (!Array.isArray(value) || value.length === 0) return { valid: false, reason: "empty" };
  if (value.length > MAX_AUTOMATION_DISPATCH_REPLAY_BATCH) return { valid: false, reason: "too_many" };
  const ids: number[] = [];
  const seen = new Set<number>();
  for (const candidate of value) {
    if (typeof candidate !== "number" || !Number.isSafeInteger(candidate) || candidate <= 0) {
      return { valid: false, reason: "invalid_id" };
    }
    if (seen.has(candidate)) return { valid: false, reason: "duplicate_id" };
    seen.add(candidate);
    ids.push(candidate);
  }
  return { valid: true, ids: ids.sort((a, b) => a - b) };
}

export type AutomationDispatchBatchReplayResult =
  | { error: "invalid_selection" | "invalid_scope" | "not_found" | "not_replayable" }
  | { ids: number[]; count: number; status: "queued" };

/**
 * Atomically requeues a bounded batch of dead-lettered dispatches and records
 * one audit event per dispatch. The caller must pass the authenticated
 * workspace and actor; the optional database argument exists for integration
 * tests that exercise real concurrent PostgreSQL transactions.
 */
export async function replayAutomationDispatchBatch(
  input: { workspaceId: number; actorUserId: string; ids: unknown },
  database: ReturnType<typeof getDb> = getDb(),
): Promise<AutomationDispatchBatchReplayResult> {
  const selection = parseAutomationDispatchReplaySelection(input.ids);
  if (!selection.valid) return { error: "invalid_selection" };
  if (!Number.isSafeInteger(input.workspaceId) || input.workspaceId <= 0 || !input.actorUserId.trim()) {
    return { error: "invalid_scope" };
  }

  return database.transaction(async (tx) => {
    const selected = await tx.select({
      id: workspaceAutomationDispatches.id,
      automationId: workspaceAutomationDispatches.automationId,
      status: workspaceAutomationDispatches.status,
      attemptCount: workspaceAutomationDispatches.attemptCount,
    }).from(workspaceAutomationDispatches).where(and(
      eq(workspaceAutomationDispatches.workspaceId, input.workspaceId),
      inArray(workspaceAutomationDispatches.id, selection.ids),
    )).orderBy(workspaceAutomationDispatches.id).for("update");

    if (selected.length !== selection.ids.length) return { error: "not_found" as const };
    if (selected.some((dispatch) => dispatch.status !== "dead_lettered")) {
      return { error: "not_replayable" as const };
    }

    const now = new Date();
    await tx.update(workspaceAutomationDispatches).set({
      status: "queued",
      availableAt: now,
      claimedAt: null,
      claimToken: null,
      attemptCount: 0,
      lastErrorCode: null,
      deadLetteredAt: null,
      updatedAt: now,
    }).where(and(
      eq(workspaceAutomationDispatches.workspaceId, input.workspaceId),
      inArray(workspaceAutomationDispatches.id, selection.ids),
    ));
    await tx.insert(activityEvents).values(selected.map((dispatch) => ({
      workspaceId: input.workspaceId,
      actorUserId: input.actorUserId,
      eventType: "automation.dispatch.replayed",
      entityType: "automation_dispatch",
      entityId: String(dispatch.id),
      summary: "Dead-lettered automation dispatch replayed in batch",
      metadata: {
        automationId: dispatch.automationId,
        previousStatus: dispatch.status,
        previousAttemptCount: dispatch.attemptCount,
        replayBatchSize: selected.length,
      },
    })));
    return { ids: selection.ids, count: selected.length, status: "queued" as const };
  });
}
