import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "../db/schema";
import {
  createAgentToolApprovalRequest,
  expireAgentToolApprovals,
  recordAgentToolApprovalDecision,
} from "./agent-tool-approval-store";

vi.mock("server-only", () => ({}));

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;
const fixtures: Array<{ workspaceId: number; userIds: string[] }> = [];

async function createFixture(label: string) {
  const requesterId = "tool_approval_requester_" + randomUUID().replaceAll("-", "");
  const reviewerId = "tool_approval_reviewer_" + randomUUID().replaceAll("-", "");
  const secondReviewerId = "tool_approval_reviewer_two_" + randomUUID().replaceAll("-", "");
  await pool.query('INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3), ($4, $5, $6), ($7, $8, $9)', [
    requesterId, "Requester", requesterId + "@example.test",
    reviewerId, "Reviewer", reviewerId + "@example.test",
    secondReviewerId, "Second reviewer", secondReviewerId + "@example.test",
  ]);
  const workspaceResult = await pool.query(
    "INSERT INTO workspaces (name, slug, owner_user_id) VALUES ($1, $2, $3) RETURNING id",
    [label, "tool-approval-" + randomUUID(), requesterId],
  );
  const workspaceId = Number(workspaceResult.rows[0].id);
  await pool.query(
    "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner'), ($1, $3, 'admin'), ($1, $4, 'reviewer')",
    [workspaceId, requesterId, reviewerId, secondReviewerId],
  );
  fixtures.push({ workspaceId, userIds: [requesterId, reviewerId, secondReviewerId] });
  const database = drizzle(pool, { schema });
  const [conversation] = await database.insert(schema.workspaceAgentConversations).values({
    workspaceId, createdBy: requesterId, title: label,
  }).returning({ id: schema.workspaceAgentConversations.id });
  if (!conversation) throw new Error("conversation_fixture_failed");
  return { workspaceId, requesterId, reviewerId, secondReviewerId, conversationId: conversation.id, database };
}

async function createRunningRun(fixture: Awaited<ReturnType<typeof createFixture>>, idempotencyKey: string) {
  const leaseToken = randomUUID();
  const workflowRunId = "workflow-" + randomUUID();
  const [run] = await fixture.database.insert(schema.workspaceAgentRuns).values({
    workspaceId: fixture.workspaceId,
    conversationId: fixture.conversationId,
    requestedBy: fixture.requesterId,
    requestedByUserIdSnapshot: fixture.requesterId,
    requestedByNameSnapshot: "Requester",
    idempotencyKey,
    status: "running",
    leaseOwner: "agent-workflow",
    leaseToken,
    leaseExpiresAt: new Date(Date.now() + 60_000),
    workflowRunId,
    inputSnapshot: { modelSelection: { gatewayId: "vercel", providerId: "test", modelId: "test" } },
  }).returning({ id: schema.workspaceAgentRuns.id });
  if (!run) throw new Error("run_fixture_failed");
  await fixture.database.insert(schema.workspaceAgentOutbox).values({
    workspaceId: fixture.workspaceId,
    runId: run.id,
    eventType: "agent.run.requested",
    claimedAt: new Date(),
    claimToken: randomUUID(),
  });
  return { runId: run.id, leaseToken, workflowRunId };
}

