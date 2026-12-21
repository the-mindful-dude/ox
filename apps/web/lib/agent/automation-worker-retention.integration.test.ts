import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { pruneAutomationWorkerRuns } from "./automation-worker-retention";
import { getAutomationWorkerHealthSnapshot } from "./automation-worker-health-read-model";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;
const runIds: string[] = [];
const workspaceIds: number[] = [];
const userIds: string[] = [];

async function insertRetentionFixtures() {
  const expired = await pool.query(
    `INSERT INTO automation_worker_runs
      (invoked_by, status, started_at, completed_at, duration_ms)
     SELECT 'external_scheduler', 'succeeded', now() - interval '100 days',
       now() - interval '100 days', 1
     FROM generate_series(1, 503)
     RETURNING id`,
  );
  runIds.push(...expired.rows.map((row) => String(row.id)));

  const recent = await pool.query(
    `INSERT INTO automation_worker_runs
      (invoked_by, status, started_at, completed_at, duration_ms)
     VALUES ('external_scheduler', 'succeeded', now() - interval '1 day',
       now() - interval '1 day', 1)
     RETURNING id`,
  );
  runIds.push(String(recent.rows[0].id));

  const running = await pool.query(
    `INSERT INTO automation_worker_runs
      (invoked_by, status, started_at)
     VALUES ('external_scheduler', 'running', now() - interval '100 days')
     RETURNING id`,
  );
  runIds.push(String(running.rows[0].id));

  return {
    expiredIds: expired.rows.map((row) => String(row.id)),
    recentId: String(recent.rows[0].id),
    runningId: String(running.rows[0].id),
  };
}

