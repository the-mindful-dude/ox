import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { reserveResearchRun } from "./research-run-reservation";
import { listResearchRefreshCandidates } from "./research-refresh-candidates";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;

type Fixture = { userId: string; workspaceId: number; sourceId: number };

async function createFixture(label: string): Promise<Fixture> {
  const userId = `research_run_it_${randomUUID().replaceAll("-", "")}`;
  await pool.query('INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)', [
    userId, `Research run ${label}`, `${userId}@example.test`,
  ]);
  const workspace = await pool.query(
    "INSERT INTO workspaces (name, slug, owner_user_id) VALUES ($1, $2, $3) RETURNING id",
    [`Research run ${label}`, `research-run-${randomUUID()}`, userId],
  );
  const workspaceId = Number(workspace.rows[0].id);
  await pool.query(
    "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
    [workspaceId, userId],
  );
  const source = await pool.query(
    `INSERT INTO research_sources (workspace_id, provider, source_type, label, source_url, created_by)
     VALUES ($1, 'rss', 'rss', $2, 'https://example.test/feed.xml', $3)
     RETURNING id`,
    [workspaceId, `Feed ${label}`, userId],
  );
  return { userId, workspaceId, sourceId: Number(source.rows[0].id) };
}

async function withDeadlockRetry(operation: () => Promise<unknown>) {
  for (let attempt = 0; ; attempt++) {
    try {
      await operation();
      return;
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code !== "40P01" || attempt >= 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25 * (2 ** attempt)));
    }
  }
}

async function destroyFixture(fixture: Fixture) {
  await withDeadlockRetry(() => pool.query("DELETE FROM workspaces WHERE id = $1", [fixture.workspaceId]));
  await withDeadlockRetry(() => pool.query('DELETE FROM "user" WHERE id = $1', [fixture.userId]));
}

integration("research run database integrity", () => {
  const fixtures: Fixture[] = [];

  beforeAll(() => {
    pool = new Pool({ connectionString: databaseUrl, max: 8 });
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

  it("prioritizes never-attempted sources ahead of the bounded refresh window", async () => {
    const attempted = await createFixture("refresh-attempted");
    const untouchedOne = await createFixture("refresh-untouched-one");
    const untouchedTwo = await createFixture("refresh-untouched-two");
    fixtures.push(attempted, untouchedOne, untouchedTwo);

    await pool.query(
      "UPDATE research_sources SET last_attempt_at = now() - interval '30 minutes' WHERE id = $1 AND workspace_id = $2",
      [attempted.sourceId, attempted.workspaceId],
    );

    const candidates = await listResearchRefreshCandidates(2);
    expect(candidates.map((source) => source.id)).toEqual([
      untouchedOne.sourceId,
      untouchedTwo.sourceId,
    ]);
  });

  it("serializes manual and scheduled reservations through one source-scoped operation", async () => {
    const fixture = await createFixture("shared-reservation");
    fixtures.push(fixture);

    const input = {
      workspaceId: fixture.workspaceId,
      sourceId: fixture.sourceId,
      requestedBy: fixture.userId,
    };
    const results = await Promise.all([
      reserveResearchRun(input),
      reserveResearchRun(input),
    ]);
    expect(results.filter((result) => result.kind === "reserved")).toHaveLength(1);
    expect(results.filter((result) => result.kind === "active")).toHaveLength(1);
  });

  it("rejects a source disabled after request preflight and respects the scheduled poll interval", async () => {
    const disabled = await createFixture("disabled-source");
    const throttled = await createFixture("scheduled-throttle");
    fixtures.push(disabled, throttled);

    await pool.query(
      "UPDATE research_sources SET is_enabled = false WHERE id = $1 AND workspace_id = $2",
      [disabled.sourceId, disabled.workspaceId],
    );
    await expect(reserveResearchRun({
      workspaceId: disabled.workspaceId,
      sourceId: disabled.sourceId,
      requestedBy: disabled.userId,
    })).resolves.toEqual({ kind: "source_unavailable" });

    const first = await reserveResearchRun({
      workspaceId: throttled.workspaceId,
      sourceId: throttled.sourceId,
      requestedBy: null,
    });
    expect(first.kind).toBe("reserved");
    const scheduled = await reserveResearchRun({
      workspaceId: throttled.workspaceId,
      sourceId: throttled.sourceId,
      requestedBy: null,
      respectPollInterval: true,
    });
    expect(scheduled).toEqual({ kind: "not_due" });
  });

  it("allows only one active run per workspace source, including concurrent inserts", async () => {
    const fixture = await createFixture("active-uniqueness");
    fixtures.push(fixture);

    const insertRun = () => pool.query(
      `INSERT INTO research_runs (workspace_id, source_id, requested_by, status)
       VALUES ($1, $2, $3, 'queued') RETURNING id`,
      [fixture.workspaceId, fixture.sourceId, fixture.userId],
    );

    const concurrent = await Promise.allSettled([insertRun(), insertRun()]);
    expect(concurrent.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = concurrent.find((result) => result.status === "rejected");
    expect(rejected?.status).toBe("rejected");
    if (rejected?.status === "rejected") {
      expect((rejected.reason as { code?: string }).code).toBe("23505");
    }

    await pool.query(
      "UPDATE research_runs SET status = 'succeeded', finished_at = now() WHERE workspace_id = $1 AND source_id = $2 AND status = 'queued'",
      [fixture.workspaceId, fixture.sourceId],
    );
    await expect(insertRun()).resolves.toMatchObject({ rowCount: 1 });
  });

  it("keeps active-run uniqueness isolated by workspace", async () => {
    const first = await createFixture("tenant-one");
    const second = await createFixture("tenant-two");
    fixtures.push(first, second);

    await pool.query(
      `INSERT INTO research_runs (workspace_id, source_id, requested_by, status)
       VALUES ($1, $2, $3, 'running')`,
      [first.workspaceId, first.sourceId, first.userId],
    );
    await expect(pool.query(
      `INSERT INTO research_runs (workspace_id, source_id, requested_by, status)
       VALUES ($1, $2, $3, 'running')`,
      [second.workspaceId, second.sourceId, second.userId],
    )).resolves.toMatchObject({ rowCount: 1 });
  });

  it("does not reserve a source after its run reaches a terminal state", async () => {
    const fixture = await createFixture("terminal-transition");
    fixtures.push(fixture);

    await pool.query(
      `INSERT INTO research_runs (workspace_id, source_id, requested_by, status)
       VALUES ($1, $2, $3, 'running')`,
      [fixture.workspaceId, fixture.sourceId, fixture.userId],
    );
    await pool.query(
      "UPDATE research_runs SET status = 'failed', finished_at = now() WHERE workspace_id = $1 AND source_id = $2",
      [fixture.workspaceId, fixture.sourceId],
    );
    const next = await pool.query(
      `INSERT INTO research_runs (workspace_id, source_id, requested_by, status)
       VALUES ($1, $2, $3, 'queued') RETURNING id`,
      [fixture.workspaceId, fixture.sourceId, fixture.userId],
    );
    expect(next.rowCount).toBe(1);
  });
});
