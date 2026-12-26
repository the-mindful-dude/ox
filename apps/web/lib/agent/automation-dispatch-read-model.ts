import { desc, eq, sql } from "drizzle-orm";
import { getDb } from "../db";
import { workspaceAutomationDispatches, workspaceAutomations, workspaces } from "../db/schema";

export async function getAutomationDispatchQueueSnapshot(
  workspaceId: number,
  database: ReturnType<typeof getDb> = getDb(),
) {
  if (!Number.isSafeInteger(workspaceId) || workspaceId <= 0) {
    throw new Error("automation_dispatch_workspace_id_invalid");
  }

  return database.transaction(async (tx) => {
    // The status counts, workspace pause state and per-row held overlay must
    // share one snapshot or a concurrent pause/resume can make them disagree.
    await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`);

    const counts = await tx.select({
      status: workspaceAutomationDispatches.status,
      count: sql<number>`count(*)::int`,
    }).from(workspaceAutomationDispatches)
      .where(eq(workspaceAutomationDispatches.workspaceId, workspaceId))
      .groupBy(workspaceAutomationDispatches.status);
    const [workspaceControl] = await tx.select({
      enabled: workspaces.automationExecutionEnabled,
      updatedAt: workspaces.automationExecutionUpdatedAt,
      reason: workspaces.automationExecutionReason,
    }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
    const dispatches = await tx.select({
      id: workspaceAutomationDispatches.id,
      automationId: workspaceAutomationDispatches.automationId,
      automationName: workspaceAutomations.name,
      automationVersion: workspaceAutomationDispatches.automationVersion,
      signalId: workspaceAutomationDispatches.signalId,
      status: workspaceAutomationDispatches.status,
      attemptCount: workspaceAutomationDispatches.attemptCount,
      maxAttempts: workspaceAutomationDispatches.maxAttempts,
      availableAt: workspaceAutomationDispatches.availableAt,
      claimedAt: workspaceAutomationDispatches.claimedAt,
      lastErrorCode: workspaceAutomationDispatches.lastErrorCode,
      createdAt: workspaceAutomationDispatches.createdAt,
      dispatchedAt: workspaceAutomationDispatches.dispatchedAt,
      deadLetteredAt: workspaceAutomationDispatches.deadLetteredAt,
      held: sql<boolean>`(${workspaceAutomationDispatches.status} IN ('queued', 'claimed') AND ${workspaces.automationExecutionEnabled} = FALSE)`,
      replayCount: sql<number>`(SELECT count(*)::int FROM activity_events replay_event WHERE replay_event.workspace_id = ${workspaceAutomationDispatches.workspaceId} AND replay_event.entity_type = 'automation_dispatch' AND replay_event.entity_id = ${workspaceAutomationDispatches.id}::text AND replay_event.event_type = 'automation.dispatch.replayed')`,
      lastReplayedAt: sql<Date | null>`(SELECT replay_event.created_at FROM activity_events replay_event WHERE replay_event.workspace_id = ${workspaceAutomationDispatches.workspaceId} AND replay_event.entity_type = 'automation_dispatch' AND replay_event.entity_id = ${workspaceAutomationDispatches.id}::text AND replay_event.event_type = 'automation.dispatch.replayed' ORDER BY replay_event.created_at DESC, replay_event.id DESC LIMIT 1)`,
      lastReplayActorName: sql<string | null>`(SELECT COALESCE(replay_event.actor_name_snapshot, replay_event.actor_user_id) FROM activity_events replay_event WHERE replay_event.workspace_id = ${workspaceAutomationDispatches.workspaceId} AND replay_event.entity_type = 'automation_dispatch' AND replay_event.entity_id = ${workspaceAutomationDispatches.id}::text AND replay_event.event_type = 'automation.dispatch.replayed' ORDER BY replay_event.created_at DESC, replay_event.id DESC LIMIT 1)`,
    }).from(workspaceAutomationDispatches).innerJoin(
      workspaceAutomations, eq(workspaceAutomationDispatches.automationId, workspaceAutomations.id),
    ).innerJoin(workspaces, eq(workspaceAutomationDispatches.workspaceId, workspaces.id))
      .where(eq(workspaceAutomationDispatches.workspaceId, workspaceId))
      .orderBy(desc(workspaceAutomationDispatches.createdAt)).limit(100);

    const countsByStatus = Object.fromEntries(counts.map((item) => [item.status, Number(item.count)]));
    const executionEnabled = workspaceControl?.enabled === true;
    const held = executionEnabled ? 0 : (countsByStatus.queued ?? 0) + (countsByStatus.claimed ?? 0);

    return {
      counts: { ...countsByStatus, held },
      workspaceControl: {
        enabled: executionEnabled,
        updatedAt: workspaceControl?.updatedAt ?? null,
        reason: workspaceControl?.reason ?? null,
      },
      dispatches,
    };
  });
}
