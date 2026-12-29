import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "@/lib/db/schema";
import { getDb } from "@/lib/db";
import { reconcileAutomationDispatchWorkflowLinks } from "./automation-dispatch-workflow-link-reconciliation";
import { getAutomationWorkerHealthSnapshot } from "./automation-worker-health-read-model";

vi.mock("server-only", () => ({}));

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;
let database: ReturnType<typeof getDb>;

type Fixture = {
  userId: string;
  workspaceId: number;
  dispatchId: number;
  agentRunId: number;
  workflowRunId: string;
};

async function createFixture(label: string, attemptStatus: "succeeded" | "abandoned" = "abandoned"): Promise<Fixture> {
  const userId = `dispatch_link_it_${randomUUID().replaceAll("-", "")}`;
  await pool.query('INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)', [
    userId, `Dispatch link ${label}`, `${userId}@example.test`,
  ]);
  const workspace = await pool.query(
    "INSERT INTO workspaces (name, slug, owner_user_id) VALUES ($1, $2, $3) RETURNING id",
    [`Dispatch link ${label}`, `dispatch-link-${randomUUID()}`, userId],
  );
  const workspaceId = Number(workspace.rows[0].id);
  await pool.query(
    "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
    [workspaceId, userId],
  );
  const automation = await pool.query(
    `INSERT INTO workspace_automations
      (workspace_id, created_by, name, status, trigger_type, trigger_config, autonomy, current_version)
     VALUES ($1, $2, $3, 'active', 'manual', '{}'::jsonb, 'observe', 1)
     RETURNING id`,
    [workspaceId, userId, `Dispatch link ${label}`],
  );
  const automationId = automation.rows[0].id as string;
  const signal = await pool.query(
    `INSERT INTO workspace_automation_signals
      (workspace_id, automation_id, trigger_id, trigger_type, event_type, source_id,
       occurred_at, deduplication_key, status)
     VALUES ($1, $2, 'manual', 'manual', 'automation.manual.triggered', 'test',
       now(), $3, 'matched')
     RETURNING id`,
    [workspaceId, automationId, `signal:${randomUUID()}`],
  );
  const conversation = await pool.query(
    `INSERT INTO workspace_agent_conversations (workspace_id, created_by, title)
     VALUES ($1, $2, $3) RETURNING id`,
    [workspaceId, userId, `Dispatch link ${label}`],
  );
  const workflowRunId = `wrun_dispatch_link_${randomUUID().replaceAll("-", "")}`;
  const run = await pool.query(
    `INSERT INTO workspace_agent_runs
      (workspace_id, conversation_id, requested_by, idempotency_key, status,
       workflow_run_id, workflow_run_linked_at, input_snapshot, started_at)
     VALUES ($1, $2, $3, $4, 'running', $5,
       now() - interval '7 minutes 30 seconds', '{}'::jsonb, now() - interval '10 minutes')
     RETURNING id`,
    [workspaceId, conversation.rows[0].id, userId, `agent:${randomUUID()}`, workflowRunId],
  );
  const agentRunId = Number(run.rows[0].id);
  const idempotencyKey = `dispatch:${randomUUID()}`;
  await pool.query(
    `INSERT INTO workspace_automation_runs
      (workspace_id, automation_id, agent_run_id, version, idempotency_key, snapshot, requested_by)
     VALUES ($1, $2, $3, 1, $4, '{}'::jsonb, $5)`,
    [workspaceId, automationId, agentRunId, idempotencyKey, userId],
  );
  const dispatch = await pool.query(
    `INSERT INTO workspace_automation_dispatches
      (workspace_id, signal_id, automation_id, automation_version, idempotency_key,
       definition_snapshot, status, dispatched_at)
     VALUES ($1, $2, $3, 1, $4, '{}'::jsonb, 'dispatched', now())
     RETURNING id`,
    [workspaceId, signal.rows[0].id, automationId, idempotencyKey],
  );
  const dispatchId = Number(dispatch.rows[0].id);
  await pool.query(
    `INSERT INTO workspace_automation_dispatch_attempts
      (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token,
       status, started_at, completed_at, duration_ms, error_code, agent_run_id)
     VALUES ($1, $2, 1, 1, $3, $4, now() - interval '8 minutes',
       now() - interval '7 minutes', 60000, $6, $5)`,
    [workspaceId, dispatchId, randomUUID(), attemptStatus, agentRunId,
      attemptStatus === "abandoned" ? "dispatch_claim_lease_expired" : null],
  );
  return { userId, workspaceId, dispatchId, agentRunId, workflowRunId };
}

