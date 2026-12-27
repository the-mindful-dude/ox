import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "../db/schema";
import { enqueueMonitorConditionMatches } from "./automation-monitor";

vi.mock("server-only", () => ({}));

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;

type Fixture = { userId: string; workspaceId: number; sourceId: number; automationId: string };

async function createFixture(options: { baselineMode?: "suppress_existing" | "emit_existing"; quietPeriodMinutes?: number } = {}): Promise<Fixture> {
  const userId = `monitor_it_${randomUUID().replaceAll("-", "")}`;
  await pool.query('INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)', [userId, "Monitor integration", `${userId}@example.test`]);
  const workspace = await pool.query(
    "INSERT INTO workspaces (name, slug, owner_user_id) VALUES ($1, $2, $3) RETURNING id",
    ["Monitor integration", `monitor-it-${randomUUID()}`, userId],
  );
  const workspaceId = Number(workspace.rows[0].id);
  await pool.query("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')", [workspaceId, userId]);
  const source = await pool.query(
    `INSERT INTO research_sources (workspace_id, provider, source_type, label, source_url, created_by)
     VALUES ($1, 'rss', 'rss', 'Monitor fixture', 'https://example.test/feed.xml', $2) RETURNING id`,
    [workspaceId, userId],
  );
  const sourceId = Number(source.rows[0].id);
  const config = {
    sourceId, keywords: ["outage"], matchMode: "any", excludeKeywords: [],
    baselineMode: options.baselineMode ?? "suppress_existing",
    quietPeriodMinutes: options.quietPeriodMinutes ?? 0,
  };
  const automation = await pool.query(
    `INSERT INTO workspace_automations
      (workspace_id, created_by, name, description, status, trigger_type, trigger_config, autonomy, current_version)
     VALUES ($1, $2, 'Monitor baseline integration', '', 'active', 'monitor_condition', $3::jsonb, 'observe', 1)
     RETURNING id`,
    [workspaceId, userId, JSON.stringify(config)],
  );
  const automationId = automation.rows[0].id as string;
  await pool.query(
    `INSERT INTO workspace_automation_versions (workspace_id, automation_id, version, snapshot, created_by)
     VALUES ($1, $2, 1, $3::jsonb, $4)`,
    [workspaceId, automationId, JSON.stringify({ id: automationId, workspaceId, version: 1, workflow: { version: 1, steps: [] } }), userId],
  );
  return { userId, workspaceId, sourceId, automationId };
}

async function destroyFixture(fixture: Fixture) {
  await pool.query("DELETE FROM workspaces WHERE id = $1", [fixture.workspaceId]);
  await pool.query('DELETE FROM "user" WHERE id = $1', [fixture.userId]);
}

const entry = (externalId: string, contentHash: string, title = "Major outage reported") => ({
  externalId, contentHash, title, description: "Regional service disruption", summary: "Customers affected",
});

