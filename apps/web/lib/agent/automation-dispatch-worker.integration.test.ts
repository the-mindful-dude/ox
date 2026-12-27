import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";

const workflowMock = vi.hoisted(() => ({ start: vi.fn() }));
const workflowErrorMock = vi.hoisted(() => {
  class MockHookConflictError extends Error {
    conflictingRunId: string;
    constructor(conflictingRunId: string) {
      super("workflow_hook_conflict");
      this.conflictingRunId = conflictingRunId;
    }
    static is(error: unknown): error is MockHookConflictError {
      return error instanceof MockHookConflictError;
    }
  }
  return { HookConflictError: MockHookConflictError };
});
vi.mock("workflow/api", () => ({ start: workflowMock.start }));
vi.mock("workflow/errors", () => workflowErrorMock);
vi.mock("server-only", () => ({}));
vi.mock("./agent-workflow", () => ({ agentRunWorkflow: vi.fn() }));

import { processAutomationDispatchQueue } from "./automation-dispatch-worker";
import { HookConflictError } from "workflow/errors";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;

type Fixture = {
  userId: string;
  workspaceId: number;
  dispatchId: number;
  agentRunId: number;
};

async function createFixture(input: {
  agentRunStatus?: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  workflowRunId?: string | null;
  automationStatus?: "active" | "paused";
  priorAttempt?: boolean;
  replayed?: boolean;
} = {}): Promise<Fixture> {
  const userId = `dispatch_replay_${randomUUID().replaceAll("-", "")}`;
  await pool.query(
    'INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)',
    [userId, "Dispatch Replay Integration", `${userId}@example.test`],
  );
  const workspace = await pool.query(
    "INSERT INTO workspaces (name, slug, owner_user_id) VALUES ($1, $2, $3) RETURNING id",
    ["Dispatch replay integration", `dispatch-replay-${randomUUID()}`, userId],
  );
  const workspaceId = Number(workspace.rows[0].id);
  await pool.query(
    "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
    [workspaceId, userId],
  );
  const automation = await pool.query(
    `INSERT INTO workspace_automations
      (workspace_id, created_by, name, description, status, trigger_type, autonomy, current_version)
     VALUES ($1, $2, 'Dispatch replay integration', '', $3, 'manual', 'observe', 1)
     RETURNING id`,
    [workspaceId, userId, input.automationStatus ?? "active"],
  );
  const automationId = String(automation.rows[0].id);
  const snapshot = {
    id: automationId,
    workspaceId,
    version: 1,
    name: "Dispatch replay integration",
    description: "",
    trigger: { type: "manual" },
    autonomy: "observe",
    workflow: { version: 1, steps: [] },
    allowedActionIds: [],
  };
  await pool.query(
    `INSERT INTO workspace_automation_versions
      (workspace_id, automation_id, version, snapshot, created_by)
     VALUES ($1, $2, 1, $3::jsonb, $4)`,
    [workspaceId, automationId, JSON.stringify(snapshot), userId],
  );
  const signal = await pool.query(
    `INSERT INTO workspace_automation_signals
      (workspace_id, automation_id, trigger_id, trigger_type, event_type, source_id,
       occurred_at, deduplication_key, provenance, payload, status)
     VALUES ($1, $2, $3, 'manual', 'automation.manual_requested', $4,
       now(), $5, 'internal', '{}'::jsonb, 'matched')
     RETURNING id`,
    [workspaceId, automationId, automationId, `user:${userId}`, `signal:${randomUUID()}`],
  );
  const conversation = await pool.query(
    `INSERT INTO workspace_agent_conversations (workspace_id, created_by, title)
     VALUES ($1, $2, 'Dispatch replay integration') RETURNING id`,
    [workspaceId, userId],
  );
  const agentRun = await pool.query(
    `INSERT INTO workspace_agent_runs
      (workspace_id, conversation_id, requested_by, idempotency_key, status, input_snapshot, workflow_run_id)
     VALUES ($1, $2, $3, $4, $5, '{}'::jsonb, $6)
     RETURNING id`,
    [
      workspaceId,
      conversation.rows[0].id,
      userId,
      `automation:${automationId}:${randomUUID()}`,
      input.agentRunStatus ?? "queued",
      input.workflowRunId ?? null,
    ],
  );
  const agentRunId = Number(agentRun.rows[0].id);
  const idempotencyKey = `dispatch-replay:${randomUUID()}`;
  if (input.automationStatus !== "paused") {
    await pool.query(
      `INSERT INTO workspace_automation_runs
        (workspace_id, automation_id, signal_id, agent_run_id, version, idempotency_key, snapshot, requested_by)
       VALUES ($1, $2, $3, $4, 1, $5, $6::jsonb, $7)`,
      [workspaceId, automationId, signal.rows[0].id, agentRunId, idempotencyKey, JSON.stringify(snapshot), userId],
    );
  }
  const oldClaimToken = randomUUID();
  const dispatch = await pool.query(
    `INSERT INTO workspace_automation_dispatches
      (workspace_id, signal_id, automation_id, automation_version, idempotency_key,
       definition_snapshot, status, available_at, claimed_at, claim_token, attempt_count)
     VALUES ($1, $2, $3, 1, $4, $5::jsonb, 'claimed',
       now() - interval '1 minute', now() - interval '10 minutes', $6, 1)
     RETURNING id`,
    [workspaceId, signal.rows[0].id, automationId, idempotencyKey, JSON.stringify(snapshot), oldClaimToken],
  );
  if (input.priorAttempt) {
    await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token, status)
       VALUES ($1, $2, 1, 1, $3, 'started')`,
      [workspaceId, Number(dispatch.rows[0].id), oldClaimToken],
    );
  }
  if (input.replayed) {
    await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token, status, completed_at, duration_ms)
       VALUES ($1, $2, 1, 8, $3, 'dead_lettered', now(), 250)`,
      [workspaceId, Number(dispatch.rows[0].id), oldClaimToken],
    );
    await pool.query(
      `UPDATE workspace_automation_dispatches
       SET status = 'queued', attempt_count = 0, claim_token = NULL, claimed_at = NULL,
           dead_lettered_at = NULL, available_at = now()
       WHERE id = $1`,
      [Number(dispatch.rows[0].id)],
    );
  }
  return { userId, workspaceId, dispatchId: Number(dispatch.rows[0].id), agentRunId };
}

