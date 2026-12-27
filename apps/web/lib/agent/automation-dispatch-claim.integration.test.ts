import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { claimAutomationDispatchBatch } from "./automation-dispatch-claim";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;

type Fixture = { userId: string; workspaceId: number };

async function createWorkspace(label: string): Promise<Fixture> {
  const userId = `dispatch_claim_${randomUUID().replaceAll("-", "")}`;
  await pool.query(
    'INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)',
    [userId, "Dispatch Claim Integration", `${userId}@example.test`],
  );
  const workspace = await pool.query(
    "INSERT INTO workspaces (name, slug, owner_user_id) VALUES ($1, $2, $3) RETURNING id",
    [label, `dispatch-claim-${randomUUID()}`, userId],
  );
  const workspaceId = Number(workspace.rows[0].id);
  await pool.query(
    "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
    [workspaceId, userId],
  );
  return { userId, workspaceId };
}

async function createAutomation(fixture: Fixture) {
  const result = await pool.query(
    `INSERT INTO workspace_automations
      (workspace_id, created_by, name, status, trigger_type, autonomy, current_version)
     VALUES ($1, $2, 'Dispatch claim integration', 'active', 'internal_event', 'observe', 1)
     RETURNING id`,
    [fixture.workspaceId, fixture.userId],
  );
  return String(result.rows[0].id);
}

async function createDispatch(
  fixture: Fixture,
  automationId: string,
  options: { status?: "queued" | "claimed"; availableInMs?: number } = {},
) {
  const signal = await pool.query(
    `INSERT INTO workspace_automation_signals
      (workspace_id, automation_id, trigger_id, trigger_type, event_type, source_id,
       occurred_at, deduplication_key, payload)
     VALUES ($1, $2, 'integration.test', 'internal_event', 'dispatch.test', $3,
       now(), $4, '{}'::jsonb)
     RETURNING id`,
    [fixture.workspaceId, automationId, randomUUID(), `signal:${randomUUID()}`],
  );
  const status = options.status ?? "queued";
  const availableInMs = options.availableInMs ?? -1_000;
  const oldToken = status === "claimed" ? randomUUID() : null;
  const dispatch = await pool.query(
    `INSERT INTO workspace_automation_dispatches
      (workspace_id, signal_id, automation_id, automation_version, idempotency_key,
       definition_snapshot, status, available_at, claimed_at, claim_token, attempt_count)
     VALUES ($1, $2, $3, 1, $4, '{}'::jsonb, $5,
       now() + ($6::int * interval '1 millisecond'),
       CASE WHEN $5 = 'claimed' THEN now() - interval '10 minutes' ELSE NULL END,
       $7, CASE WHEN $5 = 'claimed' THEN 1 ELSE 0 END)
     RETURNING id`,
    [
      fixture.workspaceId,
      signal.rows[0].id,
      automationId,
      `dispatch:${randomUUID()}`,
      status,
      availableInMs,
      oldToken,
    ],
  );
  return { id: Number(dispatch.rows[0].id), oldToken };
}

