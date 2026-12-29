import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import * as schema from "@/lib/db/schema";
import { getDb } from "@/lib/db";
import { reconcileAutomationWorkflowLifecycles } from "./automation-workflow-lifecycle";

vi.mock("server-only", () => ({}));

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;
let database: ReturnType<typeof getDb>;

type Fixture = {
  userId: string;
  workspaceId: number;
  runId: number;
  workflowRunId: string;
};

async function createFixture(label: string): Promise<Fixture> {
  const userId = `workflow_lifecycle_it_${randomUUID().replaceAll("-", "")}`;
  await pool.query('INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)', [
    userId, `Workflow lifecycle ${label}`, `${userId}@example.test`,
  ]);
  const workspace = await pool.query(
    "INSERT INTO workspaces (name, slug, owner_user_id) VALUES ($1, $2, $3) RETURNING id",
    [`Workflow lifecycle ${label}`, `workflow-lifecycle-${randomUUID()}`, userId],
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
    [automationId, workspaceId, userId, `Workflow lifecycle ${label}`],
  );
  const conversation = await pool.query(
    `INSERT INTO workspace_agent_conversations (workspace_id, created_by, title)
     VALUES ($1, $2, $3) RETURNING id`,
    [workspaceId, userId, `Workflow lifecycle ${label}`],
  );
  const workflowRunId = `wrun_lifecycle_${randomUUID().replaceAll("-", "")}`;
  const run = await pool.query(
    `INSERT INTO workspace_agent_runs
      (workspace_id, conversation_id, requested_by, idempotency_key, status,
       workflow_run_id, input_snapshot, started_at, updated_at, lease_owner,
       lease_token, lease_expires_at)
     VALUES ($1, $2, $3, $4, 'running', $5, '{}'::jsonb,
       now() - interval '3 minutes', now() - interval '2 minutes',
       'agent-workflow', $6, now() - interval '1 second')
     RETURNING id`,
    [workspaceId, conversation.rows[0].id, userId, `workflow-lifecycle:${randomUUID()}`, workflowRunId, randomUUID()],
  );
  const runId = Number(run.rows[0].id);
  await pool.query(
    `INSERT INTO workspace_automation_runs
      (workspace_id, automation_id, agent_run_id, version, idempotency_key, snapshot, requested_by)
     VALUES ($1, $2, $3, 1, $4, '{}'::jsonb, $5)`,
    [workspaceId, automationId, runId, `automation-run:${randomUUID()}`, userId],
  );
  await pool.query(
    `INSERT INTO workspace_agent_outbox (workspace_id, run_id, event_type, payload)
     VALUES ($1, $2, 'agent.run.requested', '{}'::jsonb)`,
    [workspaceId, runId],
  );
  return { userId, workspaceId, runId, workflowRunId };
}

async function destroyFixture(fixture: Fixture) {
  await pool.query("DELETE FROM workspaces WHERE id = $1", [fixture.workspaceId]);
  await pool.query('DELETE FROM "user" WHERE id = $1', [fixture.userId]);
}