integration("automation worker invocation retention PostgreSQL integration", () => {
  beforeAll(() => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
  });

  afterEach(async () => {
    if (workspaceIds.length) {
      await pool.query("DELETE FROM workspaces WHERE id = ANY($1::bigint[])", [workspaceIds.splice(0)]);
    }
    if (userIds.length) {
      await pool.query('DELETE FROM "user" WHERE id = ANY($1::text[])', [userIds.splice(0)]);
    }
    if (runIds.length) {
      await pool.query("DELETE FROM automation_worker_runs WHERE id = ANY($1::uuid[])", [runIds.splice(0)]);
    }
  });

  afterAll(async () => {
    await pool.end();
  });

  it("exposes the completed-history backlog and active-row exclusions in the owner health snapshot", async () => {
    const fixtures = await insertRetentionFixtures();
    const executionFixtures = await pool.query(
      `INSERT INTO automation_worker_runs
        (invoked_by, status, started_at, completed_at, duration_ms, stage_results)
       VALUES
        ('external_scheduler', 'succeeded', now() - interval '55 minutes', now() - interval '54 minutes', 100,
          jsonb_build_array(jsonb_build_object('name', 'dispatch', 'status', 'succeeded', 'durationMs', 40),
            jsonb_build_object('name', 'notifications', 'status', 'succeeded', 'durationMs', 60))),
        ('external_scheduler', 'succeeded', now() - interval '45 minutes', now() - interval '44 minutes', 200,
          jsonb_build_array(jsonb_build_object('name', 'dispatch', 'status', 'succeeded', 'durationMs', 80),
            jsonb_build_object('name', 'notifications', 'status', 'succeeded', 'durationMs', 120))),
        ('external_scheduler', 'partial_failure', now() - interval '35 minutes', now() - interval '34 minutes', 300,
          jsonb_build_array(jsonb_build_object('name', 'dispatch', 'status', 'succeeded', 'durationMs', 100),
            jsonb_build_object('name', 'notifications', 'status', 'failed', 'durationMs', 200))),
        ('external_scheduler', 'failed', now() - interval '25 minutes', now() - interval '24 minutes', 400,
          jsonb_build_array(jsonb_build_object('name', 'dispatch', 'status', 'failed', 'durationMs', 150),
            jsonb_build_object('name', 'notifications', 'status', 'failed', 'durationMs', 250)))
       RETURNING id`,
    );
    runIds.push(...executionFixtures.rows.map((row) => String(row.id)));
    const userId = `worker_retention_health_${randomUUID().replaceAll("-", "")}`;
    userIds.push(userId);
    await pool.query(
      'INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)',
      [userId, "Worker Retention Health", `${userId}@example.test`],
    );
    const workspace = await pool.query(
      "INSERT INTO workspaces (name, slug, owner_user_id) VALUES ($1, $2, $3) RETURNING id",
      ["Worker Retention Health", `worker-retention-health-${randomUUID()}`, userId],
    );
    const workspaceId = Number(workspace.rows[0].id);
    workspaceIds.push(workspaceId);

    const before = await getAutomationWorkerHealthSnapshot(workspaceId);
    expect(before.retention).toMatchObject({
      retentionDays: 90,
      batchSize: 500,
      expiredCompletedCount: 503,
      oldRunningCount: 1,
    });
    expect(before.retention.oldestExpiredCompletedAt).not.toBeNull();
    expect(before.execution).toMatchObject({
      succeeded_last_24_hours: expect.any(Number),
      partial_failures_last_24_hours: expect.any(Number),
      failed_last_24_hours: expect.any(Number),
    });
    expect(Number(before.execution.succeeded_last_24_hours)).toBeGreaterThanOrEqual(2);
    expect(Number(before.execution.partial_failures_last_24_hours)).toBeGreaterThanOrEqual(1);
    expect(Number(before.execution.failed_last_24_hours)).toBeGreaterThanOrEqual(1);
    expect(Number(before.execution.p50_duration_ms)).toBeGreaterThan(0);
    expect(Number(before.execution.p95_duration_ms)).toBeGreaterThanOrEqual(Number(before.execution.p50_duration_ms));
    expect(Number(before.execution.success_rate_percent)).toBeGreaterThanOrEqual(0);
    expect(Number(before.execution.success_rate_percent)).toBeLessThanOrEqual(100);
    expect(before.stagePerformance).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "dispatch", runs: expect.any(Number), failed: expect.any(Number) }),
      expect.objectContaining({ name: "notifications", runs: expect.any(Number), failed: expect.any(Number) }),
    ]));
    const notificationStage = before.stagePerformance.find((stage) => stage.name === "notifications");
    expect(notificationStage?.runs).toBeGreaterThanOrEqual(4);
    expect(notificationStage?.failed).toBeGreaterThanOrEqual(2);
    expect(notificationStage?.p95_duration_ms).toBeGreaterThan(0);

    await pruneAutomationWorkerRuns();
    const afterFirstBatch = await getAutomationWorkerHealthSnapshot(workspaceId);
    expect(afterFirstBatch.retention).toMatchObject({
      expiredCompletedCount: 3,
      oldRunningCount: 1,
    });

    await pruneAutomationWorkerRuns();
    const afterDrain = await getAutomationWorkerHealthSnapshot(workspaceId);
    expect(afterDrain.retention).toMatchObject({
      expiredCompletedCount: 0,
      oldestExpiredCompletedAt: null,
      oldRunningCount: 1,
    });
    expect(fixtures.runningId).toBeTruthy();
  });

  it("prunes bounded batches, skips rows locked by another worker, and preserves recent or running rows", async () => {
    const fixtures = await insertRetentionFixtures();
    const locker = await pool.connect();
    let transactionOpen = false;

    try {
      await locker.query("BEGIN");
      transactionOpen = true;
      const locked = await locker.query(
        `SELECT id FROM automation_worker_runs
         WHERE id = ANY($1::uuid[])
         ORDER BY started_at ASC, id ASC
         LIMIT 5
         FOR UPDATE`,
        [fixtures.expiredIds],
      );
      expect(locked.rows).toHaveLength(5);

      // The cleanup worker must not block behind a row another finalizer or
      // maintenance transaction already owns.
      const firstPass = await pruneAutomationWorkerRuns();
      expect(firstPass.deleted).toBe(498);

      const whileLocked = await pruneAutomationWorkerRuns();
      expect(whileLocked.deleted).toBe(0);

      await locker.query("COMMIT");
      transactionOpen = false;

      const afterUnlock = await pruneAutomationWorkerRuns();
      expect(afterUnlock.deleted).toBe(5);

      const remaining = await pool.query(
        `SELECT
          count(*) FILTER (WHERE id = ANY($1::uuid[]))::int AS expired_remaining,
          count(*) FILTER (WHERE id = $2::uuid)::int AS recent_remaining,
          count(*) FILTER (WHERE id = $3::uuid AND status = 'running')::int AS running_remaining
         FROM automation_worker_runs`,
        [fixtures.expiredIds, fixtures.recentId, fixtures.runningId],
      );
      expect(remaining.rows[0]).toEqual({
        expired_remaining: 0,
        recent_remaining: 1,
        running_remaining: 1,
      });
    } finally {
      if (transactionOpen) await locker.query("ROLLBACK");
      locker.release();
    }
  });
});
