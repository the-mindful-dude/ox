import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";

vi.mock("server-only", () => ({}));

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;

type Fixture = { userId: string; workspaceId: number; automationId: string };

async function createFixture(
  label: string,
  config: Record<string, unknown>,
): Promise<Fixture> {
  const userId = `schedule_worker_it_${randomUUID().replaceAll("-", "")}`;
  await pool.query(
    'INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)',
    [userId, `Schedule worker ${label}`, `${userId}@example.test`],
  );
  const workspace = await pool.query(
    "INSERT INTO workspaces (name, slug, owner_user_id) VALUES ($1, $2, $3) RETURNING id",
    [`Schedule worker ${label}`, `schedule-worker-${randomUUID()}`, userId],
  );
  const workspaceId = Number(workspace.rows[0].id);
  await pool.query(
    "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
    [workspaceId, userId],
  );
  const automation = await pool.query(
    `INSERT INTO workspace_automations
      (workspace_id, created_by, name, status, trigger_type, trigger_config, autonomy, current_version)
     VALUES ($1, $2, $3, 'active', 'schedule', $4::jsonb, 'observe', 1)
     RETURNING id`,
    [workspaceId, userId, `Schedule worker ${label}`, JSON.stringify(config)],
  );
  const automationId = String(automation.rows[0].id);
  const snapshot = {
    id: automationId,
    workspaceId,
    version: 1,
    name: `Schedule worker ${label}`,
    trigger: { type: "schedule", config },
    autonomy: "observe",
    workflow: { version: 1, steps: [] },
  };
  await pool.query(
    `INSERT INTO workspace_automation_versions
      (workspace_id, automation_id, version, snapshot, created_by)
     VALUES ($1, $2, 1, $3::jsonb, $4)`,
    [workspaceId, automationId, JSON.stringify(snapshot), userId],
  );
  return { userId, workspaceId, automationId };
}

async function destroyFixture(fixture: Fixture) {
  await pool.query("DELETE FROM workspaces WHERE id = $1", [fixture.workspaceId]);
  await pool.query('DELETE FROM "user" WHERE id = $1', [fixture.userId]);
}

async function readScheduleRecords(fixture: Fixture) {
  const result = await pool.query(
    `SELECT
       (SELECT count(*)::int FROM workspace_automation_signals
        WHERE workspace_id = $1 AND automation_id = $2) AS signals,
       (SELECT count(*)::int FROM workspace_automation_signals
        WHERE workspace_id = $1 AND automation_id = $2 AND status = 'ignored') AS ignored,
       (SELECT count(*)::int FROM workspace_automation_dispatches
        WHERE workspace_id = $1 AND automation_id = $2) AS dispatches`,
    [fixture.workspaceId, fixture.automationId],
  );
  return result.rows[0] as { signals: number; ignored: number; dispatches: number };
}

