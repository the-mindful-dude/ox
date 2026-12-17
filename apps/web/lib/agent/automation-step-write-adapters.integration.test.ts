import { createHash, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { claimAutomationStep, completeAutomationStep, recordAutomationStepApproval } from "./automation-execution-store";
import { hashAutomationStepInput } from "./automation-execution";
import { canonicalizeAutomationSnapshot } from "./automation-dispatch-snapshot";
import { getAutomationAction } from "./automation-actions";
import {
  getAutomationStepAdapter,
  type AutomationStepAdapterContext,
} from "./automation-step-adapters";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);

let pool: Pool;

type Fixture = {
  userId: string;
  approverId: string;
  workspaceId: number;
  sourceId: number;
  automationId: string;
  agentRunId: number;
  automationRunId: number;
  stepId: string;
  claimToken: string;
  context: AutomationStepAdapterContext;
};

async function createFixture(
  label: string,
  inputOrFactory: Record<string, unknown> | ((identity: Pick<Fixture, "workspaceId" | "sourceId">) => Promise<Record<string, unknown>>),
  decision: "approved" | "rejected" = "approved",
  approvalActor: "requester" | "approver" = "approver",
  approvalExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000),
): Promise<Fixture> {
  const userId = `brief_it_${randomUUID().replaceAll("-", "")}`;
  const approverId = `brief_approver_${randomUUID().replaceAll("-", "")}`;
  await pool.query(
    'INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3), ($4, $5, $6)',
    [userId, "Brief Automation Requester", `${userId}@example.test`, approverId, "Brief Automation Approver", `${approverId}@example.test`],
  );
  const workspace = await pool.query(
    "INSERT INTO workspaces (name, slug, owner_user_id) VALUES ($1, $2, $3) RETURNING id",
    [label, `brief-it-${randomUUID()}`, userId],
  );
  const workspaceId = Number(workspace.rows[0].id);
  await pool.query(
    "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner'), ($1, $3, 'admin')",
    [workspaceId, userId, approverId],
  );
  const source = await pool.query(
    `INSERT INTO research_sources
      (workspace_id, provider, source_type, label, source_url, created_by)
     VALUES ($1, 'manual', 'custom', $2, 'https://example.test/source', $3)
     RETURNING id`,
    [workspaceId, `${label} source`, userId],
  );
  const sourceId = Number(source.rows[0].id);
  const input = typeof inputOrFactory === "function"
    ? await inputOrFactory({ workspaceId, sourceId })
    : inputOrFactory;
  const automationResult = await pool.query(
    `INSERT INTO workspace_automations
      (workspace_id, created_by, name, status, trigger_type, trigger_config, autonomy, allowed_action_ids, current_version)
     VALUES ($1, $2, $3, 'active', 'manual', '{}'::jsonb, 'prepare', ARRAY['research.create_brief']::text[], 1)
     RETURNING id`,
    [workspaceId, userId, `${label} automation`],
  );
  const automationId = String(automationResult.rows[0].id);
  const conversationResult = await pool.query(
    "INSERT INTO workspace_agent_conversations (workspace_id, created_by, title) VALUES ($1, $2, $3) RETURNING id",
    [workspaceId, userId, `${label} conversation`],
  );
  const conversationId = Number(conversationResult.rows[0].id);
  const agentRunResult = await pool.query(
    `INSERT INTO workspace_agent_runs (workspace_id, conversation_id, requested_by, idempotency_key, status, input_snapshot)
     VALUES ($1, $2, $3, $4, 'running', '{}'::jsonb) RETURNING id`,
    [workspaceId, conversationId, userId, `brief-run:${randomUUID()}`],
  );
  const agentRunId = Number(agentRunResult.rows[0].id);
  const definitionSnapshot = {
    id: automationId,
    workspaceId,
    version: 1,
    name: `${label} automation`,
    description: "",
    trigger: { type: "manual" },
    autonomy: "prepare",
    workflow: { version: 1, steps: [] },
    allowedActionIds: [],
  };
  const canonicalSnapshot = canonicalizeAutomationSnapshot(definitionSnapshot);
  if (!canonicalSnapshot) throw new Error("test_automation_snapshot_invalid");
  const automationRunResult = await pool.query(
    `INSERT INTO workspace_automation_runs
      (workspace_id, automation_id, agent_run_id, version, idempotency_key, snapshot, requested_by)
     VALUES ($1, $2, $3, 1, $4, $5::jsonb, $6) RETURNING id`,
    [workspaceId, automationId, agentRunId, `brief-automation-run:${randomUUID()}`, JSON.stringify(definitionSnapshot), userId],
  );
  const automationRunId = Number(automationRunResult.rows[0].id);
  const stepId = "create-research-brief";
  const definitionDigest = createHash("sha256").update(canonicalSnapshot).digest("hex");
  const correlationId = randomUUID();
  const claimToken = randomUUID();
  const inputHash = hashAutomationStepInput({
    workspaceId,
    automationRunId,
    automationId,
    automationVersion: 1,
    definitionDigest,
    stepId,
    actionId: "research.create_brief",
    actionVersion: 1,
    actionClass: "workspace_write",
    input,
  });
  await pool.query(
    `INSERT INTO workspace_automation_steps
      (workspace_id, automation_run_id, automation_id, automation_version, definition_digest,
       correlation_id, step_id, step_order, action_id, action_version, action_class,
       input_hash, input_snapshot, approval_required, status)
     VALUES ($1, $2, $3, 1, $4, $5, $6, 0, 'research.create_brief', 1, 'workspace_write',
       $7, $8::jsonb, true, 'awaiting_approval')`,
    [workspaceId, automationRunId, automationId, definitionDigest, correlationId, stepId, inputHash, JSON.stringify(input)],
  );
  await pool.query(
    `INSERT INTO workspace_automation_step_approvals
      (workspace_id, automation_run_id, step_id, automation_id, automation_version, definition_digest,
       action_id, action_version, input_hash, correlation_id, decision, actor_user_id, comment, expires_at)
     VALUES ($1, $2, $3, $4, 1, $5, 'research.create_brief', 1, $6, $7, $8, $9, 'reviewed test approval', $10)`,
    [workspaceId, automationRunId, stepId, automationId, definitionDigest, inputHash, correlationId, decision, approvalActor === "requester" ? userId : approverId, approvalExpiresAt],
  );
  await pool.query(
    `UPDATE workspace_automation_steps
     SET status = 'running', attempt_count = 1, claim_token = $4,
         claimed_at = now(), lease_expires_at = now() + interval '1 minute'
     WHERE workspace_id = $1 AND automation_run_id = $2 AND step_id = $3`,
    [workspaceId, automationRunId, stepId, claimToken],
  );

  const context: AutomationStepAdapterContext = {
    workspaceId,
    actorUserId: userId,
    actorRole: "owner",
    automationRunId,
    automationId,
    automationVersion: 1,
    definitionDigest,
    stepId,
    correlationId,
    causationId: null,
    actionId: "research.create_brief",
    actionVersion: 1,
    inputHash,
    idempotencyKey: `ox-automation-step:${workspaceId}:${automationRunId}:${stepId}:${inputHash}`,
    leaseToken: claimToken,
    input,
    signal: new AbortController().signal,
  };
  return { userId, approverId, workspaceId, sourceId, automationId, agentRunId, automationRunId, stepId, claimToken, context };
}

