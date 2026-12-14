import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "../db/schema";
import { executeAgentTool } from "./tool-registry";
import { writeAgentCheckpoint } from "./agent-checkpoints";
import { validateAutomationDispatchSnapshot } from "./automation-dispatch-snapshot";
import { hashAutomationStepInput } from "./automation-execution";
import { claimAutomationStep, completeAutomationStep, recordAutomationStepApproval, renewAutomationStepLease } from "./automation-execution-store";
import { startAgentTraceSpan, finishAgentTraceSpan, listAgentTraceSpans } from "./agent-tracing";
import { claimAutomationDispatchBatch } from "./automation-dispatch-claim";
import { getAutomationDispatchQueueSnapshot } from "./automation-dispatch-read-model";
import { listAutomationStepCandidates } from "./automation-step-candidates";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;

type Fixture = {
  userId: string;
  workspaceId: number;
  conversationId: number;
  runId: number;
  leaseToken: string;
};

async function createFixture(status: "queued" | "running" = "running"): Promise<Fixture> {
  const userId = `agent_it_${randomUUID().replaceAll("-", "")}`;
  const slug = `agent-it-${randomUUID()}`;
  const leaseToken = randomUUID();
  const user = await pool.query(
    'INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3) RETURNING id',
    [userId, "Agent Integration Test", `${userId}@example.test`],
  );
  const workspace = await pool.query(
    "INSERT INTO workspaces (name, slug, owner_user_id) VALUES ($1, $2, $3) RETURNING id",
    ["Agent Integration Test", slug, user.rows[0].id],
  );
  const workspaceId = Number(workspace.rows[0].id);
  await pool.query("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, $3)", [workspaceId, userId, "owner"]);
  const conversation = await pool.query(
    "INSERT INTO workspace_agent_conversations (workspace_id, created_by) VALUES ($1, $2) RETURNING id",
    [workspaceId, userId],
  );
  const conversationId = Number(conversation.rows[0].id);
  const run = await pool.query(
    `INSERT INTO workspace_agent_runs
      (workspace_id, conversation_id, requested_by, idempotency_key, status,
       attempt_count, max_attempts, lease_owner, lease_token, lease_expires_at)
     VALUES ($1, $2, $3, $4, $5, 1, 3, 'integration-test', $6,
       CASE WHEN $5 = 'running' THEN now() + interval '10 minutes' ELSE NULL END)
     RETURNING id`,
    [workspaceId, conversationId, userId, randomUUID(), status, leaseToken],
  );
  return { userId, workspaceId, conversationId, runId: Number(run.rows[0].id), leaseToken };
}

async function destroyFixture(fixture: Fixture) {
  await pool.query("DELETE FROM workspaces WHERE id = $1", [fixture.workspaceId]);
  await pool.query('DELETE FROM "user" WHERE id = $1', [fixture.userId]);
}

async function waitForAdvisoryLockState(
  runId: number,
  predicate: (state: { granted: number; waiting: number }) => boolean,
) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const result = await pool.query(
      `SELECT
         count(*) FILTER (WHERE granted)::int AS granted,
         count(*) FILTER (WHERE NOT granted)::int AS waiting
       FROM pg_locks
       WHERE locktype = 'advisory'
         AND classid = 0::oid
         AND objid = $1::oid
         AND objsubid = 1`,
      [runId],
    );
    const state = result.rows[0] as { granted: number; waiting: number };
    if (predicate(state)) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for advisory lock state for run ${runId}`);
}

async function waitForDatabaseLockWaiters(minimum: number) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const result = await pool.query(
      `SELECT count(*)::int AS waiting
       FROM pg_stat_activity
       WHERE datname = current_database()
         AND wait_event_type = 'Lock'
         AND query ILIKE '%workspace_automation_steps%'
         AND query ILIKE '%FOR UPDATE%'`,
    );
    if (Number(result.rows[0]?.waiting ?? 0) >= minimum) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${minimum} automation-step row-lock waiters`);
}

function draftCall(id = "draft-call-001") {
  return {
    id,
    name: "content_create_draft",
    arguments: JSON.stringify({ platform: "x", body: "A concurrency-safe integration test draft." }),
  };
}

function context(fixture: Fixture, leaseToken = fixture.leaseToken) {
  return {
    runId: fixture.runId,
    workspaceId: fixture.workspaceId,
    userId: fixture.userId,
    role: "owner" as const,
    leaseToken,
  };
}


async function createAutomationDispatchQueueFixture(fixture: Fixture, dispatchCount: number) {
  const automation = await pool.query(
    `INSERT INTO workspace_automations
      (workspace_id, created_by, name, description, status, trigger_type, autonomy, current_version)
     VALUES ($1, $2, 'Fair dispatch fixture', 'Exercise tenant-aware queue claiming', 'active', 'manual', 'observe', 1)
     RETURNING id`,
    [fixture.workspaceId, fixture.userId],
  );
  const automationId = automation.rows[0].id as string;
  const snapshot = { id: automationId, workspaceId: fixture.workspaceId, version: 1 };
  await pool.query(
    `INSERT INTO workspace_automation_versions (workspace_id, automation_id, version, snapshot, created_by)
     VALUES ($1, $2, 1, $3::jsonb, $4)`,
    [fixture.workspaceId, automationId, JSON.stringify(snapshot), fixture.userId],
  );
  for (let index = 0; index < dispatchCount; index += 1) {
    const signal = await pool.query(
      `INSERT INTO workspace_automation_signals
        (workspace_id, automation_id, trigger_id, trigger_type, event_type, source_id,
         occurred_at, deduplication_key, provenance, payload, status)
       VALUES ($1, $2, $3, 'manual', 'automation.manual_requested', $4,
         now(), $5, 'internal', '{}'::jsonb, 'matched')
       RETURNING id`,
      [fixture.workspaceId, automationId, automationId, `fairness:${index}`, `fairness-signal-${index}-${randomUUID()}`],
    );
    await pool.query(
      `INSERT INTO workspace_automation_dispatches
        (workspace_id, signal_id, automation_id, automation_version, idempotency_key, definition_snapshot, available_at)
       VALUES ($1, $2, $3, 1, $4, $5::jsonb, now() - interval '1 second')`,
      [fixture.workspaceId, signal.rows[0].id, automationId, `fairness-dispatch-${index}`, JSON.stringify(snapshot)],
    );
  }
  return automationId;
}