integration("chat tool approval persistence and resumption PostgreSQL integration", () => {
  const database = () => drizzle(pool, { schema });
  beforeAll(() => { pool = new Pool({ connectionString: databaseUrl, max: 6 }); });
  afterEach(async () => {
    while (fixtures.length) {
      const fixture = fixtures.pop();
      if (!fixture) continue;
      await pool.query("DELETE FROM workspaces WHERE id = $1", [fixture.workspaceId]);
      for (const userId of fixture.userIds) await pool.query('DELETE FROM "user" WHERE id = $1', [userId]);
    }
  });
  afterAll(async () => { await pool.end(); });

  it("persists an immutable action binding and resumes the same run after independent approval", async () => {
    const fixture = await createFixture("Approval request and resume");
    const run = await createRunningRun(fixture, "approval-resume");
    const request = await createAgentToolApprovalRequest({
      workspaceId: fixture.workspaceId, runId: run.runId,
      toolCallId: "tool_call_approval_1", toolName: "research_create_brief",
      rawArguments: JSON.stringify({ title: "Market review", researchQuestion: "What changed?" }),
      requesterUserId: fixture.requesterId, role: "owner", leaseToken: run.leaseToken,
    }, fixture.database);

    expect(request).toMatchObject({ status: "pending", created: true });
    const [paused] = await fixture.database.select({
      status: schema.workspaceAgentRuns.status,
      workflowRunId: schema.workspaceAgentRuns.workflowRunId,
      leaseToken: schema.workspaceAgentRuns.leaseToken,
    }).from(schema.workspaceAgentRuns).where(eq(schema.workspaceAgentRuns.id, run.runId));
    expect(paused).toEqual({ status: "waiting_for_approval", workflowRunId: run.workflowRunId, leaseToken: null });

    const decision = await recordAgentToolApprovalDecision({
      workspaceId: fixture.workspaceId, approvalId: request.approvalId,
      actorUserId: fixture.reviewerId, decision: "approved", comment: "Reviewed exact inputs.",
    }, fixture.database);
    expect(decision).toMatchObject({ status: "approved", runId: run.runId, resumed: true });

    const [resumed] = await fixture.database.select({
      status: schema.workspaceAgentRuns.status,
      resumeGeneration: schema.workspaceAgentRuns.resumeGeneration,
      workflowRunId: schema.workspaceAgentRuns.workflowRunId,
    }).from(schema.workspaceAgentRuns).where(eq(schema.workspaceAgentRuns.id, run.runId));
    expect(resumed).toEqual({ status: "queued", resumeGeneration: 1, workflowRunId: run.workflowRunId });

    const [outbox] = await fixture.database.select({
      completedAt: schema.workspaceAgentOutbox.completedAt,
      claimedAt: schema.workspaceAgentOutbox.claimedAt,
      claimToken: schema.workspaceAgentOutbox.claimToken,
    }).from(schema.workspaceAgentOutbox).where(eq(schema.workspaceAgentOutbox.runId, run.runId));
    expect(outbox).toMatchObject({ completedAt: null, claimedAt: expect.any(Date), claimToken: expect.any(String) });

    await expect(recordAgentToolApprovalDecision({
      workspaceId: fixture.workspaceId, approvalId: request.approvalId,
      actorUserId: fixture.secondReviewerId, decision: "rejected",
    }, fixture.database)).rejects.toThrow("agent_tool_approval_already_decided");

    const [stored] = await fixture.database.select({
      status: schema.workspaceAgentToolApprovals.status,
      decidedByUserId: schema.workspaceAgentToolApprovals.decidedByUserId,
      decisionComment: schema.workspaceAgentToolApprovals.decisionComment,
    }).from(schema.workspaceAgentToolApprovals).where(eq(schema.workspaceAgentToolApprovals.approvalId, request.approvalId));
    expect(stored).toEqual({ status: "approved", decidedByUserId: fixture.reviewerId, decisionComment: "Reviewed exact inputs." });
  });

  it("rejects self-approval and isolates approval lookup by workspace", async () => {
    const fixture = await createFixture("Approval separation of duties");
    const run = await createRunningRun(fixture, "approval-separation");
    const request = await createAgentToolApprovalRequest({
      workspaceId: fixture.workspaceId, runId: run.runId,
      toolCallId: "tool_call_approval_2", toolName: "content_create_draft",
      rawArguments: JSON.stringify({ platform: "x", body: "A draft" }),
      requesterUserId: fixture.requesterId, role: "owner", leaseToken: run.leaseToken,
    }, fixture.database);

    await expect(recordAgentToolApprovalDecision({
      workspaceId: fixture.workspaceId, approvalId: request.approvalId,
      actorUserId: fixture.requesterId, decision: "approved",
    }, fixture.database)).rejects.toThrow("agent_tool_approval_separation_of_duties_required");

    await expect(fixture.database.update(schema.workspaceAgentToolApprovals).set({
      status: "approved",
      decidedByUserId: fixture.requesterId,
      decidedAt: new Date(),
    }).where(eq(schema.workspaceAgentToolApprovals.approvalId, request.approvalId)))
      .rejects.toThrow();

    const other = await createFixture("Approval isolation workspace");
    await expect(recordAgentToolApprovalDecision({
      workspaceId: other.workspaceId, approvalId: request.approvalId,
      actorUserId: other.reviewerId, decision: "approved",
    }, other.database)).rejects.toThrow("agent_tool_approval_not_found");
  });

  it("allows a designated workspace reviewer to approve another member's proposal", async () => {
    const fixture = await createFixture("Designated reviewer approval");
    const run = await createRunningRun(fixture, "approval-designated-reviewer");
    const request = await createAgentToolApprovalRequest({
      workspaceId: fixture.workspaceId, runId: run.runId,
      toolCallId: "tool_call_designated_reviewer", toolName: "research_create_brief",
      rawArguments: JSON.stringify({ title: "Reviewer decision", researchQuestion: "Can a reviewer approve?" }),
      requesterUserId: fixture.requesterId, role: "owner", leaseToken: run.leaseToken,
    }, fixture.database);

    const decision = await recordAgentToolApprovalDecision({
      workspaceId: fixture.workspaceId, approvalId: request.approvalId,
      actorUserId: fixture.secondReviewerId, decision: "approved",
      comment: "Reviewed as the designated workspace reviewer.",
    }, fixture.database);
    expect(decision).toMatchObject({ status: "approved", runId: run.runId, resumed: true });
    const [stored] = await fixture.database.select({
      status: schema.workspaceAgentToolApprovals.status,
      decidedByUserId: schema.workspaceAgentToolApprovals.decidedByUserId,
    }).from(schema.workspaceAgentToolApprovals).where(eq(schema.workspaceAgentToolApprovals.approvalId, request.approvalId));
    expect(stored).toEqual({ status: "approved", decidedByUserId: fixture.secondReviewerId });
  });

  it("serializes competing independent reviewer decisions into one durable outcome", async () => {
    const fixture = await createFixture("Competing approval decisions");
    const run = await createRunningRun(fixture, "approval-competing-decisions");
    const request = await createAgentToolApprovalRequest({
      workspaceId: fixture.workspaceId, runId: run.runId,
      toolCallId: "tool_call_approval_race", toolName: "research_create_brief",
      rawArguments: JSON.stringify({ title: "Concurrent review", researchQuestion: "Which decision wins?" }),
      requesterUserId: fixture.requesterId, role: "owner", leaseToken: run.leaseToken,
    }, fixture.database);

    const outcomes = await Promise.allSettled([
      recordAgentToolApprovalDecision({
        workspaceId: fixture.workspaceId, approvalId: request.approvalId,
        actorUserId: fixture.reviewerId, decision: "approved", comment: "First reviewer.",
      }, fixture.database),
      recordAgentToolApprovalDecision({
        workspaceId: fixture.workspaceId, approvalId: request.approvalId,
        actorUserId: fixture.secondReviewerId, decision: "rejected", comment: "Second reviewer.",
      }, fixture.database),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.status === "rejected")).toHaveLength(1);
    const [approval] = await fixture.database.select({
      status: schema.workspaceAgentToolApprovals.status,
      decidedByUserId: schema.workspaceAgentToolApprovals.decidedByUserId,
    }).from(schema.workspaceAgentToolApprovals).where(eq(schema.workspaceAgentToolApprovals.approvalId, request.approvalId));
    expect(["approved", "rejected"]).toContain(approval?.status);
    expect([fixture.reviewerId, fixture.secondReviewerId]).toContain(approval?.decidedByUserId);
    const [resumed] = await fixture.database.select({
      status: schema.workspaceAgentRuns.status,
      resumeGeneration: schema.workspaceAgentRuns.resumeGeneration,
    }).from(schema.workspaceAgentRuns).where(eq(schema.workspaceAgentRuns.id, run.runId));
    expect(resumed).toEqual({ status: "queued", resumeGeneration: 1 });
  });

  it("expires pending requests and resumes waiting runs without granting execution", async () => {
    const fixture = await createFixture("Approval expiry recovery");
    const run = await createRunningRun(fixture, "approval-expiry");
    const request = await createAgentToolApprovalRequest({
      workspaceId: fixture.workspaceId, runId: run.runId,
      toolCallId: "tool_call_approval_3", toolName: "research_create_brief",
      rawArguments: JSON.stringify({ title: "Expiry test", researchQuestion: "Should expire?" }),
      requesterUserId: fixture.requesterId, role: "owner", leaseToken: run.leaseToken,
      expiresAt: new Date(Date.now() + 2_000),
    }, fixture.database);
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    await expect(fixture.database.update(schema.workspaceAgentToolApprovals).set({
      status: "approved",
      decidedByUserId: fixture.reviewerId,
      decidedAt: new Date(),
    }).where(eq(schema.workspaceAgentToolApprovals.approvalId, request.approvalId)))
      .rejects.toThrow();
    const result = await expireAgentToolApprovals({ now: new Date() }, fixture.database);
    expect(result).toEqual({ checked: 1, expired: 1, resumed: 1 });
    const [approval] = await fixture.database.select({ status: schema.workspaceAgentToolApprovals.status })
      .from(schema.workspaceAgentToolApprovals).where(eq(schema.workspaceAgentToolApprovals.approvalId, request.approvalId));
    const [resumed] = await fixture.database.select({
      status: schema.workspaceAgentRuns.status,
      resumeGeneration: schema.workspaceAgentRuns.resumeGeneration,
    }).from(schema.workspaceAgentRuns).where(eq(schema.workspaceAgentRuns.id, run.runId));
    expect(approval?.status).toBe("expired");
    expect(resumed).toEqual({ status: "queued", resumeGeneration: 1 });
  });
});