async function insertEvidence(fixture: Pick<Fixture, "workspaceId" | "sourceId">, externalId: string) {
  const result = await pool.query(
    `INSERT INTO research_items
      (workspace_id, source_id, external_id, title, url, summary, description, fetched_at)
     VALUES ($1, $2, $3, $4, $5, $6, '', now()) RETURNING id`,
    [fixture.workspaceId, fixture.sourceId, externalId, `Evidence ${externalId}`, `https://example.test/${externalId}`, "Evidence summary"],
  );
  return Number(result.rows[0].id);
}

async function destroyFixture(fixture: Fixture) {
  await pool.query("DELETE FROM workspaces WHERE id = $1", [fixture.workspaceId]);
  await pool.query('DELETE FROM "user" WHERE id = ANY($1::text[])', [[fixture.userId, fixture.approverId]]);
}

async function waitForAdvisoryLockWait() {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const waiting = await pool.query(
      `SELECT count(*)::int AS count FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock'
         AND query ILIKE '%pg_advisory_xact_lock%'`,
    );
    if (Number(waiting.rows[0]?.count ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for automation run advisory lock");
}

integration("approved research brief automation write adapter PostgreSQL integration", () => {
  const fixtures: Fixture[] = [];
  const action = getAutomationAction("research.create_brief")!;
  const adapter = getAutomationStepAdapter(action);
  if (!adapter) throw new Error("research_brief_adapter_missing");

  beforeAll(() => { pool = new Pool({ connectionString: databaseUrl, max: 16 }); });
  afterEach(async () => {
    while (fixtures.length) {
      const fixture = fixtures.pop();
      if (fixture) await destroyFixture(fixture);
    }
  });
  afterAll(async () => { await pool.end(); });

  it("creates a draft, links only workspace evidence and records one immutable effect", async () => {
    const fixture = await createFixture("Research brief write", async (identity) => {
      const evidenceItemId = await insertEvidence(identity, "approved-evidence");
      return {
        title: "Evidence brief",
        researchQuestion: "What do the sources show?",
        summary: "Bounded summary",
        evidenceItemIds: [evidenceItemId],
      };
    });
    fixtures.push(fixture);

    const result = await adapter.execute(fixture.context);
    expect(result).toMatchObject({ title: "Evidence brief", status: "draft", linkedEvidenceCount: 1 });
    expect(Number(result.briefId)).toBeGreaterThan(0);
    const counts = await pool.query(
      `SELECT
        (SELECT count(*)::int FROM research_briefs WHERE workspace_id = $1) AS briefs,
        (SELECT count(*)::int FROM research_brief_items WHERE workspace_id = $1) AS links,
        (SELECT count(*)::int FROM workspace_automation_step_effects WHERE workspace_id = $1) AS effects,
        (SELECT count(*)::int FROM activity_events WHERE workspace_id = $1 AND event_type = 'research.brief_created') AS audits`,
      [fixture.workspaceId],
    );
    expect(counts.rows[0]).toEqual({ briefs: 1, links: 1, effects: 1, audits: 1 });
    expect(result).not.toHaveProperty("researchQuestion");
    expect(result).not.toHaveProperty("summary");
  });

  it("replays the same committed brief under a new fenced claim without creating duplicates", async () => {
    const input = { title: "Retry-safe brief", researchQuestion: "What survives a worker crash?" };
    const fixture = await createFixture("Research brief replay", input);
    fixtures.push(fixture);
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
    const completion = await completeAutomationStep({
      workspaceId: fixture.workspaceId, automationRunId: fixture.automationRunId,
      stepId: fixture.stepId, claimToken: nextToken, outcome: "succeeded", output: replay,
    });
    expect(completion.status).toBe("succeeded");
    const counts = await pool.query(
      `SELECT
        (SELECT count(*)::int FROM research_briefs WHERE workspace_id = $1) AS briefs,
        (SELECT count(*)::int FROM workspace_automation_step_effects WHERE workspace_id = $1) AS effects`,
      [fixture.workspaceId],
    );
    expect(counts.rows[0]).toEqual({ briefs: 1, effects: 1 });
  });

  it("finalizes a committed write even when cancellation arrives before checkpoint commit", async () => {
    const input = { title: "Commit-order brief", researchQuestion: "Does the committed write remain visible?" };
    const fixture = await createFixture("Research brief cancellation ordering", input);
    fixtures.push(fixture);
    const output = await adapter.execute(fixture.context);
    await pool.query(
      "UPDATE workspace_agent_runs SET status = 'cancelled', cancel_requested_at = now(), finished_at = now() WHERE id = $1 AND workspace_id = $2",
      [fixture.agentRunId, fixture.workspaceId],
    );
    const completion = await completeAutomationStep({
      workspaceId: fixture.workspaceId, automationRunId: fixture.automationRunId,
      stepId: fixture.stepId, claimToken: fixture.claimToken, outcome: "succeeded", output,
    });
    expect(completion.status).toBe("succeeded");
    const step = await pool.query(
      "SELECT status FROM workspace_automation_steps WHERE workspace_id = $1 AND automation_run_id = $2 AND step_id = $3",
      [fixture.workspaceId, fixture.automationRunId, fixture.stepId],
    );
    expect(step.rows[0].status).toBe("succeeded");
  });

  it("rejects a write after the parent run is cancelled and creates no effect", async () => {
    const fixture = await createFixture("Research brief cancelled before write", {
      title: "Cancelled brief", researchQuestion: "Should this be rejected?",
    });
    fixtures.push(fixture);
    await pool.query(
      "UPDATE workspace_agent_runs SET cancel_requested_at = now() WHERE id = $1 AND workspace_id = $2",
      [fixture.agentRunId, fixture.workspaceId],
    );
    await expect(adapter.execute(fixture.context)).rejects.toThrow("automation_step_run_cancelled");
    const briefs = await pool.query("SELECT count(*)::int AS count FROM research_briefs WHERE workspace_id = $1", [fixture.workspaceId]);
    expect(briefs.rows[0].count).toBe(0);
  });

  it("rejects an unapproved or self-approved step", async () => {
    const rejected = await createFixture("Research brief rejected approval", {
      title: "Rejected brief", researchQuestion: "Should this approval be rejected?",
    }, "rejected");
    fixtures.push(rejected);
    await expect(adapter.execute(rejected.context)).rejects.toThrow("automation_step_approval_required");

    const selfApproved = await createFixture(
      "Research brief self approval",
      { title: "Self approved", researchQuestion: "Can the requester approve themselves?" },
      "approved",
      "requester",
    );
    fixtures.push(selfApproved);
    await expect(adapter.execute(selfApproved.context)).rejects.toThrow("automation_step_approval_required");
  });

  it("blocks a reclaimed step when its approval expired before the retry", async () => {
    const fixture = await createFixture(
      "Research brief expired approval retry",
      { title: "Expired approval retry", researchQuestion: "Can a retry reuse an expired approval?" },
      "approved",
      "approver",
      new Date(Date.now() - 1_000),
    );
    fixtures.push(fixture);
    await pool.query(
      `UPDATE workspace_automation_steps
       SET lease_expires_at = now() - interval '1 second'
       WHERE workspace_id = $1 AND automation_run_id = $2 AND step_id = $3`,
      [fixture.workspaceId, fixture.automationRunId, fixture.stepId],
    );

    const result = await claimAutomationStep({
      workspaceId: fixture.workspaceId,
      automationRunId: fixture.automationRunId,
      stepId: fixture.stepId,
    });

    expect(result).toMatchObject({ status: "blocked", reason: "approval_invalid_or_expired" });
    const persisted = await pool.query(
      `SELECT status, error_code, attempt_count, claim_token
       FROM workspace_automation_steps
       WHERE workspace_id = $1 AND automation_run_id = $2 AND step_id = $3`,
      [fixture.workspaceId, fixture.automationRunId, fixture.stepId],
    );
    expect(persisted.rows[0]).toMatchObject({
      status: "blocked",
      error_code: "approval_invalid_or_expired",
      attempt_count: 1,
      claim_token: null,
    });
    const effects = await pool.query(
      `SELECT
        (SELECT count(*)::int FROM research_briefs WHERE workspace_id = $1) AS briefs,
        (SELECT count(*)::int FROM workspace_automation_step_effects WHERE workspace_id = $1) AS effects`,
      [fixture.workspaceId],
    );
    expect(effects.rows[0]).toEqual({ briefs: 0, effects: 0 });
  });

  it("rechecks approval expiry inside the write transaction after a worker already claimed the step", async () => {
    const fixture = await createFixture(
      "Research brief approval expires in handoff",
      { title: "Approval expires after claim", researchQuestion: "Can expiry race the write?" },
      "approved",
      "approver",
      new Date(Date.now() + 500),
    );
    fixtures.push(fixture);
    await new Promise((resolve) => setTimeout(resolve, 600));

    await expect(adapter.execute(fixture.context)).rejects.toThrow("automation_step_approval_required");
    const effects = await pool.query(
      `SELECT
        (SELECT count(*)::int FROM research_briefs WHERE workspace_id = $1) AS briefs,
        (SELECT count(*)::int FROM workspace_automation_step_effects WHERE workspace_id = $1) AS effects`,
      [fixture.workspaceId],
    );
    expect(effects.rows[0]).toEqual({ briefs: 0, effects: 0 });
  });

  it("rechecks membership, current lease token and lease expiry before writing", async () => {
    const input = { title: "Fenced brief", researchQuestion: "Does fencing stop stale workers?" };
    const revoked = await createFixture("Research brief membership revoked", input);
    fixtures.push(revoked);
    await pool.query("DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2", [revoked.workspaceId, revoked.userId]);
    await expect(adapter.execute(revoked.context)).rejects.toThrow("automation_step_principal_membership_changed");

    const stale = await createFixture("Research brief stale token", input);
    fixtures.push(stale);
    await pool.query(
      "UPDATE workspace_automation_steps SET claim_token = $4 WHERE workspace_id = $1 AND automation_run_id = $2 AND step_id = $3",
      [stale.workspaceId, stale.automationRunId, stale.stepId, randomUUID()],
    );
    await expect(adapter.execute(stale.context)).rejects.toThrow("automation_step_lease_or_binding_lost");

    const expired = await createFixture("Research brief expired lease", input);
    fixtures.push(expired);
    await pool.query(
      "UPDATE workspace_automation_steps SET lease_expires_at = now() - interval '1 second' WHERE workspace_id = $1 AND automation_run_id = $2 AND step_id = $3",
      [expired.workspaceId, expired.automationRunId, expired.stepId],
    );
    await expect(adapter.execute(expired.context)).rejects.toThrow("automation_step_lease_or_binding_lost");
  });

  it("rejects cross-workspace approval principals and substituted run identities", async () => {
    const tenantA = await createFixture("Approval tenant boundary A", {
      title: "Tenant A brief", researchQuestion: "Can tenant A approve tenant B?",
    });
    const tenantB = await createFixture("Approval tenant boundary B", {
      title: "Tenant B brief", researchQuestion: "Can tenant A approve tenant B?",
    });
    fixtures.push(tenantA, tenantB);

    await expect(recordAutomationStepApproval({
      workspaceId: tenantB.workspaceId,
      automationRunId: tenantB.automationRunId,
      automationId: tenantB.automationId,
      stepId: tenantB.stepId,
      actorUserId: tenantA.approverId,
      decision: "approved",
    })).rejects.toThrow("automation_approval_forbidden");

    await expect(recordAutomationStepApproval({
      workspaceId: tenantA.workspaceId,
      automationRunId: tenantB.automationRunId,
      automationId: tenantB.automationId,
      stepId: tenantB.stepId,
      actorUserId: tenantA.approverId,
      decision: "approved",
    })).rejects.toThrow("automation_step_not_found");

    const persisted = await pool.query(
      `SELECT step.status,
        (SELECT count(*)::int FROM workspace_automation_step_approvals approval
         WHERE approval.workspace_id = step.workspace_id
           AND approval.automation_run_id = step.automation_run_id
           AND approval.step_id = step.step_id) AS approvals
       FROM workspace_automation_steps step
       WHERE step.workspace_id = $1 AND step.automation_run_id = $2 AND step.step_id = $3`,
      [tenantB.workspaceId, tenantB.automationRunId, tenantB.stepId],
    );
    expect(persisted.rows[0]).toEqual({ status: "running", approvals: 1 });
  });

  it("rejects evidence from another workspace without creating a brief", async () => {
    const first = await createFixture("Research brief evidence tenant one", {
      title: "Cross tenant", researchQuestion: "Can another workspace's evidence be attached?",
    });
    const second = await createFixture("Research brief evidence tenant two", {
      title: "Other tenant", researchQuestion: "Separate workspace evidence",
    });
    fixtures.push(first, second);
    const evidenceId = await insertEvidence(second, "other-workspace-item");
    const invalidInput = { title: "Cross tenant", researchQuestion: "Can another workspace's evidence be attached?", evidenceItemIds: [evidenceId] };
    const invalid = await createFixture("Research brief cross-tenant request", invalidInput);
    fixtures.push(invalid);
    await expect(adapter.execute(invalid.context)).rejects.toThrow("automation_research_brief_evidence_not_found");
    const briefs = await pool.query("SELECT count(*)::int AS count FROM research_briefs WHERE workspace_id = $1", [invalid.workspaceId]);
    expect(briefs.rows[0].count).toBe(0);
  });

  it("honors cancellation while waiting for the parent-run advisory lock", async () => {
    const fixture = await createFixture("Research brief lock cancellation", {
      title: "Lock cancellation", researchQuestion: "Does abort stop a waiting writer?",
    });
    fixtures.push(fixture);
    const locker = await pool.connect();
    const controller = new AbortController();
    try {
      await locker.query("BEGIN");
      await locker.query("SELECT pg_advisory_xact_lock($1::bigint)", [fixture.agentRunId]);
      const execution = adapter.execute({ ...fixture.context, signal: controller.signal });
      const cancelled = expect(execution).rejects.toThrow("automation_step_cancelled");
      await waitForAdvisoryLockWait();
      controller.abort(new Error("test-cancelled"));
      await locker.query("COMMIT");
      await cancelled;
      const briefs = await pool.query("SELECT count(*)::int AS count FROM research_briefs WHERE workspace_id = $1", [fixture.workspaceId]);
      expect(briefs.rows[0].count).toBe(0);
    } finally {
      await locker.query("ROLLBACK").catch(() => undefined);
      locker.release();
    }
  });
});
