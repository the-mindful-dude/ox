import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "../db/schema";
import { getDb } from "../db";
import { AGENT_WORKFLOW_DISPATCH_MAX_ATTEMPTS } from "./agent-dispatch-policy";
import { recoverExhaustedAgentWorkflowDispatch } from "./agent-workflow-dispatch-recovery";
import { deriveAgentWorkflowRecoveryHistory } from "./agent-workflow-investigation";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;
let database: ReturnType<typeof getDb>;

type Fixture = { userId: string; workspaceId: number; runId: number };

async function createFixture(label: string): Promise<Fixture> {
  const userId = `agent_recovery_${randomUUID().replaceAll("-", "")}`;
  await pool.query('INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)', [
    userId, `Agent recovery ${label}`, `${userId}@example.test`,
  ]);
  const workspace = await pool.query(
    "INSERT INTO workspaces (name, slug, owner_user_id) VALUES ($1, $2, $3) RETURNING id",
    [`Agent recovery ${label}`, `agent-recovery-${randomUUID()}`, userId],
  );
  const workspaceId = Number(workspace.rows[0].id);
  await pool.query(
    "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
    [workspaceId, userId],
  );
  const conversation = await pool.query(
    "INSERT INTO workspace_agent_conversations (workspace_id, created_by) VALUES ($1, $2) RETURNING id",
    [workspaceId, userId],
  );
  const run = await pool.query(
    `INSERT INTO workspace_agent_runs
      (workspace_id, conversation_id, requested_by, idempotency_key, status,
       error_code, attempt_count, max_attempts, finished_at, created_at, updated_at)
     VALUES ($1, $2, $3, $4, 'failed', 'workflow_dispatch_attempts_exhausted',
       0, 3, now(), now() - interval '2 days', now())
     RETURNING id`,
    [workspaceId, conversation.rows[0].id, userId, randomUUID()],
  );
  const runId = Number(run.rows[0].id);
  await pool.query(
    `INSERT INTO workspace_agent_outbox
      (workspace_id, run_id, event_type, available_at, attempt_count, completed_at, last_error)
     VALUES ($1, $2, 'agent.run.requested', now(), $3, now(), 'workflow_dispatch_attempts_exhausted')`,
    [workspaceId, runId, AGENT_WORKFLOW_DISPATCH_MAX_ATTEMPTS],
  );
  await pool.query(
    `INSERT INTO workspace_agent_run_events
      (workspace_id, run_id, sequence, event_type, payload)
     VALUES ($1, $2, 1, 'run.failed', '{"errorCode":"workflow_dispatch_attempts_exhausted"}'::jsonb)`,
    [workspaceId, runId],
  );
  return { userId, workspaceId, runId };
}

async function destroyFixture(fixture: Fixture) {
  await pool.query("DELETE FROM workspaces WHERE id = $1", [fixture.workspaceId]);
  await pool.query('DELETE FROM "user" WHERE id = $1', [fixture.userId]);
}