async function destroyFixture(fixture: Fixture) {
  // Dispatch attempts retain a workspace-scoped FK to agent runs, so remove
  // dispatches (and their attempt ledger) before cascading workspace cleanup.
  await pool.query("DELETE FROM workspace_automation_dispatches WHERE workspace_id = $1", [fixture.workspaceId]);
  await pool.query("DELETE FROM workspaces WHERE id = $1", [fixture.workspaceId]);
  await pool.query('DELETE FROM "user" WHERE id = $1', [fixture.userId]);
}

integration("automation dispatch Workflow link reconciliation PostgreSQL integration", () => {
  const fixtures: Fixture[] = [];

  beforeAll(() => {
    pool = new Pool({ connectionString: databaseUrl, max: 8 });
    database = drizzle(pool, { schema });
  });

  afterEach(async () => {
    while (fixtures.length) {
      const fixture = fixtures.pop();
      if (fixture) await destroyFixture(fixture);
    }
  });

  afterAll(async () => {
    await pool.end();
  });

  it("recovers a missing Workflow link on the latest abandoned handoff and writes one audit event", async () => {
    const fixture = await createFixture("abandoned");
    fixtures.push(fixture);

    const result = await reconcileAutomationDispatchWorkflowLinks({ database, workspaceId: fixture.workspaceId });

    expect(result).toEqual({ inspected: 1, repaired: 1, skipped: 0 });
    const attempt = await pool.query(
      "SELECT workflow_run_id, status FROM workspace_automation_dispatch_attempts WHERE dispatch_id = $1",
      [fixture.dispatchId],
    );
    expect(attempt.rows).toEqual([{ workflow_run_id: fixture.workflowRunId, status: "abandoned" }]);
    const audit = await pool.query(
      `SELECT event_type, metadata FROM activity_events
       WHERE workspace_id = $1 AND entity_type = 'automation_dispatch' AND entity_id = $2`,
      [fixture.workspaceId, String(fixture.dispatchId)],
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].event_type).toBe("automation.dispatch.workflow_link_reconciled");
    expect(audit.rows[0].metadata).toMatchObject({
      attemptId: expect.any(Number), agentRunId: fixture.agentRunId, workflowRunId: fixture.workflowRunId,
    });
    expect(await reconcileAutomationDispatchWorkflowLinks({ database, workspaceId: fixture.workspaceId }))
      .toEqual({ inspected: 0, repaired: 0, skipped: 0 });
    await expect(pool.query(
      "UPDATE workspace_agent_runs SET workflow_run_id = $1 WHERE id = $2",
      [`wrun_replacement_${randomUUID().replaceAll("-", "")}`, fixture.agentRunId],
    )).rejects.toThrow("workflow_run_id_immutable");
    await expect(pool.query(
      "UPDATE workspace_agent_runs SET workflow_run_linked_at = now() + interval '1 minute' WHERE id = $1",
      [fixture.agentRunId],
    )).rejects.toThrow("workflow_run_linked_at_immutable");
  });

  it("repairs the handoff attempt and leaves ordinary retry history untouched", async () => {
    const fixture = await createFixture("latest-only", "succeeded");
    fixtures.push(fixture);
    await pool.query(
      `UPDATE workspace_automation_dispatch_attempts
       SET attempt_number = 2
       WHERE dispatch_id = $1`,
      [fixture.dispatchId],
    );
    await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token,
         status, started_at, completed_at, duration_ms, agent_run_id, retry_available_at)
       SELECT workspace_id, dispatch_id, 1, 1, $2, 'retrying',
         now() - interval '20 minutes', now() - interval '19 minutes', 60000, agent_run_id,
         now() - interval '18 minutes'
       FROM workspace_automation_dispatch_attempts WHERE dispatch_id = $1 AND attempt_number = 2`,
      [fixture.dispatchId, randomUUID()],
    );

    const result = await reconcileAutomationDispatchWorkflowLinks({ database, workspaceId: fixture.workspaceId });
    expect(result).toEqual({ inspected: 1, repaired: 1, skipped: 0 });
    const attempts = await pool.query(
      "SELECT attempt_number, workflow_run_id FROM workspace_automation_dispatch_attempts WHERE dispatch_id = $1 ORDER BY attempt_number",
      [fixture.dispatchId],
    );
    expect(attempts.rows).toEqual([
      { attempt_number: 1, workflow_run_id: null },
      { attempt_number: 2, workflow_run_id: fixture.workflowRunId },
    ]);
  });

  it("backfills the expired handoff attempt after a later claim recovers the same agent run", async () => {
    const fixture = await createFixture("expired-handoff");
    fixtures.push(fixture);
    const retryClaimToken = randomUUID();
    await pool.query(
      `UPDATE workspace_automation_dispatches
       SET status = 'claimed', claim_token = $2, claimed_at = now() - interval '1 minute'
       WHERE id = $1`,
      [fixture.dispatchId, retryClaimToken],
    );
    await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token,
         status, started_at, agent_run_id)
       SELECT workspace_id, dispatch_id, 2, 2, $2, 'started',
         now() - interval '1 minute', agent_run_id
       FROM workspace_automation_dispatch_attempts WHERE dispatch_id = $1`,
      [fixture.dispatchId, retryClaimToken],
    );

    const result = await reconcileAutomationDispatchWorkflowLinks({ database, workspaceId: fixture.workspaceId });
    expect(result).toEqual({ inspected: 1, repaired: 1, skipped: 0 });
    const attempts = await pool.query(
      "SELECT attempt_number, status, workflow_run_id FROM workspace_automation_dispatch_attempts WHERE dispatch_id = $1 ORDER BY attempt_number",
      [fixture.dispatchId],
    );
    expect(attempts.rows).toEqual([
      { attempt_number: 1, status: "abandoned", workflow_run_id: fixture.workflowRunId },
      { attempt_number: 2, status: "started", workflow_run_id: null },
    ]);
  });

  it("does not overwrite a conflicting Workflow ID", async () => {
    const fixture = await createFixture("conflict", "succeeded");
    fixtures.push(fixture);
    const conflictingWorkflowId = `wrun_conflict_${randomUUID().replaceAll("-", "")}`;
    await pool.query(
      "UPDATE workspace_automation_dispatch_attempts SET workflow_run_id = $1 WHERE dispatch_id = $2",
      [conflictingWorkflowId, fixture.dispatchId],
    );

    const result = await reconcileAutomationDispatchWorkflowLinks({ database, workspaceId: fixture.workspaceId });
    expect(result).toEqual({ inspected: 0, repaired: 0, skipped: 0 });
    const attempt = await pool.query(
      "SELECT workflow_run_id FROM workspace_automation_dispatch_attempts WHERE dispatch_id = $1",
      [fixture.dispatchId],
    );
    expect(attempt.rows[0].workflow_run_id).toBe(conflictingWorkflowId);
  });

  it("reports conflicting dispatch and agent Workflow IDs without rewriting either record", async () => {
    const fixture = await createFixture("health-conflict", "succeeded");
    fixtures.push(fixture);
    const conflictingWorkflowId = `wrun_health_conflict_${randomUUID().replaceAll("-", "")}`;
    await pool.query(
      "UPDATE workspace_automation_dispatch_attempts SET workflow_run_id = $1 WHERE dispatch_id = $2",
      [conflictingWorkflowId, fixture.dispatchId],
    );

    const snapshot = await getAutomationWorkerHealthSnapshot(fixture.workspaceId);
    expect(snapshot.queues.workflowReconciliation).toMatchObject({
      workflow_link_mismatches: 1,
      workflow_link_repairable: 0,
    });
    const attempt = await pool.query(
      "SELECT workflow_run_id FROM workspace_automation_dispatch_attempts WHERE dispatch_id = $1",
      [fixture.dispatchId],
    );
    expect(attempt.rows[0].workflow_run_id).toBe(conflictingWorkflowId);
  });

  it("converges concurrent reconciliation calls to one repair and one audit event", async () => {
    const fixture = await createFixture("concurrent");
    fixtures.push(fixture);

    const results = await Promise.all([
      reconcileAutomationDispatchWorkflowLinks({ database, workspaceId: fixture.workspaceId }),
      reconcileAutomationDispatchWorkflowLinks({ database, workspaceId: fixture.workspaceId }),
    ]);
    expect(results.reduce((sum, item) => sum + item.repaired, 0)).toBe(1);
    const audit = await pool.query(
      `SELECT count(*)::int AS count FROM activity_events
       WHERE workspace_id = $1 AND event_type = 'automation.dispatch.workflow_link_reconciled'`,
      [fixture.workspaceId],
    );
    expect(audit.rows[0].count).toBe(1);
  });
});
