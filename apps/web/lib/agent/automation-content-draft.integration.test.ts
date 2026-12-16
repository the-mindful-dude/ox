import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { hashAutomationStepInput } from "./automation-execution";
import { getAutomationAction } from "./automation-actions";
import { getAutomationStepAdapter, type AutomationStepAdapterContext } from "./automation-step-adapters";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;

type Fixture = {
  workspaceId: number; userId: string; approverId: string; automationRunId: number;
  stepId: string; context: AutomationStepAdapterContext;
};

async function createFixture(): Promise<Fixture> {
  const userId = `content_it_${randomUUID().replaceAll("-", "")}`;
  const approverId = `content_approver_${randomUUID().replaceAll("-", "")}`;
  await pool.query('INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3), ($4, $5, $6)', [
    userId, "Content Automation Requester", `${userId}@example.test`,
    approverId, "Content Automation Approver", `${approverId}@example.test`,
  ]);
  const workspace = await pool.query(
    "INSERT INTO workspaces (name, slug, owner_user_id) VALUES ('Content Draft Automation', $1, $2) RETURNING id",
    [`content-it-${randomUUID()}`, userId],
  );
  const workspaceId = Number(workspace.rows[0].id);
  await pool.query(
    "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner'), ($1, $3, 'admin')",
    [workspaceId, userId, approverId],
  );
  const automation = await pool.query(
    `INSERT INTO workspace_automations
      (workspace_id, created_by, name, status, trigger_type, trigger_config, autonomy, allowed_action_ids, current_version)
     VALUES ($1, $2, 'Content draft automation', 'active', 'manual', '{}'::jsonb, 'prepare', ARRAY['content.create_draft']::text[], 1)
     RETURNING id`, [workspaceId, userId],
  );
  const automationId = String(automation.rows[0].id);
  const conversation = await pool.query(
    "INSERT INTO workspace_agent_conversations (workspace_id, created_by, title) VALUES ($1, $2, 'Content automation') RETURNING id",
    [workspaceId, userId],
  );
  const agentRun = await pool.query(
    `INSERT INTO workspace_agent_runs (workspace_id, conversation_id, requested_by, idempotency_key, status, input_snapshot)
     VALUES ($1, $2, $3, $4, 'running', '{}'::jsonb) RETURNING id`,
    [workspaceId, Number(conversation.rows[0].id), userId, `content-run:${randomUUID()}`],
  );
  const automationRun = await pool.query(
    `INSERT INTO workspace_automation_runs
      (workspace_id, automation_id, agent_run_id, version, idempotency_key, snapshot, requested_by)
     VALUES ($1, $2, $3, 1, $4, '{}'::jsonb, $5) RETURNING id`,
    [workspaceId, automationId, Number(agentRun.rows[0].id), `content-automation-run:${randomUUID()}`, userId],
  );
  const automationRunId = Number(automationRun.rows[0].id);
  const stepId = "create-content-draft";
  const definitionDigest = "c".repeat(64);
  const correlationId = randomUUID();
  const claimToken = randomUUID();
  const input = { platform: "x", body: "A generated post awaiting human review." };
  const inputHash = hashAutomationStepInput({
    workspaceId, automationRunId, automationId, automationVersion: 1, definitionDigest,
    stepId, actionId: "content.create_draft", actionVersion: 1,
    actionClass: "workspace_write", input,
  });
  await pool.query(
    `INSERT INTO workspace_automation_steps
      (workspace_id, automation_run_id, automation_id, automation_version, definition_digest,
       correlation_id, step_id, step_order, action_id, action_version, action_class,
       input_hash, input_snapshot, approval_required, status)
     VALUES ($1, $2, $3, 1, $4, $5, $6, 0, 'content.create_draft', 1, 'workspace_write',
       $7, $8::jsonb, true, 'awaiting_approval')`,
    [workspaceId, automationRunId, automationId, definitionDigest, correlationId, stepId, inputHash, JSON.stringify(input)],
  );
  await pool.query(
    `INSERT INTO workspace_automation_step_approvals
      (workspace_id, automation_run_id, step_id, automation_id, automation_version, definition_digest,
       action_id, action_version, input_hash, correlation_id, decision, actor_user_id, comment, expires_at)
     VALUES ($1, $2, $3, $4, 1, $5, 'content.create_draft', 1, $6, $7, 'approved', $8, 'approved for review', now() + interval '1 day')`,
    [workspaceId, automationRunId, stepId, automationId, definitionDigest, inputHash, correlationId, approverId],
  );
  await pool.query(
    `UPDATE workspace_automation_steps SET status = 'running', attempt_count = 1,
      claim_token = $4, claimed_at = now(), lease_expires_at = now() + interval '1 minute'
     WHERE workspace_id = $1 AND automation_run_id = $2 AND step_id = $3`,
    [workspaceId, automationRunId, stepId, claimToken],
  );
  const context: AutomationStepAdapterContext = {
    workspaceId, actorUserId: userId, actorRole: "owner", automationRunId, automationId,
    automationVersion: 1, definitionDigest, stepId, correlationId, causationId: null,
    actionId: "content.create_draft", actionVersion: 1, inputHash,
    idempotencyKey: `ox-automation-step:${workspaceId}:${automationRunId}:${stepId}:${inputHash}`,
    leaseToken: claimToken, input, signal: new AbortController().signal,
  };
  return { workspaceId, userId, approverId, automationRunId, stepId, context };
}