integration("agent Workflow dispatch recovery PostgreSQL integration", () => {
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

  it("reopens the exhausted outbox with one audit event under concurrent duplicate operator requests", async () => {
    const fixture = await createFixture("concurrent");
    fixtures.push(fixture);
    const idempotencyKey = `operator-recovery:${randomUUID()}`;
    const input = {
      workspaceId: fixture.workspaceId,
      actorUserId: fixture.userId,
      runId: fixture.runId,
      idempotencyKey,
    };

    const [first, second] = await Promise.all([
      recoverExhaustedAgentWorkflowDispatch(input, database),
      recoverExhaustedAgentWorkflowDispatch(input, database),
    ]);

    const results = [first, second];
    expect(results.filter((result) => !("error" in result && result.error))).toHaveLength(2);
    expect(results.filter((result) => !("error" in result) && !result.replayed)).toHaveLength(1);
    expect(results.filter((result) => !("error" in result) && result.replayed)).toHaveLength(1);
    expect(results.every((result) => !("error" in result))).toBe(true);

    const state = await pool.query(
      `SELECT run.status, run.error_code, run.finished_at,
              outbox.completed_at, outbox.claimed_at, outbox.claim_token,
              outbox.attempt_count, outbox.last_error
       FROM workspace_agent_runs run
       INNER JOIN workspace_agent_outbox outbox
         ON outbox.workspace_id = run.workspace_id AND outbox.run_id = run.id
       WHERE run.workspace_id = $1 AND run.id = $2`,
      [fixture.workspaceId, fixture.runId],
    );
    expect(state.rows[0]).toMatchObject({
      status: "queued",
      error_code: null,
      completed_at: null,
      claimed_at: null,
      claim_token: null,
      attempt_count: 0,
      last_error: null,
    });
    expect(state.rows[0].finished_at).toBeNull();

    const audit = await pool.query(
      `SELECT count(*)::int AS count, metadata
       FROM activity_events
       WHERE workspace_id = $1 AND entity_type = 'agent_run' AND entity_id = $2
         AND event_type = 'agent.run.dispatch_recovery_requested'
       GROUP BY metadata`,
      [fixture.workspaceId, String(fixture.runId)],
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].count).toBe(1);
    expect(audit.rows[0].metadata).toMatchObject({
      idempotencyKey,
      previousDispatchAttempts: AGENT_WORKFLOW_DISPATCH_MAX_ATTEMPTS,
      executionReplay: "deterministic_hook_reuse",
    });

    const duplicate = await recoverExhaustedAgentWorkflowDispatch(input, database);
    expect(duplicate).toMatchObject({ runId: fixture.runId, status: "queued", replayed: true });
    const differentKey = await recoverExhaustedAgentWorkflowDispatch({
      ...input,
      idempotencyKey: `operator-recovery:${randomUUID()}`,
    }, database);
    expect(differentKey).toEqual({ error: "not_recoverable" });

    await pool.query(
      `UPDATE workspace_agent_runs
       SET status = 'failed', error_code = 'workflow_dispatch_attempts_exhausted', finished_at = now()
       WHERE workspace_id = $1 AND id = $2`,
      [fixture.workspaceId, fixture.runId],
    );
    await pool.query(
      `UPDATE workspace_agent_outbox
       SET completed_at = now(), attempt_count = $2, last_error = 'workflow_dispatch_attempts_exhausted'
       WHERE workspace_id = $1 AND run_id = $3`,
      [fixture.workspaceId, AGENT_WORKFLOW_DISPATCH_MAX_ATTEMPTS, fixture.runId],
    );
    const secondOperatorRecovery = await recoverExhaustedAgentWorkflowDispatch({
      ...input,
      idempotencyKey: `second-recovery:${randomUUID()}`,
    }, database);
    expect(secondOperatorRecovery).toEqual({ error: "not_recoverable" });

    await pool.query(
      `UPDATE workspace_agent_runs
       SET status = 'succeeded', error_code = NULL, result_summary = 'Validated task result',
           workflow_run_id = 'wrun-recovery-observed', workflow_status_check_result = 'completed',
           finished_at = now()
       WHERE workspace_id = $1 AND id = $2`,
      [fixture.workspaceId, fixture.runId],
    );
    const persistedAudit = await pool.query(
      `SELECT created_at, actor_name_snapshot, metadata
       FROM activity_events
       WHERE workspace_id = $1 AND entity_type = 'agent_run' AND entity_id = $2
         AND event_type = 'agent.run.dispatch_recovery_requested'
       ORDER BY created_at ASC`,
      [fixture.workspaceId, String(fixture.runId)],
    );
    const persistedRun = await pool.query(
      `SELECT status, finished_at, error_code, result_summary, workflow_run_id, workflow_status_check_result
       FROM workspace_agent_runs WHERE workspace_id = $1 AND id = $2`,
      [fixture.workspaceId, fixture.runId],
    );
    const history = deriveAgentWorkflowRecoveryHistory({
      events: persistedAudit.rows.map((event) => ({
        createdAt: event.created_at,
        actorNameSnapshot: event.actor_name_snapshot,
        metadata: event.metadata,
      })),
      run: {
        status: persistedRun.rows[0].status,
        finishedAt: persistedRun.rows[0].finished_at,
        errorCode: persistedRun.rows[0].error_code,
        resultSummary: persistedRun.rows[0].result_summary,
        workflowRunId: persistedRun.rows[0].workflow_run_id,
        providerObservation: persistedRun.rows[0].workflow_status_check_result,
      },
    });
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      previousDispatchAttempts: AGENT_WORKFLOW_DISPATCH_MAX_ATTEMPTS,
      executionReplay: "deterministic_hook_reuse",
      currentOutcome: "succeeded",
      resultSummary: "Validated task result",
      workflowRunId: "wrun-recovery-observed",
      providerObservation: "completed",
    });
  });

  it("rejects expired hook-retention windows and already-linked Workflows", async () => {
    const expired = await createFixture("expired-window");
    fixtures.push(expired);
    await pool.query(
      "UPDATE workspace_agent_runs SET created_at = now() - interval '28 days' WHERE id = $1",
      [expired.runId],
    );
    const expiredResult = await recoverExhaustedAgentWorkflowDispatch({
      workspaceId: expired.workspaceId,
      actorUserId: expired.userId,
      runId: expired.runId,
      idempotencyKey: `expired-window:${randomUUID()}`,
    }, database);
    expect(expiredResult).toEqual({ error: "not_recoverable" });

    const linked = await createFixture("linked-workflow");
    fixtures.push(linked);
    await pool.query(
      "UPDATE workspace_agent_runs SET workflow_run_id = $3 WHERE workspace_id = $1 AND id = $2",
      [linked.workspaceId, linked.runId, `wrun_${randomUUID()}`],
    );
    const linkedResult = await recoverExhaustedAgentWorkflowDispatch({
      workspaceId: linked.workspaceId,
      actorUserId: linked.userId,
      runId: linked.runId,
      idempotencyKey: `linked-workflow:${randomUUID()}`,
    }, database);
    expect(linkedResult).toEqual({ error: "not_recoverable" });
  });

  it("rejects a live outbox claim and cross-workspace run identifiers", async () => {
    const fixture = await createFixture("claimed");
    fixtures.push(fixture);
    await pool.query(
      "UPDATE workspace_agent_outbox SET claimed_at = now(), claim_token = $2 WHERE run_id = $1",
      [fixture.runId, randomUUID()],
    );
    const claimedResult = await recoverExhaustedAgentWorkflowDispatch({
      workspaceId: fixture.workspaceId,
      actorUserId: fixture.userId,
      runId: fixture.runId,
      idempotencyKey: `claimed-outbox:${randomUUID()}`,
    }, database);
    expect(claimedResult).toEqual({ error: "outbox_not_recoverable" });

    const other = await createFixture("foreign-scope");
    fixtures.push(other);
    const foreignResult = await recoverExhaustedAgentWorkflowDispatch({
      workspaceId: other.workspaceId,
      actorUserId: other.userId,
      runId: fixture.runId,
      idempotencyKey: `foreign-run:${randomUUID()}`,
    }, database);
    expect(foreignResult).toEqual({ error: "not_found" });
  });
});