async function destroyFixture(fixture: Fixture) {
  // Dispatch attempts retain an audit FK to agent runs, so remove the dependent
  // attempt ledger before cascading the workspace fixture.
  await pool.query("DELETE FROM workspace_automation_dispatch_attempts WHERE workspace_id = $1", [fixture.workspaceId]);
  await pool.query("DELETE FROM workspaces WHERE id = $1", [fixture.workspaceId]);
  await pool.query('DELETE FROM "user" WHERE id = $1', [fixture.userId]);
}

integration("automation dispatch worker replay PostgreSQL integration", () => {
  const fixtures: Fixture[] = [];

  beforeAll(() => {
    pool = new Pool({ connectionString: databaseUrl, max: 8 });
  });

  beforeEach(() => {
    workflowMock.start.mockReset();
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

  it("marks an already-enqueued workflow dispatch complete without starting a duplicate workflow", async () => {
    const fixture = await createFixture({ agentRunStatus: "queued", workflowRunId: "workflow-already-started" });
    fixtures.push(fixture);

    const result = await processAutomationDispatchQueue([fixture.workspaceId]);

    expect(result).toMatchObject({ claimed: 1, dispatched: 1, retried: 0, deadLettered: 0, stale: 0 });
    expect(workflowMock.start).not.toHaveBeenCalled();
    const persisted = await pool.query(
      `SELECT dispatch.status, dispatch.claim_token, run.workflow_run_id
       FROM workspace_automation_dispatches dispatch
       INNER JOIN workspace_automation_runs automation_run
         ON automation_run.workspace_id = dispatch.workspace_id
        AND automation_run.automation_id = dispatch.automation_id
        AND automation_run.idempotency_key = dispatch.idempotency_key
       INNER JOIN workspace_agent_runs run
         ON run.workspace_id = automation_run.workspace_id
        AND run.id = automation_run.agent_run_id
       WHERE dispatch.id = $1`,
      [fixture.dispatchId],
    );
    expect(persisted.rows[0]).toEqual({
      status: "dispatched",
      claim_token: null,
      workflow_run_id: "workflow-already-started",
    });
    const attempts = await pool.query(
      `SELECT attempt_number, status, error_code, workflow_run_id, agent_run_id::integer AS agent_run_id,
              completed_at IS NOT NULL AS completed,
              duration_ms = GREATEST(0, floor(extract(epoch FROM (completed_at - started_at)) * 1000)::bigint) AS duration_matches
       FROM workspace_automation_dispatch_attempts
       WHERE workspace_id = $1 AND dispatch_id = $2`,
      [fixture.workspaceId, fixture.dispatchId],
    );
    expect(attempts.rows).toHaveLength(1);
    expect(attempts.rows[0]).toMatchObject({
      attempt_number: 1,
      status: "succeeded",
      error_code: null,
      workflow_run_id: "workflow-already-started",
      agent_run_id: fixture.agentRunId,
      completed: true,
      duration_matches: true,
    });
  });

  it("closes an expired worker lease as abandoned before recording its replacement attempt", async () => {
    const fixture = await createFixture({ agentRunStatus: "queued", workflowRunId: "workflow-already-started", priorAttempt: true });
    fixtures.push(fixture);

    const result = await processAutomationDispatchQueue([fixture.workspaceId]);

    expect(result).toMatchObject({ claimed: 1, dispatched: 1, retried: 0, deadLettered: 0 });
    const attempts = await pool.query(
      `SELECT attempt_number, status, error_code, completed_at IS NOT NULL AS completed
       FROM workspace_automation_dispatch_attempts
       WHERE workspace_id = $1 AND dispatch_id = $2
       ORDER BY attempt_number`,
      [fixture.workspaceId, fixture.dispatchId],
    );
    expect(attempts.rows).toEqual([
      { attempt_number: 1, status: "abandoned", error_code: "dispatch_claim_lease_expired", completed: true },
      { attempt_number: 2, status: "succeeded", error_code: null, completed: true },
    ]);
  });

  it("keeps lifetime attempt numbering monotonic when an operator replay resets the retry budget", async () => {
    const fixture = await createFixture({ agentRunStatus: "queued", workflowRunId: "workflow-already-started", replayed: true });
    fixtures.push(fixture);

    const result = await processAutomationDispatchQueue([fixture.workspaceId]);

    expect(result).toMatchObject({ claimed: 1, dispatched: 1, retried: 0, deadLettered: 0 });
    const attempts = await pool.query(
      `SELECT attempt_number, budget_attempt_number, status
       FROM workspace_automation_dispatch_attempts
       WHERE workspace_id = $1 AND dispatch_id = $2
       ORDER BY attempt_number`,
      [fixture.workspaceId, fixture.dispatchId],
    );
    expect(attempts.rows).toEqual([
      { attempt_number: 1, budget_attempt_number: 8, status: "dead_lettered" },
      { attempt_number: 2, budget_attempt_number: 1, status: "succeeded" },
    ]);
  });

  it("starts a workflow with a stable retained hook token and persists its run ID", async () => {
    const fixture = await createFixture({ agentRunStatus: "queued", workflowRunId: null });
    fixtures.push(fixture);
    workflowMock.start.mockResolvedValue({ runId: "wrun_automation_handoff_created" });

    const result = await processAutomationDispatchQueue([fixture.workspaceId]);

    expect(result).toMatchObject({ claimed: 1, dispatched: 1, retried: 0, deadLettered: 0, stale: 0 });
    expect(workflowMock.start).toHaveBeenCalledWith(
      expect.anything(),
      [expect.objectContaining({
        runId: fixture.agentRunId,
        workspaceId: fixture.workspaceId,
      })],
      {
        experimental_hook: {
          token: `ox:agent-run:${fixture.workspaceId}:${fixture.agentRunId}`,
          experimental_minRetention: "30 days",
        },
      },
    );
    const persisted = await pool.query(
      "SELECT workflow_run_id, workflow_run_linked_at FROM workspace_agent_runs WHERE id = $1",
      [fixture.agentRunId],
    );
    expect(persisted.rows[0].workflow_run_id).toBe("wrun_automation_handoff_created");
    expect(persisted.rows[0].workflow_run_linked_at).toBeInstanceOf(Date);
  });

  it("retains a created workflow ID when later persistence detects a conflicting run ID", async () => {
    const fixture = await createFixture({ agentRunStatus: "queued", workflowRunId: null });
    fixtures.push(fixture);
    workflowMock.start.mockImplementation(async () => {
      await pool.query(
        "UPDATE workspace_agent_runs SET workflow_run_id = $1 WHERE workspace_id = $2 AND id = $3",
        ["wrun_competing_owner", fixture.workspaceId, fixture.agentRunId],
      );
      return { runId: "wrun_handoff_returned" };
    });

    const result = await processAutomationDispatchQueue([fixture.workspaceId]);

    expect(result).toMatchObject({ claimed: 1, dispatched: 0, retried: 0, deadLettered: 1 });
    const attempt = await pool.query(
      `SELECT status, error_code, workflow_run_id, completed_at IS NOT NULL AS completed
       FROM workspace_automation_dispatch_attempts
       WHERE workspace_id = $1 AND dispatch_id = $2`,
      [fixture.workspaceId, fixture.dispatchId],
    );
    expect(attempt.rows[0]).toEqual({
      status: "dead_lettered",
      error_code: "workflow_run_id_conflict",
      workflow_run_id: "wrun_handoff_returned",
      completed: true,
    });
    const dispatch = await pool.query(
      "SELECT status, last_error_code, claim_token FROM workspace_automation_dispatches WHERE id = $1",
      [fixture.dispatchId],
    );
    expect(dispatch.rows[0]).toEqual({
      status: "dead_lettered",
      last_error_code: "workflow_run_id_conflict",
      claim_token: null,
    });
  });

  it("records retryable workflow enqueue failures and their error codes", async () => {
    const fixture = await createFixture({ agentRunStatus: "queued", workflowRunId: null });
    fixtures.push(fixture);
    workflowMock.start.mockRejectedValue(new Error("workflow_enqueue_failed"));

    const result = await processAutomationDispatchQueue([fixture.workspaceId]);

    expect(result).toMatchObject({ claimed: 1, dispatched: 0, retried: 1, deadLettered: 0 });
    const attempts = await pool.query(
      `SELECT status, error_code, agent_run_id::integer AS agent_run_id, retry_available_at IS NOT NULL AS retry_scheduled, completed_at IS NOT NULL AS completed
       FROM workspace_automation_dispatch_attempts
       WHERE workspace_id = $1 AND dispatch_id = $2`,
      [fixture.workspaceId, fixture.dispatchId],
    );
    expect(attempts.rows).toEqual([{
      status: "retrying",
      error_code: "workflow_enqueue_failed",
      agent_run_id: fixture.agentRunId,
      retry_scheduled: true,
      completed: true,
    }]);
    const dispatch = await pool.query(
      "SELECT status, last_error_code, attempt_count FROM workspace_automation_dispatches WHERE id = $1",
      [fixture.dispatchId],
    );
    expect(dispatch.rows[0]).toMatchObject({ status: "queued", last_error_code: "workflow_enqueue_failed", attempt_count: 2 });
  });

  it("reconciles an ambiguous workflow start through the deterministic hook conflict", async () => {
    const fixture = await createFixture({ agentRunStatus: "queued", workflowRunId: null });
    fixtures.push(fixture);
    workflowMock.start
      .mockRejectedValueOnce(new Error("socket_hang_up_after_enqueue"))
      .mockRejectedValueOnce(new HookConflictError("workflow-created-before-response-loss"));

    const first = await processAutomationDispatchQueue([fixture.workspaceId]);
    expect(first).toMatchObject({ claimed: 1, dispatched: 0, retried: 1, deadLettered: 0 });
    const firstAttempt = await pool.query(
      `SELECT status, error_code, agent_run_id::integer AS agent_run_id,
              workflow_run_id, completed_at IS NOT NULL AS completed
       FROM workspace_automation_dispatch_attempts
       WHERE workspace_id = $1 AND dispatch_id = $2`,
      [fixture.workspaceId, fixture.dispatchId],
    );
    expect(firstAttempt.rows).toEqual([{
      status: "retrying",
      error_code: "workflow_enqueue_failed",
      agent_run_id: fixture.agentRunId,
      workflow_run_id: null,
      completed: true,
    }]);

    await pool.query(
      "UPDATE workspace_automation_dispatches SET available_at = now() - interval '1 second' WHERE id = $1",
      [fixture.dispatchId],
    );
    const retryState = await pool.query(
      `SELECT dispatch.status, dispatch.attempt_count, dispatch.max_attempts,
              dispatch.available_at <= now() AS due, workspace.automation_execution_enabled
       FROM workspace_automation_dispatches dispatch
       INNER JOIN workspaces workspace ON workspace.id = dispatch.workspace_id
       WHERE dispatch.id = $1`,
      [fixture.dispatchId],
    );
    expect(retryState.rows[0]).toEqual({
      status: "queued",
      attempt_count: 2,
      max_attempts: 8,
      due: true,
      automation_execution_enabled: true,
    });
    const recovered = await processAutomationDispatchQueue([fixture.workspaceId]);
    expect(recovered).toMatchObject({ claimed: 1, dispatched: 1, retried: 0, deadLettered: 0, stale: 0 });
    expect(workflowMock.start).toHaveBeenCalledTimes(2);

    const state = await pool.query(
      `SELECT dispatch.status, agent_run.workflow_run_id
       FROM workspace_automation_dispatches dispatch
       INNER JOIN workspace_automation_runs automation_run
         ON automation_run.workspace_id = dispatch.workspace_id
        AND automation_run.automation_id = dispatch.automation_id
        AND automation_run.idempotency_key = dispatch.idempotency_key
       INNER JOIN workspace_agent_runs agent_run
         ON agent_run.workspace_id = automation_run.workspace_id
        AND agent_run.id = automation_run.agent_run_id
       WHERE dispatch.id = $1`,
      [fixture.dispatchId],
    );
    expect(state.rows[0]).toEqual({
      status: "dispatched",
      workflow_run_id: "workflow-created-before-response-loss",
    });

    const attempts = await pool.query(
      `SELECT attempt_number, budget_attempt_number, status, workflow_run_id,
              agent_run_id::integer AS agent_run_id
       FROM workspace_automation_dispatch_attempts
       WHERE workspace_id = $1 AND dispatch_id = $2 ORDER BY attempt_number`,
      [fixture.workspaceId, fixture.dispatchId],
    );
    expect(attempts.rows).toEqual([
      {
        attempt_number: 1,
        budget_attempt_number: 2,
        status: "retrying",
        workflow_run_id: null,
        agent_run_id: fixture.agentRunId,
      },
      {
        attempt_number: 2,
        budget_attempt_number: 3,
        status: "succeeded",
        workflow_run_id: "workflow-created-before-response-loss",
        agent_run_id: fixture.agentRunId,
      },
    ]);
  });

  it("rejects conflicting attempt lineage and rolls back newly created agent work", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const identity = await pool.query(
      "SELECT idempotency_key FROM workspace_automation_dispatches WHERE id = $1",
      [fixture.dispatchId],
    );
    const idempotencyKey = identity.rows[0].idempotency_key as string;
    await pool.query(
      "DELETE FROM workspace_automation_runs WHERE workspace_id = $1 AND idempotency_key = $2",
      [fixture.workspaceId, idempotencyKey],
    );
    await pool.query(
      "UPDATE workspace_automation_dispatches SET status = 'queued', attempt_count = 0, claim_token = NULL, claimed_at = NULL WHERE id = $1",
      [fixture.dispatchId],
    );
    await pool.query(`
      CREATE FUNCTION test_reject_dispatch_attempt_agent_link()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $test$
      BEGIN
        IF NEW.workspace_id = ${fixture.workspaceId}
          AND NEW.agent_run_id IS NOT NULL
          AND NEW.agent_run_id <> ${fixture.agentRunId} THEN
          NEW.agent_run_id := ${fixture.agentRunId};
        END IF;
        RETURN NEW;
      END;
      $test$
    `);
    await pool.query(`
      CREATE TRIGGER test_reject_dispatch_attempt_agent_link
      BEFORE UPDATE OF agent_run_id ON workspace_automation_dispatch_attempts
      FOR EACH ROW EXECUTE FUNCTION test_reject_dispatch_attempt_agent_link()
    `);

    try {
      const result = await processAutomationDispatchQueue([fixture.workspaceId]);
      expect(result.claimed).toBe(1);
      expect(result.dispatched).toBe(0);
    } finally {
      await pool.query("DROP TRIGGER IF EXISTS test_reject_dispatch_attempt_agent_link ON workspace_automation_dispatch_attempts");
      await pool.query("DROP FUNCTION IF EXISTS test_reject_dispatch_attempt_agent_link()");
    }

    expect(workflowMock.start).not.toHaveBeenCalled();
    const [automationRuns, generatedConversations, generatedOutbox] = await Promise.all([
      pool.query(
        "SELECT id FROM workspace_automation_runs WHERE workspace_id = $1 AND idempotency_key = $2",
        [fixture.workspaceId, idempotencyKey],
      ),
      pool.query(
        "SELECT id FROM workspace_agent_conversations WHERE workspace_id = $1 AND title = 'Automation: Dispatch replay integration'",
        [fixture.workspaceId],
      ),
      pool.query(
        `SELECT outbox.id FROM workspace_agent_outbox outbox
         INNER JOIN workspace_agent_runs run ON run.id = outbox.run_id AND run.workspace_id = outbox.workspace_id
         INNER JOIN workspace_agent_conversations conversation
           ON conversation.id = run.conversation_id AND conversation.workspace_id = run.workspace_id
         WHERE outbox.workspace_id = $1 AND conversation.title = 'Automation: Dispatch replay integration'`,
        [fixture.workspaceId],
      ),
    ]);
    expect(automationRuns.rows).toHaveLength(0);
    expect(generatedConversations.rows).toHaveLength(0);
    expect(generatedOutbox.rows).toHaveLength(0);
  });

  it("holds a dispatch when the workspace pauses after agent-run linkage but before Workflow start", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    await pool.query(
      "UPDATE workspace_automation_dispatches SET status = 'queued', attempt_count = 0, claim_token = NULL, claimed_at = NULL WHERE id = $1",
      [fixture.dispatchId],
    );
    await pool.query(`
      CREATE FUNCTION test_pause_workspace_after_agent_run_link()
      RETURNS trigger
      LANGUAGE plpgsql
      AS 'BEGIN
        IF NEW.workspace_id = ${fixture.workspaceId} AND NEW.agent_run_id IS NOT NULL THEN
          UPDATE workspaces SET automation_execution_enabled = FALSE WHERE id = NEW.workspace_id;
        END IF;
        RETURN NEW;
      END;'
    `);
    await pool.query(`
      CREATE TRIGGER test_pause_workspace_after_agent_run_link
      AFTER UPDATE OF agent_run_id ON workspace_automation_dispatch_attempts
      FOR EACH ROW EXECUTE FUNCTION test_pause_workspace_after_agent_run_link()
    `);

    try {
      const result = await processAutomationDispatchQueue([fixture.workspaceId]);
      expect(result).toMatchObject({ claimed: 1, dispatched: 0, retried: 0, deadLettered: 0, stale: 0, paused: 1 });
    } finally {
      await pool.query("DROP TRIGGER IF EXISTS test_pause_workspace_after_agent_run_link ON workspace_automation_dispatch_attempts");
      await pool.query("DROP FUNCTION IF EXISTS test_pause_workspace_after_agent_run_link()");
    }

    expect(workflowMock.start).not.toHaveBeenCalled();
    const held = await pool.query(
      `SELECT dispatch.status, dispatch.attempt_count, dispatch.claim_token,
              attempt.status AS attempt_status, attempt.error_code, attempt.agent_run_id
       FROM workspace_automation_dispatches dispatch
       INNER JOIN workspace_automation_dispatch_attempts attempt
         ON attempt.workspace_id = dispatch.workspace_id
        AND attempt.dispatch_id = dispatch.id
       WHERE dispatch.id = $1`,
      [fixture.dispatchId],
    );
    expect(held.rows).toHaveLength(1);
    expect(held.rows[0]).toMatchObject({
      status: "queued",
      attempt_count: 0,
      claim_token: null,
      attempt_status: "abandoned",
      error_code: "workspace_automation_execution_paused",
      agent_run_id: String(fixture.agentRunId),
    });

    workflowMock.start.mockResolvedValue({ runId: "wrun_after_handoff_pause_resume" });
    await pool.query("UPDATE workspaces SET automation_execution_enabled = TRUE WHERE id = $1", [fixture.workspaceId]);
    const resumed = await processAutomationDispatchQueue([fixture.workspaceId]);
    expect(resumed).toMatchObject({ claimed: 1, dispatched: 1, retried: 0, deadLettered: 0, paused: 0 });
    expect(workflowMock.start).toHaveBeenCalledTimes(1);

    const attempts = await pool.query(
      `SELECT attempt_number, budget_attempt_number, status, error_code, agent_run_id
       FROM workspace_automation_dispatch_attempts
       WHERE workspace_id = $1 AND dispatch_id = $2 ORDER BY attempt_number`,
      [fixture.workspaceId, fixture.dispatchId],
    );
    expect(attempts.rows).toEqual([
      {
        attempt_number: 1,
        budget_attempt_number: 1,
        status: "abandoned",
        error_code: "workspace_automation_execution_paused",
        agent_run_id: String(fixture.agentRunId),
      },
      {
        attempt_number: 2,
        budget_attempt_number: 1,
        status: "succeeded",
        error_code: null,
        agent_run_id: String(fixture.agentRunId),
      },
    ]);
  });

  it("does not release or start a dispatch after its claim token has been replaced", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    await pool.query(
      "UPDATE workspace_automation_dispatches SET status = 'queued', attempt_count = 0, claim_token = NULL, claimed_at = NULL WHERE id = $1",
      [fixture.dispatchId],
    );
    await pool.query(`
      CREATE FUNCTION test_replace_dispatch_claim_after_agent_run_link()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $test$
      BEGIN
        IF NEW.workspace_id = ${fixture.workspaceId} AND NEW.agent_run_id IS NOT NULL THEN
          UPDATE workspace_automation_dispatches
          SET claim_token = '00000000-0000-4000-8000-000000000001'
          WHERE id = NEW.dispatch_id AND workspace_id = NEW.workspace_id;
        END IF;
        RETURN NEW;
      END;
      $test$
    `);
    await pool.query(`
      CREATE TRIGGER test_replace_dispatch_claim_after_agent_run_link
      AFTER UPDATE OF agent_run_id ON workspace_automation_dispatch_attempts
      FOR EACH ROW EXECUTE FUNCTION test_replace_dispatch_claim_after_agent_run_link()
    `);

    try {
      const result = await processAutomationDispatchQueue([fixture.workspaceId]);
      expect(result).toMatchObject({ claimed: 1, dispatched: 0, retried: 0, deadLettered: 0, stale: 1, paused: 0 });
    } finally {
      await pool.query("DROP TRIGGER IF EXISTS test_replace_dispatch_claim_after_agent_run_link ON workspace_automation_dispatch_attempts");
      await pool.query("DROP FUNCTION IF EXISTS test_replace_dispatch_claim_after_agent_run_link()");
    }

    expect(workflowMock.start).not.toHaveBeenCalled();
    const state = await pool.query(
      `SELECT dispatch.status, dispatch.claim_token, dispatch.attempt_count,
              attempt.status AS attempt_status, attempt.claim_token AS attempt_claim_token,
              attempt.agent_run_id
       FROM workspace_automation_dispatches dispatch
       INNER JOIN workspace_automation_dispatch_attempts attempt
         ON attempt.workspace_id = dispatch.workspace_id
        AND attempt.dispatch_id = dispatch.id
       WHERE dispatch.id = $1`,
      [fixture.dispatchId],
    );
    expect(state.rows).toHaveLength(1);
    expect(state.rows[0]).toMatchObject({
      status: "claimed",
      claim_token: "00000000-0000-4000-8000-000000000001",
      attempt_count: 1,
      attempt_status: "started",
      attempt_claim_token: expect.any(String),
      agent_run_id: String(fixture.agentRunId),
    });
    expect(state.rows[0].attempt_claim_token).not.toBe("00000000-0000-4000-8000-000000000001");
  });

  it("preserves an abandoned attempt when a workspace pause releases a claimed dispatch", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    await pool.query(`
      CREATE FUNCTION test_pause_workspace_after_dispatch_claim()
      RETURNS trigger
      LANGUAGE plpgsql
      AS 'BEGIN
        IF NEW.workspace_id = ${fixture.workspaceId} THEN
          UPDATE workspaces SET automation_execution_enabled = FALSE WHERE id = NEW.workspace_id;
        END IF;
        RETURN NEW;
      END;'
    `);
    await pool.query(`
      CREATE TRIGGER test_pause_workspace_after_dispatch_claim
      AFTER INSERT ON workspace_automation_dispatch_attempts
      FOR EACH ROW EXECUTE FUNCTION test_pause_workspace_after_dispatch_claim()
    `);

    let result;
    try {
      result = await processAutomationDispatchQueue([fixture.workspaceId]);
    } finally {
      await pool.query("DROP TRIGGER IF EXISTS test_pause_workspace_after_dispatch_claim ON workspace_automation_dispatch_attempts");
      await pool.query("DROP FUNCTION IF EXISTS test_pause_workspace_after_dispatch_claim()");
    }

    expect(result).toMatchObject({ claimed: 1, dispatched: 0, retried: 0, deadLettered: 0, paused: 1 });
    const dispatch = await pool.query(
      "SELECT status, attempt_count, claim_token, claimed_at FROM workspace_automation_dispatches WHERE id = $1",
      [fixture.dispatchId],
    );
    expect(dispatch.rows[0]).toEqual({
      status: "queued",
      attempt_count: 1,
      claim_token: null,
      claimed_at: null,
    });
    const attempts = await pool.query(
      `SELECT attempt_number, budget_attempt_number, status, error_code,
              completed_at IS NOT NULL AS completed, duration_ms IS NOT NULL AS duration_recorded
       FROM workspace_automation_dispatch_attempts
       WHERE workspace_id = $1 AND dispatch_id = $2`,
      [fixture.workspaceId, fixture.dispatchId],
    );
    expect(attempts.rows).toEqual([{
      attempt_number: 1,
      budget_attempt_number: 2,
      status: "abandoned",
      error_code: "workspace_automation_execution_paused",
      completed: true,
      duration_recorded: true,
    }]);

    workflowMock.start.mockResolvedValue({ runId: "wrun_after_workspace_resume" });
    await pool.query(
      "UPDATE workspaces SET automation_execution_enabled = TRUE WHERE id = $1",
      [fixture.workspaceId],
    );
    const resumed = await processAutomationDispatchQueue([fixture.workspaceId]);
    expect(resumed).toMatchObject({ claimed: 1, dispatched: 1, retried: 0, deadLettered: 0, paused: 0 });

    const resumedAttempts = await pool.query(
      `SELECT attempt_number, budget_attempt_number, status, error_code
       FROM workspace_automation_dispatch_attempts
       WHERE workspace_id = $1 AND dispatch_id = $2
       ORDER BY attempt_number`,
      [fixture.workspaceId, fixture.dispatchId],
    );
    expect(resumedAttempts.rows).toEqual([
      {
        attempt_number: 1,
        budget_attempt_number: 2,
        status: "abandoned",
        error_code: "workspace_automation_execution_paused",
      },
      {
        attempt_number: 2,
        budget_attempt_number: 2,
        status: "succeeded",
        error_code: null,
      },
    ]);
  });

  it("refunds only the paused lease-recovery attempt while preserving prior consumed budget", async () => {
    const fixture = await createFixture({ priorAttempt: true });
    fixtures.push(fixture);
    await pool.query(`
      CREATE FUNCTION test_pause_workspace_after_dispatch_claim()
      RETURNS trigger
      LANGUAGE plpgsql
      AS 'BEGIN
        IF NEW.workspace_id = ${fixture.workspaceId} THEN
          UPDATE workspaces SET automation_execution_enabled = FALSE WHERE id = NEW.workspace_id;
        END IF;
        RETURN NEW;
      END;'
    `);
    await pool.query(`
      CREATE TRIGGER test_pause_workspace_after_dispatch_claim
      AFTER INSERT ON workspace_automation_dispatch_attempts
      FOR EACH ROW EXECUTE FUNCTION test_pause_workspace_after_dispatch_claim()
    `);

    try {
      const paused = await processAutomationDispatchQueue([fixture.workspaceId]);
      expect(paused).toMatchObject({ claimed: 1, dispatched: 0, retried: 0, deadLettered: 0, paused: 1 });
    } finally {
      await pool.query("DROP TRIGGER IF EXISTS test_pause_workspace_after_dispatch_claim ON workspace_automation_dispatch_attempts");
      await pool.query("DROP FUNCTION IF EXISTS test_pause_workspace_after_dispatch_claim()");
    }

    const heldAttempts = await pool.query(
      `SELECT attempt_number, budget_attempt_number, status, error_code
       FROM workspace_automation_dispatch_attempts
       WHERE workspace_id = $1 AND dispatch_id = $2 ORDER BY attempt_number`,
      [fixture.workspaceId, fixture.dispatchId],
    );
    expect(heldAttempts.rows).toEqual([
      { attempt_number: 1, budget_attempt_number: 1, status: "abandoned", error_code: "dispatch_claim_lease_expired" },
      { attempt_number: 2, budget_attempt_number: 2, status: "abandoned", error_code: "workspace_automation_execution_paused" },
    ]);

    workflowMock.start.mockResolvedValue({ runId: "wrun_after_recovered_workspace_resume" });
    await pool.query("UPDATE workspaces SET automation_execution_enabled = TRUE WHERE id = $1", [fixture.workspaceId]);
    const resumed = await processAutomationDispatchQueue([fixture.workspaceId]);
    expect(resumed).toMatchObject({ claimed: 1, dispatched: 1, retried: 0, deadLettered: 0, paused: 0 });

    const finalAttempts = await pool.query(
      `SELECT attempt_number, budget_attempt_number, status
       FROM workspace_automation_dispatch_attempts
       WHERE workspace_id = $1 AND dispatch_id = $2 ORDER BY attempt_number`,
      [fixture.workspaceId, fixture.dispatchId],
    );
    expect(finalAttempts.rows).toEqual([
      { attempt_number: 1, budget_attempt_number: 1, status: "abandoned" },
      { attempt_number: 2, budget_attempt_number: 2, status: "abandoned" },
      { attempt_number: 3, budget_attempt_number: 2, status: "succeeded" },
    ]);
  });

  it("records non-retryable dispatch failures as dead-lettered attempts", async () => {
    const fixture = await createFixture({ automationStatus: "paused" });
    fixtures.push(fixture);

    const result = await processAutomationDispatchQueue([fixture.workspaceId]);

    expect(result).toMatchObject({ claimed: 1, dispatched: 0, retried: 0, deadLettered: 1 });
    const attempts = await pool.query(
      `SELECT status, error_code, completed_at IS NOT NULL AS completed
       FROM workspace_automation_dispatch_attempts
       WHERE workspace_id = $1 AND dispatch_id = $2`,
      [fixture.workspaceId, fixture.dispatchId],
    );
    expect(attempts.rows).toEqual([{
      status: "dead_lettered",
      error_code: "dispatch_automation_inactive",
      completed: true,
    }]);
  });

  it("recovers the original workflow ID from an atomic start-hook conflict", async () => {
    const fixture = await createFixture({ agentRunStatus: "queued", workflowRunId: null });
    fixtures.push(fixture);
    const originalRunId = "wrun_automation_handoff_original";
    workflowMock.start.mockRejectedValue(new HookConflictError(originalRunId));

    const result = await processAutomationDispatchQueue([fixture.workspaceId]);

    expect(result).toMatchObject({ claimed: 1, dispatched: 1, retried: 0, deadLettered: 0, stale: 0 });
    expect(workflowMock.start).toHaveBeenCalledTimes(1);
    const persisted = await pool.query(
      `SELECT run.workflow_run_id, dispatch.status, dispatch.claim_token
       FROM workspace_agent_runs run
       INNER JOIN workspace_automation_runs automation_run
         ON automation_run.workspace_id = run.workspace_id
        AND automation_run.agent_run_id = run.id
       INNER JOIN workspace_automation_dispatches dispatch
         ON dispatch.workspace_id = automation_run.workspace_id
        AND dispatch.automation_id = automation_run.automation_id
        AND dispatch.idempotency_key = automation_run.idempotency_key
       WHERE run.id = $1`,
      [fixture.agentRunId],
    );
    expect(persisted.rows[0]).toEqual({
      workflow_run_id: originalRunId,
      status: "dispatched",
      claim_token: null,
    });
  });

  it("does not restart an agent workflow when replay finds a terminal agent run", async () => {
    const fixture = await createFixture({ agentRunStatus: "succeeded", workflowRunId: null });
    fixtures.push(fixture);

    const result = await processAutomationDispatchQueue([fixture.workspaceId]);

    expect(result).toMatchObject({ claimed: 1, dispatched: 1, retried: 0, deadLettered: 0, stale: 0 });
    expect(workflowMock.start).not.toHaveBeenCalled();
    const persisted = await pool.query(
      "SELECT status, claim_token FROM workspace_automation_dispatches WHERE id = $1",
      [fixture.dispatchId],
    );
    expect(persisted.rows[0]).toEqual({ status: "dispatched", claim_token: null });
  });
});