integration("automation dispatch claim PostgreSQL integration", () => {
  const fixtures: Fixture[] = [];

  beforeAll(() => {
    pool = new Pool({ connectionString: databaseUrl, max: 8 });
  });

  afterEach(async () => {
    while (fixtures.length) {
      const fixture = fixtures.pop();
      if (!fixture) continue;
      await pool.query("DELETE FROM workspace_automation_dispatch_attempts WHERE workspace_id = $1", [fixture.workspaceId]);
      await pool.query("DELETE FROM workspaces WHERE id = $1", [fixture.workspaceId]);
      await pool.query('DELETE FROM "user" WHERE id = $1', [fixture.userId]);
    }
  });

  afterAll(async () => {
    await pool.end();
  });

  it("reclaims an expired dispatch lease and fences the previous worker token", async () => {
    const fixture = await createWorkspace("Expired dispatch lease");
    fixtures.push(fixture);
    const automationId = await createAutomation(fixture);
    const expired = await createDispatch(fixture, automationId, {
      status: "claimed",
    });
    if (!expired.oldToken) throw new Error("integration_old_claim_token_missing");
    await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token, status, started_at)
       VALUES ($1, $2, 1, 1, $3, 'started', now() - interval '40 days')`,
      [fixture.workspaceId, expired.id, expired.oldToken],
    );

    const [replacement] = await claimAutomationDispatchBatch(1, [fixture.workspaceId]);
    if (!replacement) throw new Error("integration_dispatch_reclaim_missing");
    expect(replacement).toMatchObject({
      id: expired.id,
      workspaceId: fixture.workspaceId,
      attemptCount: 2,
    });
    expect(replacement.claimToken).not.toBe(expired.oldToken);
    const abandonedAttempt = await pool.query(
      `SELECT status, duration_ms, pg_typeof(duration_ms)::text AS duration_type
       FROM workspace_automation_dispatch_attempts
       WHERE workspace_id = $1 AND dispatch_id = $2 AND claim_token = $3`,
      [fixture.workspaceId, expired.id, expired.oldToken],
    );
    expect(abandonedAttempt.rows[0].status).toBe("abandoned");
    expect(abandonedAttempt.rows[0].duration_type).toBe("bigint");
    expect(Number(abandonedAttempt.rows[0].duration_ms)).toBeGreaterThan(2_147_483_647);

    const staleCompletion = await pool.query(
      `UPDATE workspace_automation_dispatches
       SET status = 'dispatched', dispatched_at = now()
       WHERE id = $1 AND status = 'claimed' AND claim_token = $2`,
      [expired.id, expired.oldToken],
    );
    expect(staleCompletion.rowCount).toBe(0);

    const currentCompletion = await pool.query(
      `UPDATE workspace_automation_dispatches
       SET status = 'dispatched', dispatched_at = now(), claim_token = NULL, claimed_at = NULL
       WHERE id = $1 AND status = 'claimed' AND claim_token = $2`,
      [expired.id, replacement.claimToken],
    );
    expect(currentCompletion.rowCount).toBe(1);
  });

  it("dead-letters an expired lease at the retry cap and closes its final attempt", async () => {
    const fixture = await createWorkspace("Dispatch retry cap after lease expiry");
    fixtures.push(fixture);
    const automationId = await createAutomation(fixture);
    const expired = await createDispatch(fixture, automationId, { status: "claimed" });
    if (!expired.oldToken) throw new Error("integration_old_claim_token_missing");
    await pool.query(
      "UPDATE workspace_automation_dispatches SET attempt_count = max_attempts WHERE id = $1",
      [expired.id],
    );
    await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token, status, started_at)
       VALUES ($1, $2, 5, 5, $3, 'started', now() - interval '10 minutes')`,
      [fixture.workspaceId, expired.id, expired.oldToken],
    );

    const claimed = await claimAutomationDispatchBatch(1, [fixture.workspaceId]);
    expect(claimed).toHaveLength(0);

    const dispatch = await pool.query(
      `SELECT status, claim_token, claimed_at, dead_lettered_at IS NOT NULL AS dead_lettered,
              last_error_code
       FROM workspace_automation_dispatches WHERE id = $1`,
      [expired.id],
    );
    expect(dispatch.rows[0]).toEqual({
      status: "dead_lettered",
      claim_token: null,
      claimed_at: null,
      dead_lettered: true,
      last_error_code: "dispatch_max_attempts_exhausted_after_lease_expiry",
    });
    const attempts = await pool.query(
      `SELECT status, error_code, completed_at IS NOT NULL AS completed,
              duration_ms >= 600000 AS duration_recorded
       FROM workspace_automation_dispatch_attempts
       WHERE workspace_id = $1 AND dispatch_id = $2`,
      [fixture.workspaceId, expired.id],
    );
    expect(attempts.rows).toEqual([{
      status: "dead_lettered",
      error_code: "dispatch_max_attempts_exhausted_after_lease_expiry",
      completed: true,
      duration_recorded: true,
    }]);
  });

  it("preserves an expired retry-capped lease when its started attempt is linked to an agent run", async () => {
    const fixture = await createWorkspace("Dispatch retry cap with ambiguous workflow handoff");
    fixtures.push(fixture);
    const automationId = await createAutomation(fixture);
    const expired = await createDispatch(fixture, automationId, { status: "claimed" });
    if (!expired.oldToken) throw new Error("integration_old_claim_token_missing");
    const conversation = await pool.query(
      `INSERT INTO workspace_agent_conversations (workspace_id, created_by, title)
       VALUES ($1, $2, 'Retry-capped handoff integration') RETURNING id`,
      [fixture.workspaceId, fixture.userId],
    );
    const agentRun = await pool.query(
      `INSERT INTO workspace_agent_runs
        (workspace_id, conversation_id, requested_by, idempotency_key, status, input_snapshot)
       VALUES ($1, $2, $3, $4, 'running', '{}'::jsonb)
       RETURNING id`,
      [fixture.workspaceId, conversation.rows[0].id, fixture.userId, `handoff:${randomUUID()}`],
    );
    const agentRunId = Number(agentRun.rows[0].id);
    await pool.query(
      "UPDATE workspace_automation_dispatches SET attempt_count = max_attempts WHERE id = $1",
      [expired.id],
    );
    await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token,
         status, started_at, agent_run_id)
       SELECT $1, $2, max_attempts, max_attempts, $3, 'started', now() - interval '10 minutes', $4
       FROM workspace_automation_dispatches WHERE id = $2`,
      [fixture.workspaceId, expired.id, expired.oldToken, agentRunId],
    );

    const claimed = await claimAutomationDispatchBatch(1, [fixture.workspaceId]);
    expect(claimed).toHaveLength(0);

    const dispatch = await pool.query(
      `SELECT status, claim_token, claimed_at <= now() - interval '5 minutes' AS lease_expired,
              dead_lettered_at IS NOT NULL AS dead_lettered, last_error_code
       FROM workspace_automation_dispatches WHERE id = $1`,
      [expired.id],
    );
    expect(dispatch.rows[0]).toEqual({
      status: "claimed",
      claim_token: expired.oldToken,
      lease_expired: true,
      dead_lettered: false,
      last_error_code: null,
    });
    const attempt = await pool.query(
      `SELECT status, agent_run_id::integer AS agent_run_id, workflow_run_id, completed_at
       FROM workspace_automation_dispatch_attempts
       WHERE workspace_id = $1 AND dispatch_id = $2 AND claim_token = $3`,
      [fixture.workspaceId, expired.id, expired.oldToken],
    );
    expect(attempt.rows[0]).toEqual({
      status: "started",
      agent_run_id: agentRunId,
      workflow_run_id: null,
      completed_at: null,
    });
  });

  it("claims concurrent multi-workspace batches without advisory-lock order deadlocks", async () => {
    const first = await createWorkspace("Concurrent claim workspace one");
    const second = await createWorkspace("Concurrent claim workspace two");
    fixtures.push(first, second);
    const firstAutomation = await createAutomation(first);
    const secondAutomation = await createAutomation(second);
    const dispatches = [
      await createDispatch(first, firstAutomation),
      await createDispatch(first, firstAutomation),
      await createDispatch(second, secondAutomation),
      await createDispatch(second, secondAutomation),
    ];

    const workspaceIds = [first.workspaceId, second.workspaceId];
    const [left, right] = await Promise.all([
      claimAutomationDispatchBatch(2, workspaceIds),
      claimAutomationDispatchBatch(2, workspaceIds),
    ]);
    const claimed = [...left, ...right];
    expect(claimed).toHaveLength(4);
    expect(new Set(claimed.map((item) => item.id))).toEqual(new Set(dispatches.map((item) => item.id)));
    expect(new Set(claimed.map((item) => item.workspaceId))).toEqual(new Set(workspaceIds));
    expect(new Set(claimed.map((item) => item.claimToken)).size).toBe(4);
  });

  it("allocates the first claim slot across workspaces before a second slot to a busy workspace", async () => {
    const busy = await createWorkspace("Busy dispatch workspace");
    const quiet = await createWorkspace("Quiet dispatch workspace");
    const unrelated = await createWorkspace("Unrelated queued workspace");
    fixtures.push(busy, quiet, unrelated);
    const busyAutomation = await createAutomation(busy);
    const quietAutomation = await createAutomation(quiet);
    const unrelatedAutomation = await createAutomation(unrelated);
    await createDispatch(busy, busyAutomation);
    await createDispatch(busy, busyAutomation);
    await createDispatch(quiet, quietAutomation);
    const unrelatedDispatch = await createDispatch(unrelated, unrelatedAutomation);

    const claimed = await claimAutomationDispatchBatch(2, [busy.workspaceId, quiet.workspaceId]);
    expect(claimed).toHaveLength(2);
    expect(new Set(claimed.map((item) => item.workspaceId))).toEqual(
      new Set([busy.workspaceId, quiet.workspaceId]),
    );
    expect(claimed.map((item) => item.id)).not.toContain(unrelatedDispatch.id);
    const unrelatedState = await pool.query(
      "SELECT status, claim_token FROM workspace_automation_dispatches WHERE id = $1",
      [unrelatedDispatch.id],
    );
    expect(unrelatedState.rows[0]).toEqual({ status: "queued", claim_token: null });
  });

  it("does not claim dispatches while workspace execution is paused", async () => {
    const fixture = await createWorkspace("Paused dispatch workspace");
    fixtures.push(fixture);
    const automationId = await createAutomation(fixture);
    const queued = await createDispatch(fixture, automationId);
    await pool.query(
      "UPDATE workspaces SET automation_execution_enabled = false WHERE id = $1",
      [fixture.workspaceId],
    );

    const claimed = await claimAutomationDispatchBatch(10, [fixture.workspaceId]);
    expect(claimed).toHaveLength(0);
    const persisted = await pool.query(
      "SELECT status, claim_token FROM workspace_automation_dispatches WHERE id = $1",
      [queued.id],
    );
    expect(persisted.rows[0]).toEqual({ status: "queued", claim_token: null });
  });

  it("does not bypass a queued dispatch retry backoff deadline", async () => {
    const fixture = await createWorkspace("Dispatch retry backoff");
    fixtures.push(fixture);
    const automationId = await createAutomation(fixture);
    const due = await createDispatch(fixture, automationId, { availableInMs: -1_000 });
    const delayed = await createDispatch(fixture, automationId, { availableInMs: 60_000 });

    const claimed = await claimAutomationDispatchBatch(10, [fixture.workspaceId]);
    expect(claimed.map((item) => item.id)).toContain(due.id);
    expect(claimed.map((item) => item.id)).not.toContain(delayed.id);
    const persisted = await pool.query(
      "SELECT status, claim_token FROM workspace_automation_dispatches WHERE id = $1",
      [delayed.id],
    );
    expect(persisted.rows[0]).toEqual({ status: "queued", claim_token: null });
  });
});