async function createAutomationStepFixture(
  fixture: Fixture,
  options: {
    status?: "pending" | "awaiting_approval" | "running";
    approvalRequired?: boolean;
    actionId?: "research.create_brief" | "research.search_saved_evidence" | "content.create_draft";
    separateAgentRun?: boolean;
  } = {},
) {
  const automation = await pool.query(
    `INSERT INTO workspace_automations
      (workspace_id, created_by, name, description, status, trigger_type, autonomy, current_version)
     VALUES ($1, $2, 'Step ledger integration', 'Exercise immutable step execution records', 'active', 'manual', 'prepare', 1)
     RETURNING id`,
    [fixture.workspaceId, fixture.userId],
  );
  const automationId = automation.rows[0].id as string;
  const actionId = options.actionId ?? "research.create_brief";
  const actionClass = actionId === "research.search_saved_evidence" ? "read" : "workspace_write";
  const approvalRequired = options.approvalRequired ?? actionId === "research.create_brief";
  const inputSnapshot = actionId === "research.search_saved_evidence"
    ? { query: "service reliability", limit: 2 }
    : actionId === "content.create_draft"
      ? { platform: "x", body: "Draft remains disabled until separately reviewed." }
      : { title: "Integration brief", researchQuestion: "What changed in the service?" };
  const actionTimeoutMs = actionId === "research.search_saved_evidence" ? 10_000 : 15_000;
  const workflow = {
    version: 1,
    steps: [{
      id: "brief",
      actionId,
      actionVersion: 1,
      actionClass,
      input: inputSnapshot,
      approvalRequired,
      timeoutMs: actionTimeoutMs,
    }],
  };
  const snapshot = {
    id: automationId,
    workspaceId: fixture.workspaceId,
    version: 1,
    name: "Step ledger integration",
    description: "Exercise immutable step execution records",
    trigger: { type: "manual", config: {} },
    autonomy: "prepare",
    allowedActionIds: [actionId],
    workflow,
    policy: { externalWrites: "denied", approvalRequired: true },
    createdAt: new Date().toISOString(),
  };
  const validated = validateAutomationDispatchSnapshot({
    persistedSnapshot: snapshot,
    queuedSnapshot: snapshot,
    identity: { automationId, workspaceId: fixture.workspaceId, version: 1 },
  });
  if (!validated.valid) throw new Error(`Automation integration snapshot invalid: ${validated.reason}`);

  await pool.query(
    `INSERT INTO workspace_automation_versions
      (workspace_id, automation_id, version, snapshot, created_by)
     VALUES ($1, $2, 1, $3::jsonb, $4)`,
    [fixture.workspaceId, automationId, JSON.stringify(snapshot), fixture.userId],
  );

  const agentRunId = options.separateAgentRun
    ? Number((await pool.query(
      `INSERT INTO workspace_agent_runs
        (workspace_id, conversation_id, requested_by, idempotency_key, status,
         attempt_count, max_attempts, lease_owner, lease_token, lease_expires_at)
       VALUES ($1, $2, $3, $4, 'running', 1, 3, 'integration-test', $5,
         now() + interval '10 minutes')
       RETURNING id`,
      [fixture.workspaceId, fixture.conversationId, fixture.userId, randomUUID(), randomUUID()],
    )).rows[0].id)
    : fixture.runId;
  const correlationId = randomUUID();
  const causationId = randomUUID();
  const signal = await pool.query(
    `INSERT INTO workspace_automation_signals
      (workspace_id, automation_id, trigger_id, trigger_type, event_type, source_id,
       occurred_at, deduplication_key, correlation_id, causation_id, provenance, payload, status)
     VALUES ($1, $2::uuid, $2::uuid::text, 'manual', 'automation.manual_requested', $3,
       now(), $4, $5, $6, 'internal', '{}'::jsonb, 'matched')
     RETURNING id`,
    [fixture.workspaceId, automationId, `user:${fixture.userId}`, randomUUID(), correlationId, causationId],
  );
  await pool.query(
    `UPDATE workspace_agent_runs
     SET input_snapshot = COALESCE(input_snapshot, '{}'::jsonb) || jsonb_build_object(
       'automationExecution',
       jsonb_build_object(
         'signalId', $3::text,
         'correlationId', $4::text,
         'causationId', $5::text,
         'depth', 0
       )
     )
     WHERE workspace_id = $1 AND id = $2`,
    [fixture.workspaceId, agentRunId, signal.rows[0].id, correlationId, causationId],
  );

  const automationRun = await pool.query(
    `INSERT INTO workspace_automation_runs
      (workspace_id, automation_id, signal_id, agent_run_id, version, idempotency_key, snapshot, requested_by)
     VALUES ($1, $2, $3, $4, 1, $5, $6::jsonb, $7)
     RETURNING id`,
    [fixture.workspaceId, automationId, signal.rows[0].id, agentRunId, randomUUID(), JSON.stringify(snapshot), fixture.userId],
  );
  const automationRunId = Number(automationRun.rows[0].id);
  const stepId = "brief";
  const inputHash = hashAutomationStepInput({
    workspaceId: fixture.workspaceId,
    automationRunId,
    automationId,
    automationVersion: 1,
    definitionDigest: validated.digest,
    stepId,
    actionId,
    actionVersion: 1,
    actionClass,
    input: inputSnapshot,
  });
  const status = options.status ?? "pending";
  const claimToken = status === "running" ? randomUUID() : null;
  await pool.query(
    `INSERT INTO workspace_automation_steps
      (workspace_id, automation_run_id, automation_id, automation_version, definition_digest,
       correlation_id, causation_id, step_id, step_order, action_id, action_version, action_class,
       input_hash, input_snapshot, approval_required, status, claim_token, claimed_at, lease_expires_at)
     VALUES ($1, $2, $3, 1, $4, $5, $6, $7, 0, $8, 1, $9, $10, $11::jsonb,
       $12, $13, $14, CASE WHEN $13 = 'running' THEN now() ELSE NULL END,
       CASE WHEN $13 = 'running' THEN now() + interval '10 minutes' ELSE NULL END)`,
    [fixture.workspaceId, automationRunId, automationId, validated.digest, correlationId, causationId,
      stepId, actionId, actionClass, inputHash, JSON.stringify(inputSnapshot), approvalRequired, status, claimToken],
  );
  return {
    automationId,
    automationRunId,
    agentRunId,
    stepId,
    definitionDigest: validated.digest,
    inputHash,
    correlationId,
    causationId,
    claimToken,
  };
}

