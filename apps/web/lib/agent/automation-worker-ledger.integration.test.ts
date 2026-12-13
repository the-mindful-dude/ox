import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import {
  failAutomationWorkerRun,
  finishAutomationWorkerRun,
  startAutomationWorkerRun,
} from "./automation-worker-ledger";
import type { AutomationWorkerPipelineReport } from "./automation-worker-pipeline";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;
const runIds: string[] = [];

const successfulReport: AutomationWorkerPipelineReport = {
  durationMs: 1,
  failedStages: [],
  stages: [],
};

async function insertInterruptedRun() {
  const result = await pool.query(
    `INSERT INTO automation_worker_runs
      (invoked_by, status, started_at, stage_results, failed_stages)
     VALUES ('external_scheduler', 'running', now() - interval '4 minutes', '[]'::jsonb, '[]'::jsonb)
     RETURNING id`,
  );
  const id = String(result.rows[0].id);
  runIds.push(id);
  return id;
}

integration("automation worker invocation ledger PostgreSQL integration", () => {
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

  it("recovers an interrupted invocation and fences late success or failure writes", async () => {
    const interruptedId = await insertInterruptedRun();

    const replacement = await startAutomationWorkerRun("external_scheduler");
    runIds.push(replacement.id);

    const recovered = await pool.query(
      "SELECT status, failed_stages, completed_at FROM automation_worker_runs WHERE id = $1::uuid",
      [interruptedId],
    );
    expect(recovered.rows[0]).toMatchObject({
      status: "failed",
      failed_stages: ["worker_interrupted"],
    });
    expect(recovered.rows[0].completed_at).not.toBeNull();

    await expect(finishAutomationWorkerRun(interruptedId, successfulReport))
      .rejects.toThrow("automation_worker_run_finish_missing");
    await failAutomationWorkerRun(interruptedId);

    const afterLateWrites = await pool.query(
      "SELECT status, failed_stages FROM automation_worker_runs WHERE id = $1::uuid",
      [interruptedId],
    );
    expect(afterLateWrites.rows[0]).toMatchObject({
      status: "failed",
      failed_stages: ["worker_interrupted"],
    });

    await finishAutomationWorkerRun(replacement.id, successfulReport);
  });

  it("allows concurrent invocations to receive distinct durable identities", async () => {
    const [first, second] = await Promise.all([
      startAutomationWorkerRun("external_scheduler"),
      startAutomationWorkerRun("vercel_cron"),
    ]);
    runIds.push(first.id, second.id);

    expect(first.id).not.toBe(second.id);
    const rows = await pool.query(
      "SELECT id, status, invoked_by FROM automation_worker_runs WHERE id = ANY($1::uuid[]) ORDER BY id",
      [[first.id, second.id]],
    );
    expect(rows.rows).toHaveLength(2);
    expect(rows.rows.map((row) => row.status)).toEqual(["running", "running"]);
    expect(new Set(rows.rows.map((row) => row.invoked_by))).toEqual(
      new Set(["external_scheduler", "vercel_cron"]),
    );

    await Promise.all([
      finishAutomationWorkerRun(first.id, successfulReport),
      finishAutomationWorkerRun(second.id, successfulReport),
    ]);
    const completed = await pool.query(
      "SELECT count(*)::int AS count FROM automation_worker_runs WHERE id = ANY($1::uuid[]) AND status = 'succeeded'",
      [[first.id, second.id]],
    );
    expect(completed.rows[0].count).toBe(2);
  });

  it("does not let a late pipeline failure overwrite a completed invocation", async () => {
    const run = await startAutomationWorkerRun("external_scheduler");
    runIds.push(run.id);
    await finishAutomationWorkerRun(run.id, successfulReport);

    await failAutomationWorkerRun(run.id);
    const result = await pool.query(
      "SELECT status, failed_stages FROM automation_worker_runs WHERE id = $1::uuid",
      [run.id],
    );
    expect(result.rows[0]).toMatchObject({ status: "succeeded", failed_stages: [] });
  });
});
