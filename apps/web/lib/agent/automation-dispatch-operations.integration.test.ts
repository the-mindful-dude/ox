import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import * as schema from "../db/schema";
import { getDb } from "../db";
import { reconcileAutomationDispatchHandoff, replayAutomationDispatchBatch, retryAmbiguousAutomationDispatchHandoff, verifyAutomationDispatchWorkflow } from "./automation-dispatch-operations";
import { reconcileLegacyAutomationDispatchWorkflowLink } from "./automation-dispatch-legacy-link-reconciliation";
import { getAutomationDispatchQueueSnapshot } from "./automation-dispatch-read-model";
import { getAutomationDispatchLineage } from "./automation-dispatch-lineage";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;
let database: ReturnType<typeof getDb>;

type Fixture = {
  userId: string;
  workspaceId: number;
  automationId: string;
  signalId: string;
  agentRunId: number;
};

async function createFixture(label: string): Promise<Fixture> {
  const userId = `dispatch_replay_it_${randomUUID().replaceAll("-", "")}`;
  await pool.query('INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)', [
    userId, `Dispatch replay ${label}`, `${userId}@example.test`,
  ]);
  const workspace = await pool.query(
    "INSERT INTO workspaces (name, slug, owner_user_id) VALUES ($1, $2, $3) RETURNING id",
    [`Dispatch replay ${label}`, `dispatch-replay-${randomUUID()}`, userId],
  );
  const workspaceId = Number(workspace.rows[0].id);
  await pool.query(
    "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
    [workspaceId, userId],
  );

  const automationId = randomUUID();
  await pool.query(
    `INSERT INTO workspace_automations
      (id, workspace_id, created_by, name, status, trigger_type)
     VALUES ($1, $2, $3, $4, 'active', 'manual')`,
    [automationId, workspaceId, userId, `Dispatch replay ${label}`],
  );
  const signalId = randomUUID();
  await pool.query(
    `INSERT INTO workspace_automation_signals
      (id, workspace_id, automation_id, trigger_id, trigger_type, event_type,
       source_id, occurred_at, deduplication_key, status)
     VALUES ($1, $2, $3, 'integration:test', 'manual', 'manual.request',
       'dispatch-replay-test', now(), $4, 'matched')`,
    [signalId, workspaceId, automationId, `signal:${randomUUID()}`],
  );
  const conversation = await pool.query(
    `INSERT INTO workspace_agent_conversations (workspace_id, created_by, title)
     VALUES ($1, $2, $3) RETURNING id`,
    [workspaceId, userId, `Dispatch replay ${label}`],
  );
  const agentRun = await pool.query(
    `INSERT INTO workspace_agent_runs
      (workspace_id, conversation_id, requested_by, idempotency_key, status, input_snapshot)
     VALUES ($1, $2, $3, $4, 'queued', '{}'::jsonb)
     RETURNING id`,
    [workspaceId, conversation.rows[0].id, userId, `dispatch-replay:${randomUUID()}`],
  );
  const agentRunId = Number(agentRun.rows[0].id);
  return { userId, workspaceId, automationId, signalId, agentRunId };
}

async function insertDispatch(
  fixture: Fixture,
  status: "queued" | "dead_lettered" = "dead_lettered",
  attemptCount = 5,
) {
  const result = await pool.query(
    `INSERT INTO workspace_automation_dispatches
      (workspace_id, signal_id, automation_id, automation_version, idempotency_key,
       definition_snapshot, status, attempt_count, claimed_at, claim_token,
       dead_lettered_at, last_error_code)
     VALUES ($1, $2, $3, 1, $4, '{"steps":[]}'::jsonb, $5, $6,
       NULL, NULL, CASE WHEN $5 = 'dead_lettered' THEN now() ELSE NULL END,
       CASE WHEN $5 = 'dead_lettered' THEN 'worker_timeout' ELSE NULL END)
     RETURNING id`,
    [fixture.workspaceId, fixture.signalId, fixture.automationId, `dispatch:${randomUUID()}`, status, attemptCount],
  );
  return Number(result.rows[0].id);
}

async function destroyFixture(fixture: Fixture) {
  await pool.query("DELETE FROM workspace_automation_dispatch_attempts WHERE workspace_id = $1", [fixture.workspaceId]);
  await pool.query("DELETE FROM workspaces WHERE id = $1", [fixture.workspaceId]);
  await pool.query('DELETE FROM "user" WHERE id = $1', [fixture.userId]);
}

