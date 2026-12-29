import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;

type Fixture = {
  userId: string;
  workspaceId: number;
  runId: string;
  briefId: string;
  researchItemId: string;
  endpointId: string;
  signalId: string;
  publishingJobId: string;
  automationId: string;
};

async function createFixture(label: string): Promise<Fixture> {
  const userId = `resource_tenant_it_${randomUUID().replaceAll("-", "")}`;
  await pool.query('INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)', [
    userId, `Resource Tenant ${label}`, `${userId}@example.test`,
  ]);
  const workspace = await pool.query(
    "INSERT INTO workspaces (name, slug, owner_user_id) VALUES ($1, $2, $3) RETURNING id",
    [`Resource Tenant ${label}`, `resource-tenant-${randomUUID()}`, userId],
  );
  const workspaceId = Number(workspace.rows[0].id);
  await pool.query(
    "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
    [workspaceId, userId],
  );
  const conversation = await pool.query(
    "INSERT INTO workspace_agent_conversations (workspace_id, created_by, title) VALUES ($1, $2, $3) RETURNING id",
    [workspaceId, userId, `Conversation ${label}`],
  );
  const run = await pool.query(
    "INSERT INTO workspace_agent_runs (workspace_id, conversation_id, idempotency_key) VALUES ($1, $2, $3) RETURNING id",
    [workspaceId, conversation.rows[0].id, `run-${randomUUID()}`],
  );
  const brief = await pool.query(
    "INSERT INTO research_briefs (workspace_id, title, research_question) VALUES ($1, $2, $3) RETURNING id",
    [workspaceId, `Brief ${label}`, "Does the evidence support the question?"],
  );
  const source = await pool.query(
    "INSERT INTO research_sources (workspace_id, provider, source_type, label) VALUES ($1, 'test', 'rss', $2) RETURNING id",
    [workspaceId, `Source ${label}`],
  );
  const item = await pool.query(
    "INSERT INTO research_items (workspace_id, source_id, external_id, title, url) VALUES ($1, $2, $3, $4, $5) RETURNING id",
    [workspaceId, source.rows[0].id, `item-${randomUUID()}`, `Item ${label}`, "https://example.test/item"],
  );
  const automation = await pool.query(
    `INSERT INTO workspace_automations
      (workspace_id, created_by, name, description, status, trigger_type, autonomy, current_version)
     VALUES ($1, $2, $3, 'Tenant fixture', 'active', 'webhook', 'observe', 1) RETURNING id`,
    [workspaceId, userId, `Automation ${label}`],
  );
  const endpointId = randomUUID().replaceAll("-", "").repeat(2);
  await pool.query(
    `INSERT INTO automation_webhook_endpoints
      (workspace_id, automation_id, endpoint_id, encrypted_secret, key_version)
     VALUES ($1, $2, $3, $4, 'test-v1')`,
    [workspaceId, automation.rows[0].id, endpointId, Buffer.from("test-secret")],
  );
  const signal = await pool.query(
    `INSERT INTO workspace_automation_signals
      (workspace_id, trigger_id, trigger_type, event_type, source_id, occurred_at, deduplication_key)
     VALUES ($1, 'test-trigger', 'webhook', 'test.received', 'integration-test', now(), $2)
     RETURNING id`,
    [workspaceId, `signal-${randomUUID()}`],
  );
  const account = await pool.query(
    `INSERT INTO social_accounts (workspace_id, platform, provider_account_id, handle)
     VALUES ($1, 'x', $2, $3) RETURNING id`,
    [workspaceId, `provider-${randomUUID()}`, `@tenant-${label}`],
  );
  const draft = await pool.query(
    `INSERT INTO content_drafts (workspace_id, platform, body, created_by)
     VALUES ($1, 'x', 'Tenant trace fixture', $2) RETURNING id`,
    [workspaceId, userId],
  );
  const approval = await pool.query(
    `INSERT INTO content_approvals (workspace_id, draft_id, revision, reviewer_id, decision)
     VALUES ($1, $2, 1, $3, 'approved') RETURNING id`,
    [workspaceId, draft.rows[0].id, userId],
  );
  const publishingJob = await pool.query(
    `INSERT INTO publishing_jobs
      (workspace_id, draft_id, approval_id, target_account_id, idempotency_key)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [workspaceId, draft.rows[0].id, approval.rows[0].id, account.rows[0].id, `publish-${randomUUID()}`],
  );
  return {
    userId, workspaceId, runId: String(run.rows[0].id), briefId: String(brief.rows[0].id),
    researchItemId: String(item.rows[0].id), endpointId, signalId: String(signal.rows[0].id),
    publishingJobId: String(publishingJob.rows[0].id),
    automationId: String(automation.rows[0].id),
  };
}

async function destroyFixture(fixture: Fixture) {
  await pool.query("DELETE FROM workspaces WHERE id = $1", [fixture.workspaceId]);
  await pool.query('DELETE FROM "user" WHERE id = $1', [fixture.userId]);
}

integration("workspace resource relationship tenant-boundary PostgreSQL integration", () => {
  const fixtures: Fixture[] = [];
  beforeAll(() => { pool = new Pool({ connectionString: databaseUrl, max: 8 }); });
  afterEach(async () => {
    while (fixtures.length) {
      const fixture = fixtures.pop();
      if (fixture) await destroyFixture(fixture);
    }
  });
  afterAll(async () => { await pool.end(); });

  it("rejects agent usage, model attempts, run events and outbox rows linked to another workspace's run", async () => {
    const first = await createFixture("first");
    const second = await createFixture("second");
    fixtures.push(first, second);

    const cases = [
      ["workspace_agent_usage", "(workspace_id, run_id, model_round, gateway_id, provider_id, model_id)", "VALUES ($1, $2, 1, 'test', 'test', 'test')"],
      ["workspace_agent_model_attempts", "(workspace_id, run_id, model_round, gateway_id, provider_id, model_id)", "VALUES ($1, $2, 1, 'test', 'test', 'test')"],
      ["workspace_agent_run_events", "(workspace_id, run_id, sequence, event_type)", "VALUES ($1, $2, 1, 'test')"],
      ["workspace_agent_outbox", "(workspace_id, run_id, event_type)", "VALUES ($1, $2, 'test')"],
    ] as const;

    for (const [table, columns, values] of cases) {
      await expect(pool.query(
        `INSERT INTO ${table} ${columns} ${values}`,
        [first.workspaceId, second.runId],
      ), table).rejects.toMatchObject({ code: "23503" });
    }
  });

  it("rejects an automation run that links an agent run owned by another workspace", async () => {
    const automationOwner = await createFixture("automation-run-owner");
    const agentRunOwner = await createFixture("automation-agent-run-owner");
    fixtures.push(automationOwner, agentRunOwner);

    await expect(pool.query(
      `INSERT INTO workspace_automation_runs
        (workspace_id, automation_id, agent_run_id, version, idempotency_key, snapshot)
       VALUES ($1, $2, $3, 1, $4, '{}'::jsonb)`,
      [
        automationOwner.workspaceId,
        automationOwner.automationId,
        agentRunOwner.runId,
        "cross-workspace-tenant-test",
      ],
    )).rejects.toMatchObject({ code: "23503" });
  });

  it("rejects a research brief item that combines a brief and evidence from different workspaces", async () => {
    const first = await createFixture("brief-owner");
    const second = await createFixture("evidence-owner");
    fixtures.push(first, second);

    await expect(pool.query(
      "INSERT INTO research_brief_items (workspace_id, brief_id, research_item_id, added_by) VALUES ($1, $2, $3, $4)",
      [first.workspaceId, first.briefId, second.researchItemId, first.userId],
    )).rejects.toMatchObject({ code: "23503" });
    await expect(pool.query(
      "INSERT INTO research_brief_items (workspace_id, brief_id, research_item_id, added_by) VALUES ($1, $2, $3, $4)",
      [first.workspaceId, first.briefId, first.researchItemId, second.userId],
    )).rejects.toMatchObject({ code: "23503" });
  });

  it("rejects webhook deliveries whose endpoint or signal belongs to another workspace", async () => {
    const first = await createFixture("delivery-owner");
    const second = await createFixture("foreign-webhook");
    fixtures.push(first, second);

    await expect(pool.query(
      "INSERT INTO automation_webhook_deliveries (workspace_id, endpoint_id, delivery_key) VALUES ($1, $2, $3)",
      [first.workspaceId, second.endpointId, `endpoint-${randomUUID()}`],
    )).rejects.toMatchObject({ code: "23503" });
    await expect(pool.query(
      "INSERT INTO automation_webhook_deliveries (workspace_id, endpoint_id, delivery_key, signal_id) VALUES ($1, $2, $3, $4)",
      [first.workspaceId, first.endpointId, `signal-${randomUUID()}`, second.signalId],
    )).rejects.toMatchObject({ code: "23503" });
  });

  it("rejects trace spans correlated to another workspace's agent run", async () => {
    const first = await createFixture("trace-owner");
    const second = await createFixture("foreign-run");
    fixtures.push(first, second);

    await expect(pool.query(
      `INSERT INTO workspace_agent_trace_spans
        (workspace_id, trace_id, run_id, span_name, span_kind)
       VALUES ($1, $2, $3, 'model.request', 'model')`,
      [first.workspaceId, randomUUID(), second.runId],
    )).rejects.toMatchObject({ code: "23503" });
    await expect(pool.query(
      `INSERT INTO workspace_agent_trace_spans
        (workspace_id, trace_id, publishing_job_id, span_name, span_kind)
       VALUES ($1, $2, $3, 'publishing.request', 'workflow')`,
      [first.workspaceId, randomUUID(), second.publishingJobId],
    )).rejects.toMatchObject({ code: "23503" });
    const foreignParent = await pool.query(
      `INSERT INTO workspace_agent_trace_spans
        (workspace_id, trace_id, span_name, span_kind)
       VALUES ($1, $2, 'foreign.parent', 'run') RETURNING span_id`,
      [second.workspaceId, randomUUID()],
    );
    await expect(pool.query(
      `INSERT INTO workspace_agent_trace_spans
        (workspace_id, trace_id, parent_span_id, span_name, span_kind)
       VALUES ($1, $2, $3, 'foreign.child', 'tool')`,
      [first.workspaceId, randomUUID(), foreignParent.rows[0].span_id],
    )).rejects.toMatchObject({ code: "23503" });
  });

  it("allows correctly scoped relationships across all newly constrained resource families", async () => {
    const fixture = await createFixture("valid");
    fixtures.push(fixture);

    await pool.query(
      "INSERT INTO workspace_agent_usage (workspace_id, run_id, model_round, gateway_id, provider_id, model_id) VALUES ($1, $2, 1, 'test', 'test', 'test')",
      [fixture.workspaceId, fixture.runId],
    );
    await pool.query(
      "INSERT INTO research_brief_items (workspace_id, brief_id, research_item_id, added_by) VALUES ($1, $2, $3, $4)",
      [fixture.workspaceId, fixture.briefId, fixture.researchItemId, fixture.userId],
    );
    await pool.query(
      "INSERT INTO automation_webhook_deliveries (workspace_id, endpoint_id, delivery_key, signal_id) VALUES ($1, $2, $3, $4)",
      [fixture.workspaceId, fixture.endpointId, `valid-${randomUUID()}`, fixture.signalId],
    );
    const parentSpan = await pool.query(
      "INSERT INTO workspace_agent_trace_spans (workspace_id, trace_id, span_name, span_kind) VALUES ($1, $2, 'agent.run', 'run') RETURNING span_id",
      [fixture.workspaceId, randomUUID()],
    );
    await pool.query(
      "INSERT INTO workspace_agent_trace_spans (workspace_id, trace_id, run_id, parent_span_id, span_name, span_kind) VALUES ($1, $2, $3, $4, 'agent.model', 'model')",
      [fixture.workspaceId, randomUUID(), fixture.runId, parentSpan.rows[0].span_id],
    );
  });
});