integration("research automation monitor PostgreSQL integration", () => {
  const fixtures: Fixture[] = [];
  let database: ReturnType<typeof drizzle<typeof schema>>;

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
  afterAll(async () => { await pool.end(); });

  it("establishes a quiet initial baseline, ignores unchanged entries and emits changed matches", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const ingest = (runId: number, entries: ReturnType<typeof entry>[]) =>
      database.transaction((tx) => enqueueMonitorConditionMatches(tx, {
        workspaceId: fixture.workspaceId, sourceId: fixture.sourceId, runId, entries,
      }));

    const first = await ingest(101, [entry("existing-1", "hash-1")]);
    expect(first).toMatchObject({ enqueued: 0, baselined: 1 });
    const firstState = await pool.query(
      `SELECT observed_entry_count, baseline_entry_count, quiet_period_suppressed_count
       FROM workspace_automation_monitor_cursors WHERE workspace_id = $1 AND automation_id = $2`,
      [fixture.workspaceId, fixture.automationId],
    );
    expect(firstState.rows[0]).toEqual({ observed_entry_count: 1, baseline_entry_count: 1, quiet_period_suppressed_count: 0 });
    const unchanged = await ingest(102, [entry("existing-1", "hash-1")]);
    expect(unchanged.enqueued).toBe(0);
    const changed = await ingest(103, [entry("existing-1", "hash-2")]);
    expect(changed.enqueued).toBe(1);

    const counts = await pool.query(
      `SELECT
         (SELECT count(*)::int FROM workspace_automation_signals WHERE workspace_id = $1 AND automation_id = $2) AS signals,
         (SELECT count(*)::int FROM workspace_automation_dispatches WHERE workspace_id = $1 AND automation_id = $2) AS dispatches`,
      [fixture.workspaceId, fixture.automationId],
    );
    expect(counts.rows[0]).toEqual({ signals: 2, dispatches: 1 });
    const recentSignals = await pool.query(
      `SELECT event_type, payload->>'title' AS title, payload->>'automationVersion' AS automation_version, (payload->>'runId')::int AS run_id,
              (payload->>'sourceId')::int AS source_id, payload->>'externalId' AS external_id,
              payload->>'contentHash' AS content_hash, payload->>'reason' AS reason,
              (payload->>'matched')::boolean AS matched, status
       FROM workspace_automation_signals WHERE workspace_id = $1 AND automation_id = $2 ORDER BY received_at ASC`,
      [fixture.workspaceId, fixture.automationId],
    );
    expect(recentSignals.rows).toEqual([
      { event_type: "monitor.baseline_observed", title: "Major outage reported", automation_version: "1", run_id: 101,
        source_id: fixture.sourceId, external_id: "existing-1", content_hash: expect.any(String),
        reason: "baseline", matched: true, status: "ignored" },
      { event_type: "monitor.condition_matched", title: "Major outage reported", automation_version: "1", run_id: 103,
        source_id: fixture.sourceId, external_id: "existing-1", content_hash: expect.any(String),
        reason: null, matched: null, status: "matched" },
    ]);
    const ingestionRun = await pool.query(
      `INSERT INTO research_runs (workspace_id, source_id, status, items_found, finished_at)
       VALUES ($1, $2, 'succeeded', 1, now()) RETURNING id`,
      [fixture.workspaceId, fixture.sourceId],
    );
    await pool.query(
      `UPDATE workspace_automation_signals
       SET payload = jsonb_set(payload, '{runId}', to_jsonb($3::bigint), true)
       WHERE workspace_id = $1 AND automation_id = $2 AND event_type = 'monitor.condition_matched'`,
      [fixture.workspaceId, fixture.automationId, ingestionRun.rows[0].id],
    );
    const traceSignals = await pool.query(      `SELECT signal.event_type, dispatch.id::int AS dispatch_id, dispatch.status AS dispatch_status, automation_run.id::int AS automation_run_id, agent_run.id::int AS agent_run_id, research_run.id::int AS ingestion_run_id, research_run.status AS ingestion_status
       FROM workspace_automation_signals AS signal
       LEFT JOIN research_runs AS research_run ON research_run.workspace_id = signal.workspace_id AND research_run.id = (signal.payload->>'runId')::bigint AND research_run.source_id = (signal.payload->>'sourceId')::bigint
       LEFT JOIN workspace_automation_dispatches AS dispatch ON dispatch.workspace_id = signal.workspace_id AND dispatch.signal_id = signal.id
       LEFT JOIN workspace_automation_runs AS automation_run ON automation_run.workspace_id = signal.workspace_id AND automation_run.signal_id = signal.id
       LEFT JOIN workspace_agent_runs AS agent_run ON agent_run.workspace_id = automation_run.workspace_id AND agent_run.id = automation_run.agent_run_id
       WHERE signal.workspace_id = $1 AND signal.automation_id = $2 ORDER BY signal.received_at ASC`,
      [fixture.workspaceId, fixture.automationId],
    );
    expect(traceSignals.rows).toEqual([
      { event_type: "monitor.baseline_observed", dispatch_id: null, dispatch_status: null, automation_run_id: null, agent_run_id: null, ingestion_run_id: null, ingestion_status: null },
      { event_type: "monitor.condition_matched", dispatch_id: expect.any(Number), dispatch_status: "queued", automation_run_id: null, agent_run_id: null, ingestion_run_id: Number(ingestionRun.rows[0].id), ingestion_status: "succeeded" },
    ]);

    const conversation = await pool.query(`INSERT INTO workspace_agent_conversations (workspace_id, created_by, title) VALUES ($1, $2, $3) RETURNING id`, [fixture.workspaceId, fixture.userId, "Monitor trace fixture"]);
    const agentRun = await pool.query(`INSERT INTO workspace_agent_runs (workspace_id, conversation_id, idempotency_key, status) VALUES ($1, $2, $3, $4) RETURNING id`, [fixture.workspaceId, conversation.rows[0].id, `monitor-trace-${randomUUID()}`, "queued"]);
    const matchedSignal = await pool.query(`SELECT id FROM workspace_automation_signals WHERE workspace_id = $1 AND automation_id = $2 AND event_type = $3`, [fixture.workspaceId, fixture.automationId, "monitor.condition_matched"]);
    await pool.query(`INSERT INTO workspace_automation_runs (workspace_id, automation_id, signal_id, agent_run_id, version, idempotency_key, snapshot) VALUES ($1, $2, $3, $4, 1, $5, $6::jsonb)`, [fixture.workspaceId, fixture.automationId, matchedSignal.rows[0].id, agentRun.rows[0].id, `automation-trace-${randomUUID()}`, "{}"]);
    const completedTrace = await pool.query(`SELECT dispatch.id::int AS dispatch_id, dispatch.status AS dispatch_status, automation_run.id::int AS automation_run_id, agent_run.id::int AS agent_run_id, agent_run.status AS agent_run_status FROM workspace_automation_signals AS signal LEFT JOIN workspace_automation_dispatches AS dispatch ON dispatch.workspace_id = signal.workspace_id AND dispatch.signal_id = signal.id LEFT JOIN workspace_automation_runs AS automation_run ON automation_run.workspace_id = signal.workspace_id AND automation_run.signal_id = signal.id LEFT JOIN workspace_agent_runs AS agent_run ON agent_run.workspace_id = automation_run.workspace_id AND agent_run.id = automation_run.agent_run_id WHERE signal.id = $1 AND signal.workspace_id = $2`, [matchedSignal.rows[0].id, fixture.workspaceId]);
    expect(completedTrace.rows[0]).toEqual({ dispatch_id: expect.any(Number), dispatch_status: "queued", automation_run_id: expect.any(Number), agent_run_id: Number(agentRun.rows[0].id), agent_run_status: "queued" });
  });

  it("re-evaluates unchanged matching entries once for each new definition version", async () => {
    const fixture = await createFixture({ baselineMode: "emit_existing" });
    fixtures.push(fixture);
    const stableEntry = entry("stable-entry", "stable-content");
    const ingest = (runId: number) => database.transaction((tx) => enqueueMonitorConditionMatches(tx, {
      workspaceId: fixture.workspaceId, sourceId: fixture.sourceId, runId, entries: [stableEntry],
    }));

    expect((await ingest(501)).enqueued).toBe(1);
    const nextConfig = { sourceId: fixture.sourceId, keywords: ["outage", "disruption"], matchMode: "any", excludeKeywords: [], excludeMatchMode: "any", baselineMode: "emit_existing", quietPeriodMinutes: 0 };
    await pool.query("UPDATE workspace_automations SET current_version = 2, trigger_config = $3::jsonb WHERE workspace_id = $1 AND id = $2", [fixture.workspaceId, fixture.automationId, JSON.stringify(nextConfig)]);
    await pool.query("INSERT INTO workspace_automation_versions (workspace_id, automation_id, version, snapshot, created_by) VALUES ($1, $2, 2, $3::jsonb, $4)", [fixture.workspaceId, fixture.automationId, JSON.stringify({ id: fixture.automationId, workspaceId: fixture.workspaceId, version: 2, workflow: { version: 1, steps: [] } }), fixture.userId]);

    expect((await ingest(502)).enqueued).toBe(1);
    expect((await ingest(503)).enqueued).toBe(0);
    const trace = await pool.query(
      `SELECT dispatch.automation_version, signal.payload->>'automationVersion' AS signal_version, signal.payload->>'runId' AS run_id
       FROM workspace_automation_dispatches AS dispatch
       JOIN workspace_automation_signals AS signal ON signal.workspace_id = dispatch.workspace_id AND signal.id = dispatch.signal_id
       WHERE dispatch.workspace_id = $1 AND dispatch.automation_id = $2 ORDER BY dispatch.automation_version ASC`,
      [fixture.workspaceId, fixture.automationId],
    );
    expect(trace.rows).toEqual([
      { automation_version: 1, signal_version: "1", run_id: "501" },
      { automation_version: 2, signal_version: "2", run_id: "502" },
    ]);
  });

  it("records quiet-period denials for unchanged entries during a version-reset baseline", async () => {
    const fixture = await createFixture({ baselineMode: "suppress_existing", quietPeriodMinutes: 30 });
    fixtures.push(fixture);
    const initialEntries = [entry("first", "hash-first"), entry("second", "hash-second")];
    await database.transaction((tx) => enqueueMonitorConditionMatches(tx, { workspaceId: fixture.workspaceId, sourceId: fixture.sourceId, runId: 401, entries: initialEntries }));

    const config = { sourceId: fixture.sourceId, keywords: ["outage"], matchMode: "any", excludeKeywords: [], excludeMatchMode: "any", baselineMode: "emit_existing", quietPeriodMinutes: 30 };
    await pool.query("UPDATE workspace_automations SET current_version = 2, trigger_config = $3::jsonb WHERE workspace_id = $1 AND id = $2", [fixture.workspaceId, fixture.automationId, JSON.stringify(config)]);
    await pool.query("INSERT INTO workspace_automation_versions (workspace_id, automation_id, version, snapshot, created_by) VALUES ($1, $2, 2, $3::jsonb, $4)", [fixture.workspaceId, fixture.automationId, JSON.stringify({ id: fixture.automationId, workspaceId: fixture.workspaceId, version: 2, workflow: { version: 1, steps: [] } }), fixture.userId]);
    const changedFirst = entry("first", "hash-first-updated");
    const unchangedSecond = entry("second", "hash-second");
    const result = await database.transaction((tx) => enqueueMonitorConditionMatches(tx, { workspaceId: fixture.workspaceId, sourceId: fixture.sourceId, runId: 402, entries: [changedFirst, unchangedSecond] }));
    expect(result.enqueued).toBe(1);
    expect(result.quietPeriodSuppressed).toBe(1);
    const denial = await pool.query("SELECT event_type, status, payload->>$3 AS reason, payload->>$4 AS external_id, (payload->>$5)::int AS run_id FROM workspace_automation_signals WHERE workspace_id = $1 AND automation_id = $2 AND event_type = $6", [fixture.workspaceId, fixture.automationId, "reason", "externalId", "runId", "monitor.quiet_period_suppressed"]);
    expect(denial.rows).toEqual([{ event_type: "monitor.quiet_period_suppressed", status: "ignored", reason: "quiet_period", external_id: "second", run_id: 402 }]);
  });

  it("suppresses changed entries during quiet time but resumes after expiry", async () => {
    const fixture = await createFixture({ baselineMode: "emit_existing", quietPeriodMinutes: 30 });
    fixtures.push(fixture);
    const ingest = (runId: number, entries: ReturnType<typeof entry>[]) =>
      database.transaction((tx) => enqueueMonitorConditionMatches(tx, {
        workspaceId: fixture.workspaceId, sourceId: fixture.sourceId, runId, entries,
      }));

    expect((await ingest(201, [entry("first", "hash-1")])).enqueued).toBe(1);
    expect((await ingest(202, [entry("second", "hash-2")])).quietPeriodSuppressed).toBe(1);
    const suppressionState = await pool.query(
      `SELECT quiet_period_suppressed_count, last_suppressed_at
       FROM workspace_automation_monitor_cursors WHERE workspace_id = $1 AND automation_id = $2`,
      [fixture.workspaceId, fixture.automationId],
    );
    expect(suppressionState.rows[0].quiet_period_suppressed_count).toBe(1);
    expect(suppressionState.rows[0].last_suppressed_at).not.toBeNull();
    const suppressionEvents = await pool.query(
      `SELECT event_type, status, payload->>'reason' AS reason, payload->>'automationVersion' AS automation_version, (payload->>'sourceId')::int AS source_id,
              (payload->>'runId')::int AS run_id, payload->>'externalId' AS external_id,
              payload->>'contentHash' AS content_hash, (payload->>'matched')::boolean AS matched
       FROM workspace_automation_signals WHERE workspace_id = $1 AND automation_id = $2 ORDER BY received_at ASC`,
      [fixture.workspaceId, fixture.automationId],
    );
    expect(suppressionEvents.rows).toEqual([
      { event_type: "monitor.condition_matched", status: "matched", reason: null, automation_version: "1", source_id: fixture.sourceId,
        run_id: 201, external_id: "first", content_hash: expect.any(String), matched: null },
      { event_type: "monitor.quiet_period_suppressed", status: "ignored", reason: "quiet_period", automation_version: "1", source_id: fixture.sourceId,
        run_id: 202, external_id: "second", content_hash: expect.any(String), matched: true },
    ]);
    await pool.query(
      `UPDATE workspace_automation_monitor_cursors SET last_signal_at = now() - interval '31 minutes'
       WHERE workspace_id = $1 AND automation_id = $2 AND source_id = $3`,
      [fixture.workspaceId, fixture.automationId, fixture.sourceId],
    );
    expect((await ingest(203, [entry("third", "hash-3")])).enqueued).toBe(1);
  });

  it("caps dispatch admission at 20 matches per automation per scan and drains deferred matches later", async () => {
    const fixture = await createFixture({ baselineMode: "emit_existing" });
    fixtures.push(fixture);
    const entries = Array.from({ length: 25 }, (_, index) => entry(`bounded-${index.toString().padStart(2, "0")}`, `bounded-hash-${index}`));
    const ingest = () => database.transaction((tx) => enqueueMonitorConditionMatches(tx, {
      workspaceId: fixture.workspaceId, sourceId: fixture.sourceId, runId: 350, entries,
    }));

    const first = await ingest();
    expect(first.enqueued).toBe(20);
    const firstCount = await pool.query("SELECT count(*)::int AS count FROM workspace_automation_dispatches WHERE workspace_id = $1 AND automation_id = $2", [fixture.workspaceId, fixture.automationId]);
    expect(firstCount.rows[0].count).toBe(20);

    const second = await ingest();
    expect(second.enqueued).toBe(5);
    const finalCount = await pool.query("SELECT count(*)::int AS count FROM workspace_automation_dispatches WHERE workspace_id = $1 AND automation_id = $2", [fixture.workspaceId, fixture.automationId]);
    expect(finalCount.rows[0].count).toBe(25);
  });

  it("keeps emit-existing baselines incomplete until capped matches from a new version are drained", async () => {
    const fixture = await createFixture({ baselineMode: "emit_existing" });
    fixtures.push(fixture);
    const entries = Array.from({ length: 25 }, (_, index) =>
      entry("versioned-existing-" + index, "stable-hash-" + index),
    );
    const ingest = (runId: number) => database.transaction((tx) => enqueueMonitorConditionMatches(tx, {
      workspaceId: fixture.workspaceId,
      sourceId: fixture.sourceId,
      runId,
      entries,
    }));

    expect((await ingest(601)).enqueued).toBe(20);
    const initialCursor = await pool.query(
      "SELECT baseline_completed_at FROM workspace_automation_monitor_cursors WHERE workspace_id = $1 AND automation_id = $2",
      [fixture.workspaceId, fixture.automationId],
    );
    expect(initialCursor.rows[0].baseline_completed_at).toBeNull();

    const nextConfig = {
      sourceId: fixture.sourceId, keywords: ["outage"], matchMode: "any",
      excludeKeywords: [], excludeMatchMode: "any", baselineMode: "emit_existing", quietPeriodMinutes: 0,
    };
    await pool.query(
      "UPDATE workspace_automations SET current_version = 2, trigger_config = $3::jsonb WHERE workspace_id = $1 AND id = $2",
      [fixture.workspaceId, fixture.automationId, JSON.stringify(nextConfig)],
    );
    await pool.query(
      "INSERT INTO workspace_automation_versions (workspace_id, automation_id, version, snapshot, created_by) VALUES ($1, $2, 2, $3::jsonb, $4)",
      [fixture.workspaceId, fixture.automationId, JSON.stringify({ id: fixture.automationId, workspaceId: fixture.workspaceId, version: 2, workflow: { version: 1, steps: [] } }), fixture.userId],
    );

    expect((await ingest(602)).enqueued).toBe(20);
    const pendingCursor = await pool.query(
      "SELECT baseline_version, baseline_completed_at FROM workspace_automation_monitor_cursors WHERE workspace_id = $1 AND automation_id = $2",
      [fixture.workspaceId, fixture.automationId],
    );
    expect(pendingCursor.rows[0]).toMatchObject({ baseline_version: 2, baseline_completed_at: null });

    expect((await ingest(603)).enqueued).toBe(5);
    const finalCursor = await pool.query(
      "SELECT baseline_version, baseline_completed_at FROM workspace_automation_monitor_cursors WHERE workspace_id = $1 AND automation_id = $2",
      [fixture.workspaceId, fixture.automationId],
    );
    expect(finalCursor.rows[0].baseline_version).toBe(2);
    expect(finalCursor.rows[0].baseline_completed_at).not.toBeNull();
    const versionTwoDispatches = await pool.query(
      "SELECT count(*)::int AS count FROM workspace_automation_dispatches WHERE workspace_id = $1 AND automation_id = $2 AND automation_version = 2",
      [fixture.workspaceId, fixture.automationId],
    );
    expect(versionTwoDispatches.rows[0].count).toBe(25);
  });

  it("paginates monitor lifecycle events with a stable timestamp and ID cursor", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const entries = Array.from({ length: 31 }, (_, index) => entry(`history-${index.toString().padStart(2, "0")}`, `history-hash-${index}`));
    await database.transaction((tx) => enqueueMonitorConditionMatches(tx, {
      workspaceId: fixture.workspaceId, sourceId: fixture.sourceId, runId: 275, entries,
    }));

    await pool.query(
      `WITH ordered AS (
         SELECT id, row_number() OVER (ORDER BY id) AS position
         FROM workspace_automation_signals
         WHERE workspace_id = $1 AND automation_id = $2 AND trigger_type = 'monitor_condition'
       )
       UPDATE workspace_automation_signals AS signal
       SET received_at = TIMESTAMPTZ '2026-12-26 10:00:00+00' + ordered.position * INTERVAL '1 microsecond'
       FROM ordered WHERE signal.id = ordered.id`,
      [fixture.workspaceId, fixture.automationId],
    );
    const firstPage = await pool.query(
      `SELECT id, received_at::text AS cursor_received_at FROM workspace_automation_signals
       WHERE workspace_id = $1 AND automation_id = $2 AND trigger_type = 'monitor_condition'
       ORDER BY received_at DESC, id DESC LIMIT 26`,
      [fixture.workspaceId, fixture.automationId],
    );
    expect(firstPage.rows).toHaveLength(26);
    const visibleFirstPage = firstPage.rows.slice(0, 25);
    const cursor = visibleFirstPage[visibleFirstPage.length - 1];

    const secondPage = await pool.query(
      `SELECT id, received_at::text AS cursor_received_at FROM workspace_automation_signals
       WHERE workspace_id = $1 AND automation_id = $2 AND trigger_type = 'monitor_condition'
         AND (received_at < $3::timestamptz OR (received_at = $3::timestamptz AND id < $4::uuid))
       ORDER BY received_at DESC, id DESC LIMIT 26`,
      [fixture.workspaceId, fixture.automationId, cursor.cursor_received_at, cursor.id],
    );
    expect(secondPage.rows).toHaveLength(6);
    const firstIds = new Set(visibleFirstPage.map((row: { id: string }) => row.id));
    expect(secondPage.rows.every((row: { id: string }) => !firstIds.has(row.id))).toBe(true);
    expect(new Set([...visibleFirstPage, ...secondPage.rows].map((row: { id: string }) => row.id)).size).toBe(31);
  });

  it("prunes old observation fingerprints in bounded batches", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    await database.transaction((tx) => enqueueMonitorConditionMatches(tx, {
      workspaceId: fixture.workspaceId, sourceId: fixture.sourceId, runId: 250,
      entries: [entry("retained", "hash-retained")],
    }));
    await pool.query(
      `UPDATE workspace_automation_monitor_observations
       SET last_seen_at = now() - interval '91 days'
       WHERE workspace_id = $1 AND automation_id = $2 AND source_id = $3`,
      [fixture.workspaceId, fixture.automationId, fixture.sourceId],
    );
    await database.transaction((tx) => enqueueMonitorConditionMatches(tx, {
      workspaceId: fixture.workspaceId, sourceId: fixture.sourceId, runId: 251, entries: [],
    }));
    const remaining = await pool.query(
      `SELECT count(*)::int AS count FROM workspace_automation_monitor_observations
       WHERE workspace_id = $1 AND automation_id = $2 AND source_id = $3`,
      [fixture.workspaceId, fixture.automationId, fixture.sourceId],
    );
    expect(remaining.rows[0].count).toBe(0);
  });

  it("serializes concurrent first scans so a match is dispatched only once", async () => {
    const fixture = await createFixture({ baselineMode: "emit_existing" });
    fixtures.push(fixture);
    const run = () => database.transaction((tx) => enqueueMonitorConditionMatches(tx, {
      workspaceId: fixture.workspaceId, sourceId: fixture.sourceId, runId: 301,
      entries: [entry("concurrent", "same-hash")],
    }));
    const results = await Promise.all([run(), run()]);
    expect(results.reduce((sum, result) => sum + result.enqueued, 0)).toBe(1);
    const count = await pool.query(
      "SELECT count(*)::int AS count FROM workspace_automation_dispatches WHERE workspace_id = $1 AND automation_id = $2",
      [fixture.workspaceId, fixture.automationId],
    );
    expect(count.rows[0].count).toBe(1);
  });
});