integration("automation workflow provider lifecycle reconciliation PostgreSQL integration", () => {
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

  it("settles a locally active agent run when the provider reports completion and emits one lifecycle event", async () => {
    const fixture = await createFixture("completed");
    fixtures.push(fixture);
    const lookup = vi.fn(async () => ({ status: "completed", returnValue: { processed: true, status: "succeeded" } }));

    const result = await reconcileAutomationWorkflowLifecycles({ database, lookup });

    expect(result).toMatchObject({ inspected: 1, completed: 1, failed: 0 });
    const run = await pool.query(
      "SELECT status, error_code, lease_token, lease_expires_at IS NULL AS lease_cleared FROM workspace_agent_runs WHERE id = $1",
      [fixture.runId],
    );
    expect(run.rows[0]).toEqual({
      status: "succeeded",
      error_code: null,
      lease_token: null,
      lease_cleared: true,
    });
    const outbox = await pool.query(
      "SELECT completed_at IS NOT NULL AS completed, claim_token, last_error FROM workspace_agent_outbox WHERE workspace_id = $1 AND run_id = $2",
      [fixture.workspaceId, fixture.runId],
    );
    expect(outbox.rows[0]).toEqual({
      completed: true,
      claim_token: "workflow-provider-reconciliation",
      last_error: null,
    });
    const events = await pool.query(
      "SELECT event_type, payload->>'source' AS source, payload->>'providerStatus' AS provider_status, payload->>'agentStatus' AS agent_status FROM workspace_agent_run_events WHERE workspace_id = $1 AND run_id = $2",
      [fixture.workspaceId, fixture.runId],
    );
    expect(events.rows).toEqual([{
      event_type: "run.succeeded",
      source: "workflow_provider_reconciliation",
      provider_status: "completed",
      agent_status: "succeeded",
    }]);
    const activity = await pool.query(
      "SELECT count(*)::int AS count FROM activity_events WHERE workspace_id = $1 AND entity_type = 'agent_run' AND entity_id = $2 AND event_type = 'agent.run.succeeded'",
      [fixture.workspaceId, String(fixture.runId)],
    );
    expect(activity.rows[0].count).toBe(1);
    const signals = await pool.query(
      "SELECT count(*)::int AS count FROM workspace_automation_signals WHERE workspace_id = $1 AND trigger_id = 'agent.lifecycle' AND event_type = 'agent.run.succeeded'",
      [fixture.workspaceId],
    );
    expect(signals.rows[0].count).toBe(1);

    const repeated = await reconcileAutomationWorkflowLifecycles({ database, lookup });
    expect(repeated.inspected).toBe(0);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("does not let an older terminal Workflow revoke a replacement execution's active lease", async () => {
    const fixture = await createFixture("active-replacement-lease");
    fixtures.push(fixture);
    await pool.query("UPDATE workspace_agent_runs SET lease_expires_at = now() + interval '3 minutes' WHERE id = $1", [
      fixture.runId,
    ]);

    const result = await reconcileAutomationWorkflowLifecycles({
      database,
      lookup: async () => ({ status: "failed" }),
    });

    expect(result).toMatchObject({ inspected: 1, failed: 0, unchanged: 1 });
    const run = await pool.query(
      "SELECT status, lease_token, lease_expires_at > now() AS lease_active, workflow_status_check_result FROM workspace_agent_runs WHERE id = $1",
      [fixture.runId],
    );
    expect(run.rows[0]).toMatchObject({
      status: "running",
      lease_active: true,
      workflow_status_check_result: "failed",
    });
    expect(run.rows[0].lease_token).not.toBeNull();
    const events = await pool.query(
      "SELECT count(*)::int AS count FROM workspace_agent_run_events WHERE workspace_id = $1 AND run_id = $2 AND event_type IN ('run.failed', 'run.succeeded', 'run.cancelled')",
      [fixture.workspaceId, fixture.runId],
    );
    expect(events.rows[0].count).toBe(0);
  });

  it("reconciles ordinary agent runs that are not linked to an automation record", async () => {
    const fixture = await createFixture("ordinary-agent-run");
    fixtures.push(fixture);
    await pool.query("DELETE FROM workspace_automation_runs WHERE workspace_id = $1 AND agent_run_id = $2", [
      fixture.workspaceId, fixture.runId,
    ]);

    const result = await reconcileAutomationWorkflowLifecycles({
      database,
      lookup: async () => ({ status: "failed" }),
    });

    expect(result).toMatchObject({ inspected: 1, failed: 1, completed: 0 });
    const run = await pool.query("SELECT status, error_code FROM workspace_agent_runs WHERE id = $1", [fixture.runId]);
    expect(run.rows[0]).toEqual({ status: "failed", error_code: "workflow_provider_failed" });
  });

  it("settles provider failures without inventing provider error details", async () => {
    const fixture = await createFixture("failed");
    fixtures.push(fixture);

    const result = await reconcileAutomationWorkflowLifecycles({
      database,
      lookup: async () => ({ status: "failed" }),
    });

    expect(result).toMatchObject({ inspected: 1, failed: 1, completed: 0, cancelled: 0 });
    const run = await pool.query(
      "SELECT status, error_code, finished_at IS NOT NULL AS finished FROM workspace_agent_runs WHERE id = $1",
      [fixture.runId],
    );
    expect(run.rows[0]).toEqual({
      status: "failed",
      error_code: "workflow_provider_failed",
      finished: true,
    });
    const outbox = await pool.query(
      "SELECT completed_at IS NOT NULL AS completed, last_error FROM workspace_agent_outbox WHERE workspace_id = $1 AND run_id = $2",
      [fixture.workspaceId, fixture.runId],
    );
    expect(outbox.rows[0]).toEqual({ completed: true, last_error: "workflow_provider_failed" });
    const event = await pool.query(
      "SELECT event_type, payload->>'errorCode' AS error_code FROM workspace_agent_run_events WHERE workspace_id = $1 AND run_id = $2",
      [fixture.workspaceId, fixture.runId],
    );
    expect(event.rows[0]).toEqual({ event_type: "run.failed", error_code: "workflow_provider_failed" });
  });

  it.each([
    ["provider outage", "unavailable", "unavailable"],
    ["missing provider run", "not_found", "notFound"],
    ["expired provider data", "expired", "expired"],
    ["unknown provider state", "unknown", "unknown"],
    ["still running", "running", "unchanged"],
    ["completed orchestration without terminal agent result", "completed", "unchanged"],
  ] as const)("does not mutate local state for %s", async (_label, providerStatus, counter) => {
    const fixture = await createFixture(`nonterminal-${counter}`);
    fixtures.push(fixture);

    const result = await reconcileAutomationWorkflowLifecycles({
      database,
      lookup: async () => {
        if (providerStatus === "unavailable") throw new Error("provider gateway timeout");
        if (providerStatus === "not_found") {
          const error = new Error("Workflow run not found");
          error.name = "WorkflowRunNotFoundError";
          throw error;
        }
        if (providerStatus === "expired") {
          const error = new Error("Run data expired");
          error.name = "RunExpiredError";
          throw error;
        }
        return { status: providerStatus === "unknown" ? "paused" : providerStatus };
      },
    });

    expect(result[counter]).toBe(1);
    const run = await pool.query(
      "SELECT status, error_code, lease_token, workflow_status_check_result, workflow_status_checked_at IS NOT NULL AS inspected FROM workspace_agent_runs WHERE id = $1",
      [fixture.runId],
    );
    expect(run.rows[0]).toMatchObject({
      status: "running",
      error_code: null,
      workflow_status_check_result: providerStatus === "completed" ? "completed_without_agent_result" : providerStatus,
      inspected: true,
    });
    expect(run.rows[0].lease_token).not.toBeNull();
  });

  it("reconciles an explicit cancelled agent result without reporting success", async () => {
    const fixture = await createFixture("cancelled");
    fixtures.push(fixture);

    const result = await reconcileAutomationWorkflowLifecycles({
      database,
      lookup: async () => ({ status: "completed", returnValue: { processed: true, status: "cancelled" } }),
    });

    expect(result).toMatchObject({ inspected: 1, cancelled: 1, completed: 0, failed: 0 });
    const run = await pool.query(
      "SELECT status, error_code FROM workspace_agent_runs WHERE id = $1",
      [fixture.runId],
    );
    expect(run.rows[0]).toEqual({ status: "cancelled", error_code: null });
    const event = await pool.query(
      "SELECT event_type, payload->>'providerStatus' AS provider_status, payload->>'agentStatus' AS agent_status FROM workspace_agent_run_events WHERE workspace_id = $1 AND run_id = $2",
      [fixture.workspaceId, fixture.runId],
    );
    expect(event.rows).toEqual([{
      event_type: "run.cancelled",
      provider_status: "completed",
      agent_status: "cancelled",
    }]);
  });

  it("rotates through the backlog instead of repeatedly selecting the same active workflows", async () => {
    const backlog = await Promise.all(
      Array.from({ length: 5 }, (_, index) => createFixture(`fairness-${index}`)),
    );
    fixtures.push(...backlog);
    const lookup = vi.fn(async () => ({ status: "running" }));

    const first = await reconcileAutomationWorkflowLifecycles({ database, lookup, limit: 3 });
    const second = await reconcileAutomationWorkflowLifecycles({ database, lookup, limit: 3 });

    expect(first).toMatchObject({ inspected: 3, unchanged: 3 });
    expect(second).toMatchObject({ inspected: 2, unchanged: 2 });
    expect(lookup).toHaveBeenCalledTimes(5);

    const checked = await pool.query(
      "SELECT count(*)::int AS count FROM workspace_agent_runs WHERE id = ANY($1::bigint[]) AND workflow_status_checked_at IS NOT NULL",
      [backlog.map((fixture) => fixture.runId)],
    );
    expect(checked.rows[0].count).toBe(5);
  });

  it("backs off repeated provider checks without changing execution timestamps", async () => {
    const fixture = await createFixture("provider-backoff");
    fixtures.push(fixture);
    const lookup = vi.fn(async () => {
      throw new Error("provider gateway timeout");
    });
    const initial = await pool.query(
      "SELECT updated_at FROM workspace_agent_runs WHERE id = $1",
      [fixture.runId],
    );

    const first = await reconcileAutomationWorkflowLifecycles({ database, lookup });
    const second = await reconcileAutomationWorkflowLifecycles({ database, lookup });
    expect(first).toMatchObject({ inspected: 1, unavailable: 1 });
    expect(second.inspected).toBe(0);
    expect(lookup).toHaveBeenCalledTimes(1);

    await pool.query(
      "UPDATE workspace_agent_runs SET workflow_status_checked_at = now() - interval '61 seconds' WHERE id = $1",
      [fixture.runId],
    );
    const third = await reconcileAutomationWorkflowLifecycles({ database, lookup });
    expect(third).toMatchObject({ inspected: 1, unavailable: 1 });
    expect(lookup).toHaveBeenCalledTimes(2);

    const run = await pool.query(
      "SELECT status, updated_at, workflow_status_checked_at FROM workspace_agent_runs WHERE id = $1",
      [fixture.runId],
    );
    expect(run.rows[0].status).toBe("running");
    expect(run.rows[0].updated_at).toEqual(initial.rows[0].updated_at);
    expect(new Date(run.rows[0].workflow_status_checked_at).getTime())
      .toBeGreaterThan(new Date(run.rows[0].updated_at).getTime());
  });

  it("serializes concurrent terminal observations into one local transition", async () => {
    const fixture = await createFixture("concurrent");
    fixtures.push(fixture);
    const lookup = vi.fn(async () => ({ status: "completed", returnValue: { processed: true, status: "succeeded" } }));

    const results = await Promise.all([
      reconcileAutomationWorkflowLifecycles({ database, lookup }),
      reconcileAutomationWorkflowLifecycles({ database, lookup }),
    ]);

    expect(results.reduce((sum, item) => sum + item.completed, 0)).toBe(1);
    expect(results.reduce((sum, item) => sum + item.inspected, 0)).toBe(1);
    expect(lookup).toHaveBeenCalledOnce();
    const events = await pool.query(
      "SELECT count(*)::int AS count FROM workspace_agent_run_events WHERE workspace_id = $1 AND run_id = $2 AND event_type = 'run.succeeded'",
      [fixture.workspaceId, fixture.runId],
    );
    expect(events.rows[0].count).toBe(1);
  });
});
