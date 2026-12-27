import { desc, eq, sql } from "drizzle-orm";
import { getDb } from "../db";
import { AUTOMATION_DISPATCH_CLAIM_LEASE_MS, AUTOMATION_DISPATCH_HOOK_RECOVERY_WINDOW_MS } from "./automation-dispatch-claim";
import { workspaceAutomationDispatchAttempts, workspaceAutomationDispatches, workspaceAutomations, workspaces } from "../db/schema";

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
      handoffReconciliationEligible: sql<boolean>`(
        ${workspaceAutomationDispatches.status} = 'claimed'
        AND ${workspaceAutomationDispatches.claimedAt} <= now() - (${AUTOMATION_DISPATCH_CLAIM_LEASE_MS} * interval '1 millisecond')
        AND EXISTS (
          SELECT 1 FROM workspace_automation_dispatch_attempts handoff_attempt
          WHERE handoff_attempt.workspace_id = ${workspaceAutomationDispatches.workspaceId}
            AND handoff_attempt.dispatch_id = ${workspaceAutomationDispatches.id}
            AND handoff_attempt.claim_token = ${workspaceAutomationDispatches.claimToken}
            AND handoff_attempt.status = 'started'
            AND (handoff_attempt.agent_run_id IS NOT NULL AND handoff_attempt.workflow_run_id IS NULL)
        )
      )`,

      handoffRetryEligible: sql<boolean>`(
        ${workspaceAutomationDispatches.status} = 'claimed'
        AND ${workspaceAutomationDispatches.attemptCount} >= ${workspaceAutomationDispatches.maxAttempts}
        AND ${workspaceAutomationDispatches.claimedAt} <= now() - (${AUTOMATION_DISPATCH_CLAIM_LEASE_MS} * interval '1 millisecond')
        AND ${workspaces.automationExecutionEnabled} = TRUE
        AND EXISTS (
          SELECT 1
          FROM workspace_automation_dispatch_attempts retry_attempt
          INNER JOIN workspace_agent_runs retry_run
            ON retry_run.workspace_id = retry_attempt.workspace_id
           AND retry_run.id = retry_attempt.agent_run_id
          WHERE retry_attempt.workspace_id = ${workspaceAutomationDispatches.workspaceId}
            AND retry_attempt.dispatch_id = ${workspaceAutomationDispatches.id}
            AND retry_attempt.claim_token = ${workspaceAutomationDispatches.claimToken}
            AND retry_attempt.status = 'started'
            AND retry_attempt.agent_run_id IS NOT NULL
            AND retry_attempt.workflow_run_id IS NULL
            AND retry_run.workflow_run_id IS NULL
            AND retry_run.created_at > now() - (${AUTOMATION_DISPATCH_HOOK_RECOVERY_WINDOW_MS} * interval '1 millisecond')
        )
      )`,
      recoveryState: sql<string>`CASE
        WHEN ${workspaceAutomationDispatches.status} IN ('queued', 'claimed') AND ${workspaces.automationExecutionEnabled} = FALSE THEN 'held_by_workspace_pause'
        WHEN ${workspaceAutomationDispatches.status} = 'queued' AND ${workspaceAutomationDispatches.availableAt} > now() THEN 'scheduled_retry'
        WHEN ${workspaceAutomationDispatches.status} = 'queued' THEN 'ready_for_worker'
        WHEN ${workspaceAutomationDispatches.status} = 'claimed' AND (${workspaceAutomationDispatches.claimedAt} IS NULL OR ${workspaceAutomationDispatches.claimToken} IS NULL) THEN 'claim_metadata_inconsistent'
        WHEN ${workspaceAutomationDispatches.status} = 'claimed' AND ${workspaceAutomationDispatches.attemptCount} >= ${workspaceAutomationDispatches.maxAttempts} AND ${workspaceAutomationDispatches.claimedAt} <= now() - (${AUTOMATION_DISPATCH_CLAIM_LEASE_MS} * interval '1 millisecond') AND EXISTS (
          SELECT 1
          FROM workspace_automation_dispatch_attempts retry_attempt
          INNER JOIN workspace_agent_runs retry_run
            ON retry_run.workspace_id = retry_attempt.workspace_id AND retry_run.id = retry_attempt.agent_run_id
          WHERE retry_attempt.workspace_id = ${workspaceAutomationDispatches.workspaceId}
            AND retry_attempt.dispatch_id = ${workspaceAutomationDispatches.id}
            AND retry_attempt.claim_token = ${workspaceAutomationDispatches.claimToken}
            AND retry_attempt.status = 'started'
            AND retry_attempt.agent_run_id IS NOT NULL
            AND retry_attempt.workflow_run_id IS NULL
            AND retry_run.workflow_run_id IS NULL
            AND retry_run.created_at > now() - (${AUTOMATION_DISPATCH_HOOK_RECOVERY_WINDOW_MS} * interval '1 millisecond')
        ) THEN 'expired_lease_handoff_retry_available'
        WHEN ${workspaceAutomationDispatches.status} = 'claimed' AND ${workspaceAutomationDispatches.claimedAt} <= now() - (${AUTOMATION_DISPATCH_CLAIM_LEASE_MS} * interval '1 millisecond') AND EXISTS (
          SELECT 1 FROM workspace_automation_dispatch_attempts handoff_attempt
          WHERE handoff_attempt.workspace_id = ${workspaceAutomationDispatches.workspaceId}
            AND handoff_attempt.dispatch_id = ${workspaceAutomationDispatches.id}
            AND handoff_attempt.claim_token = ${workspaceAutomationDispatches.claimToken}
            AND handoff_attempt.status = 'started'
            AND (handoff_attempt.workflow_run_id IS NOT NULL OR handoff_attempt.agent_run_id IS NOT NULL)
        ) THEN 'expired_lease_handoff_reconciliation'
        WHEN ${workspaceAutomationDispatches.status} = 'claimed' AND ${workspaceAutomationDispatches.claimedAt} <= now() - (${AUTOMATION_DISPATCH_CLAIM_LEASE_MS} * interval '1 millisecond') AND ${workspaceAutomationDispatches.attemptCount} >= ${workspaceAutomationDispatches.maxAttempts} THEN 'expired_lease_retry_exhausted'
        WHEN ${workspaceAutomationDispatches.status} = 'claimed' AND ${workspaceAutomationDispatches.claimedAt} <= now() - (${AUTOMATION_DISPATCH_CLAIM_LEASE_MS} * interval '1 millisecond') THEN 'expired_lease_reclaimable'
        WHEN ${workspaceAutomationDispatches.status} = 'claimed' THEN 'worker_claim_active'
        WHEN ${workspaceAutomationDispatches.status} = 'dead_lettered' THEN 'operator_replay_required'
        WHEN ${workspaceAutomationDispatches.status} = 'dispatched' THEN 'completed'
        WHEN ${workspaceAutomationDispatches.status} = 'cancelled' THEN 'cancelled'
        ELSE 'unknown'
      END`,
      replayCount: sql<number>`(SELECT count(*)::int FROM activity_events replay_event WHERE replay_event.workspace_id = ${workspaceAutomationDispatches.workspaceId} AND replay_event.entity_type = 'automation_dispatch' AND replay_event.entity_id = ${workspaceAutomationDispatches.id}::text AND replay_event.event_type = 'automation.dispatch.replayed')`,
      lastReplayedAt: sql<Date | null>`(SELECT replay_event.created_at FROM activity_events replay_event WHERE replay_event.workspace_id = ${workspaceAutomationDispatches.workspaceId} AND replay_event.entity_type = 'automation_dispatch' AND replay_event.entity_id = ${workspaceAutomationDispatches.id}::text AND replay_event.event_type = 'automation.dispatch.replayed' ORDER BY replay_event.created_at DESC, replay_event.id DESC LIMIT 1)`,
      lastReplayActorName: sql<string | null>`(SELECT COALESCE(replay_event.actor_name_snapshot, replay_event.actor_user_id) FROM activity_events replay_event WHERE replay_event.workspace_id = ${workspaceAutomationDispatches.workspaceId} AND replay_event.entity_type = 'automation_dispatch' AND replay_event.entity_id = ${workspaceAutomationDispatches.id}::text AND replay_event.event_type = 'automation.dispatch.replayed' ORDER BY replay_event.created_at DESC, replay_event.id DESC LIMIT 1)`,
      handoffReconciliationCount: sql<number>`(SELECT count(*)::int FROM activity_events handoff_event WHERE handoff_event.workspace_id = ${workspaceAutomationDispatches.workspaceId} AND handoff_event.entity_type = 'automation_dispatch' AND handoff_event.entity_id = ${workspaceAutomationDispatches.id}::text AND handoff_event.event_type = 'automation.dispatch.handoff_reconciled')`,
      lastHandoffReconciledAt: sql<Date | null>`(SELECT handoff_event.created_at FROM activity_events handoff_event WHERE handoff_event.workspace_id = ${workspaceAutomationDispatches.workspaceId} AND handoff_event.entity_type = 'automation_dispatch' AND handoff_event.entity_id = ${workspaceAutomationDispatches.id}::text AND handoff_event.event_type = 'automation.dispatch.handoff_reconciled' ORDER BY handoff_event.created_at DESC, handoff_event.id DESC LIMIT 1)`,
      lastHandoffReconciledBy: sql<string | null>`(SELECT COALESCE(handoff_event.actor_name_snapshot, handoff_event.actor_user_id) FROM activity_events handoff_event WHERE handoff_event.workspace_id = ${workspaceAutomationDispatches.workspaceId} AND handoff_event.entity_type = 'automation_dispatch' AND handoff_event.entity_id = ${workspaceAutomationDispatches.id}::text AND handoff_event.event_type = 'automation.dispatch.handoff_reconciled' ORDER BY handoff_event.created_at DESC, handoff_event.id DESC LIMIT 1)`,
    }).from(workspaceAutomationDispatches).innerJoin(
      workspaceAutomations, eq(workspaceAutomationDispatches.automationId, workspaceAutomations.id),
    ).innerJoin(workspaces, eq(workspaceAutomationDispatches.workspaceId, workspaces.id))
      .where(eq(workspaceAutomationDispatches.workspaceId, workspaceId))
      .orderBy(desc(workspaceAutomationDispatches.createdAt)).limit(100);

    const [queueHealth] = await tx.select({
      dueQueued: sql<number>`count(*) FILTER (WHERE status = 'queued' AND available_at <= now())::int`,
      scheduledQueued: sql<number>`count(*) FILTER (WHERE status = 'queued' AND available_at > now())::int`,
      oldestQueuedAt: sql<Date | null>`min(created_at) FILTER (WHERE status = 'queued')`,
      oldestDueAt: sql<Date | null>`min(available_at) FILTER (WHERE status = 'queued' AND available_at <= now())`,
      oldestClaimedAt: sql<Date | null>`min(claimed_at) FILTER (WHERE status = 'claimed')`,
      oldestDeadLetteredAt: sql<Date | null>`min(dead_lettered_at) FILTER (WHERE status = 'dead_lettered')`,
      oldestDueAgeMs: sql<number | null>`(extract(epoch FROM now() - (min(available_at) FILTER (WHERE status = 'queued' AND available_at <= now()))) * 1000)::bigint`,
      oldestClaimAgeMs: sql<number | null>`(extract(epoch FROM now() - (min(claimed_at) FILTER (WHERE status = 'claimed'))) * 1000)::bigint`,
      oldestDeadLetterAgeMs: sql<number | null>`(extract(epoch FROM now() - (min(dead_lettered_at) FILTER (WHERE status = 'dead_lettered'))) * 1000)::bigint`,
    }).from(workspaceAutomationDispatches).where(eq(workspaceAutomationDispatches.workspaceId, workspaceId));

    const dispatchIds = dispatches.map((dispatch) => dispatch.id);
    const attempts = dispatchIds.length ? await tx.select({
      id: workspaceAutomationDispatchAttempts.id,
      dispatchId: workspaceAutomationDispatchAttempts.dispatchId,
      attemptNumber: workspaceAutomationDispatchAttempts.attemptNumber,
      budgetAttemptNumber: workspaceAutomationDispatchAttempts.budgetAttemptNumber,
      status: workspaceAutomationDispatchAttempts.status,
      startedAt: workspaceAutomationDispatchAttempts.startedAt,
      completedAt: workspaceAutomationDispatchAttempts.completedAt,
      durationMs: workspaceAutomationDispatchAttempts.durationMs,
      errorCode: workspaceAutomationDispatchAttempts.errorCode,
      legacyWorkflowLinkReviewEligible: sql<boolean>`(
        ${workspaceAutomationDispatchAttempts.workflowRunId} IS NULL
        AND ${workspaceAutomationDispatchAttempts.agentRunId} IS NOT NULL
        AND ${workspaceAutomationDispatchAttempts.status} IN ('succeeded', 'abandoned')
        AND (${workspaceAutomationDispatchAttempts.status} = 'succeeded'
          OR ${workspaceAutomationDispatchAttempts.errorCode} = 'dispatch_claim_lease_expired')
        AND EXISTS (
          SELECT 1 FROM workspace_agent_runs legacy_agent_run
          WHERE legacy_agent_run.workspace_id = ${workspaceAutomationDispatchAttempts.workspaceId}
            AND legacy_agent_run.id = ${workspaceAutomationDispatchAttempts.agentRunId}
            AND legacy_agent_run.workflow_run_id IS NOT NULL
            AND legacy_agent_run.workflow_run_linked_at IS NULL
        )
        AND EXISTS (
          SELECT 1 FROM workspace_automation_dispatches eligible_dispatch
          WHERE eligible_dispatch.workspace_id = ${workspaceAutomationDispatchAttempts.workspaceId}
            AND eligible_dispatch.id = ${workspaceAutomationDispatchAttempts.dispatchId}
            AND eligible_dispatch.status IN ('queued', 'claimed', 'dispatched')
        )
      )`,
      legacyAgentRunStatus: sql<string | null>`(
        SELECT legacy_agent_run.status FROM workspace_agent_runs legacy_agent_run
        WHERE legacy_agent_run.workspace_id = ${workspaceAutomationDispatchAttempts.workspaceId}
          AND legacy_agent_run.id = ${workspaceAutomationDispatchAttempts.agentRunId}
        LIMIT 1
      )`,
      legacyAgentRunCreatedAt: sql<Date | null>`(
        SELECT legacy_agent_run.created_at FROM workspace_agent_runs legacy_agent_run
        WHERE legacy_agent_run.workspace_id = ${workspaceAutomationDispatchAttempts.workspaceId}
          AND legacy_agent_run.id = ${workspaceAutomationDispatchAttempts.agentRunId}
        LIMIT 1
      )`,
      legacyAgentRunStartedAt: sql<Date | null>`(
        SELECT legacy_agent_run.started_at FROM workspace_agent_runs legacy_agent_run
        WHERE legacy_agent_run.workspace_id = ${workspaceAutomationDispatchAttempts.workspaceId}
          AND legacy_agent_run.id = ${workspaceAutomationDispatchAttempts.agentRunId}
        LIMIT 1
      )`,
      legacyAgentRunFinishedAt: sql<Date | null>`(
        SELECT legacy_agent_run.finished_at FROM workspace_agent_runs legacy_agent_run
        WHERE legacy_agent_run.workspace_id = ${workspaceAutomationDispatchAttempts.workspaceId}
          AND legacy_agent_run.id = ${workspaceAutomationDispatchAttempts.agentRunId}
        LIMIT 1
      )`,
      workflowRunId: sql<string | null>`COALESCE(
        ${workspaceAutomationDispatchAttempts.workflowRunId},
        (SELECT linked_run.workflow_run_id FROM workspace_agent_runs linked_run
         WHERE linked_run.workspace_id = ${workspaceAutomationDispatchAttempts.workspaceId}
           AND linked_run.id = ${workspaceAutomationDispatchAttempts.agentRunId}
         LIMIT 1)
      )`,
      agentRunId: workspaceAutomationDispatchAttempts.agentRunId,
      retryAvailableAt: workspaceAutomationDispatchAttempts.retryAvailableAt,
    }).from(workspaceAutomationDispatchAttempts).where(sql`${workspaceAutomationDispatchAttempts.id} IN (
      SELECT id FROM (
        SELECT candidate_attempt.id,
          row_number() OVER (PARTITION BY candidate_attempt.dispatch_id ORDER BY candidate_attempt.attempt_number DESC, candidate_attempt.id DESC) AS attempt_rank,
          (
            candidate_attempt.workflow_run_id IS NULL
            AND candidate_attempt.agent_run_id IS NOT NULL
            AND candidate_attempt.status IN ('succeeded', 'abandoned')
            AND (candidate_attempt.status = 'succeeded' OR candidate_attempt.error_code = 'dispatch_claim_lease_expired')
            AND EXISTS (
              SELECT 1 FROM workspace_agent_runs legacy_agent_run
              WHERE legacy_agent_run.workspace_id = candidate_attempt.workspace_id
                AND legacy_agent_run.id = candidate_attempt.agent_run_id
                AND legacy_agent_run.workflow_run_id IS NOT NULL
                AND legacy_agent_run.workflow_run_linked_at IS NULL
            )
            AND EXISTS (
              SELECT 1 FROM workspace_automation_dispatches eligible_dispatch
              WHERE eligible_dispatch.workspace_id = candidate_attempt.workspace_id
                AND eligible_dispatch.id = candidate_attempt.dispatch_id
                AND eligible_dispatch.status IN ('queued', 'claimed', 'dispatched')
            )
          ) AS legacy_candidate,
          row_number() OVER (
            PARTITION BY candidate_attempt.dispatch_id
            ORDER BY CASE WHEN (
              candidate_attempt.workflow_run_id IS NULL
              AND candidate_attempt.agent_run_id IS NOT NULL
              AND candidate_attempt.status IN ('succeeded', 'abandoned')
              AND (candidate_attempt.status = 'succeeded' OR candidate_attempt.error_code = 'dispatch_claim_lease_expired')
              AND EXISTS (
                SELECT 1 FROM workspace_agent_runs legacy_agent_run
                WHERE legacy_agent_run.workspace_id = candidate_attempt.workspace_id
                  AND legacy_agent_run.id = candidate_attempt.agent_run_id
                  AND legacy_agent_run.workflow_run_id IS NOT NULL
                  AND legacy_agent_run.workflow_run_linked_at IS NULL
              )
              AND EXISTS (
                SELECT 1 FROM workspace_automation_dispatches eligible_dispatch
                WHERE eligible_dispatch.workspace_id = candidate_attempt.workspace_id
                  AND eligible_dispatch.id = candidate_attempt.dispatch_id
                  AND eligible_dispatch.status IN ('queued', 'claimed', 'dispatched')
              )
            ) THEN 0 ELSE 1 END,
            candidate_attempt.attempt_number DESC, candidate_attempt.id DESC
          ) AS legacy_review_rank
        FROM workspace_automation_dispatch_attempts candidate_attempt
        WHERE candidate_attempt.workspace_id = ${workspaceId}
          AND candidate_attempt.dispatch_id IN (${sql.join(dispatchIds.map((id) => sql`${id}`), sql`, `)})
      ) ranked_attempts
      WHERE attempt_rank <= 5 OR (legacy_candidate AND legacy_review_rank <= 3)
    )`).orderBy(desc(workspaceAutomationDispatchAttempts.dispatchId), desc(workspaceAutomationDispatchAttempts.attemptNumber), desc(workspaceAutomationDispatchAttempts.id)) : [];
    const attemptsByDispatch = new Map<number, typeof attempts>();
    for (const attempt of attempts) {
      const existing = attemptsByDispatch.get(attempt.dispatchId) ?? [];
      existing.push(attempt);
      attemptsByDispatch.set(attempt.dispatchId, existing);
    }

    const countsByStatus = Object.fromEntries(counts.map((item) => [item.status, Number(item.count)]));
    const executionEnabled = workspaceControl?.enabled === true;
    const held = executionEnabled ? 0 : (countsByStatus.queued ?? 0) + (countsByStatus.claimed ?? 0);

    return {
      counts: { ...countsByStatus, held },
      queueHealth: {
        dueQueued: Number(queueHealth?.dueQueued ?? 0),
        scheduledQueued: Number(queueHealth?.scheduledQueued ?? 0),
        oldestQueuedAt: queueHealth?.oldestQueuedAt ?? null,
        oldestDueAt: queueHealth?.oldestDueAt ?? null,
        oldestClaimedAt: queueHealth?.oldestClaimedAt ?? null,
        oldestDeadLetteredAt: queueHealth?.oldestDeadLetteredAt ?? null,
        oldestDueAgeMs: queueHealth?.oldestDueAgeMs === null || queueHealth?.oldestDueAgeMs === undefined ? null : Number(queueHealth.oldestDueAgeMs),
        oldestClaimAgeMs: queueHealth?.oldestClaimAgeMs === null || queueHealth?.oldestClaimAgeMs === undefined ? null : Number(queueHealth.oldestClaimAgeMs),
        oldestDeadLetterAgeMs: queueHealth?.oldestDeadLetterAgeMs === null || queueHealth?.oldestDeadLetterAgeMs === undefined ? null : Number(queueHealth.oldestDeadLetterAgeMs),
      },
      workspaceControl: {
        enabled: executionEnabled,
        updatedAt: workspaceControl?.updatedAt ?? null,
        reason: workspaceControl?.reason ?? null,
      },
      dispatches: dispatches.map((dispatch) => ({
        ...dispatch,
        recentAttempts: (attemptsByDispatch.get(dispatch.id) ?? []).map((attempt) => ({
          id: attempt.id,
          number: attempt.attemptNumber,
          budgetNumber: attempt.budgetAttemptNumber,
          status: attempt.status,
          startedAt: attempt.startedAt,
          completedAt: attempt.completedAt,
          durationMs: attempt.durationMs,
          errorCode: attempt.errorCode,
          workflowRunId: attempt.workflowRunId,
          legacyWorkflowLinkReviewEligible: attempt.legacyWorkflowLinkReviewEligible,
          legacyAgentRunStatus: attempt.legacyAgentRunStatus,
          legacyAgentRunCreatedAt: attempt.legacyAgentRunCreatedAt,
          legacyAgentRunStartedAt: attempt.legacyAgentRunStartedAt,
          legacyAgentRunFinishedAt: attempt.legacyAgentRunFinishedAt,
          agentRunId: attempt.agentRunId,
          retryAvailableAt: attempt.retryAvailableAt,
        })),
      })),
    };
  });
}