async function cleanup(fixture: Fixture) {
  await pool.query("DELETE FROM workspaces WHERE id = $1", [fixture.workspaceId]);
  await pool.query('DELETE FROM "user" WHERE id = ANY($1::text[])', [[fixture.userId, fixture.approverId]]);
}

integration("approved content draft automation PostgreSQL integration", () => {
  const fixtures: Fixture[] = [];
  const action = getAutomationAction("content.create_draft")!;
  const adapter = getAutomationStepAdapter(action);
  if (!adapter) throw new Error("content_draft_adapter_missing");
  beforeAll(() => { pool = new Pool({ connectionString: databaseUrl, max: 8 }); });
  afterEach(async () => { while (fixtures.length) { const fixture = fixtures.pop(); if (fixture) await cleanup(fixture); } });
  afterAll(async () => { await pool.end(); });

  it("creates a needs-review draft, revision, audit, trusted event and immutable effect atomically", async () => {
    const fixture = await createFixture(); fixtures.push(fixture);
    const result = await adapter.execute(fixture.context);
    expect(result).toMatchObject({ platform: "x", status: "needs_review", revision: 1, characterCount: 39 });
    const rows = await pool.query(
      `SELECT
        (SELECT count(*)::int FROM content_drafts WHERE workspace_id = $1) AS drafts,
        (SELECT count(*)::int FROM content_revisions WHERE workspace_id = $1) AS revisions,
        (SELECT count(*)::int FROM workspace_automation_step_effects WHERE workspace_id = $1) AS effects,
        (SELECT count(*)::int FROM activity_events WHERE workspace_id = $1 AND event_type = 'content.created') AS audits,
        (SELECT count(*)::int FROM workspace_automation_signals WHERE workspace_id = $1 AND event_type = 'content.created') AS signals`,
      [fixture.workspaceId],
    );
    expect(rows.rows[0]).toEqual({ drafts: 1, revisions: 1, effects: 1, audits: 1, signals: 1 });
    expect(result).not.toHaveProperty("body");
  });

  it("replays the committed draft after claim renewal without creating another revision or event", async () => {
    const fixture = await createFixture(); fixtures.push(fixture);
    const first = await adapter.execute(fixture.context);
    const nextToken = randomUUID();
    await pool.query(
      `UPDATE workspace_automation_steps SET claim_token = $4, attempt_count = attempt_count + 1,
        claimed_at = now(), lease_expires_at = now() + interval '1 minute'
       WHERE workspace_id = $1 AND automation_run_id = $2 AND step_id = $3`,
      [fixture.workspaceId, fixture.automationRunId, fixture.stepId, nextToken],
    );
    const replay = await adapter.execute({ ...fixture.context, leaseToken: nextToken });
    expect(replay).toEqual(first);
    const counts = await pool.query(
      `SELECT
        (SELECT count(*)::int FROM content_drafts WHERE workspace_id = $1) AS drafts,
        (SELECT count(*)::int FROM content_revisions WHERE workspace_id = $1) AS revisions,
        (SELECT count(*)::int FROM workspace_automation_step_effects WHERE workspace_id = $1) AS effects,
        (SELECT count(*)::int FROM workspace_automation_signals WHERE workspace_id = $1 AND event_type = 'content.created') AS signals`,
      [fixture.workspaceId],
    );
    expect(counts.rows[0]).toEqual({ drafts: 1, revisions: 1, effects: 1, signals: 1 });
  });

  it("fails closed when the approval is rejected and commits no draft-side effects", async () => {
    const fixture = await createFixture(); fixtures.push(fixture);
    await pool.query(
      `UPDATE workspace_automation_step_approvals
       SET decision = 'rejected'
       WHERE workspace_id = $1 AND automation_run_id = $2 AND step_id = $3`,
      [fixture.workspaceId, fixture.automationRunId, fixture.stepId],
    );

    await expect(adapter.execute(fixture.context)).rejects.toThrow("automation_step_approval_required");
    const counts = await pool.query(
      `SELECT
        (SELECT count(*)::int FROM content_drafts WHERE workspace_id = $1) AS drafts,
        (SELECT count(*)::int FROM content_revisions WHERE workspace_id = $1) AS revisions,
        (SELECT count(*)::int FROM workspace_automation_step_effects WHERE workspace_id = $1) AS effects,
        (SELECT count(*)::int FROM activity_events WHERE workspace_id = $1 AND event_type = 'content.created') AS audits,
        (SELECT count(*)::int FROM workspace_automation_signals WHERE workspace_id = $1 AND event_type = 'content.created') AS signals`,
      [fixture.workspaceId],
    );
    expect(counts.rows[0]).toEqual({ drafts: 0, revisions: 0, effects: 0, audits: 0, signals: 0 });
  });

  it("does not commit a draft when the parent agent run is cancelled", async () => {
    const fixture = await createFixture(); fixtures.push(fixture);
    await pool.query(
      `UPDATE workspace_agent_runs
       SET cancel_requested_at = now()
       WHERE id = (
         SELECT agent_run_id FROM workspace_automation_runs
         WHERE id = $1 AND workspace_id = $2
       )`,
      [fixture.automationRunId, fixture.workspaceId],
    );

    await expect(adapter.execute(fixture.context)).rejects.toThrow("automation_step_run_cancelled");
    const counts = await pool.query(
      `SELECT
        (SELECT count(*)::int FROM content_drafts WHERE workspace_id = $1) AS drafts,
        (SELECT count(*)::int FROM content_revisions WHERE workspace_id = $1) AS revisions,
        (SELECT count(*)::int FROM workspace_automation_step_effects WHERE workspace_id = $1) AS effects,
        (SELECT count(*)::int FROM activity_events WHERE workspace_id = $1 AND event_type = 'content.created') AS audits,
        (SELECT count(*)::int FROM workspace_automation_signals WHERE workspace_id = $1 AND event_type = 'content.created') AS signals`,
      [fixture.workspaceId],
    );
    expect(counts.rows[0]).toEqual({ drafts: 0, revisions: 0, effects: 0, audits: 0, signals: 0 });
  });


  it("rejects an expired approval without committing draft-side effects", async () => {
    const fixture = await createFixture(); fixtures.push(fixture);
    await pool.query(
      `UPDATE workspace_automation_step_approvals
       SET expires_at = now() - interval '1 second'
       WHERE workspace_id = $1 AND automation_run_id = $2 AND step_id = $3`,
      [fixture.workspaceId, fixture.automationRunId, fixture.stepId],
    );

    await expect(adapter.execute(fixture.context)).rejects.toThrow("automation_step_approval_required");
    const counts = await pool.query(
      `SELECT
        (SELECT count(*)::int FROM content_drafts WHERE workspace_id = $1) AS drafts,
        (SELECT count(*)::int FROM workspace_automation_step_effects WHERE workspace_id = $1) AS effects,
        (SELECT count(*)::int FROM workspace_automation_signals WHERE workspace_id = $1 AND event_type = 'content.created') AS signals`,
      [fixture.workspaceId],
    );
    expect(counts.rows[0]).toEqual({ drafts: 0, effects: 0, signals: 0 });
  });

  it("rejects a requester whose workspace membership was revoked before execution", async () => {
    const fixture = await createFixture(); fixtures.push(fixture);
    await pool.query(
      "DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2",
      [fixture.workspaceId, fixture.userId],
    );

    await expect(adapter.execute(fixture.context)).rejects.toThrow("automation_step_principal_membership_changed");
    const counts = await pool.query(
      `SELECT
        (SELECT count(*)::int FROM content_drafts WHERE workspace_id = $1) AS drafts,
        (SELECT count(*)::int FROM workspace_automation_step_effects WHERE workspace_id = $1) AS effects,
        (SELECT count(*)::int FROM workspace_automation_signals WHERE workspace_id = $1 AND event_type = 'content.created') AS signals`,
      [fixture.workspaceId],
    );
    expect(counts.rows[0]).toEqual({ drafts: 0, effects: 0, signals: 0 });
  });

});
