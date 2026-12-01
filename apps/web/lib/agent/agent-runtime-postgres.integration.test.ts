import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { executeAgentTool } from "./tool-registry";
import { writeAgentCheckpoint } from "./agent-checkpoints";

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

  it("persists correlated trace spans and keeps them workspace/run scoped", async () => {
    const fixture = await createFixture("queued");
    fixtures.push(fixture);
    const run = await pool.query(
      "SELECT trace_id FROM workspace_agent_runs WHERE id = $1 AND workspace_id = $2",
      [fixture.runId, fixture.workspaceId],
    );
    const traceId = run.rows[0].trace_id as string;
    const root = await pool.query(
      `INSERT INTO workspace_agent_trace_spans
        (trace_id, workspace_id, run_id, span_name, span_kind, status)
       VALUES ($1, $2, $3, 'agent.run', 'run', 'running') RETURNING span_id`,
      [traceId, fixture.workspaceId, fixture.runId],
    );
    const rootId = root.rows[0].span_id as string;
    const child = await pool.query(
      `INSERT INTO workspace_agent_trace_spans
        (trace_id, workspace_id, run_id, parent_span_id, span_name, span_kind, attributes)
       VALUES ($1, $2, $3, $4, 'model.generate', 'model', $5::jsonb)
       RETURNING span_id`,
      [traceId, fixture.workspaceId, fixture.runId, rootId, JSON.stringify({ provider: "test-provider", round: 0 })],
    );
    await pool.query(
      "UPDATE workspace_agent_trace_spans SET status = 'succeeded', finished_at = now(), duration_ms = 12 WHERE span_id = $1",
      [child.rows[0].span_id],
    );
    const spans = await pool.query(
      `SELECT span_id, parent_span_id, trace_id, status, attributes
       FROM workspace_agent_trace_spans WHERE workspace_id = $1 AND run_id = $2
       ORDER BY started_at, span_id`,
      [fixture.workspaceId, fixture.runId],
    );
    expect(spans.rowCount).toBe(2);
    expect(spans.rows[0].trace_id).toBe(traceId);
    expect(spans.rows[1].parent_span_id).toBe(rootId);
    expect(spans.rows[1].status).toBe("succeeded");
    expect(spans.rows[1].attributes.provider).toBe("test-provider");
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
});