integration("automation schedule worker PostgreSQL integration", () => {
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

  it("queues a one-time schedule exactly once when its instant becomes due", async () => {
    const fixture = await createFixture("one-time", {
      mode: "once",
      runAt: "2026-12-03T08:30:00.000Z",
      timezone: "Africa/Lagos",
      missedRunPolicy: "run_once",
      gracePeriodMinutes: 60,
    });
    fixtures.push(fixture);
    const { processDueScheduleTriggers } = await import("./automation-schedule-worker");

    const early = await processDueScheduleTriggers(new Date("2026-12-03T08:29:00.000Z"));
    expect(early.enqueued).toBe(0);
    expect(await readScheduleRecords(fixture)).toEqual({ signals: 0, ignored: 0, dispatches: 0 });

    const due = await processDueScheduleTriggers(new Date("2026-12-03T08:30:00.000Z"));
    expect(due.enqueued).toBe(1);
    expect(await processDueScheduleTriggers(new Date("2026-12-03T08:31:00.000Z"))).toMatchObject({ enqueued: 0 });
    expect(await readScheduleRecords(fixture)).toEqual({ signals: 1, ignored: 0, dispatches: 1 });
    const dispatch = await pool.query(
      "SELECT idempotency_key, automation_version FROM workspace_automation_dispatches WHERE workspace_id = $1 AND automation_id = $2",
      [fixture.workspaceId, fixture.automationId],
    );
    expect(dispatch.rows[0]).toMatchObject({
      idempotency_key: "schedule:once:2026-12-03T08:30:00.000Z",
      automation_version: 1,
    });
  });

  it("records an ignored signal and does not dispatch a one-time schedule outside its grace period", async () => {
    const fixture = await createFixture("one-time-missed", {
      mode: "once",
      runAt: "2026-12-03T08:30:00.000Z",
      timezone: "UTC",
      missedRunPolicy: "skip",
      gracePeriodMinutes: 30,
    });
    fixtures.push(fixture);
    const { processDueScheduleTriggers } = await import("./automation-schedule-worker");

    const result = await processDueScheduleTriggers(new Date("2026-12-03T09:01:00.000Z"));
    expect(result.missed).toBeGreaterThanOrEqual(1);
    expect(await readScheduleRecords(fixture)).toEqual({ signals: 1, ignored: 1, dispatches: 0 });
    await processDueScheduleTriggers(new Date("2026-12-03T10:00:00.000Z"));
    expect(await readScheduleRecords(fixture)).toEqual({ signals: 1, ignored: 1, dispatches: 0 });
  });

  it("catches up the latest recurring slot on the first worker evaluation without a cursor", async () => {
    const fixture = await createFixture("first-tick-catch-up", {
      mode: "recurring",
      expression: "0 9 * * *",
      timezone: "Africa/Lagos",
      missedRunPolicy: "latest_due_slot",
      gracePeriodMinutes: 1440,
    });
    fixtures.push(fixture);
    const { processDueScheduleTriggers } = await import("./automation-schedule-worker");

    const result = await processDueScheduleTriggers(new Date("2026-12-03T08:30:00.000Z"));
    expect(result.enqueued).toBeGreaterThanOrEqual(1);
    const signal = await pool.query(
      `SELECT occurred_at, event_type, status, payload
       FROM workspace_automation_signals
       WHERE workspace_id = $1 AND automation_id = $2`,
      [fixture.workspaceId, fixture.automationId],
    );
    expect(signal.rows).toHaveLength(1);
    expect(new Date(signal.rows[0].occurred_at).toISOString()).toBe("2026-12-03T08:00:00.000Z");
    expect(signal.rows[0]).toMatchObject({ event_type: "automation.schedule_due", status: "matched" });
  });

  it("records a recurring slot as missed when its lateness exceeds the configured grace period", async () => {
    const fixture = await createFixture("recurring-missed", {
      mode: "recurring",
      expression: "0 9 * * *",
      timezone: "UTC",
      missedRunPolicy: "skip",
      gracePeriodMinutes: 30,
    });
    fixtures.push(fixture);
    const { processDueScheduleTriggers } = await import("./automation-schedule-worker");

    await processDueScheduleTriggers(new Date("2026-12-03T10:00:00.000Z"));
    expect(await readScheduleRecords(fixture)).toEqual({ signals: 1, ignored: 1, dispatches: 0 });
  });

  it("serializes simultaneous schedule ticks into one signal and one dispatch", async () => {
    const fixture = await createFixture("concurrent", {
      mode: "once",
      runAt: "2026-12-03T08:30:00.000Z",
      timezone: "UTC",
      missedRunPolicy: "run_once",
      gracePeriodMinutes: 60,
    });
    fixtures.push(fixture);
    const { processDueScheduleTriggers } = await import("./automation-schedule-worker");

    const results = await Promise.all([
      processDueScheduleTriggers(new Date("2026-12-03T08:30:00.000Z")),
      processDueScheduleTriggers(new Date("2026-12-03T08:30:00.000Z")),
    ]);
    expect(results.reduce((total, result) => total + result.enqueued, 0)).toBe(1);
    expect(await readScheduleRecords(fixture)).toEqual({ signals: 1, ignored: 0, dispatches: 1 });
  });
});
