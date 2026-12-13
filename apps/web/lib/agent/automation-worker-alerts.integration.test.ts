import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { reconcileAutomationWorkerAlerts } from "./automation-worker-alerts";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;
let fixture: { userId: string; workspaceId: number; destinationId: string } | null = null;
const workerRunIds: string[] = [];

async function createFixture() {
  const userId = `worker_alert_it_${randomUUID().replaceAll("-", "")}`;
  await pool.query(
    'INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)',
    [userId, "Worker Alert Integration", `${userId}@example.test`],
  );
  const workspace = await pool.query(
    "INSERT INTO workspaces (name, slug, owner_user_id) VALUES ($1, $2, $3) RETURNING id",
    ["Worker Alert Integration", `worker-alert-it-${randomUUID()}`, userId],
  );
  const workspaceId = Number(workspace.rows[0].id);
  const destinationId = randomUUID();
  await pool.query(
    `INSERT INTO workspace_notification_destinations
      (id, workspace_id, name, provider, endpoint_url, encrypted_secret, key_version, event_types, created_by)
     VALUES ($1, $2, 'Worker alert test', 'webhook', 'https://example.test/hook', $3, 'integration-test',
       ARRAY['automation.worker.alert.opened','automation.worker.alert.recovered']::text[], $4)`,
    [destinationId, workspaceId, Buffer.from("not-used-by-this-test"), userId],
  );
  return { userId, workspaceId, destinationId };
}

async function insertWorkerRun(status: "failed" | "succeeded") {
  const result = await pool.query(
    `INSERT INTO automation_worker_runs
      (invoked_by, status, started_at, completed_at, duration_ms, failed_stages)
     VALUES ('external_scheduler', $1, now(), now(), 1, $2::jsonb)
     RETURNING id`,
    [status, JSON.stringify(status === "failed" ? ["integration_failure"] : [])],
  );
  const id = String(result.rows[0].id);
  workerRunIds.push(id);
  return id;
}

async function runSweepForFixture() {
  if (!fixture) throw new Error("worker_alert_fixture_missing");
  await pool.query(
    "UPDATE automation_worker_alert_sweep_state SET last_workspace_id = $1 WHERE id = 1",
    [fixture.workspaceId - 1],
  );
  return reconcileAutomationWorkerAlerts();
}

integration("automation worker alerts PostgreSQL integration", () => {
  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    fixture = await createFixture();
  });

  afterEach(async () => {
    if (workerRunIds.length) {
      await pool.query("DELETE FROM automation_worker_runs WHERE id = ANY($1::uuid[])", [workerRunIds.splice(0)]);
    }
  });

  afterAll(async () => {
    if (fixture) {
      await pool.query("DELETE FROM workspaces WHERE id = $1", [fixture.workspaceId]);
      await pool.query('DELETE FROM "user" WHERE id = $1', [fixture.userId]);
    }
    await pool.end();
  });

  it("deduplicates an active alert and emits one recovery delivery after the condition clears", async () => {
    await insertWorkerRun("failed");

    const first = await runSweepForFixture();
    expect(first.workspacesChecked).toBeGreaterThan(0);
    const active = await pool.query(
      "SELECT id, status, occurrence_count FROM automation_worker_alerts WHERE workspace_id = $1 AND alert_key = 'worker_health'",
      [fixture!.workspaceId],
    );
    expect(active.rows).toHaveLength(1);
    expect(active.rows[0]).toMatchObject({ status: "active", occurrence_count: 1 });

    const opened = await pool.query(
      "SELECT count(*)::int AS count FROM workspace_notification_deliveries WHERE workspace_id = $1 AND event_type = 'automation.worker.alert.opened'",
      [fixture!.workspaceId],
    );
    expect(opened.rows[0].count).toBe(1);

    await runSweepForFixture();
    const stillActive = await pool.query(
      "SELECT occurrence_count FROM automation_worker_alerts WHERE workspace_id = $1 AND alert_key = 'worker_health'",
      [fixture!.workspaceId],
    );
    expect(stillActive.rows[0].occurrence_count).toBe(1);

    await insertWorkerRun("succeeded");
    await runSweepForFixture();
    const recovered = await pool.query(
      "SELECT status, resolved_at FROM automation_worker_alerts WHERE workspace_id = $1 AND alert_key = 'worker_health'",
      [fixture!.workspaceId],
    );
    expect(recovered.rows[0].status).toBe("resolved");
    expect(recovered.rows[0].resolved_at).not.toBeNull();

    const recoveryDelivery = await pool.query(
      "SELECT count(*)::int AS count FROM workspace_notification_deliveries WHERE workspace_id = $1 AND event_type = 'automation.worker.alert.recovered'",
      [fixture!.workspaceId],
    );
    expect(recoveryDelivery.rows[0].count).toBe(1);
  });
});
