import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;

type Fixture = { userId: string; workspaceId: number; automationIds: [string, string] };

async function createFixture(): Promise<Fixture> {
  const userId = `manual_run_it_${randomUUID().replaceAll("-", "")}`;
  await pool.query(
    'INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)',
    [userId, "Manual Run Idempotency Integration", `${userId}@example.test`],
  );
  const workspace = await pool.query(
    "INSERT INTO workspaces (name, slug, owner_user_id) VALUES ($1, $2, $3) RETURNING id",
    ["Manual run idempotency", `manual-run-it-${randomUUID()}`, userId],
  );
  const workspaceId = Number(workspace.rows[0].id);
  await pool.query(
    "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
    [workspaceId, userId],
  );
  const automationIds: string[] = [];
  for (const name of ["Manual automation one", "Manual automation two"]) {
    const result = await pool.query(
      `INSERT INTO workspace_automations
        (workspace_id, created_by, name, status, trigger_type, autonomy, current_version)
       VALUES ($1, $2, $3, 'active', 'manual', 'observe', 1)
       RETURNING id`,
      [workspaceId, userId, name],
    );
    automationIds.push(String(result.rows[0].id));
  }
  return { userId, workspaceId, automationIds: automationIds as [string, string] };
}

async function destroyFixture(fixture: Fixture) {
  await pool.query("DELETE FROM workspaces WHERE id = $1", [fixture.workspaceId]);
  await pool.query('DELETE FROM "user" WHERE id = $1', [fixture.userId]);
}

/**
 * Mirrors the durable portion of the manual-run route: serialize workspace
 * intake, perform the workspace + automation + key lookup, and persist the
 * signal/run records in one transaction. Workflow enqueueing deliberately
 * remains outside this transaction in the route.
 */
