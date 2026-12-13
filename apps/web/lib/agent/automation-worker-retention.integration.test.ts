import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { pruneAutomationWorkerRuns } from "./automation-worker-retention";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;
const runIds: string[] = [];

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
    if (runIds.length) {
      await pool.query("DELETE FROM automation_worker_runs WHERE id = ANY($1::uuid[])", [runIds.splice(0)]);
    }
  });

  afterAll(async () => {
    await pool.end();
  });

  it("deletes at most 500 expired completed rows per pass and preserves recent or running rows", async () => {
    const fixtures = await insertRetentionFixtures();

    const firstPass = await pruneAutomationWorkerRuns();
    expect(firstPass.deleted).toBe(500);

    const afterFirstPass = await pool.query(
      `SELECT
        count(*) FILTER (WHERE id = ANY($1::uuid[]))::int AS expired_remaining,
        count(*) FILTER (WHERE id = $2::uuid)::int AS recent_remaining,
        count(*) FILTER (WHERE id = $3::uuid AND status = 'running')::int AS running_remaining
       FROM automation_worker_runs`,
      [fixtures.expiredIds, fixtures.recentId, fixtures.runningId],
    );
    expect(afterFirstPass.rows[0]).toEqual({
      expired_remaining: 3,
      recent_remaining: 1,
      running_remaining: 1,
    });

    const secondPass = await pruneAutomationWorkerRuns();
    expect(secondPass.deleted).toBe(3);

    const afterSecondPass = await pool.query(
      `SELECT
        count(*) FILTER (WHERE id = ANY($1::uuid[]))::int AS expired_remaining,
        count(*) FILTER (WHERE id = $2::uuid)::int AS recent_remaining,
        count(*) FILTER (WHERE id = $3::uuid AND status = 'running')::int AS running_remaining
       FROM automation_worker_runs`,
      [fixtures.expiredIds, fixtures.recentId, fixtures.runningId],
    );
    expect(afterSecondPass.rows[0]).toEqual({
      expired_remaining: 0,
      recent_remaining: 1,
      running_remaining: 1,
    });
  });
});
