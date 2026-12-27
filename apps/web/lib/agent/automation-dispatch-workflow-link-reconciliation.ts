import { getDb } from "../db";
import { sql } from "drizzle-orm";

const DEFAULT_RECONCILIATION_LIMIT = 50;

type Candidate = {
  attempt_id: number | string;
  dispatch_id: number | string;
  workspace_id: number | string;
  agent_run_id: number | string;
  workflow_run_id: string;
};

/**
 * Repair the latest dispatch attempt's missing Workflow link when the
 * workspace-scoped agent run already has the authoritative provider ID.
 *
 * Only the latest attempt is eligible. Older retry/abandonment records are
 * intentionally left untouched because they may predate the actual handoff.
 * Conflicting non-null IDs are never overwritten.
 */
export async function reconcileAutomationDispatchWorkflowLinks(
  options: {
    limit?: number;
    database?: ReturnType<typeof getDb>;
  } = {},
) {
  const limit = options.limit ?? DEFAULT_RECONCILIATION_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
    throw new Error("automation_dispatch_workflow_link_reconciliation_limit_invalid");
  }

  const database = options.database ?? getDb();
  const candidatesResult = await database.execute(sql`
    SELECT
      attempt.id AS attempt_id,
      dispatch.id AS dispatch_id,
      dispatch.workspace_id,
      agent_run.id AS agent_run_id,
      agent_run.workflow_run_id
    FROM workspace_automation_dispatch_attempts attempt
    JOIN workspace_automation_dispatches dispatch
      ON dispatch.workspace_id = attempt.workspace_id
     AND dispatch.id = attempt.dispatch_id
    JOIN workspace_automation_runs automation_run
      ON automation_run.workspace_id = dispatch.workspace_id
     AND automation_run.automation_id = dispatch.automation_id
     AND automation_run.idempotency_key = dispatch.idempotency_key
     AND automation_run.agent_run_id = attempt.agent_run_id
    JOIN workspace_agent_runs agent_run
      ON agent_run.workspace_id = automation_run.workspace_id
     AND agent_run.id = automation_run.agent_run_id
    WHERE dispatch.status IN ('queued', 'dispatched')
      AND attempt.agent_run_id IS NOT NULL
      AND attempt.workflow_run_id IS NULL
      AND attempt.status IN ('succeeded', 'abandoned')
      AND agent_run.workflow_run_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1
        FROM workspace_automation_dispatch_attempts newer
        WHERE newer.workspace_id = attempt.workspace_id
          AND newer.dispatch_id = attempt.dispatch_id
          AND newer.attempt_number > attempt.attempt_number
      )
    ORDER BY attempt.id ASC
    LIMIT ${limit}
  `) as unknown as { rows?: Candidate[] };

  const candidates = candidatesResult.rows ?? [];
  let repaired = 0;
  let skipped = 0;

  for (const candidate of candidates) {
    const changed = await database.transaction(async (tx) => {
      const currentResult = await tx.execute(sql`
        SELECT
          attempt.workflow_run_id AS attempt_workflow_run_id,
          attempt.agent_run_id,
          attempt.status AS attempt_status,
          dispatch.status AS dispatch_status,
          dispatch.automation_id,
          dispatch.idempotency_key,
          agent_run.workflow_run_id AS agent_workflow_run_id
        FROM workspace_automation_dispatch_attempts attempt
        JOIN workspace_automation_dispatches dispatch
          ON dispatch.workspace_id = attempt.workspace_id
         AND dispatch.id = attempt.dispatch_id
        JOIN workspace_automation_runs automation_run
          ON automation_run.workspace_id = dispatch.workspace_id
         AND automation_run.automation_id = dispatch.automation_id
         AND automation_run.idempotency_key = dispatch.idempotency_key
         AND automation_run.agent_run_id = attempt.agent_run_id
        JOIN workspace_agent_runs agent_run
          ON agent_run.workspace_id = automation_run.workspace_id
         AND agent_run.id = automation_run.agent_run_id
        WHERE attempt.id = ${candidate.attempt_id}
          AND attempt.workspace_id = ${candidate.workspace_id}
          AND dispatch.id = ${candidate.dispatch_id}
          AND agent_run.id = ${candidate.agent_run_id}
          AND NOT EXISTS (
            SELECT 1
            FROM workspace_automation_dispatch_attempts newer
            WHERE newer.workspace_id = attempt.workspace_id
              AND newer.dispatch_id = attempt.dispatch_id
              AND newer.attempt_number > attempt.attempt_number
          )
        FOR UPDATE OF attempt, dispatch, agent_run
      `) as unknown as { rows?: Array<{
        attempt_workflow_run_id: string | null;
        agent_run_id: number | string | null;
        attempt_status: string;
        dispatch_status: string;
        automation_id: string;
        idempotency_key: string;
        agent_workflow_run_id: string | null;
      }> };
      const current = currentResult.rows?.[0];
      if (!current
        || current.attempt_workflow_run_id !== null
        || current.agent_run_id === null
        || current.agent_workflow_run_id !== candidate.workflow_run_id
        || !current.agent_workflow_run_id
        || !["succeeded", "abandoned"].includes(current.attempt_status)
        || !["queued", "dispatched"].includes(current.dispatch_status)) {
        return false;
      }

      const updateResult = await tx.execute(sql`
        UPDATE workspace_automation_dispatch_attempts
        SET workflow_run_id = ${current.agent_workflow_run_id}
        WHERE id = ${candidate.attempt_id}
          AND workspace_id = ${candidate.workspace_id}
          AND workflow_run_id IS NULL
        RETURNING id
      `) as unknown as { rows?: Array<{ id: number | string }> };
      if (!updateResult.rows?.length) return false;

      await tx.execute(sql`
        INSERT INTO activity_events (
          workspace_id, actor_user_id, event_type, entity_type, entity_id, summary, metadata
        ) VALUES (
          ${candidate.workspace_id}, NULL, 'automation.dispatch.workflow_link_reconciled',
          'automation_dispatch', ${String(candidate.dispatch_id)},
          'Dispatch attempt Workflow link recovered from its agent run',
          ${JSON.stringify({
            source: "workflow_link_reconciliation",
            dispatchId: Number(candidate.dispatch_id),
            attemptId: Number(candidate.attempt_id),
            agentRunId: Number(candidate.agent_run_id),
            workflowRunId: candidate.workflow_run_id,
          })}::jsonb
        )
      `);
      return true;
    });

    if (changed) repaired += 1;
    else skipped += 1;
  }

  return {
    inspected: candidates.length,
    repaired,
    skipped,
  };
}