async function queueManualRun(
  client: PoolClient,
  fixture: Fixture,
  automationId: string,
  requestKey: string,
) {
  await client.query("BEGIN");
  try {
    await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [fixture.workspaceId]);
    const existing = await client.query(
      `SELECT id, agent_run_id
       FROM workspace_automation_runs
       WHERE workspace_id = $1 AND automation_id = $2 AND idempotency_key = $3
       LIMIT 1`,
      [fixture.workspaceId, automationId, requestKey],
    );
    if (existing.rowCount) {
      await client.query("COMMIT");
      return { duplicate: true, runId: Number(existing.rows[0].id), agentRunId: Number(existing.rows[0].agent_run_id) };
    }

    const signal = await client.query(
      `INSERT INTO workspace_automation_signals
        (workspace_id, automation_id, trigger_id, trigger_type, event_type, source_id,
         occurred_at, deduplication_key, provenance, payload, status)
       VALUES ($1, $2, $3, 'manual', 'automation.manual_requested', $4,
         now(), $5, 'internal', $6::jsonb, 'matched')
       RETURNING id`,
      [fixture.workspaceId, automationId, automationId, `user:${fixture.userId}`, requestKey,
        JSON.stringify({ automationId })],
    );
    const conversation = await client.query(
      `INSERT INTO workspace_agent_conversations (workspace_id, created_by, title)
       VALUES ($1, $2, $3) RETURNING id`,
      [fixture.workspaceId, fixture.userId, `Automation: ${automationId}`],
    );
    const agentRun = await client.query(
      `INSERT INTO workspace_agent_runs
        (workspace_id, conversation_id, requested_by, idempotency_key, input_snapshot)
       VALUES ($1, $2, $3, $4, '{}'::jsonb) RETURNING id`,
      [fixture.workspaceId, conversation.rows[0].id, fixture.userId, `manual:${automationId}:${requestKey}`],
    );
    const run = await client.query(
      `INSERT INTO workspace_automation_runs
        (workspace_id, automation_id, signal_id, agent_run_id, version, idempotency_key, snapshot, requested_by)
       VALUES ($1, $2, $3, $4, 1, $5, '{}'::jsonb, $6)
       RETURNING id, agent_run_id`,
      [fixture.workspaceId, automationId, signal.rows[0].id, agentRun.rows[0].id, requestKey, fixture.userId],
    );
    await client.query("COMMIT");
    return { duplicate: false, runId: Number(run.rows[0].id), agentRunId: Number(run.rows[0].agent_run_id) };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

integration("manual automation trigger idempotency PostgreSQL integration", () => {
  const fixtures: Fixture[] = [];

  beforeAll(() => {
    pool = new Pool({ connectionString: databaseUrl, max: 12 });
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

  it("serializes concurrent same-key requests into one signal, automation run and agent run", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const requestKey = `manual:${randomUUID()}`;
    const invoke = async () => {
      const client = await pool.connect();
      try {
        return await queueManualRun(client, fixture, fixture.automationIds[0], requestKey);
      } finally {
        client.release();
      }
    };

    const results = await Promise.all(Array.from({ length: 8 }, invoke));
    expect(results.filter((result) => !result.duplicate)).toHaveLength(1);
    expect(results.filter((result) => result.duplicate)).toHaveLength(7);
    expect(new Set(results.map((result) => result.runId)).size).toBe(1);
    expect(new Set(results.map((result) => result.agentRunId)).size).toBe(1);

    const persisted = await pool.query(
      `SELECT
         (SELECT count(*)::int FROM workspace_automation_signals
          WHERE workspace_id = $1 AND automation_id = $2 AND deduplication_key = $3) AS signals,
         (SELECT count(*)::int FROM workspace_automation_runs
          WHERE workspace_id = $1 AND automation_id = $2 AND idempotency_key = $3) AS automation_runs,
         (SELECT count(*)::int FROM workspace_agent_runs
          WHERE workspace_id = $1 AND id = $4) AS agent_runs`,
      [fixture.workspaceId, fixture.automationIds[0], requestKey, results[0].agentRunId],
    );
    expect(persisted.rows[0]).toEqual({ signals: 1, automation_runs: 1, agent_runs: 1 });
  });

  it("scopes identical idempotency keys to both workspace and automation", async () => {
    const first = await createFixture();
    const second = await createFixture();
    fixtures.push(first, second);
    const requestKey = `shared-key:${randomUUID()}`;

    const invoke = async (fixture: Fixture, automationId: string) => {
      const client = await pool.connect();
      try {
        return await queueManualRun(client, fixture, automationId, requestKey);
      } finally {
        client.release();
      }
    };

    const results = await Promise.all([
      invoke(first, first.automationIds[0]),
      invoke(first, first.automationIds[1]),
      invoke(second, second.automationIds[0]),
    ]);
    expect(results.every((result) => !result.duplicate)).toBe(true);
    expect(new Set(results.map((result) => result.runId)).size).toBe(3);

    const rows = await pool.query(
      `SELECT workspace_id, automation_id, idempotency_key
       FROM workspace_automation_runs
       WHERE idempotency_key = $1
       ORDER BY workspace_id, automation_id`,
      [requestKey],
    );
    expect(rows.rows).toHaveLength(3);
    expect(new Set(rows.rows.map((row) => Number(row.workspace_id)))).toEqual(
      new Set([first.workspaceId, second.workspaceId]),
    );
    expect(new Set(rows.rows.map((row) => row.automation_id))).toEqual(
      new Set([first.automationIds[0], first.automationIds[1], second.automationIds[0]]),
    );
  });

  it("rolls back signal and run creation together when the transaction fails", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const requestKey = `rollback:${randomUUID()}`;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SAVEPOINT before_expected_failure");
      await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [fixture.workspaceId]);
      await client.query(
        `INSERT INTO workspace_automation_signals
          (workspace_id, automation_id, trigger_id, trigger_type, event_type, source_id,
           occurred_at, deduplication_key, provenance, payload, status)
         VALUES ($1, $2, $3, 'manual', 'automation.manual_requested', $4,
           now(), $5, 'internal', '{}'::jsonb, 'matched')`,
        [fixture.workspaceId, fixture.automationIds[0], fixture.automationIds[0], `user:${fixture.userId}`, requestKey],
      );
      await expect(client.query(
        "INSERT INTO workspace_automation_runs (workspace_id, automation_id, version, idempotency_key, snapshot) VALUES ($1, $2, 1, $3, '{}'::jsonb)",
        [fixture.workspaceId, fixture.automationIds[0], requestKey],
      )).rejects.toThrow();
      await client.query("ROLLBACK TO SAVEPOINT before_expected_failure");
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }

    const persisted = await pool.query(
      `SELECT count(*)::int AS count
       FROM workspace_automation_signals
       WHERE workspace_id = $1 AND automation_id = $2 AND deduplication_key = $3`,
      [fixture.workspaceId, fixture.automationIds[0], requestKey],
    );
    expect(persisted.rows[0].count).toBe(0);
  });
});