integration("agent runtime PostgreSQL integration and fault-injection", () => {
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

  it("polls automation steps fairly across workspaces while retaining per-workspace FIFO order", async () => {
    const workspaceFixtures = await Promise.all([
      createFixture(),
      createFixture(),
      createFixture(),
      createFixture(),
    ]);
    fixtures.push(...workspaceFixtures);

    const perWorkspace = [4, 2, 2, 1];
    for (let index = 0; index < workspaceFixtures.length; index += 1) {
      for (let step = 0; step < perWorkspace[index]; step += 1) {
        await createAutomationStepFixture(workspaceFixtures[index], { separateAgentRun: true });
      }
    }

    const candidates = await listAutomationStepCandidates(6);
    expect(candidates).toHaveLength(6);
    const workspaceOrder = candidates.map((candidate) => candidate.workspaceId);
    expect(new Set(workspaceOrder.slice(0, 4)).size).toBe(4);
    const counts = new Map<number, number>();
    for (const workspaceId of workspaceOrder) {
      counts.set(workspaceId, (counts.get(workspaceId) ?? 0) + 1);
    }
    expect([...counts.values()].sort()).toEqual([1, 1, 2, 2]);

    const storedByWorkspace = new Map<number, number[]>();
    for (const candidate of candidates) {
      const ids = storedByWorkspace.get(candidate.workspaceId) ?? [];
      ids.push(candidate.automationRunId);
      storedByWorkspace.set(candidate.workspaceId, ids);
    }
    for (const ids of storedByWorkspace.values()) {
      expect(ids).toEqual([...ids].sort((a, b) => a - b));
    }
  });

  it("holds durable dispatches while workspace background execution is paused, then resumes them", async () => {
    const fixture = await createFixture("queued");
    fixtures.push(fixture);
    await createAutomationDispatchQueueFixture(fixture, 1);
    await pool.query("UPDATE workspaces SET automation_execution_enabled = FALSE WHERE id = $1", [fixture.workspaceId]);

    const pausedClaims = await claimAutomationDispatchBatch(10, [fixture.workspaceId]);
    expect(pausedClaims).toHaveLength(0);
    const held = await pool.query(
      "SELECT status, attempt_count FROM workspace_automation_dispatches WHERE workspace_id = $1",
      [fixture.workspaceId],
    );
    expect(held.rows).toHaveLength(1);
    expect(held.rows[0]).toMatchObject({ status: "queued", attempt_count: 0 });

    await pool.query("UPDATE workspaces SET automation_execution_enabled = TRUE WHERE id = $1", [fixture.workspaceId]);
    const resumedClaims = await claimAutomationDispatchBatch(10, [fixture.workspaceId]);
    expect(resumedClaims).toHaveLength(1);
    expect(resumedClaims[0].workspaceId).toBe(fixture.workspaceId);
  });

  it("hides and refuses pending step claims while workspace background execution is paused", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const step = await createAutomationStepFixture(fixture, {
      actionId: "research.search_saved_evidence",
      approvalRequired: false,
    });
    await pool.query("UPDATE workspaces SET automation_execution_enabled = FALSE WHERE id = $1", [fixture.workspaceId]);

    const candidates = await listAutomationStepCandidates(10);
    expect(candidates.some((candidate) => candidate.workspaceId === fixture.workspaceId)).toBe(false);
    const pausedClaim = await claimAutomationStep({
      workspaceId: fixture.workspaceId,
      automationRunId: step.automationRunId,
      stepId: step.stepId,
    });
    expect(pausedClaim).toMatchObject({ status: "paused", reason: "workspace_execution_disabled" });
    const held = await pool.query(
      "SELECT status, claim_token FROM workspace_automation_steps WHERE workspace_id = $1 AND automation_run_id = $2 AND step_id = $3",
      [fixture.workspaceId, step.automationRunId, step.stepId],
    );
    expect(held.rows).toHaveLength(1);
    expect(held.rows[0]).toMatchObject({ status: "pending", claim_token: null });

    await pool.query("UPDATE workspaces SET automation_execution_enabled = TRUE WHERE id = $1", [fixture.workspaceId]);
    const resumedClaim = await claimAutomationStep({
      workspaceId: fixture.workspaceId,
      automationRunId: step.automationRunId,
      stepId: step.stepId,
    });
    expect(resumedClaim.status).toBe("claimed");
  });

  it("serializes a dispatch claim behind a pause that acquired the workspace lock first", async () => {
    const fixture = await createFixture("queued");
    fixtures.push(fixture);
    await createAutomationDispatchQueueFixture(fixture, 1);

    const pauseClient = await pool.connect();
    let claimPromise: ReturnType<typeof claimAutomationDispatchBatch> | undefined;
    try {
      await pauseClient.query("BEGIN");
      await pauseClient.query("SELECT pg_advisory_xact_lock($1::bigint)", [fixture.workspaceId]);
      await pauseClient.query(
        "UPDATE workspaces SET automation_execution_enabled = FALSE WHERE id = $1",
        [fixture.workspaceId],
      );

      claimPromise = claimAutomationDispatchBatch(10, [fixture.workspaceId]);
      await waitForAdvisoryLockState(fixture.workspaceId, (state) => state.waiting >= 1);
      await pauseClient.query("COMMIT");

      const claimed = await claimPromise;
      expect(claimed).toHaveLength(0);
      const stored = await pool.query(
        "SELECT status, attempt_count, claim_token FROM workspace_automation_dispatches WHERE workspace_id = $1",
        [fixture.workspaceId],
      );
      expect(stored.rows).toHaveLength(1);
      expect(stored.rows[0]).toMatchObject({ status: "queued", attempt_count: 0, claim_token: null });
    } finally {
      await pauseClient.query("ROLLBACK").catch(() => undefined);
      if (claimPromise) await claimPromise.catch(() => []);
      pauseClient.release();
    }
  });

  it("serializes a workflow-step claim behind a pause that acquired the workspace lock first", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const step = await createAutomationStepFixture(fixture, {
      actionId: "research.search_saved_evidence",
      approvalRequired: false,
    });

    const pauseClient = await pool.connect();
    let claimPromise: ReturnType<typeof claimAutomationStep> | undefined;
    try {
      await pauseClient.query("BEGIN");
      await pauseClient.query("SELECT pg_advisory_xact_lock($1::bigint)", [fixture.workspaceId]);
      await pauseClient.query(
        "UPDATE workspaces SET automation_execution_enabled = FALSE WHERE id = $1",
        [fixture.workspaceId],
      );

      claimPromise = claimAutomationStep({
        workspaceId: fixture.workspaceId,
        automationRunId: step.automationRunId,
        stepId: step.stepId,
      });
      await waitForAdvisoryLockState(fixture.workspaceId, (state) => state.waiting >= 1);
      await pauseClient.query("COMMIT");

      expect(await claimPromise).toMatchObject({
        status: "paused",
        reason: "workspace_execution_disabled",
      });
      const stored = await pool.query(
        "SELECT status, claim_token, attempt_count FROM workspace_automation_steps WHERE workspace_id = $1 AND automation_run_id = $2 AND step_id = $3",
        [fixture.workspaceId, step.automationRunId, step.stepId],
      );
      expect(stored.rows).toHaveLength(1);
      expect(stored.rows[0]).toMatchObject({ status: "pending", claim_token: null, attempt_count: 0 });
    } finally {
      await pauseClient.query("ROLLBACK").catch(() => undefined);
      if (claimPromise) await claimPromise.catch(() => ({ status: "error" as const }));
      pauseClient.release();
    }
  });

  it("waits for a dispatch claim critical section to finish before applying a workspace pause", async () => {
    const fixture = await createFixture("queued");
    fixtures.push(fixture);
    await createAutomationDispatchQueueFixture(fixture, 2);
    const rows = await pool.query(
      "SELECT id FROM workspace_automation_dispatches WHERE workspace_id = $1 ORDER BY id",
      [fixture.workspaceId],
    );
    const dispatchId = Number(rows.rows[0].id);
    const workerToken = randomUUID();

    const workerClient = await pool.connect();
    const pauseClient = await pool.connect();
    let pausePromise: Promise<void> | undefined;
    let pauseApplied = false;
    try {
      await workerClient.query("BEGIN");
      await workerClient.query(
        "SELECT id FROM workspace_automation_dispatches WHERE id = $1 AND workspace_id = $2 FOR UPDATE",
        [dispatchId, fixture.workspaceId],
      );
      await workerClient.query("SELECT pg_advisory_xact_lock($1::bigint)", [fixture.workspaceId]);
      const enabled = await workerClient.query(
        "SELECT automation_execution_enabled FROM workspaces WHERE id = $1",
        [fixture.workspaceId],
      );
      expect(enabled.rows[0].automation_execution_enabled).toBe(true);
      await workerClient.query(
        `UPDATE workspace_automation_dispatches
         SET status = 'claimed', claim_token = $2, claimed_at = now(), attempt_count = attempt_count + 1
         WHERE id = $1 AND workspace_id = $3 AND status = 'queued'`,
        [dispatchId, workerToken, fixture.workspaceId],
      );

      await pauseClient.query("BEGIN");
      pausePromise = (async () => {
        await pauseClient.query("SELECT pg_advisory_xact_lock($1::bigint)", [fixture.workspaceId]);
        await pauseClient.query(
          "UPDATE workspaces SET automation_execution_enabled = FALSE WHERE id = $1",
          [fixture.workspaceId],
        );
        await pauseClient.query("COMMIT");
        pauseApplied = true;
      })();

      await waitForAdvisoryLockState(fixture.workspaceId, (state) => state.waiting >= 1);
      expect(pauseApplied).toBe(false);
      await workerClient.query("COMMIT");
      await pausePromise;

      expect(pauseApplied).toBe(true);
      const stored = await pool.query(
        "SELECT status, attempt_count, claim_token FROM workspace_automation_dispatches WHERE id = $1 AND workspace_id = $2",
        [dispatchId, fixture.workspaceId],
      );
      expect(stored.rows[0]).toMatchObject({
        status: "claimed",
        attempt_count: 1,
        claim_token: workerToken,
      });

      const remainingClaims = await claimAutomationDispatchBatch(10, [fixture.workspaceId]);
      expect(remainingClaims).toHaveLength(0);
      const heldSnapshot = await getAutomationDispatchQueueSnapshot(fixture.workspaceId);
      expect(heldSnapshot.workspaceControl.enabled).toBe(false);
      expect(heldSnapshot.counts.held).toBe(2);
      expect(heldSnapshot.dispatches.filter((item) => item.held)).toHaveLength(2);
    } finally {
      await workerClient.query("ROLLBACK").catch(() => undefined);
      if (pausePromise) await pausePromise.catch(() => undefined);
      await pauseClient.query("ROLLBACK").catch(() => undefined);
      workerClient.release();
      pauseClient.release();
    }
  });

  it("reports queued and claimed dispatches as held while paused, then clears the overlay after resume", async () => {
    const fixture = await createFixture("queued");
    fixtures.push(fixture);
    await createAutomationDispatchQueueFixture(fixture, 2);
    const rows = await pool.query(
      "SELECT id FROM workspace_automation_dispatches WHERE workspace_id = $1 ORDER BY id",
      [fixture.workspaceId],
    );
    await pool.query(
      `UPDATE workspace_automation_dispatches
       SET status = 'claimed', claim_token = $2, claimed_at = now(), attempt_count = 1
       WHERE id = $1 AND workspace_id = $3`,
      [Number(rows.rows[0].id), randomUUID(), fixture.workspaceId],
    );
    await pool.query(
      "UPDATE workspaces SET automation_execution_enabled = FALSE WHERE id = $1",
      [fixture.workspaceId],
    );

    const paused = await getAutomationDispatchQueueSnapshot(fixture.workspaceId);
    expect(paused.workspaceControl.enabled).toBe(false);
    expect(paused.counts.queued).toBe(1);
    expect(paused.counts.claimed).toBe(1);
    expect(paused.counts.held).toBe(2);
    expect(paused.dispatches).toHaveLength(2);
    expect(paused.dispatches.every((dispatch) => dispatch.held)).toBe(true);

    await pool.query(
      "UPDATE workspaces SET automation_execution_enabled = TRUE WHERE id = $1",
      [fixture.workspaceId],
    );
    const resumed = await getAutomationDispatchQueueSnapshot(fixture.workspaceId);
    expect(resumed.workspaceControl.enabled).toBe(true);
    expect(resumed.counts.held).toBe(0);
    expect(resumed.dispatches.every((dispatch) => !dispatch.held)).toBe(true);
  });

  it("returns the originating correlation and causation IDs from a valid step claim", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const step = await createAutomationStepFixture(fixture, {
      actionId: "research.search_saved_evidence",
      approvalRequired: false,
    });

    const claim = await claimAutomationStep({
      workspaceId: fixture.workspaceId,
      automationRunId: step.automationRunId,
      stepId: step.stepId,
    });

    expect(claim).toMatchObject({
      status: "claimed",
      correlationId: step.correlationId,
      causationId: step.causationId,
      identity: {
        correlationId: step.correlationId,
        causationId: step.causationId,
      },
    });
  });

  it("claims dispatches round-robin across workspaces before taking a second item from a tenant", async () => {
    const fixturesForFairness = await Promise.all([
      createFixture("queued"),
      createFixture("queued"),
      createFixture("queued"),
      createFixture("queued"),
    ]);
    fixtures.push(...fixturesForFairness);
    await Promise.all([
      createAutomationDispatchQueueFixture(fixturesForFairness[0], 4),
      createAutomationDispatchQueueFixture(fixturesForFairness[1], 2),
      createAutomationDispatchQueueFixture(fixturesForFairness[2], 2),
      createAutomationDispatchQueueFixture(fixturesForFairness[3], 1),
    ]);

    const claimed = await claimAutomationDispatchBatch(
      6,
      fixturesForFairness.map((fixture) => fixture.workspaceId),
    );
    expect(claimed).toHaveLength(6);
    for (const dispatch of claimed) {
      expect(typeof dispatch.id).toBe("number");
      expect(Number.isSafeInteger(dispatch.id)).toBe(true);
      expect(dispatch.id).toBeGreaterThan(0);
      expect(typeof dispatch.workspaceId).toBe("number");
      expect(Number.isSafeInteger(dispatch.workspaceId)).toBe(true);
      expect(dispatch.workspaceId).toBeGreaterThan(0);
    }
    const workspaceOrder = claimed.map((dispatch) => dispatch.workspaceId);
    expect(new Set(workspaceOrder.slice(0, 4)).size).toBe(4);
    const counts = new Map<number, number>();
    for (const workspaceId of workspaceOrder) counts.set(workspaceId, (counts.get(workspaceId) ?? 0) + 1);
    expect([...counts.values()].sort()).toEqual([1, 1, 2, 2]);
  });

  it("does not claim a queued dispatch before its retry backoff expires", async () => {
    const fixture = await createFixture("queued");
    fixtures.push(fixture);
    await createAutomationDispatchQueueFixture(fixture, 1);
    await pool.query(
      "UPDATE workspace_automation_dispatches SET available_at = now() + interval '10 minutes' WHERE workspace_id = $1",
      [fixture.workspaceId],
    );

    const claimed = await claimAutomationDispatchBatch(10);
    expect(claimed.some((dispatch) => dispatch.workspaceId === fixture.workspaceId)).toBe(false);
    const stored = await pool.query(
      "SELECT status, attempt_count FROM workspace_automation_dispatches WHERE workspace_id = $1",
      [fixture.workspaceId],
    );
    expect(stored.rows).toHaveLength(1);
    expect(stored.rows[0].status).toBe("queued");
    expect(stored.rows[0].attempt_count).toBe(0);
  });

  it("deduplicates concurrent signal delivery and creates one durable dispatch", async () => {
    const fixture = await createFixture("queued");
    fixtures.push(fixture);
    const automationId = await createAutomationDispatchQueueFixture(fixture, 0);
    const triggerId = `webhook:${randomUUID()}`;
    const deduplicationKey = `delivery:${randomUUID()}`;
    const occurredAt = new Date("2026-12-09T10:00:00.000Z");
    const insertSignal = () => pool.query(
      `INSERT INTO workspace_automation_signals
        (workspace_id, automation_id, trigger_id, trigger_type, schema_version, event_type,
         source_id, occurred_at, deduplication_key, provenance, payload, status)
       VALUES ($1, $2, $3, 'webhook', 1, 'webhook.received', $4, $5, $6,
         'signed_webhook', $7::jsonb, 'matched')
       ON CONFLICT (workspace_id, trigger_id, deduplication_key) DO NOTHING
       RETURNING id`,
      [fixture.workspaceId, automationId, triggerId, triggerId, occurredAt, deduplicationKey, JSON.stringify({ delivery: deduplicationKey })],
    );
    const [firstSignal, replayedSignal] = await Promise.all([insertSignal(), insertSignal()]);
    expect(firstSignal.rowCount! + replayedSignal.rowCount!).toBe(1);
    const signalId = firstSignal.rows[0]?.id ?? replayedSignal.rows[0]?.id;
    expect(signalId).toBeTruthy();

    const snapshot = { id: automationId, workspaceId: fixture.workspaceId, version: 1 };
    const insertDispatch = () => pool.query(
      `INSERT INTO workspace_automation_dispatches
        (workspace_id, signal_id, automation_id, automation_version, idempotency_key, definition_snapshot)
       VALUES ($1, $2, $3, 1, $4, $5::jsonb)
       ON CONFLICT (workspace_id, automation_id, idempotency_key) DO NOTHING
       RETURNING id`,
      [fixture.workspaceId, signalId, automationId, `signal:${signalId}`, JSON.stringify(snapshot)],
    );
    const [firstDispatch, replayedDispatch] = await Promise.all([insertDispatch(), insertDispatch()]);
    expect(firstDispatch.rowCount! + replayedDispatch.rowCount!).toBe(1);

    const stored = await pool.query(
      `SELECT
         (SELECT count(*)::int FROM workspace_automation_signals
          WHERE workspace_id = $1 AND trigger_id = $2 AND deduplication_key = $3) AS signals,
         (SELECT count(*)::int FROM workspace_automation_dispatches
          WHERE workspace_id = $1 AND automation_id = $4 AND idempotency_key = $5) AS dispatches`,
      [fixture.workspaceId, triggerId, deduplicationKey, automationId, `signal:${signalId}`],
    );
    expect(stored.rows[0]).toEqual({ signals: 1, dispatches: 1 });
  });

  it("preserves producer occurrence time when signals arrive out of order", async () => {
    const fixture = await createFixture("queued");
    fixtures.push(fixture);
    const automationId = await createAutomationDispatchQueueFixture(fixture, 0);
    const triggerId = `monitor:${randomUUID()}`;
    const receivedFirst = new Date("2026-12-09T10:10:00.000Z");
    const receivedSecond = new Date("2026-12-09T10:05:00.000Z");
    const insertSignal = (deduplicationKey: string, occurredAt: Date) => pool.query(
      `INSERT INTO workspace_automation_signals
        (workspace_id, automation_id, trigger_id, trigger_type, schema_version, event_type,
         source_id, occurred_at, deduplication_key, provenance, payload, status)
       VALUES ($1, $2, $3, 'monitor_condition', 1, 'monitor.condition_changed', $4, $5, $6,
         'trusted_adapter', '{}'::jsonb, 'received')
       RETURNING id, occurred_at, received_at`,
      [fixture.workspaceId, automationId, triggerId, triggerId, occurredAt, deduplicationKey],
    );

    const first = await insertSignal("out-of-order:first", receivedFirst);
    await new Promise((resolve) => setTimeout(resolve, 15));
    const second = await insertSignal("out-of-order:second", receivedSecond);
    expect(first.rows[0].occurred_at.toISOString()).toBe(receivedFirst.toISOString());
    expect(second.rows[0].occurred_at.toISOString()).toBe(receivedSecond.toISOString());
    expect(second.rows[0].received_at.getTime()).toBeGreaterThan(first.rows[0].received_at.getTime());

    const timeline = await pool.query(
      `SELECT occurred_at, received_at
       FROM workspace_automation_signals
       WHERE workspace_id = $1 AND trigger_id = $2
       ORDER BY received_at ASC`,
      [fixture.workspaceId, triggerId],
    );
    expect(timeline.rows).toHaveLength(2);
    expect(timeline.rows[0].occurred_at.toISOString()).toBe(receivedFirst.toISOString());
    expect(timeline.rows[1].occurred_at.toISOString()).toBe(receivedSecond.toISOString());
  });

  it("admits exactly one concurrent worker for a queued run", async () => {
    const fixture = await createFixture("queued");
    fixtures.push(fixture);
    const claim = (token: string) => pool.query(
      `UPDATE workspace_agent_runs
       SET status = 'running', attempt_count = attempt_count + 1,
           lease_owner = 'integration-test', lease_token = $2,
           lease_expires_at = now() + interval '10 minutes'
       WHERE id = $1 AND status = 'queued' AND attempt_count < max_attempts
         AND cancel_requested_at IS NULL
       RETURNING id`,
      [fixture.runId, token],
    );

    const [first, second] = await Promise.all([claim(randomUUID()), claim(randomUUID())]);
    expect(first.rowCount! + second.rowCount!).toBe(1);
    const current = await pool.query(
      "SELECT status, attempt_count, lease_token FROM workspace_agent_runs WHERE id = $1",
      [fixture.runId],
    );
    expect(current.rows[0].status).toBe("running");
    expect(current.rows[0].attempt_count).toBe(2);
  });

  it("reclaims an expired worker lease exactly once under concurrent recovery", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    await pool.query(
      "UPDATE workspace_agent_runs SET lease_expires_at = now() - interval '1 second' WHERE id = $1",
      [fixture.runId],
    );
    const reclaim = (token: string) => pool.query(
      `UPDATE workspace_agent_runs
       SET attempt_count = attempt_count + 1, lease_owner = 'recovery-test',
           lease_token = $2, lease_expires_at = now() + interval '10 minutes'
       WHERE id = $1 AND status = 'running' AND attempt_count < max_attempts
         AND lease_expires_at <= now() AND cancel_requested_at IS NULL
       RETURNING id`,
      [fixture.runId, token],
    );

    const [first, second] = await Promise.all([reclaim(randomUUID()), reclaim(randomUUID())]);
    expect(first.rowCount! + second.rowCount!).toBe(1);
    const current = await pool.query(
      "SELECT attempt_count, lease_token FROM workspace_agent_runs WHERE id = $1",
      [fixture.runId],
    );
    expect(current.rows[0].attempt_count).toBe(2);
    expect(current.rows[0].lease_token).not.toBe(fixture.leaseToken);
  });

  it("allows only one dispatcher to acquire an outbox claim", async () => {
    const fixture = await createFixture("queued");
    fixtures.push(fixture);
    const outbox = await pool.query(
      "INSERT INTO workspace_agent_outbox (workspace_id, run_id) VALUES ($1, $2) RETURNING id",
      [fixture.workspaceId, fixture.runId],
    );
    const outboxId = Number(outbox.rows[0].id);
    const claim = (token: string) => pool.query(
      `UPDATE workspace_agent_outbox
       SET claimed_at = now(), claim_token = $2, attempt_count = attempt_count + 1
       WHERE id = $1 AND completed_at IS NULL AND claimed_at IS NULL
       RETURNING id`,
      [outboxId, token],
    );

    const [first, second] = await Promise.all([claim(randomUUID()), claim(randomUUID())]);
    expect(first.rowCount! + second.rowCount!).toBe(1);
  });

  it("rejects a stale worker's content write after lease takeover", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const replacementToken = randomUUID();
    await pool.query(
      "UPDATE workspace_agent_runs SET lease_expires_at = now() - interval '1 second' WHERE id = $1",
      [fixture.runId],
    );
    const reclaimed = await pool.query(
      `UPDATE workspace_agent_runs
       SET attempt_count = attempt_count + 1, lease_token = $2,
           lease_expires_at = now() + interval '10 minutes'
       WHERE id = $1 AND status = 'running' AND lease_expires_at <= now()
       RETURNING id`,
      [fixture.runId, replacementToken],
    );
    expect(reclaimed.rowCount).toBe(1);

    await expect(executeAgentTool(draftCall(), context(fixture))).rejects.toThrow("agent_lease_lost");
    const drafts = await pool.query("SELECT id FROM content_drafts WHERE workspace_id = $1", [fixture.workspaceId]);
    expect(drafts.rowCount).toBe(0);
  });

  it("commits one content draft and replays its original effect for duplicate tool-call IDs", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);

    const [first, replay] = await Promise.all([
      executeAgentTool(draftCall(), context(fixture)),
      executeAgentTool(draftCall(), context(fixture)),
    ]);
    expect(first.ok).toBe(true);
    expect(replay.ok).toBe(true);
    expect(replay.metadata.draftId).toBe(first.metadata.draftId);

    const drafts = await pool.query("SELECT id FROM content_drafts WHERE workspace_id = $1", [fixture.workspaceId]);
    const receipts = await pool.query(
      `SELECT id FROM workspace_agent_run_events
       WHERE run_id = $1 AND event_type = 'tool.effect_committed'`,
      [fixture.runId],
    );
    expect(drafts.rowCount).toBe(1);
    expect(receipts.rowCount).toBe(1);
  });

  it("persists immutable checkpoints and rejects a conflicting replay", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const requestHash = "a".repeat(64);
    const input = {
      workspaceId: fixture.workspaceId,
      runId: fixture.runId,
      checkpointKey: "tool_result:integration",
      checkpointType: "tool_result" as const,
      requestHash,
      payload: { ok: true, content: "persisted result", metadata: {} },
    };

    const first = await writeAgentCheckpoint(input);
    const replay = await writeAgentCheckpoint({ ...input, payload: { ok: true, content: "ignored replay payload" } });
    expect(replay.payload).toEqual(first.payload);
    await expect(writeAgentCheckpoint({ ...input, requestHash: "b".repeat(64) }))
      .rejects.toThrow("checkpoint_idempotency_conflict");
  });
  it("serializes concurrent persistent agent API rate-limit increments", async () => {
    const bucketHash = randomUUID().replaceAll("-", "").repeat(2);
    try {
      const consume = () => pool.query(
        `INSERT INTO agent_api_rate_limits (bucket_hash, window_start, request_count)
         VALUES ($1, date_trunc('minute', now()), 1)
         ON CONFLICT (bucket_hash, window_start)
         DO UPDATE SET request_count = agent_api_rate_limits.request_count + 1, updated_at = now()
         RETURNING request_count`,
        [bucketHash],
      );
      const results = await Promise.all(Array.from({ length: 32 }, consume));
      const counts = results.map((result) => Number(result.rows[0].request_count)).sort((a, b) => a - b);
      expect(counts).toEqual(Array.from({ length: 32 }, (_, index) => index + 1));
      const stored = await pool.query(
        "SELECT request_count FROM agent_api_rate_limits WHERE bucket_hash = $1 AND window_start = date_trunc('minute', now())",
        [bucketHash],
      );
      expect(Number(stored.rows[0].request_count)).toBe(32);
    } finally {
      await pool.query("DELETE FROM agent_api_rate_limits WHERE bucket_hash = $1", [bucketHash]);
    }
  });

  it("persists correlated trace spans, closes durations and redacts sensitive attributes", async () => {
    const fixture = await createFixture("queued");
    fixtures.push(fixture);
    const run = await pool.query(
      "SELECT trace_id FROM workspace_agent_runs WHERE id = $1 AND workspace_id = $2",
      [fixture.runId, fixture.workspaceId],
    );
    const traceId = run.rows[0].trace_id as string;
    const root = await startAgentTraceSpan({
      traceId, workspaceId: fixture.workspaceId, runId: fixture.runId,
      name: "agent.run", kind: "run",
    });
    const child = await startAgentTraceSpan({
      traceId, workspaceId: fixture.workspaceId, runId: fixture.runId,
      parentSpanId: root.spanId, name: "model.generate", kind: "model",
      attributes: { provider: "test-provider", round: 0, prompt_text: "must-not-persist" },
    });
    await finishAgentTraceSpan({ ...child, status: "succeeded" });
    await finishAgentTraceSpan({ ...root, status: "succeeded" });
    const spans = await listAgentTraceSpans({ workspaceId: fixture.workspaceId, runId: fixture.runId });
    expect(spans).toHaveLength(2);
    expect(spans[0].traceId).toBe(traceId);
    expect(spans[1].parentSpanId).toBe(root.spanId);
    expect(spans[1].status).toBe("succeeded");
    expect(spans[1].durationMs).toBeGreaterThanOrEqual(0);
    expect(spans[1].attributes).toEqual({ provider: "test-provider", round: 0 });
  });

  it("fans out system delivery events into the workspace notification inbox", async () => {
    const fixture = await createFixture("queued");
    fixtures.push(fixture);
    const event = await pool.query("INSERT INTO activity_events (workspace_id, event_type, entity_type, entity_id, summary) VALUES ($1, $2, $3, $4, $5) RETURNING id", [fixture.workspaceId, "publishing.uncertain", "publishing_job", "42", "Publishing needs reconciliation"]);
    const notifications = await pool.query("SELECT user_id FROM workspace_notifications WHERE workspace_id = $1 AND activity_event_id = $2", [fixture.workspaceId, event.rows[0].id]);
    expect(notifications.rowCount).toBe(1);
    expect(notifications.rows[0].user_id).toBe(fixture.userId);
  });

  it("notifies the requester about agent completion but suppresses self-authored approval noise", async () => {
    const fixture = await createFixture("queued");
    fixtures.push(fixture);
    const agentEvent = await pool.query("INSERT INTO activity_events (workspace_id, actor_user_id, event_type, entity_type, entity_id, summary) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id", [fixture.workspaceId, fixture.userId, "agent.run.succeeded", "agent_run", String(fixture.runId), "Agent run completed"]);
    const agentNotification = await pool.query("SELECT id FROM workspace_notifications WHERE user_id = $1 AND activity_event_id = $2", [fixture.userId, agentEvent.rows[0].id]);
    expect(agentNotification.rowCount).toBe(1);
    const approvalEvent = await pool.query("INSERT INTO activity_events (workspace_id, actor_user_id, event_type, entity_type, entity_id, summary) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id", [fixture.workspaceId, fixture.userId, "content.approved", "content_draft", "7", "Draft approved"]);
    const approvalNotification = await pool.query("SELECT id FROM workspace_notifications WHERE user_id = $1 AND activity_event_id = $2", [fixture.userId, approvalEvent.rows[0].id]);
    expect(approvalNotification.rowCount).toBe(0);
  });

  it("persists version-pinned automation runs and enforces workspace idempotency", async () => {
    const fixture = await createFixture("queued");
    fixtures.push(fixture);
    const automation = await pool.query(
      `INSERT INTO workspace_automations
        (workspace_id, created_by, name, description, status, trigger_type, autonomy, current_version)
       VALUES ($1, $2, 'Integration test automation', 'Prepare a safe workspace artifact', 'active', 'manual', 'prepare', 1)
       RETURNING id`,
      [fixture.workspaceId, fixture.userId],
    );
    const automationId = automation.rows[0].id as string;
    const snapshot = { version: 1, autonomy: "prepare", workflow: { steps: [] } };
    await pool.query(
      `INSERT INTO workspace_automation_versions (workspace_id, automation_id, version, snapshot, created_by)
       VALUES ($1, $2, 1, $3::jsonb, $4)`,
      [fixture.workspaceId, automationId, JSON.stringify(snapshot), fixture.userId],
    );
    const signal = await pool.query(
      `INSERT INTO workspace_automation_signals
        (workspace_id, automation_id, trigger_id, trigger_type, event_type, source_id,
         occurred_at, deduplication_key, provenance, payload, status)
       VALUES ($1, $2::uuid, $2::uuid::text, 'manual', 'automation.manual_requested', $3,
         now(), $4, 'internal', '{}'::jsonb, 'matched')
       RETURNING id`,
      [fixture.workspaceId, automationId, `user:${fixture.userId}`, randomUUID()],
    );
    const first = await pool.query(
      `INSERT INTO workspace_automation_runs
        (workspace_id, automation_id, signal_id, agent_run_id, version, idempotency_key, snapshot, requested_by)
       VALUES ($1, $2, $3, $4, 1, 'manual-request-001', $5::jsonb, $6)
       RETURNING id`,
      [fixture.workspaceId, automationId, signal.rows[0].id, fixture.runId, JSON.stringify(snapshot), fixture.userId],
    );
    expect(first.rowCount).toBe(1);

    const secondConversation = await pool.query(
      "INSERT INTO workspace_agent_conversations (workspace_id, created_by) VALUES ($1, $2) RETURNING id",
      [fixture.workspaceId, fixture.userId],
    );
    const secondRun = await pool.query(
      `INSERT INTO workspace_agent_runs (workspace_id, conversation_id, requested_by, idempotency_key)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [fixture.workspaceId, secondConversation.rows[0].id, fixture.userId, randomUUID()],
    );
    await expect(pool.query(
      `INSERT INTO workspace_automation_runs
        (workspace_id, automation_id, signal_id, agent_run_id, version, idempotency_key, snapshot, requested_by)
       VALUES ($1, $2, $3, $4, 1, 'manual-request-001', $5::jsonb, $6)`,
      [fixture.workspaceId, automationId, signal.rows[0].id, secondRun.rows[0].id, JSON.stringify(snapshot), fixture.userId],
    )).rejects.toMatchObject({ code: "23505" });

    await expect(pool.query(
      "UPDATE workspace_automation_runs SET snapshot = $2::jsonb WHERE id = $1",
      [first.rows[0].id, JSON.stringify({ version: 2 })],
    )).rejects.toMatchObject({ code: "P0001" });

    const stored = await pool.query(
      "SELECT version, snapshot FROM workspace_automation_runs WHERE id = $1 AND workspace_id = $2",
      [first.rows[0].id, fixture.workspaceId],
    );
    expect(stored.rows[0].version).toBe(1);
    expect(stored.rows[0].snapshot).toEqual(snapshot);
  });


  it("orders completion before a later cancellation request using the shared advisory lock", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const step = await createAutomationStepFixture(fixture, { status: "running" });
    const stepLocker = await pool.connect();
    const cancellationClient = await pool.connect();
    try {
      await stepLocker.query("BEGIN");
      await stepLocker.query(
        "SELECT id FROM workspace_automation_steps WHERE workspace_id = $1 AND automation_run_id = $2 AND step_id = $3 FOR UPDATE",
        [fixture.workspaceId, step.automationRunId, step.stepId],
      );

      const completion = completeAutomationStep({
        workspaceId: fixture.workspaceId,
        automationRunId: step.automationRunId,
        stepId: step.stepId,
        claimToken: step.claimToken!,
        outcome: "succeeded",
        output: { result: "completed-before-cancellation" },
      });
      await waitForAdvisoryLockState(fixture.runId, (state) => state.granted >= 1);

      const cancellation = (async () => {
        await cancellationClient.query("BEGIN");
        await cancellationClient.query("SELECT pg_advisory_xact_lock($1::bigint)", [fixture.runId]);
        await cancellationClient.query(
          "UPDATE workspace_agent_runs SET cancel_requested_at = now() WHERE workspace_id = $1 AND id = $2 AND status = 'running' AND cancel_requested_at IS NULL",
          [fixture.workspaceId, fixture.runId],
        );
        await cancellationClient.query("COMMIT");
      })();
      await waitForAdvisoryLockState(fixture.runId, (state) => state.waiting >= 1);

      await stepLocker.query("COMMIT");
      await expect(completion).resolves.toMatchObject({ status: "succeeded", replayed: false });
      await cancellation;

      const stored = await pool.query(
        `SELECT step.status, checkpoint.step_id, run.cancel_requested_at
         FROM workspace_automation_steps AS step
         JOIN workspace_automation_runs AS automation_run
           ON automation_run.workspace_id = step.workspace_id
          AND automation_run.id = step.automation_run_id
         JOIN workspace_agent_runs AS run
           ON run.workspace_id = automation_run.workspace_id
          AND run.id = automation_run.agent_run_id
         LEFT JOIN workspace_automation_step_checkpoints AS checkpoint
           ON checkpoint.workspace_id = step.workspace_id
          AND checkpoint.automation_run_id = step.automation_run_id
          AND checkpoint.step_id = step.step_id
         WHERE step.workspace_id = $1 AND step.automation_run_id = $2 AND step.step_id = $3`,
        [fixture.workspaceId, step.automationRunId, step.stepId],
      );
      expect(stored.rows[0].status).toBe("succeeded");
      expect(stored.rows[0].step_id).toBe(step.stepId);
      expect(stored.rows[0].cancel_requested_at).not.toBeNull();
    } finally {
      await stepLocker.query("ROLLBACK").catch(() => undefined);
      await cancellationClient.query("ROLLBACK").catch(() => undefined);
      stepLocker.release();
      cancellationClient.release();
    }
  });

  it("rejects completion when cancellation acquires the shared advisory lock first", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const step = await createAutomationStepFixture(fixture, { status: "running" });
    const cancellationClient = await pool.connect();
    try {
      await cancellationClient.query("BEGIN");
      await cancellationClient.query("SELECT pg_advisory_xact_lock($1::bigint)", [fixture.runId]);
      await cancellationClient.query(
        "UPDATE workspace_agent_runs SET cancel_requested_at = now() WHERE workspace_id = $1 AND id = $2",
        [fixture.workspaceId, fixture.runId],
      );

      const completion = completeAutomationStep({
        workspaceId: fixture.workspaceId,
        automationRunId: step.automationRunId,
        stepId: step.stepId,
        claimToken: step.claimToken!,
        outcome: "succeeded",
        output: { result: "must-not-be-checkpointed" },
      });
      await waitForAdvisoryLockState(fixture.runId, (state) => state.waiting >= 1);
      await cancellationClient.query("COMMIT");
      await expect(completion).rejects.toThrow("automation_step_run_cancelled");

      const stored = await pool.query(
        `SELECT step.status, checkpoint.step_id
         FROM workspace_automation_steps AS step
         LEFT JOIN workspace_automation_step_checkpoints AS checkpoint
           ON checkpoint.workspace_id = step.workspace_id
          AND checkpoint.automation_run_id = step.automation_run_id
          AND checkpoint.step_id = step.step_id
         WHERE step.workspace_id = $1 AND step.automation_run_id = $2 AND step.step_id = $3`,
        [fixture.workspaceId, step.automationRunId, step.stepId],
      );
      expect(stored.rows[0].status).toBe("running");
      expect(stored.rows[0].step_id).toBeNull();
    } finally {
      await cancellationClient.query("ROLLBACK").catch(() => undefined);
      cancellationClient.release();
    }
  });

  it("rejects stale step-worker completion after a lease takeover", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const step = await createAutomationStepFixture(fixture, { status: "running" });
    await pool.query(
      `UPDATE workspace_automation_steps
       SET claim_token = $4, claimed_at = now(), lease_expires_at = now() + interval '1 minute'
       WHERE workspace_id = $1 AND automation_run_id = $2 AND step_id = $3`,
      [fixture.workspaceId, step.automationRunId, step.stepId, randomUUID()],
    );

    await expect(completeAutomationStep({
      workspaceId: fixture.workspaceId,
      automationRunId: step.automationRunId,
      stepId: step.stepId,
      claimToken: step.claimToken!,
      outcome: "succeeded",
      output: { briefId: 123 },
    })).rejects.toThrow("automation_step_lease_lost");

    const checkpoint = await pool.query(
      "SELECT step_id FROM workspace_automation_step_checkpoints WHERE workspace_id = $1 AND automation_run_id = $2",
      [fixture.workspaceId, step.automationRunId],
    );
    expect(checkpoint.rowCount).toBe(0);
  });

  it("allows a valid step completion after the parent run has advanced beyond running", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const step = await createAutomationStepFixture(fixture, { status: "running" });
    await pool.query(
      "UPDATE workspace_agent_runs SET status = 'succeeded' WHERE workspace_id = $1 AND id = $2",
      [fixture.workspaceId, fixture.runId],
    );

    await expect(completeAutomationStep({
      workspaceId: fixture.workspaceId,
      automationRunId: step.automationRunId,
      stepId: step.stepId,
      claimToken: step.claimToken!,
      outcome: "succeeded",
      output: { result: "parent-status-is-not-cancellation" },
    })).resolves.toMatchObject({ status: "succeeded", replayed: false });
  });

  it("rejects oversized adapter output without writing a checkpoint", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const step = await createAutomationStepFixture(fixture, { status: "running" });

    await expect(completeAutomationStep({
      workspaceId: fixture.workspaceId,
      automationRunId: step.automationRunId,
      stepId: step.stepId,
      claimToken: step.claimToken!,
      outcome: "succeeded",
      output: { payload: "x".repeat(49 * 1024) },
    })).rejects.toThrow("automation_step_output_too_large");

    const checkpoint = await pool.query(
      "SELECT step_id FROM workspace_automation_step_checkpoints WHERE workspace_id = $1 AND automation_run_id = $2",
      [fixture.workspaceId, step.automationRunId],
    );
    expect(checkpoint.rowCount).toBe(0);
  });

  it("replays one immutable checkpoint for concurrent duplicate completions", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const step = await createAutomationStepFixture(fixture, { status: "running" });
    const completion = {
      workspaceId: fixture.workspaceId,
      automationRunId: step.automationRunId,
      stepId: step.stepId,
      claimToken: step.claimToken!,
      outcome: "succeeded" as const,
      output: { briefId: 123, status: "created" },
    };

    const completionLocker = await pool.connect();
    let results: Awaited<ReturnType<typeof completeAutomationStep>>[] = [];
    try {
      await completionLocker.query("BEGIN");
      await completionLocker.query("SELECT pg_advisory_xact_lock($1::bigint)", [fixture.runId]);
      const completions = [
        completeAutomationStep(completion, drizzle(pool, { schema })),
        completeAutomationStep(completion, drizzle(pool, { schema })),
      ];
      await waitForAdvisoryLockState(fixture.runId, (state) => state.waiting >= 2);
      await completionLocker.query("COMMIT");
      results = await Promise.all(completions);
    } finally {
      await completionLocker.query("ROLLBACK").catch(() => undefined);
      completionLocker.release();
    }
    expect(results.filter((result) => result.replayed === false)).toHaveLength(1);
    expect(results.filter((result) => result.replayed === true)).toHaveLength(1);
    expect(results.every((result) => result.status === "succeeded")).toBe(true);
    expect(results.find((result) => result.replayed)?.output).toEqual(completion.output);

    const stored = await pool.query(
      "SELECT status FROM workspace_automation_steps WHERE workspace_id = $1 AND automation_run_id = $2 AND step_id = $3",
      [fixture.workspaceId, step.automationRunId, step.stepId],
    );
    const checkpoints = await pool.query(
      "SELECT step_id, correlation_id, causation_id FROM workspace_automation_step_checkpoints WHERE workspace_id = $1 AND automation_run_id = $2",
      [fixture.workspaceId, step.automationRunId],
    );
    const terminalEvent = await pool.query(
      `SELECT payload
       FROM workspace_agent_run_events
       WHERE workspace_id = $1 AND run_id = $2 AND event_type = 'automation.step.succeeded'`,
      [fixture.workspaceId, fixture.runId],
    );
    expect(stored.rows[0].status).toBe("succeeded");
    expect(checkpoints.rowCount).toBe(1);
    expect(checkpoints.rows[0].correlation_id).toBe(step.correlationId);
    expect(checkpoints.rows[0].causation_id).toBe(step.causationId);
    expect(terminalEvent.rows[0]?.payload).toMatchObject({
      correlationId: step.correlationId,
      causationId: step.causationId,
    });
  });

  it("renews only a live step lease owned by the current claim token", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const step = await createAutomationStepFixture(fixture, { status: "running" });

    await expect(renewAutomationStepLease({
      workspaceId: fixture.workspaceId,
      automationRunId: step.automationRunId,
      stepId: step.stepId,
      claimToken: step.claimToken!,
    })).resolves.toBe(true);

    await pool.query(
      "UPDATE workspace_automation_steps SET lease_expires_at = now() - interval '1 second' WHERE workspace_id = $1 AND automation_run_id = $2 AND step_id = $3",
      [fixture.workspaceId, step.automationRunId, step.stepId],
    );
    await expect(renewAutomationStepLease({
      workspaceId: fixture.workspaceId,
      automationRunId: step.automationRunId,
      stepId: step.stepId,
      claimToken: step.claimToken!,
    })).resolves.toBe(false);
  });

  it("blocks runtime-disabled actions before creating an approval request", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const step = await createAutomationStepFixture(fixture, { actionId: "content.create_draft" });
    const result = await claimAutomationStep({
      workspaceId: fixture.workspaceId,
      automationRunId: step.automationRunId,
      stepId: step.stepId,
    });
    expect(result).toMatchObject({ status: "blocked", reason: "runtime_adapter_unavailable" });

    const stored = await pool.query(
      "SELECT status, error_code FROM workspace_automation_steps WHERE workspace_id = $1 AND automation_run_id = $2 AND step_id = $3",
      [fixture.workspaceId, step.automationRunId, step.stepId],
    );
    expect(stored.rows[0]).toMatchObject({
      status: "blocked",
      error_code: "runtime_adapter_unavailable",
    });
    const approvals = await pool.query(
      "SELECT id FROM workspace_automation_step_approvals WHERE workspace_id = $1 AND automation_run_id = $2 AND step_id = $3",
      [fixture.workspaceId, step.automationRunId, step.stepId],
    );
    expect(approvals.rowCount).toBe(0);
  });

  it("does not claim pending steps after their parent agent run requests cancellation", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const step = await createAutomationStepFixture(fixture);
    await pool.query(
      "UPDATE workspace_agent_runs SET cancel_requested_at = now() WHERE workspace_id = $1 AND id = $2",
      [fixture.workspaceId, fixture.runId],
    );
    const result = await claimAutomationStep({
      workspaceId: fixture.workspaceId,
      automationRunId: step.automationRunId,
      stepId: step.stepId,
    });
    expect(result).toMatchObject({ status: "cancelled", reason: "run_cancelled" });
    const stored = await pool.query(
      "SELECT status, error_code, claim_token, lease_expires_at FROM workspace_automation_steps WHERE workspace_id = $1 AND automation_run_id = $2 AND step_id = $3",
      [fixture.workspaceId, step.automationRunId, step.stepId],
    );
    expect(stored.rows[0]).toMatchObject({
      status: "cancelled",
      error_code: "automation_run_cancelled",
      claim_token: null,
      lease_expires_at: null,
    });
  });
  it("keeps automation step rows workspace-scoped and rejects cross-tenant references", async () => {
    const first = await createFixture();
    const second = await createFixture();
    fixtures.push(first, second);
    const step = await createAutomationStepFixture(first);
    const hidden = await pool.query(
      "SELECT id FROM workspace_automation_steps WHERE workspace_id = $1 AND automation_run_id = $2",
      [second.workspaceId, step.automationRunId],
    );
    expect(hidden.rowCount).toBe(0);
    await expect(pool.query(
      `INSERT INTO workspace_automation_steps
        (workspace_id, automation_run_id, automation_id, automation_version, definition_digest,
         correlation_id, causation_id, step_id, step_order, action_id, action_version, action_class,
         input_hash, input_snapshot)
       VALUES ($1, $2, $3, 1, $4, $5, $6, 'cross-tenant', 0, 'research.create_brief', 1,
         'workspace_write', $7, '{}'::jsonb)`,
      [second.workspaceId, step.automationRunId, step.automationId, step.definitionDigest,
        randomUUID(), randomUUID(), "a".repeat(64)],
    )).rejects.toMatchObject({ code: "23503" });
  });

  it("uses a single immutable checkpoint per step and rejects changed input hashes", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const step = await createAutomationStepFixture(fixture, { status: "running" });
    const insert = (inputHash: string) => pool.query(
      `INSERT INTO workspace_automation_step_checkpoints
        (workspace_id, automation_run_id, step_id, input_hash, correlation_id, causation_id, outcome, output)
       VALUES ($1, $2, $3, $4, $5, $6, 'succeeded', '{"briefId":42}'::jsonb)
       ON CONFLICT (workspace_id, automation_run_id, step_id) DO NOTHING`,
      [fixture.workspaceId, step.automationRunId, step.stepId, inputHash, step.correlationId, step.causationId],
    );
    await insert(step.inputHash);
    await insert(step.inputHash);
    await expect(pool.query(
      `INSERT INTO workspace_automation_step_checkpoints
        (workspace_id, automation_run_id, step_id, input_hash, correlation_id, causation_id, outcome, output)
       VALUES ($1, $2, $3, $4, $5, $6, 'succeeded', '{"briefId":43}'::jsonb)`,
      [fixture.workspaceId, step.automationRunId, step.stepId, step.inputHash, randomUUID(), step.causationId],
    )).rejects.toMatchObject({ code: "P0001" });
    const stored = await pool.query(
      "SELECT input_hash, output FROM workspace_automation_step_checkpoints WHERE workspace_id = $1 AND automation_run_id = $2 AND step_id = $3",
      [fixture.workspaceId, step.automationRunId, step.stepId],
    );
    expect(stored.rowCount).toBe(1);
    expect(stored.rows[0].input_hash).toBe(step.inputHash);
    await expect(insert("b".repeat(64))).rejects.toMatchObject({ code: "P0001" });
    await expect(pool.query(
      "UPDATE workspace_automation_step_checkpoints SET output = '{}'::jsonb WHERE workspace_id = $1 AND automation_run_id = $2 AND step_id = $3",
      [fixture.workspaceId, step.automationRunId, step.stepId],
    )).rejects.toMatchObject({ code: "P0001" });
  });

  it("reclaims an expired automation-step lease exactly once under concurrent workers", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const step = await createAutomationStepFixture(fixture, { status: "running" });
    await pool.query(
      "UPDATE workspace_automation_steps SET lease_expires_at = now() - interval '1 second' WHERE workspace_id = $1 AND automation_run_id = $2 AND step_id = $3",
      [fixture.workspaceId, step.automationRunId, step.stepId],
    );
    const reclaim = (token: string) => pool.query(
      `UPDATE workspace_automation_steps
       SET claim_token = $4, claimed_at = now(), lease_expires_at = now() + interval '1 minute',
           attempt_count = attempt_count + 1
       WHERE workspace_id = $1 AND automation_run_id = $2 AND step_id = $3
         AND status = 'running' AND lease_expires_at <= now()
       RETURNING id`,
      [fixture.workspaceId, step.automationRunId, step.stepId, token],
    );
    const firstToken = randomUUID();
    const secondToken = randomUUID();
    const [first, second] = await Promise.all([reclaim(firstToken), reclaim(secondToken)]);
    expect(first.rowCount! + second.rowCount!).toBe(1);
    const currentToken = first.rowCount ? firstToken : secondToken;
    expect(currentToken).not.toBe(step.claimToken);
    const staleCompletion = await pool.query(
      `UPDATE workspace_automation_steps
       SET status = 'succeeded', completed_at = now()
       WHERE workspace_id = $1 AND automation_run_id = $2 AND step_id = $3
         AND status = 'running' AND claim_token = $4`,
      [fixture.workspaceId, step.automationRunId, step.stepId, step.claimToken],
    );
    expect(staleCompletion.rowCount).toBe(0);
  });

  it("rejects approval rows that do not match the immutable awaiting step", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const step = await createAutomationStepFixture(fixture, { status: "awaiting_approval", approvalRequired: true });
    await expect(pool.query(
      `INSERT INTO workspace_automation_step_approvals
        (workspace_id, automation_run_id, step_id, automation_id, automation_version,
         definition_digest, action_id, action_version, input_hash, correlation_id, causation_id,
         decision, actor_user_id)
       VALUES ($1, $2, $3, $4, 1, $5, 'research.create_brief', 1, $6, $7, $8, 'approved', $9)`,
      [fixture.workspaceId, step.automationRunId, step.stepId, step.automationId,
        step.definitionDigest, "b".repeat(64), step.correlationId, step.causationId, fixture.userId],
    )).rejects.toMatchObject({ code: "P0001" });
    const validApproval = await pool.query(
      `INSERT INTO workspace_automation_step_approvals
        (workspace_id, automation_run_id, step_id, automation_id, automation_version,
         definition_digest, action_id, action_version, input_hash, correlation_id, causation_id,
         decision, actor_user_id)
       VALUES ($1, $2, $3, $4, 1, $5, 'research.create_brief', 1, $6, $7, $8, 'approved', $9)
       RETURNING id`,
      [fixture.workspaceId, step.automationRunId, step.stepId, step.automationId,
        step.definitionDigest, step.inputHash, step.correlationId, step.causationId, fixture.userId],
    );
    expect(validApproval.rowCount).toBe(1);
    await expect(pool.query(
      `INSERT INTO workspace_automation_step_approvals
        (workspace_id, automation_run_id, step_id, automation_id, automation_version,
         definition_digest, action_id, action_version, input_hash, correlation_id, causation_id,
         decision, actor_user_id)
       VALUES ($1, $2, $3, $4, 1, $5, 'research.create_brief', 1, $6, $7, $8, 'rejected', $9)`,
      [fixture.workspaceId, step.automationRunId, step.stepId, step.automationId,
        step.definitionDigest, step.inputHash, randomUUID(), step.causationId, fixture.userId],
    )).rejects.toMatchObject({ code: "P0001" });
    await expect(pool.query(
      "UPDATE workspace_automation_step_approvals SET decision = 'rejected' WHERE id = $1",
      [validApproval.rows[0].id],
    )).rejects.toMatchObject({ code: "P0001" });

    await expect(recordAutomationStepApproval({
      workspaceId: fixture.workspaceId,
      automationRunId: step.automationRunId,
      automationId: step.automationId,
      stepId: step.stepId,
      actorUserId: fixture.userId,
      decision: "approved",
    })).rejects.toThrow("automation_approval_separation_of_duties_required");
  });

  it("serializes conflicting concurrent approval decisions into one immutable result", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const step = await createAutomationStepFixture(fixture, { status: "awaiting_approval", approvalRequired: true });
    const approverId = `automation_approver_${randomUUID().replaceAll("-", "")}`;
    const secondApproverId = `automation_approver_${randomUUID().replaceAll("-", "")}`;
    await pool.query(
      'INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3), ($4, $5, $6)',
      [
        approverId, "Automation Approver One", `${approverId}@example.test`,
        secondApproverId, "Automation Approver Two", `${secondApproverId}@example.test`,
      ],
    );
    await pool.query(
      "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'admin'), ($1, $3, 'admin')",
      [fixture.workspaceId, approverId, secondApproverId],
    );

    const approvalLocker = await pool.connect();
    try {
      await approvalLocker.query("BEGIN");
      await approvalLocker.query(
        "SELECT id FROM workspace_automation_steps WHERE workspace_id = $1 AND automation_run_id = $2 AND step_id = $3 FOR UPDATE",
        [fixture.workspaceId, step.automationRunId, step.stepId],
      );
      const decisionPromises = [
        recordAutomationStepApproval({
          workspaceId: fixture.workspaceId,
          automationRunId: step.automationRunId,
          automationId: step.automationId,
          stepId: step.stepId,
          actorUserId: approverId,
          decision: "approved",
        }, drizzle(pool, { schema })),
        recordAutomationStepApproval({
          workspaceId: fixture.workspaceId,
          automationRunId: step.automationRunId,
          automationId: step.automationId,
          stepId: step.stepId,
          actorUserId: secondApproverId,
          decision: "rejected",
        }, drizzle(pool, { schema })),
      ];
      await waitForDatabaseLockWaiters(2);
      await approvalLocker.query("COMMIT");
      const decisions = await Promise.allSettled(decisionPromises);
      expect(decisions.filter((decision) => decision.status === "fulfilled")).toHaveLength(1);
      const rejected = decisions.find((decision) => decision.status === "rejected");
      expect(rejected?.status).toBe("rejected");
      if (rejected?.status === "rejected") {
        expect(rejected.reason).toMatchObject({ message: "automation_approval_conflict" });
      }

      const approvals = await pool.query(
        "SELECT decision, correlation_id, causation_id FROM workspace_automation_step_approvals WHERE workspace_id = $1 AND automation_run_id = $2 AND step_id = $3",
        [fixture.workspaceId, step.automationRunId, step.stepId],
      );
      const storedStep = await pool.query(
        "SELECT status FROM workspace_automation_steps WHERE workspace_id = $1 AND automation_run_id = $2 AND step_id = $3",
        [fixture.workspaceId, step.automationRunId, step.stepId],
      );
      expect(approvals.rowCount).toBe(1);
      expect(["approved", "rejected"]).toContain(approvals.rows[0].decision);
      expect(approvals.rows[0].correlation_id).toBe(step.correlationId);
      expect(approvals.rows[0].causation_id).toBe(step.causationId);
      expect(storedStep.rows[0].status).toBe(approvals.rows[0].decision === "approved" ? "pending" : "blocked");
    } finally {
      await approvalLocker.query("ROLLBACK").catch(() => undefined);
      approvalLocker.release();
      await pool.query(
        "DELETE FROM workspace_automation_step_approvals WHERE workspace_id = $1 AND actor_user_id IN ($2, $3)",
        [fixture.workspaceId, approverId, secondApproverId],
      );
      await pool.query(
        "DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id IN ($2, $3)",
        [fixture.workspaceId, approverId, secondApproverId],
      );
      await pool.query('DELETE FROM "user" WHERE id IN ($1, $2)', [approverId, secondApproverId]);
    }
  });

  it("does not allow a workspace editor to issue an automation approval", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const step = await createAutomationStepFixture(fixture, { status: "awaiting_approval", approvalRequired: true });
    const editorId = `automation_editor_${randomUUID().replaceAll("-", "")}`;
    await pool.query(
      'INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)',
      [editorId, "Automation Editor", `${editorId}@example.test`],
    );
    await pool.query(
      "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'editor')",
      [fixture.workspaceId, editorId],
    );
    await expect(recordAutomationStepApproval({
      workspaceId: fixture.workspaceId,
      automationRunId: step.automationRunId,
      automationId: step.automationId,
      stepId: step.stepId,
      actorUserId: editorId,
      decision: "approved",
    })).rejects.toThrow("automation_approval_forbidden");
    await pool.query('DELETE FROM "user" WHERE id = $1', [editorId]);
  });

});