integration("automation dispatch batch replay PostgreSQL integration", () => {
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

  it("verifies the latest workspace-linked workflow against the provider without accepting client run IDs", async () => {
    const fixture = await createFixture("workflow-provider-verification");
    fixtures.push(fixture);
    const dispatchId = await insertDispatch(fixture, "queued", 2);
    await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token,
         status, agent_run_id, workflow_run_id, started_at, completed_at, duration_ms)
       VALUES
        ($1, $2, 1, 1, $3, 'succeeded', $5, 'wrun_older-attempt', now() - interval '4 minutes', now() - interval '3 minutes', 60000),
        ($1, $2, 2, 2, $4, 'succeeded', $5, NULL, now() - interval '3 minutes', now() - interval '2 minutes', 60000),
        ($1, $2, 3, 3, $6, 'abandoned', NULL, NULL, now() - interval '2 minutes', now() - interval '1 minute', 60000)`,
      [fixture.workspaceId, dispatchId, randomUUID(), randomUUID(), fixture.agentRunId, randomUUID()],
    );
    await pool.query(
      "UPDATE workspace_agent_runs SET workflow_run_id = 'wrun_latest-agent-run' WHERE workspace_id = $1 AND id = $2",
      [fixture.workspaceId, fixture.agentRunId],
    );

    const lookedUp: string[] = [];
    const result = await verifyAutomationDispatchWorkflow({
      workspaceId: fixture.workspaceId,
      dispatchId,
    }, database, async (runId) => {
      lookedUp.push(runId);
      return "completed";
    });

    expect(result).toMatchObject({
      dispatchId,
      workflowRunId: "wrun_latest-agent-run",
      agentRunId: fixture.agentRunId,
      status: "completed",
      checkedAt: expect.any(String),
    });
    expect(lookedUp).toEqual(["wrun_latest-agent-run"]);

    const otherWorkspace = await createFixture("workflow-provider-foreign");
    fixtures.push(otherWorkspace);
    const foreign = await verifyAutomationDispatchWorkflow({
      workspaceId: otherWorkspace.workspaceId,
      dispatchId,
    }, database, async () => {
      throw new Error("provider_lookup_must_not_run_for_foreign_dispatch");
    });
    expect(foreign).toEqual({ error: "not_found" });
  });

  it("refuses provider verification when no workflow ID has been persisted", async () => {
    const fixture = await createFixture("workflow-provider-no-run");
    fixtures.push(fixture);
    const dispatchId = await insertDispatch(fixture, "queued", 1);
    const claimToken = randomUUID();
    await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token,
         status, agent_run_id, started_at, completed_at, duration_ms)
       VALUES ($1, $2, 1, 1, $3, 'succeeded', $4, now() - interval '1 minute', now(), 60000)`,
      [fixture.workspaceId, dispatchId, claimToken, fixture.agentRunId],
    );

    const lookup = vi.fn(async () => "running");
    const result = await verifyAutomationDispatchWorkflow({
      workspaceId: fixture.workspaceId,
      dispatchId,
    }, database, lookup);
    expect(result).toEqual({ error: "workflow_run_missing" });
    expect(lookup).not.toHaveBeenCalled();
  });


  it("authorizes a budget-neutral idempotent retry for an exhausted ambiguous handoff and serializes duplicate operator requests", async () => {
    const fixture = await createFixture("ambiguous-handoff-retry");
    fixtures.push(fixture);
    const dispatchId = await insertDispatch(fixture, "queued", 8);
    const claimToken = randomUUID();
    await pool.query(
      `UPDATE workspace_automation_dispatches
       SET status = 'claimed', claimed_at = now() - interval '10 minutes', claim_token = $2, max_attempts = 8
       WHERE id = $1`,
      [dispatchId, claimToken],
    );
    await pool.query(
      `UPDATE workspace_agent_runs SET created_at = now() - interval '10 days'
       WHERE workspace_id = $1 AND id = $2`,
      [fixture.workspaceId, fixture.agentRunId],
    );
    await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token,
         status, agent_run_id, started_at)
       VALUES ($1, $2, 8, 8, $3, 'started', $4, now() - interval '10 minutes')`,
      [fixture.workspaceId, dispatchId, claimToken, fixture.agentRunId],
    );

    const beforeRetry = await getAutomationDispatchQueueSnapshot(fixture.workspaceId, database);
    expect(beforeRetry.dispatches.find((dispatch) => dispatch.id === dispatchId)).toMatchObject({
      handoffRetryEligible: true,
      recoveryState: "expired_lease_handoff_retry_available",
    });

    const input = { workspaceId: fixture.workspaceId, actorUserId: fixture.userId, dispatchId };
    const [first, duplicate] = await Promise.all([
      retryAmbiguousAutomationDispatchHandoff(input, database),
      retryAmbiguousAutomationDispatchHandoff(input, database),
    ]);
    const success = "error" in first ? duplicate : first;
    const rejected = "error" in first ? first : duplicate;
    expect("error" in success).toBe(false);
    if ("error" in success) throw new Error("expected one successful idempotent handoff retry");
    expect(success).toMatchObject({
      id: dispatchId,
      status: "queued",
      agentRunId: fixture.agentRunId,
      attemptNumber: 8,
      budgetAttemptNumber: 8,
    });
    expect(rejected).toEqual({ error: "not_reconcilable" });

    const dispatch = await pool.query(
      "SELECT status, attempt_count, claim_token FROM workspace_automation_dispatches WHERE id = $1",
      [dispatchId],
    );
    expect(dispatch.rows[0]).toMatchObject({ status: "queued", attempt_count: 7, claim_token: null });
    const afterRetry = await getAutomationDispatchQueueSnapshot(fixture.workspaceId, database);
    expect(afterRetry.dispatches.find((item) => item.id === dispatchId)).toMatchObject({
      handoffRetryEligible: false,
      recoveryState: "ready_for_worker",
    });
    const attempts = await pool.query(
      "SELECT status, error_code, agent_run_id FROM workspace_automation_dispatch_attempts WHERE workspace_id = $1 AND dispatch_id = $2",
      [fixture.workspaceId, dispatchId],
    );
    expect(attempts.rows).toHaveLength(1);
    expect(attempts.rows[0]).toMatchObject({
      status: "abandoned",
      error_code: "operator_authorized_idempotent_handoff_retry",
      agent_run_id: String(fixture.agentRunId),
    });
    const audit = await pool.query(
      `SELECT count(*)::int AS count, max(metadata->>'recoveryWindowExpiresAt') AS expires_at
       FROM activity_events
       WHERE workspace_id = $1 AND entity_type = 'automation_dispatch' AND entity_id = $2
         AND event_type = 'automation.dispatch.handoff_retry_authorized'`,
      [fixture.workspaceId, String(dispatchId)],
    );
    expect(audit.rows[0].count).toBe(1);
    expect(audit.rows[0].expires_at).toBe(success.recoveryWindowExpiresAt);

  });

  it("refuses ambiguous handoff retry after the provider hook-token safety window expires", async () => {
    const fixture = await createFixture("ambiguous-handoff-expired-window");
    fixtures.push(fixture);
    const dispatchId = await insertDispatch(fixture, "queued", 8);
    const claimToken = randomUUID();
    await pool.query(
      `UPDATE workspace_automation_dispatches
       SET status = 'claimed', claimed_at = now() - interval '10 minutes', claim_token = $2, max_attempts = 8
       WHERE id = $1`,
      [dispatchId, claimToken],
    );
    await pool.query(
      `UPDATE workspace_agent_runs SET created_at = now() - interval '28 days'
       WHERE workspace_id = $1 AND id = $2`,
      [fixture.workspaceId, fixture.agentRunId],
    );
    await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token,
         status, agent_run_id, started_at)
       VALUES ($1, $2, 8, 8, $3, 'started', $4, now() - interval '10 minutes')`,
      [fixture.workspaceId, dispatchId, claimToken, fixture.agentRunId],
    );

    const result = await retryAmbiguousAutomationDispatchHandoff({
      workspaceId: fixture.workspaceId, actorUserId: fixture.userId, dispatchId,
    }, database);
    expect(result).toEqual({ error: "hook_recovery_window_expired" });
    const dispatch = await pool.query(
      "SELECT status, attempt_count, claim_token FROM workspace_automation_dispatches WHERE id = $1",
      [dispatchId],
    );
    expect(dispatch.rows[0]).toMatchObject({ status: "claimed", attempt_count: 8, claim_token: claimToken });
  });

  it("does not authorize an ambiguous handoff retry while workspace execution is paused", async () => {
    const fixture = await createFixture("ambiguous-handoff-paused");
    fixtures.push(fixture);
    const dispatchId = await insertDispatch(fixture, "queued", 8);
    const claimToken = randomUUID();
    await pool.query(
      `UPDATE workspaces SET automation_execution_enabled = FALSE WHERE id = $1`,
      [fixture.workspaceId],
    );
    await pool.query(
      `UPDATE workspace_automation_dispatches
       SET status = 'claimed', claimed_at = now() - interval '10 minutes', claim_token = $2, max_attempts = 8
       WHERE id = $1`,
      [dispatchId, claimToken],
    );
    await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token,
         status, agent_run_id, started_at)
       VALUES ($1, $2, 8, 8, $3, 'started', $4, now() - interval '10 minutes')`,
      [fixture.workspaceId, dispatchId, claimToken, fixture.agentRunId],
    );

    const result = await retryAmbiguousAutomationDispatchHandoff({
      workspaceId: fixture.workspaceId, actorUserId: fixture.userId, dispatchId,
    }, database);
    expect(result).toEqual({ error: "workspace_paused" });
    const dispatch = await pool.query(
      "SELECT status, attempt_count, claim_token FROM workspace_automation_dispatches WHERE id = $1",
      [dispatchId],
    );
    expect(dispatch.rows[0]).toMatchObject({ status: "claimed", attempt_count: 8, claim_token: claimToken });
  });

  it("atomically reconciles an expired handoff and records operator confirmation", async () => {
    const fixture = await createFixture("handoff-reconcile");
    fixtures.push(fixture);
    const dispatchId = await insertDispatch(fixture, "queued", 2);
    const claimToken = randomUUID();
    await pool.query(
      `UPDATE workspace_automation_dispatches
       SET status = 'claimed', claimed_at = now() - interval '10 minutes',
           claim_token = $2, attempt_count = 2
       WHERE id = $1`,
      [dispatchId, claimToken],
    );
    await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token,
         status, agent_run_id, started_at)
       VALUES ($1, $2, 2, 2, $3, 'started', $4, now() - interval '8 minutes')`,
      [fixture.workspaceId, dispatchId, claimToken, fixture.agentRunId],
    );

    const linkedAttempt = await pool.query(
      `SELECT status, claim_token, agent_run_id::integer AS agent_run_id, workflow_run_id
       FROM workspace_automation_dispatch_attempts
       WHERE workspace_id = $1 AND dispatch_id = $2`,
      [fixture.workspaceId, dispatchId],
    );
    expect(linkedAttempt.rows).toEqual([{
      status: "started",
      claim_token: claimToken,
      agent_run_id: fixture.agentRunId,
      workflow_run_id: null,
    }]);

    const result = await reconcileAutomationDispatchHandoff({
      workspaceId: fixture.workspaceId,
      actorUserId: fixture.userId,
      dispatchId,
      workflowRunId: "workflow-operator-confirmed-001",
    }, database);

    expect(result).toEqual({
      id: dispatchId,
      status: "dispatched",
      agentRunId: fixture.agentRunId,
      workflowRunId: "workflow-operator-confirmed-001",
      attemptNumber: 2,
    });
    // Simulate a lost HTTP response: the exact same request must be safe to
    // retry and must not create another audit event.
    const repeated = await reconcileAutomationDispatchHandoff({
      workspaceId: fixture.workspaceId,
      actorUserId: fixture.userId,
      dispatchId,
      workflowRunId: "workflow-operator-confirmed-001",
    }, database);
    expect(repeated).toEqual(result);

    const conflictingRepeat = await reconcileAutomationDispatchHandoff({
      workspaceId: fixture.workspaceId,
      actorUserId: fixture.userId,
      dispatchId,
      workflowRunId: "workflow-different-after-commit",
    }, database);
    expect(conflictingRepeat).toEqual({ error: "already_reconciled_conflict" });

    const state = await pool.query(
      `SELECT dispatch.status, dispatch.claim_token, dispatch.dispatched_at IS NOT NULL AS dispatched,
              run.workflow_run_id, attempt.status AS attempt_status, attempt.workflow_run_id AS attempt_workflow_id,
              attempt.error_code, attempt.completed_at IS NOT NULL AS completed,
              attempt.duration_ms >= 0 AS duration_valid
       FROM workspace_automation_dispatches dispatch
       INNER JOIN workspace_agent_runs run ON run.workspace_id = dispatch.workspace_id AND run.id = $2
       INNER JOIN workspace_automation_dispatch_attempts attempt
         ON attempt.workspace_id = dispatch.workspace_id AND attempt.dispatch_id = dispatch.id
        AND attempt.claim_token = $3
       WHERE dispatch.id = $1`,
      [dispatchId, fixture.agentRunId, claimToken],
    );
    expect(state.rows[0]).toMatchObject({
      status: "dispatched",
      claim_token: null,
      dispatched: true,
      workflow_run_id: "workflow-operator-confirmed-001",
      attempt_status: "succeeded",
      attempt_workflow_id: "workflow-operator-confirmed-001",
      error_code: "operator_confirmed_existing_workflow_run",
      completed: true,
      duration_valid: true,
    });
    const events = await pool.query(
      `SELECT actor_user_id, event_type, metadata FROM activity_events
       WHERE workspace_id = $1 AND entity_type = 'automation_dispatch' AND entity_id = $2`,
      [fixture.workspaceId, String(dispatchId)],
    );
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0]).toMatchObject({
      actor_user_id: fixture.userId,
      event_type: "automation.dispatch.handoff_reconciled",
      metadata: {
        agentRunId: fixture.agentRunId,
        workflowRunId: "workflow-operator-confirmed-001",
        attemptNumber: 2,
        confirmation: "operator_verified_existing_workflow_run",
      },
    });
    const snapshot = await getAutomationDispatchQueueSnapshot(fixture.workspaceId, database);
    const reconciled = snapshot.dispatches.find((dispatch) => dispatch.id === dispatchId);
    expect(reconciled).toMatchObject({
      status: "dispatched",
      handoffReconciliationCount: 1,
      lastHandoffReconciledBy: `Dispatch replay handoff-reconcile`,
      lastHandoffReconciledAt: expect.any(String),
    });
  });

  it("settles an expired handoff when the worker already linked the matching workflow ID", async () => {
    const fixture = await createFixture("handoff-linked-before-settlement");
    fixtures.push(fixture);
    const dispatchId = await insertDispatch(fixture, "queued", 1);
    const claimToken = randomUUID();
    const workflowRunId = "workflow-linked-before-dispatch-settlement";
    await pool.query(
      `UPDATE workspace_automation_dispatches
       SET status = 'claimed', claimed_at = now() - interval '10 minutes',
           claim_token = $2, attempt_count = 1
       WHERE id = $1`,
      [dispatchId, claimToken],
    );
    await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token,
         status, agent_run_id, started_at)
       VALUES ($1, $2, 1, 1, $3, 'started', $4, now() - interval '8 minutes')`,
      [fixture.workspaceId, dispatchId, claimToken, fixture.agentRunId],
    );
    // Model the worker crash window: provider start and agent-run link committed,
    // but dispatch-attempt and dispatch settlement did not.
    await pool.query(
      "UPDATE workspace_agent_runs SET workflow_run_id = $3 WHERE workspace_id = $1 AND id = $2",
      [fixture.workspaceId, fixture.agentRunId, workflowRunId],
    );
    const result = await reconcileAutomationDispatchHandoff({
      workspaceId: fixture.workspaceId,
      actorUserId: fixture.userId,
      dispatchId,
      workflowRunId,
    }, database);
    expect(result).toEqual({
      id: dispatchId,
      status: "dispatched",
      agentRunId: fixture.agentRunId,
      workflowRunId,
      attemptNumber: 1,
    });
    const persisted = await pool.query(
      `SELECT dispatch.status, dispatch.claim_token,
              attempt.status AS attempt_status, attempt.workflow_run_id AS attempt_workflow_id,
              run.workflow_run_id AS agent_workflow_id
       FROM workspace_automation_dispatches dispatch
       INNER JOIN workspace_automation_dispatch_attempts attempt
         ON attempt.workspace_id = dispatch.workspace_id AND attempt.dispatch_id = dispatch.id
        AND attempt.claim_token = $2
       INNER JOIN workspace_agent_runs run
         ON run.workspace_id = dispatch.workspace_id AND run.id = $3
       WHERE dispatch.id = $1`,
      [dispatchId, claimToken, fixture.agentRunId],
    );
    expect(persisted.rows[0]).toEqual({
      status: "dispatched",
      claim_token: null,
      attempt_status: "succeeded",
      attempt_workflow_id: workflowRunId,
      agent_workflow_id: workflowRunId,
    });
  });

  it("fences concurrent handoff reconciliation so only one workflow ID can win", async () => {
    const fixture = await createFixture("handoff-reconcile-race");
    fixtures.push(fixture);
    // Keep global dispatch workers away from this manually assembled lease race.
    // Pausing avoids the worker/FK KEY SHARE lock cycle without holding row locks.
    await pool.query("UPDATE workspaces SET automation_execution_enabled = false WHERE id = $1", [fixture.workspaceId]);
    const dispatchId = await insertDispatch(fixture, "queued", 1);
    const claimToken = randomUUID();
    await pool.query(
      `UPDATE workspace_automation_dispatches
       SET status = 'claimed', claimed_at = now() - interval '10 minutes',
           claim_token = $2, attempt_count = 1
       WHERE id = $1`,
      [dispatchId, claimToken],
    );
    await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token,
         status, agent_run_id, started_at)
       VALUES ($1, $2, 1, 1, $3, 'started', $4, now() - interval '8 minutes')`,
      [fixture.workspaceId, dispatchId, claimToken, fixture.agentRunId],
    );

    const results = await Promise.all([
      reconcileAutomationDispatchHandoff({
        workspaceId: fixture.workspaceId, actorUserId: fixture.userId,
        dispatchId, workflowRunId: "workflow-race-winner-a",
      }, database),
      reconcileAutomationDispatchHandoff({
        workspaceId: fixture.workspaceId, actorUserId: fixture.userId,
        dispatchId, workflowRunId: "workflow-race-winner-b",
      }, database),
    ]);
    expect(results.filter((result) => !("error" in result))).toHaveLength(1);
    expect(results.filter((result) => "error" in result)).toEqual([{ error: "already_reconciled_conflict" }]);
    const persisted = await pool.query(
      `SELECT run.workflow_run_id, dispatch.status, count(event.id)::int AS audit_count
       FROM workspace_agent_runs run
       INNER JOIN workspace_automation_dispatches dispatch ON dispatch.workspace_id = run.workspace_id AND dispatch.id = $2
       LEFT JOIN activity_events event ON event.workspace_id = dispatch.workspace_id
        AND event.entity_type = 'automation_dispatch' AND event.entity_id = dispatch.id::text
        AND event.event_type = 'automation.dispatch.handoff_reconciled'
       WHERE run.workspace_id = $1 AND run.id = $3
       GROUP BY run.workflow_run_id, dispatch.status`,
      [fixture.workspaceId, dispatchId, fixture.agentRunId],
    );
    expect(persisted.rows).toHaveLength(1);
    expect(["workflow-race-winner-a", "workflow-race-winner-b"]).toContain(persisted.rows[0].workflow_run_id);
    expect(persisted.rows[0]).toMatchObject({ status: "dispatched", audit_count: 1 });
  });

  it("returns the same committed result to concurrent exact handoff retries", async () => {
    const fixture = await createFixture("handoff-idempotent-race");
    fixtures.push(fixture);
    // Keep global dispatch workers away from the manually assembled expired-lease fixture.
    await pool.query("UPDATE workspaces SET automation_execution_enabled = false WHERE id = $1", [fixture.workspaceId]);
    const dispatchId = await insertDispatch(fixture, "queued", 1);
    const claimToken = randomUUID();
    await pool.query(
      `UPDATE workspace_automation_dispatches
       SET status = 'claimed', claimed_at = now() - interval '30 minutes',
           claim_token = $2, attempt_count = 1
       WHERE id = $1`,
      [dispatchId, claimToken],
    );
    await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token,
         status, agent_run_id, started_at)
       VALUES ($1, $2, 1, 1, $3, 'started', $4, now() - interval '8 minutes')`,
      [fixture.workspaceId, dispatchId, claimToken, fixture.agentRunId],
    );

    const input = {
      workspaceId: fixture.workspaceId,
      actorUserId: fixture.userId,
      dispatchId,
      workflowRunId: "workflow-same-idempotency-key",
    };
    const results = await Promise.all([
      reconcileAutomationDispatchHandoff(input, database),
      reconcileAutomationDispatchHandoff(input, database),
    ]);
    expect(results[0]).toEqual(results[1]);
    expect(results[0]).toMatchObject({
      id: dispatchId,
      status: "dispatched",
      agentRunId: fixture.agentRunId,
      workflowRunId: input.workflowRunId,
      attemptNumber: 1,
    });
    const audit = await pool.query(
      `SELECT count(*)::int AS count FROM activity_events
       WHERE workspace_id = $1 AND entity_type = 'automation_dispatch'
         AND entity_id = $2 AND event_type = 'automation.dispatch.handoff_reconciled'`,
      [fixture.workspaceId, String(dispatchId)],
    );
    expect(audit.rows[0].count).toBe(1);
  });

  it("rejects workflow IDs already owned elsewhere but reconciles verified terminal runs", async () => {
    const fixture = await createFixture("handoff-conflict");
    fixtures.push(fixture);
    // Keep global dispatch workers away from this manually assembled FK/lease fixture.
    await pool.query("UPDATE workspaces SET automation_execution_enabled = false WHERE id = $1", [fixture.workspaceId]);
    const dispatchId = await insertDispatch(fixture, "queued", 1);
    const claimToken = randomUUID();
    await pool.query(
      `UPDATE workspace_automation_dispatches
       SET status = 'claimed', claimed_at = now() - interval '10 minutes',
           claim_token = $2, attempt_count = 1
       WHERE id = $1`,
      [dispatchId, claimToken],
    );
    await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token,
         status, agent_run_id)
       VALUES ($1, $2, 1, 1, $3, 'started', $4)`,
      [fixture.workspaceId, dispatchId, claimToken, fixture.agentRunId],
    );
    await pool.query(
      `INSERT INTO workspace_agent_runs
        (workspace_id, conversation_id, requested_by, idempotency_key, status, input_snapshot, workflow_run_id)
       SELECT workspace_id, id, $2, $3, 'queued', '{}'::jsonb, 'workflow-already-owned'
       FROM workspace_agent_conversations WHERE workspace_id = $1 LIMIT 1`,
      [fixture.workspaceId, fixture.userId, `handoff-conflict:${randomUUID()}`],
    );

    const conflict = await reconcileAutomationDispatchHandoff({
      workspaceId: fixture.workspaceId,
      actorUserId: fixture.userId,
      dispatchId,
      workflowRunId: "workflow-already-owned",
    }, database);
    expect(conflict).toEqual({ error: "workflow_run_id_conflict" });

    await pool.query(
      "UPDATE workspace_agent_runs SET status = 'failed' WHERE workspace_id = $1 AND id = $2",
      [fixture.workspaceId, fixture.agentRunId],
    );
    const terminal = await reconcileAutomationDispatchHandoff({
      workspaceId: fixture.workspaceId,
      actorUserId: fixture.userId,
      dispatchId,
      workflowRunId: "workflow-terminal-agent-run",
    }, database);
    expect(terminal).toMatchObject({
      id: dispatchId,
      status: "dispatched",
      agentRunId: fixture.agentRunId,
      workflowRunId: "workflow-terminal-agent-run",
      attemptNumber: 1,
    });

    const state = await pool.query(
      `SELECT dispatch.status, attempt.status AS attempt_status, run.workflow_run_id
       FROM workspace_automation_dispatches dispatch
       INNER JOIN workspace_automation_dispatch_attempts attempt
         ON attempt.workspace_id = dispatch.workspace_id AND attempt.dispatch_id = dispatch.id
        AND attempt.claim_token = $2
       INNER JOIN workspace_agent_runs run ON run.workspace_id = dispatch.workspace_id AND run.id = $3
       WHERE dispatch.id = $1`,
      [dispatchId, claimToken, fixture.agentRunId],
    );
    expect(state.rows[0]).toEqual({
      status: "dispatched",
      attempt_status: "succeeded",
      workflow_run_id: "workflow-terminal-agent-run",
    });
  });

  it("refuses reconciliation while the claim lease is still active", async () => {
    const fixture = await createFixture("handoff-active-lease");
    fixtures.push(fixture);
    const dispatchId = await insertDispatch(fixture, "queued", 1);
    const claimToken = randomUUID();
    await pool.query(
      `UPDATE workspace_automation_dispatches
       SET status = 'claimed', claimed_at = now() - interval '1 minute',
           claim_token = $2, attempt_count = 1
       WHERE id = $1`,
      [dispatchId, claimToken],
    );
    await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token,
         status, agent_run_id)
       VALUES ($1, $2, 1, 1, $3, 'started', $4)`,
      [fixture.workspaceId, dispatchId, claimToken, fixture.agentRunId],
    );

    const result = await reconcileAutomationDispatchHandoff({
      workspaceId: fixture.workspaceId,
      actorUserId: fixture.userId,
      dispatchId,
      workflowRunId: "workflow-too-early",
    }, database);
    expect(result).toEqual({ error: "claim_lease_active" });
  });

  it("replays the complete batch and records one attributable audit event per dispatch", async () => {
    const fixture = await createFixture("atomic-success");
    fixtures.push(fixture);
    const firstId = await insertDispatch(fixture, "dead_lettered", 4);
    const secondId = await insertDispatch(fixture, "dead_lettered", 8);

    const result = await replayAutomationDispatchBatch({
      workspaceId: fixture.workspaceId,
      actorUserId: fixture.userId,
      ids: [secondId, firstId],
    }, database);

    expect(result).toEqual({
      ids: [firstId, secondId],
      count: 2,
      status: "queued",
    });
    const dispatches = await pool.query(
      `SELECT id, status, attempt_count, last_error_code, dead_lettered_at,
              claimed_at, claim_token
       FROM workspace_automation_dispatches
       WHERE id = ANY($1::bigint[]) ORDER BY id`,
      [[firstId, secondId]],
    );
    expect(dispatches.rows).toHaveLength(2);
    expect(dispatches.rows.every((row) => row.status === "queued" && row.attempt_count === 0)).toBe(true);
    expect(dispatches.rows.every((row) => row.last_error_code === null && row.dead_lettered_at === null)).toBe(true);
    expect(dispatches.rows.every((row) => row.claimed_at === null && row.claim_token === null)).toBe(true);

    const events = await pool.query(
      `SELECT entity_id, actor_user_id, event_type, metadata
       FROM activity_events
       WHERE workspace_id = $1 AND event_type = 'automation.dispatch.replayed'
       ORDER BY entity_id::bigint`,
      [fixture.workspaceId],
    );
    expect(events.rows).toHaveLength(2);
    expect(events.rows.map((event) => event.entity_id)).toEqual([String(firstId), String(secondId)]);
    expect(events.rows.every((event) => event.actor_user_id === fixture.userId)).toBe(true);
    expect(events.rows[0].metadata).toMatchObject({
      previousStatus: "dead_lettered",
      previousAttemptCount: 4,
      replayBatchSize: 2,
    });
    expect(events.rows[1].metadata).toMatchObject({
      previousStatus: "dead_lettered",
      previousAttemptCount: 8,
      replayBatchSize: 2,
    });

    await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token,
         status, started_at, completed_at, duration_ms, error_code, retry_available_at)
       VALUES
        ($1, $2, 1, 1, $3, 'retrying', now() - interval '2 minutes', now() - interval '1 minute', 60000, 'provider_timeout', now() + interval '30 seconds'),
        ($1, $2, 2, 2, $4, 'started', now(), NULL, NULL, NULL, NULL)`,
      [fixture.workspaceId, firstId, randomUUID(), randomUUID()],
    );
    const queue = await getAutomationDispatchQueueSnapshot(fixture.workspaceId, database);
    const replayedRows = queue.dispatches.filter((dispatch) => [firstId, secondId].includes(dispatch.id));
    expect(replayedRows).toHaveLength(2);
    expect(replayedRows.map((dispatch) => dispatch.replayCount)).toEqual([1, 1]);
    expect(replayedRows.every((dispatch) => dispatch.lastReplayedAt !== null)).toBe(true);
    expect(replayedRows.every((dispatch) => dispatch.lastReplayActorName === "Dispatch replay atomic-success")).toBe(true);
    expect(replayedRows.find((dispatch) => dispatch.id === firstId)?.recentAttempts.map((attempt) => attempt.number)).toEqual([2, 1]);
    expect(replayedRows.find((dispatch) => dispatch.id === firstId)?.recentAttempts[0]).toMatchObject({
      status: "started",
      budgetNumber: 2,
      errorCode: null,
    });
    expect(replayedRows.find((dispatch) => dispatch.id === firstId)?.recentAttempts[1]).toMatchObject({
      status: "retrying",
      budgetNumber: 1,
      errorCode: "provider_timeout",
    });
    expect(queue.queueHealth.dueQueued).toBeGreaterThanOrEqual(2);
    expect(queue.queueHealth.scheduledQueued).toBe(0);
    expect(queue.queueHealth.oldestQueuedAt).not.toBeNull();
    expect(queue.queueHealth.oldestDeadLetteredAt).toBeNull();
  });

  it("classifies due, scheduled, claimed and dead-lettered backlog from one queue snapshot", async () => {
    const fixture = await createFixture("queue-health");
    fixtures.push(fixture);
    // Pause this workspace before creating dispatch rows. The global worker
    // intentionally skips paused workspaces, so the snapshot remains stable
    // without holding dispatch-row locks that can deadlock with FK KEY SHARE.
    await pool.query(
      "UPDATE workspaces SET automation_execution_enabled = FALSE WHERE id = $1",
      [fixture.workspaceId],
    );
    const dueId = await insertDispatch(fixture, "queued", 0);
    const scheduledId = await insertDispatch(fixture, "queued", 0);
    const claimedId = await insertDispatch(fixture, "queued", 0);
    const expiredRetryableId = await insertDispatch(fixture, "queued", 2);
    const expiredExhaustedId = await insertDispatch(fixture, "queued", 8);
    const inconsistentClaimId = await insertDispatch(fixture, "queued", 1);
    const deadLetteredId = await insertDispatch(fixture, "dead_lettered", 3);
    await pool.query(
      "UPDATE workspace_automation_dispatches SET created_at = now() - interval '10 minutes', available_at = now() - interval '5 minutes' WHERE id = $1",
      [dueId],
    );
    await pool.query(
      "UPDATE workspace_automation_dispatches SET created_at = now() - interval '3 minutes', available_at = now() + interval '15 minutes' WHERE id = $1",
      [scheduledId],
    );
    await pool.query(
      "UPDATE workspace_automation_dispatches SET status = 'claimed', claimed_at = now() - interval '2 minutes', claim_token = $2 WHERE id = $1",
      [claimedId, randomUUID()],
    );
    const handoffClaimToken = randomUUID();
    await pool.query(
      `UPDATE workspace_automation_dispatches
       SET status = 'claimed', claimed_at = now() - interval '10 minutes', claim_token = $2
       WHERE id = $1`,
      [expiredRetryableId, handoffClaimToken],
    );
    await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token,
         status, started_at, workflow_run_id)
       SELECT workspace_id, id, 1, 1, $2, 'started', now() - interval '10 minutes', 'workflow-handoff-pending'
       FROM workspace_automation_dispatches WHERE id = $1`,
      [expiredRetryableId, handoffClaimToken],
    );
    const exhaustedHandoffToken = randomUUID();
    await pool.query(
      `UPDATE workspace_automation_dispatches
       SET status = 'claimed', claimed_at = now() - interval '10 minutes', claim_token = $2
       WHERE id = $1`,
      [expiredExhaustedId, exhaustedHandoffToken],
    );
    await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token,
         status, started_at, agent_run_id)
       VALUES ($1, $2, 8, 8, $3, 'started', now() - interval '10 minutes', $4)`,
      [fixture.workspaceId, expiredExhaustedId, exhaustedHandoffToken, fixture.agentRunId],
    );
    await pool.query(
      `UPDATE workspace_automation_dispatches
       SET status = 'claimed', claimed_at = NULL, claim_token = NULL
       WHERE id = $1`,
      [inconsistentClaimId],
    );

    // The fixture was paused before any dispatch rows were inserted. This
    // keeps the global worker away without taking row locks that conflict with
    // foreign-key KEY SHARE locks from concurrently running integration tests.
    const snapshot = await getAutomationDispatchQueueSnapshot(fixture.workspaceId, database);
    expect(snapshot.queueHealth.dueQueued).toBe(1);
    expect(snapshot.queueHealth.scheduledQueued).toBe(1);
    expect(snapshot.queueHealth.oldestDueAt).not.toBeNull();
    expect(snapshot.queueHealth.oldestQueuedAt).not.toBeNull();
    expect(snapshot.queueHealth.oldestClaimedAt).not.toBeNull();
    expect(snapshot.queueHealth.oldestDeadLetteredAt).not.toBeNull();
    expect(Number(snapshot.queueHealth.oldestDueAgeMs)).toBeGreaterThan(0);
    expect(Number(snapshot.queueHealth.oldestClaimAgeMs)).toBeGreaterThan(0);
    expect(Number(snapshot.queueHealth.oldestDeadLetterAgeMs)).toBeGreaterThan(0);
    expect(snapshot.counts.claimed).toBe(4);
    expect(snapshot.counts.dead_lettered).toBe(1);
    const recoveryById = new Map(snapshot.dispatches.map((dispatch) => [dispatch.id, dispatch.recoveryState]));
    expect(recoveryById.get(dueId)).toBe("held_by_workspace_pause");
    expect(recoveryById.get(scheduledId)).toBe("held_by_workspace_pause");
    expect(recoveryById.get(claimedId)).toBe("held_by_workspace_pause");
    expect(recoveryById.get(expiredRetryableId)).toBe("held_by_workspace_pause");
    expect(recoveryById.get(expiredExhaustedId)).toBe("held_by_workspace_pause");
    expect(recoveryById.get(inconsistentClaimId)).toBe("held_by_workspace_pause");
    expect(recoveryById.get(deadLetteredId)).toBe("operator_replay_required");
    expect(snapshot.dispatches.map((dispatch) => dispatch.id)).toEqual(
      expect.arrayContaining([dueId, scheduledId, claimedId, expiredRetryableId, expiredExhaustedId, inconsistentClaimId, deadLetteredId]),
    );
  });

  it("classifies paused queued and claimed work as held rather than recoverable", async () => {
    const fixture = await createFixture("paused-recovery-state");
    fixtures.push(fixture);
    const queuedId = await insertDispatch(fixture, "queued", 0);
    const claimedId = await insertDispatch(fixture, "queued", 1);
    const pausedHandoffToken = randomUUID();
    await pool.query(
      `UPDATE workspace_automation_dispatches
       SET status = 'claimed', claimed_at = now() - interval '10 minutes', claim_token = $2
       WHERE workspace_id = $1 AND id = $3`,
      [fixture.workspaceId, pausedHandoffToken, claimedId],
    );
    await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token,
         status, agent_run_id)
       VALUES ($1, $2, 1, 1, $3, 'started', $4)`,
      [fixture.workspaceId, claimedId, pausedHandoffToken, fixture.agentRunId],
    );
    await pool.query(
      "UPDATE workspaces SET automation_execution_enabled = false WHERE id = $1",
      [fixture.workspaceId],
    );

    const snapshot = await getAutomationDispatchQueueSnapshot(fixture.workspaceId, database);
    const recoveryById = new Map(snapshot.dispatches.map((dispatch) => [dispatch.id, dispatch.recoveryState]));
    expect(recoveryById.get(queuedId)).toBe("held_by_workspace_pause");
    expect(recoveryById.get(claimedId)).toBe("held_by_workspace_pause");
    expect(snapshot.dispatches.find((dispatch) => dispatch.id === claimedId)?.handoffReconciliationEligible).toBe(true);
    expect(snapshot.dispatches.filter((dispatch) => [queuedId, claimedId].includes(dispatch.id)).every((dispatch) => dispatch.held)).toBe(true);
  });

  it("rejects a mixed-state batch without changing any dispatch or writing audit events", async () => {
    const fixture = await createFixture("mixed-state");
    fixtures.push(fixture);
    const deadLetteredId = await insertDispatch(fixture, "dead_lettered", 6);
    const queuedId = await insertDispatch(fixture, "queued", 2);

    const result = await replayAutomationDispatchBatch({
      workspaceId: fixture.workspaceId,
      actorUserId: fixture.userId,
      ids: [deadLetteredId, queuedId],
    }, database);

    expect(result).toEqual({ error: "not_replayable" });
    const states = await pool.query(
      "SELECT id, status, attempt_count FROM workspace_automation_dispatches WHERE id = ANY($1::bigint[]) ORDER BY id",
      [[deadLetteredId, queuedId]],
    );
    expect(states.rows.map((row) => [Number(row.id), row.status, row.attempt_count])).toEqual([
      [deadLetteredId, "dead_lettered", 6],
      [queuedId, "queued", 2],
    ]);
    const events = await pool.query(
      "SELECT count(*)::int AS count FROM activity_events WHERE workspace_id = $1 AND event_type = 'automation.dispatch.replayed'",
      [fixture.workspaceId],
    );
    expect(events.rows[0].count).toBe(0);
  });

  it("does not reveal or mutate a dispatch owned by another workspace", async () => {
    const localFixture = await createFixture("tenant-local");
    const foreignFixture = await createFixture("tenant-foreign");
    fixtures.push(localFixture, foreignFixture);
    const foreignDispatchId = await insertDispatch(foreignFixture, "dead_lettered", 7);

    const result = await replayAutomationDispatchBatch({
      workspaceId: localFixture.workspaceId,
      actorUserId: localFixture.userId,
      ids: [foreignDispatchId],
    }, database);

    expect(result).toEqual({ error: "not_found" });
    const foreignState = await pool.query(
      "SELECT status, attempt_count FROM workspace_automation_dispatches WHERE id = $1",
      [foreignDispatchId],
    );
    expect(foreignState.rows[0]).toMatchObject({ status: "dead_lettered", attempt_count: 7 });
    const localEvents = await pool.query(
      "SELECT count(*)::int AS count FROM activity_events WHERE workspace_id = $1",
      [localFixture.workspaceId],
    );
    expect(localEvents.rows[0].count).toBe(0);
  });

  it("serializes concurrent replay attempts so only one transaction commits", async () => {
    const fixture = await createFixture("concurrent");
    fixtures.push(fixture);
    const firstId = await insertDispatch(fixture, "dead_lettered", 3);
    const secondId = await insertDispatch(fixture, "dead_lettered", 4);
    const input = {
      workspaceId: fixture.workspaceId,
      actorUserId: fixture.userId,
      ids: [firstId, secondId],
    };

    const results = await Promise.all([
      replayAutomationDispatchBatch(input, database),
      replayAutomationDispatchBatch(input, database),
    ]);

    expect(results.filter((result) => !("error" in result))).toHaveLength(1);
    expect(results.filter((result) => "error" in result)).toEqual([{ error: "not_replayable" }]);
    const events = await pool.query(
      "SELECT count(*)::int AS count FROM activity_events WHERE workspace_id = $1 AND event_type = 'automation.dispatch.replayed'",
      [fixture.workspaceId],
    );
    expect(events.rows[0].count).toBe(2);
  });

  it("repairs a legacy attempt link only after provider verification and preserves timestamp uncertainty", async () => {
    const fixture = await createFixture("legacy-link-review");
    fixtures.push(fixture);
    const dispatchId = await insertDispatch(fixture, "queued", 2);
    await pool.query("UPDATE workspace_automation_dispatches SET status = 'dispatched', dispatched_at = now() WHERE id = $1", [dispatchId]);
    await pool.query("UPDATE workspace_agent_runs SET workflow_run_id = 'legacy-provider-run' WHERE workspace_id = $1 AND id = $2", [fixture.workspaceId, fixture.agentRunId]);
    // Simulate a row that predates migration 0096; the production migration intentionally
    // does not backfill a first-link timestamp for existing Workflow IDs.
    await pool.query("ALTER TABLE workspace_agent_runs DISABLE TRIGGER workspace_agent_run_workflow_link_guard");
    try {
      await pool.query("UPDATE workspace_agent_runs SET workflow_run_linked_at = NULL WHERE workspace_id = $1 AND id = $2", [fixture.workspaceId, fixture.agentRunId]);
    } finally {
      await pool.query("ALTER TABLE workspace_agent_runs ENABLE TRIGGER workspace_agent_run_workflow_link_guard");
    }
    const claimToken = randomUUID();
    const attempt = await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token, status,
         agent_run_id, workflow_run_id, started_at, completed_at, duration_ms)
       VALUES ($1, $2, 1, 1, $3, 'succeeded', $4, NULL, now() - interval '3 minutes', now() - interval '2 minutes', 60000)
       RETURNING id`,
      [fixture.workspaceId, dispatchId, claimToken, fixture.agentRunId],
    );
    const attemptId = Number(attempt.rows[0].id);
    const lookup = vi.fn(async () => "completed");
    const result = await reconcileLegacyAutomationDispatchWorkflowLink({
      workspaceId: fixture.workspaceId, actorUserId: fixture.userId, dispatchId, attemptId,
      workflowRunId: "legacy-provider-run",
    }, database, lookup);
    expect(result).toMatchObject({
      dispatchId, attemptId, attemptNumber: 1, agentRunId: fixture.agentRunId,
      workflowRunId: "legacy-provider-run", providerStatus: "completed", alreadyReconciled: false,
    });
    const repeated = await reconcileLegacyAutomationDispatchWorkflowLink({
      workspaceId: fixture.workspaceId, actorUserId: fixture.userId, dispatchId, attemptId,
      workflowRunId: "legacy-provider-run",
    }, database, lookup);
    expect(repeated).toMatchObject({ alreadyReconciled: true, workflowRunId: "legacy-provider-run" });
    expect(lookup).toHaveBeenCalledTimes(2);
    const state = await pool.query(
      `SELECT attempt.workflow_run_id, run.workflow_run_id AS agent_workflow_run_id,
              run.workflow_run_linked_at, dispatch.status
       FROM workspace_automation_dispatch_attempts attempt
       JOIN workspace_agent_runs run ON run.workspace_id = attempt.workspace_id AND run.id = attempt.agent_run_id
       JOIN workspace_automation_dispatches dispatch ON dispatch.workspace_id = attempt.workspace_id AND dispatch.id = attempt.dispatch_id
       WHERE attempt.id = $1`, [attemptId],
    );
    expect(state.rows[0]).toMatchObject({
      workflow_run_id: "legacy-provider-run",
      agent_workflow_run_id: "legacy-provider-run",
      workflow_run_linked_at: null,
      status: "dispatched",
    });
    const events = await pool.query(
      "SELECT actor_user_id, event_type, metadata FROM activity_events WHERE workspace_id = $1 AND entity_id = $2 AND event_type = 'automation.dispatch.legacy_workflow_link_reconciled'",
      [fixture.workspaceId, String(dispatchId)],
    );
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0]).toMatchObject({
      actor_user_id: fixture.userId,
      metadata: { timestampEvidence: "legacy_timestamp_unavailable", workflowRunId: "legacy-provider-run" },
    });
  });

  it("keeps older legacy handoffs visible beyond the five-attempt recent-history window with evidence context", async () => {
    const fixture = await createFixture("legacy-history-window");
    fixtures.push(fixture);
    const dispatchId = await insertDispatch(fixture, "queued", 7);
    await pool.query("UPDATE workspace_automation_dispatches SET status = 'dispatched', dispatched_at = now() WHERE id = $1", [dispatchId]);
    await pool.query("UPDATE workspace_agent_runs SET status = 'succeeded', workflow_run_id = 'legacy-history-run', started_at = now() - interval '9 minutes', finished_at = now() - interval '8 minutes' WHERE workspace_id = $1 AND id = $2", [fixture.workspaceId, fixture.agentRunId]);
    await pool.query("ALTER TABLE workspace_agent_runs DISABLE TRIGGER workspace_agent_run_workflow_link_guard");
    try {
      await pool.query("UPDATE workspace_agent_runs SET workflow_run_linked_at = NULL WHERE workspace_id = $1 AND id = $2", [fixture.workspaceId, fixture.agentRunId]);
    } finally {
      await pool.query("ALTER TABLE workspace_agent_runs ENABLE TRIGGER workspace_agent_run_workflow_link_guard");
    }
    for (let attemptNumber = 1; attemptNumber <= 7; attemptNumber += 1) {
      await pool.query(
        `INSERT INTO workspace_automation_dispatch_attempts
          (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token, status,
           error_code, agent_run_id, started_at, completed_at, duration_ms)
         VALUES ($1, $2, $3, $3, $4, $5, $6, $7, now() - interval '10 minutes' + ($3::int * interval '1 minute'),
                 now() - interval '9 minutes' + ($3 * interval '1 minute'), 60000)`,
        [fixture.workspaceId, dispatchId, attemptNumber, randomUUID(),
          attemptNumber === 1 ? "succeeded" : "dead_lettered",
          attemptNumber === 1 ? null : "provider_timeout",
          attemptNumber === 1 ? fixture.agentRunId : null],
      );
    }

    const snapshot = await getAutomationDispatchQueueSnapshot(fixture.workspaceId, database);
    const dispatch = snapshot.dispatches.find((item) => item.id === dispatchId);
    expect(dispatch?.recentAttempts.map((attempt) => attempt.number)).toEqual([7, 6, 5, 4, 3, 1]);
    expect(dispatch?.recentAttempts.find((attempt) => attempt.number === 1)).toMatchObject({
      legacyWorkflowLinkReviewEligible: true,
      workflowRunId: "legacy-history-run",
      agentRunId: fixture.agentRunId,
      legacyAgentRunStatus: "succeeded",
      legacyAgentRunCreatedAt: expect.any(String),
      legacyAgentRunStartedAt: expect.any(String),
      legacyAgentRunFinishedAt: expect.any(String),
    });
  });

  it("prevents one legacy Workflow run from being assigned to two dispatch attempts concurrently", async () => {
    const fixture = await createFixture("legacy-link-cross-dispatch-race");
    fixtures.push(fixture);
    const firstDispatchId = await insertDispatch(fixture, "queued", 1);
    const secondDispatchId = await insertDispatch(fixture, "queued", 1);
    await pool.query(
      "UPDATE workspace_automation_dispatches SET status = 'dispatched', dispatched_at = now() WHERE id = ANY($1::bigint[])",
      [[firstDispatchId, secondDispatchId]],
    );
    await pool.query(
      "UPDATE workspace_agent_runs SET workflow_run_id = 'legacy-shared-provider-run' WHERE workspace_id = $1 AND id = $2",
      [fixture.workspaceId, fixture.agentRunId],
    );
    await pool.query("ALTER TABLE workspace_agent_runs DISABLE TRIGGER workspace_agent_run_workflow_link_guard");
    try {
      await pool.query("UPDATE workspace_agent_runs SET workflow_run_linked_at = NULL WHERE workspace_id = $1 AND id = $2", [fixture.workspaceId, fixture.agentRunId]);
    } finally {
      await pool.query("ALTER TABLE workspace_agent_runs ENABLE TRIGGER workspace_agent_run_workflow_link_guard");
    }
    const attempts = await Promise.all([firstDispatchId, secondDispatchId].map(async (dispatchId, index) => {
      const result = await pool.query(
        `INSERT INTO workspace_automation_dispatch_attempts
          (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token, status,
           agent_run_id, started_at, completed_at, duration_ms)
         VALUES ($1, $2, 1, 1, $3, 'succeeded', $4, now() - interval '3 minutes', now() - interval '2 minutes', 60000)
         RETURNING id`,
        [fixture.workspaceId, dispatchId, randomUUID(), fixture.agentRunId],
      );
      return { dispatchId, attemptId: Number(result.rows[0].id), index };
    }));
    const input = (item: typeof attempts[number]) => ({
      workspaceId: fixture.workspaceId, actorUserId: fixture.userId, dispatchId: item.dispatchId,
      attemptId: item.attemptId, workflowRunId: "legacy-shared-provider-run",
    });
    const results = await Promise.all(attempts.map((item) =>
      reconcileLegacyAutomationDispatchWorkflowLink(input(item), database, async () => "running")));
    expect(results.filter((result) => !("error" in result))).toHaveLength(1);
    expect(results.filter((result) => "error" in result)).toEqual([{ error: "workflow_run_conflict" }]);
    const linked = await pool.query(
      "SELECT id, workflow_run_id FROM workspace_automation_dispatch_attempts WHERE workspace_id = $1 AND workflow_run_id = 'legacy-shared-provider-run'",
      [fixture.workspaceId],
    );
    expect(linked.rows).toHaveLength(1);
    const audit = await pool.query(
      "SELECT count(*)::int AS count FROM activity_events WHERE workspace_id = $1 AND event_type = 'automation.dispatch.legacy_workflow_link_reconciled'",
      [fixture.workspaceId],
    );
    expect(audit.rows[0].count).toBe(1);
  });

  it("enforces unique provider Workflow ownership at the database boundary under concurrent writes", async () => {
    const fixture = await createFixture("legacy-link-database-uniqueness");
    fixtures.push(fixture);
    const firstDispatchId = await insertDispatch(fixture, "queued", 1);
    const secondDispatchId = await insertDispatch(fixture, "queued", 1);
    const insertAttempt = (dispatchId: number) => pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token,
         status, workflow_run_id, started_at, completed_at, duration_ms)
       VALUES ($1, $2, 1, 1, $3, 'succeeded', 'provider-run-global-unique', now() - interval '1 minute', now(), 60000)
       RETURNING id`,
      [fixture.workspaceId, dispatchId, randomUUID()],
    );
    const results = await Promise.allSettled([
      insertAttempt(firstDispatchId),
      insertAttempt(secondDispatchId),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    expect(rejected).toHaveLength(1);
    expect((rejected[0].reason as { code?: string }).code).toBe("23505");
    const owners = await pool.query(
      "SELECT count(*)::int AS count FROM workspace_automation_dispatch_attempts WHERE workflow_run_id = 'provider-run-global-unique'",
    );
    expect(owners.rows[0].count).toBe(1);
  });

  it("does not expose legacy link recovery for terminal dispatches", async () => {
    const fixture = await createFixture("legacy-link-terminal-dispatch");
    fixtures.push(fixture);
    const dispatchId = await insertDispatch(fixture, "dead_lettered", 1);
    await pool.query(
      "UPDATE workspace_agent_runs SET workflow_run_id = 'terminal-dispatch-provider-run' WHERE workspace_id = $1 AND id = $2",
      [fixture.workspaceId, fixture.agentRunId],
    );
    await pool.query("ALTER TABLE workspace_agent_runs DISABLE TRIGGER workspace_agent_run_workflow_link_guard");
    try {
      await pool.query(
        "UPDATE workspace_agent_runs SET workflow_run_linked_at = NULL WHERE workspace_id = $1 AND id = $2",
        [fixture.workspaceId, fixture.agentRunId],
      );
    } finally {
      await pool.query("ALTER TABLE workspace_agent_runs ENABLE TRIGGER workspace_agent_run_workflow_link_guard");
    }
    await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token,
         status, agent_run_id, started_at, completed_at, duration_ms)
       VALUES ($1, $2, 1, 1, $3, 'succeeded', $4, now() - interval '2 minutes', now(), 120000)`,
      [fixture.workspaceId, dispatchId, randomUUID(), fixture.agentRunId],
    );
    const snapshot = await getAutomationDispatchQueueSnapshot(fixture.workspaceId, database);
    const dispatch = snapshot.dispatches.find((item) => item.id === dispatchId);
    expect(dispatch?.recentAttempts).toHaveLength(1);
    expect(dispatch?.recentAttempts[0]).toMatchObject({
      workflowRunId: "terminal-dispatch-provider-run",
      legacyWorkflowLinkReviewEligible: false,
    });
  });

  it("does not mutate a legacy attempt when provider verification is inconclusive or the ID differs", async () => {
    const fixture = await createFixture("legacy-link-rejected");
    fixtures.push(fixture);
    const dispatchId = await insertDispatch(fixture, "queued", 1);
    await pool.query("UPDATE workspace_agent_runs SET workflow_run_id = 'legacy-known-run' WHERE workspace_id = $1 AND id = $2", [fixture.workspaceId, fixture.agentRunId]);
    await pool.query("ALTER TABLE workspace_agent_runs DISABLE TRIGGER workspace_agent_run_workflow_link_guard");
    try {
      await pool.query("UPDATE workspace_agent_runs SET workflow_run_linked_at = NULL WHERE workspace_id = $1 AND id = $2", [fixture.workspaceId, fixture.agentRunId]);
    } finally {
      await pool.query("ALTER TABLE workspace_agent_runs ENABLE TRIGGER workspace_agent_run_workflow_link_guard");
    }
    const claimToken = randomUUID();
    const attempt = await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token, status,
         agent_run_id, started_at, completed_at, duration_ms)
       VALUES ($1, $2, 1, 1, $3, 'succeeded', $4, now() - interval '2 minutes', now(), 120000)
       RETURNING id`,
      [fixture.workspaceId, dispatchId, claimToken, fixture.agentRunId],
    );
    const attemptId = Number(attempt.rows[0].id);
    const unavailable = await reconcileLegacyAutomationDispatchWorkflowLink({
      workspaceId: fixture.workspaceId, actorUserId: fixture.userId, dispatchId, attemptId,
      workflowRunId: "legacy-known-run",
    }, database, async () => { throw new Error("provider_unavailable"); });
    expect(unavailable).toEqual({ error: "workflow_run_unverifiable" });
    const mismatch = await reconcileLegacyAutomationDispatchWorkflowLink({
      workspaceId: fixture.workspaceId, actorUserId: fixture.userId, dispatchId, attemptId,
      workflowRunId: "different-run",
    }, database, async () => "completed");
    expect(mismatch).toEqual({ error: "workflow_id_mismatch" });
    const unchanged = await pool.query("SELECT workflow_run_id FROM workspace_automation_dispatch_attempts WHERE id = $1", [attemptId]);
    expect(unchanged.rows[0].workflow_run_id).toBeNull();
  });

  it("builds a paginated evidence-ranked lineage across dispatch, attempts, agent events, provider observations and audit records", async () => {
    const fixture = await createFixture("lineage-investigation");
    fixtures.push(fixture);
    const dispatchId = await insertDispatch(fixture, "queued", 1);
    await pool.query(
      `UPDATE workspace_agent_runs
       SET status = 'failed',
           workflow_run_id = 'lineage-agent-workflow',
           workflow_run_linked_at = now() - interval '90 seconds',
           workflow_status_checked_at = now() - interval '30 seconds',
           workflow_status_check_result = 'failed',
           started_at = now() - interval '2 minutes',
           finished_at = now() - interval '20 seconds',
           result_summary = 'Agent execution failed after provider handoff'
       WHERE workspace_id = $1 AND id = $2`,
      [fixture.workspaceId, fixture.agentRunId],
    );
    await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token,
         status, agent_run_id, workflow_run_id, started_at, completed_at, duration_ms, error_code)
       VALUES ($1, $2, 1, 1, $3, 'succeeded', $4, 'lineage-attempt-workflow',
         now() - interval '3 minutes', now() - interval '2 minutes', 60000, NULL)`,
      [fixture.workspaceId, dispatchId, randomUUID(), fixture.agentRunId],
    );
    await pool.query(
      `INSERT INTO workspace_agent_run_events (workspace_id, run_id, sequence, event_type, payload, created_at)
       SELECT $1, $2, sequence, 'agent.tool.completed',
              jsonb_build_object('privatePayload', 'must-not-be-exposed'),
              now() - (sequence * interval '1 second')
       FROM generate_series(1, 60) AS generated(sequence)`,
      [fixture.workspaceId, fixture.agentRunId],
    );
    await pool.query(
      `INSERT INTO activity_events
        (workspace_id, event_type, entity_type, entity_id, summary, actor_name_snapshot, metadata)
       VALUES ($1, 'automation.dispatch.handoff_reconciled', 'automation_dispatch', $2,
         'Operator recorded a verified workflow handoff', 'Workspace Owner', '{"workflowRunId":"lineage-attempt-workflow"}'::jsonb)`,
      [fixture.workspaceId, String(dispatchId)],
    );

    const first = await getAutomationDispatchLineage({ workspaceId: fixture.workspaceId, dispatchId }, database);
    expect(first).not.toHaveProperty("error");
    if ("error" in first) throw new Error(first.error);
    expect(first.events).toHaveLength(50);
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).toEqual(expect.any(String));
    expect(first.dispatch).toMatchObject({ id: dispatchId, status: "queued", attemptCount: 1 });
    expect(first.coverage.conflicts).toEqual([expect.objectContaining({
      agentRunId: fixture.agentRunId,
      attemptWorkflowRunId: "lineage-attempt-workflow",
      agentWorkflowRunId: "lineage-agent-workflow",
      state: "workflow_id_conflict",
    })]);
    expect(first.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: "provider_observation", authority: "persisted_provider_observation", eventType: "workflow.provider.observed" }),
      expect.objectContaining({ source: "activity", authority: "workspace_activity_audit_record", actor: "Workspace Owner" }),
    ]));
    expect(JSON.stringify(first.events)).not.toContain("must-not-be-exposed");

    const second = await getAutomationDispatchLineage({
      workspaceId: fixture.workspaceId, dispatchId, cursor: first.nextCursor,
    }, database);
    expect(second).not.toHaveProperty("error");
    if ("error" in second) throw new Error(second.error);
    expect(second.events.length).toBeGreaterThan(0);
    expect(second.events.length).toBeLessThanOrEqual(50);
    expect(second.hasMore).toBe(false);
    const firstKeys = new Set(first.events.map((event) => event.key));
    expect(second.events.every((event) => !firstKeys.has(event.key))).toBe(true);
    const allEvents = [...first.events, ...second.events];
    expect(allEvents.filter((event) => event.source === "agent_event")).toHaveLength(60);
    expect(allEvents).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: "workflow_link", authority: "immutable_workflow_link_timestamp", eventType: "agent.workflow.linked" }),
    ]));

    const foreign = await createFixture("lineage-foreign-workspace");
    fixtures.push(foreign);
    const hidden = await getAutomationDispatchLineage({ workspaceId: foreign.workspaceId, dispatchId }, database);
    expect(hidden).toEqual({ error: "not_found" });
    const invalidCursor = await getAutomationDispatchLineage({
      workspaceId: fixture.workspaceId, dispatchId, cursor: "invalid-cursor",
    }, database);
    expect(invalidCursor).toEqual({ error: "invalid_cursor" });
  });

  it("rolls back queued state changes when any audit event insert fails", async () => {
    const fixture = await createFixture("audit-rollback");
    fixtures.push(fixture);
    const firstId = await insertDispatch(fixture, "dead_lettered", 5);
    const secondId = await insertDispatch(fixture, "dead_lettered", 9);
    const functionName = `dispatch_replay_abort_${randomUUID().replaceAll("-", "")}`;
    const triggerName = `${functionName}_trigger`;
    let functionInstalled = false;
    let triggerInstalled = false;

    try {
      await pool.query(
        `CREATE FUNCTION ${functionName}() RETURNS trigger
         LANGUAGE plpgsql AS $body$
         BEGIN
           IF NEW.entity_type = 'automation_dispatch'
              AND NEW.entity_id = ANY(ARRAY['${firstId}', '${secondId}']::text[]) THEN
             RAISE EXCEPTION 'integration_forced_activity_event_failure';
           END IF;
           RETURN NEW;
         END
         $body$`,
      );
      functionInstalled = true;
      await pool.query(
        `CREATE TRIGGER ${triggerName}
         BEFORE INSERT ON activity_events
         FOR EACH ROW EXECUTE FUNCTION ${functionName}()`,
      );
      triggerInstalled = true;

      await expect(replayAutomationDispatchBatch({
        workspaceId: fixture.workspaceId,
        actorUserId: fixture.userId,
        ids: [firstId, secondId],
      }, database)).rejects.toThrow();

      const states = await pool.query(
        "SELECT status, attempt_count FROM workspace_automation_dispatches WHERE id = ANY($1::bigint[]) ORDER BY id",
        [[firstId, secondId]],
      );
      expect(states.rows.map((row) => [row.status, row.attempt_count])).toEqual([
        ["dead_lettered", 5],
        ["dead_lettered", 9],
      ]);
      const events = await pool.query(
        "SELECT count(*)::int AS count FROM activity_events WHERE workspace_id = $1 AND event_type = 'automation.dispatch.replayed'",
        [fixture.workspaceId],
      );
      expect(events.rows[0].count).toBe(0);
    } finally {
      if (triggerInstalled) await pool.query(`DROP TRIGGER IF EXISTS ${triggerName} ON activity_events`);
      if (functionInstalled) await pool.query(`DROP FUNCTION IF EXISTS ${functionName}()`);
    }
  });
});
